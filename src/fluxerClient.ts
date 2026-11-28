// Minimal Fluxer HTTP API client.
//
// Fluxer is Discord-API-compatible. Docs:
//   https://docs.fluxer.com/http-api/webhooks/   (Execute webhook: POST /v1/webhooks/{id}/{token})
//   https://docs.fluxer.com/http-api/messages/   (List messages: GET /v1/channels/{id}/messages)
//
// Notes from the docs:
// - Webhook execution needs no Authorization header; the token sits in the path.
// - Bots send `Authorization: Bot <token>` and must use the instance's
//   `endpoints.api_public` base URL + `/v1` (we derive it from the webhook URL).
// - Rate limits answer 429 with a Retry-After header.

import { BridgeConfig, fluxerApiBaseFromWebhookUrl } from "./config";

const REQUEST_TIMEOUT_MS = 15_000;

export interface FluxerUser {
  id: string;
  username: string;
  global_name?: string | null;
  bot?: boolean;
}

export interface FluxerMessage {
  id: string;
  channel_id: string;
  author: FluxerUser;
  webhook_id?: string;
  content: string;
  timestamp: string;
  attachments?: Array<{ id: string; url?: string | null; proxy_url?: string | null }>;
}

export class FluxerApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "FluxerApiError";
  }
}

export class FluxerClient {
  private readonly apiBase: string;
  private readonly webhookUrl: string;
  private readonly botToken: string;
  private readonly fluxerChannelId: string;

  constructor(config: BridgeConfig) {
    this.apiBase = fluxerApiBaseFromWebhookUrl(config.fluxerWebhookUrl);
    this.webhookUrl = config.fluxerWebhookUrl;
    this.botToken = config.fluxerBotToken;
    this.fluxerChannelId = config.fluxerChannelId;
  }

  async getOwnUserId(): Promise<string | undefined> {
    const data = await this.request<FluxerUser>("GET", "/v1/users/@me", true);
    return data?.id;
  }

  async executeWebhook(
    body: {
      content?: string;
      username?: string;
      avatar_url?: string;
      allowed_mentions?: { parse: string[] };
    },
  ): Promise<void> {
    await this.request<void>("POST", this.webhookPath() + "?wait=false", false, body);
  }

  async listMessagesAfter(afterId: string | undefined, limit = 50): Promise<FluxerMessage[]> {
    const query = new URLSearchParams({ limit: String(limit) });
    if (afterId) query.set("after", afterId);

    const path = `/v1/channels/${encodeURIComponent(this.fluxerChannelId)}/messages?${query}`;
    const data = await this.request<unknown>("GET", path, true);

    // The messages page documents an array response; some instances wrap
    // lists in an envelope. Accept both shapes defensively.
    const list: unknown[] = Array.isArray(data)
      ? data
      : Array.isArray((data as { items?: unknown[] })?.items)
        ? (data as { items: unknown[] }).items
        : [];

    return list.filter(isFluxerMessage).sort((a, b) => compareSnowflakes(a.id, b.id));
  }

  private webhookPath(): string {
    const idx = this.webhookUrl.indexOf("/v1/webhooks/");
    const suffix = idx >= 0 ? this.webhookUrl.slice(idx) : this.webhookUrl;
    return suffix.replace(/\?.*$/, "").replace(/\/$/, "");
  }

  private async request<T>(
    method: string,
    path: string,
    useBotAuth: boolean,
    body?: unknown,
  ): Promise<T | undefined> {
    const headers: Record<string, string> = {};
    if (useBotAuth) headers["Authorization"] = `Bot ${this.botToken}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let response: Response;
    try {
      response = await fetch(`${this.apiBase}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new FluxerApiError(`Fluxer request failed: ${String(err)}`, 0);
    }

    if (response.status === 429) {
      const retryAfterHeader = response.headers.get("Retry-After");
      const retryAfterMs = retryAfterHeader
        ? Math.round(Number(retryAfterHeader) * (Number(retryAfterHeader) < 1000 ? 1000 : 1))
        : undefined;
      throw new FluxerApiError("Fluxer rate limited (429)", 429, retryAfterMs);
    }

    if (!response.ok) {
      let detail = "";
      try {
        detail = await response.text();
      } catch {
        // ignore
      }
      throw new FluxerApiError(
        `Fluxer request failed: ${response.status} ${detail.slice(0, 300)}`,
        response.status,
      );
    }

    if (response.status === 204) return undefined;
    return (await response.json()) as T;
  }
}

export function compareSnowflakes(a: string, b: string): number {
  const bigA = BigInt(a);
  const bigB = BigInt(b);
  if (bigA === bigB) return 0;
  return bigA < bigB ? -1 : 1;
}

function isFluxerMessage(value: unknown): value is FluxerMessage {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.channel_id === "string" &&
    typeof v.content === "string" &&
    typeof v.author === "object" &&
    v.author !== null
  );
}
