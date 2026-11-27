// -----------------------------------------------------------------------------
// The state kept in /data (the only writable place of the container): per
// source the time of the last attempt (a restart never reads sooner than the
// interval) and the pause WSDOT asked for; the refusal of an access code (a
// truncated salted fingerprint, never the code); per zone the alerts already
// seen (scene trigger); the names WSDOT gives to its routes, passes and
// terminals (to resolve a name typed by the user before the first read).
// A small JSON file written through a temporary file and a rename, one save
// after the other.
//
// A file that exists but cannot be read is not an empty one: it is never
// overwritten (the app runs from memory, says so, and reads it again later).
// -----------------------------------------------------------------------------

import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { STATE_FILE } from './constants.js';

const MAX_STATE_BYTES = 1024 * 1024;

export function createFileStore(file = STATE_FILE) {
  let queue = Promise.resolve();
  const write = async (data) => {
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify(data), 'utf8');
    await rename(tmp, file);
  };
  return {
    /** Resolves `{ status: 'ok' | 'absent' | 'unreadable', data }`; never rejects. */
    async load() {
      let size;
      try {
        size = (await stat(file)).size;
      } catch (err) {
        return err?.code === 'ENOENT'
          ? { status: 'absent', data: {} }
          : { status: 'unreadable', data: {} };
      }
      try {
        if (size > MAX_STATE_BYTES) return { status: 'unreadable', data: {} };
        const data = JSON.parse(await readFile(file, 'utf8'));
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          return { status: 'unreadable', data: {} };
        }
        return { status: 'ok', data };
      } catch {
        return { status: 'unreadable', data: {} };
      }
    },
    save(data) {
      const snapshot = JSON.parse(JSON.stringify(data));
      const job = queue.then(
        () => write(snapshot),
        () => write(snapshot),
      );
      queue = job.catch(() => {});
      return job;
    },
  };
}

/**
 * The same in memory (tests): `status` forces what `load` says; `hold` (a
 * promise) delays the loads and the saves; `failSave` makes saves fail.
 */
export function createMemoryStore(initial, { status } = {}) {
  let data = initial === undefined ? undefined : structuredClone(initial);
  return {
    saves: 0,
    loads: 0,
    status,
    async load() {
      this.loads += 1;
      if (this.holdLoad) await this.holdLoad;
      if (this.status) return { status: this.status, data: {} };
      return data === undefined
        ? { status: 'absent', data: {} }
        : { status: 'ok', data: structuredClone(data) };
    },
    async save(next) {
      this.saves += 1;
      if (this.failSave) throw new Error('disk full');
      if (this.hold) await this.hold;
      data = structuredClone(next);
    },
    set data(value) {
      data = structuredClone(value);
    },
    get data() {
      return data;
    },
  };
}
