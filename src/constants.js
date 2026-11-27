// -----------------------------------------------------------------------------
// The fixed values of the integration: the WSDOT Traveler Information API, its
// pace, the bounds of what is read, and the keys shared with the manifest.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** The WSDOT Traveler Information API (highways) and the WSF API (ferries). */
export const TRAFFIC_BASE = 'https://wsdot.wa.gov/Traffic/api';
export const FERRIES_BASE = 'https://www.wsdot.wa.gov/ferries/api';

/** An honest User-Agent naming the integration, never a browser's. */
export const USER_AGENT = `gladys-wsdot/${pkg.version} (+https://github.com/LM1LC3N7/gladys-wsdot)`;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/**
 * The four sources, each read with ONE request for the whole state (grouped
 * reads: never one request per zone, route, pass or terminal).
 */
export const SOURCES = Object.freeze(['alerts', 'travel', 'passes', 'ferries']);

/** Between the starts of two requests, whatever the source. */
export const REQUEST_GAP = 2 * SECOND;
/** One request never lasts longer (connection, answer and body). */
export const REQUEST_TIMEOUT = 30 * SECOND;
/** A body larger than this is cut before it is read in full (memory bound). */
export const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** Items read per answer; an answer holding more is refused. */
export const MAX_ITEMS = 5000;
/** The body of a refusal (401/400) is read up to this size only. */
export const ERROR_BODY_MAX = 4096;

/** The read interval, in minutes (config `refresh_minutes`). */
export const REFRESH_DEFAULT = 10;
export const REFRESH_MIN = 5;
export const REFRESH_MAX = 60;
/**
 * The pass reports change a few times a day (crew reports): read every 30
 * minutes at most often, whatever the interval.
 */
export const PASSES_MIN_INTERVAL = 30 * MINUTE;
/** The ferry sailing space changes every few seconds (WSF): 15 minutes at most. */
export const FERRIES_MAX_INTERVAL = 15 * MINUTE;

/** Pauses after a 429, a 5xx or another unexpected answer, doubled, bounded. */
export const PAUSE_429_FIRST = 10 * MINUTE;
export const PAUSE_5XX_FIRST = 2 * MINUTE;
export const PAUSE_MIN = MINUTE;
export const PAUSE_MAX = 6 * HOUR;
export const PAUSE_LEVEL_MAX = 30;

/** `getConfig()` failing on a connection: retried forever, spaced out. */
export const CONFIG_RETRY_FIRST = 5 * SECOND;
export const CONFIG_RETRY_MAX = 5 * MINUTE;

/** /data: one save never waited for longer; an unreadable file read again. */
export const SAVE_BOUND = 2 * SECOND;
export const LOAD_BOUND = 2 * SECOND;
export const RELOAD_EVERY = 10 * SECOND;

/** Data older than this (source time) is never published. */
export const TRAVEL_STALE = 2 * HOUR;
export const PASS_STALE = 24 * HOUR;
/** A source whose last success is older than this is said stale. */
export const STALE_AFTER = 2 * HOUR;
/** An alert older than this is never announced as new to the scenes. */
export const FRESH_ALERT = 2 * HOUR;
/** A server `Date` further than this from the local clock is not believed. */
export const DATE_SANITY = 24 * HOUR;
/** Alert ids remembered per zone (scene trigger), and for how long. */
export const SEEN_MAX = 2000;
export const SEEN_KEEP = 7 * 24 * HOUR;
/** Scene events fired per zone and per read, at most. */
export const SCENE_EVENTS_PER_READ = 10;

/** Watch zones of the highway alerts (one Gladys device each). */
export const ZONE_SLOTS = [1, 2, 3];
export const RADIUS_DEFAULT = 20;
export const RADIUS_MIN = 1;
export const RADIUS_MAX = 100;
export const NAME_MAX = 60;
/** Washington State and its borders (the API has nothing elsewhere). */
export const WA_ENVELOPE = { minLat: 45.4, maxLat: 49.1, minLon: -124.9, maxLon: -116.8 };

/** Items followed per source (travel time routes, passes, ferry terminals). */
export const LIST_MAX = Object.freeze({ travel: 6, passes: 4, ferries: 4 });
/** Names remembered per source to resolve what the user typed. */
export const CATALOG_MAX = 1000;

/** Counters are bounded. */
export const MAX_COUNT = MAX_ITEMS;
export const MAX_MINUTES = 24 * 60;
export const MAX_SPACES = 1000;
/** Texts published on a device, and handed to a scene, in characters. */
export const SUMMARY_MAX = 600;
export const SCENE_TEXT_MAX = 900;

export const DEVICE_TYPES = Object.freeze({
  zone: 'zone',
  travel: 'route',
  passes: 'pass',
  ferries: 'terminal',
});
export const FEATURES = Object.freeze({
  ALERTS: 'alerts',
  HIGH: 'high_priority',
  SUMMARY: 'summary',
  CURRENT: 'current_minutes',
  AVERAGE: 'average_minutes',
  TEMPERATURE: 'temperature',
  CONDITIONS: 'conditions',
  DRIVE_UP: 'drive_up_spaces',
  NEXT_SAILING: 'next_sailing',
});

export const ACTIONS = Object.freeze({ TEST: 'test' });
export const SCENE_TRIGGER = 'new_alert';
/** WSDOT alert priorities (documented as a string; these are the values seen). */
export const PRIORITIES = Object.freeze(['Highest', 'High', 'Medium', 'Low', 'Lowest']);
export const HIGH_PRIORITIES = Object.freeze(['Highest', 'High']);

/** The time zone of Washington State, for the times shown. */
export const TIME_ZONE = 'America/Los_Angeles';

export const STATE_FILE = '/data/wsdot-state.json';
