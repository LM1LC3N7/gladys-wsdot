// -----------------------------------------------------------------------------
// What a device sees in what WSDOT sent: the alerts in effect inside a zone
// (circle around a point), the entry of a route, pass or terminal named by the
// user (id or name), and the values and texts published for each. Pure
// functions: no clock, no I/O (the reference time is passed in).
// -----------------------------------------------------------------------------

import { HIGH_PRIORITIES, SUMMARY_MAX } from './constants.js';
import { formatClock, t } from './i18n.js';

/** EventStatus values of an alert that is over. */
const CLOSED = /^(closed|cleared|inactive|ended)$/i;
const EARTH_KM = 6371.0088;
const rad = (deg) => (deg * Math.PI) / 180;

/** Great-circle distance between two points, in km. */
export function distanceKm(a, b) {
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Whether an alert is in effect at `at` (the server time): listed by WSDOT
 * (the service sends the current alerts), not marked closed, and started (or
 * no start). `EndTime` is only an estimate ("Estimated end time"): an alert
 * still listed past it still counts. Without a server time, the start is not
 * judged.
 */
export function inEffect(alert, at) {
  if (alert.status && CLOSED.test(alert.status)) return false;
  if (at === null) return true;
  if (alert.start !== null && alert.start > at) return false;
  return true;
}

/** The alerts in effect inside a zone, nearest first: `{ alert, distanceKm }`. */
export function matchZone(zone, alerts, at) {
  const matches = [];
  for (const alert of alerts) {
    if (!inEffect(alert, at)) continue;
    const d = Math.min(...alert.points.map((p) => distanceKm(zone, p)));
    if (d <= zone.radiusKm) matches.push({ alert, distanceKm: d });
  }
  return matches.sort((a, b) => a.distanceKm - b.distanceKm || a.alert.id - b.alert.id);
}

export const isHigh = (alert) => HIGH_PRIORITIES.includes(alert.priority);

export function zoneCounts(matches) {
  return {
    alerts: matches.length,
    high: matches.filter((m) => isHigh(m.alert)).length,
  };
}

const cut = (text) => {
  const chars = [...text];
  return chars.length > SUMMARY_MAX ? `${chars.slice(0, SUMMARY_MAX - 1).join('')}…` : text;
};

/** "2 alerts: I-90 Collision (Highest); SR 520 Construction..." bounded. */
export function zoneSummary(matches, language) {
  if (matches.length === 0) return t(language, 'noAlert');
  let text = `${t(language, 'alertCount', { count: matches.length })}:`;
  let shown = 0;
  for (const { alert } of matches) {
    const label = [alert.road, alert.headline ?? alert.category].filter(Boolean).join(' ');
    const part = `${shown === 0 ? ' ' : '; '}${label || alert.id}${alert.priority ? ` (${alert.priority})` : ''}`;
    const rest = matches.length - shown - 1;
    const tail = rest > 0 ? `; ${t(language, 'more', { count: rest })}` : '';
    if ([...text].length + [...part].length + [...tail].length > SUMMARY_MAX) break;
    text += part;
    shown += 1;
  }
  if (shown < matches.length) text += `; ${t(language, 'more', { count: matches.length - shown })}`;
  return cut(text);
}

/**
 * The items of a source matching what the user typed: an id matches the id;
 * a name matches the exact name (case ignored), else the one name holding
 * it. `{ found: [{ entry, id, name }], missing: [entry], ambiguous: [entry] }`.
 */
export function resolve(entries, catalog) {
  const found = [];
  const missing = [];
  const ambiguous = [];
  const names = Object.entries(catalog).map(([id, name]) => ({
    id: Number(id),
    name,
    key: String(name ?? '').toLowerCase(),
  }));
  const taken = new Set();
  for (const entry of entries) {
    let match = null;
    if (entry.id !== undefined) {
      const hit = names.find((n) => n.id === entry.id);
      // An id is a WSDOT id, followed even before WSDOT is read.
      match = hit ?? { id: entry.id, name: null };
    } else {
      const exact = names.filter((n) => n.key === entry.name);
      const partial = exact.length > 0 ? exact : names.filter((n) => n.key.includes(entry.name));
      if (partial.length === 1) match = partial[0];
      else if (partial.length > 1) {
        ambiguous.push(entry);
        continue;
      }
    }
    if (!match) {
      missing.push(entry);
      continue;
    }
    if (taken.has(match.id)) continue;
    taken.add(match.id);
    found.push({ entry, id: match.id, name: match.name });
  }
  return { found, missing, ambiguous };
}

/** The text of a pass report (WSDOT words, labels in the user's language). */
export function passText(pass, language) {
  const parts = [];
  if (pass.road) parts.push(`${t(language, 'road')}: ${pass.road}`);
  if (pass.weather) parts.push(`${t(language, 'weather')}: ${pass.weather}`);
  for (const r of pass.restrictions) parts.push(r.direction ? `${r.direction}: ${r.text}` : r.text);
  if (pass.advisory === true) parts.push(t(language, 'advisory'));
  return cut(parts.length > 0 ? parts.join('. ') : t(language, 'noReport'));
}

/**
 * The next sailings of a terminal at `at`: the drive-up spaces of the first
 * sailing not cancelled (known only when WSF shows them for exactly one
 * destination; several destinations or a hidden count: unknown, never 0),
 * and a text.
 */
export function terminalView(terminal, at, language) {
  const upcoming = terminal.departures.filter((d) => d.at >= at);
  if (upcoming.length === 0) return { driveUp: null, text: t(language, 'noSailing') };
  const next = upcoming.find((d) => !d.cancelled) ?? null;
  const shown = [];
  for (const d of upcoming.slice(0, 3)) {
    const head = `${formatClock(d.at, language)}${d.vessel ? ` (${d.vessel})` : ''}`;
    if (d.cancelled) {
      shown.push(`${head} ${t(language, 'cancelled')}`);
      continue;
    }
    const spaces = d.spaces.map((s) => {
      const where = s.name ? `${t(language, 'to', { name: s.name })}: ` : '';
      return s.driveUp === null
        ? `${where}${t(language, 'spacesHidden')}`
        : `${where}${t(language, 'spaces', { count: s.driveUp, max: s.max })}`;
    });
    shown.push(spaces.length > 0 ? `${head}, ${spaces.join(', ')}` : head);
    if (d === next) break;
  }
  const driveUp = next && next.spaces.length === 1 ? next.spaces[0].driveUp : null;
  return { driveUp, text: cut(shown.join('; ')) };
}
