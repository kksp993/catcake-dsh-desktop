(function initCatIconRenderer(root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.catIconRenderer = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, (root) => {
  'use strict';

  const DEFAULT_SIZES = [20, 24, 32, 48, 64, 128];
  const iconCache = new Map();

  function computeCoreCropFromAlpha(alphaData, width, height, alphaThreshold = 20) {
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    const colHeights = new Float64Array(width);

    for (let x = 0; x < width; x += 1) {
      let colMin = height;
      let colMax = -1;
      for (let y = 0; y < height; y += 1) {
        const a = alphaData[(y * width + x) * 4 + 3];
        if (a > alphaThreshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          if (y < colMin) colMin = y;
          if (y > colMax) colMax = y;
        }
      }
      if (colMax >= colMin) {
        colHeights[x] = colMax - colMin + 1;
      }
    }

    if (maxX < minX || maxY < minY) {
      const side = Math.min(width, height);
      return { sx: 0, sy: 0, sSize: side };
    }

    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    let weightSum = 0;
    let weightedX = 0;
    for (let x = minX; x <= maxX; x += 1) {
      const weight = colHeights[x] ** 3;
      weightSum += weight;
      weightedX += x * weight;
    }

    const centerX = weightSum > 0 ? weightedX / weightSum : (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    // Focus tightly around the cake body/face so narrow side tails do not shrink the icon.
    const targetSide = Math.min(
      width,
      height,
      Math.max(boxH * 1.12, Math.min(boxW * 0.96, boxH * 1.28)),
    );
    const sx = Math.max(0, Math.min(width - targetSide, centerX - targetSide / 2));
    const sy = Math.max(0, Math.min(height - targetSide, centerY - targetSide / 2));
    return { sx, sy, sSize: targetSide };
  }

  function loadImageWithFallbacks(paths) {
    const queue = [paths.primary, paths.fallback, paths.finalFallback].filter(Boolean);
    return new Promise((resolve, reject) => {
      function tryNext(index) {
        if (index >= queue.length) {
          reject(new Error('Failed to load CatCake icon image.'));
          return;
        }
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => tryNext(index + 1);
        img.src = queue[index];
      }
      tryNext(0);
    });
  }

  function traceRoundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function renderBadgeCanvas(doc, img, crop, size, theme) {
    const canvas = doc.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const accent = theme?.accent || '#356b52';
    const bg = theme?.surfaceBg || '#eef4ef';
    const strokeW = Math.max(1, Math.round(size * 0.065));
    const half = strokeW / 2;
    const box = size - strokeW;
    const radius = Math.max(3, box * 0.25);

    traceRoundRect(ctx, half, half, box, box, radius);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.fillStyle = bg;
    ctx.globalAlpha = 0.85;
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.save();
    traceRoundRect(ctx, half + 0.5, half + 0.5, box - 1, box - 1, Math.max(2, radius - 0.5));
    ctx.clip();
    const inset = Math.max(0.5, size * 0.025);
    ctx.drawImage(
      img,
      crop.sx, crop.sy, crop.sSize, crop.sSize,
      inset, inset, size - inset * 2, size - inset * 2,
    );
    ctx.restore();

    traceRoundRect(ctx, half, half, box, box, radius);
    ctx.lineWidth = strokeW;
    ctx.strokeStyle = accent;
    ctx.stroke();
    return canvas;
  }

  function canvasToPngBytes(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(async (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode icon PNG.'));
          return;
        }
        resolve(new Uint8Array(await blob.arrayBuffer()));
      }, 'image/png');
    });
  }

  async function renderAppearanceIcons(appearance, sizes = DEFAULT_SIZES) {
    const cake = appearance?.cake || 'cake01';
    const renderMode = appearance?.renderMode || '3d';
    const theme = appearance?.theme || root.catTheme?.resolveTheme({
      cake,
      glowColor: appearance?.glowColor || 'rainbow',
    });
    const key = `${cake}|${renderMode}|${theme?.accent || ''}|${theme?.surfaceBg || ''}|${sizes.join(',')}`;
    if (iconCache.has(key)) return iconCache.get(key);

    const paths = root.catTheme?.resolveCakeImagePaths(cake, renderMode) || {
      primary: `cakes3d/${cake}.webp`,
      fallback: `cakes/${cake}.webp`,
      finalFallback: 'cakes/cake01.webp',
    };
    const img = await loadImageWithFallbacks(paths);

    const scanCanvas = document.createElement('canvas');
    scanCanvas.width = img.naturalWidth;
    scanCanvas.height = img.naturalHeight;
    const scanCtx = scanCanvas.getContext('2d');
    scanCtx.drawImage(img, 0, 0);
    const alphaData = scanCtx.getImageData(0, 0, scanCanvas.width, scanCanvas.height).data;
    const crop = computeCoreCropFromAlpha(alphaData, scanCanvas.width, scanCanvas.height);

    const buffers = {};
    for (const size of sizes) {
      const badgeCanvas = renderBadgeCanvas(document, img, crop, size, theme);
      buffers[size] = await canvasToPngBytes(badgeCanvas);
    }

    const result = { key, buffers };
    iconCache.set(key, result);
    if (iconCache.size > 16) {
      const firstKey = iconCache.keys().next().value;
      iconCache.delete(firstKey);
    }
    return result;
  }

  if (typeof window !== 'undefined' && window.api?.onRenderTrayIcons) {
    window.api.onRenderTrayIcons(async (appearance) => {
      try {
        const rendered = await renderAppearanceIcons(appearance);
        window.api.sendTrayIcons?.(rendered);
      } catch {
        // Ignore icon generation failures and keep fallback icon intact.
      }
    });
  }

  return {
    DEFAULT_SIZES,
    computeCoreCropFromAlpha,
    renderAppearanceIcons,
  };
});
