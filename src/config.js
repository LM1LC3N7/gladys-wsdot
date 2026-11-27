// -----------------------------------------------------------------------------
// The configuration filled in by the user, read strictly: an empty field is
// absent (never 0), a number is a plain decimal, a zone outside Washington or
// a value out of bounds is an error named by its field, never echoed back
// (the access code is a secret; the zones may be the user's home).
// -----------------------------------------------------------------------------

import {
  LIST_MAX,
  NAME_MAX,
  RADIUS_DEFAULT,
  RADIUS_MAX,
  RADIUS_MIN,
  REFRESH_DEFAULT,
  REFRESH_MAX,
  REFRESH_MIN,
  WA_ENVELOPE,
  ZONE_SLOTS,
} from './constants.js';

export const LANGUAGES = ['en', 'fr'];

// Any control character (C0, DEL, C1): never in a name, a list or a code.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/**
 * WSDOT access codes are GUIDs (`xxxxxxxx-xxxx-...`); letters, digits and
 * dashes are accepted, so the code is never refused here for its layout only.
 */
const CODE_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/** The keys of the list fields (manifest `config_schema`). */
export const LIST_KEYS = Object.freeze({
  travel: 'travel_times',
  passes: 'passes',
  ferries: 'ferry_terminals',
});

/** The keys of the fields of a zone (manifest `config_schema`). */
export const zoneKeys = (slot) => ({
  name: `zone${slot}_name`,
  latitude: `zone${slot}_latitude`,
  longitude: `zone${slot}_longitude`,
  radius: `zone${slot}_radius_km`,
});

const isBlank = (value) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/**
 * A number typed by the user: `null` when blank, `NaN` when not a plain
 * decimal (`Number('')` is 0, `Number('1e3')` 1000: both refused here).
 */
export function readNumber(value) {
  if (isBlank(value)) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const text = value.trim();
  return /^[-+]?\d{1,4}(\.\d{1,12})?$/.test(text) ? Number(text) : NaN;
}

/** A free text: `null` when blank, `undefined` when refused (control byte). */
function readText(value) {
  if (isBlank(value)) return null;
  if (typeof value !== 'string' || CONTROL.test(value)) return undefined;
  return value.trim().replace(/\s+/g, ' ');
}

/**
 * A list of routes, passes or terminals: each entry a WSDOT id (digits) or a
 * name (matched later against the names WSDOT sends). Comma or semicolon
 * separated, unique, bounded.
 */
export function readList(value, max) {
  if (isBlank(value)) return { entries: [] };
  if (typeof value !== 'string' || CONTROL.test(value)) return { error: 'list_invalid' };
  const entries = [];
  const seen = new Set();
  for (const part of value.split(/[,;]/)) {
    const text = part.trim().replace(/\s+/g, ' ');
    if (!text) continue;
    if ([...text].length > NAME_MAX) return { error: 'list_invalid' };
    const entry = /^\d{1,9}$/.test(text)
      ? { id: Number(text), text }
      : { name: text.toLowerCase(), text };
    const key = entry.id !== undefined ? `#${entry.id}` : entry.name;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  if (entries.length > max) return { error: 'list_too_many' };
  return { entries };
}

function readZone(raw, slot) {
  const keys = zoneKeys(slot);
  const lat = readNumber(raw[keys.latitude]);
  const lon = readNumber(raw[keys.longitude]);
  const errors = [];
  // An empty zone is off (every zone is optional).
  if (lat === null && lon === null) return {};
  if (lat === null || lon === null) {
    errors.push({ field: lat === null ? keys.latitude : keys.longitude, code: 'required' });
  }
  if (Number.isNaN(lat)) errors.push({ field: keys.latitude, code: 'not_a_number' });
  if (Number.isNaN(lon)) errors.push({ field: keys.longitude, code: 'not_a_number' });
  if (errors.length === 0) {
    const inside =
      lat >= WA_ENVELOPE.minLat &&
      lat <= WA_ENVELOPE.maxLat &&
      lon >= WA_ENVELOPE.minLon &&
      lon <= WA_ENVELOPE.maxLon;
    if (!inside) errors.push({ field: keys.latitude, code: 'outside_wa' });
  }
  let radius = readNumber(raw[keys.radius]);
  if (radius === null) radius = RADIUS_DEFAULT;
  if (Number.isNaN(radius) || radius < RADIUS_MIN || radius > RADIUS_MAX) {
    errors.push({ field: keys.radius, code: 'radius' });
  }
  const name = readText(raw[keys.name]);
  if (name === undefined || (name && [...name].length > NAME_MAX)) {
    errors.push({ field: keys.name, code: 'name_invalid' });
  }
  if (errors.length > 0) return { errors };
  return {
    zone: { slot, name: name || null, latitude: lat, longitude: lon, radiusKm: radius },
    errors: [],
  };
}

/**
 * The configuration the app runs with. `zones` and `lists` hold the valid
 * entries only; `errors` names each refused field (never its value).
 */
export function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const errors = [];
  const language = LANGUAGES.includes(source.language) ? source.language : 'en';

  let accessCode = null;
  if (isBlank(source.access_code)) errors.push({ field: 'access_code', code: 'required' });
  else if (typeof source.access_code !== 'string' || !CODE_PATTERN.test(source.access_code.trim()))
    errors.push({ field: 'access_code', code: 'code_invalid' });
  else accessCode = source.access_code.trim();

  let refreshMinutes = readNumber(source.refresh_minutes);
  if (refreshMinutes === null) refreshMinutes = REFRESH_DEFAULT;
  if (
    Number.isNaN(refreshMinutes) ||
    !Number.isInteger(refreshMinutes) ||
    refreshMinutes < REFRESH_MIN ||
    refreshMinutes > REFRESH_MAX
  ) {
    errors.push({ field: 'refresh_minutes', code: 'refresh' });
    refreshMinutes = REFRESH_DEFAULT;
  }

  const zones = [];
  for (const slot of ZONE_SLOTS) {
    const result = readZone(source, slot);
    if (result.zone) zones.push(result.zone);
    errors.push(...(result.errors ?? []));
  }
  const lists = {};
  for (const [kind, key] of Object.entries(LIST_KEYS)) {
    const result = readList(source[key], LIST_MAX[kind]);
    if (result.error) errors.push({ field: key, code: result.error });
    lists[kind] = result.entries ?? [];
  }
  return { language, accessCode, refreshMinutes, zones, lists, errors };
}

/** The sources this configuration needs, in reading order. */
export function neededSources(config) {
  const sources = [];
  if (config.zones.length > 0) sources.push('alerts');
  if (config.lists.travel.length > 0) sources.push('travel');
  if (config.lists.passes.length > 0) sources.push('passes');
  if (config.lists.ferries.length > 0) sources.push('ferries');
  return sources;
}
