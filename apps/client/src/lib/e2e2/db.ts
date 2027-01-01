// Where this device keeps its secret chats' keys and opened texts: IndexedDB in browsers and the desktop
// app, files sealed with a key from the phone's secure storage in the phone apps (that storage itself
// holds small values only). Losing it means this is a new device to everyone.
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import nacl from 'tweetnacl';

import { fromBase64, toBase64, utf8 } from '../base64';
import { getItem, setItem } from '../storage';

export type Change<T> = { put?: Record<string, unknown>; result: T };
export type DeviceDb = {
  /**
   * Reads these records, lets `change` work on them and writes what it gives back (undefined deletes), as
   * one step: a session must never be used twice from the same state, also not by two tabs at once.
   */
  update<T>(keys: string[], change: (values: any[]) => Change<T>): Promise<T>;
  /** Deletes the records whose key starts so (and for which `which` says yes). */
  remove(prefix: string, which?: (value: any) => boolean): Promise<void>;
};

export const openDb = (name: string): Promise<DeviceDb> => (Platform.OS === 'web' ? openIndexed(name) : openFiles(name));

// ---------- browsers and the desktop app ----------

const STORE = 'records';

function openIndexed(name: string): Promise<DeviceDb> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const run = <T>(work: (store: IDBObjectStore, done: (value: T) => void, fail: (e: unknown) => void) => void) =>
        new Promise<T>((ok, no) => {
          const tx = db.transaction(STORE, 'readwrite');
          let result: T;
          let error: unknown;
          const fail = (e: unknown) => {
            error = e;
            tx.abort();
          };
          tx.oncomplete = () => ok(result);
          tx.onabort = () => no(error ?? tx.error);
          work(tx.objectStore(STORE), (value) => (result = value), fail);
        });
      resolve({
        update: (keys, change) =>
          run((store, done, fail) => {
            const values: unknown[] = [];
            let left = keys.length;
            const all = () => {
              try {
                const { put = {}, result } = change(values);
                for (const [key, value] of Object.entries(put)) {
                  if (value === undefined) store.delete(key);
                  else store.put(value, key);
                }
                done(result);
              } catch (e) {
                fail(e);
              }
            };
            if (!left) all();
            keys.forEach((key, i) => {
              const get = store.get(key);
              get.onsuccess = () => {
                values[i] = get.result;
                if (--left === 0) all();
              };
            });
          }),
        remove: (prefix, which) =>
          run<void>((store) => {
            const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
            if (!which) return void store.delete(range);
            const cursor = store.openCursor(range);
            cursor.onsuccess = () => {
              const at = cursor.result;
              if (!at) return;
              if (which(at.value)) at.delete();
              at.continue();
            };
          }),
      });
    };
  });
}

// ---------- phones ----------

async function openFiles(name: string): Promise<DeviceDb> {
  const keyName = `${name}.key`;
  let secret = await getItem(keyName);
  const folder = new Directory(Paths.document, name);
  if (!secret) {
    // Files whose key is gone can't be read by anyone: start empty.
    if (folder.exists) folder.delete();
    secret = toBase64(nacl.randomBytes(nacl.secretbox.keyLength));
    await setItem(keyName, secret);
  }
  if (!folder.exists) folder.create({ intermediates: true });
  const key = fromBase64(secret);

  const read = async (id: string) => {
    const file = new File(folder, id);
    if (!file.exists) return undefined;
    const bytes = await file.bytes();
    const opened = nacl.secretbox.open(bytes.subarray(24), bytes.subarray(0, 24), key);
    const record = opened && JSON.parse(utf8.decode(opened));
    return record?.id === id ? record.value : undefined;
  };
  const write = (id: string, value: unknown) => {
    const nonce = nacl.randomBytes(24);
    const sealed = nacl.secretbox(utf8.encode(JSON.stringify({ id, value })), nonce, key);
    const bytes = new Uint8Array(24 + sealed.length);
    bytes.set(nonce);
    bytes.set(sealed, 24);
    // Beside it first, then over it: a phone that dies meanwhile keeps the old record whole.
    const next = new File(folder, `new-${id}`);
    next.create({ overwrite: true });
    next.writeSync(bytes);
    next.moveSync(new File(folder, id), { overwrite: true });
  };
  const drop = (id: string) => {
    const file = new File(folder, id);
    if (file.exists) file.delete();
  };

  // One change after another: there is one app, but it does several things at once.
  let last: Promise<unknown> = Promise.resolve();
  const queued = <T>(work: () => Promise<T>) => {
    const job = last.then(work);
    last = job.catch(() => {});
    return job;
  };
  return {
    update: (keys, change) =>
      queued(async () => {
        const values = [];
        for (const id of keys) values.push(await read(id));
        const { put = {}, result } = change(values);
        for (const [id, value] of Object.entries(put)) {
          if (value === undefined) drop(id);
          else write(id, value);
        }
        return result;
      }),
    remove: (prefix, which) =>
      queued(async () => {
        for (const entry of folder.list()) {
          const id = entry.uri.replace(/\/$/, '').split('/').pop()!;
          if (id.startsWith(prefix) && (!which || which(await read(id)))) drop(id);
        }
      }),
  };
}
