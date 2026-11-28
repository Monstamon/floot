// Root <-> Fluxer bridge bot - entry point.
//
// Architecture (see README.md):
// - Root -> Fluxer: event subscription on `channelMessage.created`, delivery
//   via a Fluxer webhook (https://docs.fluxer.com/http-api/webhooks/).
// - Fluxer -> Root: Fluxer accepts no inbound pushes from Root (Root has no
//   inbound webhooks at all), so we poll the Fluxer REST API with the chained
//   OneTime job pattern from the Root job scheduler.
// - Bot state (cursor, loop-prevention markers, name cache) lives in the
//   bot's built-in key-value store.

import {
  rootServer,
  ChannelMessageEvent,
  GlobalSettingsEvent,
  RootBotStartState,
} from "@rootsdk/server-bot";
import { BridgeConfig, loadConfig } from "./config";
import { FluxerClient } from "./fluxerClient";
import {
  initializeFluxerPolling,
  reconcileFluxerPolling,
  reconfigureFluxerPolling,
  scheduleReconcileJob,
} from "./fluxerToRoot";
import { onRootMessage } from "./rootToFluxer";

let config: BridgeConfig | undefined;
let fluxer: FluxerClient | undefined;

async function onStarting(_state: RootBotStartState): Promise<void> {
  config = loadConfig();
  fluxer = config ? new FluxerClient(config) : undefined;

  if (config && fluxer) {
    rootServer.community.channelMessages.on(
      ChannelMessageEvent.ChannelMessageCreated,
      (evt) => {
        if (config && fluxer) {
          return onRootMessage(config, fluxer, evt);
        }
        return Promise.resolve();
      },
    );

    initializeFluxerPolling(config, fluxer);
    await reconcileFluxerPolling();
    await scheduleReconcileJob();

    console.log(
      `Bridge active: Root channel ${config.rootChannelId} <-> Fluxer channel ${config.fluxerChannelId} ` +
        `(poll every ${config.pollIntervalMinutes} min)`,
    );
  } else {
    console.warn("Bridge inactive: configuration incomplete.");
  }

  if (rootServer.globalSettings) {
    rootServer.globalSettings.on(GlobalSettingsEvent.Update, onSettingsChanged);
  }
}

async function onSettingsChanged(): Promise<void> {
  config = loadConfig();
  const nextClient = config ? new FluxerClient(config) : undefined;

  await reconfigureFluxerPolling(config, nextClient);
  fluxer = nextClient;

  if (config && fluxer) {
    await scheduleReconcileJob();
    console.log("Bridge configuration updated.");
  }
}

(async () => {
  await rootServer.lifecycle.start(onStarting);
})();
