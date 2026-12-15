'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const runExecutable = promisify(execFile);
const frameRate = 24;
const durationSchema = {
  type: 'integer', minimum: 5, maximum: 300, default: 5,
  description: '成片总秒数。超过 15 秒自动分段连续生成，一分钟传 60，五分钟传 300。',
};

function validateDuration(seconds) {
  if (!Number.isInteger(seconds) || seconds < durationSchema.minimum || seconds > durationSchema.maximum) {
    throw new Error('本地 H3 仅支持 5 至 300 整秒，请重新指定时长。');
  }
  return seconds;
}

// Only an unambiguous duration in the user's own turn overrides model arguments.
function parseAmount(value) {
  if (/^\d/.test(value)) return Number(value);
  const digits = '零一二三四五六七八九';
  const normalized = value.replaceAll('两', '二');
  const tens = normalized.split('十');
  if (tens.length === 1) return digits.indexOf(normalized);
  return (tens[0] ? digits.indexOf(tens[0]) : 1) * 10 + digits.indexOf(tens[1]);
}

function readRequestedDuration(text) {
  const normalized = text.normalize('NFKC').replaceAll('半分钟', '30秒');
  const durationPattern = /(?<![\d.零一二两三四五六七八九十百])(\d+(?:\.\d+)?|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*(分钟?|min(?:ute)?s?\b|秒钟?|s(?:ec(?:ond)?s?)?\b)/gi;
  const matches = [...normalized.matchAll(durationPattern)].filter(match => {
    const prefix = normalized.slice(0, match.index);
    return !/(?:第|开始后|前|最后|每|后|[-~]|\d\s*(?:至|到))\s*$/.test(prefix);
  });
  if (matches.length === 2 && /^(分|m)/i.test(matches[0][2]) && /^(秒|s)/i.test(matches[1][2])
    && normalized.slice(matches[0].index + matches[0][0].length, matches[1].index).trim() === '') {
    return parseAmount(matches[0][1]) * 60 + parseAmount(matches[1][1]);
  }
  if (matches.length !== 1) return undefined;
  const [match] = matches;
  return parseAmount(match[1]) * (/^(分|m)/i.test(match[2]) ? 60 : 1);
}

function configureVideoDuration(workflow, durationSeconds = durationSchema.default) {
  const outputFrames = validateDuration(durationSeconds) * frameRate;
  if (durationSeconds > 15) throw new Error('单段 H3 仅支持 5 至 15 秒，长视频请使用 Multishot');
  const generatedFrames = 5 + 17 * Math.ceil((outputFrames - 5) / 17);
  if (workflow['14']?.class_type !== 'CreateVideo' || workflow['16'] || workflow['17']) {
    throw new Error('H3 模板缺少 CreateVideo 或裁剪节点编号冲突');
  }
  workflow['6'].inputs.length = generatedFrames;
  const output = workflow['14'].inputs;
  workflow['16'] = { class_type: 'ImageFromBatch', inputs: { image: output.images, batch_index: 0, length: outputFrames } };
  workflow['17'] = { class_type: 'TrimAudioDuration', inputs: { audio: output.audio, start_index: 0, duration: durationSeconds } };
  Object.assign(output, { fps: frameRate, images: ['16', 0], audio: ['17', 0] });
  return { durationSeconds, generatedFrames, outputFrames };
}

async function assertVideoProbeAvailable(signal) {
  try {
    await runExecutable('ffprobe.exe', ['-version'], { signal, windowsHide: true, timeout: 5000 });
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error('无法启动 ffprobe.exe 校验成片时长，请检查 FFmpeg 的 PATH 配置。', { cause: error });
  }
}

async function verifyVideoDuration(filename, durationSeconds, signal) {
  const { stdout } = await runExecutable('ffprobe.exe', [
    '-v', 'error', '-show_entries', 'stream=codec_type,nb_frames,duration:format=duration', '-of', 'json', filename,
  ], { signal, windowsHide: true, timeout: 10000 });
  const media = JSON.parse(stdout);
  const video = media.streams.find(stream => stream.codec_type === 'video');
  const audio = media.streams.find(stream => stream.codec_type === 'audio');
  const matchesDuration = seconds => Math.abs(Number(seconds) - durationSeconds) <= 1 / frameRate;
  if (Number(video?.nb_frames) !== durationSeconds * frameRate || !matchesDuration(video?.duration)
    || !matchesDuration(audio?.duration) || !matchesDuration(media.format?.duration)) {
    throw new Error(`H3 成片时长校验失败：目标 ${durationSeconds} 秒，实际 ${media.format?.duration ?? '未知'} 秒`);
  }
  return Number(video.duration);
}

module.exports = {
  durationSchema, validateDuration, readRequestedDuration, configureVideoDuration,
  assertVideoProbeAvailable, verifyVideoDuration,
};
