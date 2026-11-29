// Turnin Auth — "Maintenir ma connexion" on the UdeS login page
//
// Runs on authentification.usherbrooke.ca (Microsoft ADFS, UdeS theme).
// Driven ONLY by the popup's "Maintenir ma connexion" toggle:
//
//   OFF -> do nothing at all. The page is left exactly as is.
//
//   ON  -> 1. Native mechanism first: tick the page's own #kmsiInput
//            ("Maintenir ma connexion") checkbox, so ADFS issues its
//            long-lived sign-in and future visits skip this page.
//          2. Fallback: if we're on this login form anyway (the native
//            mechanism didn't hold) and credentials are saved in the popup,
//            sign in through the page's OWN form: fill the fields, let
//            UdeS's script turn the CIP into the full UPN
//            (...@usherbrooke.ca — done on 'blur'), then click the page's own
//            submit button (Login.submitLoginRequest). The checkbox ticked in
//            step 1 is submitted with it.
//
// Safety:
//   - One automatic attempt per tab (sessionStorage flag). Never retries.
//   - If that attempt comes back with the login error shown, it tells the
//     background to disable auto-login until the credentials are edited in
//     the popup — repeated wrong attempts could lock the account.
//   - The password is decrypted by background.js and handed only to this
//     host; it's only ever typed into the official login form.

(function () {
  'use strict';

  const ATTEMPT_FLAG = 'turninAuthAutoAttempted';
  const UPN_WAIT_MS = 4000;

  const $ = id => document.getElementById(id);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function loginErrorShown() {
    const err = $('error');
    return !!err && getComputedStyle(err).display !== 'none' && !!($('errorText') || err).textContent.trim();
  }

  async function waitFor(predicate, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (predicate()) return true;
      await sleep(100);
    }
    return predicate();
  }

  async function signIn(userInput, passInput, submitButton, creds) {
    userInput.value = creds.username;
    // UdeS resolves a CIP into its UPN on blur (async request); wait for it.
    if (!creds.username.includes('@')) {
      userInput.dispatchEvent(new FocusEvent('blur'));
      await waitFor(() => userInput.value.includes('@'), UPN_WAIT_MS);
    }
    await waitFor(() => !passInput.disabled, UPN_WAIT_MS);
    passInput.value = creds.password;
    submitButton.click();
  }

  async function run() {
    const userInput = $('userNameInput');
    const passInput = $('passwordInput');
    const submitButton = $('submitButton');
    if (!userInput || !passInput || !submitButton) return; // not the login form

    const { staySignedIn } = await browser.storage.local.get({ staySignedIn: false });
    if (!staySignedIn) return; // user decides

    // 1. Native "keep me signed in".
    const kmsi = $('kmsiInput');
    if (kmsi && !kmsi.checked) kmsi.click();

    // 2. Fallback relog — at most once per tab.
    if (sessionStorage.getItem(ATTEMPT_FLAG) === '1') {
      if (loginErrorShown()) {
        console.warn('[turnin-auth] automatic sign-in was rejected; disabled until credentials change');
        browser.runtime.sendMessage({ type: 'reportLoginFailure' });
      }
      return;
    }

    const creds = await browser.runtime.sendMessage({ type: 'getLoginCredentials' });
    if (!creds) return; // no credentials saved (or auto-login disabled after a failure)

    sessionStorage.setItem(ATTEMPT_FLAG, '1');
    await signIn(userInput, passInput, submitButton, creds);
  }

  run();
})();
