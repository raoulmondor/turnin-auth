// Turnin Auth — "Tout récupérer" button
//
// Adds a green item at the top of each assignment's hamburger menu. One click
// saves, into a single plain folder in your default download location
// (e.g. Desktop/232-labo5/):
//   - the énoncé            (/enonce/...   -> a PDF, name from the server)
//   - every provided file   (/fichiers/... -> page listing /recupereFichier/ links)
// Any .zip among them is extracted (background.js + zip.js) instead of saved
// as a .zip; a single wrapper folder inside it (labo5base/...) is dropped.
//
// Whichever of the two links exists is used; with neither (e.g. finished
// assignments, where the server no longer serves them) no button is added.
//
// Split of work, because of Firefox's content-script sandbox:
//   - here: fetch (same origin, the page's own session cookies), then copy
//     the bytes into this script's own Uint8Array — buffers handed back by
//     fetch belong to the page's compartment and can't be used directly;
//   - background.js: unzip + write files (downloads API).

(function () {
  'use strict';

  const MENU_SELECTOR = '.dinf-dropdown-devoir-contenu';
  const DONE_ATTR = 'data-turnin-auth-dl';
  const LABEL = 'Tout récupérer';

  // ---------- naming ----------

  // "IFT232 - Labo5"            -> "232-labo5"
  // "IFT209 - Devoir 5"         -> "209-dev5"
  // "IFT339 - TP5 - Individuel" -> "339-tp5-individuel"
  function folderName(title) {
    const parts = title.trim().split(/\s+-\s+/);
    const course = parts.shift() || 'turnin';
    const num = (course.match(/\d+/) || [course.toLowerCase()])[0];
    const name = parts.join(' - ')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/\bdevoir\b/g, 'dev')
      .replace(/([a-z])\s+(\d)/g, '$1$2')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return name ? `${num}-${name}` : num;
  }

  function filenameFromDisposition(header) {
    if (!header) return null;
    const star = header.match(/filename\*\s*=\s*[^']*'[^']*'([^;]+)/i);
    if (star) { try { return decodeURIComponent(star[1].trim()); } catch (_) { /* fall through */ } }
    const plain = header.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;]+)/i);
    return plain ? (plain[1] || plain[2]).trim() : null;
  }

  // ---------- collecting ----------

  // Copy into a Uint8Array owned by this script (see header).
  function localBytes(foreignBuffer) {
    const src = new Uint8Array(foreignBuffer);
    const out = new Uint8Array(src.length);
    out.set(src);
    return out;
  }

  async function fetchOk(url) {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return res;
  }

  async function collect(enonceHref, fichiersHref, onProgress) {
    const items = []; // { name, data: Uint8Array }
    const failed = [];

    const jobs = [];
    if (enonceHref) jobs.push({ url: enonceHref, enonce: true });
    if (fichiersHref) {
      try {
        const res = await fetchOk(fichiersHref);
        if ((res.headers.get('content-type') || '').includes('text/html')) {
          // Normal case: a page listing every provided file.
          const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
          for (const a of doc.querySelectorAll('a[href^="/recupereFichier/"]')) {
            const href = a.getAttribute('href');
            let name = a.textContent.trim();
            if (!name) {
              const seg = href.split('/').filter(Boolean).pop();
              try { name = decodeURIComponent(decodeURIComponent(seg)); } catch (_) { name = seg; }
            }
            jobs.push({ url: href, name });
          }
        } else {
          // With a single provided file, turnin skips the list page and
          // serves the file itself at /fichiers/... (e.g. IFT232 Labo6 ->
          // labo6base-intellij.zip).
          const name = filenameFromDisposition(res.headers.get('content-disposition')) || 'fichiers.zip';
          items.push({ name, data: localBytes(await res.arrayBuffer()) });
        }
      } catch (e) {
        console.warn('[turnin-auth] could not read the files page', e);
        failed.push('fichiers');
      }
    }

    let done = 0;
    for (const job of jobs) {
      onProgress(done, jobs.length);
      try {
        const res = await fetchOk(job.url);
        const type = res.headers.get('content-type') || '';
        // A missing énoncé redirects to an HTML page instead of a file.
        if (!(job.enonce && type.includes('text/html'))) {
          const name = job.enonce
            ? filenameFromDisposition(res.headers.get('content-disposition')) || 'enonce.pdf'
            : job.name;
          items.push({ name, data: localBytes(await res.arrayBuffer()) });
        }
      } catch (e) {
        console.warn('[turnin-auth] download failed', job.url, e);
        failed.push(job.name || 'énoncé');
      }
      done++;
    }
    onProgress(done, jobs.length);
    return { items, failed };
  }

  // ---------- UI ----------

  function injectStyle() {
    if (document.getElementById('turnin-auth-dl-style')) return;
    const style = document.createElement('style');
    style.id = 'turnin-auth-dl-style';
    style.textContent = `
      ${MENU_SELECTOR} a.turnin-auth-dl,
      ${MENU_SELECTOR} a.turnin-auth-dl:visited {
        background: #2e7d32 !important;
        color: #fff !important;
        font-weight: 600;
      }
      ${MENU_SELECTOR} a.turnin-auth-dl:hover { background: #1b5e20 !important; }
      ${MENU_SELECTOR} a.turnin-auth-dl.busy { cursor: progress; opacity: 0.85; }
      ${MENU_SELECTOR} a.turnin-auth-dl.error { background: #b42318 !important; }
    `;
    document.head.appendChild(style);
  }

  function setLabel(btn, text, cls) {
    btn.textContent = text;
    btn.classList.remove('busy', 'error');
    if (cls) btn.classList.add(cls);
  }

  // Click handlers per button. Clicks are caught once at the document level
  // (see below) rather than on each button: each card is itself a link
  // (<a>) containing the menu's links, and Firefox doesn't reliably deliver
  // the click to a listener on an element nested inside another link.
  const handlers = new WeakMap();

  function addButton(menu) {
    if (menu.hasAttribute(DONE_ATTR)) return;
    menu.setAttribute(DONE_ATTR, '1');

    const enonce = menu.querySelector('a[href^="/enonce/"]');
    const fichiers = menu.querySelector('a[href^="/fichiers/"]');
    if (!enonce && !fichiers) return;

    const card = menu.closest('.turnin-devoir');
    const titleCell = card && card.querySelector('.turnin-devoir-en-tete td');
    const folder = folderName(titleCell ? titleCell.textContent : 'turnin');

    const btn = document.createElement('a');
    btn.href = '#';
    btn.className = 'turnin-auth-dl';
    btn.title = `Énoncé + fichiers, décompressés dans « ${folder} »`;
    btn.textContent = LABEL;

    let busy = false;
    handlers.set(btn, async (e) => {
      // The whole card is a link to the submit page: don't follow it.
      e.preventDefault();
      e.stopPropagation();
      console.log('[turnin-auth] Tout récupérer clicked:', folder, { busy });
      if (busy) return;
      busy = true;
      try {
        setLabel(btn, 'Téléchargement…', 'busy');
        const { items, failed } = await collect(
          enonce && enonce.getAttribute('href'),
          fichiers && fichiers.getAttribute('href'),
          (d, t) => setLabel(btn, `Téléchargement… (${d}/${t})`, 'busy')
        );
        if (!items.length) {
          setLabel(btn, failed.length ? 'Échec — voir la console' : 'Aucun fichier disponible', 'error');
          return;
        }
        console.log('[turnin-auth] fetched', items.map(i => `${i.name} (${i.data.length} B)`), 'failed:', failed);
        setLabel(btn, 'Enregistrement…', 'busy');
        console.log('[turnin-auth] sending', items.length, 'item(s) to the background script');
        const result = await browser.runtime.sendMessage({ type: 'downloadFiles', folder, items });
        console.log('[turnin-auth] background answered', result);
        const saved = (result && result.saved) || 0;
        const problems = failed.length + ((result && result.failed && result.failed.length) || 0);
        if (problems) {
          console.warn('[turnin-auth] not downloaded:', failed, result && result.failed);
          setLabel(btn, `${saved} fichiers, ${problems} échec(s)`, 'error');
        } else {
          setLabel(btn, `✓ ${saved} fichiers dans ${(result && result.folder) || folder}`);
        }
      } catch (err) {
        console.error('[turnin-auth] download all failed', err);
        setLabel(btn, 'Erreur — voir la console', 'error');
      } finally {
        busy = false;
        setTimeout(() => { if (!busy) setLabel(btn, LABEL); }, 6000);
      }
    });

    menu.insertBefore(btn, menu.firstElementChild);
  }

  let announced = false;
  function scan() {
    const menus = document.querySelectorAll(MENU_SELECTOR);
    menus.forEach(addButton);
    if (!announced && menus.length) {
      announced = true;
      console.log('[turnin-auth] Tout récupérer ready on', document.querySelectorAll('a.turnin-auth-dl').length, 'assignment(s)');
    }
  }

  function onDocumentClick(e) {
    const target = e.target && (e.target.nodeType === 1 ? e.target : e.target.parentElement);
    if (!target) return;
    const btn = target.closest('a.turnin-auth-dl');
    if (btn && handlers.has(btn)) {
      handlers.get(btn)(e);
      return;
    }
    // Diagnostics: a click somewhere in an assignment menu that isn't ours.
    if (target.closest('.dinf-dropdown-devoir-contenu')) {
      console.log('[turnin-auth] click in menu on', target.tagName, target.className || '', JSON.stringify((target.textContent || '').trim().slice(0, 40)));
    }
  }

  // Capture phase on window: runs before the page's own handlers.
  window.addEventListener('click', onDocumentClick, true);

  injectStyle();
  scan();
  // Catch cards added later (or rebuilt by the page).
  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
})();
