// -----------------------------------------------------------------------------
// The WSDOT Traveler Information API: one bounded GET per source (the whole
// state at once), read with an honest User-Agent, an explicit JSON Accept, a
// bounded time and a bounded body (cut before it is read in full), then each
// item read strictly into a small object. Nothing here retries, waits or keeps
// state: the app paces the requests and decides.
//
// Written from the official documentation (https://wsdot.wa.gov/traffic/api/,
// the WCF help pages of each service, https://www.wsdot.wa.gov/ferries/api/
// terminals/documentation/rest.html) and from the answers seen from here
// without an access code (2026-11-27): no code answers 401 ("The supplied
// access code was missing or invalid."), an unknown code answers 400 with the
// plain text body "Bad Request" on the traffic services and 400 with a JSON
// `Message` asking to register for an Access Code on the ferries services.
// Dates are WCF dates: `"/Date(928174800000-0700)/"` (milliseconds since the
// epoch, UTC; the offset is only informative).
//
// The access code travels in the query string (the API requires it there):
// no URL ever leaves this file in a log, a status or an error.
// -----------------------------------------------------------------------------

import {
  ERROR_BODY_MAX,
  FERRIES_BASE,
  MAX_BODY_BYTES,
  MAX_ITEMS,
  MAX_MINUTES,
  MAX_SPACES,
  PRIORITIES,
  REQUEST_TIMEOUT,
  TRAFFIC_BASE,
  USER_AGENT,
} from './constants.js';

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const TEXT_MAX = 2000;
const SHORT_MAX = 120;
const DEPARTURES_MAX = 60;
const SPACES_MAX = 12;

/** The URL of the one request of a source (the whole state). */
export function sourceUrl(source, accessCode, bases = {}) {
  const traffic = bases.traffic ?? TRAFFIC_BASE;
  const ferries = bases.ferries ?? FERRIES_BASE;
  const code = encodeURIComponent(accessCode);
  switch (source) {
    case 'alerts':
      return `${traffic}/HighwayAlerts/HighwayAlertsREST.svc/GetAlertsAsJson?AccessCode=${code}`;
    case 'travel':
      return `${traffic}/TravelTimes/TravelTimesREST.svc/GetTravelTimesAsJson?AccessCode=${code}`;
    case 'passes':
      return `${traffic}/MountainPassConditions/MountainPassConditionsREST.svc/GetMountainPassConditionsAsJson?AccessCode=${code}`;
    case 'ferries':
      return `${ferries}/terminals/rest/terminalsailingspace?apiaccesscode=${code}`;
    default:
      throw new Error('unknown source');
  }
}

/**
 * One GET. Resolves `{ ok: true, json, serverDate }` or `{ ok: false, kind,
 * status?, retryAfter?, serverDate }`, `kind` among `network`, `timeout`,
 * `denied` (the access code refused), `rate` (429), `server` (5xx), `http`
 * (other status, redirects included: never followed, the code stays here),
 * `format`, `too_big`. Never throws, never tells the URL.
 */
export async function getJson(url, { fetchImpl = fetch, timers = globalThis, signal } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  // A stop of the app aborts the request in flight.
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', () => controller.abort(), { once: true });
  const timer = timers.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch {
    timers.clearTimeout(timer);
    return { ok: false, kind: timedOut ? 'timeout' : 'network', serverDate: null };
  }
  const serverDate = readHttpDate(response.headers.get('date'));
  try {
    const status = response.status;
    if (status === 401) return { ok: false, kind: 'denied', status, serverDate };
    if (status === 400) {
      const text = await readBounded(response, ERROR_BODY_MAX).catch(() => null);
      return { ok: false, kind: isCodeRefusal(text) ? 'denied' : 'http', status, serverDate };
    }
    if (status === 429) {
      return {
        ok: false,
        kind: 'rate',
        status,
        retryAfter: readRetryAfter(response.headers.get('retry-after'), serverDate),
        serverDate,
      };
    }
    if (status >= 500 && status <= 599) {
      return {
        ok: false,
        kind: 'server',
        status,
        retryAfter: readRetryAfter(response.headers.get('retry-after'), serverDate),
        serverDate,
      };
    }
    if (status !== 200) return { ok: false, kind: 'http', status, serverDate };
    const type = response.headers.get('content-type') ?? '';
    if (!/\bjson\b/i.test(type)) return { ok: false, kind: 'format', status, serverDate };
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return { ok: false, kind: 'too_big', status, serverDate };
    }
    const text = await readBounded(response);
    if (text === null) return { ok: false, kind: 'too_big', status, serverDate };
    let json;
    try {
      // A BOM (ASP.NET pages of WSDOT carry one) is not part of the JSON.
      json = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      return { ok: false, kind: 'format', status, serverDate };
    }
    return { ok: true, json, serverDate };
  } catch {
    return { ok: false, kind: timedOut ? 'timeout' : 'network', serverDate };
  } finally {
    timers.clearTimeout(timer);
    // A body left unread is released, never kept open.
    response.body?.cancel?.().catch?.(() => {});
  }
}

