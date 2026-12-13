(() => {
  const tab = document.getElementById('tab');
  const cakeImg = document.getElementById('cakeImg');
  let ignoring = null;
  let currentCake = 'cake01';
  let currentRenderMode = '3d';
  let currentGlowColor = 'rainbow';

  function setIgnore(ignore) {
    if (ignoring === ignore) return;
    ignoring = ignore;
    window.edgeTab?.setMouseIgnore(ignore);
  }

  function inTab(x, y) {
    const rect = tab.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  function updateImage() {
    const paths = window.catTheme?.resolveCakeImagePaths(currentCake, currentRenderMode) || {
      primary: `cakes3d/${currentCake}.webp`,
      fallback: `cakes/${currentCake}.webp`,
      finalFallback: 'cakes/cake01.webp',
    };
    if (cakeImg.dataset.target === paths.primary) return;
    cakeImg.dataset.target = paths.primary;
    cakeImg.onerror = () => {
      cakeImg.onerror = () => {
        cakeImg.onerror = null;
        cakeImg.src = paths.finalFallback;
      };
      cakeImg.src = paths.fallback;
    };
    cakeImg.src = paths.primary;
  }

  function applyState(state) {
    if (!state || typeof state !== 'object') return;
    if (['left', 'right', 'top'].includes(state.side)) {
      document.body.dataset.side = state.side;
    }
    if (typeof state.dshPhase === 'string' && state.dshPhase) {
      document.body.dataset.phase = state.dshPhase;
    }
    if (typeof state.cake === 'string') currentCake = state.cake;
    if (typeof state.renderMode === 'string' && state.renderMode) {
      currentRenderMode = state.renderMode;
      document.body.dataset.renderMode = currentRenderMode;
    }
    if (typeof state.glowColor === 'string') currentGlowColor = state.glowColor;
    const theme = state.theme || window.catTheme?.resolveTheme({ cake: currentCake, glowColor: currentGlowColor });
    if (theme) window.catTheme?.applyTheme(theme);
    updateImage();
  }

  window.addEventListener('mousemove', (event) => {
    setIgnore(!inTab(event.clientX, event.clientY));
  });
  window.addEventListener('mouseleave', () => setIgnore(true));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) setIgnore(true);
  });
  window.edgeTab?.onState(applyState);
})();
