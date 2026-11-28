// Root -> Fluxer direction.
//
// Listens for `channelMessage.created` in the configured Root channel and
// posts each message into the Fluxer channel by executing the configured
// Fluxer webhook. The webhook carries the original author's name, which
// Root's own messaging API cannot do:
// https://docs.rootapp.com/llms/bot-docs/faq/index.md

import {
  rootServer,
  ChannelMessageCreatedEvent,
  MessageType,
  RootApiException,
  UserGuid,
} from "@rootsdk/server-bot";
import { FluxerClient } from "./fluxerClient";
import { getCachedDisplayName, isOwnRootMessage, setCachedDisplayName } from "./state";

const MAX_FLUXER_CONTENT = 3900;
const MAX_WEBHOOK_USERNAME = 80;

export function onRootMessage(
  config: { rootChannelId: string },
  fluxer: FluxerClient,
  evt: ChannelMessageCreatedEvent,
): Promise<void> {
  return handleRootMessage(config, fluxer, evt);
}

async function handleRootMessage(
  config: { rootChannelId: string },
  fluxer: FluxerClient,
  evt: ChannelMessageCreatedEvent,
): Promise<void> {
  if (evt.channelId !== config.rootChannelId) return;
  if (evt.messageType === MessageType.System) return;
  if (await isOwnRootMessage(evt.id)) return;

  const authorName = await resolveDisplayName(evt.userId);
  const content = formatForFluxer(evt, authorName);
  if (!content) return;

  try {
    await fluxer.executeWebhook({
      content: content.slice(0, MAX_FLUXER_CONTENT),
      username: authorName.slice(0, MAX_WEBHOOK_USERNAME),
      // No allowed_mentions => Fluxer delivers no notifications. A bridge
      // should not ping Fluxer users for every Root message.
    });
  } catch (err) {
    logBridgeError("root->fluxer", err);
  }
}

async function resolveDisplayName(userId: string): Promise<string> {
  const cached = await getCachedDisplayName(userId);
  if (cached) return cached;

  try {
    const member = await rootServer.community.communityMembers.get({ userId: userId as UserGuid });
    const name = member.nickname || userId;
    await setCachedDisplayName(userId, name);
    return name;
  } catch {
    return userId;
  }
}

// Root message content embeds mentions as URIs (root://user/{guid},
// root://emoji/...). Replace user mentions with readable names where
// possible and drop emoji/channel URIs down to their display form.
function formatForFluxer(evt: ChannelMessageCreatedEvent, fallbackAuthor: string): string {
  let content = evt.messageContent ?? "";

  content = content.replace(/root:\/\/user\/[A-Za-z0-9+/=]+/g, "@" + fallbackAuthor);
  content = content.replace(/root:\/\/emoji\/:([^:]+):/g, ":$1:");
  content = content.replace(/root:\/\/emoji\/([^/]+)\/[A-Za-z0-9+/=]+/g, ":$1:");
  content = content.replace(/root:\/\/channel\/[A-Za-z0-9+/=]+/g, "#channel");

  // Root attachments are asset URIs without a public URL; forward them as
  // file references rather than links.
  const attachmentNames = (evt.messageUris ?? [])
    .filter((uri) => uri.attachment !== undefined)
    .map((uri) => `\ud83d\udcce ${uri.attachment?.fileName ?? uri.uri} (${uri.attachment?.mimeType ?? "file"})`);

  if (attachmentNames.length > 0) {
    content += (content ? "\n" : "") + attachmentNames.join("\n");
  }

  return content.trim();
}

export function logBridgeError(direction: string, err: unknown): void {
  if (err instanceof RootApiException) {
    console.error(`[${direction}] Root API error: ${err.errorCode}`, err.payload ?? "");
  } else {
    console.error(`[${direction}]`, err);
  }
}
