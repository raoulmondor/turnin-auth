// Turnin Auth — page reorganizer
//
// Splits the assignment list on the turnin home page into four sections,
// each ordered most-urgent-first:
//   Futur, aucune remise   (soonest deadline first)
//   Futur, remis           (soonest deadline first)
//   Passé, aucune remise   (most recently passed first)
//   Passé, remis           (most recently passed first)
//
// It reuses the existing card elements (so their links/handlers keep
// working) and only reads what's already in the page — no network calls.
//
// Timing: runs at document_end (as soon as the cards are parsed), not
// document_idle (after the whole page and its CDN files have loaded, which
// left the unsorted list visible for seconds). content-reorganize.css hides
// the list until this script marks it done; the mark is always set, even if
// sorting fails or finds nothing, so the list can never stay hidden.

(function () {
    'use strict';

    const MOIS = {
        'janvier': 0, 'février': 1, 'fevrier': 1, 'mars': 2, 'avril': 3, 'mai': 4, 'juin': 5,
        'juillet': 6, 'août': 7, 'aout': 7, 'septembre': 8, 'octobre': 9, 'novembre': 10,
        'décembre': 11, 'decembre': 11
    };

    function parseDateFin(text) {
        if (!text) return null;
        const m = text.match(/(\d{1,2})\s+(\S+)\s+(\d{4}),?\s*(\d{1,2})\s*h\s*(\d{2})/i);
        if (!m) return null;
        const [, day, moisRaw, year, hour, min] = m;
        const moisIdx = MOIS[moisRaw.toLowerCase()];
        if (moisIdx === undefined) return null;
        return new Date(Number(year), moisIdx, Number(day), Number(hour), Number(min));
    }

    function getRowValue(card, label) {
        const rows = card.querySelectorAll('tr.turnin-devoir-info');
        for (const row of rows) {
            const tds = row.querySelectorAll('td');
            if (tds.length === 2 && tds[0].textContent.trim() === label) {
                return tds[1].textContent.trim();
            }
        }
        return null;
    }

    function reorganize() {
        const container = document.querySelector('.turnin-contenu-travaux');
        if (!container || container.dataset.keepaliveReorganized === '1') return;
        try {
            sortInto(container);
        } catch (e) {
            console.error('[turnin-auth] could not reorganize the assignment list', e);
        } finally {
            // Reveals the list (see content-reorganize.css), sorted or not.
            container.dataset.keepaliveReorganized = '1';
        }
    }

    function sortInto(container) {
        const cards = [...container.querySelectorAll('.turnin-devoir')];
        if (cards.length === 0) return;

        const now = Date.now();
        const items = cards.map(card => {
            const dateFinText = getRowValue(card, 'Date de fin');
            const soumisText = getRowValue(card, 'Soumis');
            const dateFin = parseDateFin(dateFinText);
            const nbSoumis = soumisText ? (parseInt(soumisText, 10) || 0) : 0;
            // If a date can't be parsed for some reason, default to "future"
            // rather than silently burying the card in the past section.
            const isFuture = dateFin ? dateFin.getTime() > now : true;
            const time = dateFin ? dateFin.getTime() : now;
            return { card, isFuture, remis: nbSoumis > 0, time };
        });

        const sections = [
            { title: 'Futur, aucune remise', items: items.filter(i => i.isFuture && !i.remis), dir: 1 },
            { title: 'Futur, remis', items: items.filter(i => i.isFuture && i.remis), dir: 1 },
            { title: 'Passé, aucune remise', items: items.filter(i => !i.isFuture && !i.remis), dir: -1 },
            { title: 'Passé, remis', items: items.filter(i => !i.isFuture && i.remis), dir: -1 },
        ];

        // dir 1 -> ascending time (soonest deadline first, for future work)
        // dir -1 -> descending time (most recently passed first, for past work)
        sections.forEach(s => s.items.sort((a, b) => s.dir * (a.time - b.time)));

        container.innerHTML = '';

        let first = true;
        for (const section of sections) {
            if (section.items.length === 0) continue;
            if (!first) container.appendChild(document.createElement('hr'));
            first = false;

            const heading = document.createElement('h4');
            heading.textContent = `${section.title} (${section.items.length})`;
            heading.className = 'turnin-keepalive-section-heading';
            heading.style.margin = '1em 0 0.5em';
            container.appendChild(heading);

            const ligne = document.createElement('div');
            ligne.className = 'turnin-ligne-travaux';
            section.items.forEach(item => ligne.appendChild(item.card));
            container.appendChild(ligne);
        }
    }

    reorganize();
    document.addEventListener('DOMContentLoaded', reorganize);
    setTimeout(reorganize, 500);
})();
