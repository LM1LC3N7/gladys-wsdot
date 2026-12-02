// -----------------------------------------------------------------------------
// The integration: reads the WSDOT sources the configuration needs (highway
// alerts, travel times, mountain passes, ferry sailing space), one request
// per source for the whole state (grouped reads), publishes what each device
// sees, fires the "new alert" scene trigger, and tells in the status exactly
// where each source stands.
//
// Pace and courtesy toward the source:
//   - one request at a time, 2 s at least between the starts of two;
//   - each source is read at its interval (passes: 30 min at the fastest),
//     measured from the start of its last attempt, never sooner: neither a
//     restart (the time of the attempt is in /data, written before the
//     request), nor a reconnection, a saved configuration, Discovery or the
//     test button reads sooner (a zone added or moved is evaluated against the
//     alerts already read);
//   - a 429, a 5xx or another unexpected answer pauses THAT source only
//     (bounded, doubled, kept in /data): one source in trouble never holds
//     the others;
//   - an access code refused by every source of a round stops every read until
//     the code is changed or the test button is pressed (one try).
//
// Gladys is never waited for on the reading path: states, scene events,
// Discovery and the status go through small latest-wins queues, so a slow or
// absent Gladys holds neither the rounds nor the answer of a handler.
//
// Clocks: the decisions (gap, pause, period) use the monotonic clock, read
// once per decision; the wall clock serves only /data (restart) and the times
// shown. Whether data is in effect, fresh or new is judged against the `Date`
// header of the answer when it is believable.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import {
  CATALOG_MAX,
  CONFIG_RETRY_FIRST,
  CONFIG_RETRY_MAX,
  DATE_SANITY,
  FEATURES,
  FERRIES_MAX_INTERVAL,
  FRESH_ALERT,
  LOAD_BOUND,
  MINUTE,
  PASS_STALE,
  PASSES_MIN_INTERVAL,
  PAUSE_429_FIRST,
  PAUSE_5XX_FIRST,
  PAUSE_LEVEL_MAX,
  PAUSE_MAX,
  PAUSE_MIN,
  REFRESH_MAX,
  REFRESH_MIN,
  RELOAD_EVERY,
  REQUEST_GAP,
  SAVE_BOUND,
  SCENE_EVENTS_PER_READ,
  SCENE_TEXT_MAX,
  SCENE_TRIGGER,
  SECOND,
  SEEN_KEEP,
  SEEN_MAX,
  SOURCES,
  STALE_AFTER,
  TRAVEL_STALE,
  ZONE_SLOTS,
} from './constants.js';
import { neededSources, normalizeConfig } from './config.js';
import { buildDevices, deviceIds } from './devices.js';
import { M, SOURCE_NAMES, configErrors, failure, formatTime, zoneLabel } from './i18n.js';
import {
  isHigh,
  matchZone,
  passText,
  resolve,
  terminalView,
  zoneCounts,
  zoneSummary,
} from './model.js';
import { createFileStore } from './store.js';
import { getJson, readSource, sourceUrl } from './wsdot.js';

const STATUS_MAX = 1500;
const LANGS = ['en', 'fr'];
/** No timer is ever armed for longer (never an infinite or overflowing delay). */
const DELAY_MAX = PAUSE_MAX + REFRESH_MAX * MINUTE;
/** Scene events waiting for Gladys, at most (the oldest go first). */
const SCENE_QUEUE_MAX = 30;
/** A source time this far ahead of the server time is not believed. */
const AHEAD = 5 * MINUTE;

const isTime = (value) => Number.isFinite(value) && value > 0;
/** The answers that pause their source: 429, 5xx, other unexpected statuses. */
const PAUSING = ['rate', 'server', 'http'];
/** The pause kinds /data may hold. */
const PAUSE_KINDS = [...PAUSING, 'denied'];
const NO_PAUSE = () => ({
  until: null,
  kind: null,
  status: null,
  level429: 0,
  level5xx: 0,
  levelHttp: 0,
  levelDenied: 0,
});
const bounded = (ms) => Math.min(DELAY_MAX, Math.max(0, Number.isFinite(ms) ? ms : 0));