/**
 * The two refusals of an access code documented or seen on a 400: the plain
 * "Bad Request" of the traffic services, the JSON `Message` of the ferries
 * services that asks to register for an Access Code.
 */
export function isCodeRefusal(text) {
  if (typeof text !== 'string') return false;
  const body = text.replace(/^\uFEFF/, '').trim();
  if (body === 'Bad Request') return true;
  try {
    const json = JSON.parse(body);
    return (
      !!json &&
      typeof json.Message === 'string' &&
      /access code/i.test(json.Message) &&
      /wsdot/i.test(json.Message)
    );
  } catch {
    return false;
  }
}

/** The body as text, or `null` past `max` bytes (the rest never read). */
async function readBounded(response, max = MAX_BODY_BYTES) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

/** An HTTP date (`Fri, 27 Nov 2026 11:14:33 GMT`) in ms, or `null`. */
export function readHttpDate(value) {
  if (
    typeof value !== 'string' ||
    !/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value.trim())
  ) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** `Retry-After` in ms (seconds or an HTTP date read against the server's). */
export function readRetryAfter(value, serverDate) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^\d{1,6}$/.test(text)) return Number(text) * 1000;
  const at = readHttpDate(text);
  if (at !== null && serverDate !== null) return Math.max(0, at - serverDate);
  return null;
}

const WCF_DATE = /^\/Date\((-?\d{1,15})([+-]\d{4})?\)\/$/;
/** Before this, a WCF date is a placeholder (DateTime.MinValue, 1970...). */
const DATE_FLOOR = Date.UTC(2000, 0, 1);
const DATE_CEIL = Date.UTC(2100, 0, 1);

/** A WCF date (`/Date(1795777800197-0800)/`) in ms, or `null`. */
export function readWcfDate(value) {
  if (typeof value !== 'string') return null;
  const match = WCF_DATE.exec(value.trim());
  if (!match) return null;
  const ms = Number(match[1]);
  return Number.isSafeInteger(ms) && ms >= DATE_FLOOR && ms < DATE_CEIL ? ms : null;
}

/** A text from WSDOT: control bytes made spaces, spaces collapsed, bounded. */
export function cleanText(value, max = TEXT_MAX) {
  if (typeof value !== 'string') return null;
  const text = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return [...text].slice(0, max).join('');
}

const isId = (value) => Number.isSafeInteger(value) && value > 0 && value <= 2 ** 31;

/** A strict integer within bounds, or `null` (a text, a decimal, out of range). */
function readInt(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function readPoint(location) {
  if (!location || typeof location !== 'object') return null;
  const lat = location.Latitude;
  const lon = location.Longitude;
  // 0/0 is the placeholder of a missing place; the bounds are Washington's
  // neighbourhood (the API serves the state and its borders only).
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < 40 || lat > 55 || lon < -130 || lon > -110) return null;
  return { latitude: lat, longitude: lon };
}

/**
 * The items of an answer: `{ items, skipped }`, or `null` when the answer is
 * not a list, holds too many items, or more than half of them cannot be read
 * (the format changed: nothing is published from it).
 */
function readList(json, readItem) {
  if (!Array.isArray(json) || json.length > MAX_ITEMS) return null;
  const items = [];
  let skipped = 0;
  for (const raw of json) {
    const item = raw && typeof raw === 'object' && !Array.isArray(raw) ? readItem(raw) : null;
    if (item) items.push(item);
    else skipped += 1;
  }
  if (json.length > 0 && skipped * 2 > json.length) return null;
  return { items, skipped };
}

