// Turnin Auth — password encryption (shared by background.js and popup.js)
//
// The password is stored in browser.storage.local only as AES-GCM ciphertext
// ({ v, iv, ct }). The AES-256 key is generated once with WebCrypto as
// NON-EXTRACTABLE and kept in this extension's own IndexedDB, so:
//   - the plaintext never sits in storage.local (Storage Inspector, backups,
//     about:debugging dumps, other code reading storage.local);
//   - no script — not even this extension — can export the raw key bytes;
//   - content scripts can't decrypt: they run in the web page's origin and
//     can't open the extension's IndexedDB. They have to ask background.js,
//     which only answers the UdeS login page.
//
// Limit, stated honestly: the key lives in the same Firefox profile, so
// someone with full access to your profile folder and enough effort could
// still recover it. Real protection against that needs a passphrase typed
// at every browser start, which would break the "everything from the popup"
// UX — so this is the trade-off chosen.

const TurninCrypto = (() => {
  'use strict';

  const DB_NAME = 'turnin-auth';
  const STORE = 'keys';
  const KEY_ID = 'password-key-v1';

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function tx(db, mode, op) {
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = op(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  async function loadOrCreateKey() {
    const db = await openDb();
    try {
      const existing = await tx(db, 'readonly', s => s.get(KEY_ID));
      if (existing) return existing;
      const key = await crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false, // non-extractable
        ['encrypt', 'decrypt']
      );
      try {
        await tx(db, 'readwrite', s => s.add(key, KEY_ID));
        return key;
      } catch (e) {
        // Popup and background raced to create it: use the one that won.
        const winner = await tx(db, 'readonly', s => s.get(KEY_ID));
        if (winner) return winner;
        throw e;
      }
    } finally {
      db.close();
    }
  }

  let keyPromise = null;
  function getKey() {
    if (!keyPromise) {
      keyPromise = loadOrCreateKey().catch(e => { keyPromise = null; throw e; });
    }
    return keyPromise;
  }

  const toB64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const fromB64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));

  async function encrypt(plaintext) {
    const key = await getKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(plaintext)
    );
    return { v: 1, iv: toB64(iv), ct: toB64(ct) };
  }

  async function decrypt(blob) {
    if (!blob || blob.v !== 1) throw new Error('unknown ciphertext format');
    const key = await getKey();
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(blob.iv) },
      key,
      fromB64(blob.ct)
    );
    return new TextDecoder().decode(pt);
  }

  // One-time upgrade from v2.4 and earlier:
  //   - plaintext `password`  -> encrypted `passwordEnc`
  //   - `autoAuthEnabled`     -> `staySignedIn`
  async function migrateLegacy() {
    const old = await browser.storage.local.get(['password', 'autoAuthEnabled', 'staySignedIn']);
    const set = {};
    const remove = [];
    if ('password' in old) {
      if (old.password) set.passwordEnc = await encrypt(old.password);
      remove.push('password');
    }
    if ('autoAuthEnabled' in old) {
      if (!('staySignedIn' in old)) set.staySignedIn = !!old.autoAuthEnabled;
      remove.push('autoAuthEnabled');
    }
    if (Object.keys(set).length) await browser.storage.local.set(set);
    if (remove.length) await browser.storage.local.remove(remove);
  }

  return { encrypt, decrypt, migrateLegacy };
})();
