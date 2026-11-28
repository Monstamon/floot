// Key-value store helpers for bridge state. All state lives in the bot's
// built-in KV store (backed by SQLite, survives restarts).

import { rootServer } from "@rootsdk/server-bot";

const store = rootServer.dataStore.appData;

const LAST_FLUXER_MESSAGE_KEY = "fluxer:lastMessageId";
const FLUXER_BOT_USER_KEY = "fluxer:botUserId";
const SEEN_ROOT_MESSAGE_PREFIX = "seen:";
const NAME_CACHE_PREFIX = "name:";

export async function getLastFluxerMessageId(): Promise<string | undefined> {
  return store.get<string>(LAST_FLUXER_MESSAGE_KEY);
}

export async function setLastFluxerMessageId(id: string): Promise<void> {
  await store.set({ key: LAST_FLUXER_MESSAGE_KEY, value: id });
}

export async function getFluxerBotUserId(): Promise<string | undefined> {
  return store.get<string>(FLUXER_BOT_USER_KEY);
}

export async function setFluxerBotUserId(id: string): Promise<void> {
  await store.set({ key: FLUXER_BOT_USER_KEY, value: id });
}

// Marks a Root message as authored by this bot so the event handler can
// skip it (no author field exists on outgoing messages to re-check).
export async function markOwnRootMessage(messageId: string): Promise<void> {
  await store.set({ key: SEEN_ROOT_MESSAGE_PREFIX + messageId, value: Date.now() });
}

export async function isOwnRootMessage(messageId: string): Promise<boolean> {
  return (await store.get<number>(SEEN_ROOT_MESSAGE_PREFIX + messageId)) !== undefined;
}

// Cleanup so the marker set does not grow forever.
export async function pruneOldMarkers(olderThanMs: number): Promise<void> {
  const cutoff = Date.now() - olderThanMs;
  const entries = await store.select<number>(SEEN_ROOT_MESSAGE_PREFIX + "%");
  for (const entry of entries) {
    if (entry.value === undefined || entry.value < cutoff) {
      await store.delete(entry.key);
    }
  }
}

export async function getCachedDisplayName(userId: string): Promise<string | undefined> {
  return store.get<string>(NAME_CACHE_PREFIX + userId);
}

export async function setCachedDisplayName(userId: string, name: string): Promise<void> {
  await store.set({ key: NAME_CACHE_PREFIX + userId, value: name });
}
