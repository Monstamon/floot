// Root <-> Fluxer bridge configuration.
//
// Values come from the manifest settings (set by community admins in the
// Root client). For local development with `rootsdk start devhost`, every
// value can also be provided via .env instead.

import { rootServer, ChannelGuid } from "@rootsdk/server-bot";

export interface BridgeConfig {
  rootChannelId: ChannelGuid;
  fluxerWebhookUrl: string;
  fluxerChannelId: string;
  fluxerBotToken: string;
  pollIntervalMinutes: number;
}

interface BridgeSettings {
  rootChannelId?: string;
  fluxerWebhookUrl?: string;
  fluxerChannelId?: string;
  fluxerBotToken?: string;
  pollIntervalMinutes?: number;
}

export function loadConfig(): BridgeConfig | undefined {
  const settings = rootServer.globalSettings?.bridge as BridgeSettings | undefined;

  const pick = (value: string | undefined, envName: string): string =>
    value?.trim() || process.env[envName]?.trim() || "";

  const rootChannelId = pick(settings?.rootChannelId, "ROOT_CHANNEL_ID");
  const fluxerWebhookUrl = pick(settings?.fluxerWebhookUrl, "FLUXER_WEBHOOK_URL");
  const fluxerChannelId = pick(settings?.fluxerChannelId, "FLUXER_CHANNEL_ID");
  const fluxerBotToken = pick(settings?.fluxerBotToken, "FLUXER_BOT_TOKEN");

  const rawInterval = settings?.pollIntervalMinutes ?? Number(process.env.POLL_INTERVAL_MINUTES ?? 1);
  const pollIntervalMinutes = Math.max(1, Math.min(60, Math.floor(rawInterval) || 1));

  const missing: string[] = [];
  if (!rootChannelId) missing.push("rootChannelId");
  if (!fluxerWebhookUrl) missing.push("fluxerWebhookUrl");
  if (!fluxerChannelId) missing.push("fluxerChannelId");
  if (!fluxerBotToken) missing.push("fluxerBotToken");

  if (missing.length > 0) {
    console.warn(
      `Bridge not configured - missing: ${missing.join(", ")}. ` +
        "Set them in the bot's settings (or in .env when running under devhost).",
    );
    return undefined;
  }

  if (!isValidFluxerWebhookUrl(fluxerWebhookUrl)) {
    console.warn(
      `Bridge not configured - fluxerWebhookUrl is not a valid webhook URL: ${fluxerWebhookUrl}`,
    );
    return undefined;
  }

  return {
    rootChannelId: rootChannelId as ChannelGuid,
    fluxerWebhookUrl,
    fluxerChannelId,
    fluxerBotToken,
    pollIntervalMinutes,
  };
}

export function fluxerApiBaseFromWebhookUrl(webhookUrl: string): string {
  const idx = webhookUrl.indexOf("/v1/webhooks/");
  if (idx > 0) return webhookUrl.slice(0, idx);
  return new URL(webhookUrl).origin;
}

function isValidFluxerWebhookUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    return fluxerApiBaseFromWebhookUrl(url) !== url;
  } catch {
    return false;
  }
}
