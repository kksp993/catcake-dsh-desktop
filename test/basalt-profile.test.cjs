'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  compileDshOverlayEntries, createDefaultProvidersConfig, getActiveSelection,
} = require('../catcake/desktop/model-providers.cjs');
const { buildManagedTarget } = require('../catcake/desktop/model-service.cjs');

test('selecting a second Basalt pack keeps the original model and alias intact', (context) => {
  const harnessDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-basalt-'));
  context.after(() => fs.rmSync(harnessDirectory, { recursive: true, force: true }));
  const directories = { harnessDirectory, dataDirectory: path.join(harnessDirectory, 'desktop') };
  const templatePath = path.join(harnessDirectory, 'basalt-config.json');
  const template = { models: [{ alias: 'qwen4-local', model: 'models/original.basalt', kv: 'int8' }] };
  fs.writeFileSync(templatePath, JSON.stringify(template));
  fs.writeFileSync(path.join(harnessDirectory, 'Start-Engine.ps1'), '');
  fs.mkdirSync(path.join(harnessDirectory, 'models'));
  const config = createDefaultProvidersConfig();
  const defaultTarget = buildManagedTarget(getActiveSelection(config), directories);
  const alternate = {
    ...config.providers[0].models[0],
    id: 'qwen4-uncensored', apiModel: 'qwen4-uncensored', defaultOn: false,
    localRuntime: { engine: 'basalt', modelFile: 'alternate.basalt' },
  };
  config.providers[0].models.push(alternate);
  config.activeModelId = alternate.id;
  const overlay = compileDshOverlayEntries(config);
  const policies = overlay.find((entry) => entry.id === 'compaction-basic').config.modelPolicies;
  assert.equal(policies.find((policy) => policy.model === 'qwen4-local').summarizationModel, alternate.apiModel);
  assert.equal(policies.find((policy) => policy.model === alternate.apiModel).summarizationModel, undefined);
  const target = buildManagedTarget(getActiveSelection(config), directories);
  assert.notEqual(target.key, defaultTarget.key);
  assert.throws(() => target.prepareLaunch(), { code: 'ENOENT' });
  const modelPath = path.join(harnessDirectory, 'models', alternate.localRuntime.modelFile);
  fs.writeFileSync(modelPath, '');
  const { args } = target.prepareLaunch();
  const profilePath = args[args.indexOf('-ConfigPath') + 1];
  const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  assert.deepEqual(profile.models, [{ alias: alternate.apiModel, model: modelPath, kv: 'int8' }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(templatePath, 'utf8')), template);
  assert.equal(defaultTarget.prepareLaunch().args.includes('-ConfigPath'), false);
  alternate.localRuntime.modelFile = '../other.basalt';
  assert.throws(() => buildManagedTarget(getActiveSelection(config), directories).prepareLaunch(), /models/);
});
