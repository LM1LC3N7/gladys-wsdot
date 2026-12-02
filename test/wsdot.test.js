// -----------------------------------------------------------------------------
// The WSDOT client: the URLs, the refusals seen from the VM, the WCF dates,
// strict reading of each source (shapes of the official help pages), bounded
// bodies and times, and never the URL (it holds the access code) in a result.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  cleanText,
  getJson,
  isCodeRefusal,
  readAlert,
  readPass,
  readSource,
  readTerminal,
  readTravelTime,
  readWcfDate,
  sourceUrl,
} from '../src/wsdot.js';
import { MAX_BODY_BYTES } from '../src/constants.js';
import { testClock } from './kit/clock.mjs';
import { CODE, START, alert, pass, sailing, terminal, travel, wcf } from './helpers/setup.js';

test('the four URLs: one request for the whole state, the code in the query', () => {
  assert.equal(
    sourceUrl('alerts', CODE),
    `https://wsdot.wa.gov/Traffic/api/HighwayAlerts/HighwayAlertsREST.svc/GetAlertsAsJson?AccessCode=${CODE}`,
  );
  assert.equal(
    sourceUrl('travel', CODE),
    `https://wsdot.wa.gov/Traffic/api/TravelTimes/TravelTimesREST.svc/GetTravelTimesAsJson?AccessCode=${CODE}`,
  );
  assert.equal(
    sourceUrl('passes', CODE),
    `https://wsdot.wa.gov/Traffic/api/MountainPassConditions/MountainPassConditionsREST.svc/GetMountainPassConditionsAsJson?AccessCode=${CODE}`,
  );
  assert.equal(
    sourceUrl('ferries', CODE),
    `https://www.wsdot.wa.gov/ferries/api/terminals/rest/terminalsailingspace?apiaccesscode=${CODE}`,
  );
  assert.ok(sourceUrl('alerts', 'a&b=c').endsWith('AccessCode=a%26b%3Dc'));
  assert.throws(() => sourceUrl('cameras', CODE));
});

test('the refusals of a code, as seen from the VM; other 400 bodies are not', () => {
  assert.equal(isCodeRefusal('Bad Request'), true);
  assert.equal(isCodeRefusal('﻿Bad Request\r\n'), true);
  assert.equal(
    isCodeRefusal(
      '{"Message":"Use of WSDOT Traveler API failed.  Please make sure you\'ve registered (at this location https:\\/\\/wsdot.wa.gov\\/traffic\\/api\\/) for a developer Access Code."}',
    ),
    true,
  );
  assert.equal(isCodeRefusal('{"Message":"The request is invalid."}'), false);
  assert.equal(isCodeRefusal('Bad Request: TravelTimeID'), false);
  assert.equal(isCodeRefusal(null), false);
  assert.equal(isCodeRefusal(''), false);
});

test('WCF dates: milliseconds UTC, offset informative; placeholders and junk are null', () => {
  assert.equal(readWcfDate('/Date(1795777800197-0800)/'), 1795777800197);
  assert.equal(readWcfDate('/Date(1795777800197)/'), 1795777800197);
  assert.equal(readWcfDate('/Date(1795777800197+0100)/'), 1795777800197);
  assert.equal(readWcfDate('/Date(-62135596800000)/'), null, 'DateTime.MinValue');
  assert.equal(readWcfDate('/Date(0)/'), null);
  assert.equal(readWcfDate('/Date(928174800000-0700)/'), null, 'the 1999 example');
  assert.equal(readWcfDate('/Date(1795777800197.5)/'), null);
  assert.equal(readWcfDate('2026-11-27T11:20:00'), null);
  assert.equal(readWcfDate(1795777800197), null);
  assert.equal(readWcfDate(null), null);
});

test('texts: control bytes made spaces, bounded', () => {
  assert.equal(cleanText(' a\u0000b\r\nc\u009b  '), 'a b c');
  assert.equal(cleanText('x'.repeat(5000)).length, 2000);
  assert.equal(cleanText(''), null);
  assert.equal(cleanText(3), null);
});

