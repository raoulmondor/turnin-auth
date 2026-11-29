// Turnin Auth — background script
//
// No keep-alive lives here any more. It used to ping /connexion/garderVivant/
// on an alarm, but that could never work 100% of the time:
//   - it can't reset the page's own 29-min client timer (logoutTimer.js), so
//     the "session expirée" modal appeared anyway;
//   - the endpoint answers {"success": true} even with no session cookie, so
//     the ping "succeeded" whether or not it renewed anything.
// The keep-alive is now entirely content-keepalive.js (same origin, real
// cookies, resets the page timer — verified).
//
// What this script does:
//   - it's the only place that decrypts the stored password (crypto.js), and
//     hands it out only to content-auth.js on the UdeS login page, only when
//     "Maintenir ma connexion" is on;
//   - it writes the files for the "Tout récupérer" menu item
//     (content-download.js), since content scripts can't use the downloads API.

const LOGIN_HOST = 'authentification.usherbrooke.ca';

const DEFAULTS = {
  keepAliveEnabled: true,
  staySignedIn: false,
  username: '',
  passwordEnc: null,
  autoLoginFailed: false
};

async function getLoginCredentials(sender) {
  let host = '';
  try { host = new URL(sender.url).hostname; } catch (_) { /* ignore */ }
  if (host !== LOGIN_HOST) return null;

  const s = await browser.storage.local.get(DEFAULTS);
  if (!s.staySignedIn || s.autoLoginFailed || !s.username || !s.passwordEnc) return null;

  try {
    return { username: s.username, password: await TurninCrypto.decrypt(s.passwordEnc) };
  } catch (e) {
    console.warn('[turnin-auth] could not decrypt stored password', e);
    return null;
  }
}

// ---------- download-all button (content-download.js) ----------
//
// Saves each file as <default download folder>/<folder>/<path>. Entries are
// removed from Firefox's download list once finished (the files stay on
// disk) so one click doesn't flood the list with dozens of lines.

const TURNIN_HOST = 'turnin.dinf.usherbrooke.ca';
const pendingDownloads = new Map(); // downloadId -> { resolve, url }

function settleDownload(id, state) {
  const pending = pendingDownloads.get(id);
  if (!pending || (state !== 'complete' && state !== 'interrupted')) return;
  pendingDownloads.delete(id);
  URL.revokeObjectURL(pending.url);
  if (state === 'complete') browser.downloads.erase({ id });
  pending.resolve(state === 'complete');
}

browser.downloads.onChanged.addListener(delta => {
  if (delta.state) settleDownload(delta.id, delta.state.current);
});

function waitForDownload(id, url) {
  return new Promise(resolve => {
    pendingDownloads.set(id, { resolve, url });
    // A small blob can finish before we start listening: check once now.
    browser.downloads.search({ id }).then(([item]) => item && settleDownload(id, item.state));
  });
}

// Windows-illegal characters and trailing dots/spaces make the API refuse a name.
function safeSegment(seg) {
  return seg.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '_') || '_';
}

async function saveOne(folder, file) {
  const url = URL.createObjectURL(new Blob([file.data]));
  const path = file.path.split('/').filter(s => s && s !== '..' && s !== '.');
  const attempts = [
    [folder, ...path.map(safeSegment)].join('/'),
    // Fallback if a dot-folder (e.g. .idea) is refused by this Firefox version.
    [folder, ...path.map(s => safeSegment(s.replace(/^\./, '_')))].join('/')
  ];
  for (const filename of attempts) {
    try {
      const id = await browser.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
      return await waitForDownload(id, url);
    } catch (e) {
      console.warn('[turnin-auth] download refused', filename, e);
    }
  }
  URL.revokeObjectURL(url);
  return false;
}

// items: [{ name, data: Uint8Array }] as fetched by content-download.js.
// Zips are extracted here (zip.js); everything else is saved as-is. If the
// same path shows up twice (e.g. a PDF listed on its own and also inside the
// zip), the first one wins.
// Pick a folder name that doesn't exist yet in the download location, so a
// second "Tout récupérer" never merges into (or overwrites) an earlier one.
//
// The downloads API can't check whether a folder exists, so: download an empty
// probe FILE named exactly like the folder with conflictAction 'uniquify'.
// Firefox checks the path on disk (folders included) and, if "232-labo6" is
// taken, saves the probe as "232-labo6(1)" (then (2), ...). The name it ends
// up with is free: delete the probe and use that name for the folder.
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Fail loudly instead of hanging forever if a downloads API call never settles.
function withTimeout(promise, ms, what) {
  return Promise.race([
    promise,
    sleep(ms).then(() => { throw new Error(`timed out after ${ms} ms: ${what}`); })
  ]);
}

