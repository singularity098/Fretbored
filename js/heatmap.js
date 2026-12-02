/*
 * Fretbored — GitHub-style practice calendar: one square per day, a column per week (Sunday on
 * top), shaded by how much practice that day had. Shown on the Trainer and Metronome tabs in the
 * desktop and Android apps only (FS.standalone): their settings live in a file that survives, while
 * a browser may clear its storage at any time.
 */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const NS = 'http://www.w3.org/2000/svg';

  // Local calendar day as 'YYYY-MM-DD' (the key the Trainer and Metronome history use).
  FS.dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // History older than this many days is dropped: a year of calendar plus the partial first week.
  FS.HISTORY_DAYS = 371;
  FS.pruneDays = function (obj) {
    const cutoff = FS.dayKey(new Date(Date.now() - FS.HISTORY_DAYS * 864e5));
    for (const k of Object.keys(obj)) if (k < cutoff) delete obj[k];
  };

  const CELL = 11;
  const GAP = 3;
  const STEP = CELL + GAP;
  const LEFT = 28; // weekday labels
  const TOP = 16; // month labels
  const MAX_WEEKS = 53;
  const MIN_WEEKS = 12;

  /*
   * opts: {
   *   value(key) → number for that day (0 = nothing),
   *   level(value) → 0…4 shade,
   *   tip(date, value) → text for that day (tooltip, and the line under the grid when tapped),
   *   summary(keys) → text under the grid, given the day keys shown (oldest first),
   *   label: accessible name,
   * }
   * Returns { el, render() }. The number of weeks follows the width (phones show fewer months).
   */
  FS.heatmap = function (opts) {
    const h = FS.h;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'hm-svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', opts.label);
    const caption = h('div', { class: 'hm-caption small' });
    const legend = h('div', { class: 'hm-legend small' }, h('span', null, 'Less'), [0, 1, 2, 3, 4].map((l) => h('span', { class: `hm-key l${l}` })), h('span', null, 'More'));
    const grid = h('div', { class: 'hm-grid', 'data-noswipe': '' }, svg);
    const el = h('div', { class: 'heatmap' }, grid, h('div', { class: 'hm-foot' }, caption, legend));
    let picked = null; // day key whose details show in the caption
    let summaryText = '';

    const node = (tag, attrs) => {
      const n = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      return n;
    };

    function render() {
      const width = grid.clientWidth || 720;
      const weeks = Math.max(MIN_WEEKS, Math.min(MAX_WEEKS, Math.floor((width - LEFT + GAP) / STEP)));
      const today = new Date();
      today.setHours(12, 0, 0, 0); // noon: adding days never lands on the wrong date across DST
      const todayKey = FS.dayKey(today);
      // First column starts on the Sunday (weeks - 1) weeks before this week's Sunday.
      const start = new Date(today);
      start.setDate(today.getDate() - today.getDay() - 7 * (weeks - 1));
      const W = LEFT + weeks * STEP - GAP;
      const H = TOP + 7 * STEP - GAP;
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      svg.setAttribute('width', W);
      svg.setAttribute('height', H);
      svg.textContent = '';
      // Weekday labels (Mon, Wed, Fri, like GitHub).
      for (const row of [1, 3, 5]) {
        const d = new Date(2023, 0, 1 + row); // 1 Jan 2023 was a Sunday
        const t = node('text', { class: 'hm-label', x: 0, y: TOP + row * STEP + CELL - 2 });
        t.textContent = d.toLocaleDateString(undefined, { weekday: 'short' });
        svg.append(t);
      }
      const keys = [];
      let lastMonth = -1;
      let lastLabel = -9;
      for (let w = 0; w < weeks; w++) {
        for (let r = 0; r < 7; r++) {
          const d = new Date(start);
          d.setDate(start.getDate() + w * 7 + r);
          const key = FS.dayKey(d);
          if (key > todayKey) break;
          keys.push(key);
          // Month name above the first column of each month (not squeezed in right after another).
          if (r === 0 && d.getMonth() !== lastMonth) {
            lastMonth = d.getMonth();
            if ((w > 0 || d.getDate() <= 7) && w - lastLabel >= 3 && w < weeks - 1) {
              lastLabel = w;
              const t = node('text', { class: 'hm-label', x: LEFT + w * STEP, y: TOP - 5 });
              t.textContent = d.toLocaleDateString(undefined, { month: 'short' });
              svg.append(t);
            }
          }
          const v = opts.value(key) || 0;
          const cls = `hm-cell l${v > 0 ? opts.level(v) : 0}${key === todayKey ? ' today' : ''}${key === picked ? ' picked' : ''}`;
          const rect = node('rect', { class: cls, x: LEFT + w * STEP, y: TOP + r * STEP, width: CELL, height: CELL, rx: 2, 'data-day': key });
          const title = node('title', {});
          title.textContent = opts.tip(d, v);
          rect.append(title);
          svg.append(rect);
        }
      }
      summaryText = opts.summary(keys);
      showCaption();
    }

    function showCaption() {
      const cell = picked && svg.querySelector(`[data-day="${picked}"]`);
      caption.textContent = cell ? cell.textContent : summaryText;
    }

    // Tap / click a day to read it (phones have no tooltips); tap it again to go back to the summary.
    svg.addEventListener('click', (e) => {
      const day = e.target.closest && e.target.closest('[data-day]');
      const key = day ? day.getAttribute('data-day') : null;
      picked = key === picked ? null : key;
      svg.querySelectorAll('.hm-cell.picked').forEach((c) => c.classList.remove('picked'));
      if (picked && day) day.classList.add('picked');
      showCaption();
    });

    let lastW = 0;
    new ResizeObserver(() => {
      const w = grid.clientWidth;
      if (w && Math.abs(w - lastW) >= STEP / 2) {
        lastW = w;
        render();
      }
    }).observe(grid);

    return { el, render };
  };

  // "1 h 25 min", "12 min", "under a minute"
  FS.fmtMinutes = function (secs) {
    const min = Math.round(secs / 60);
    if (secs > 0 && min < 1) return 'under a minute';
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
  };
})();