export class WsdotApp {
  constructor({
    gladys,
    logger = console,
    now = () => Date.now(),
    monotonic = () => performance.now(),
    timers = globalThis,
    store = createFileStore(),
    fetchImpl = (...args) => fetch(...args),
    bases = {},
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.bases = bases;

    /** Bumped by every start and stop: an older round goes quiet. */
    this.gen = 0;
    /** Bumped by every connection and disconnection (config retry loop). */
    this.connGen = 0;
    this.config = null;
    this.cycleTimer = null;
    this.reloadTimer = null;
    this.reloading = false;
    this.sleeps = new Set();
    this.pendingStart = undefined;
    this.starting = null;

    this.lastRequestMono = -Infinity;
    this.inflight = null;
    this.requestAbort = null;
    /** Per source: attempts, due time, pause, last result and data. */
    this.src = Object.fromEntries(
      SOURCES.map((source) => [
        source,
        {
          lastAttemptMono: null,
          nextDueMono: null,
          pauseUntilMono: null,
          forceDue: false,
          auth: null,
          authMono: null,
          result: null,
          cache: null,
        },
      ]),
    );
    this.okInProcess = false;
    /**
     * The refused access code, whole, in memory only (never in /data, a log
     * or a status): set by a refusal in this process or by a refusal of /data
     * whose fingerprints match the code in use. Any other code is new.
     */
    this.refusedCode = null;
    /** The code of the last configuration applied (memory only): tells a changed code. */
    this.appliedCode = null;
    /** Set by stop(), cleared by the next configuration: nothing runs meanwhile. */
    this.stopped = false;

    this.loaded = false;
    this.storeStatus = 'absent';
    this.persisted = emptyState();
    /** The start of the process. */
    this.startMono = this.monotonic();
    /** Whether /data tells the last attempts (null: not known yet). */
    this.dataTells = null;
    this.saveFailed = false;

    /** Source time last published per feature (travel times, passes). */
    this.sent = new Map();
    /** Latest-wins queues toward Gladys. */
    this.pendingStates = new Map();
    this.statesFlight = null;
    this.pendingScenes = [];
    this.scenesFlight = null;
    this.pendingStatus = null;
    this.statusFlight = null;
    this.lastStatus = null;
    this.pendingDevices = null;
    this.devicesFlight = null;
    this.lastDevicesKey = null;
  }

  // --- Lifecycle -------------------------------------------------------------

  /**
   * A connection to Gladys: read the configuration, then start. A failing
   * `getConfig()` is retried forever, spaced out (5 s doubled up to 5 min),
   * with the status saying so.
   */
  async connected() {
    const conn = ++this.connGen;
    // A new connection: Gladys gets everything again (status, Discovery, values).
    this.lastStatus = null;
    this.lastDevicesKey = null;
    this.sent.clear();
    let delay = CONFIG_RETRY_FIRST;
    for (;;) {
      let raw;
      try {
        raw = await this.gladys.getConfig();
      } catch (err) {
        if (conn !== this.connGen) return;
        this.logger.warn(
          `Configuration not read (${err?.name ?? 'Error'}); retry in ${delay / SECOND} s`,
        );
        this.queueStatus(false, M.configRetry({ seconds: Math.round(delay / SECOND) }));
        await this.sleep(delay);
        if (conn !== this.connGen) return;
        delay = Math.min(delay * 2, CONFIG_RETRY_MAX);
        continue;
      }
      if (conn !== this.connGen) return;
      await this.start(raw);
      return;
    }
  }

  async disconnected() {
    this.connGen += 1;
    await this.stop();
  }

  /**
   * Apply a configuration. Configurations saved in a row apply one after the
   * other, the last one winning.
   */
  start(raw) {
    this.pendingStart = { raw };
    if (!this.starting) {
      this.starting = (async () => {
        try {
          while (this.pendingStart) {
            const { raw: next } = this.pendingStart;
            this.pendingStart = undefined;
            await this.applyConfig(next);
          }
        } finally {
          this.starting = null;
        }
      })();
    }
    return this.starting;
  }

  async stop() {
    this.gen += 1;
    this.stopped = true;
    this.cancelTimers();
    // A request in flight is cut: nothing goes on after a stop.
    this.requestAbort?.abort();
    this.requestAbort = null;
    if (this.reloadTimer) this.timers.clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    await this.persist();
  }

  /** Waits for the start in progress and the request in flight (tests). */
  async idle() {
    while (this.starting || this.inflight) {
      await this.starting;
      await this.inflight;
    }
  }

  cancelTimers() {
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
    for (const sleep of this.sleeps) {
      this.timers.clearTimeout(sleep.timer);
      sleep.resolve();
    }
    this.sleeps.clear();
  }

  /** A wait on the injected timers, released at once by a stop. */
  sleep(ms) {
    return new Promise((resolve) => {
      const entry = { resolve };
      entry.timer = this.timers.setTimeout(() => {
        this.sleeps.delete(entry);
        resolve();
      }, bounded(ms));
      this.sleeps.add(entry);
    });
  }

  intervalOf(source) {
    const interval = (this.config?.refreshMinutes ?? REFRESH_MIN) * MINUTE;
    if (source === 'passes') return Math.max(interval, PASSES_MIN_INTERVAL);
    // The sailing space changes every few seconds: never older than 15 min.
    if (source === 'ferries') return Math.min(interval, FERRIES_MAX_INTERVAL);
    return interval;
  }

  needed() {
    return this.config ? neededSources(this.config) : [];
  }

  async applyConfig(raw) {
    this.gen += 1;
    this.stopped = false;
    const gen = this.gen;
    this.cancelTimers();
    const config = normalizeConfig(raw);
    this.config = config;
    await this.load();
    if (gen !== this.gen) return;
    for (const error of config.errors) {
      this.logger.warn(`Configuration: field ${error.field} refused (${error.code})`);
    }
    this.publishDevices();
    if (!config.accessCode) {
      this.queueStatus(false, this.withErrors(M.noCode));
      return;
    }
    if (this.needed().length === 0) {
      this.queueStatus(false, this.withErrors(M.nothing));
      return;
    }
    // Another code than the last one applied: what the services said of the
    // old one (a service refusing it, its pause) no longer counts.
    const codeChanged = this.appliedCode !== null && this.appliedCode !== config.accessCode;
    this.appliedCode = config.accessCode;
    let lifted = false;
    if (codeChanged) {
      for (const source of SOURCES) this.src[source].auth = null;
      lifted = this.liftDeniedPauses();
    }
    // A refused code replaced by another one: tried at once, always.
    const refused = this.persisted.refused;
    if (refused && !this.isRefusedCode(config.accessCode)) {
      this.logger.info('A new access code: the refusal is lifted');
      this.liftRefusal();
      lifted = true;
    } else if (refused) this.refusedCode = config.accessCode;
    if (lifted) {
      await this.persist();
      if (gen !== this.gen) return;
    }
    if (this.dataTells === null) await this.checkData();
    if (gen !== this.gen) return;
    this.syncFromData();
    // Zones added or moved, lists changed: what was already read is used at
    // once, never a request sooner than the interval.
    for (const source of SOURCES) this.publishSource(source, { replay: true });
    this.scheduleCycle(gen);
    this.updateStatus();
  }

  /**
   * The due time and the pause of each source, from what this process did or
   * else from /data (one clock read for the decision).
   */
  syncFromData() {
    const wall = this.now();
    const mono = this.monotonic();
    for (const source of SOURCES) {
      const s = this.src[source];
      const interval = this.intervalOf(source);
      const last = this.persisted.sources[source]?.lastAttemptAt;
      if (s.forceDue) s.nextDueMono = mono;
      else if (s.lastAttemptMono !== null) s.nextDueMono = s.lastAttemptMono + interval;
      else if (!this.dataTells) {
        // /data cannot tell the last attempt (unreadable, not writable, a
        // date in the future): a restart never reads at once.
        s.nextDueMono = this.startMono + REFRESH_MIN * MINUTE;
      } else if (isTime(last)) {
        s.nextDueMono = mono + Math.min(interval, Math.max(0, last + interval - wall));
      } else s.nextDueMono = mono;
      const pause = this.persisted.sources[source]?.pause;
      if (pause && isTime(pause.until) && pause.until > wall && pause.until - wall <= PAUSE_MAX) {
        const until = mono + (pause.until - wall);
        if (s.pauseUntilMono === null || s.pauseUntilMono < until) s.pauseUntilMono = until;
      }
    }
  }

  /**
   * Whether /data tells when WSDOT was last read: readable, with no date in
   * the future, and writable (checked by writing it back before any read).
   */
  async checkData() {
    if (this.storeStatus === 'unreadable') this.dataTells = false;
    else if (this.persisted.future) {
      this.logger.warn('A last attempt in /data is in the future: not believed');
      this.dataTells = false;
    } else {
      // Readable is not enough: a /data that cannot be written (read-only,
      // frozen) would keep an old attempt time and let every restart read.
      this.dataTells = await this.persist();
      if (!this.dataTells) this.saveFailed = true;
    }
  }

  scheduleCycle(gen) {
    if (gen !== this.gen) return;
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
    if (this.persisted.refused || !this.config?.accessCode) return;
    const mono = this.monotonic();
    let next = null;
    for (const source of this.needed()) {
      const at = this.dueOf(source);
      if (next === null || at < next) next = at;
    }
    if (next === null) return;
    this.cycleTimer = this.timers.setTimeout(
      () => {
        this.cycleTimer = null;
        this.runCycle(gen).catch((err) => {
          this.logger.error(`Read failed (${err?.name ?? 'Error'}); next try at the interval`);
          // Never left without a timer: the next round is armed anyway.
          if (gen === this.gen && !this.cycleTimer) {
            this.cycleTimer = this.timers.setTimeout(() => {
              this.cycleTimer = null;
              this.scheduleCycle(gen);
            }, this.intervalOf('alerts'));
          }
        });
      },
      bounded(next - mono + 1),
    );
  }

  /** When a source may be read: its due time, or the end of its pause. */
  dueOf(source) {
    const s = this.src[source];
    return Math.max(s.nextDueMono ?? this.monotonic(), s.pauseUntilMono ?? -Infinity);
  }

  // --- /data -----------------------------------------------------------------

  /** Reads /data once (bounded); unreadable or slow: read again every 10 s. */
  async load() {
    if (this.loaded) {
      if (this.storeStatus === 'unreadable') this.armReload();
      return;
    }
    this.loaded = true;
    const result = await this.boundedLoad();
    this.storeStatus = result.status;
    if (result.status === 'unreadable') {
      this.logger.warn(
        'The state file of /data is unreadable: left untouched, running from memory',
      );
      this.persisted = sanitize({}, this.now());
      this.armReload();
      return;
    }
    this.persisted = sanitize(result.data, this.now());
  }

  async boundedLoad() {
    let timer;
    const late = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve({ status: 'unreadable', data: {} }), LOAD_BOUND);
    });
    try {
      return await Promise.race([
        Promise.resolve()
          .then(() => this.store.load())
          .catch(() => ({ status: 'unreadable', data: {} })),
        late,
      ]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  armReload() {
    if (this.reloadTimer || this.reloading) return;
    this.reloadTimer = this.timers.setTimeout(() => {
      this.reloadTimer = null;
      this.reload().catch(() => {});
    }, RELOAD_EVERY);
  }

  /** /data read again; readable at last: merged with memory, never overwritten blindly. */
  async reload() {
    if (this.reloading || this.stopped) return;
    const gen = this.gen;
    this.reloading = true;
    let result;
    try {
      result = await this.boundedLoad();
    } finally {
      this.reloading = false;
    }
    // Stopped or restarted meanwhile: this read is dropped (a start reads again).
    if (this.stopped || gen !== this.gen) {
      if (!this.stopped && this.storeStatus === 'unreadable') this.armReload();
      return;
    }
    if (result.status === 'unreadable') {
      this.armReload();
      return;
    }
    this.merge(sanitize(result.data, this.now()));
    this.storeStatus = result.status;
    this.logger.info('The state file of /data is readable again');
    if (!this.persisted.future) {
      this.dataTells = await this.persist();
      this.saveFailed = !this.dataTells;
    }
    if (!this.config || this.stopped || gen !== this.gen) return;
    this.syncFromData();
    this.scheduleCycle(gen);
    this.updateStatus();
  }

  /** What /data says, merged under what this process knows. */
  merge(loaded) {
    const mine = this.persisted;
    const sources = {};
    for (const source of SOURCES) {
      const a = mine.sources[source] ?? {};
      const b = loaded.sources[source] ?? {};
      const entry = {};
      const last = Math.max(a.lastAttemptAt ?? 0, b.lastAttemptAt ?? 0);
      if (last > 0) entry.lastAttemptAt = last;
      const pa = a.pause?.until ?? 0;
      const pb = b.pause?.until ?? 0;
      if (a.pause || b.pause) entry.pause = pa >= pb ? a.pause : b.pause;
      sources[source] = entry;
    }
    const catalog = {};
    for (const kind of ['travel', 'passes', 'ferries']) {
      catalog[kind] = boundCatalog({ ...loaded.catalog[kind], ...mine.catalog[kind] });
    }
    // The zones seen in this process were fingerprinted with this salt.
    const zones = { ...loaded.zones, ...mine.zones };
    this.persisted = {
      salt: mine.salt,
      refused: this.mergeRefusal(mine, loaded),
      sources,
      zones: loaded.salt === mine.salt ? zones : mine.zones,
      catalog,
      future: loaded.future,
    };
  }

  /** Saves /data without ever waiting more than SAVE_BOUND for it. */
  async persist() {
    if (!this.loaded || this.storeStatus === 'unreadable') return false;
    let timer;
    const late = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('late'), SAVE_BOUND);
    });
    // eslint-disable-next-line no-unused-vars
    const { future, ...data } = this.persisted;
    try {
      const outcome = await Promise.race([
        Promise.resolve()
          .then(() => this.store.save(data))
          .then(() => 'saved'),
        late,
      ]);
      if (outcome === 'late') this.logger.warn('Saving /data is slow: going on without waiting');
      return outcome === 'saved';
    } catch (err) {
      this.logger.warn(`Saving /data failed (${err?.code ?? err?.name ?? 'Error'})`);
      return false;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /**
   * A refusal of /data read again late (it was unreadable at the start): it
   * counts only if nothing was read since with any code, and only for the
   * code it was written for (its fingerprints, under the salt of that file);
   * kept under this process's salt. Another code is tried at once.
   */
  mergeRefusal(mine, loaded) {
    if (mine.refused) return mine.refused;
    if (this.okInProcess || !loaded.refused) return null;
    const code = this.config?.accessCode;
    if (!code) return null;
    if (!fingerprintsMatch(loaded.refused, code, loaded.salt)) {
      this.logger.info('A new access code: the refusal is lifted');
      for (const source of this.needed()) this.src[source].forceDue = true;
      return null;
    }
    this.refusedCode = code;
    return { ...codeFingerprints(code, mine.salt), at: loaded.refused.at };
  }

  /**
   * Whether `code` is the refused one. Known whole in this process: any other
   * code is new. From /data only (an earlier process): its two 8-bit
   * fingerprints, which another code matches once in 65536 (the button lifts
   * that case).
   */
  isRefusedCode(code) {
    if (this.refusedCode !== null) return code === this.refusedCode;
    return fingerprintsMatch(this.persisted.refused, code, this.persisted.salt);
  }

  /** The refusal lifted (a new code, the button): every needed source tried at once. */
  liftRefusal() {
    this.persisted.refused = null;
    this.refusedCode = null;
    for (const source of SOURCES) this.src[source].auth = null;
    this.liftDeniedPauses();
    for (const source of this.needed()) this.src[source].forceDue = true;
  }

  /** A salted fingerprint of a zone: never its coordinates in clear. */
  zoneFingerprint(zone) {
    return createHash('sha256')
      .update(JSON.stringify([this.persisted.salt, zone.latitude, zone.longitude, zone.radiusKm]))
      .digest('hex')
      .slice(0, 32);
  }

  // --- Discovery, actions ----------------------------------------------------

  /** The routes, passes and terminals of the configuration WSDOT names. */
  resolved(kind) {
    if (!this.config) return { found: [], missing: [], ambiguous: [] };
    return resolve(this.config.lists[kind], this.persisted.catalog[kind] ?? {});
  }

  devices() {
    const config = this.config ?? normalizeConfig(this.gladys.config);
    const resolved = {};
    for (const kind of ['travel', 'passes', 'ferries']) {
      resolved[kind] = this.config ? this.resolved(kind).found : [];
    }
    return buildDevices(this.gladys, config, resolved);
  }

  /** Discovery, latest wins; a list already given is not sent again. */
  publishDevices({ force = false } = {}) {
    const devices = this.devices();
    const key = JSON.stringify(devices);
    if (!force && key === this.lastDevicesKey && !this.devicesFlight) return;
    this.pendingDevices = { devices, key };
    this.flushDevices();
  }

  flushDevices() {
    if (this.devicesFlight || !this.pendingDevices) return;
    const { devices, key } = this.pendingDevices;
    this.pendingDevices = null;
    this.devicesFlight = Promise.resolve()
      .then(() => this.gladys.publishDiscoveredDevices(devices))
      .then(
        () => {
          this.lastDevicesKey = key;
        },
        (err) => this.logger.warn(`Discovery not published (${err?.name ?? 'Error'})`),
      )
      .finally(() => {
        this.devicesFlight = null;
        this.flushDevices();
      });
  }

  /** Discovery: the configuration and what WSDOT named, never a read. */
  scan() {
    this.publishDevices({ force: true });
  }

  /**
   * A device created (or updated) in Gladys: its values are sent from what
   * was already read, when still fresh; never a read.
   */
  deviceCreated(device) {
    const id = device?.external_id;
    if (typeof id !== 'string') return;
    for (const key of [...this.sent.keys()]) if (key.startsWith(`${id}:`)) this.sent.delete(key);
    for (const source of SOURCES) this.publishSource(source, { replay: true, device: id });
  }

  /**
   * The test button: what the last read of each source gave and when the
   * next one comes. It never reads, except once to try a refused access code
   * again (5 minutes at least after the last attempt).
   */
  testConnection() {
    if (this.persisted.refused && this.config?.accessCode && this.needed().length > 0) {
      const mono = this.monotonic();
      const last = Math.max(
        ...SOURCES.map((s) => this.src[s].lastAttemptMono ?? -Infinity),
        this.startMono - REFRESH_MIN * MINUTE,
      );
      const wall = this.now();
      const lastWall = Math.max(
        0,
        ...SOURCES.map((s) => this.persisted.sources[s]?.lastAttemptAt ?? 0),
      );
      const waitMono = last + REFRESH_MIN * MINUTE - mono;
      const waitWall = lastWall + REFRESH_MIN * MINUTE - wall;
      const wait = Math.max(waitMono, lastWall > wall ? REFRESH_MIN * MINUTE : waitWall);
      if (wait > 0) return M.retryLater({ at: formatTime(wall + wait, 'en') });
      this.logger.info('Test button: the refused access code is tried again');
      this.liftRefusal();
      this.syncFromData();
      this.scheduleCycle(this.gen);
      this.updateStatus();
      return M.retrying;
    }
    return this.composeStatus().message;
  }

  // --- The read round --------------------------------------------------------

  async runCycle(gen) {
    if (gen !== this.gen) return;
    // A timer may fire a little early: the round waits for its due time.
    const mono = this.monotonic();
    const due = this.needed().filter((source) => this.dueOf(source) <= mono);
    if (due.length === 0) {
      this.scheduleCycle(gen);
      return;
    }
    await this.round(gen, due);
  }

  /** One round: the due sources, one request at a time. */
  async round(gen, due) {
    const mono = this.monotonic();
    const wall = this.now();
    const code = this.config.accessCode;
    const before = new Map();
    for (const source of due) {
      const s = this.src[source];
      before.set(source, { lastAttemptMono: s.lastAttemptMono, nextDueMono: s.nextDueMono });
      s.lastAttemptMono = mono;
      s.nextDueMono = mono + this.intervalOf(source);
      s.forceDue = false;
      this.persisted.sources[source] = { ...this.persisted.sources[source], lastAttemptAt: wall };
    }
    // The time of the attempt is in /data before the first request.
    const saved = await this.persist();
    this.saveFailed = !saved && this.storeStatus !== 'unreadable';
    const left = new Set(due);
    for (const source of due) {
      if (gen !== this.gen || this.persisted.refused) break;
      left.delete(source);
      if (this.pausedFor(source) > 0) {
        this.recordFailure(source, { kind: 'paused' });
        continue;
      }
      const answer = await this.request(source, gen);
      if (answer === null) {
        left.add(source);
        break;
      }
      // A refusal of the source pauses it even when the configuration changed
      // or Gladys reconnected while the request was out.
      if (!answer.ok && PAUSING.includes(answer.kind)) this.startPause(source, answer);
      if (this.stopped) return;
      // An answer to the code still configured is used even when the
      // configuration was saved meanwhile; to an older code it is dropped and
      // the source read again at once.
      if (this.config?.accessCode !== code) {
        left.add(source);
        break;
      }
      this.onAnswer(source, answer);
    }
    if (gen !== this.gen) {
      // A new configuration took over mid-round: the sources not read are
      // read again at once by it, never left an interval behind.
      if (this.stopped) return;
      for (const source of left) {
        const s = this.src[source];
        const was = before.get(source);
        s.lastAttemptMono = was.lastAttemptMono;
        s.nextDueMono = was.nextDueMono;
        s.forceDue = true;
      }
      if (!this.starting) {
        this.syncFromData();
        this.scheduleCycle(this.gen);
      }
      await this.persist();
      return;
    }
    // The next round is armed before /data and the status.
    this.scheduleCycle(gen);
    const savedAfter = await this.persist();
    if (this.storeStatus !== 'unreadable') this.saveFailed = this.saveFailed || !savedAfter;
    if (gen !== this.gen) return;
    this.publishDevices();
    this.updateStatus();
  }

  /**
   * One answer. The access code is taken as refused only when EVERY source
   * the configuration needs refuses it, none having accepted it since: a
   * service refusing while another accepts it is paused like any error.
   */
  onAnswer(source, answer) {
    const s = this.src[source];
    if (answer.ok) {
      s.auth = 'ok';
      this.onRead(source, answer);
      return;
    }
    if (answer.kind !== 'denied') {
      // Any other answer says nothing of the code: an older refusal no longer counts.
      s.auth = null;
      this.onFailed(source, answer);
      return;
    }
    s.auth = 'denied';
    s.authMono = this.monotonic();
    const needed = this.needed();
    if (needed.length > 0 && needed.every((n) => this.deniedRecently(n))) {
      this.refuse(needed);
      return;
    }
    // Paused as "refused by this service", lifted with the refusal of the code.
    this.startPause(source, answer);
    this.onFailed(source, answer);
  }

  /** A refusal of this service seen within two of its intervals. */
  deniedRecently(source) {
    const s = this.src[source];
    return s.auth === 'denied' && this.monotonic() - s.authMono <= 2 * this.intervalOf(source);
  }

  /**
   * The pauses of the services that refused the code: lifted when the code is
   * refused (no hidden retry later), tried again by the button or replaced.
   * Whether one was lifted.
   */
  liftDeniedPauses() {
    let lifted = false;
    for (const source of SOURCES) {
      const entry = this.persisted.sources[source];
      if (entry?.pause?.kind !== 'denied') continue;
      delete entry.pause;
      this.src[source].pauseUntilMono = null;
      lifted = true;
    }
    return lifted;
  }

  refuse(sources) {
    this.logger.warn(`WSDOT refused the access code (${sources.join(', ')})`);
    this.liftDeniedPauses();
    this.persisted.refused = {
      ...codeFingerprints(this.config.accessCode, this.persisted.salt),
      at: this.now(),
    };
    this.refusedCode = this.config.accessCode;
    for (const source of sources) {
      this.src[source].auth = null;
      this.recordFailure(source, { kind: 'denied', status: null });
    }
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
  }

  /** A server date more than a day away from the local clock is not believed. */
  believableDate(at) {
    if (at === null || at === undefined) return null;
    if (Math.abs(at - this.now()) > DATE_SANITY) {
      this.logger.warn('The Date of the WSDOT answer is more than a day off: not used');
      return null;
    }
    return at;
  }

  /** The pause left for a source, in ms (0 when none). */
  pausedFor(source, mono = this.monotonic()) {
    const until = this.src[source].pauseUntilMono;
    return until === null ? 0 : Math.max(0, until - mono);
  }

  /**
   * One request, when its turn comes: after the one in flight, 2 s after the
   * start of the previous one. `null` when stopped meanwhile.
   */
  async request(source, gen) {
    for (;;) {
      if (gen !== this.gen) return null;
      if (this.inflight) {
        await this.inflight;
        continue;
      }
      const wait = this.lastRequestMono + REQUEST_GAP - this.monotonic();
      if (wait > 0) {
        await this.sleep(wait);
        continue;
      }
      break;
    }
    if (this.pausedFor(source) > 0) return { ok: false, kind: 'paused' };
    this.lastRequestMono = this.monotonic();
    const abort = new AbortController();
    this.requestAbort = abort;
    const job = getJson(sourceUrl(source, this.config.accessCode, this.bases), {
      fetchImpl: this.fetchImpl,
      timers: this.timers,
      signal: abort.signal,
    });
    this.inflight = job.then(
      () => {},
      () => {},
    );
    try {
      return await job;
    } finally {
      this.inflight = null;
      if (this.requestAbort === abort) this.requestAbort = null;
    }
  }

  onRead(source, answer) {
    const read = readSource(source, answer.json);
    if (!read) {
      this.onFailed(source, { kind: 'format', status: 200 });
      return;
    }
    if (read.skipped > 0)
      this.logger.info(`${source}: ${read.skipped} item(s) unreadable, ignored`);
    const s = this.src[source];
    const readAt = this.now();
    const readMono = this.monotonic();
    s.cache = { items: read.items, at: this.believableDate(answer.serverDate), readAt, readMono };
    s.result = { ok: true, readAt, readMono, count: read.items.length };
    s.pauseUntilMono = null;
    this.okInProcess = true;
    const entry = this.persisted.sources[source] ?? {};
    delete entry.pause;
    this.persisted.sources[source] = entry;
    if (source !== 'alerts') {
      const catalog = {};
      for (const item of read.items) if (item.name) catalog[item.id] = item.name;
      this.persisted.catalog[source] = boundCatalog(catalog);
    }
    this.publishSource(source, { replay: false });
  }

  onFailed(source, result) {
    this.logger.warn(
      `${source}: read failed (${result.kind}${result.status ? ` ${result.status}` : ''})`,
    );
    this.recordFailure(source, result);
  }

  recordFailure(source, result) {
    const s = this.src[source];
    const before = s.result;
    s.result = {
      ok: false,
      failure: { kind: result.kind, status: result.status },
      lastOkAt: before?.ok ? before.readAt : (before?.lastOkAt ?? null),
      lastOkMono: before?.ok ? before.readMono : (before?.lastOkMono ?? null),
    };
  }

  startPause(source, result) {
    const entry = this.persisted.sources[source] ?? {};
    const pause = entry.pause ?? NO_PAUSE();
    let duration;
    if (result.kind === 'rate') {
      pause.level429 = Math.min(pause.level429 + 1, PAUSE_LEVEL_MAX);
      duration = PAUSE_429_FIRST * 2 ** (pause.level429 - 1);
    } else if (result.kind === 'server') {
      pause.level5xx = Math.min(pause.level5xx + 1, PAUSE_LEVEL_MAX);
      duration = PAUSE_5XX_FIRST * 2 ** (pause.level5xx - 1);
    } else if (result.kind === 'denied') {
      pause.levelDenied = Math.min((pause.levelDenied ?? 0) + 1, PAUSE_LEVEL_MAX);
      duration = PAUSE_5XX_FIRST * 2 ** (pause.levelDenied - 1);
    } else {
      pause.levelHttp = Math.min(pause.levelHttp + 1, PAUSE_LEVEL_MAX);
      duration = PAUSE_5XX_FIRST * 2 ** (pause.levelHttp - 1);
    }
    pause.kind = result.kind;
    pause.status = Number.isInteger(result.status) ? result.status : null;
    if (Number.isFinite(result.retryAfter) && result.retryAfter > duration)
      duration = result.retryAfter;
    duration = Math.min(PAUSE_MAX, Math.max(PAUSE_MIN, duration));
    const s = this.src[source];
    const mono = this.monotonic();
    s.pauseUntilMono = Math.max(s.pauseUntilMono ?? 0, mono + duration);
    pause.until = this.now() + (s.pauseUntilMono - mono);
    this.persisted.sources[source] = { ...entry, pause };
  }

  // --- Publication -------------------------------------------------------------

  /**
   * The values of the devices of a source from its last read. A replay
   * (configuration applied, device created) uses a read no older than the
   * interval of the source, never fires a scene, and sends only what the
   * freshness rules still allow.
   */
  publishSource(source, { replay, device } = {}) {
    const cache = this.src[source].cache;
    if (!cache || !this.config) return;
    // The sailing space changes every few seconds: never replayed as new.
    if (replay && source === 'ferries') return;
    if (replay && this.monotonic() - cache.readMono > this.intervalOf(source)) return;
    const states = [];
    // Freshness judged at the time of the answer, or now for a replay.
    const ref = (cache.at ?? cache.readAt) + (replay ? this.monotonic() - cache.readMono : 0);
    const language = this.config.language;
    const keep = (ids) => !device || ids.device === device;
    if (source === 'alerts') {
      for (const zone of this.config.zones) {
        const ids = deviceIds(this.gladys, 'zone', zone.slot);
        const matches = matchZone(zone, cache.items, cache.at);
        if (!replay) this.announceNew(zone, matches, cache.at);
        if (!keep(ids)) continue;
        const c = zoneCounts(matches);
        states.push(
          [ids, FEATURES.ALERTS, { state: c.alerts }],
          [ids, FEATURES.HIGH, { state: c.high }],
          [ids, FEATURES.SUMMARY, { text: zoneSummary(matches, language) }],
        );
      }
    } else {
      const byId = new Map(cache.items.map((item) => [item.id, item]));
      for (const { id } of this.resolved(source).found) {
        const item = byId.get(id);
        const ids = deviceIds(this.gladys, source, id);
        if (!item || !keep(ids)) continue;
        if (source === 'travel') {
          if (!this.fresh(item.updated, ref, TRAVEL_STALE)) continue;
          if (item.current !== null)
            states.push([ids, FEATURES.CURRENT, { state: item.current }, item.updated]);
          if (item.average !== null)
            states.push([ids, FEATURES.AVERAGE, { state: item.average }, item.updated]);
        } else if (source === 'passes') {
          if (!this.fresh(item.updated, ref, PASS_STALE)) continue;
          if (item.temperatureF !== null)
            states.push([ids, FEATURES.TEMPERATURE, { state: item.temperatureF }, item.updated]);
          states.push([ids, FEATURES.CONDITIONS, { text: passText(item, language) }, item.updated]);
        } else {
          const view = terminalView(item, ref, language);
          if (view.driveUp !== null) states.push([ids, FEATURES.DRIVE_UP, { state: view.driveUp }]);
          states.push([ids, FEATURES.NEXT_SAILING, { text: view.text }]);
        }
      }
    }
    const created = new Set((this.gladys.devices ?? []).map((d) => d.external_id));
    for (const [ids, key, value, sourceTime] of states) {
      if (!created.has(ids.device)) continue;
      const feature = ids.feature(key);
      // Dated values (travel times, passes) go once per source time.
      if (sourceTime !== undefined) {
        const sentKey = `${ids.device}:${key}`;
        if (this.sent.get(sentKey) === sourceTime) continue;
        this.sent.set(sentKey, sourceTime);
      }
      this.pendingStates.set(feature, { device_feature_external_id: feature, ...value });
    }
    this.flushStates();
  }

  /** A source time known, not ahead of the reference, and young enough. */
  fresh(time, ref, maxAge) {
    if (time === null) return false;
    return time <= ref + AHEAD && ref - time <= maxAge;
  }

  flushStates() {
    if (this.statesFlight || this.pendingStates.size === 0) return;
    const states = [...this.pendingStates.values()].slice(0, 100);
    for (const s of states) this.pendingStates.delete(s.device_feature_external_id);
    this.statesFlight = Promise.resolve()
      .then(() => this.gladys.publishStates(states))
      .catch((err) => this.logger.warn(`Values not published (${err?.name ?? 'Error'})`))
      .finally(() => {
        this.statesFlight = null;
        this.flushStates();
      });
  }

  /**
   * The scene trigger: an alert seen for the first time in this zone, in
   * effect, updated or started within 2 h of the server time. The first read
   * of a zone (or of a moved zone, or after an unreadable /data) only learns
   * what is there; without a server time nothing is announced.
   */
  announceNew(zone, matches, at) {
    const fingerprint = this.zoneFingerprint(zone);
    const wall = this.now();
    const previous = this.persisted.zones[zone.slot];
    const baseline = !previous || previous.fingerprint !== fingerprint;
    const seen = baseline ? {} : { ...previous.seen };
    const fresh = [];
    if (!baseline && at !== null) {
      for (const match of matches) {
        if (seen[match.alert.id] !== undefined) continue;
        const times = [match.alert.updated, match.alert.start].filter(
          (v) => v !== null && v <= at + AHEAD,
        );
        const latest = times.length > 0 ? Math.max(...times) : null;
        if (latest !== null && at - latest <= FRESH_ALERT) fresh.push(match);
      }
    }
    for (const match of matches) seen[match.alert.id] = wall;
    const kept = Object.entries(seen)
      .filter(([, when]) => wall - when <= SEEN_KEEP)
      .sort((a, b) => b[1] - a[1])
      .slice(0, SEEN_MAX);
    this.persisted.zones[zone.slot] = { fingerprint, seen: Object.fromEntries(kept) };
    const device = deviceIds(this.gladys, 'zone', zone.slot).device;
    for (const match of fresh.slice(0, SCENE_EVENTS_PER_READ)) {
      this.pendingScenes.push(sceneData(device, match));
    }
    if (this.pendingScenes.length > SCENE_QUEUE_MAX) {
      this.logger.warn('Gladys is slow: the oldest scene events waiting are dropped');
      this.pendingScenes.splice(0, this.pendingScenes.length - SCENE_QUEUE_MAX);
    }
    this.flushScenes();
  }

  flushScenes() {
    if (this.scenesFlight || this.pendingScenes.length === 0) return;
    const data = this.pendingScenes.shift();
    this.scenesFlight = Promise.resolve()
      .then(() => this.gladys.publishSceneEvent(SCENE_TRIGGER, data))
      .catch((err) => this.logger.warn(`Scene event not sent (${err?.name ?? 'Error'})`))
      .finally(() => {
        this.scenesFlight = null;
        this.flushScenes();
      });
  }

  // --- Status ----------------------------------------------------------------

  withErrors(message) {
    const errors = this.config?.errors ?? [];
    if (errors.length === 0) return message;
    const e = configErrors(errors);
    return { en: `${message.en} ${e.en}.`, fr: `${message.fr} ${e.fr}.` };
  }

  composeStatus() {
    const config = this.config;
    if (!config) return { connected: false, message: M.starting };
    if (!config.accessCode) return { connected: false, message: this.withErrors(M.noCode) };
    if (this.needed().length === 0)
      return { connected: false, message: this.withErrors(M.nothing) };
    const lines = { en: [], fr: [] };
    const push = (en, fr) => {
      lines.en.push(en);
      lines.fr.push(fr);
    };
    const mono = this.monotonic();
    const wall = this.now();
    let anyOk = false;
    if (this.persisted.refused) {
      const at = this.persisted.refused.at;
      push(M.refused({ at: formatTime(at, 'en') }).en, M.refused({ at: formatTime(at, 'fr') }).fr);
    }
    for (const source of this.needed()) {
      const name = SOURCE_NAMES[source];
      const s = this.src[source];
      const result = s.result;
      const paused = this.pausedFor(source, mono);
      if (paused > 0) {
        const pause = this.persisted.sources[source]?.pause;
        const kind = pause?.kind ?? 'http';
        const status = pause?.status ?? null;
        push(
          `${name.en}: ${failure(kind, status, 'en')}, paused until ${formatTime(wall + paused, 'en')}.`,
          `${name.fr} : ${failure(kind, status, 'fr')}, en pause jusqu'à ${formatTime(wall + paused, 'fr')}.`,
        );
      } else if (!result) {
        push(`${name.en}: no read yet.`, `${name.fr} : pas encore lu.`);
      } else if (result.ok) {
        const stale = mono - result.readMono > STALE_AFTER;
        if (!stale && !this.persisted.refused) anyOk = true;
        push(
          `${name.en}: read ${formatTime(result.readAt, 'en')}${stale ? ' (stale, over 2 h)' : ''}.`,
          `${name.fr} : lu ${formatTime(result.readAt, 'fr')}${stale ? ' (périmé, plus de 2 h)' : ''}.`,
        );
      } else {
        const since =
          result.lastOkAt !== null
            ? {
                en: `; last data ${formatTime(result.lastOkAt, 'en')}${mono - result.lastOkMono > STALE_AFTER ? ', stale' : ''}, nothing published since`,
                fr: ` ; dernières données ${formatTime(result.lastOkAt, 'fr')}${mono - result.lastOkMono > STALE_AFTER ? ', périmées' : ''}, rien publié depuis`,
              }
            : { en: '; no data yet', fr: ' ; pas encore de données' };
        push(
          `${name.en}: ${failure(result.failure.kind, result.failure.status, 'en')}${since.en}.`,
          `${name.fr} : ${failure(result.failure.kind, result.failure.status, 'fr')}${since.fr}.`,
        );
      }
      this.statusDetails(source, push);
    }
    if (!this.persisted.refused) {
      let next = null;
      for (const source of this.needed()) {
        const at = this.dueOf(source);
        if (next === null || at < next) next = at;
      }
      if (next !== null) {
        const at = wall + Math.max(0, next - mono);
        push(`Next read ${formatTime(at, 'en')}.`, `Prochaine lecture ${formatTime(at, 'fr')}.`);
      }
    }
    if (config.errors.length > 0) {
      const errors = configErrors(config.errors);
      push(`Configuration: ${errors.en}.`, `Configuration : ${errors.fr}.`);
    }
    if (this.dataTells === false && SOURCES.every((s) => this.src[s].lastAttemptMono === null)) {
      push(
        '/data does not tell when WSDOT was last read: the first read waits 5 min after the start.',
        '/data ne dit pas quand WSDOT a été lu : la première lecture attend 5 min après le démarrage.',
      );
    }
    if (this.saveFailed) {
      push(
        'The time of the last read could not be written in /data: a restart may read sooner than the interval.',
        "L'heure de la dernière lecture n'a pas pu être écrite dans /data : un redémarrage peut lire plus tôt que l'intervalle.",
      );
    }
    if (this.storeStatus === 'unreadable') {
      push(
        'The state file of /data is unreadable: left untouched, the integration runs from memory and reads it again every 10 s.',
        "Le fichier d'état de /data est illisible : laissé tel quel, l'intégration tourne en mémoire et le relit toutes les 10 s.",
      );
    }
    const message = {};
    for (const lang of LANGS) {
      const chars = [...lines[lang].join(' ')];
      message[lang] =
        chars.length > STATUS_MAX ? `${chars.slice(0, STATUS_MAX - 1).join('')}…` : chars.join('');
    }
    return { connected: anyOk, message };
  }

  /** Per source: the zones' counts, and the entries WSDOT does not name. */
  statusDetails(source, push) {
    const cache = this.src[source].cache;
    if (source === 'alerts') {
      if (!cache) return;
      for (const zone of this.config.zones) {
        const c = zoneCounts(matchZone(zone, cache.items, cache.at));
        push(
          `${zoneLabel(zone, 'en')}: ${c.alerts} alert(s), ${c.high} high priority.`,
          `${zoneLabel(zone, 'fr')} : ${c.alerts} alerte(s), ${c.high} de priorité haute.`,
        );
      }
      return;
    }
    const { found, missing, ambiguous } = this.resolved(source);
    const list = (entries) => entries.map((e) => `"${e.text}"`).join(', ');
    if (missing.length > 0) {
      push(
        cache
          ? `Not found in the WSDOT list: ${list(missing)}.`
          : `Known after the first read: ${list(missing)}.`,
        cache
          ? `Introuvable dans la liste WSDOT : ${list(missing)}.`
          : `Connu après la première lecture : ${list(missing)}.`,
      );
    }
    if (ambiguous.length > 0) {
      push(
        `Several WSDOT names match ${list(ambiguous)}: type the full name or the id.`,
        `Plusieurs noms WSDOT correspondent à ${list(ambiguous)} : tapez le nom complet ou l'identifiant.`,
      );
    }
    if (cache) {
      const ids = new Set(cache.items.map((i) => i.id));
      const absent = found.filter((f) => !ids.has(f.id)).map((f) => f.id);
      if (absent.length > 0) {
        push(
          `Not in the last WSDOT answer: id ${absent.join(', ')}.`,
          `Absent de la dernière réponse de WSDOT : id ${absent.join(', ')}.`,
        );
      }
    }
  }

  updateStatus() {
    const { connected, message } = this.composeStatus();
    this.queueStatus(connected, message);
  }

  /** The status, latest wins; the same status is not sent twice. */
  queueStatus(connected, message) {
    this.pendingStatus = { connected, message, key: JSON.stringify([connected, message]) };
    this.flushStatus();
  }

  flushStatus() {
    if (this.statusFlight || !this.pendingStatus) return;
    const { connected, message, key } = this.pendingStatus;
    this.pendingStatus = null;
    if (key === this.lastStatus) return;
    this.statusFlight = Promise.resolve()
      .then(() => this.gladys.setConnectionStatus(connected, message))
      .then(
        () => {
          this.lastStatus = key;
        },
        (err) => this.logger.warn(`Status not published (${err?.name ?? 'Error'})`),
      )
      .finally(() => {
        this.statusFlight = null;
        this.flushStatus();
      });
  }

  /** Waits until nothing is left for Gladys (tests). */
  async drained() {
    for (let i = 0; i < 50; i += 1) {
      const flights = [this.statesFlight, this.scenesFlight, this.statusFlight, this.devicesFlight];
      if (flights.every((f) => !f)) return;
      await Promise.all(flights);
    }
  }
}

