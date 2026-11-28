# Root ↔ Fluxer Bridge Bot

Ein Root Bot, der einen Kanal in einer Root-Community (rootapp.com) bidirektional mit einem Kanal in einem Fluxer-Server (fluxer.com oder selbst gehostet) bridgt.

## Architektur

Der komplette Bot ist **ein** Root Bot (TypeScript, `@rootsdk/server-bot`), der in der Root Cloud läuft. Er nutzt die dokumentierten Mechanismen beider Plattformen:

```
Root-Kanal ──(channelMessage.created Event)──> Root Bot ──(Webhook-Execute)──> Fluxer-Kanal
Fluxer-Kanal <──(REST-Polling, Chained-OneTime-Jobs)── Root Bot <──(communityMessages.create)── ...
```

**Root → Fluxer:** Der Bot abonniert `ChannelMessageEvent.ChannelMessageCreated` im konfigurierten Root-Kanal und postet jede Nachricht per Fluxer-Webhook (`POST /v1/webhooks/{id}/{token}`, [Doku](https://docs.fluxer.com/http-api/webhooks/)). Der Webhook trägt den Original-Autornamen — Root selbst erlaubt keinen anderen Autorennamen ([Root-FAQ](https://docs.rootapp.com/llms/bot-docs/faq/index.md)). Standardmäßig lösen gebridgte Nachrichten **keine Erwähnungen** auf Fluxer aus.

**Fluxer → Root:** Root hat **keine eingehenden Webhooks** — externe Dienste können den Bot nicht anpushen. Die Root-Doku empfiehlt deshalb, Daten aktiv abzurufen (Job Scheduler). Da der Root-Job-Scheduler keine sub-täglichen Intervalle kennt, verwendet der Bot das **Chained-OneTime-Muster** aus der offiziellen Doku/dem DevKit-Sample `github-release-watcher`: Jeder Job-Lauf pollt `GET /v1/channels/{id}/messages?after=…` ([Doku](https://docs.fluxer.com/http-api/messages/)), postet neue Nachrichten in den Root-Kanal und plant den nächsten OneTime-Job. Absicherung: `JobMissed`-Replay, Startup-Reconcile und ein tägliches Safety-Net.

**Loop-Schutz:** Der Bot markiert selbst gepostete Root-Nachrichten im Key-Value-Store und überspringt sie; auf Fluxer-Seite werden Nachrichten mit `webhook_id` und Nachrichten des eigenen Bot-Accounts gefiltert. Der Cursor (letzte gesehene Fluxer-Snowflake) überlebt Neustarts.

**Persistenz:** Root-KV-Store (`rootServer.dataStore.appData`, SQLite-backed).

## Voraussetzungen

- Node.js ≥ 22
- Ein Root-Konto mit Zugriff auf den [Root Developer Portal](https://dev.rootapp.com)
- Ein Fluxer-Konto mit Admin-Zugriff auf den Ziel-Server

## Setup

### 1. Fluxer vorbereiten

1. **Bot-Token**: Auf [fluxer.com](https://fluxer.com) (oder deiner Instanz) in den Entwickler-Einstellungen eine Application anlegen und den Bot-Token kopieren. Den Bot per Invite in den Fluxer-Server einladen; er braucht im Zielkanal **View Channel** + **Read Message History**.
2. **Webhook**: Community-Einstellungen → Webhooks → im Zielkanal einen Webhook anlegen und die komplette URL kopieren (`https://api.fluxer.app/v1/webhooks/{id}/{token}` bzw. die URL deiner Instanz).
3. **Kanal-ID** des Fluxer-Kanals notieren.

### 2. Root vorbereiten

1. Im Root Developer Portal ein neues **Bot**-Projekt registrieren und die ID in `root-manifest.json` bei `"id"` eintragen.
2. `DEV_TOKEN` erzeugen und in `.env` legen (siehe `.env.example`).

### 3. Bauen und lokal testen

```bash
npm install
npm run build
npm run bot   # startet den DevHost gegen die -Test-Community
```

### 4. Konfigurieren

Im Root-Client die Bot-Einstellungen öffnen und ausfüllen:

| Setting | Bedeutung |
|---|---|
| Root-Kanal-ID | Root-Kanal, der gebridged wird (Developer Mode → Kanal-ID kopieren) |
| Fluxer-Webhook-URL | Vollständige Webhook-URL aus Schritt 1.2 |
| Fluxer-Kanal-ID | Fluxer-Kanal aus Schritt 1.3 |
| Fluxer-Bot-Token | Bot-Token aus Schritt 1.1 |
| Poll-Intervall | Minuten zwischen Fluxer-Abfragen (1–60, Standard 1) |

Für lokales Testing via DevHost genügt auch die `.env` (Werte aus `.env.example`).

### 5. Veröffentlichen

```bash
rootsdk build package
rootsdk upload package --authToken <Upload-Token aus dem Developer Portal>
```

Danach den Bot in der Ziel-Community installieren und die Settings setzen.

## Verhalten & Grenzen (aktuelle Version)

- **Nur Text + Attachment-URLs.** Reaktionen, Edits, Löschen, Threads und Replies werden nicht gespiegelt.
- **Latenz Fluxer → Root:** bis zu einem Poll-Intervall (Standard 1 Minute, Scheduler-Granularität ~1 Minute).
- **Kein Backfill:** beim ersten Start wird nur der Cursor gesetzt, keine Historie übertragen.
- **Rate Limits:** Webhook-Execute (60/min) und 429 mit `Retry-After` werden respektiert; der Cursor wird erst nach erfolgreichem Posten weitergeschoben, d. h. nach Fehlern wird beim nächsten Poll fortgesetzt statt zu duplizieren.
- **Bot-Token in Settings:** Root hat aktuell kein Secret-Storage ([Root-FAQ](https://docs.rootapp.com/llms/bot-docs/faq/index.md)). Das Fluxer-Bot-Token wird als Bot-Setting gespeichert — nur Admins mit `Manage Apps` sehen es.
- **Manifest-Rechte:** `channel.createMessage` und `channel.createMessageMention`. Die Community kann Channel-Rechte nachträglich einschränken; Fehler werden geloggt, nicht geworfen.

## Projektstruktur

```
├── root-manifest.json        # Bot-ID, Packaging, Settings, Permissions
├── src/
│   ├── main.ts               # Lifecycle, Event-Subscriptions, Settings-Reload
│   ├── config.ts             # Settings/.env, Webhook-URL-Parsing
│   ├── fluxerClient.ts       # Fluxer-HTTP-Client (Webhook, Messages, Auth, 429)
│   ├── rootToFluxer.ts       # Root -> Fluxer (Webhook-Execute)
│   ├── fluxerToRoot.ts       # Fluxer -> Root (Chained-OneTime-Polling)
│   └── state.ts              # KV-Store: Cursor, Loop-Marker, Name-Cache
└── .env.example
```

## Dokumentation

- Root: [docs.rootapp.com](https://docs.rootapp.com) (Bots, Community API, Job Scheduler, FAQ)
- Fluxer: [docs.fluxer.com](https://docs.fluxer.com) (HTTP API, Webhooks, Messages)
- Root DevKit (Beispiele): [github.com/RootPlatform/RootSdk.DevKit](https://github.com/RootPlatform/RootSdk.DevKit)
