// -----------------------------------------------------------------------------
// /data on disk: absent, unreadable (never overwritten by the app), too large,
// saved through a temporary file and a rename.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sanitize } from '../src/app.js';
import { createFileStore } from '../src/store.js';

test('file store: absent, saved, read back; garbage and oversize are unreadable', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wsdot-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.json');
  const store = createFileStore(file);
  assert.deepEqual(await store.load(), { status: 'absent', data: {} });
  await store.save({ a: 1 });
  assert.deepEqual(await store.load(), { status: 'ok', data: { a: 1 } });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { a: 1 });
  await writeFile(file, '{"a":');
  assert.equal((await store.load()).status, 'unreadable');
  await writeFile(file, '[1]');
  assert.equal((await store.load()).status, 'unreadable');
  await writeFile(file, `"${'x'.repeat(1024 * 1024 + 10)}"`);
  assert.equal((await store.load()).status, 'unreadable');
  const dirStore = createFileStore(dir);
  assert.equal((await dirStore.load()).status, 'unreadable');
});

test('sanitize: odd values dropped, a date in the future flagged, refusal bounded', () => {
  const wall = Date.UTC(2026, 10, 27);
  const s = sanitize(
    {
      salt: 'not hex',
      refused: { fp: 'abc', at: wall - 1 },
      sources: {
        alerts: { lastAttemptAt: wall + 1000, pause: { until: 'x', kind: 'evil', level429: 99 } },
        travel: { lastAttemptAt: wall - 1000 },
        cameras: { lastAttemptAt: 1 },
      },
      zones: {
        1: { fingerprint: 'f', seen: { 12: wall, x: wall, 13: -1 } },
        9: { fingerprint: 'f' },
      },
      catalog: { passes: { 11: 'Snoqualmie', x: 'y', 12: 3 }, __proto__: { polluted: true } },
    },
    wall,
  );
  assert.match(s.salt, /^[0-9a-f]{32}$/);
  assert.equal(s.refused, null);
  assert.equal(s.future, true);
  assert.equal(s.sources.alerts.lastAttemptAt, undefined);
  assert.deepEqual(s.sources.alerts.pause, {
    until: null,
    kind: 'http',
    status: null,
    level429: 0,
    level5xx: 0,
    levelHttp: 0,
    levelDenied: 0,
  });
  assert.equal(s.sources.travel.lastAttemptAt, wall - 1000);
  assert.equal(s.sources.cameras, undefined);
  assert.deepEqual(s.zones, { 1: { fingerprint: 'f', seen: { 12: wall } } });
  assert.deepEqual(s.catalog.passes, { 11: 'Snoqualmie' });
  assert.equal({}.polluted, undefined);
  assert.deepEqual(sanitize({ refused: { fp: 'ab', fp2: '0c', at: wall } }, wall).refused, {
    fp: 'ab',
    fp2: '0c',
    at: wall,
  });
  // Without both 8-bit fingerprints a refusal cannot tell a new code: dropped.
  for (const refused of [
    { fp: 'ab', at: wall },
    { fp: 'ab', fp2: '0c1', at: wall },
    { fp: 'ab', fp2: 'zz', at: wall },
    { fp: 'ab', fp2: '0c', at: wall + 1 },
  ]) {
    assert.equal(sanitize({ refused }, wall).refused, null);
  }
});
