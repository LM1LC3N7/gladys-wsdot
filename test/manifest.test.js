// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { existsSync } from 'node:fs';
import {
  ACTIONS,
  PRIORITIES,
  RADIUS_DEFAULT,
  RADIUS_MAX,
  RADIUS_MIN,
  REFRESH_DEFAULT,
  REFRESH_MAX,
  REFRESH_MIN,
  SCENE_TRIGGER,
  WA_ENVELOPE,
  ZONE_SLOTS,
} from '../src/constants.js';
import { LANGUAGES, LIST_KEYS, normalizeConfig, zoneKeys } from '../src/config.js';
import { buildDevices } from '../src/devices.js';
import { CATALOG, CONFIG, createdDevices } from './helpers/setup.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const index = read('index.js');
const dockerfile = read('Dockerfile');
const SEMVER = /^\d+\.\d+\.\d+$/;

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) yield* texts(item, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

test('the store basics; one version in the four places, never pinned', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.match(manifest.version, SEMVER);
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/gladys-wsdot:${manifest.version}`);
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(lock.name, pkg.name);
  assert.equal(pkg.name, 'gladys-wsdot');
  assert.equal(pkg.license, 'Apache-2.0');
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
  assert.match(
    pkg.dependencies['@gladysassistant/integration-sdk'],
    /^\^\d+\.\d+\.\d+$/,
    'never pinned',
  );
  assert.deepEqual(manifest.categories, ['transport']);
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.equal(manifest.gladys_version, '>=5.3.0', 'countries need 5.3.0');
  assert.equal(manifest.keywords, undefined);
  assert.deepEqual(manifest.countries, ['US']);
  assert.match(
    manifest.cover_image,
    /^https:\/\/raw\.githubusercontent\.com\/LM1LC3N7\/gladys-wsdot\//,
  );
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    assert.ok(read(`docs/${lang}.md`).length >= 300, `docs/${lang}.md is too short for the store`);
  }
  assert.match(manifest.description.en, /Unofficial/);
  assert.match(manifest.description.fr, /Non officiel/);
});

test('the cover is an 800 x 534 PNG', () => {
  const png = readFileSync(new URL('../cover.png', import.meta.url));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 800);
  assert.equal(png.readUInt32BE(20), 534);
});

test('every text is in English and French; placeholders too', () => {
  for (const [path, text] of texts(manifest)) {
    for (const lang of ['en', 'fr']) assert.ok(text[lang]?.trim(), `${path} needs ${lang}`);
  }
  for (const field of manifest.config_schema) {
    if ('placeholder' in field) assert.equal(typeof field.placeholder, 'object', field.key);
  }
});

test('the configuration matches the code; no key prefixed gladys_; the secret', () => {
  const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));
  const expected = ['intro', 'access_code', 'language', 'refresh_minutes'];
  for (const slot of ZONE_SLOTS) {
    const keys = zoneKeys(slot);
    expected.push(`zone${slot}`, keys.name, keys.latitude, keys.longitude, keys.radius);
    assert.equal(fields[keys.latitude].required, false);
    assert.equal(fields[keys.latitude].min, WA_ENVELOPE.minLat);
    assert.equal(fields[keys.latitude].max, WA_ENVELOPE.maxLat);
    assert.equal(fields[keys.longitude].min, WA_ENVELOPE.minLon);
    assert.equal(fields[keys.longitude].max, WA_ENVELOPE.maxLon);
    assert.equal(fields[keys.radius].default, RADIUS_DEFAULT);
    assert.equal(fields[keys.radius].min, RADIUS_MIN);
    assert.equal(fields[keys.radius].max, RADIUS_MAX);
    // The example name is not the key.
    assert.doesNotMatch(fields[keys.name].placeholder.en, /zone\d/);
  }
  expected.push('followed', ...Object.values(LIST_KEYS));
  assert.deepEqual(Object.keys(fields), expected);
  for (const key of Object.keys(fields)) assert.doesNotMatch(key, /^gladys_/i);
  assert.equal(fields.refresh_minutes.default, REFRESH_DEFAULT);
  assert.equal(fields.refresh_minutes.min, REFRESH_MIN);
  assert.equal(fields.refresh_minutes.max, REFRESH_MAX);
  assert.deepEqual(
    fields.language.options.map((o) => o.value),
    LANGUAGES,
  );
  // The access code: a secret, required, no default, described as kept by Gladys.
  assert.equal(fields.access_code.type, 'secret');
  assert.equal(fields.access_code.required, true);
  assert.ok(!('default' in fields.access_code));
  assert.ok(!('placeholder' in fields.access_code));
  assert.match(
    fields.access_code.description.en,
    /Kept by Gladys in its database, never shown again, sent only to WSDOT/,
  );
  assert.match(
    fields.access_code.description.fr,
    /Gardé par Gladys dans sa base, jamais réaffiché, envoyé seulement à WSDOT/,
  );
  for (const field of manifest.config_schema.filter((f) =>
    ['secret', 'password'].includes(f.type),
  )) {
    assert.ok(!('default' in field));
  }
  for (const link of fields.intro.links) assert.match(link.url, /^https:\/\//);
  assert.ok(fields.intro.links.some((l) => l.url === 'https://wsdot.wa.gov/traffic/api/'));
  // The defaults of the manifest are those of the code.
  const defaults = normalizeConfig({});
  assert.equal(defaults.refreshMinutes, fields.refresh_minutes.default);
  assert.equal(defaults.language, fields.language.default);
});

test('actions, scene trigger and handlers agree; read-only', () => {
  const handlers = read('src/handlers.js');
  assert.deepEqual(
    manifest.actions.map((a) => a.key),
    Object.values(ACTIONS),
  );
  assert.ok(handlers.includes('onAction(ACTIONS.TEST'));
  assert.ok(handlers.includes("on('connected'"));
  assert.ok(index.includes('registerHandlers(gladys, app'));
  for (const code of [index, handlers]) assert.ok(!code.includes('onSetValue'), 'read-only');
  assert.deepEqual(
    manifest.scene_triggers.map((s) => s.key),
    [SCENE_TRIGGER],
  );
  const trigger = manifest.scene_triggers[0];
  const options = (key) => trigger.fields.find((f) => f.key === key).options.map((o) => o.value);
  assert.deepEqual(options('priority'), [...PRIORITIES]);
  assert.equal(trigger.fields.find((f) => f.key === 'device').source, 'devices');
  assert.equal(manifest.scene_actions, undefined);
  assert.equal(manifest.widgets, undefined);
  for (const file of ['src/wsdot.js', 'src/app.js']) {
    const code = read(file).replace(/\/\/.*$/gm, '');
    for (const word of ["'POST'", "'PUT'", "'DELETE'", 'Mozilla']) {
      assert.ok(!code.includes(word), `${file}: never ${word}`);
    }
  }
});

test('the scene data keys are declared (variables and fields), at most 30', async () => {
  const { sceneData } = await import('../src/app.js');
  const { readAlert } = await import('../src/wsdot.js');
  const { alert } = await import('./helpers/setup.js');
  const data = sceneData('ext:wsdot:zone:1', { alert: readAlert(alert(5)), distanceKm: 1.234 });
  const trigger = manifest.scene_triggers[0];
  const declared = new Set([...trigger.fields, ...trigger.variables].map((f) => f.key));
  for (const key of Object.keys(data)) assert.ok(declared.has(key), key);
  for (const variable of trigger.variables) assert.ok(variable.key in data, variable.key);
  assert.ok(Object.keys(data).length <= 30);
  for (const value of Object.values(data)) {
    assert.ok(value === null || ['string', 'number', 'boolean'].includes(typeof value));
    assert.notEqual(value, undefined);
    if (typeof value === 'number') assert.ok(Number.isFinite(value));
    if (typeof value === 'string') assert.ok(value.length <= 1000);
  }
});

test('the published devices follow the core rules (units, supported_options)', async () => {
  const gladys = createFakeGladys({ selector: 'wsdot' });
  const config = normalizeConfig({ ...CONFIG, zone2_latitude: 47.66, zone2_longitude: -117.42 });
  const resolved = {
    travel: [{ id: 2, name: 'Everett-Seattle' }],
    passes: [{ id: 11, name: null }],
    ferries: [{ id: 7, name: 'Seattle' }],
  };
  const devices = buildDevices(gladys, config, resolved);
  assert.equal(devices.length, 5);
  assert.equal(devices[3].name, 'WSDOT pass 11');
  let byCategory = null;
  const core = new URL('../../../Gladys/server/utils/constants.js', import.meta.url);
  if (existsSync(core)) {
    const { createRequire } = await import('node:module');
    byCategory = createRequire(import.meta.url)(core.pathname).DEVICE_FEATURE_UNITS_BY_CATEGORY;
  }
  for (const device of devices) {
    for (const feature of device.features) {
      const options = feature.supported_options ?? [];
      assert.equal(options.length, 0);
      assert.equal(feature.read_only, true);
      if (feature.unit && byCategory) {
        assert.ok(
          byCategory[feature.category]?.includes(feature.unit),
          `${feature.category} ${feature.unit}`,
        );
      }
    }
  }
  assert.ok(createdDevices(CONFIG, CATALOG).length === 4);
});

test('the licenses ship in the image; no name in LICENSE', () => {
  assert.match(dockerfile, /COPY .*LICENSE THIRD_PARTY_NOTICES\.md/);
  const license = read('LICENSE');
  assert.match(license, /Apache License\s+Version 2\.0/);
  assert.match(license, /Copyright \[yyyy\] \[name of copyright owner\]/);
  const notices = read('THIRD_PARTY_NOTICES.md');
  assert.match(notices, /Washington State Department of Transportation/);
  assert.match(notices, /gladys-testkit/);
});

test('the docs say what the data is not, and that no real code was used', () => {
  for (const file of ['docs/en.md', 'README.md']) {
    assert.match(read(file), /not an official source/i, file);
    assert.match(read(file), /never been tested with a(\s|>)+real access code/i, file);
    assert.match(read(file), /Data: Washington State Department of Transportation/, file);
  }
  assert.match(read('docs/fr.md'), /pas une source officielle/i);
  assert.match(read('docs/fr.md'), /jamais été testée avec un(\s|>)+vrai code d'accès/i);
});
