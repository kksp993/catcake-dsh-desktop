import { registry } from './action-registry.js';
import { createDirector } from './action-director.js';
import { createMotionRuntime } from './motion-runtime.js';
import { createMeowSelector } from './action-sound.js';
import { createCssPlayer } from './motion-2d.js';

// 猫猫糕形象：加载选中的图片、流动轮廓光、随机动作、待机自动动作、猫叫
(function () {
  const img = document.getElementById('cake');
  const stage = document.getElementById('stage');
  const edgeGlow = document.getElementById('edgeGlow');
  let glowTimer = null;

  // 3D 渲染层是否接管（WebGL 可用时 pet3d.available 为 true，否则走旧 2D 路径）
  function pet3dOn() {
    return !!(window.pet3d && window.pet3d.available);
  }

  // 触发轮廓光，ms 后自动消失
  window.cakeGlow = function (ms) {
    if (pet3dOn()) { window.pet3d.glow(ms); return; }
    edgeGlow.classList.add('on');
    clearTimeout(glowTimer);
    glowTimer = setTimeout(() => edgeGlow.classList.remove('on'), ms || 1500);
  };

  // ---- 猫叫：按动作配音（一对多随机）+ 单一预设 / 自定义导入 ----
  let meowCfg = { meow: 'auto', customMeowFile: null, soundEnabled: true, _userData: '' };
  const audioCache = {};
  const meowSelector = createMeowSelector({ registry });

  function stopCachedMeows(exceptSrc = null) {
    for (const [key, audio] of Object.entries(audioCache)) {
      if (key === exceptSrc) continue;
      audio.pause();
      audio.currentTime = 0;
    }
  }

  window.playMeow = function (actionId, source = 'click') {
    const src = meowSelector.selectSrc({ actionId, source, ...meowCfg });
    if (!src) return;
    stopCachedMeows(src);
    let a = audioCache[src];
    if (!a) {
      a = new Audio(src);
      a.preload = 'auto';
      audioCache[src] = a;
    }
    a.currentTime = 0;
    a.play().catch(() => { delete audioCache[src]; }); // 文件缺失时安静跳过
  };

  async function loadMeowCfg() {
    const cfg = await window.api.getConfig();
    meowCfg = {
      meow: cfg.meow || 'auto',
      customMeowFile: cfg.customMeowFile,
      soundEnabled: cfg.soundEnabled !== false,
      _userData: cfg._userData,
    };
    if (!meowCfg.soundEnabled) stopCachedMeows();
  }
  loadMeowCfg();
  window.api.onPrefsChanged(loadMeowCfg);

  const player2d = createCssPlayer({ stage, image: img });
  const motion = createMotionRuntime({
    director: createDirector({ registry }), player3d: window.pet3d,
    player2d, diagnose: window.diagEvent,
    onActionStart: plan => window.playMeow(plan.actionId, plan.source),
  });
  window.cakeMotion = motion;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let windowVisible = true;
  let inSidebar = false;
  const syncVisibility = () => {
    const hidden = !windowVisible || document.hidden;
    stage.classList.toggle('pet-hidden', hidden);
    motion.updateContext({ hidden, reduced: reducedMotion.matches });
    window.pet3d?.setHidden(hidden);
  };
  window.api.onPetVisible((visible, sidebar) => {
    if (sidebar !== inSidebar) {
      inSidebar = sidebar;
      document.documentElement.toggleAttribute('data-sidebar', sidebar);
      if (pet3dOn()) window.pet3d.refreshLayout();
      else window.cakeApplyZoom();
    }
    windowVisible = visible;
    syncVisibility();
  });
  syncVisibility();
  document.addEventListener('visibilitychange', syncVisibility);
  reducedMotion.addEventListener('change', syncVisibility);
  window.addEventListener('pagehide', () => motion.dispose(), { once: true });
  let preferenceRevision = 0;
  async function loadAnimPools(config) {
    const revision = ++preferenceRevision;
    const preferences = config || await window.api.getConfig();
    if (revision !== preferenceRevision) return;
    motion.updateContext({
      configured: true, dnd: !!preferences.dnd,
      enabledActions: preferences.enabledActions ?? null,
      enabledIdles: preferences.enabledIdles ?? null,
    });
  }
  loadAnimPools();
  window.api.onPrefsChanged(loadAnimPools);
  window.api.onConfigChanged(() => loadAnimPools());
  window.cakeAction = (name, pointer) => motion.dispatch({ type: 'click', id: name ? 'act-' + name : undefined, pointer });
  window.api.onAnimPreview(id => motion.dispatch({ type: 'preview', id }));

  // 切换形象（id 形如 'cake07'），轮廓光蒙版同步换
  // 2D 图片目录：'2d-art' 用官方侧视立绘（cakes-art/），'2d' 用模型正面渲染图（cakes/）；
  // 立绘只有 27 只（cake28/29 是新猫），缺失时一次性回退到正视图
  let art2d = false;
  function cakeImgUrl(id) { return (art2d ? 'cakes-art/' : 'cakes/') + id + '.webp'; }

  window.setCake = function (id) {
    if (!pet3dOn()) motion.invalidate('cake');
    const url = cakeImgUrl(id);
    img.onload = () => {
      buildAlphaMap();
      // Use the actual source after falling back from a missing illustration.
      edgeGlow.style.maskImage = `url("${img.currentSrc}")`;
    };
    img.onerror = () => { img.onerror = null; img.src = `cakes/${id}.webp`; };
    img.src = url;
    window.currentCakeId = id;
    if (window.pet3d) window.pet3d.setCake(id); // 3D 层换模型（内部判 available）
    const cssUrl = `url("${url}")`;
    edgeGlow.style.webkitMaskImage = cssUrl;
    edgeGlow.style.maskImage = cssUrl;
  };

  // ---- 像素级命中检测：只有点在猫猫糕本体（非透明像素）上才算点中 ----
  let alphaData = null;
  let alphaW = 0, alphaH = 0;

  function buildAlphaMap() {
    try {
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) return;
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const cx = c.getContext('2d', { willReadFrequently: true });
      cx.drawImage(img, 0, 0);
      alphaData = cx.getImageData(0, 0, w, h);
      alphaW = w; alphaH = h;
    } catch {
      alphaData = null; // 读取失败时退化为矩形判定
    }
  }

  window.cakeHitTest = function (clientX, clientY) {
    if (pet3dOn()) return window.pet3d.hitTest(clientX, clientY); // 3D：Raycaster 精判
    const spriteHit = player2d.hitTest(clientX, clientY);
    if (spriteHit !== undefined) return spriteHit;
    const rect = img.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right ||
        clientY < rect.top || clientY > rect.bottom) return false;
    if (!alphaData) return true; // 矩形范围内都算
    const px = Math.floor((clientX - rect.left) / rect.width * alphaW);
    const py = Math.floor((clientY - rect.top) / rect.height * alphaH);
    return alphaData.data[(py * alphaW + px) * 4 + 3] > 40;
  };

  // ---- 流光颜色 ----
  const GLOW_COLORS = {
    rainbow: '#ffd54f, #ff8fa3, #80deea, #b39dff, #ffd54f',
    gold: '#fff3b0, #ffd54f, #ff9e3d, #fff3b0',
    pink: '#ffd6e8, #ff8fb3, #ff5c8a, #ffd6e8',
    ice: '#d0f4ff, #7fd8ff, #4aa8ff, #d0f4ff',
    purple: '#e6d6ff, #b39dff, #7c5cff, #e6d6ff',
  };
  function applyGlowColor(name) {
    if (window.pet3d) window.pet3d.setGlowColor(name); // 3D 层同步换色
    const stops = GLOW_COLORS[name] || GLOW_COLORS.rainbow;
    edgeGlow.style.background = `conic-gradient(from var(--ga), ${stops})`;
  }

  // 启动时读取配置里的形象和颜色
  window.api.getConfig().then((cfg) => {
    art2d = cfg.renderMode === '2d-art';
    window.setCake(cfg.cake || 'cake01');
    applyGlowColor(cfg.glowColor);
  });

  // 设置里改了偏好（如流光颜色、叫声、2D 立绘/正视切换、体型大小与裁剪）
  window.api.onPrefsChanged((cfg) => {
    applyGlowColor(cfg.glowColor);
    loadMeowCfg();
    const a = cfg.renderMode === '2d-art';
    if (a !== art2d) { // 2D 立绘/正视切换：换当前猫的图片源（3D 模式下 img 不可见，换了也无害）
      art2d = a;
      if (window.currentCakeId) window.setCake(window.currentCakeId);
    }
    applyZoom(cfg.petSize || curPetSize, cfg.petCrop != null ? cfg.petCrop : curPetCrop);
  });

  // ---- 窗口大小：3D 模式 canvas 铺满窗口、#app 恒不缩放（pet3d 驱动）；
  // 2D 兜底保留旧体系：基准容器整体 scale，内部元素相对位置不变，缩放后重贴窗口 ----
  let curPetSize = 320;
  let curPetCrop = 0;
  function applyZoom(px, crop = curPetCrop) {
    curPetSize = px || 320;
    curPetCrop = Math.min(100, Math.max(0, Number(crop) || 0));
    const app = document.getElementById('app');
    if (pet3dOn()) {
      app.style.transform = 'none'; // 3D：#app 不缩放不平移，覆盖物相对窗口定位
      return;
    }
    const k = 1 - curPetCrop / 100;
    const baseW = Math.round(214 + 26 * k);
    const baseH = Math.round(214 + 36 * k);
    const cakeLeft = Math.round(2 + 13 * k);
    const cakeBottom = Math.round(2 + 8 * k);
    app.style.width = `${baseW}px`;
    app.style.height = `${baseH}px`;
    stage.style.width = `${baseW}px`;
    stage.style.height = `${baseH}px`;
    img.style.left = `${cakeLeft}px`;
    img.style.bottom = `${cakeBottom}px`;
    edgeGlow.style.left = `${Math.max(0, cakeLeft - 8)}px`;
    edgeGlow.style.bottom = `${Math.max(0, cakeBottom - 8)}px`;
    if (inSidebar) {
      const scale = Math.min(innerWidth / baseW, innerHeight / baseH);
      app.style.transform = `translateX(${(innerWidth - baseW * scale) / 2}px) scale(${scale})`;
      return;
    }
    app.style.transform = `scale(${curPetSize / baseW})`;
    if (window.pet3d && window.pet3d.refreshShape2D) window.pet3d.refreshShape2D();
  }
  window.cakeApplyZoom = () => applyZoom(curPetSize, curPetCrop); // WebGL 上下文丢失回退 2D 时恢复 scale 用
  window.addEventListener('resize', () => {
    if (inSidebar && !pet3dOn()) window.cakeApplyZoom();
  });
  window.api.getConfig().then((cfg) => applyZoom(cfg.petSize, cfg.petCrop));
  window.api.onSizeChanged((px) => applyZoom(px, curPetCrop));

  // 选择器里换了形象
  window.api.onCakeChanged((id) => window.setCake(id));
})();
