// Custom title bar for the desktop app (the native window has no frame). Injected by main.rs
// before the page loads; the web app itself is unchanged. Colours follow the app theme.
(function () {
  const invoke = (action) => window.__TAURI_INTERNALS__.invoke('window_control', { action });
  function build() {
    const css = document.createElement('style');
    css.textContent = `
      .tb { position: fixed; top: 0; left: 0; right: 0; height: 32px; z-index: 100000; display: flex;
        align-items: center; justify-content: space-between; background: var(--bg); color: var(--muted, #9aa);
        border-bottom: 1px solid var(--border, rgba(255,255,255,.08)); font: 600 12px system-ui, sans-serif;
        user-select: none; -webkit-user-select: none; }
      .tb-title { flex: 1; height: 100%; display: flex; align-items: center; padding-left: 12px; letter-spacing: .04em; }
      .tb-btns { display: flex; height: 100%; }
      .tb-btn { width: 44px; height: 100%; border: 0; background: transparent; color: inherit; cursor: pointer;
        display: grid; place-items: center; padding: 0; }
      .tb-btn:hover { background: var(--surface-2, rgba(255,255,255,.1)); color: var(--text); }
      .tb-btn.tb-close:hover { background: #e5484d; color: #fff; }
      .tb-btn svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 1.4; }
      body { padding-top: 32px; }
      .topbar { top: 32px !important; }
      .met-main { top: 116px !important; }
      @media (max-width: 400px) { .tb-btn { width: 38px; } }`;
    document.head.appendChild(css);
    const bar = document.createElement('div');
    bar.className = 'tb';
    bar.innerHTML = `<div class="tb-title">Fretbored</div><div class="tb-btns">
      <button class="tb-btn" data-a="minimize" aria-label="Minimize"><svg viewBox="0 0 12 12"><path d="M1 6h10"/></svg></button>
      <button class="tb-btn" data-a="maximize" aria-label="Maximize"><svg viewBox="0 0 12 12"><rect x="1.5" y="1.5" width="9" height="9"/></svg></button>
      <button class="tb-btn tb-close" data-a="close" aria-label="Close"><svg viewBox="0 0 12 12"><path d="M1.5 1.5l9 9M10.5 1.5l-9 9"/></svg></button></div>`;
    document.body.prepend(bar);
    const title = bar.querySelector('.tb-title');
    title.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      invoke(e.detail === 2 ? 'maximize' : 'drag');
    });
    bar.querySelectorAll('.tb-btn').forEach((b) =>
      b.addEventListener('click', () => invoke(b.dataset.a)));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
})();
