(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.catTheme = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  const CAKE_COLORS = {
    cake01: '#566a78',
    cake02: '#b63323',
    cake03: '#627dcb',
    cake04: '#3e6c87',
    cake05: '#355e7d',
    cake06: '#b15a3e',
    cake07: '#41435f',
    cake08: '#4e7b71',
    cake09: '#6a2f5e',
    cake10: '#822c30',
    cake11: '#772a27',
    cake12: '#ba71a8',
    cake13: '#7773cf',
    cake14: '#3d8597',
    cake15: '#b03646',
    cake16: '#2d4aa5',
    cake17: '#786152',
    cake18: '#978464',
    cake19: '#473a5b',
    cake20: '#60959a',
    cake21: '#5527ca',
    cake22: '#57182b',
    cake23: '#563582',
    cake24: '#264897',
    cake25: '#7e4fa4',
    cake26: '#37658a',
    cake27: '#579eb6',
    cake28: '#937c5a',
    cake29: '#893ec7',
  };

  const GLOW_PRESETS = {
    gold: { name: '鎏金', baseHex: '#d48817' },
    pink: { name: '樱花粉', baseHex: '#df5c86' },
    ice: { name: '冰蓝', baseHex: '#2c82d6' },
    purple: { name: '星紫', baseHex: '#7756de' },
  };

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function hexToHsl(hex) {
    const clean = String(hex || '#566a78').replace('#', '');
    const num = parseInt(clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean, 16) || 0;
    const r = ((num >> 16) & 255) / 255;
    const g = ((num >> 8) & 255) / 255;
    const b = (num & 255) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
  }

  function hsl(h, s, l) {
    return `hsl(${Math.round(h)}, ${Math.round(s)}%, ${Math.round(l)}%)`;
  }

  function hsla(h, s, l, alpha) {
    return `hsla(${Math.round(h)}, ${Math.round(s)}%, ${Math.round(l)}%, ${alpha})`;
  }

  function resolveCakeImagePaths(cake, renderMode) {
    const id = /^cake\d{2}$/.test(cake) ? cake : 'cake01';
    const primaryDir = renderMode === '2d-art' ? 'cakes-art/' : renderMode === '2d' ? 'cakes/' : 'cakes3d/';
    const fallbackDir = renderMode === '2d' ? 'cakes3d/' : 'cakes/';
    return {
      id,
      primary: `${primaryDir}${id}.webp`,
      fallback: `${fallbackDir}${id}.webp`,
      finalFallback: 'cakes/cake01.webp',
    };
  }

  function resolveTheme({ cake = 'cake01', glowColor = 'rainbow' } = {}) {
    const id = /^cake\d{2}$/.test(cake) ? cake : 'cake01';
    const preset = GLOW_PRESETS[glowColor];
    const mode = preset ? glowColor : 'rainbow';
    const baseHex = preset ? preset.baseHex : (CAKE_COLORS[id] || CAKE_COLORS.cake01);
    const { h, s } = hexToHsl(baseHex);
    const sat = clamp(s, 30, 76);

    return {
      cake: id,
      glowColor: mode,
      rainbow: mode === 'rainbow',
      accent: hsl(h, clamp(sat, 48, 74), 39),
      accentHover: hsl(h, clamp(sat, 50, 76), 33),
      accentBright: hsl(h, clamp(sat, 56, 84), 66),
      accentSoft: hsl(h, clamp(sat, 28, 62), 92),
      sidebarBg: hsl(h, clamp(sat * 0.48, 14, 36), 95),
      sidebarBorder: hsl(h, clamp(sat * 0.42, 12, 32), 87),
      pageBg: hsl(h, clamp(sat * 0.22, 8, 22), 98.5),
      surfaceBg: hsl(h, clamp(sat * 0.4, 14, 34), 95.5),
      surfaceBorder: hsl(h, clamp(sat * 0.36, 12, 30), 84),
      userBg: hsl(h, clamp(sat * 0.45, 16, 38), 94.5),
      ink: hsl(h, clamp(sat * 0.3, 12, 26), 18),
      mutedInk: hsl(h, clamp(sat * 0.2, 10, 20), 43),
      tabBorder: hsla(h, clamp(sat, 54, 86), 62, 0.85),
      tabBg: hsla(h, clamp(sat * 0.45, 18, 46), 98, 0.95),
    };
  }

  function applyTheme(theme, doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || !theme) return;
    const rootStyle = doc.documentElement.style;
    rootStyle.setProperty('--theme-accent', theme.accent);
    rootStyle.setProperty('--theme-accent-hover', theme.accentHover);
    rootStyle.setProperty('--theme-accent-bright', theme.accentBright);
    rootStyle.setProperty('--theme-accent-soft', theme.accentSoft);
    rootStyle.setProperty('--theme-sidebar-bg', theme.sidebarBg);
    rootStyle.setProperty('--theme-sidebar-border', theme.sidebarBorder);
    rootStyle.setProperty('--theme-page-bg', theme.pageBg);
    rootStyle.setProperty('--theme-surface-bg', theme.surfaceBg);
    rootStyle.setProperty('--theme-surface-border', theme.surfaceBorder);
    rootStyle.setProperty('--theme-user-bg', theme.userBg);
    rootStyle.setProperty('--theme-ink', theme.ink);
    rootStyle.setProperty('--theme-muted', theme.mutedInk);
    rootStyle.setProperty('--theme-tab-border', theme.tabBorder);
    rootStyle.setProperty('--theme-tab-bg', theme.tabBg);
    doc.documentElement.dataset.glowColor = theme.glowColor || 'rainbow';
  }

  return {
    CAKE_COLORS,
    GLOW_PRESETS,
    resolveCakeImagePaths,
    resolveTheme,
    applyTheme,
  };
});
