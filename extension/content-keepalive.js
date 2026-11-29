// Turnin Auth — keep-alive (content script, the only keep-alive)
//
// turnin has two idle timers:
//   1. Server: the Django session, renewed by GET /connexion/garderVivant/.
//   2. Page:   logoutTimer.js shows #modal-logout-splash (blocking) after
//              data-max-timeout (29) min without a 'click'/'keypress'.
//
// Every timeout/3 minutes (~9.7 min) this:
//   - dispatches a synthetic 'keypress' on document. logoutTimer.js doesn't
//     check isTrusted: verified live that this clears and re-arms its
//     29-min (1,740,000 ms) timeout, and it also makes the page call
//     garderVivant itself on its next interval. No other turnin script
//     listens for keypress, so there's no side effect;
//   - calls garderVivant directly, same origin, with the page's cookies.
//
// Sleep/wake: timers don't run while the laptop sleeps. When the page comes
// back (or the next tick runs) after more than the timeout, it checks
// whether the server session survived — GET / redirects to the login when
// it didn't (verified) — and reloads only if it's dead or the modal is
// already up. A reload goes through the UdeS login, where
// "Maintenir ma connexion" (content-auth.js) takes over if enabled.
//
// Needs a turnin tab open — which is the only time the page timer matters.

(function () {
  'use strict';

  const MODAL_ID = 'modal-logout-splash';
  const FALLBACK_URL = '/connexion/garderVivant/';
  const FALLBACK_TIMEOUT_MIN = 29;
  const WAKE_MIN_GAP_MS = 60 * 1000;

  let enabled = false;
  let timer = null;
  let lastTick = Date.now();
  let ticking = false;

  function config() {
    const m = document.getElementById(MODAL_ID);
    const timeoutMin = Number(m && m.dataset.maxTimeout) || FALLBACK_TIMEOUT_MIN;
    return {
      url: (m && m.dataset.urlGarderVivant) || FALLBACK_URL,
      timeoutMs: timeoutMin * 60000,
      intervalMs: (timeoutMin / 3) * 60000
    };
  }

  function modalShowing() {
    const m = document.getElementById(MODAL_ID);
    return !!m && (m.classList.contains('show') || document.body.classList.contains('modal-splash-active'));
  }

  async function serverSessionAlive() {
    try {
      const res = await fetch('/', { credentials: 'same-origin', redirect: 'manual', cache: 'no-store' });
      return res.type !== 'opaqueredirect';
    } catch (_) {
      return true; // offline (e.g. Wi-Fi still reconnecting): don't reload on a guess
    }
  }

  async function tick() {
    if (!enabled || ticking) return;
    ticking = true;
    try {
      const { url, timeoutMs } = config();
      const gap = Date.now() - lastTick;
      lastTick = Date.now();

      if (modalShowing() || gap > timeoutMs) {
        if (modalShowing() || !(await serverSessionAlive())) {
          console.log('[turnin-auth] session expired while away, reloading');
          location.reload();
          return;
        }
      }

      document.dispatchEvent(new KeyboardEvent('keypress', { bubbles: true }));
      fetch(url, { credentials: 'same-origin', cache: 'no-store' })
        .then(r => console.log('[turnin-auth] keepalive', r.status))
        .catch(e => console.warn('[turnin-auth] keepalive failed', e));
    } finally {
      ticking = false;
    }
  }

  function onWake() {
    if (document.visibilityState === 'visible' && Date.now() - lastTick > WAKE_MIN_GAP_MS) tick();
  }

  function start() {
    if (timer) return;
    enabled = true;
    lastTick = Date.now();
    tick();
    timer = setInterval(tick, config().intervalMs);
  }

  function stop() {
    enabled = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  async function sync() {
    const { keepAliveEnabled } = await browser.storage.local.get({ keepAliveEnabled: true });
    if (keepAliveEnabled) start(); else stop();
  }

  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('focus', onWake);
  window.addEventListener('pageshow', onWake);

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && 'keepAliveEnabled' in changes) sync();
  });

  sync();
})();