test('alerts: the documented shape; no place or no id is not an alert', () => {
  const a = readAlert(alert(42, { Priority: 'Highest' }));
  assert.equal(a.id, 42);
  assert.equal(a.priority, 'Highest');
  assert.equal(a.road, '005');
  assert.equal(a.points.length, 2);
  assert.equal(a.start, START - 30 * 60000);
  assert.equal(a.end, null);
  // The documented example: places out of any range.
  assert.equal(
    readAlert(alert(1, { latitude: 12678967.543233, longitude: 12678967.543233 })),
    null,
  );
  assert.equal(readAlert(alert(1, { latitude: 0, longitude: 0 })), null);
  assert.equal(readAlert({ ...alert(1), AlertID: '1' }), null);
  assert.equal(readAlert({ ...alert(1), AlertID: 0 }), null);
  const one = alert(1, { EndRoadwayLocation: null });
  assert.equal(readAlert(one).points.length, 1);
});

test('travel times: 0 minutes is unknown, never a measure', () => {
  const r = readTravelTime(travel(2, 'Everett-Seattle'));
  assert.deepEqual([r.id, r.name, r.current, r.average], [2, 'Everett-Seattle', 35, 28]);
  const zero = readTravelTime(travel(2, 'x', { CurrentTime: 0, AverageTime: null }));
  assert.equal(zero.current, null);
  assert.equal(zero.average, null);
  assert.equal(readTravelTime(travel(2, 'x', { CurrentTime: 2147483647 })).current, null);
  assert.equal(readTravelTime(travel(2, 'x', { CurrentTime: '35' })).current, null);
  assert.equal(readTravelTime(travel(2, 'x', { CurrentTime: 35.5 })).current, null);
});

test('passes: a null temperature stays unknown; restrictions read', () => {
  const p = readPass(pass(11, 'Snoqualmie Pass I-90'));
  assert.equal(p.temperatureF, 28);
  assert.deepEqual(p.restrictions[0], { direction: 'Eastbound', text: 'Traction tires advised.' });
  assert.equal(readPass(pass(11, 'x', { TemperatureInFahrenheit: null })).temperatureF, null);
  assert.equal(readPass(pass(11, 'x', { TemperatureInFahrenheit: 2147483647 })).temperatureF, null);
  assert.equal(readPass(pass(11, 'x', { TemperatureInFahrenheit: -5 })).temperatureF, -5);
  assert.equal(
    readPass(pass(11, 'x', { RestrictionOne: null, RestrictionTwo: {} })).restrictions.length,
    0,
  );
});

test('ferries: drive-up space only when WSF shows it; departures sorted', () => {
  const hidden = sailing(START + 60000);
  hidden.SpaceForArrivalTerminals[0].DisplayDriveUpSpace = false;
  const t = readTerminal(terminal(7, 'Seattle', [sailing(START + 120000), hidden]));
  assert.equal(t.departures[0].at, START + 60000);
  assert.equal(t.departures[0].spaces[0].driveUp, null);
  assert.equal(t.departures[1].spaces[0].driveUp, 45);
  assert.equal(
    readTerminal({ ...terminal(7, 'Seattle'), DepartingSpaces: null }).departures.length,
    0,
  );
  assert.equal(readTerminal({ TerminalID: 7, DepartingSpaces: 'x' }), null);
});

test('a list: not a list, too long, or mostly unreadable is refused whole', () => {
  assert.equal(readSource('alerts', { a: 1 }), null);
  assert.equal(readSource('alerts', new Array(5001).fill(alert(1))), null);
  assert.equal(readSource('travel', [{}, {}, travel(1, 'a')]), null);
  const ok = readSource('travel', [{}, travel(1, 'a'), travel(2, 'b')]);
  assert.equal(ok.items.length, 2);
  assert.equal(ok.skipped, 1);
  assert.deepEqual(readSource('passes', []), { items: [], skipped: 0 });
  assert.equal(wcf(null), null);
});

