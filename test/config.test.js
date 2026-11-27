// -----------------------------------------------------------------------------
// The configuration read strictly: the access code, the zones (Washington
// only, bounded), the lists, the interval; refused fields named, never echoed.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neededSources, normalizeConfig, readList, readNumber } from '../src/config.js';
import { CODE, CONFIG } from './helpers/setup.js';

test('the default configuration of the tests is valid', () => {
  const c = normalizeConfig(CONFIG);
  assert.deepEqual(c.errors, []);
  assert.equal(c.accessCode, CODE);
  assert.equal(c.refreshMinutes, 10);
  assert.equal(c.language, 'en');
  assert.deepEqual(c.zones[0], {
    slot: 1,
    name: 'Home',
    latitude: 47.6062,
    longitude: -122.3321,
    radiusKm: 20,
  });
  assert.deepEqual(neededSources(c), ['alerts', 'travel', 'passes', 'ferries']);
});

test('the access code: required, letters, digits and dashes only, trimmed', () => {
  assert.deepEqual(normalizeConfig({}).errors[0], { field: 'access_code', code: 'required' });
  assert.equal(normalizeConfig({ access_code: `  ${CODE}\n` }).accessCode, CODE);
  for (const bad of [
    'short',
    'a b c d e f g h',
    `${CODE}\r\nX-Evil: 1`,
    'x'.repeat(65),
    42,
    `${CODE}&x=1`,
  ]) {
    const c = normalizeConfig({ access_code: bad });
    assert.equal(c.accessCode, null, String(bad));
    assert.ok(c.errors.some((e) => e.field === 'access_code'));
    // The value is never in an error.
    assert.ok(!JSON.stringify(c.errors).includes(String(bad).trim()));
  }
});

test('numbers: blank is absent, never 0; only plain decimals', () => {
  assert.equal(readNumber(''), null);
  assert.equal(readNumber('  '), null);
  assert.equal(readNumber(null), null);
  assert.ok(Number.isNaN(readNumber('1e3')));
  assert.ok(Number.isNaN(readNumber('0x10')));
  assert.ok(Number.isNaN(readNumber(Infinity)));
  assert.equal(readNumber(' 47.5 '), 47.5);
});

test('zones: Washington only, radius 1-100 km, half-filled refused, name bounded', () => {
  const base = { access_code: CODE };
  const errs = (raw) =>
    normalizeConfig({ ...base, ...raw }).errors.map((e) => `${e.field}:${e.code}`);
  assert.deepEqual(errs({ zone1_latitude: 48.75, zone1_longitude: -122.48 }), [], 'Bellingham');
  assert.deepEqual(errs({ zone1_latitude: 49.28, zone1_longitude: -123.12 }), [
    'zone1_latitude:outside_wa',
  ]);
  assert.deepEqual(
    errs({ zone1_latitude: 45.52, zone1_longitude: -122.68 }),
    [],
    'Portland border ok',
  );
  assert.deepEqual(errs({ zone1_latitude: 40.7, zone1_longitude: -74 }), [
    'zone1_latitude:outside_wa',
  ]);
  assert.deepEqual(errs({ zone2_latitude: 47.6 }), ['zone2_longitude:required']);
  assert.deepEqual(errs({ zone1_latitude: 47.6, zone1_longitude: -122.3, zone1_radius_km: 0 }), [
    'zone1_radius_km:radius',
  ]);
  assert.deepEqual(errs({ zone1_latitude: 47.6, zone1_longitude: -122.3, zone1_radius_km: 101 }), [
    'zone1_radius_km:radius',
  ]);
  assert.deepEqual(errs({ zone1_latitude: 47.6, zone1_longitude: -122.3, zone1_name: 'a\u0000' }), [
    'zone1_name:name_invalid',
  ]);
  assert.equal(normalizeConfig({ ...base }).zones.length, 0, 'every zone is optional');
});

test('lists: ids or names, unique, bounded per source', () => {
  assert.deepEqual(readList(' 7, Seattle ;seattle,, 7 ', 4).entries, [
    { id: 7, text: '7' },
    { name: 'seattle', text: 'Seattle' },
  ]);
  assert.equal(readList('a,b,c,d,e', 4).error, 'list_too_many');
  assert.equal(readList('x'.repeat(61), 4).error, 'list_invalid');
  assert.equal(readList('a\nb', 4).error, 'list_invalid');
  const c = normalizeConfig({ access_code: CODE, travel_times: '1,2,3,4,5,6,7' });
  assert.deepEqual(c.errors, [{ field: 'travel_times', code: 'list_too_many' }]);
  assert.deepEqual(c.lists.travel, []);
});

test('the interval: whole minutes 5-60, else 10 and an error', () => {
  for (const [value, minutes, error] of [
    [5, 5, false],
    ['60', 60, false],
    [4, 10, true],
    [61, 10, true],
    [7.5, 10, true],
    ['', 10, false],
  ]) {
    const c = normalizeConfig({ access_code: CODE, refresh_minutes: value });
    assert.equal(c.refreshMinutes, minutes, String(value));
    assert.equal(c.errors.length > 0, error, String(value));
  }
});
