(() => {
  const wrap = document.getElementById('wrap');
  const bubble = document.getElementById('bubble');
  const textEl = document.getElementById('text');

  window.bubbleHost?.onRender((payload) => {
    if (!payload || typeof payload !== 'object') return;
    const fontPx = Math.min(26, Math.max(10, Math.round(Number(payload.fontPx) || 13)));
    const maxWidthPx = Math.min(360, Math.max(140, Math.round(Number(payload.maxWidthPx) || 220)));
    document.documentElement.style.setProperty('--bubble-font-px', `${fontPx}px`);
    document.documentElement.style.setProperty('--bubble-max-w', `${maxWidthPx}px`);
    if (payload.theme) window.catTheme?.applyTheme(payload.theme);
    textEl.textContent = String(payload.text || '');

    void wrap.offsetWidth;
    const rect = wrap.getBoundingClientRect();
    window.bubbleHost?.reportSize({
      token: payload.token,
      width: Math.ceil(rect.width),
      height: Math.ceil(rect.height),
    });
  });

  window.bubbleHost?.onPlacement((payload) => {
    if (!payload || typeof payload !== 'object') return;
    document.body.dataset.placement = payload.placement === 'bottom' ? 'bottom' : 'top';
    if (Number.isFinite(payload.tailX)) {
      const bubbleRect = bubble.getBoundingClientRect();
      const localTail = Math.max(12, Math.min(bubbleRect.width - 12, payload.tailX - bubbleRect.left));
      bubble.style.setProperty('--tail-x', `${Math.round(localTail)}px`);
    }
  });
})();