async function serve(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/x?AccessCode=${CODE}`;
  return { url, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('getJson on a real local server: statuses, refusals, bounded body', async (t) => {
  const answers = [];
  const srv = await serve((req, res) => {
    const next = answers.shift();
    res.writeHead(next.status, next.headers ?? { 'content-type': 'application/json' });
    if (next.stream) {
      // A body larger than the bound (12 MiB of spaces, then `[]`), sent in
      // chunks: cut on the way. Finite whatever `write` says, so a reader
      // without a bound gets valid JSON and fails the test, never the memory.
      const chunk = Buffer.alloc(1024 * 1024, 32);
      let sent = 0;
      const push = () => {
        while (sent < 12) {
          sent += 1;
          if (!res.write(chunk)) {
            res.once('drain', push);
            return;
          }
        }
        res.end('[]');
      };
      push();
      return;
    }
    res.end(next.body ?? '');
  });
  t.after(() => srv.close());
  const get = () => getJson(srv.url, { timers: globalThis });

  answers.push({ status: 200, body: '[1,2]' });
  assert.deepEqual((await get()).json, [1, 2]);
  answers.push({ status: 401, body: 'The supplied access code was missing or invalid.' });
  assert.equal((await get()).kind, 'denied');
  answers.push({ status: 400, body: 'Bad Request' });
  assert.equal((await get()).kind, 'denied');
  answers.push({ status: 400, body: '{"Message":"Bad TravelTimeID"}' });
  const bad = await get();
  assert.deepEqual([bad.kind, bad.status], ['http', 400]);
  answers.push({ status: 429, headers: { 'retry-after': '120' } });
  const rate = await get();
  assert.deepEqual([rate.kind, rate.retryAfter], ['rate', 120000]);
  answers.push({ status: 503 });
  assert.equal((await get()).kind, 'server');
  answers.push({ status: 301, headers: { location: 'https://elsewhere.example/' } });
  const moved = await get();
  assert.deepEqual([moved.kind, moved.status], ['http', 301]);
  answers.push({ status: 200, headers: { 'content-type': 'text/html' }, body: '<html>' });
  assert.equal((await get()).kind, 'format');
  answers.push({ status: 200, body: '[1,' });
  assert.equal((await get()).kind, 'format');
  answers.push({
    status: 200,
    headers: { 'content-type': 'application/json', 'content-length': String(MAX_BODY_BYTES + 1) },
  });
  assert.equal((await get()).kind, 'too_big');
  answers.push({ status: 200, stream: true });
  assert.equal((await get()).kind, 'too_big');
  // Nothing returned ever holds the URL (it carries the code).
  answers.push({ status: 500, body: srv.url });
  assert.ok(!JSON.stringify(await get()).includes(CODE));
});

test('getJson: a request that never answers is cut at 30 s (virtual clock)', async () => {
  const clock = testClock({ start: START });
  let aborted = false;
  const fetchImpl = (url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  const job = getJson('https://x.invalid/', { fetchImpl, timers: clock.timers });
  await clock.advance(29_000);
  assert.equal(aborted, false);
  await clock.advance(2_000);
  const result = await job;
  assert.equal(aborted, true);
  assert.equal(result.kind, 'timeout');
  assert.equal(clock.pending, 0);
});

test('getJson: a refused connection is a network failure, the timer cleared', async () => {
  const clock = testClock({ start: START });
  const result = await getJson('https://x.invalid/', {
    fetchImpl: async () => {
      throw new TypeError('fetch failed https://x.invalid/?AccessCode=secret');
    },
    timers: clock.timers,
  });
  assert.deepEqual(result, { ok: false, kind: 'network', serverDate: null });
  assert.equal(clock.pending, 0);
});
