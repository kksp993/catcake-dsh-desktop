'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const files = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { TulpaInstaller } = require('../catcake/desktop/dsh-tulpa-installer.cjs');

const archive = Buffer.from('inert test archive');
const launcher = 'plain text, not executable';
const digest = content => createHash('sha256').update(content).digest('hex');

async function writeFixturePackage(directory) {
  const unpacked = path.join(directory, 'Tulpa');
  await files.mkdir(unpacked);
  await files.writeFile(path.join(unpacked, 'Tulpa.exe'), launcher);
  await files.writeFile(path.join(unpacked, 'build-manifest.json'), JSON.stringify({
    product: 'Tulpa', edition: 'mcp', version: 'fixture', platform: 'windows-x64',
    file_sha256: { 'Tulpa.exe': digest(launcher) },
  }));
}

async function createFixture(context) {
  const root = await files.mkdtemp(path.join(tmpdir(), 'catcake tulpa '));
  context.after(() => files.rm(root, { force: true, recursive: true, maxRetries: 5 }));
  const downloads = [];
  const launches = [];
  const confirmations = [];
  const settings = {
    baseDirectory: path.join(root, 'destination'), supported: true,
    release: { version: 'fixture', size: archive.length, sha256: digest(archive) },
    confirm: async action => { confirmations.push(action); return true; },
    fetchRequest: async (address, options) => {
      downloads.push({ address, options });
      if (downloads.length === 1) return Response.redirect('https://release-assets.githubusercontent.com/fixture');
      return new Response(archive);
    },
    extract: writeFixturePackage,
    openPath: async filename => { launches.push(filename); return ''; },
  };
  return { root, settings, downloads, launches, confirmations };
}

async function finishAction(installer, action) {
  await installer.perform(action);
  await installer.pending;
  return installer.perform('status');
}

test('Tulpa setup requires confirmation, merges concurrent installs and never implicitly launches', async context => {
  const { settings, downloads, launches, confirmations } = await createFixture(context);
  const denied = new TulpaInstaller({ ...settings, confirm: async () => false });
  await assert.rejects(denied.perform({ action: 'install', url: 'https://example.org' }));
  assert.equal((await finishAction(denied, 'install')).phase, 'absent');
  assert.equal(downloads.length, 0);
  const installer = new TulpaInstaller(settings);
  await Promise.all([installer.perform('install'), installer.perform('install'), installer.perform('open')]);
  await installer.pending;
  assert.equal((await installer.status()).phase, 'installed');
  assert.deepEqual(confirmations, ['install']);
  assert.deepEqual(launches, []);
  assert.equal(downloads.length, 2);
  assert.match(downloads[0].address, /^https:\/\/github\.com\/fumingyang2004\/Tulpa\/releases\/download\/v0\.5\.7\//);
  assert.ok(downloads.every(({ options }) => options.redirect === 'manual' && !options.headers));
  assert.deepEqual(await files.readdir(settings.baseDirectory), ['Tulpa']);

  const restarted = new TulpaInstaller(settings);
  await finishAction(restarted, 'install');
  await finishAction(restarted, 'open');
  assert.deepEqual(confirmations, ['install', 'open']);
  const executable = path.join(settings.baseDirectory, 'Tulpa', 'Tulpa.exe');
  assert.deepEqual(launches, [executable]);
  await files.writeFile(executable, 'changed');
  assert.equal((await finishAction(restarted, 'open')).phase, 'conflict');
  await finishAction(restarted, 'install');
  assert.equal(launches.length, 1);
  assert.equal(await files.readFile(executable, 'utf8'), 'changed');
});

test('Tulpa setup rejects untrusted redirects, size mismatches and digest mismatches before extraction', async context => {
  const { settings } = await createFixture(context);
  let extractions = 0;
  for (const response of [
    Response.redirect('https://release-assets.githubusercontent.com.example.org/test'),
    Response.redirect('http://release-assets.githubusercontent.com/test'),
    new Response(archive, { headers: { 'content-length': '200' } }),
    new Response(Buffer.alloc(archive.length + 1)),
    new Response(Buffer.alloc(archive.length)),
  ]) {
    let requests = 0;
    const installer = new TulpaInstaller({ ...settings,
      fetchRequest: async () => { requests += 1; return response; },
      extract: async () => { extractions += 1; },
    });
    const result = await finishAction(installer, 'install');
    assert.equal(requests, 1);
    assert.equal(result.phase, 'absent');
    assert.ok(result.message);
    assert.deepEqual(await files.readdir(settings.baseDirectory), []);
  }
  assert.equal(extractions, 0);
});

test('cancelling a pending download cleans up the stage and allows a clean retry', { timeout: 5000 }, async context => {
  const { settings } = await createFixture(context);
  const started = Promise.withResolvers();
  const installer = new TulpaInstaller({ ...settings, fetchRequest: async (address, { signal }) => {
    started.resolve();
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  } });
  await installer.perform('install');
  await started.promise;
  assert.equal((await installer.status()).phase, 'downloading');
  assert.equal((await installer.perform('cancel')).phase, 'absent');
  assert.deepEqual(await files.readdir(settings.baseDirectory), []);
  installer.fetchRequest = settings.fetchRequest;
  assert.equal((await finishAction(installer, 'install')).phase, 'installed');
});

test('unsupported platforms, incomplete packages and preexisting data cannot be installed over or opened', async context => {
  const { settings, downloads, launches } = await createFixture(context);
  const unsupported = new TulpaInstaller({ ...settings, supported: false });
  assert.equal((await finishAction(unsupported, 'install')).phase, 'unsupported');
  assert.equal(downloads.length, 0);
  const installer = new TulpaInstaller({ ...settings, extract: async directory => {
    await writeFixturePackage(directory);
    await files.writeFile(path.join(directory, 'Tulpa', 'Tulpa.exe'), 'truncated');
  } });
  assert.equal((await finishAction(installer, 'install')).phase, 'absent');
  assert.deepEqual(await files.readdir(settings.baseDirectory), []);
  await writeFixturePackage(settings.baseDirectory);
  assert.equal((await finishAction(installer, 'install')).phase, 'conflict');
  assert.equal((await finishAction(installer, 'open')).phase, 'conflict');
  assert.deepEqual(launches, []);
});

test('native Windows ZIP extraction works in a path containing spaces without starting any program from the ZIP',
  { skip: process.platform !== 'win32' }, async context => {
    const { root, settings, launches } = await createFixture(context);
    await writeFixturePackage(root);
    const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
    execFileSync(tar, ['-a', '-cf', 'sample.zip', 'Tulpa'], { cwd: root, windowsHide: true });
    const zipped = await files.readFile(path.join(root, 'sample.zip'));
    const installer = new TulpaInstaller({ ...settings, extract: undefined,
      release: { ...settings.release, size: zipped.length, sha256: digest(zipped) },
      fetchRequest: async () => new Response(zipped),
    });
    const result = await finishAction(installer, 'install');
    assert.equal(result.phase, 'installed', result.message);
    assert.deepEqual(launches, []);
    assert.equal(await files.readFile(path.join(settings.baseDirectory, 'Tulpa', 'Tulpa.exe'), 'utf8'), launcher);
  });
