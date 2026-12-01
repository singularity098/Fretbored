/* Fretbored — "now viewing" bar: the current scale/chord/key with its play button, pinned to the bottom of the screen on every tab that has one.
   On desktop the fretboard is pinned under the top bar instead, with the now-bar right under it (FS.pinBoard). */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const h = (...a) => FS.h(...a);

  // Keep the page's end clear of the visible bar when it is pinned to the bottom (see body.has-now-bar in style.css).
  function syncBody() {
    const shown = document.querySelector('.now-bar.show:not(.docked)');
    document.body.classList.toggle('has-now-bar', !!shown);
    if (shown) document.documentElement.style.setProperty('--nowbar-h', `${shown.offsetHeight}px`);
  }

  // Desktop only (owner): the fretboard card sticks under the top bar and the now-bar sits right under it.
  const DESKTOP = window.matchMedia('(min-width: 761px)');
  const GAP = 10; // px between the top bar, the board and the now-bar while they are pinned
  const MAX_SHARE = 0.6; // a board taller than this share of the window (a vertical neck) scrolls with the page
  const pins = [];

  const topbarBottom = () => document.querySelector('.topbar').getBoundingClientRect().bottom;

  /**
   * Pins a tab's fretboard card (and its now-bar, if any) on desktop. Returns { bottom() } — the screen y below
   * which the page is not covered by the pinned part of this tab (the top bar's bottom when nothing is pinned).
   */
  FS.pinBoard = function (panel, bar) {
    const board = panel.querySelector('.board-card');
    const pin = { panel, board, bar: bar || null };
    pins.push(pin);

    function layout() {
      const desk = DESKTOP.matches && !!board;
      const top = document.querySelector('.topbar').offsetHeight + GAP;
      if (bar) {
        // On desktop the bar lives in the panel just under the board; on phones it is fixed to the screen's bottom.
        if (desk && bar.parentNode !== panel) board.after(bar);
        if (!desk && bar.parentNode !== document.body) document.body.append(bar);
        bar.classList.toggle('docked', desk);
      }
      if (!desk) {
        board && board.classList.remove('pinned');
        if (bar) bar.style.top = '';
        panel.classList.remove('pin-stuck');
        syncBody();
        return;
      }
      if (panel.hidden) return; // measure once the tab is shown
      const boardH = board.getBoundingClientRect().height; // can be fractional
      const barH = bar ? bar.getBoundingClientRect().height + GAP : 0;
      const stick = top + boardH + barH <= window.innerHeight * MAX_SHARE;
      board.classList.toggle('pinned', stick);
      board.style.top = `${top}px`;
      if (bar) bar.style.top = `${stick ? top + boardH + GAP : top}px`;
      syncBody();
      stuck();
    }

    // While pinned, a page-coloured band fills the gaps above the board and the bar (the "stuck" look).
    function stuck() {
      const on = DESKTOP.matches && !panel.hidden && window.scrollY > 0 &&
        (board.classList.contains('pinned') ? board : bar || board).getBoundingClientRect().top <= topbarBottom() + GAP + 0.5;
      panel.classList.toggle('pin-stuck', !!on);
    }

    pin.layout = layout;
    pin.stuck = stuck;
    pin.bottom = () => {
      if (!DESKTOP.matches || panel.hidden) return topbarBottom();
      let y = topbarBottom();
      for (const el of [board.classList.contains('pinned') ? board : null, bar]) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (Math.abs(r.top - parseFloat(el.style.top || 0)) < 1) y = Math.max(y, r.bottom); // only while stuck
      }
      return y;
    };

    const ro = new ResizeObserver(layout);
    ro.observe(board);
    if (bar) ro.observe(bar);
    ro.observe(document.querySelector('.topbar'));
    layout();
    return pin;
  };

  const relayout = () => pins.forEach((p) => p.layout());
  DESKTOP.addEventListener('change', relayout);
  window.addEventListener('resize', relayout);
  FS.on('tab', () => requestAnimationFrame(relayout));
  window.addEventListener('scroll', () => pins.forEach((p) => p.stuck()), { passive: true });

  /**
   * panel: the tab panel (its .board-card, if any, gets the bar under it on desktop);
   * watchEl: the title element, used by the arrow that jumps back to it;
   * onAction: handler for the bar's play button.
   * Returns { set({ accent, rest, notes, action }) }.
   */
  FS.createNowBar = function (panel, watchEl, onAction) {
    const accent = h('span', { class: 'accent-text' });
    const rest = h('span');
    const notes = h('div', { class: 'nb-notes' });
    const action = h('button', { class: 'btn primary small nb-action', onclick: onAction });
    // Jumps to the title and its controls, wherever they are (↑ above, ↓ below); hidden while they are on screen.
    const up = h('button', {
      class: 'icon-btn nb-up',
      title: 'Go to the controls',
      'aria-label': 'Scroll to the controls',
      onclick: () => {
        // Land below whatever is pinned at the top (the top bar, and on desktop the board and this bar).
        const covered = pin ? pinnedHeight() : document.querySelector('.topbar').offsetHeight;
        window.scrollTo({ top: Math.max(0, window.scrollY + watchEl.getBoundingClientRect().top - covered - 12), behavior: 'smooth' });
      },
    }, '↑');
    const bar = h('div', { class: 'now-bar', 'aria-hidden': 'true', 'data-noswipe': '' },
      h('div', { class: 'nb-inner' }, h('div', { class: 'nb-text' }, h('div', { class: 'nb-title' }, accent, rest), notes), action, up)
    );
    document.body.append(bar);
    new ResizeObserver(syncBody).observe(bar);
    // Tabs without a fretboard (Circle of Fifths) keep the bar at the bottom on desktop too.
    const pin = panel.querySelector('.board-card') ? FS.pinBoard(panel, bar) : null;
    // Height covered at the top once scrolled down: top bar + pinned board + bar (from their sticky offsets).
    function pinnedHeight() {
      const topbar = document.querySelector('.topbar').offsetHeight;
      if (!bar.classList.contains('docked')) return topbar;
      return parseFloat(bar.style.top || topbar) + bar.offsetHeight;
    }

    let queued = false;
    function check() {
      queued = false;
      const top = pin ? pin.bottom() : topbarBottom();
      const r = watchEl.getBoundingClientRect();
      const below = r.top > window.innerHeight - 40;
      const above = r.bottom < top;
      up.hidden = !(above || below);
      up.textContent = below ? '↓' : '↑';
      const show = !panel.hidden;
      bar.classList.toggle('show', show);
      bar.setAttribute('aria-hidden', String(!show));
      syncBody();
    }
    const queue = () => {
      if (!queued) {
        queued = true;
        requestAnimationFrame(check);
      }
    };
    window.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', queue);
    FS.on('tab', queue);
    new ResizeObserver(queue).observe(panel); // layout shifts (e.g. the fretboard rendering)

    return {
      set(o) {
        accent.textContent = o.accent || '';
        rest.textContent = o.rest ? ` ${o.rest}` : '';
        notes.textContent = o.notes || '';
        action.textContent = o.action || '';
        action.hidden = !o.action;
      },
    };
  };
})();
