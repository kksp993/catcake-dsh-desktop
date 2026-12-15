'use strict';

// Run with node test/verify-memory-ui.cjs. Never sends a turn to a model.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

if (!process.versions.electron) {
  const executable = require('../catcake/desktop/node_modules/electron');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-memory-ui-'));
  const environment = { ...process.env, CATCAKE_TEST_PROFILE: profile, DSH_DESKTOP_NODE: process.execPath };
  delete environment.ELECTRON_RUN_AS_NODE;
  try {
    const result = spawnSync(executable, [__filename, '--chat'], { env: environment, timeout: 45000, stdio: 'inherit' });
    if (result.error) throw result.error;
    assert.equal(result.status, 0);
    assert.ok(fs.existsSync(path.join(profile, 'passed')));
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
} else {
  const { app, BrowserWindow } = require('electron');
  assert.ok(process.env.CATCAKE_TEST_PROFILE);
  require('../catcake/desktop/dsh-desktop.cjs');
  runAcceptance().catch(error => { console.error(error); app.exit(1); });

  async function runAcceptance() {
    await app.whenReady();
    let chat;
    for (let attempt = 0; attempt < 150; attempt++) {
      chat = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/dsh-chat.html'));
      if (chat && !chat.webContents.isLoading()) break;
      await delay(100);
    }
    assert.ok(chat);
    const evaluate = source => chat.webContents.executeJavaScript(source);
    async function waitFor(condition) {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await evaluate(condition)) return;
        await delay(40);
      }
      throw new Error(`${condition}: ${await evaluate('document.getElementById("memoryError").textContent')}`);
    }
    await waitFor('document.querySelector("#memoryBar input:checked")?.value === "write"');
    await evaluate('document.getElementById("manageMemory").click()');
    await waitFor('document.getElementById("memoryDialog").open && !document.getElementById("saveMemory").disabled');
    await evaluate('document.getElementById("memoryText").value="UI fixture"; document.getElementById("memoryForm").requestSubmit()');
    await waitFor('document.getElementById("memoryItems").textContent.includes("UI fixture")');
    await evaluate('document.getElementById("closeMemory").click()');
    for (const mode of ['read', 'off', 'write']) {
      await evaluate(`document.querySelector('#memoryBar input[value="${mode}"]').click()`);
      await waitFor(`document.getElementById('memoryPanel').dataset.mode === '${mode}' && !document.getElementById('memoryBar').disabled`);
      assert.equal(await evaluate('window.dshChat.snapshot().then(state => state.memoryMode)'), mode);
      assert.equal(await evaluate('document.getElementById("manageMemory").disabled'), mode === 'off');
      if (mode === 'read') {
        await evaluate('document.getElementById("manageMemory").click()');
        await waitFor('document.getElementById("memoryItems").textContent.includes("UI fixture")');
        assert.equal(await evaluate('document.getElementById("memoryForm").hidden && !document.querySelector("#memoryItems button")'), true);
        await evaluate('document.getElementById("closeMemory").click()');
      }
    }
    fs.writeFileSync(path.join(process.env.CATCAKE_TEST_PROFILE, 'passed'), 'ok');
    console.log('MEMORY_UI_PASSED');
    app.exit(0);
  }
}