export function readAlert(raw) {
  if (!isId(raw.AlertID)) return null;
  const start = readPoint(raw.StartRoadwayLocation);
  const end = readPoint(raw.EndRoadwayLocation);
  if (!start && !end) return null;
  const road = cleanText(raw.StartRoadwayLocation?.RoadName, SHORT_MAX);
  const priority = cleanText(raw.Priority, SHORT_MAX);
  return {
    id: raw.AlertID,
    points: [start, end].filter(Boolean),
    road,
    headline: cleanText(raw.HeadlineDescription),
    category: cleanText(raw.EventCategory, SHORT_MAX),
    // The documentation writes the priorities in lower case, the samples
    // capitalised: compared without case, published in the manifest's spelling.
    priority: PRIORITIES.find((p) => p.toLowerCase() === priority?.toLowerCase()) ?? priority,
    status: cleanText(raw.EventStatus, SHORT_MAX),
    start: readWcfDate(raw.StartTime),
    end: readWcfDate(raw.EndTime),
    updated: readWcfDate(raw.LastUpdatedTime),
  };
}

export function readTravelTime(raw) {
  if (!isId(raw.TravelTimeID)) return null;
  // 0 minutes is no travel time (no data on the route), never a measure.
  const minutes = (value) => readInt(value, 1, MAX_MINUTES);
  return {
    id: raw.TravelTimeID,
    name: cleanText(raw.Name, SHORT_MAX),
    description: cleanText(raw.Description, SHORT_MAX),
    current: minutes(raw.CurrentTime),
    average: minutes(raw.AverageTime),
    updated: readWcfDate(raw.TimeUpdated),
  };
}

export function readPass(raw) {
  if (!isId(raw.MountainPassId)) return null;
  const restrictions = [];
  for (const key of ['RestrictionOne', 'RestrictionTwo']) {
    const r = raw[key];
    const text = cleanText(r?.RestrictionText, 300);
    if (text) restrictions.push({ direction: cleanText(r.TravelDirection, 40), text });
  }
  return {
    id: raw.MountainPassId,
    name: cleanText(raw.MountainPassName, SHORT_MAX),
    updated: readWcfDate(raw.DateUpdated),
    // Nullable in the schema: null stays unknown, never 0.
    temperatureF: readInt(raw.TemperatureInFahrenheit, -80, 140),
    road: cleanText(raw.RoadCondition, 300),
    weather: cleanText(raw.WeatherCondition, 300),
    restrictions,
    advisory: typeof raw.TravelAdvisoryActive === 'boolean' ? raw.TravelAdvisoryActive : null,
  };
}

function readSpace(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const arrivals = Array.isArray(raw.ArrivalTerminalIDs)
    ? raw.ArrivalTerminalIDs.filter(isId).slice(0, SPACES_MAX)
    : [];
  return {
    terminalId: isId(raw.TerminalID) ? raw.TerminalID : null,
    name: cleanText(raw.TerminalName, SHORT_MAX),
    // Shown by WSF only when DisplayDriveUpSpace is true: otherwise unknown.
    driveUp:
      raw.DisplayDriveUpSpace === true ? readInt(raw.DriveUpSpaceCount, 0, MAX_SPACES) : null,
    max: readInt(raw.MaxSpaceCount, 1, MAX_SPACES),
    arrivals,
  };
}

export function readTerminal(raw) {
  if (!isId(raw.TerminalID)) return null;
  if (raw.DepartingSpaces !== null && !Array.isArray(raw.DepartingSpaces)) return null;
  const departures = [];
  for (const d of (raw.DepartingSpaces ?? []).slice(0, DEPARTURES_MAX)) {
    if (!d || typeof d !== 'object') continue;
    const at = readWcfDate(d.Departure);
    if (at === null) continue;
    const spaces = Array.isArray(d.SpaceForArrivalTerminals)
      ? d.SpaceForArrivalTerminals.slice(0, SPACES_MAX).map(readSpace).filter(Boolean)
      : [];
    departures.push({
      at,
      cancelled: d.IsCancelled === true,
      vessel: cleanText(d.VesselName, SHORT_MAX),
      spaces,
    });
  }
  departures.sort((a, b) => a.at - b.at);
  return { id: raw.TerminalID, name: cleanText(raw.TerminalName, SHORT_MAX), departures };
}

const READERS = {
  alerts: readAlert,
  travel: readTravelTime,
  passes: readPass,
  ferries: readTerminal,
};

/** The items of the answer of a source, or `null` (see `readList`). */
export function readSource(source, json) {
  return readList(json, READERS[source]);
}