async function finishedItem(id, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const [item] = await browser.downloads.search({ id });
    if (item && item.state !== 'in_progress') return item;
    if (Date.now() > end) return item || null;
    await sleep(50);
  }
}

async function reserveFolder(folder) {
  const url = URL.createObjectURL(new Blob(['.']));
  try {
    console.log('[turnin-auth] folder check: probing', folder);
    const id = await withTimeout(
      browser.downloads.download({ url, filename: folder, conflictAction: 'uniquify', saveAs: false }),
      10000, 'starting the probe download');
    const item = await finishedItem(id);
    console.log('[turnin-auth] folder check: probe finished', item && { state: item.state, filename: item.filename, error: item.error });
    if (item && item.state === 'complete') {
      try { await withTimeout(browser.downloads.removeFile(id), 5000, 'deleting the probe'); }
      catch (e) { console.warn('[turnin-auth] could not delete probe file', e); }
    } else if (item && item.state === 'in_progress') {
      try { await browser.downloads.cancel(id); } catch (_) { /* ignore */ }
    }
    try { await browser.downloads.erase({ id }); } catch (_) { /* ignore */ }
    if (!item || item.state !== 'complete' || !item.filename) {
      console.warn('[turnin-auth] folder check inconclusive; using', folder);
      return folder;
    }
    // Folder names never contain dots, so drop any extension Firefox may add.
    const base = item.filename.split(/[\\/]/).pop().replace(/\.[^.]*$/, '');
    const chosen = base && base.toLowerCase().startsWith(folder.toLowerCase()) ? base : folder;
    console.log('[turnin-auth] folder check: using', chosen);
    return chosen;
  } catch (e) {
    console.warn('[turnin-auth] could not check for an existing folder; using', folder, e);
    return folder;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function downloadFiles(sender, folder, items) {
  let host = '';
  try { host = new URL(sender.url).hostname; } catch (_) { /* ignore */ }
  if (host !== TURNIN_HOST || !Array.isArray(items)) return { saved: 0, failed: ['requête refusée'] };

  console.log('[turnin-auth] downloadFiles:', folder, items.length, 'item(s)');
  folder = safeSegment(String(folder || 'turnin').replace(/[\\/]/g, '-'));
  folder = await reserveFolder(folder);

  const files = [];
  const seen = new Set();
  const add = (path, data) => {
    path = String(path).split('/').filter(s => s && s !== '.' && s !== '..').join('/');
    if (!path || seen.has(path.toLowerCase())) return;
    seen.add(path.toLowerCase());
    files.push({ path, data });
  };

  for (const item of items) {
    const data = item.data instanceof Uint8Array ? item.data : new Uint8Array(item.data);
    if (/\.zip$/i.test(item.name)) {
      try {
        for (const entry of await TurninZip.extract(data)) add(entry.name, entry.data);
        continue;
      } catch (e) {
        console.warn('[turnin-auth] could not extract', item.name, '- saving the zip as-is', e);
      }
    }
    add(item.name, data);
  }

  const results = await Promise.all(files.map(f => saveOne(folder, f).then(ok => ok ? null : f.path)));
  const failed = results.filter(Boolean);
  console.log('[turnin-auth] downloadFiles done:', { folder, saved: files.length - failed.length, failed });
  return { saved: files.length - failed.length, failed, folder };
}

browser.runtime.onMessage.addListener((msg, sender) => {
  if (sender.id !== browser.runtime.id || !msg || typeof msg.type !== 'string') return;
  switch (msg.type) {
    case 'downloadFiles':
      return downloadFiles(sender, msg.folder, msg.items);
    case 'getLoginCredentials':
      return getLoginCredentials(sender);
    case 'reportLoginFailure':
      // Stop auto-login everywhere until the credentials are edited in the
      // popup — repeated wrong attempts could lock the account.
      return browser.storage.local.set({ autoLoginFailed: true });
  }
});

browser.runtime.onInstalled.addListener(async () => {
  await TurninCrypto.migrateLegacy();
  const stored = await browser.storage.local.get(Object.keys(DEFAULTS));
  const toSet = {};
  for (const key of Object.keys(DEFAULTS)) {
    if (!(key in stored)) toSet[key] = DEFAULTS[key];
  }
  if (Object.keys(toSet).length) await browser.storage.local.set(toSet);
});

console.log('[turnin-auth] background script running, version', browser.runtime.getManifest().version);
