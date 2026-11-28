// Fluxer -> Root direction.
//
// Root does not accept inbound webhooks, so there is no push channel into
// this bot. Instead we poll the Fluxer REST API on a schedule, using the
// platform's chained OneTime job pattern (the job scheduler has no sub-daily
// recurrence; this is the pattern documented in the Root job-scheduler guide
// and demonstrated in the DevKit's github-release-watcher sample):
//
//   1. A OneTime job tagged "fluxer-poll" fires -> poll -> schedule the next
//      OneTime job at now + interval.
//   2. JobScheduleEvent.JobMissed replays firings missed while offline.
//   3. Startup reconcile re-creates the chain if it broke.
//   4. A Daily safety-net job re-runs the reconcile.

import { rootServer, ChannelMessageCreateRequest, JobInterval, JobScheduleEvent, JobData } from "@rootsdk/server-bot";
import { BridgeConfig } from "./config";
import { FluxerApiError, FluxerClient, FluxerMessage } from "./fluxerClient";
import {
  getLastFluxerMessageId,
  getFluxerBotUserId,
  markOwnRootMessage,
  pruneOldMarkers,
  setFluxerBotUserId,
  setLastFluxerMessageId,
} from "./state";
import { logBridgeError } from "./rootToFluxer";

const POLL_TAG = "fluxer-poll";
const RECONCILE_TAG = "fluxer-reconcile";
const RECONCILE_RESOURCE_ID = "__fluxer_reconcile__";
const POLL_RESOURCE_ID = "fluxer-bridge";
const POLL_LIMIT = 50;
const MARKER_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ROOT_CONTENT = 1800;

let currentConfig: BridgeConfig | undefined;
let fluxer: FluxerClient | undefined;
let pollIntervalMinutes = 1;

export function initializeFluxerPolling(config: BridgeConfig, client: FluxerClient): void {
  currentConfig = config;
  fluxer = client;
  pollIntervalMinutes = config.pollIntervalMinutes;

  rootServer.jobScheduler.on(JobScheduleEvent.Job, onJob);
  rootServer.jobScheduler.on(JobScheduleEvent.JobMissed, onJob);
}

// Re-read config (e.g. after settings changed) and repair the poll chain.
export async function reconfigureFluxerPolling(
  config: BridgeConfig | undefined,
  client: FluxerClient | undefined,
): Promise<void> {
  currentConfig = config;
  fluxer = client;

  if (config) pollIntervalMinutes = config.pollIntervalMinutes;

  await rootServer.jobScheduler.deleteByTag(POLL_TAG);
  await reconcileFluxerPolling();
}

// Startup + daily reconcile: make sure exactly one pending poll job exists
// and the safety-net job is in place.
export async function reconcileFluxerPolling(): Promise<void> {
  if (!currentConfig) return;

  const existing = await rootServer.jobScheduler.listByTag(POLL_TAG);
  if (existing.length === 0) {
    await createPollJob(new Date());
  }
}

export async function scheduleReconcileJob(): Promise<void> {
  const existing = await rootServer.jobScheduler.listByTag(RECONCILE_TAG);
  if (existing.length > 0) return;

  await rootServer.jobScheduler.create({
    resourceId: RECONCILE_RESOURCE_ID,
    tag: RECONCILE_TAG,
    start: new Date(Date.now() + 24 * 60 * 60 * 1000),
    jobInterval: JobInterval.Daily,
  });
}

async function createPollJob(start: Date): Promise<void> {
  await rootServer.jobScheduler.create({
    resourceId: POLL_RESOURCE_ID,
    tag: POLL_TAG,
    start,
    jobInterval: JobInterval.OneTime,
  });
}

async function onJob(event: JobData): Promise<void> {
  if (event.tag === POLL_TAG) {
    await onPollJob();
    return;
  }
  if (event.tag === RECONCILE_TAG) {
    try {
      await reconcileFluxerPolling();
      await pruneOldMarkers(MARKER_TTL_MS);
    } catch (err) {
      logBridgeError("fluxer->root reconcile", err);
    }
  }
}

async function onPollJob(): Promise<void> {
  try {
    await pollFluxer();
  } catch (err) {
    logBridgeError("fluxer->root poll", err);
  }

  try {
    await createPollJob(new Date(Date.now() + pollIntervalMinutes * 60_000));
  } catch (err) {
    logBridgeError("fluxer->root reschedule", err);
  }
}

async function pollFluxer(): Promise<void> {
  if (!currentConfig || !fluxer) return;

  let lastId = await getLastFluxerMessageId();

  if (!lastId) {
    // First run: seed the cursor with the newest message without
    // backfilling history into the Root channel.
    const latest = await fluxer.listMessagesAfter(undefined, 1);
    if (latest.length > 0) {
      await setLastFluxerMessageId(latest[latest.length - 1].id);
    }
    return;
  }

  const botUserId = await resolveFluxerBotUserId();
  const messages = await fluxer.listMessagesAfter(lastId, POLL_LIMIT);

  for (const message of messages) {
    lastId = message.id;

    if (message.webhook_id) continue;
    if (message.author.bot) continue;
    if (botUserId && message.author.id === botUserId) continue;

    await postToRoot(message);
  }

  if (messages.length > 0) {
    await setLastFluxerMessageId(lastId);
  }
}

async function postToRoot(message: FluxerMessage): Promise<void> {
  if (!currentConfig) return;

  const name = message.author.global_name || message.author.username;
  const attachmentUrls = (message.attachments ?? [])
    .map((a) => a.url ?? a.proxy_url)
    .filter((url): url is string => typeof url === "string");

  let content = `**${name}:** ${message.content}`.trim();
  if (attachmentUrls.length > 0) {
    content += "\n" + attachmentUrls.join("\n");
  }
  content = content.slice(0, MAX_ROOT_CONTENT);

  const request: ChannelMessageCreateRequest = {
    channelId: currentConfig.rootChannelId,
    content,
  };

  const created = await rootServer.community.channelMessages.create(request);
  await markOwnRootMessage(created.id);
}

async function resolveFluxerBotUserId(): Promise<string | undefined> {
  const cached = await getFluxerBotUserId();
  if (cached) return cached;

  if (!fluxer) return undefined;

  try {
    const id = await fluxer.getOwnUserId();
    if (id) await setFluxerBotUserId(id);
    return id;
  } catch (err) {
    if (err instanceof FluxerApiError) {
      console.warn(`Could not resolve Fluxer bot user id: ${err.message}`);
    }
    return undefined;
  }
}
