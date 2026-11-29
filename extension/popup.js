const keepAliveToggle = document.getElementById('keepAliveToggle');
const staySignedInToggle = document.getElementById('staySignedInToggle');
const credentialsSection = document.getElementById('credentials');
const usernameField = document.getElementById('username');
const passwordField = document.getElementById('password');
const togglePasswordBtn = document.getElementById('togglePassword');
const savedNote = document.getElementById('savedNote');
const failureNote = document.getElementById('failureNote');
const decryptNote = document.getElementById('decryptNote');

const DEFAULTS = {
  keepAliveEnabled: true,
  staySignedIn: false,
  username: '',
  passwordEnc: null,
  autoLoginFailed: false
};

let flashTimer = null;

function show(el, visible) {
  el.classList.toggle('hidden', !visible);
}

function flashSaved() {
  show(savedNote, true);
  savedNote.classList.add('show');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => savedNote.classList.remove('show'), 1200);
}

function updateCredentialsVisibility() {
  show(credentialsSection, staySignedInToggle.checked);
}

async function load() {
  await TurninCrypto.migrateLegacy();
  const s = await browser.storage.local.get(DEFAULTS);
  keepAliveToggle.checked = s.keepAliveEnabled;
  staySignedInToggle.checked = s.staySignedIn;
  usernameField.value = s.username;
  show(failureNote, s.autoLoginFailed);

  passwordField.value = '';
  if (s.passwordEnc) {
    try {
      passwordField.value = await TurninCrypto.decrypt(s.passwordEnc);
    } catch (e) {
      show(decryptNote, true);
    }
  }
  updateCredentialsVisibility();
}

keepAliveToggle.addEventListener('change', () => {
  browser.storage.local.set({ keepAliveEnabled: keepAliveToggle.checked });
});

staySignedInToggle.addEventListener('change', () => {
  browser.storage.local.set({ staySignedIn: staySignedInToggle.checked });
  updateCredentialsVisibility();
});

// Save on every keystroke, serialized so writes land in order. (A debounce
// would lose the last keystrokes if the popup closes before it fires.)
let saveQueue = Promise.resolve();

function saveCredentials() {
  const username = usernameField.value.trim();
  const password = passwordField.value;
  saveQueue = saveQueue.then(async () => {
    await browser.storage.local.set({
      username,
      passwordEnc: password ? await TurninCrypto.encrypt(password) : null,
      autoLoginFailed: false // edited credentials get one fresh attempt
    });
    show(failureNote, false);
    show(decryptNote, false);
    flashSaved();
  }).catch(e => console.error('[turnin-auth] could not save credentials', e));
}

usernameField.addEventListener('input', saveCredentials);
passwordField.addEventListener('input', saveCredentials);

togglePasswordBtn.addEventListener('click', () => {
  passwordField.type = passwordField.type === 'text' ? 'password' : 'text';
});

load();
