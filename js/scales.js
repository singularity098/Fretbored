/* Fretbored — Guitar Scales tab. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const h = (...a) => FS.h(...a);
  const T = () => FS.theory;

  FS.initScales = function (panel) {
    const t = T();
    const st = FS.settings.scales;
    if (!t.SCALE_BY_ID[st.scaleId] && st.scaleId !== null) st.scaleId = 'major';
    if (typeof st.pcs !== 'number') st.pcs = t.rotate(t.SCALE_BY_ID[st.scaleId || 'major'].mask, st.root);
    const initial = t.matchScale(st.pcs, st.root).exact;
    st.scaleId = initial ? initial.id : null;

    /* ---- DOM ---- */
    const rootPills = h('div', { class: 'pills root-pills', role: 'group', 'aria-label': 'Key' });
    for (let pc = 0; pc < 12; pc++) {
      rootPills.append(h('button', { class: 'pill', dataset: { pc }, onclick: () => setRoot(pc, true) }, t.pretty(t.pcLabel(pc))));
    }
    const catSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Scale category' });
    for (const [id, label] of t.SCALE_CATEGORIES) {
      catSeg.append(h('button', { dataset: { v: id }, onclick: () => setCategory(id) }, label));
    }
    const scaleSel = h('select', { class: 'scale-select', 'aria-label': 'Scale' });
    scaleSel.addEventListener('change', () => {
      if (scaleSel.value) selectScale(scaleSel.value);
    });

    const title = h('h2', { class: 'hero-title' });
    const sub = h('div', { class: 'hero-sub' });
    const chips = h('div', { class: 'note-chips' });
    const match = h('div', { class: 'match' });
    // "Pentatonic" focus, offered only on the seven diatonic modes: dims the two notes that aren't in
    // the matching pentatonic and rings the five that are.
    const focusSeg = h('div', { class: 'seg pent-seg', role: 'group', 'aria-label': 'Pentatonic focus' });
    for (const [v, label] of [[false, 'All notes'], [true, '◎ Pentatonic']]) {
      focusSeg.append(h('button', { dataset: { v: String(v) }, onclick: () => setFocus(v) }, label));
    }
    const focusNote = h('div', { class: 'hint pent-note' });
    const resetBtn = h('button', { class: 'btn ghost', title: 'Undo manual edits', onclick: () => reset() }, 'Reset');
    // Clear: an empty board to tap a scale (or any set of notes) onto and have it named.
    const clearBtn = h('button', { class: 'btn ghost small clear-btn', title: 'Remove every note from the fretboard', onclick: () => clear() }, 'Clear');

    const fbHost = h('div');

    // What a plain tap does. "Set root" is a gesture-free alternative to long-press.
    let tapMode = 'toggle';
    const tapSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Tap action' });
    for (const [v, label] of [['toggle', 'Add / remove'], ['root', 'Set root']]) {
      tapSeg.append(h('button', { dataset: { v }, onclick: () => { tapMode = v; renderTapSeg(); } }, label));
    }
    const renderTapSeg = () => tapSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === tapMode));
    renderTapSeg();

    panel.append(
      h('div', { class: 'card controls' },
        h('div', { class: 'control-row' }, h('span', { class: 'row-label' }, 'Key'), rootPills),
        h('div', { class: 'control-row' }, h('span', { class: 'row-label' }, 'Scale'), h('div', { class: 'inline wrap' }, catSeg, scaleSel))
      ),
      h('div', { class: 'card hero' },
        h('div', { class: 'hero-head' },
          h('div', null, title, sub, focusNote),
          h('div', { class: 'hero-actions' }, focusSeg, resetBtn)
        ),
        chips,
        match
      ),
      h('div', { class: 'card board-card' },
        fbHost,
        h('div', { class: 'tap-row' },
          h('span', { class: 'field-label' }, 'Tap to'),
          tapSeg,
          clearBtn,
          h('span', { class: 'hint' }, 'Add / remove changes that note everywhere · Right-click or long-press a note to make it the root · Clear empties the board: the first note you tap becomes the root'))
      )
    );

    // The fretboard is always the first section on a tab (owner's layout rule).
    panel.prepend(panel.querySelector('.board-card'));
    const board = new FS.Fretboard(fbHost, {
      onToggle: (s, f) => (tapMode === 'root' ? makeRoot(pcAt(s, f)) : toggle(pcAt(s, f))),
      onRoot: (s, f) => makeRoot(pcAt(s, f)),
    });

    const pcAt = (s, f) => t.mod12(FS.currentTuning().notes[s] + f);
    const nowBar = FS.createNowBar(panel, panel.querySelector('.hero'), () => play());

    /* ---- State changes ---- */

    function commit(fromEdit) {
      const m = t.matchScale(st.pcs, st.root);
      const prev = st.scaleId;
      st.scaleId = m.exact ? m.exact.id : null;
      if (m.exact) st.category = m.exact.category;
      FS.save();
      render(m);
      if (fromEdit && m.exact && m.exact.id !== prev) {
        FS.toast(`Matched ${t.pretty(spelled().root)} ${m.exact.name}`);
      }
    }

    function setRoot(pc) {
      st.pcs = t.rotate(st.pcs, pc - st.root);
      st.root = pc;
      commit(false);
    }

    function selectScale(id, root) {
      const s = t.SCALE_BY_ID[id];
      if (root !== undefined) st.root = root;
      st.pcs = t.rotate(s.mask, st.root);
      st.category = s.category;
      commit(false);
    }

    function setCategory(cat) {
      st.category = cat;
      const cur = t.SCALE_BY_ID[st.scaleId];
      if (!cur || cur.category !== cat) selectScale(t.SCALES.find((s) => s.category === cat).id);
      else render();
    }

    function toggle(pc) {
      if (!st.pcs) return makeRoot(pc); // empty board: the first note is the root
      if (pc === st.root) {
        FS.toast('That’s the root — long-press or right-click another note to move the root first');
        return;
      }
      st.pcs ^= t.bit(pc);
      commit(true);
    }

    function makeRoot(pc) {
      st.root = pc;
      st.pcs |= t.bit(pc);
      commit(true);
    }

    function setFocus(on) {
      st.pentFocus = on;
      FS.save();
      stopPlaying();
      render();
    }

    function clear() {
      stopPlaying();
      st.pcs = 0;
      commit(false);
    }

    function reset() {
      const id = st.scaleId || st.lastScale || 'major';
      selectScale(id);
    }

    /* ---- Rendering ---- */

    function relIntervals() {
      return t.pcsOf(t.rotate(st.pcs, -st.root));
    }

    function spelled() {
      const s = t.SCALE_BY_ID[st.scaleId];
      if (s) return { ...t.spell(st.root, s.intervals, s.labels), intervals: s.intervals, labels: s.labels };
      const ivs = relIntervals();
      const labels = t.defaultLabels(ivs);
      return { ...t.spell(st.root, ivs, labels), intervals: ivs, labels };
    }

    /*
     * The pentatonic to focus on, as intervals from the root, or null when the scale isn't a diatonic
     * mode. Modes with a major 3rd get the major pentatonic, those with a minor 3rd the minor one;
     * Locrian (no perfect 5th, so neither fits) gets its parent major key's pentatonic: ♭2 ♭3 4 ♭6 ♭7.
     */
    const DIATONIC = { major: 'maj', lydian: 'maj', mixolydian: 'maj', minor: 'min', dorian: 'min', phrygian: 'min', locrian: 'parent' };
    const PENT = { maj: [0, 2, 4, 7, 9], min: [0, 3, 5, 7, 10], parent: [1, 3, 5, 8, 10] };
    function pentatonic() {
      const kind = DIATONIC[st.scaleId];
      return kind ? PENT[kind] : null;
    }
    // The pentatonic's intervals while the focus is on (and available), else null.
    function focusIvs() {
      return st.pentFocus ? pentatonic() : null;
    }

    function render(m) {
      m = m || t.matchScale(st.pcs, st.root);
      const sp = spelled();
      const scale = t.SCALE_BY_ID[st.scaleId];
      if (scale) st.lastScale = scale.id;

      rootPills.querySelectorAll('.pill').forEach((b) => {
        const active = +b.dataset.pc === st.root;
        b.classList.toggle('active', active);
        b.textContent = active ? t.pretty(sp.root) : t.pretty(t.pcLabel(+b.dataset.pc));
      });
      catSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === st.category));
      scaleSel.innerHTML = '';
      if (!scale) scaleSel.append(h('option', { value: '' }, 'Custom scale'));
      for (const s of t.SCALES.filter((x) => x.category === st.category)) scaleSel.append(h('option', { value: s.id }, s.name));
      scaleSel.value = scale ? scale.id : '';

      const empty = !st.pcs;
      title.innerHTML = '';
      if (empty) title.append(h('span', { class: 'accent-text' }, '?'), ' Empty board');
      else title.append(h('span', { class: 'accent-text' }, t.pretty(sp.root)), ' ', scale ? scale.name : 'Custom scale');
      sub.textContent = empty ? 'Tap the fretboard to add notes — the first one is the root' : `${sp.intervals.length} notes · ${sp.labels.map(t.pretty).join(' ')}`;
      resetBtn.hidden = !!scale;
      clearBtn.disabled = empty;

      const pent = pentatonic();
      const focus = focusIvs();
      focusSeg.hidden = !pent;
      focusSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === String(!!st.pentFocus)));
      focusNote.hidden = !focus;
      if (focus) {
        const kind = DIATONIC[st.scaleId];
        const pentRoot = kind === 'parent' ? sp.names[sp.intervals.indexOf(1)] : sp.root;
        focusNote.textContent = `Focus: ${t.pretty(pentRoot)} ${kind === 'min' ? 'minor' : 'major'} pentatonic`;
      }

      chips.innerHTML = '';
      sp.names.forEach((nm, i) => {
        chips.append(
          h('div', { class: 'chip' + (i === 0 ? ' root' : '') + (focus && !focus.includes(sp.intervals[i]) ? ' missing' : '') }, h('span', { class: 'chip-note' }, t.pretty(nm)), h('span', { class: 'chip-iv' }, t.pretty(sp.labels[i])))
        );
      });

      match.innerHTML = '';
      if (scale && m.sameNotes.length) {
        match.append(h('span', { class: 'match-label' }, 'Same notes as'));
        for (const x of m.sameNotes.slice(0, 6)) {
          const rn = t.spell(x.root, x.scale.intervals, x.scale.labels).root;
          match.append(h('button', { class: 'chip-btn', onclick: () => selectScale(x.scale.id, x.root) }, `${t.pretty(rn)} ${x.scale.name}`));
        }
      } else if (!scale) {
        if (m.sameNotes.length) {
          match.append(h('span', { class: 'match-label' }, 'These notes form'));
          for (const x of m.sameNotes.slice(0, 4)) {
            const rn = t.spell(x.root, x.scale.intervals, x.scale.labels).root;
            match.append(h('button', { class: 'chip-btn', onclick: () => selectScale(x.scale.id, x.root) }, `${t.pretty(rn)} ${x.scale.name}`));
          }
        }
        if (m.near.length) {
          match.append(h('span', { class: 'match-label' }, 'Closest scales'));
          for (const x of m.near) {
            const diff = [
              ...x.added.map((pc) => '+' + t.pretty(t.pcLabel(pc).split('/')[0])),
              ...x.removed.map((pc) => '−' + t.pretty(t.pcLabel(pc).split('/')[0])),
            ].join(' ');
            match.append(
              h('button', { class: 'chip-btn', onclick: () => selectScale(x.scale.id) }, `${x.scale.name} `, h('span', { class: 'diff' }, diff))
            );
          }
        }
        if (!m.sameNotes.length && !m.near.length && !empty) match.append(h('span', { class: 'match-label' }, 'No close match in the library'));
      }

      nowBar.set({
        accent: empty ? '?' : t.pretty(sp.root),
        rest: empty ? 'Empty board' : (scale ? scale.name : 'Custom scale') + (focus ? ' · pentatonic' : ''),
        notes: sp.names.filter((_, i) => !focus || focus.includes(sp.intervals[i])).map(t.pretty).join('  ·  '),
        action: empty ? '' : '▶ Play',
      });
      renderBoard(sp);
    }

    function renderBoard(sp) {
      sp = sp || spelled();
      const nameOf = {};
      const ivOf = {};
      sp.intervals.forEach((iv, i) => {
        const pc = t.mod12(st.root + iv);
        nameOf[pc] = sp.names[i];
        ivOf[pc] = sp.labels[i];
      });
      const tuning = FS.currentTuning().notes;
      const frets = FS.settings.fretboard.frets;
      const useIv = FS.settings.fretboard.labels === 'intervals';
      const focus = focusIvs();
      const notes = [];
      tuning.forEach((open, s) => {
        for (let f = 0; f <= frets; f++) {
          const pc = t.mod12(open + f);
          if (!(st.pcs & t.bit(pc))) continue;
          const iv = t.mod12(pc - st.root);
          notes.push({ s, f, kind: pc === st.root ? 'root' : 'note', label: useIv ? ivOf[pc] : nameOf[pc], iv, dim: !!focus && !focus.includes(iv) });
        }
      });
      board.setModel({ notes, muted: [], spotlight: !!focus });
    }

    /* ---- Playback ---- */

    let playing = null;
    function play() {
      stopPlaying(); // pressing Play again starts the scale over from its root
      if (!st.pcs) return;
      const ctx = FS.audio.ctx();
      const tuning = FS.currentTuning().notes;
      let base = tuning[0];
      while (t.mod12(base) !== st.root) base++;
      const bump = tuning.length <= 5 ? 12 : 0; // bass notes are muddy on a laptop speaker
      // With the pentatonic focus on, only its five notes (Locrian's starts on the ♭2, its parent key's root).
      const ivs = focusIvs() || relIntervals();
      const seq = ivs.map((iv) => base + iv).concat(base + ivs[0] + 12);
      const step = 0.3;
      FS.audio.prepare(seq.map((m) => m + bump));
      const t0 = ctx.currentTime + 0.05;
      const timers = [];
      const notes = [];
      seq.forEach((midi, i) => {
        const when = t0 + i * step;
        notes.push(FS.audio.playNote(midi + bump, when, i === seq.length - 1 ? 1.2 : step * 1.6, 0.55));
        timers.push(setTimeout(() => board.flash(midi, step * 1000), (when - ctx.currentTime) * 1000));
      });
      timers.push(setTimeout(stopPlaying, (seq.length * step + 0.6) * 1000));
      playing = { timers, notes };
      render();
    }
    function stopPlaying() {
      if (!playing) return;
      playing.timers.forEach(clearTimeout);
      playing.notes.forEach(FS.audio.stopNote); // the notes are already queued: cut them too
      playing = null;
      render();
    }

    FS.on('fretboard', () => renderBoard());
    FS.on('scales:set', ({ root, scaleId }) => selectScale(scaleId, root));
    render();
  };
})();
