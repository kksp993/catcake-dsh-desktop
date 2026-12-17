'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

module.exports = async function verifyMotion(pet, profileDirectory, waitFor, runner) {
  const { BrowserWindow } = require('electron');
  const desktop = path.resolve(__dirname, '../catcake/desktop');
  const execute = source => pet.webContents.executeJavaScript(source);
  const until = (source, label) => waitFor(() => execute(source), label, 8000);
  const margins = {};
  const capture = async (name, target = pet) => {
    await waitFor(async () => {
      try {
        const image = await target.capturePage(undefined, { stayAwake: true, stayHidden: true });
        if (image.isEmpty()) return false;
        const png = image.toPNG();
        if (png.length < 32 || png.readUInt32BE() !== 0x89504e47) return false;
        fs.writeFileSync(path.join(profileDirectory, `${name}.png`), png);
        if (target === pet) {
          const { width, height } = image.getSize();
          const pixels = image.toBitmap();
          assert.equal(pixels.length, width * height * 4);
          const edges = { left: width, top: height, right: width, bottom: height };
          for (let offset = 0; offset < pixels.length; offset += 4) {
            if (pixels[offset + 3] < 200) continue;
            const column = (offset / 4) % width;
            const row = Math.floor(offset / 4 / width);
            edges.left = Math.min(edges.left, column);
            edges.top = Math.min(edges.top, row);
            edges.right = Math.min(edges.right, width - 1 - column);
            edges.bottom = Math.min(edges.bottom, height - 1 - row);
          }
          if (edges.left === width) return false;
          margins[name] = edges;
          assert.ok(Math.min(...Object.values(edges)) > 0, `${name} clipped: ${JSON.stringify(edges)}`);
        }
        return true;
      } catch (error) {
        if (!error.message.includes('VizError')) throw error;
        target.webContents.invalidate();
        return false;
      }
    }, `capture ${name}`, 3500);
  };
  const ready = 'window.pet3d?.available && pet3d.anims().standby && window.cakeMotion?.snapshot().configured && !cakeMotion.snapshot().hidden';
  const start = async name => {
    const accepted = await execute(`window.testMotion = cakeMotion.dispatch({ type:'preview', id:${JSON.stringify(name)} }); testMotion.accepted`);
    assert.ok(accepted, name);
  };
  const finish = () => execute('testMotion.finished.then(result => result.status)');
  const peakTimes = { 'act-lean': 640, 'act-recoil': 220, 'idle-stretch': 1150, 'idle-sway': 620 };
  const tailPeaks = {
    'act-tail-tap': .39, 'act-tail-sweep': .31, 'act-tail-secret': .46, 'act-tail-radar': .45,
    'act-tail-scratch': .33, 'act-tail-facepalm': .34, 'act-question': .39,
  };
  const visibleEffects = `document.querySelector('canvas[data-motion]:not([hidden])')`;
  const visibleSprite = `document.querySelector('canvas.tail-sprite:not([hidden])')`;
  const hasInk = `(() => {
    const canvas = ${visibleEffects};
    if (!canvas || getComputedStyle(canvas).pointerEvents !== 'none') return false;
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    return pixels.some((value, index) => index % 4 === 3 && value > 160);
  })()`;
  async function captureTails(mode) {
    const bounds = pet.getContentBounds();
    if (mode === '3d') await capture('3d-tight-rest');
    for (const [name, peak] of Object.entries(tailPeaks)) {
      await start(name);
      if (mode === '3d') {
        await until('pet3d.debugInfo().progress >= .12', `${name} wind-up`);
        await capture(`3d-${name}-wind-up`);
        await until(`pet3d.debugInfo().progress >= ${peak} && ${hasInk}`, `${name} visible FX`);
        const pose = await execute('pet3d.debugInfo()');
        assert.ok(pose.tailBound && pose.tailMotion, name);
        assert.ok(pose.tailTip.x > 0 && pose.tailTip.x < pose.win[0] && pose.tailTip.y > 0 && pose.tailTip.y < pose.win[1], name);
      } else {
        // Seek the actual CSS timeline, including the glow. No wall-clock approximation.
        await execute(`for (const element of document.querySelectorAll('#cake, #edgeGlow')) {
          const animation = element.getAnimations().find(item => item.animationName.startsWith('tail'));
          animation.pause();
          animation.currentTime = animation.effect.getTiming().duration * ${peak};
        }`);
        await until(`Boolean(${visibleSprite}) && ${hasInk}`, `${mode} ${name} visible tail and FX`);
        if (name === 'act-tail-scratch') {
          // Cake 03's white tip should be at the crown, not still resting on
          // the left. Test the painted pixels and hit target independently of FX.
          const result = await execute(`(() => {
            const sprite = ${visibleSprite};
            const bounds = sprite.getBoundingClientRect();
            const image = document.getElementById('cake');
            const style = getComputedStyle(image);
            const matrix = new DOMMatrix(style.transform);
            const floatOffset = parseFloat(style.translate.split(' ')[1]) || 0;
            const illustrated = image.currentSrc.includes('/cakes-art/');
            function sample(column, row) {
              const point = matrix.transformPoint({ x: (column / 512 - .5) * image.offsetWidth, y: (row / 512 - .5) * image.offsetHeight });
              const horizontal = (image.offsetLeft + image.offsetWidth / 2 + point.x) / sprite.clientWidth;
              const vertical = (image.offsetTop + image.offsetHeight / 2 + point.y + floatOffset) / sprite.clientHeight;
              return {
                color: Array.from(sprite.getContext('2d').getImageData(horizontal * sprite.width, vertical * sprite.height, 1, 1).data),
                hit: window.cakeHitTest(bounds.left + horizontal * bounds.width, bounds.top + vertical * bounds.height),
              };
            }
            return { rest: illustrated ? sample(76, 426) : sample(66, 355), raised: sample(195, 130) };
          })()`);
          assert.ok(!result.rest.hit && result.rest.color[3] < 10, `${mode}: ghost tail ${JSON.stringify(result)}`);
          assert.ok(result.raised.hit && result.raised.color.every(channel => channel > 180), `${mode}: white tip ${JSON.stringify(result)}`);
        }
      }
      await capture(`${mode}-${name}`);
      if (mode === '3d') {
        if (name === 'act-tail-facepalm') {
          await until('pet3d.debugInfo().exprHold && pet3d.debugInfo().progress >= .57', 'face covered after knock');
          await capture('3d-face-covered');
        }
        await until('pet3d.debugInfo().progress >= .88', `${name} return`);
        await capture(`3d-${name}-return`);
        assert.equal(await finish(), 'completed');
      } else {
        await execute(`document.getElementById('cake').getAnimations().find(item => item.animationName.startsWith('tail')).finish()`);
        assert.equal(await finish(), 'completed');
      }
      assert.ok(await execute(`!${visibleEffects} && !${visibleSprite} && !pet3d.debugInfo().tailMotion`), `${name} clears`);
      assert.deepEqual(pet.getContentBounds(), bounds, `${mode} ${name} keeps the window fixed`);
    }
  }
  async function captureMotion(name, prefix = '') {
    await delay(peakTimes[name]);
    await capture(prefix + name);
    if (name === 'idle-sway') {
      await delay(980);
      await capture(prefix + 'idle-sway-right');
    }
  }
  const errors = [];
  pet.webContents.on('console-message', event => {
    if (event.level === 'error' || event.message.includes('[motion]')) errors.push(event.message);
  });
  await until(ready, 'real 3D renderer (2D fallback is not a pass)');
  const initial = await execute('pet3d.debugInfo()');
  assert.equal(initial.repairedPositions, 66);
  assert.equal(await execute('pet3d.anims().official.length'), 12);
  assert.equal(await execute(`pet3d.hasClip('DefaultEye')`), false);

  const settings = new BrowserWindow({
    width: 560, height: 500,
    webPreferences: { preload: path.join(desktop, 'preload.js'), backgroundThrottling: false },
  });
  await settings.loadFile(path.join(desktop, 'renderer/anims.html'));
  const panel = source => settings.webContents.executeJavaScript(source);
  await waitFor(() => panel(`document.querySelectorAll('.row').length === 8 && document.querySelector('#portrait').naturalWidth > 0`), 'settings list');
  await delay(200);
  await capture('settings', settings);
  assert.ok(await panel(`document.documentElement.scrollWidth <= innerWidth && document.querySelector('#pool').getBoundingClientRect().bottom <= innerHeight`), 'all cards fit');
  await panel(`document.querySelector('[data-action="act-nod"] input').click()`);
  await until(`window.api.getConfig().then(cfg => cfg.enabledActions?.length === 14 && cfg.enabledIdles == null)`, 'only clicked pool persisted');
  await panel(`document.querySelector('[data-action="act-nod"] button').click()`);
  await until(`cakeMotion.snapshot().actionId === 'act-nod'`, 'disabled action can be previewed');
  await panel(`document.querySelector('[data-pool="tail"]').click()`);
  assert.deepEqual(await panel(`[...document.querySelectorAll('.row')].map(row => row.dataset.action)`), Object.keys(tailPeaks));
  assert.ok(await panel(`document.documentElement.scrollWidth <= innerWidth && document.querySelector('#pool').getBoundingClientRect().bottom <= innerHeight`), 'tail cards fit');
  await delay(200);
  await capture('settings-tail', settings);
  await panel(`document.querySelector('[data-action="act-question"] input').click()`);
  await until(`window.api.getConfig().then(({enabledActions}) => enabledActions?.length === 13 &&
    !enabledActions.includes('act-question') && !enabledActions.includes('act-nod'))`, 'shared whitelist survives tab change');
  for (const name of Object.keys(tailPeaks)) {
    await panel(`document.querySelector('[data-action="${name}"] button').click()`);
    await until(`cakeMotion.snapshot().actionId === '${name}'`, `${name} panel preview`);
  }
  await panel(`document.querySelector('[data-action="act-question"] input').click();
    document.querySelector('[data-pool="click"]').click();
    document.querySelector('[data-action="act-nod"] input').click(); document.querySelector('[data-pool="idle"]').click()`);
  assert.equal(await panel(`document.querySelectorAll('.row').length`), 5);
  // capturePage may return the previous compositor frame immediately after a tab switch.
  settings.webContents.invalidate();
  await delay(200);
  assert.equal(await panel(`document.querySelector('[aria-pressed="true"]').dataset.pool`), 'idle');
  await capture('settings-idle', settings);
  settings.close();
  await until('!cakeMotion.snapshot().playId', 'preview settles');

  const sendState = (phase, busy, cue) => runner.emit('state', { ...runner.snapshot(), phase, busy, detail: 'private target' }, cue);
  const reduced = await execute(`matchMedia('(prefers-reduced-motion: reduce)').matches`);
  if (!reduced) {
    sendState('starting', true);
    await until(`cakeMotion.snapshot().source === 'dsh.start'`, 'semantic start');
    await until('!cakeMotion.snapshot().playId', 'acknowledgement settles');
    sendState('tool', true);
    await until(`cakeMotion.snapshot().source === 'dsh.tool'`, 'semantic tool');
    await execute(`void window.api.onDshPetState(state => { window.lastPetState = state; })`);
    sendState('tool', true, 'dsh.search');
    await until(`cakeMotion.snapshot().actionId === 'act-tail-radar' && ${hasInk}`, 'search replaces generic tool');
    assert.deepEqual(await execute('window.lastPetState'), { phase: 'tool', busy: true, searchCue: 'dsh.search' });
    sendState('tool', true, 'dsh.uncertain');
    await until(`cakeMotion.snapshot().actionId === 'act-question' && ${hasInk}`, 'weak result while radar is running');
    await until('!cakeMotion.snapshot().playId', 'question settles');
    sendState('thinking', true, 'dsh.search-error');
    await until(`cakeMotion.snapshot().actionId === 'act-tail-facepalm'`, 'all searches failed');
    await until('!cakeMotion.snapshot().playId', 'search error settles');
    sendState('thinking', true);
    sendState('tool', true);
    sendState('completed', true);
    await delay(100);
    assert.equal(await execute('cakeMotion.snapshot().busy && !cakeMotion.snapshot().playId'), true);
    sendState('completed', false);
    await until('!cakeMotion.snapshot().busy', 'global busy clears even with identical phase');
    runner.emit('run-finished', { phase: 'completed' });
    await until(`cakeMotion.snapshot().source === 'dsh.success'`, 'real completion celebrates');
    await until('!cakeMotion.snapshot().playId', 'celebration finishes');
    assert.ok(await execute(`window.testMotion = cakeMotion.dispatch({type:'social.poke'}); testMotion.accepted`));
    await until('pet3d.debugInfo().chainRunning && pet3d.debugInfo().exprHold && pet3d.debugInfo().motionLiftPx > 14', 'poke combines Hit, retreat and CloseEye');
    const pokeFinished = finish();
    await start('idle-curl');
    assert.equal(await pokeFinished, 'cancelled');
    await delay(2550);
    assert.ok(await execute('pet3d.debugInfo().exprHold'), 'old poke cannot clear the newer nap');
  }
  await start('idle-curl');
  await execute('cakeMotion.setGesture("drag"); cakeMotion.dragPulse()');
  assert.equal(await finish(), 'cancelled');
  assert.ok(await execute('pet3d.debugInfo().moving && !pet3d.debugInfo().exprHold'));
  await execute('window.dispatchEvent(new Event("blur"))');
  assert.equal(await execute('pet3d.debugInfo().moving'), false);
  await start('idle-curl');
  await execute(`window.setCake('cake02')`);
  assert.equal(await finish(), 'cancelled');
  await until(ready, 'replaced model');
  await start('act-tail-radar');
  await until(hasInk, 'active before mode change');
  await execute(`window.api.setPrefs({renderMode:'2d'})`);
  assert.equal(await finish(), 'cancelled');
  assert.ok(await execute(`!${visibleEffects}`));
  for (const mode of ['2d', '2d-art']) {
    await execute(`window.api.setPrefs({renderMode:'${mode}',petSize:220,petCrop:100})`);
    const directory = mode === '2d' ? '/cakes/' : '/cakes-art/';
    await until(`!pet3d.available && document.getElementById('cake').src.includes('${directory}')`, mode);
    await execute(`window.initialFloat = document.getElementById('cake').getAnimations().find(animation => animation.animationName === 'float'); true`);
    for (const name of ['act-nod', ...Object.keys(peakTimes), 'idle-sleepy-nod']) {
      await start(name);
      await start(name);
      assert.ok(await execute(`document.getElementById('cake').getAnimations().includes(window.initialFloat) &&
        document.getElementById('edgeGlow').getAnimations().some(animation => animation.animationName === 'flowGlow')`), 'float and glow remain active');
      if (peakTimes[name]) await captureMotion(name, `${mode}-`);
      assert.equal(await finish(), 'completed');
    }
    await execute(`window.setCake('cake03')`);
    await until(`document.getElementById('cake').currentSrc.endsWith('${directory}cake03.webp') && document.getElementById('cake').complete`, 'white tip image ready');
    await captureTails(mode);
    await start('act-question');
    await until(hasInk, 'question before native hide');
    pet.hide();
    await until(`cakeMotion.snapshot().hidden && initialFloat.playState === 'paused'`, 'CSS float pauses when hidden');
    assert.equal(await finish(), 'cancelled');
    assert.ok(await execute(`!${visibleEffects} && !${visibleSprite}`));
    pet.showInactive();
    await until(`!cakeMotion.snapshot().hidden && initialFloat.playState === 'running'`, 'CSS float resumes on show');
  }
  await execute(`window.api.setPrefs({renderMode:'3d',petSize:320,petCrop:0,enabledIdles:[]})`);
  await until(ready, 'return to 3D');
  await until(`getComputedStyle(document.getElementById('hint')).display === 'none'`, 'optional login hint fades');
  for (let index = 1; index <= 29; index++) {
    const cake = `cake${String(index).padStart(2, '0')}`;
    await execute(`window.setCake('${cake}')`);
    await until(ready, cake);
    await execute('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    assert.ok(await execute('pet3d.hitTest(innerWidth / 2, innerHeight / 2)'), `${cake}: hit test`);
    assert.ok(await execute(`pet3d.hasClip('Jump') && !pet3d.debugInfo().exprHold && pet3d.debugInfo().tailBound`));
    if ([1, 3, 9, 14, 19, 27, 29].includes(index)) await capture(cake);
  }
  await execute(`window.setCake('cake01')`);
  await until(ready, 'cached first model');
  const jumps = [];
  for (let round = 0; round < 8; round++) {
    await execute(`window.callbackCount = 0; pet3d.setExpression('Blink'); pet3d.play('act-hop', () => window.callbackCount++)`);
    await until('pet3d.debugInfo().motionLiftPx > 29', 'jump lift');
    const middle = await execute('pet3d.debugInfo()');
    assert.ok(middle.chainRunning && middle.procRunning);
    if (!round) await capture('airborne');
    await execute(`pet3d.setExpression('Blink')`);
    // Read pose and expression in the same frame: another blink can start between IPC calls.
    let after;
    let previousFrame = -1;
    for (let sample = 0; sample < 2; sample++) {
      await waitFor(async () => {
        after = await execute('({ callbackCount, ...pet3d.debugInfo() })');
        return after.frameCount > previousFrame && after.callbackCount === 1 &&
          after.standbyWeight === 1 && !after.exprRunning;
      }, 'standby after jump', 8000);
      assert.equal(after.eyeMaxOffset, 0, JSON.stringify(after));
      assert.equal(after.motionLiftPx, 0);
      previousFrame = after.frameCount;
    }
    assert.equal(after.retiringCount, 0, 'outgoing landing released');
    jumps.push({ lift: middle.motionLiftPx, offset: after.eyeMaxOffset });
  }
  for (const [name, milliseconds] of [['act-nod', 320], ['idle-sleepy-nod', 1500]]) {
    await start(name);
    await delay(milliseconds);
    await capture(name);
    assert.equal(await finish(), 'completed');
  }
  await execute(`window.api.setPrefs({petSize:220})`);
  await until('pet3d.debugInfo().petSize === 220 && Math.abs(innerWidth - 220) <= 2', 'small 3D preset');
  await capture('small-rest');
  for (const name of Object.keys(peakTimes)) {
    await start(name);
    await captureMotion(name);
    assert.equal(await finish(), 'completed');
  }
  await execute(`window.setCake('cake03')`);
  await until(ready, 'white tip 3D model ready');
  await execute(`window.api.setPrefs({petCrop:100,viewYaw:0,viewPitch:0})`);
  await delay(350);
  await captureTails('3d');
  await execute(`window.api.setPrefs({petSize:320,petCrop:100,viewYaw:1.45,viewPitch:0})`);
  await delay(350);
  const bounds = pet.getContentBounds();
  await start('act-lean');
  await delay(680);
  await capture('tight-side');
  assert.deepEqual(pet.getContentBounds(), bounds);
  await start('act-tail-sweep');
  await until('pet3d.debugInfo().progress >= .7', 'second sweep');
  await capture('tight-side-sweep');
  assert.deepEqual(pet.getContentBounds(), bounds);
  await start('idle-curl');
  assert.ok(await execute(`!${visibleEffects}`));
  pet.hide();
  await until('cakeMotion.snapshot().hidden', 'native hide');
  assert.equal(await finish(), 'cancelled');
  const hidden = await execute('cakeMotion.snapshot().hidden');
  const frameCount = await execute('pet3d.debugInfo().frameCount');
  await delay(220);
  const hiddenFrames = await execute('pet3d.debugInfo().frameCount') - frameCount;
  assert.deepEqual({hidden, hiddenFrames}, {hidden:true, hiddenFrames:0});
  assert.equal(await execute(`cakeMotion.dispatch({type:'preview', id:'act-nod'}).reason`), 'hidden');
  pet.showInactive();
  await until(`!cakeMotion.snapshot().hidden && pet3d.debugInfo().frameCount > ${frameCount}`, 'native show resumes rendering');
  assert.ok(await execute('!cakeMotion.snapshot().playId && !pet3d.debugInfo().exprHold'));
  await start('act-nod');
  assert.equal(await finish(), 'completed');
  assert.deepEqual(errors, []);
  return { glRenderer: initial.glRenderer, repaired: initial.repairedPositions, reduced, skins: 29, jumps, hiddenFrames, margins };
};
