// -----------------------------------------------------------------------------
// The app on the REAL moving clock (performance.now, Date.now, setTimeout)
// sped up 100 times, against a real local HTTP server playing WSDOT: the
// rounds really start at the interval (measured on the method that decides),
// the requests are 2 s apart, the timers stay bounded, nothing is left after
// stop. Cleanup in t.after: a failure never leaves the process alive.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { WsdotApp } from '../src/app.js';
import { REQUEST_GAP } from '../src/constants.js';
import { createMemoryStore } from '../src/store.js';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';
import { CODE, MINUTE, alert, sourceOf, travel } from './helpers/setup.js';

const SPEED = 100;
const REFRESH = 5;

test('real clock x100: one round per interval, requests 2 s apart, bounded timers', async (t) => {
  const clock = realClock({ speed: SPEED });
  const requests = [];
  const server = createServer((req, res) => {
    const source = sourceOf(req.url);
    requests.push({ at: clock.monotonic(), source, ua: req.headers['user-agent'] });
    const at = clock.now();
    const body = source === 'alerts' ? [alert(1, {}, at)] : [travel(2, 'Everett-Seattle', {}, at)];
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      date: new Date(at).toUTCString(),
    });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const config = {
    access_code: CODE,
    zone1_latitude: 47.6062,
    zone1_longitude: -122.3321,
    travel_times: '2',
    refresh_minutes: REFRESH,
  };
  const gladys = createFakeGladys({ selector: 'wsdot', config });
  await gladys.connect();
  const quiet = () => {};
  // The starts of the requests, dated by the app's clock (the server sees them
  // with the jitter of the loopback, too coarse at 100x).
  const starts = [];
  const fetchImpl = (...args) => {
    starts.push(clock.monotonic());
    return fetch(...args);
  };
  const app = new WsdotApp({
    gladys,
    logger: { info: quiet, warn: quiet, error: quiet, debug: quiet },
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: createMemoryStore(),
    fetchImpl,
    bases: { traffic: `${base}/Traffic/api`, ferries: `${base}/ferries/api` },
  });
  const spy = spyOn(app, 'round', clock);
  t.after(async () => {
    await app.stop();
    clock.close();
    spy.restore();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  await app.start(config);
  const gaps = await measurePeriod(spy, { count: 3, period: REFRESH * MINUTE });
  assert.equal(gaps.length, 2);
  await app.stop();
  // A request sent just before the stop may still land: counted after a moment.
  await new Promise((resolve) => setTimeout(resolve, 100));
  const after = requests.length;
  await clock.sleep(2 * REFRESH * MINUTE);
  assert.equal(requests.length, after, 'nothing after stop');
  // Two sources per round (the third round cut by the stop): 2 s (simulated) at
  // least between two starts.
  assert.ok(requests.length >= 4, `${requests.length} requests`);
  for (let i = 1; i < starts.length; i += 1) {
    const gap = starts[i] - starts[i - 1];
    // The start is dated a hair after the decision (100x magnifies it).
    assert.ok(gap >= 0.95 * REQUEST_GAP, `gap ${Math.round(gap)} ms`);
  }
  assert.match(requests[0].ua, /^gladys-wsdot\//);
  assert.ok(clock.timersSet < 80, `${clock.timersSet} timers`);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});
