// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, a scripted WSDOT and a virtual clock
// (gladys-testkit `testClock`: each clock read moves 1 µs, timers fire only
// through `advance`). WSDOT answers through `world[source](api, call)`: a JSON
// body (200), a Response, 'timeout' (never answers), 'network' (refused), or
// a promise of one of them (a slow answer). No real access code exists here:
// the answers follow the official documentation (WCF help pages) and the
// refusals seen from the VM without a code.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { WsdotApp } from '../../src/app.js';
import { registerHandlers } from '../../src/handlers.js';
import { normalizeConfig } from '../../src/config.js';
import { buildDevices } from '../../src/devices.js';
import { resolve } from '../../src/model.js';
import { createMemoryStore } from '../../src/store.js';
import { settle, testClock } from '../kit/clock.mjs';

export const SELECTOR = 'wsdot';
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
/** Noon in Seattle, 2026-11-27. */
export const START = Date.UTC(2026, 10, 27, 20, 0, 0);
/** A test access code, never a real one. */
export const CODE = 'a1b2c3d4-0000-4000-8000-feedfacecafe';

export const CONFIG = {
  access_code: CODE,
  zone1_name: 'Home',
  zone1_latitude: 47.6062,
  zone1_longitude: -122.3321,
  zone1_radius_km: 20,
  travel_times: 'Everett-Seattle',
  passes: 'Snoqualmie',
  ferry_terminals: '7',
};

/** A WCF date as the API writes it. */
export const wcf = (ms) => (ms === null ? null : `/Date(${Math.round(ms)}-0800)/`);

/** A highway alert (documented shape), near downtown Seattle by default. */
export function alert(id, over = {}, at = START) {
  const { latitude = 47.61, longitude = -122.33, ...rest } = over;
  const place = (lat, lon) => ({
    Description: 'At milepost',
    Direction: 'N',
    Latitude: lat,
    Longitude: lon,
    MilePost: 165.2,
    RoadName: '005',
  });
  return {
    AlertID: id,
    County: 'King',
    EndRoadwayLocation: place(latitude, longitude),
    EndTime: null,
    EventCategory: 'Collision',
    EventStatus: 'Open',
    ExtendedDescription: '',
    HeadlineDescription: `Collision ${id} blocking the right lane.`,
    LastUpdatedTime: wcf(at - 10 * MINUTE),
    Priority: 'Medium',
    Region: 'Northwest',
    StartRoadwayLocation: place(latitude, longitude),
    StartTime: wcf(at - 30 * MINUTE),
    ...rest,
  };
}

export function travel(id, name, over = {}, at = START) {
  return {
    AverageTime: 28,
    CurrentTime: 35,
    Description: `${name} using I-5`,
    Distance: 23.4,
    EndPoint: { Description: 'I-5 @ University', Latitude: 47.6, Longitude: -122.33 },
    Name: name,
    StartPoint: { Description: 'I-5 @ 41st', Latitude: 47.96, Longitude: -122.2 },
    TimeUpdated: wcf(at - 2 * MINUTE),
    TravelTimeID: id,
    ...over,
  };
}

export function pass(id, name, over = {}, at = START) {
  return {
    DateUpdated: wcf(at - HOUR),
    ElevationInFeet: 3022,
    Latitude: 47.4245,
    Longitude: -121.4136,
    MountainPassId: id,
    MountainPassName: name,
    RestrictionOne: { RestrictionText: 'Traction tires advised.', TravelDirection: 'Eastbound' },
    RestrictionTwo: { RestrictionText: 'No restrictions.', TravelDirection: 'Westbound' },
    RoadCondition: 'Compact snow and ice.',
    TemperatureInFahrenheit: 28,
    TravelAdvisoryActive: false,
    WeatherCondition: 'Light snow.',
    ...over,
  };
}

export function sailing(at, over = {}, spaces) {
  return {
    Departure: wcf(at),
    IsCancelled: false,
    VesselID: 2,
    VesselName: 'Wenatchee',
    MaxSpaceCount: 202,
    SpaceForArrivalTerminals: spaces ?? [
      {
        TerminalID: 3,
        TerminalName: 'Bainbridge Island',
        VesselID: 2,
        VesselName: 'Wenatchee',
        DisplayReservableSpace: false,
        ReservableSpaceCount: null,
        ReservableSpaceHexColor: null,
        DisplayDriveUpSpace: true,
        DriveUpSpaceCount: 45,
        DriveUpSpaceHexColor: '#00FF00',
        MaxSpaceCount: 202,
        ArrivalTerminalIDs: [3],
      },
    ],
    ...over,
  };
}

export function terminal(id, name, departures, at = START) {
  return {
    TerminalID: id,
    TerminalSubjectID: 111,
    RegionID: 4,
    TerminalName: name,
    TerminalAbbrev: 'P52',
    SortSeq: 20,
    DepartingSpaces: departures ?? [sailing(at + 25 * MINUTE), sailing(at + 95 * MINUTE)],
    IsNoFareCollected: false,
    NoFareCollectedMsg: null,
  };
}

/** The default world: answers dated by the virtual clock. */
export function defaultWorld() {
  return {
    alerts: (api) => {
      const at = api.clock.wall();
      return [
        alert(1, { Priority: 'Highest' }, at),
        alert(2, {}, at),
        // Spokane: outside the zone.
        alert(3, { latitude: 47.66, longitude: -117.43 }, at),
      ];
    },
    travel: (api) => {
      const at = api.clock.wall();
      return [travel(2, 'Everett-Seattle', {}, at), travel(5, 'Seattle-Bellevue', {}, at)];
    },
    passes: (api) => {
      const at = api.clock.wall();
      return [
        pass(11, 'Snoqualmie Pass I-90', {}, at),
        pass(12, 'Stevens Pass US 2', {}, at),
        pass(13, 'White Pass US 12', {}, at),
      ];
    },
    ferries: (api) => {
      const at = api.clock.wall();
      return [terminal(7, 'Seattle', undefined, at), terminal(3, 'Bainbridge Island', [], at)];
    },
  };
}

