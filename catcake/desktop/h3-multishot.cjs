'use strict';

const { createHash, randomUUID } = require('node:crypto');
const files = require('node:fs');
const path = require('node:path');
const { validateDuration } = require('./h3-duration.cjs');

// Only these modules are needed for a local text-to-video take. Never load the
// upstream package initializers (remote encoder, file pickers, unrelated patches).
const multishotSources = {
  'h3_multishot_utils.py': '4a6c6155ab7a0855951bf82e8cca41b46f5c3f7c2b9ce4b04a130dc9f2ad9d1a',
  'h3_extend.py': '3c2b237b5a28175870508d584ca99b1fc35b81c8d76d62254e491f0d31a7ec4b',
  'h3_stream_master.py': 'ee58a1260ba7b0b1952d22da48f66207644de040e9b97b433de8d2ffa166c6d3',
};
const motionSources = {
  'nodes.py': 'bef502a89ee4f08e6472292d1a6daad390456a49e98bf7ccf0efed37f9b3f109',
  'clip_record.py': '3d868a0105c2182b4b75872e2d23e2247626257e9553065a6b67a1fe0aba960a',
  'layout_contract.py': 'e6c2ee786afe67674b090b5eba7cb78117d18c5e929114718dcc18c23f88850b',
  'level_match.py': '2067ba0dd0027b86372b0a610ecbb23fe3bece622bc014f833d9174fff783a0e',
};

function readMultishotSources(root) {
  const sources = new Map();
  function readVerified(directory, manifest) {
    for (const [filename, expected] of Object.entries(manifest)) {
      const source = files.readFileSync(path.join(root, directory, filename));
      if (createHash('sha256').update(source).digest('hex') !== expected) {
        throw new Error(`H3 Multishot 文件与已验证版本不一致：${filename}`);
      }
      sources.set(filename, source);
    }
  }
  readVerified('multishot-0a7c4f2/nodes/ComfyUI-H3-Multishot', multishotSources);
  readVerified('motion-a3dccea', motionSources);
  sources.set('__init__.py', files.readFileSync(path.join(__dirname, 'h3-take.py')));
  return sources;
}

function stageMultishot(scratch, sources) {
  const packageName = `catcake_h3_${randomUUID().replaceAll('-', '')}`;
  const directory = path.join(scratch, 'nodes', packageName);
  files.mkdirSync(directory, { recursive: true });
  for (const [filename, source] of sources) files.writeFileSync(path.join(directory, filename), source, { flag: 'wx' });
  const config = path.join(scratch, 'paths.yaml');
  files.writeFileSync(config, 'catcake:\n  custom_nodes: nodes\n', { flag: 'wx' });
  return ['--extra-model-paths-config', config, '--whitelist-custom-nodes', packageName];
}

function planTake(durationSeconds, continuity = 'motion') {
  validateDuration(durationSeconds);
  if (!['motion', 'identity'].includes(continuity)) throw new Error('未知 H3 连续模式');
  const identity = continuity === 'identity';
  const windowFrames = 141;
  const overlap = identity ? 22 : 1;
  const outputFrames = durationSeconds * 24;
  const windows = Math.max(1, Math.ceil((outputFrames - overlap) / (windowFrames - overlap)));
  const generatedFrames = windows * windowFrames;
  return { durationSeconds, outputFrames, windows, windowFrames, generatedFrames, overlap, identity };
}

function buildTakeWorkflow(template, { prompt, sound, durationSeconds, seed, continuity }, width, height) {
  const timing = planTake(durationSeconds, continuity);
  const { windows, windowFrames, overlap, identity } = timing;
  const scenes = prompt.split(/^\s*---\s*$/m).map(scene => scene.trim()).filter(Boolean);
  if (!scenes.length || scenes.length > windows) throw new Error(`请提供 1 至 ${windows} 段 H3 分镜`);
  const prompts = Array.from({ length: windows }, (_, index) => {
    const scene = scenes[Math.floor(index * scenes.length / windows)];
    return `integrated_multimodal_description: [Shot 1] ${scene}\n\noverall_soundscape: ${sound || 'Natural ambient sound'}\n\nnon_diegetic_music: N/A`;
  });
  const workflow = {
    1: { class_type: 'UNETLoader', inputs: { weight_dtype: 'default', unet_name: identity
      ? 'minimax_h3_ref2va_pruned_w6a8.safetensors' : 'minimax_h3_fl2va_pruned_w6a8.safetensors' } },
    2: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], strength_model: 1, lora_name: identity
      ? 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors' : 'minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors' } },
    3: template[3], 4: template[4], 5: template[5],
    6: { class_type: 'H3ExtendTake', inputs: {
      take_seconds: durationSeconds, window: String(windowFrames), width, height, fps: 24, pin_frames: overlap,
    } },
    7: { class_type: 'H3MultishotMemorySampler', inputs: {
      model: ['2', 0], clip: ['3', 0], video_vae: ['4', 0], audio_vae: ['5', 0],
      width, height, seed, steps: 4, seed_per_shot: true, script: JSON.stringify({ prompts }),
      shot_count: ['6', 0], frames_per_shot: ['6', 1], memory_frames: 0, anchor_frames: 0,
      continuity: identity ? 'context_pin' : 'first_frame', self_anchor_voice: identity,
      low_ram_master: true, sampler_name: 'res_multistep', scheduler: 'simple',
    } },
    15: { class_type: 'CatCakeH3Output', inputs: { master: ['7', 6], shots: ['7', 2] } },
  };
  return { workflow, ...timing };
}

module.exports = { planTake, buildTakeWorkflow, readMultishotSources, stageMultishot };