function emptyState() {
  return {
    salt: randomBytes(16).toString('hex'),
    refused: null,
    sources: {},
    zones: {},
    catalog: { travel: {}, passes: {}, ferries: {} },
    future: false,
  };
}

/**
 * The two 8-bit fingerprints of a refused code kept in /data: one salted hash
 * under two labels. Together another code matches them once in 65536; each is
 * too short to guess a code. Never anything longer, never the code.
 */
export function codeFingerprints(code, salt) {
  const eight = (label) =>
    createHash('sha256').update(`${label}:${salt}:${code}`).digest('hex').slice(0, 2);
  return { fp: eight('code-a'), fp2: eight('code-b') };
}

function fingerprintsMatch(refused, code, salt) {
  const mine = codeFingerprints(code, salt);
  return refused.fp === mine.fp && refused.fp2 === mine.fp2;
}

function boundCatalog(catalog) {
  const out = {};
  for (const [id, name] of Object.entries(catalog).slice(0, CATALOG_MAX)) {
    if (/^\d{1,10}$/.test(id) && typeof name === 'string' && name.length <= 200) out[id] = name;
  }
  return out;
}

/** /data read strictly: anything odd is dropped, a date in the future flagged. */
export function sanitize(data, wall) {
  const state = emptyState();
  if (!data || typeof data !== 'object') return state;
  if (typeof data.salt === 'string' && /^[0-9a-f]{32}$/.test(data.salt)) state.salt = data.salt;
  // A refusal without both fingerprints cannot tell a new code: dropped.
  const eightBits = (fp) => typeof fp === 'string' && /^[0-9a-f]{2}$/.test(fp);
  if (
    data.refused &&
    eightBits(data.refused.fp) &&
    eightBits(data.refused.fp2) &&
    isTime(data.refused.at) &&
    data.refused.at <= wall
  ) {
    state.refused = { fp: data.refused.fp, fp2: data.refused.fp2, at: data.refused.at };
  }
  const level = (n) => (Number.isInteger(n) && n >= 0 && n <= PAUSE_LEVEL_MAX ? n : 0);
  for (const source of SOURCES) {
    const raw = data.sources?.[source];
    if (!raw || typeof raw !== 'object') continue;
    const entry = {};
    if (isTime(raw.lastAttemptAt)) {
      if (raw.lastAttemptAt > wall) state.future = true;
      else entry.lastAttemptAt = raw.lastAttemptAt;
    }
    if (raw.pause && typeof raw.pause === 'object') {
      entry.pause = {
        until: isTime(raw.pause.until) ? raw.pause.until : null,
        kind: PAUSE_KINDS.includes(raw.pause.kind) ? raw.pause.kind : 'http',
        status:
          Number.isInteger(raw.pause.status) && raw.pause.status >= 100 && raw.pause.status <= 599
            ? raw.pause.status
            : null,
        level429: level(raw.pause.level429),
        level5xx: level(raw.pause.level5xx),
        levelHttp: level(raw.pause.levelHttp),
        levelDenied: level(raw.pause.levelDenied),
      };
    }
    state.sources[source] = entry;
  }
  if (data.zones && typeof data.zones === 'object') {
    for (const [slot, zone] of Object.entries(data.zones)) {
      if (!ZONE_SLOTS.map(String).includes(slot)) continue;
      if (!zone || typeof zone.fingerprint !== 'string' || zone.fingerprint.length > 64) continue;
      const seen = {};
      if (zone.seen && typeof zone.seen === 'object') {
        for (const [id, at] of Object.entries(zone.seen).slice(0, SEEN_MAX)) {
          if (/^\d{1,10}$/.test(id) && isTime(at)) seen[id] = at;
        }
      }
      state.zones[slot] = { fingerprint: zone.fingerprint, seen };
    }
  }
  for (const kind of ['travel', 'passes', 'ferries']) {
    const raw = data.catalog?.[kind];
    if (raw && typeof raw === 'object' && !Array.isArray(raw))
      state.catalog[kind] = boundCatalog(raw);
  }
  return state;
}

/** The flat data of the scene trigger (≤ 30 keys, texts bounded). */
export function sceneData(device, match) {
  const { alert } = match;
  // Bounded in UTF-16 units (the SDK counts them), never cutting a character.
  const text = (value) => {
    let out = '';
    for (const char of String(value ?? '')) {
      if (out.length + char.length > SCENE_TEXT_MAX) break;
      out += char;
    }
    return out;
  };
  return {
    device,
    alert_id: String(alert.id),
    category: text(alert.category),
    priority: text(alert.priority),
    high_priority: isHigh(alert),
    road: text(alert.road),
    headline: text(alert.headline),
    distance_km: Math.round(match.distanceKm * 10) / 10,
  };
}