/** The catalog WSDOT names give in the default world. */
export const CATALOG = {
  travel: { 2: 'Everett-Seattle', 5: 'Seattle-Bellevue' },
  passes: { 11: 'Snoqualmie Pass I-90', 12: 'Stevens Pass US 2', 13: 'White Pass US 12' },
  ferries: { 7: 'Seattle', 3: 'Bainbridge Island' },
};

export function json(body, { status = 200, date, headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(date === null ? {} : { date: new Date(date).toUTCString() }),
      ...headers,
    },
  });
}

export function text(status, body, date, headers = {}) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html', date: new Date(date).toUTCString(), ...headers },
  });
}

/** The refusals seen from the VM (2026-11-27). */
export const refusal = {
  missing: (api) =>
    text(
      401,
      '﻿<!DOCTYPE html><html><head><title>Unathenticated</title></head><body>The supplied access code was missing or invalid.</body></html>',
      api.clock.wall(),
    ),
  traffic: (api) => text(400, 'Bad Request', api.clock.wall()),
  ferries: (api) =>
    json(
      {
        Message:
          "Use of WSDOT Traveler API failed.  Please make sure you've registered (at this location https://wsdot.wa.gov/traffic/api/) for a developer Access Code.  This value should then be passed with every service request.",
      },
      { status: 400, date: api.clock.wall() },
    ),
};

export function sourceOf(url) {
  if (url.includes('/HighwayAlerts/')) return 'alerts';
  if (url.includes('/TravelTimes/')) return 'travel';
  if (url.includes('/MountainPassConditions/')) return 'passes';
  if (url.includes('/terminalsailingspace')) return 'ferries';
  throw new Error(`unexpected URL ${url}`);
}

const abortable = (signal, kind) =>
  new Promise((_, reject) => {
    if (kind === 'network') reject(new TypeError('fetch failed'));
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

/** A scripted WSDOT: every request is recorded with the virtual time. */
export function createApi(world = {}) {
  const api = { world: { ...defaultWorld(), ...world }, calls: [], open: 0, peak: 0, clock: null };
  api.fetch = async (url, init) => {
    const source = sourceOf(String(url));
    const call = { url: String(url), source, init, at: api.clock.elapsed, wall: api.clock.wall() };
    api.calls.push(call);
    api.open += 1;
    api.peak = Math.max(api.peak, api.open);
    try {
      const answer = await api.world[source](api, call);
      if (answer === 'timeout' || answer === 'network')
        return await abortable(init?.signal, answer);
      if (answer instanceof Response) return answer;
      return json(answer, { date: api.clock.wall() });
    } finally {
      api.open -= 1;
    }
  };
  api.count = (source) => api.calls.filter((c) => c.source === source).length;
  return api;
}

/** The devices of a configuration as created by the user in Gladys. */
export function createdDevices(config, catalog = CATALOG) {
  const gladys = createFakeGladys({ selector: SELECTOR });
  const c = normalizeConfig(config);
  const resolved = {};
  for (const kind of ['travel', 'passes', 'ferries']) {
    resolved[kind] = resolve(c.lists[kind], catalog[kind] ?? {}).found;
  }
  return buildDevices(gladys, c, resolved);
}

export async function setup({
  config = CONFIG,
  devices,
  store = createMemoryStore(),
  api = createApi(),
  created = true,
  start = START,
  wall = { offset: 0 },
} = {}) {
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config,
    devices: devices ?? (created ? createdDevices(config) : []),
  });
  await gladys.connect();
  const clock = testClock({ start });
  clock.wall = () => clock.now() + wall.offset;
  api.clock = clock;
  const lines = [];
  const log = (...args) => lines.push(args.map(String).join(' '));
  const app = new WsdotApp({
    gladys,
    logger: { lines, info: log, warn: log, error: log, debug: log },
    now: () => clock.wall(),
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
    fetchImpl: api.fetch,
  });
  const logger = { lines, info: log, warn: log, error: log, debug: log };
  registerHandlers(gladys, app, logger);
  const wait = async (ms) => {
    await clock.advance(ms);
    await settle(10);
  };
  const begin = async (cfg = config) => {
    await app.start(cfg);
    await wait(0);
    // The four requests of a first round, 2 s apart.
    await wait(10 * SECOND);
    await app.drained();
  };
  /** Virtual time moved 1 s at a time until `cond()` or `max` ms (bounded, never hangs). */
  const until = async (cond, max) => {
    for (let spent = 0; spent < max && !cond(); spent += SECOND) await wait(SECOND);
  };
  return { app, gladys, fake: gladys.fake, clock, store, api, wait, until, begin, lines, wall };
}

/** The values published for a feature, in order. */
export const published = (fake, id) =>
  fake.states
    .filter((s) => s.device_feature_external_id === id)
    .map((s) => (s.text !== undefined ? s.text : s.state));

export const F = (type, id, key) => `ext:${SELECTOR}:${type}:${id}:${key}`;

/** Rejects after `ms` of real time: a test fails, never hangs. */
export function within(promise, ms = 5000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`not settled within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
