// -----------------------------------------------------------------------------
// The SDK handlers, wired to the app. Shared by index.js and the tests, so the
// tests run the exact wiring of the container. No handler waits for a
// publication, a status or a read: Gladys gets its answer at once.
// -----------------------------------------------------------------------------

import { ACTIONS } from './constants.js';

export function registerHandlers(gladys, app, logger) {
  const quiet = (what) => (err) => logger?.error(`${what} failed (${err?.name ?? 'Error'})`);

  // --- Discovery and device lifecycle: never a read ------------------------------
  gladys.onScanRequest(async () => app.scan());
  gladys.onDeviceCreated(async (device) => app.deviceCreated(device));
  // An update (renamed, room changed...) makes the SDK forget the values: sent again.
  gladys.onDeviceUpdated(async (device) => app.deviceCreated(device));

  // --- Configuration screen ------------------------------------------------------
  // What the last read gave; it reads only to try a refused access code again.
  gladys.onAction(ACTIONS.TEST, async () => app.testConnection());
  gladys.onConfigUpdated(async (config) => {
    logger?.info('Configuration updated');
    app.start(config).catch(quiet('Start'));
  });

  // --- Connection lifecycle ---------------------------------------------------------
  // Every connection reads the configuration (retried forever when Gladys fails
  // to give it) and restarts; a reconnection never reads WSDOT sooner than the
  // interval (the time of the last attempt is in /data).
  gladys.on('connected', () => {
    app.connected().catch(quiet('Start'));
  });
  gladys.on('disconnected', () => {
    app.disconnected().catch(quiet('Stop'));
  });
}
