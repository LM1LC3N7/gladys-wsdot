// -----------------------------------------------------------------------------
// The app end to end on the fake Gladys, a scripted WSDOT and a virtual clock:
// grouped reads, pace, values and their freshness, unknown values, scene
// trigger, pauses per source, refusal of the access code, /data.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeFingerprints } from '../src/app.js';
import { createMemoryStore } from '../src/store.js';
import {
  CODE,
  CONFIG,
  F,
  HOUR,
  MINUTE,
  SECOND,
  alert,
  createApi,
  createdDevices,
  json,
  pass,
  published,
  refusal,
  sailing,
  setup,
  terminal,
  text,
  travel,
  wcf,
  within,
} from './helpers/setup.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const ZONE = (key) => F('zone', 1, key);

test('first round: one request per source, 2 s apart, values of every device', async () => {
  const t = await setup();
  await t.begin();
  const { api, fake } = t;
  assert.deepEqual(
    api.calls.map((c) => c.source),
    ['alerts', 'travel', 'passes', 'ferries'],
  );
  assert.equal(api.peak, 1, 'one request at a time');
  for (let i = 1; i < api.calls.length; i += 1) {
    assert.ok(api.calls[i].at - api.calls[i - 1].at >= 2 * SECOND);
  }
  const [first] = api.calls;
  assert.match(first.url, /^https:\/\/wsdot\.wa\.gov\/Traffic\/api\/HighwayAlerts\//);
  assert.ok(first.url.endsWith(`AccessCode=${CODE}`));
  assert.match(api.calls[3].url, /^https:\/\/www\.wsdot\.wa\.gov\/ferries\/api\/terminals\/rest\//);
  assert.equal(first.init.headers.Accept, 'application/json');
  assert.match(
    first.init.headers['User-Agent'],
    new RegExp(`^gladys-wsdot/${pkg.version.replaceAll('.', '\\.')} \\(\\+https://github`),
  );
  assert.equal(first.init.redirect, 'manual');

  assert.deepEqual(published(fake, ZONE('alerts')), [2]);
  assert.deepEqual(published(fake, ZONE('high_priority')), [1]);
  assert.match(fake.lastState(ZONE('summary')), /^2 alerts: 005 Collision 1/);
  assert.deepEqual(published(fake, F('route', 2, 'current_minutes')), [35]);
  assert.deepEqual(published(fake, F('route', 2, 'average_minutes')), [28]);
  assert.deepEqual(published(fake, F('pass', 11, 'temperature')), [28]);
  assert.match(fake.lastState(F('pass', 11, 'conditions')), /Compact snow.*Eastbound: Traction/);
  assert.deepEqual(published(fake, F('terminal', 7, 'drive_up_spaces')), [45]);
  assert.match(fake.lastState(F('terminal', 7, 'next_sailing')), /^12:25 \(Wenatchee\), to Bain/);
  assert.equal(fake.connectionStatus.connected, true);
  assert.match(fake.connectionStatus.message.en, /Home: 2 alert\(s\), 1 high priority/);

  // The access code: never in a log, a status, a state or /data.
  const everything = JSON.stringify([t.lines, fake.connectionStatuses, fake.states, t.store.data]);
  assert.ok(!everything.includes(CODE));
  assert.ok(!everything.includes('a1b2c3d4'));
  await t.app.stop();
});

test('pace: each source at its interval, passes every 30 min, never sooner', async () => {
  const t = await setup({ config: { ...CONFIG, refresh_minutes: 10 } });
  await t.begin();
  await t.wait(10 * MINUTE - 20 * SECOND);
  assert.equal(t.api.calls.length, 4, 'nothing before the interval');
  await t.wait(30 * SECOND);
  assert.equal(t.api.count('alerts'), 2);
  assert.equal(t.api.count('travel'), 2);
  assert.equal(t.api.count('ferries'), 2);
  assert.equal(t.api.count('passes'), 1, 'passes: 30 min');
  await t.wait(20 * MINUTE);
  assert.equal(t.api.count('alerts'), 4);
  assert.equal(t.api.count('passes'), 2);
  // Discovery, the test button, an unchanged configuration: no read.
  await t.fake.scanRequest();
  await t.fake.action('test');
  await t.fake.configUpdated(CONFIG);
  await t.app.idle();
  await t.wait(SECOND);
  assert.equal(t.api.calls.length, 4 + 3 + 3 + 4);
  await t.app.stop();
  assert.equal(t.clock.pending, 0, 'no timer left after stop');
});

test('a zone added is evaluated against the alerts already read: no request', async () => {
  const t = await setup();
  await t.begin();
  const calls = t.api.calls.length;
  await t.fake.configUpdated({
    ...CONFIG,
    zone2_name: 'Spokane',
    zone2_latitude: 47.66,
    zone2_longitude: -117.42,
  });
  await t.app.idle();
  await t.wait(SECOND);
  await t.app.drained();
  assert.equal(t.api.calls.length, calls);
  assert.match(t.fake.connectionStatus.message.en, /Spokane: 1 alert\(s\)/);
  await t.app.stop();
});

test('restart: /data tells the last attempt; unreadable /data waits 5 min and is never written', async () => {
  const store = createMemoryStore();
  const t = await setup({ store });
  await t.begin();
  await t.app.stop();
  assert.ok(store.data.sources.alerts.lastAttemptAt > 0);

  const t2 = await setup({ store, start: t.clock.wall() + 3 * MINUTE });
  await t2.app.start(CONFIG);
  await t2.wait(7 * MINUTE - 10 * SECOND);
  assert.equal(t2.api.calls.length, 0, 'not before the interval');
  await t2.wait(20 * SECOND);
  assert.ok(t2.api.count('alerts') >= 1);
  assert.equal(t2.api.count('passes'), 0, 'passes: 30 min after the last attempt');
  await t2.app.stop();

  const bad = createMemoryStore({ untouched: true }, { status: 'unreadable' });
  const t3 = await setup({ store: bad });
  await t3.app.start(CONFIG);
  await t3.wait(5 * MINUTE - 10 * SECOND);
  assert.equal(t3.api.calls.length, 0, 'unreadable /data: 5 min first');
  await t3.wait(20 * SECOND);
  assert.equal(t3.api.count('alerts'), 1);
  assert.equal(bad.saves, 0, 'never overwritten');
  assert.ok(bad.loads >= 2, 'read again on its own timer');
  assert.match(t3.fake.connectionStatus.message.en, /unreadable: left untouched/);
  // Readable again: merged, then written.
  bad.status = undefined;
  await t3.wait(11 * SECOND);
  assert.ok(bad.saves >= 1);
  assert.ok(bad.data.sources.alerts.lastAttemptAt > 0);
  await t3.app.stop();
});

test('a /data date in the future is not believed', async () => {
  const store = createMemoryStore({ sources: { alerts: { lastAttemptAt: Date.UTC(2030, 0, 1) } } });
  const t = await setup({ store });
  await t.app.start(CONFIG);
  await t.wait(4 * MINUTE);
  assert.equal(t.api.calls.length, 0);
  await t.wait(2 * MINUTE);
  assert.ok(t.api.calls.length >= 1);
  await t.app.stop();
});

test('a 5xx pauses its source only; the others keep their interval', async () => {
  let fail = true;
  const api = createApi({
    travel: (a) => (fail ? text(503, 'busy', a.clock.wall()) : [travel(2, 'Everett-Seattle')]),
  });
  const store = createMemoryStore();
  const t = await setup({ api, store, config: { ...CONFIG, refresh_minutes: 5 } });
  await t.begin();
  assert.equal(api.count('travel'), 1);
  const pause = store.data.sources.travel.pause;
  assert.equal(pause.kind, 'server');
  assert.equal(pause.status, 503);
  assert.match(
    t.fake.connectionStatus.message.en,
    /Travel times: WSDOT server error \(HTTP 503\), paused/,
  );
  assert.equal(published(t.fake, F('route', 2, 'current_minutes')).length, 0);
  // 2 min pause < 5 min interval: read again at the interval.
  await t.wait(5 * MINUTE);
  assert.equal(api.count('alerts'), 2);
  assert.equal(api.count('travel'), 2);
  // Doubled: 4 min, then 8 min (beyond the interval).
  await t.wait(5 * MINUTE);
  assert.equal(api.count('travel'), 3);
  await t.wait(5 * MINUTE);
  assert.equal(api.count('alerts'), 4);
  assert.equal(api.count('travel'), 3, 'third pause: 8 min > interval');
  fail = false;
  // Read at the end of the pause (18 min), not at the next interval (20 min).
  await t.wait(3 * MINUTE + 30 * SECOND);
  assert.equal(api.count('alerts'), 4);
  assert.equal(api.count('travel'), 4, 'read when the pause ends');
  assert.equal(store.data.sources.travel.pause, undefined, 'a success ends the pause');
  await t.app.stop();
});

test('429 with Retry-After: the pause follows it, kept in /data across a restart', async () => {
  const api = createApi({
    alerts: (a) =>
      json({}, { status: 429, date: a.clock.wall(), headers: { 'retry-after': '3600' } }),
  });
  const store = createMemoryStore();
  const t = await setup({ api, store });
  await t.begin();
  const until = store.data.sources.alerts.pause.until;
  assert.ok(Math.abs(until - (api.calls[0].wall + HOUR)) < 5 * SECOND);
  await t.app.stop();
  const api2 = createApi();
  const t2 = await setup({ api: api2, store, start: t.clock.wall() + 20 * MINUTE });
  await t2.app.start(CONFIG);
  await t2.wait(30 * MINUTE);
  assert.equal(api2.count('alerts'), 0, 'still paused');
  assert.ok(api2.count('travel') >= 1, 'the others read');
  await t2.wait(15 * MINUTE);
  assert.equal(api2.count('alerts'), 1);
  await t2.app.stop();
});

test('a redirect is never followed: the code stays at WSDOT', async () => {
  const api = createApi({
    alerts: (a) =>
      new Response(null, {
        status: 302,
        headers: {
          location: 'https://elsewhere.example/',
          date: new Date(a.clock.wall()).toUTCString(),
        },
      }),
  });
  const t = await setup({ api });
  await t.begin();
  assert.equal(api.calls.length, 4);
  assert.match(t.fake.connectionStatus.message.en, /unexpected answer from WSDOT \(HTTP 302\)/i);
  await t.app.stop();
});

test('refusal: every source refuses the code; nothing more until a new code', async () => {
  const api = createApi({
    alerts: refusal.missing,
    travel: refusal.traffic,
    passes: refusal.traffic,
    ferries: refusal.ferries,
  });
  // A random salt: the new code is told from the refused one whatever their fingerprints.
  const store = createMemoryStore();
  const t = await setup({ api, store });
  await t.begin();
  assert.equal(api.calls.length, 4);
  assert.deepEqual(Object.keys(store.data.refused).sort(), ['at', 'fp', 'fp2']);
  assert.match(store.data.refused.fp + store.data.refused.fp2, /^[0-9a-f]{4}$/);
  assert.equal(t.fake.connectionStatus.connected, false);
  assert.match(t.fake.connectionStatus.message.en, /WSDOT refused the access code/);
  await t.wait(3 * HOUR);
  assert.equal(api.calls.length, 4, 'no automatic try');
  await t.app.stop();

  // Restart with the same code: still refused, nothing sent.
  const t2 = await setup({ api, store, start: t.clock.wall() + HOUR });
  await t2.app.start(CONFIG);
  await t2.wait(HOUR);
  assert.equal(api.calls.length, 4);
  // A new code: tried at once.
  api.world = createApi().world;
  await t2.fake.configUpdated({ ...CONFIG, access_code: 'ffffffff-1111-4111-8111-000000000000' });
  await t2.app.idle();
  await t2.until(() => api.calls.length >= 8, 20 * SECOND);
  assert.equal(api.calls.length, 8);
  assert.equal(store.data.refused, null);
  assert.equal(t2.fake.connectionStatus.connected, true);
  const all = JSON.stringify([t.lines, t2.lines, store.data, t2.fake.connectionStatuses]);
  assert.ok(!all.includes(CODE) && !all.includes('ffffffff-1111'));
  await t2.app.stop();
});

test('refusal: the button tries once, then not before 5 minutes', async () => {
  const api = createApi({
    alerts: refusal.missing,
    travel: refusal.traffic,
    passes: refusal.traffic,
    ferries: refusal.ferries,
  });
  const t = await setup({ api });
  await t.begin();
  assert.equal(api.calls.length, 4);
  let ack = await within(t.fake.action('test'));
  assert.match(JSON.stringify(ack), /retryLater|less than 5 minutes/);
  await t.wait(5 * MINUTE);
  ack = await within(t.fake.action('test'));
  assert.match(JSON.stringify(ack), /tried again now/);
  await t.wait(10 * SECOND);
  assert.equal(api.calls.length, 8, 'one try: one round');
  await t.wait(HOUR);
  assert.equal(api.calls.length, 8, 'refused again: no more');
  await t.app.stop();
});

test('a code refused by one service while another accepts it is not a refusal', async () => {
  const api = createApi({ ferries: refusal.ferries });
  const store = createMemoryStore();
  const t = await setup({ api, store });
  await t.begin();
  assert.equal(store.data.refused, null);
  assert.equal(store.data.sources.ferries.pause.kind, 'denied');
  assert.equal(t.fake.connectionStatus.connected, true);
  assert.match(
    t.fake.connectionStatus.message.en,
    /Ferries: access code not accepted on this service \(HTTP 400\), paused/i,
  );
  await t.app.stop();
});

test('unknown values are never published as 0', async () => {
  const api = createApi({
    travel: () => [travel(2, 'Everett-Seattle', { CurrentTime: 0, AverageTime: 0 })],
    passes: () => [pass(11, 'Snoqualmie Pass I-90', { TemperatureInFahrenheit: null })],
    ferries: (a) => {
      const at = a.clock.wall();
      const hidden = sailing(at + 20 * MINUTE);
      hidden.SpaceForArrivalTerminals[0].DisplayDriveUpSpace = false;
      return [terminal(7, 'Seattle', [hidden], at)];
    },
  });
  const t = await setup({ api });
  await t.begin();
  assert.deepEqual(published(t.fake, F('route', 2, 'current_minutes')), []);
  assert.deepEqual(published(t.fake, F('route', 2, 'average_minutes')), []);
  assert.deepEqual(published(t.fake, F('pass', 11, 'temperature')), []);
  assert.equal(published(t.fake, F('pass', 11, 'conditions')).length, 1);
  assert.deepEqual(published(t.fake, F('terminal', 7, 'drive_up_spaces')), []);
  assert.match(t.fake.lastState(F('terminal', 7, 'next_sailing')), /drive-up space not shown/);
  await t.app.stop();
});

test('ferries: several destinations or a cancelled sailing: the right count or none', async () => {
  const api = createApi({
    ferries: (a) => {
      const at = a.clock.wall();
      const two = sailing(at + 30 * MINUTE, {}, [
        {
          TerminalID: 15,
          TerminalName: 'Orcas Island',
          DisplayDriveUpSpace: true,
          DriveUpSpaceCount: 10,
          MaxSpaceCount: 144,
        },
        {
          TerminalID: 10,
          TerminalName: 'Friday Harbor',
          DisplayDriveUpSpace: true,
          DriveUpSpaceCount: 0,
          MaxSpaceCount: 144,
        },
      ]);
      return [
        terminal(
          7,
          'Seattle',
          [sailing(at + 10 * MINUTE, { IsCancelled: true }), sailing(at + 40 * MINUTE)],
          at,
        ),
        terminal(1, 'Anacortes', [two], at),
      ];
    },
  });
  const config = { ...CONFIG, ferry_terminals: '7, 1' };
  const t = await setup({
    api,
    config,
    devices: createdDevices(config, { ferries: { 7: 'Seattle', 1: 'Anacortes' } }),
  });
  await t.begin();
  assert.deepEqual(published(t.fake, F('terminal', 7, 'drive_up_spaces')), [45]);
  assert.match(
    t.fake.lastState(F('terminal', 7, 'next_sailing')),
    /^12:10 \(Wenatchee\) cancelled; 12:40/,
  );
  assert.deepEqual(published(t.fake, F('terminal', 1, 'drive_up_spaces')), []);
  assert.match(
    t.fake.lastState(F('terminal', 1, 'next_sailing')),
    /Friday Harbor: 0 drive-up spaces of 144/,
  );
  await t.app.stop();
});

test('freshness: stale travel times and pass reports are not published; one source time once', async () => {
  let updated = null;
  const api = createApi({
    travel: (a) => [
      travel(2, 'Everett-Seattle', { TimeUpdated: wcf(updated ?? a.clock.wall() - 3 * HOUR) }),
    ],
    passes: (a) => [
      pass(11, 'Snoqualmie Pass I-90', { DateUpdated: wcf(a.clock.wall() - 30 * HOUR) }),
    ],
  });
  const t = await setup({ api, config: { ...CONFIG, refresh_minutes: 5 } });
  await t.begin();
  assert.deepEqual(published(t.fake, F('route', 2, 'current_minutes')), []);
  assert.deepEqual(published(t.fake, F('pass', 11, 'temperature')), []);
  assert.deepEqual(published(t.fake, F('pass', 11, 'conditions')), []);
  updated = t.clock.wall() - MINUTE;
  await t.wait(5 * MINUTE);
  await t.app.drained();
  assert.deepEqual(published(t.fake, F('route', 2, 'current_minutes')), [35]);
  await t.wait(5 * MINUTE);
  await t.app.drained();
  assert.deepEqual(
    published(t.fake, F('route', 2, 'current_minutes')),
    [35],
    'same source time: once',
  );
  updated = t.clock.wall();
  await t.wait(5 * MINUTE);
  await t.app.drained();
  assert.deepEqual(published(t.fake, F('route', 2, 'current_minutes')), [35, 35]);
  await t.app.stop();
});

test('alerts not in effect are not counted', async () => {
  const api = createApi({
    alerts: (a) => {
      const at = a.clock.wall();
      return [
        alert(1, { StartTime: wcf(at + 2 * HOUR) }, at),
        alert(2, { EventStatus: 'Closed' }, at),
        // EndTime is an estimate: still listed past it, still counted.
        alert(3, { EndTime: wcf(at - MINUTE) }, at),
        alert(4, { Priority: 'highest' }, at),
      ];
    },
  });
  const t = await setup({ api });
  await t.begin();
  assert.deepEqual(published(t.fake, ZONE('alerts')), [2]);
  assert.deepEqual(published(t.fake, ZONE('high_priority')), [1], 'priority without case');
  await t.app.stop();
});

test('scene trigger: the first read learns, a new fresh alert fires once, an old one never', async () => {
  let extra = [];
  const api = createApi({
    alerts: (a) => [alert(1, {}, a.clock.wall()), ...extra],
  });
  const t = await setup({ api, config: { ...CONFIG, refresh_minutes: 5 } });
  await t.begin();
  assert.equal(t.fake.sceneEvents.length, 0, 'baseline');
  const now = t.clock.wall();
  extra = [
    alert(7, { Priority: 'High', latitude: 47.62 }, now),
    alert(8, { LastUpdatedTime: wcf(now - 5 * HOUR), StartTime: wcf(now - 6 * HOUR) }, now),
  ];
  await t.wait(5 * MINUTE);
  await t.app.drained();
  assert.equal(t.fake.sceneEvents.length, 1);
  const { key, data } = t.fake.sceneEvents[0];
  assert.equal(key, 'new_alert');
  assert.equal(data.device, 'ext:wsdot:zone:1');
  assert.equal(data.alert_id, '7');
  assert.equal(data.priority, 'High');
  assert.equal(data.high_priority, true);
  assert.ok(data.distance_km >= 0 && data.distance_km < 3);
  await t.wait(5 * MINUTE);
  await t.app.drained();
  assert.equal(t.fake.sceneEvents.length, 1, 'once');
  await t.app.stop();
});

test('without a believable server Date no scene fires', async () => {
  let extra = [];
  const api = createApi({
    alerts: (a) => json([alert(1, {}, a.clock.wall()), ...extra], { date: null }),
  });
  const t = await setup({ api, config: { ...CONFIG, refresh_minutes: 5 } });
  await t.begin();
  extra = [alert(9, {}, t.clock.wall())];
  await t.wait(5 * MINUTE);
  await t.app.drained();
  assert.equal(t.fake.sceneEvents.length, 0);
  assert.deepEqual(published(t.fake, ZONE('alerts')), [1, 2]);
  await t.app.stop();
});

test('unreadable answers: nothing published, no pause, read again at the interval', async () => {
  const api = createApi({
    alerts: () => ({ not: 'a list' }),
    travel: () => [{ TravelTimeID: 'x' }, { nothing: true }, travel(2, 'Everett-Seattle')],
  });
  const t = await setup({ api, config: { ...CONFIG, refresh_minutes: 5 } });
  await t.begin();
  assert.deepEqual(published(t.fake, ZONE('alerts')), []);
  assert.deepEqual(published(t.fake, F('route', 2, 'current_minutes')), []);
  assert.match(t.fake.connectionStatus.message.en, /Highway alerts: WSDOT answer not readable/);
  await t.wait(5 * MINUTE);
  assert.equal(api.count('alerts'), 2);
  await t.app.stop();
});

test('a slow or absent Gladys never holds a handler nor the rounds', async (tt) => {
  const t = await setup({ config: { ...CONFIG, refresh_minutes: 5 } });
  const never = new Promise(() => {});
  tt.mock.method(t.gladys, 'publishStates', () => never);
  tt.mock.method(t.gladys, 'setConnectionStatus', () => never);
  tt.mock.method(t.gladys, 'publishDiscoveredDevices', () => never);
  tt.mock.method(t.gladys, 'publishSceneEvent', () => never);
  await within(t.fake.configUpdated({ ...CONFIG, refresh_minutes: 5 }), 2000);
  await t.app.idle();
  await t.wait(0);
  await t.wait(10 * SECOND);
  await within(t.fake.action('test'), 2000);
  await within(t.fake.scanRequest(), 2000);
  assert.equal(t.api.calls.length, 4, t.lines.join('\n'));
  await t.wait(5 * MINUTE);
  assert.equal(t.api.count('alerts'), 2, 'the rounds go on');
  await t.app.stop();
});

test('getConfig failing at a connection: retried, said, then the reads start', async (tt) => {
  const t = await setup();
  const real = t.gladys.getConfig.bind(t.gladys);
  let fails = 1;
  tt.mock.method(t.gladys, 'getConfig', async () => {
    if (fails > 0) {
      fails -= 1;
      throw new Error('Gladys starting');
    }
    return real();
  });
  const done = t.app.connected();
  await t.wait(0);
  await t.app.drained();
  assert.match(
    t.fake.connectionStatus.message.en,
    /could not be read from Gladys; next try in 5 s/,
  );
  await t.wait(6 * SECOND);
  await within(done);
  await t.wait(10 * SECOND);
  assert.equal(t.api.calls.length, 4);
  await t.app.stop();
});

test('names resolved after the first read: Discovery gains the devices; ambiguous and missing said', async () => {
  const config = {
    ...CONFIG,
    travel_times: 'seattle, Everett-Seattle, Nowhere',
    passes: 'pass',
    ferry_terminals: '',
  };
  const t = await setup({ config, created: false });
  await t.app.start(config);
  await t.wait(0);
  await t.app.drained();
  assert.deepEqual(
    t.fake.discoveredDevices.map((d) => d.external_id),
    ['ext:wsdot:zone:1'],
  );
  await t.wait(10 * SECOND);
  await t.app.drained();
  assert.deepEqual(
    t.fake.discoveredDevices.map((d) => d.external_id),
    ['ext:wsdot:zone:1', 'ext:wsdot:route:2'],
  );
  assert.equal(t.fake.discoveredDevices[1].name, 'Everett-Seattle');
  const status = t.fake.connectionStatus.message.en;
  assert.match(status, /Several WSDOT names match "seattle"/);
  assert.match(status, /Several WSDOT names match "pass"/);
  assert.match(status, /Not found in the WSDOT list: "Nowhere"/);
  await t.app.stop();
});

test('a device created later gets the fresh values at once, without a read', async () => {
  const t = await setup({ created: false });
  await t.begin();
  assert.equal(t.fake.states.length, 0, 'no device yet');
  const [zone] = createdDevices(CONFIG);
  await t.fake.deviceCreated(zone);
  await t.app.drained();
  assert.deepEqual(published(t.fake, ZONE('alerts')), [2]);
  assert.equal(t.api.calls.length, 4);
  await t.app.stop();
});

test('a device created after failed reads gets nothing older than the interval', async () => {
  let fail = false;
  const api = createApi({
    alerts: (a) => (fail ? text(503, 'busy', a.clock.wall()) : [alert(1, {}, a.clock.wall())]),
  });
  const t = await setup({ api, created: false });
  await t.begin();
  fail = true;
  await t.wait(10 * MINUTE + 5 * SECOND);
  assert.equal(api.count('alerts'), 2);
  const [zone] = createdDevices(CONFIG);
  await t.fake.deviceCreated(zone);
  await t.app.drained();
  assert.deepEqual(published(t.fake, ZONE('alerts')), [], 'the last good read is too old');
  await t.app.stop();
});

test('no access code or nothing to follow: no timer, the status says why', async () => {
  const t = await setup({ config: { zone1_latitude: 47.6, zone1_longitude: -122.3 } });
  await t.app.start({ zone1_latitude: 47.6, zone1_longitude: -122.3 });
  await t.wait(0);
  await t.app.drained();
  assert.equal(t.clock.pending, 0);
  assert.match(t.fake.connectionStatus.message.en, /No valid access code/);
  await t.app.start({ access_code: CODE });
  await t.wait(0);
  await t.app.drained();
  assert.equal(t.clock.pending, 0);
  assert.match(t.fake.connectionStatus.message.en, /Nothing to follow/);
  await t.wait(2 * HOUR);
  assert.equal(t.api.calls.length, 0);
  await t.app.stop();
});

test('a hung request is cut at 30 s and the others go on', async () => {
  const api = createApi({ alerts: () => 'timeout' });
  const t = await setup({ api });
  await t.app.start(CONFIG);
  await t.wait(0);
  await t.wait(40 * SECOND);
  await t.app.drained();
  assert.equal(api.calls.length, 4);
  assert.match(t.fake.connectionStatus.message.en, /Highway alerts: WSDOT did not answer in time/);
  assert.equal(t.fake.connectionStatus.connected, true);
  await t.app.stop();
});

test('a Retry-After beyond 6 hours is capped at 6 hours', async () => {
  const api = createApi({
    alerts: (a) =>
      json({}, { status: 429, date: a.clock.wall(), headers: { 'retry-after': '999999' } }),
  });
  const store = createMemoryStore();
  const t = await setup({ api, store });
  await t.begin();
  const until = store.data.sources.alerts.pause.until;
  assert.ok(Math.abs(until - (api.calls[0].wall + 6 * HOUR)) < 5 * SECOND);
  await t.app.stop();
});

test('a moved zone starts a new baseline: no scene for the alerts already there', async () => {
  const api = createApi({
    alerts: (a) => [
      alert(1, {}, a.clock.wall()),
      alert(2, { latitude: 47.25, longitude: -122.44 }, a.clock.wall()),
    ],
  });
  const t = await setup({ api, config: { ...CONFIG, refresh_minutes: 5 } });
  await t.begin();
  const moved = { ...CONFIG, refresh_minutes: 5, zone1_latitude: 47.25, zone1_longitude: -122.44 };
  await t.fake.configUpdated(moved);
  await t.app.idle();
  await t.wait(5 * MINUTE);
  await t.app.drained();
  assert.equal(api.count('alerts'), 2);
  assert.equal(t.fake.sceneEvents.length, 0);
  await t.app.stop();
});

test('a stop cuts the request in flight and arms nothing', async () => {
  let signal;
  const api = createApi({
    alerts: (a, call) => {
      signal = call.init.signal;
      return 'timeout';
    },
  });
  const t = await setup({ api });
  await t.app.start(CONFIG);
  await t.wait(0);
  await t.wait(10);
  assert.equal(api.calls.length, 1);
  assert.equal(signal.aborted, false);
  await t.app.stop();
  await t.wait(0);
  assert.equal(signal.aborted, true);
  assert.equal(t.clock.pending, 0);
  await t.wait(HOUR);
  assert.equal(api.calls.length, 1);
});

test('one service refusing while another reads (zone + passes): never a refusal', async () => {
  const api = createApi({ passes: refusal.missing });
  const store = createMemoryStore();
  const config = { ...CONFIG, travel_times: '', ferry_terminals: '', refresh_minutes: 10 };
  const t = await setup({ api, store, config });
  await t.begin();
  // Passes alone at 30 min (alerts at 30 min too, a few ms apart or not).
  await t.wait(70 * MINUTE);
  assert.equal(store.data.refused, null);
  assert.ok(api.count('alerts') >= 8, `${api.count('alerts')} alert reads`);
  assert.ok(api.count('passes') >= 2);
  assert.equal(t.fake.connectionStatus.connected, true);
  assert.match(t.fake.connectionStatus.message.en, /Mountain passes: Access code not accepted/);
  await t.app.stop();
});

test('passes alone due and refused after the alerts were refused too: a refusal', async () => {
  const api = createApi({ passes: refusal.missing, alerts: refusal.missing });
  const store = createMemoryStore();
  const config = { ...CONFIG, travel_times: '', ferry_terminals: '' };
  const t = await setup({ api, store, config });
  await t.begin();
  assert.match(store.data.refused.fp, /^[0-9a-f]{2}$/);
  await t.wait(2 * HOUR);
  assert.equal(api.calls.length, 2);
  await t.app.stop();
});

test('one source configured and refused: a refusal', async () => {
  const api = createApi({ alerts: refusal.traffic });
  const store = createMemoryStore();
  const config = { access_code: CODE, zone1_latitude: 47.6, zone1_longitude: -122.3 };
  const t = await setup({ api, store, config });
  await t.begin();
  assert.ok(store.data.refused);
  await t.wait(HOUR);
  assert.equal(api.calls.length, 1);
  await t.app.stop();
});

test('stop during a reload of an unreadable /data that stays unreadable: nothing after', async () => {
  const store = createMemoryStore(undefined, { status: 'unreadable' });
  const t = await setup({ store });
  await t.app.start(CONFIG);
  await t.wait(0);
  let release;
  store.holdLoad = new Promise((resolve) => (release = resolve));
  await t.wait(10 * SECOND + 10);
  const loads = store.loads;
  await t.app.stop();
  release();
  await t.wait(0);
  assert.equal(t.clock.pending, 0, 'nothing re-armed after the stop');
  await t.wait(10 * MINUTE);
  assert.equal(t.api.calls.length, 0);
  assert.equal(store.loads, loads, 'no more reload');
  assert.equal(t.clock.pending, 0);
});

test('stop during a reload that succeeds: no read, no timer', async () => {
  const store = createMemoryStore(undefined, { status: 'unreadable' });
  const t = await setup({ store });
  await t.app.start(CONFIG);
  await t.wait(0);
  let release;
  store.holdLoad = new Promise((resolve) => (release = resolve));
  await t.wait(10 * SECOND + 10);
  await t.app.stop();
  store.status = undefined;
  release();
  await t.wait(0);
  await t.wait(10 * MINUTE);
  assert.equal(t.api.calls.length, 0);
  assert.equal(t.clock.pending, 0);
});

test('a 200 answer with a BOM is read', async () => {
  const api = createApi({
    alerts: (a) =>
      new Response(`\uFEFF${JSON.stringify([alert(1, {}, a.clock.wall())])}`, {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          date: new Date(a.clock.wall()).toUTCString(),
        },
      }),
  });
  const t = await setup({ api });
  await t.begin();
  assert.deepEqual(published(t.fake, ZONE('alerts')), [1]);
  await t.app.stop();
});

test('ferries: 15 min at most between reads, never replayed as new', async () => {
  const t = await setup({ config: { ...CONFIG, refresh_minutes: 60 }, created: false });
  await t.begin();
  await t.wait(15 * MINUTE);
  assert.equal(t.api.count('ferries'), 2);
  assert.equal(t.api.count('alerts'), 1);
  const terminalDevice = createdDevices(CONFIG).find(
    (d) => d.external_id === 'ext:wsdot:terminal:7',
  );
  await t.fake.deviceCreated(terminalDevice);
  await t.app.drained();
  assert.deepEqual(published(t.fake, F('terminal', 7, 'drive_up_spaces')), []);
  await t.app.stop();
});

test('a configuration saved during a request keeps its answer; the rest read at once', async () => {
  let hold;
  const api = createApi({
    alerts: (a) => new Promise((resolve) => (hold = () => resolve([alert(1, {}, a.clock.wall())]))),
  });
  const t = await setup({ api });
  await t.app.start(CONFIG);
  await t.wait(0);
  await t.wait(10);
  assert.equal(api.calls.length, 1);
  await within(t.fake.configUpdated({ ...CONFIG, zone1_name: 'Maison' }));
  await t.wait(0);
  hold();
  await t.wait(0);
  await t.wait(10 * SECOND);
  await t.app.drained();
  assert.deepEqual(published(t.fake, ZONE('alerts')), [1]);
  assert.equal(api.count('alerts'), 1, 'kept, not read again');
  assert.equal(api.count('travel'), 1, 'the rest read at once');
  assert.equal(api.count('ferries'), 1);
  await t.app.stop();
});

test('scene texts bounded in UTF-16 units without cutting a character', async () => {
  const { sceneData } = await import('../src/app.js');
  const { readAlert } = await import('../src/wsdot.js');
  const data = sceneData('d', {
    alert: readAlert(alert(1, { HeadlineDescription: '\u{1F697}'.repeat(600) })),
    distanceKm: 1,
  });
  assert.ok(data.headline.length <= 900);
  assert.equal(data.headline.length % 2, 0);
});

const revoked = () => ({
  alerts: refusal.missing,
  travel: refusal.traffic,
  passes: refusal.traffic,
  ferries: refusal.ferries,
});

test('refused code: no pause left behind; a new code reads every source at once', async () => {
  const api = createApi(revoked());
  const store = createMemoryStore();
  const t = await setup({ api, store });
  await t.begin();
  assert.ok(store.data.refused);
  for (const source of ['alerts', 'travel', 'passes', 'ferries']) {
    assert.equal(store.data.sources[source].pause, undefined, `${source}: no pause kept`);
  }
  await t.wait(HOUR);
  assert.equal(api.calls.length, 4, 'no automatic try');
  api.world = createApi().world;
  const at = t.clock.elapsed;
  await within(
    t.fake.configUpdated({ ...CONFIG, access_code: 'ffffffff-1111-4111-8111-000000000000' }),
  );
  await t.app.idle();
  // A pause left behind would hold a source 2 minutes at least: 30 s tells.
  await t.until(() => api.calls.length >= 8, 30 * SECOND);
  const fresh = api.calls.slice(4);
  assert.deepEqual(
    fresh.map((c) => c.source),
    ['alerts', 'travel', 'passes', 'ferries'],
  );
  assert.ok(fresh.every((c) => c.at - at <= 30 * SECOND));
  await t.app.stop();
});

test('refused code, zone + passes: a single refusal first, then the code refused: no hidden retry', async () => {
  let passesDenied = false;
  const api = createApi({
    alerts: refusal.missing,
    passes: (a) => (passesDenied ? refusal.missing(a) : [{ ...createApi().world.passes(a)[0] }]),
  });
  const store = createMemoryStore();
  const config = { ...CONFIG, travel_times: '', ferry_terminals: '' };
  const t = await setup({ api, store, config });
  await t.begin();
  assert.equal(store.data.refused, null, 'passes accepted it');
  assert.equal(store.data.sources.alerts.pause.kind, 'denied');
  passesDenied = true;
  await t.wait(30 * MINUTE + 10 * SECOND);
  assert.ok(store.data.refused, 'every needed source refused');
  assert.equal(store.data.sources.alerts.pause, undefined, 'the service pause is lifted');
  const calls = api.calls.length;
  await t.wait(3 * HOUR);
  assert.equal(api.calls.length, calls, 'nothing read until the button or a new code');
  await t.app.stop();
});

test('the button pressed 5 times: each press reads every source once, nothing between', async () => {
  const api = createApi(revoked());
  const store = createMemoryStore();
  const t = await setup({ api, store });
  await t.begin();
  for (let press = 1; press <= 5; press += 1) {
    await t.wait(6 * MINUTE);
    const before = api.calls.length;
    assert.equal(before, 4 * press, `nothing between two presses (${press})`);
    const ack = await within(t.fake.action('test'));
    assert.match(JSON.stringify(ack), /tried again now/);
    await t.wait(10 * SECOND);
    assert.deepEqual(
      api.calls.slice(before).map((c) => c.source),
      ['alerts', 'travel', 'passes', 'ferries'],
    );
    assert.ok(store.data.refused, 'refused again');
  }
  await t.app.stop();
});

test('an old refusal of one service does not combine with a later one of another', async () => {
  let alertsDenied = false;
  const api = createApi({
    passes: refusal.missing,
    alerts: (a) => (alertsDenied ? refusal.traffic(a) : [alert(1, {}, a.clock.wall())]),
  });
  const store = createMemoryStore();
  const config = { ...CONFIG, travel_times: '', ferry_terminals: '' };
  const t = await setup({ api, store, config });
  await t.begin();
  // The passes refuse at 0 min, then fail on the network (says nothing of the code).
  api.world.passes = () => 'network';
  await t.wait(30 * MINUTE + 10 * SECOND);
  alertsDenied = true;
  await t.wait(10 * MINUTE);
  assert.equal(store.data.refused, null);
  await t.app.stop();
});

test('a service refusal older than two of its intervals no longer counts', async () => {
  let alertsDenied = false;
  const api = createApi({
    passes: refusal.missing,
    alerts: (a) => (alertsDenied ? refusal.traffic(a) : [alert(1, {}, a.clock.wall())]),
  });
  const store = createMemoryStore();
  const config = { ...CONFIG, travel_times: '', ferry_terminals: '' };
  const t = await setup({ api, store, config });
  await t.begin();
  assert.equal(t.app.src.passes.auth, 'denied');
  // As if the passes refusal were 61 minutes old (two intervals of 30 min).
  t.app.src.passes.authMono -= 61 * MINUTE;
  alertsDenied = true;
  await t.wait(10 * MINUTE);
  assert.equal(api.count('alerts'), 2);
  assert.equal(api.count('passes'), 1);
  assert.equal(store.data.refused, null);
  await t.app.stop();
});

// --- Review r3: a new code is always tried, whatever its fingerprints --------

const SALT = '0'.repeat(32);
/** Under SALT, BOTH 8-bit fingerprints of this code are those of CODE (fe, fc): 1 code in 65536. */
const BOTH = 'ffffffff-1111-4111-8111-00000000e5fd';
/** Under SALT, the first fingerprint only is that of CODE (the case replayed in review r3). */
const FIRST = 'ffffffff-1111-4111-8111-0000000000f6';
const pair = (refused) => ({ fp: refused.fp, fp2: refused.fp2 });

/** A first process whose code every source refuses, under SALT; stopped. */
async function refusedStore() {
  const api = createApi(revoked());
  const store = createMemoryStore({ salt: SALT });
  const t = await setup({ api, store });
  await t.begin();
  await t.app.stop();
  assert.deepEqual(pair(store.data.refused), codeFingerprints(CODE, SALT));
  return { store, wall: t.clock.wall(), lines: t.lines };
}

/** The four sources read within 30 s, nothing refused, no code anywhere it must not be. */
async function readsAtOnce(t, api, code, from = 0) {
  const at = t.clock.elapsed;
  await t.until(() => api.calls.length >= from + 4, 30 * SECOND);
  const fresh = api.calls.slice(from);
  assert.deepEqual(
    fresh.map((c) => c.source),
    ['alerts', 'travel', 'passes', 'ferries'],
  );
  assert.ok(fresh.every((c) => c.at - at <= 30 * SECOND && c.url.includes(code)));
  assert.equal(t.store.data.refused, null);
  assert.equal(t.fake.connectionStatus.connected, true);
  const all = JSON.stringify([t.lines, t.store.data, t.fake.connectionStatuses]);
  assert.ok(!all.includes(CODE) && !all.includes(code));
}

test('test codes: BOTH matches the two fingerprints of CODE, FIRST the first one only', () => {
  const ref = codeFingerprints(CODE, SALT);
  assert.deepEqual(codeFingerprints(BOTH, SALT), ref);
  assert.equal(codeFingerprints(FIRST, SALT).fp, ref.fp);
  assert.notEqual(codeFingerprints(FIRST, SALT).fp2, ref.fp2);
});

test('r3: in the process, a new code whose fingerprints match the refused one is tried at once', async () => {
  const api = createApi(revoked());
  const store = createMemoryStore({ salt: SALT });
  const t = await setup({ api, store });
  await t.begin();
  assert.ok(store.data.refused);
  await t.wait(HOUR);
  api.world = createApi().world;
  await t.app.start({ ...CONFIG, access_code: BOTH });
  await readsAtOnce(t, api, BOTH, 4);
  await t.app.stop();
});

test('r3: after a restart, a new code matching the first fingerprint only is tried at once', async () => {
  const { store, wall } = await refusedStore();
  const api = createApi();
  const config = { ...CONFIG, access_code: FIRST };
  const t = await setup({ api, store, config, start: wall + HOUR });
  await t.app.start(config);
  await readsAtOnce(t, api, FIRST);
  await t.app.stop();
});

test('r3: restarted with the refused code, any other code is then tried (compared whole)', async () => {
  const { store, wall } = await refusedStore();
  const api = createApi(revoked());
  const t = await setup({ api, store, start: wall + HOUR });
  await t.app.start(CONFIG);
  await t.wait(2 * HOUR);
  assert.equal(api.calls.length, 0, 'the refused code: nothing read');
  // The refused code saved again (another field changed): still refused.
  await t.app.start({ ...CONFIG, zone1_name: 'Work' });
  await t.wait(HOUR);
  assert.equal(api.calls.length, 0, 'the same code saved again: nothing read');
  api.world = createApi().world;
  await t.app.start({ ...CONFIG, access_code: BOTH });
  await readsAtOnce(t, api, BOTH);
  await t.app.stop();
});

test('/data unreadable at the start: its refusal, read again later, holds the same code only', async () => {
  // The same code: still refused once /data is read again, nothing read.
  const first = await refusedStore();
  first.store.status = 'unreadable';
  const api = createApi();
  const t = await setup({ api, store: first.store, start: first.wall + HOUR });
  await t.app.start(CONFIG);
  await t.wait(20 * SECOND);
  first.store.status = undefined;
  await t.wait(2 * HOUR);
  assert.equal(api.calls.length, 0);
  // Kept under the salt of this process, for this code.
  assert.notEqual(first.store.data.salt, SALT);
  assert.deepEqual(pair(first.store.data.refused), codeFingerprints(CODE, first.store.data.salt));
  await t.app.stop();

  // Another code: tried as soon as /data is read again (not 5 min after the start).
  const second = await refusedStore();
  second.store.status = 'unreadable';
  const api2 = createApi();
  const config = { ...CONFIG, access_code: FIRST };
  const t2 = await setup({ api: api2, store: second.store, config, start: second.wall + HOUR });
  await t2.app.start(config);
  await t2.wait(20 * SECOND);
  assert.equal(api2.calls.length, 0, 'unreadable /data: nothing yet');
  second.store.status = undefined;
  await readsAtOnce(t2, api2, FIRST);
  assert.ok(api2.calls[0].at < 2 * MINUTE);
  await t2.app.stop();
});

test('a new code: a service refusal of the old one neither combines with it nor holds it', async () => {
  // Zone + passes: the passes refuse CODE, the alerts accept it; FIRST the other way round.
  const api = createApi({
    alerts: (a, call) =>
      call.url.includes(CODE) ? [alert(1, {}, a.clock.wall())] : refusal.traffic(a),
    passes: (a, call) =>
      call.url.includes(CODE) ? refusal.missing(a) : createApi().world.passes(a, call),
  });
  const store = createMemoryStore();
  const config = { ...CONFIG, travel_times: '', ferry_terminals: '' };
  const t = await setup({ api, store, config });
  await t.begin();
  assert.equal(t.app.src.passes.auth, 'denied');
  // As if the passes had refused CODE for hours: a denied pause of 5 h.
  t.app.persisted.sources.passes.pause.until = t.clock.wall() + 5 * HOUR;
  t.app.src.passes.pauseUntilMono = t.clock.monotonic() + 5 * HOUR;
  await t.app.start({ ...config, access_code: FIRST });
  await t.wait(0);
  assert.equal(store.data.sources.passes.pause, undefined, 'the old code pause is lifted');
  // 10 min: the alerts refuse FIRST; the passes have not answered it yet: no refusal.
  await t.wait(10 * MINUTE + 10 * SECOND);
  assert.equal(api.count('alerts'), 2);
  assert.equal(store.data.refused, null);
  // 30 min: the passes read FIRST at their interval, not after the old pause.
  await t.wait(21 * MINUTE);
  assert.equal(api.count('passes'), 2);
  assert.equal(t.app.src.passes.auth, 'ok');
  assert.equal(store.data.refused, null);
  await t.app.stop();
});
