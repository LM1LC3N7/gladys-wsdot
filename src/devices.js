// -----------------------------------------------------------------------------
// The Gladys devices, all read-only, one per followed thing:
//   - `zone:<slot>`         the highway alerts in effect inside a zone (slot 1-3
//                            of the configuration: moving the zone keeps the
//                            device and its history);
//   - `route:<TravelTimeID>` a WSDOT travel time route;
//   - `pass:<MountainPassId>` a mountain pass report;
//   - `terminal:<TerminalID>` a Washington State Ferries terminal.
// The WSDOT ids are those of the API, fixed forever. No `poll_frequency`: the
// app reads WSDOT at its own pace.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
  DEVICE_FEATURE_UNITS as U,
} from '@gladysassistant/integration-sdk';
import { DEVICE_TYPES, FEATURES, MAX_COUNT, MAX_MINUTES, MAX_SPACES } from './constants.js';
import { t, zoneLabel } from './i18n.js';

export const deviceIds = (gladys, kind, id) => gladys.externalIds(DEVICE_TYPES[kind], String(id));

const base = { read_only: true, has_feedback: false };

function counter(ids, key, name, max) {
  return {
    ...base,
    name,
    external_id: ids.feature(key),
    category: C.COUNTER_SENSOR,
    type: T.SENSOR.INTEGER,
    min: 0,
    max,
    keep_history: true,
  };
}

function text(ids, key, name) {
  return {
    ...base,
    name,
    external_id: ids.feature(key),
    category: C.TEXT,
    type: T.TEXT.TEXT,
    // The core columns are NOT NULL; a text has no range (0/0 as the core UI).
    min: 0,
    max: 0,
    keep_history: false,
  };
}

function minutes(ids, key, name) {
  return {
    ...base,
    name,
    external_id: ids.feature(key),
    category: C.DURATION,
    type: T.DURATION.INTEGER,
    unit: U.MINUTES,
    min: 0,
    max: MAX_MINUTES,
    keep_history: true,
  };
}

export function zoneDevice(gladys, zone, language) {
  const ids = deviceIds(gladys, 'zone', zone.slot);
  return {
    name: zoneLabel(zone, language),
    external_id: ids.device,
    params: [{ name: 'zone', value: String(zone.slot) }],
    features: [
      counter(ids, FEATURES.ALERTS, t(language, 'alertsFeature'), MAX_COUNT),
      counter(ids, FEATURES.HIGH, t(language, 'highFeature'), MAX_COUNT),
      text(ids, FEATURES.SUMMARY, t(language, 'summaryFeature')),
    ],
  };
}

export function routeDevice(gladys, item, language) {
  const ids = deviceIds(gladys, 'travel', item.id);
  return {
    name: item.name ?? t(language, 'routeDefault', { id: item.id }),
    external_id: ids.device,
    params: [{ name: 'travel_time_id', value: String(item.id) }],
    features: [
      minutes(ids, FEATURES.CURRENT, t(language, 'currentFeature')),
      minutes(ids, FEATURES.AVERAGE, t(language, 'averageFeature')),
    ],
  };
}

export function passDevice(gladys, item, language) {
  const ids = deviceIds(gladys, 'passes', item.id);
  return {
    name: item.name ?? t(language, 'passDefault', { id: item.id }),
    external_id: ids.device,
    params: [{ name: 'mountain_pass_id', value: String(item.id) }],
    features: [
      {
        ...base,
        name: t(language, 'temperatureFeature'),
        external_id: ids.feature(FEATURES.TEMPERATURE),
        category: C.TEMPERATURE_SENSOR,
        type: T.SENSOR.DECIMAL,
        unit: U.FAHRENHEIT,
        min: -80,
        max: 140,
        keep_history: true,
      },
      text(ids, FEATURES.CONDITIONS, t(language, 'conditionsFeature')),
    ],
  };
}

export function terminalDevice(gladys, item, language) {
  const ids = deviceIds(gladys, 'ferries', item.id);
  return {
    name: item.name ?? t(language, 'terminalDefault', { id: item.id }),
    external_id: ids.device,
    params: [{ name: 'terminal_id', value: String(item.id) }],
    features: [
      counter(ids, FEATURES.DRIVE_UP, t(language, 'driveUpFeature'), MAX_SPACES),
      text(ids, FEATURES.NEXT_SAILING, t(language, 'nextSailingFeature')),
    ],
  };
}

const BUILDERS = { travel: routeDevice, passes: passDevice, ferries: terminalDevice };

/**
 * Every device of a configuration: the zones, and the routes, passes and
 * terminals resolved (`resolved[kind]` = `[{ id, name }]`).
 */
export function buildDevices(gladys, config, resolved = {}) {
  const devices = config.zones.map((zone) => zoneDevice(gladys, zone, config.language));
  for (const [kind, build] of Object.entries(BUILDERS)) {
    for (const item of resolved[kind] ?? []) devices.push(build(gladys, item, config.language));
  }
  return devices;
}
