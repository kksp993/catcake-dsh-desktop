'use strict';

const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { QqInputError } = require('./dsh-qq-input.cjs');

const executeFile = promisify(execFile);
const fingerprint = /^[A-F0-9]{64}$/;
const windowErrors = new Map([
  ['NO_WINDOW', '请登录电脑版 QQ，展开主窗口并保持在「消息」页，然后重试。'],
  ['MULTIPLE_WINDOWS', '有多个 QQ 主窗口，请只保留要授权的窗口可见。'],
  ['NOT_READY', '没有读到最近会话。请在 QQ 切到「消息」页，等列表出现后重试。'],
  ['CHANGED', 'QQ 窗口或会话已变化，请重新授权并选择。'],
  ['AMBIGUOUS', '有同名会话，无法确认是哪一个，本次未读取。'],
  ['NO_TEXT', '这个会话当前没有可读文字。图片、语音和文件不会被读取。'],
  ['INACTIVE', '无法核对选中的会话。请在 QQ 打开它，再刷新列表。'],
]);

async function runWindowReader(signal, argumentsList) {
  if (process.platform !== 'win32') throw new QqInputError('窗口授权仅支持 Windows 电脑版 QQ。');
  const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const resources = __dirname.includes('.asar' + path.sep) ? process.resourcesPath : __dirname;
  const reader = path.join(resources, 'dsh-qq-window.ps1');
  let result;
  try {
    const { stdout } = await executeFile(executable, ['-NoProfile', '-NonInteractive', '-File', reader, ...argumentsList], {
      signal, windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024,
    });
    result = JSON.parse(stdout);
  } catch {
    // Both child process errors and JSON parse errors can include private output.
    throw new QqInputError('无法读取 QQ 窗口。请确认 QQ 主窗口已展开并重试。');
  }
  signal.throwIfAborted();
  if (result?.error || !fingerprint.test(result?.session)) {
    throw new QqInputError(windowErrors.get(result?.error) || '未能识别这个版本的 QQ 窗口，已停止读取。');
  }
  return result;
}

async function listRecentChats(signal) {
  const { session, entries } = await runWindowReader(signal, []);
  if (!Array.isArray(entries) || !entries.length || entries.length > 500
      || new Set(entries.map(entry => entry.key)).size !== entries.length
      || entries.filter(entry => entry.active).length > 1) throw new QqInputError('无法识别最近会话列表，请刷新。');
  const choices = entries.map(({ key, name, active }) => {
    if (!fingerprint.test(key) || typeof name !== 'string' || typeof active !== 'boolean') throw new QqInputError('会话标识无效。');
    const label = name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 120);
    if (!label) throw new QqInputError('会话名称无法显示。');
    return { key, label, active };
  });
  const labels = choices.map(choice => choice.label.normalize('NFKC').toLowerCase());
  for (const [index, choice] of choices.entries()) {
    choice.ambiguous = labels.indexOf(labels[index]) !== labels.lastIndexOf(labels[index]);
  }
  return { session, choices, verifiedAt: Date.now() };
}

async function readWindowChat(directory, key, signal) {
  const choice = directory.choices.find(entry => entry.key === key);
  if (!choice || choice.ambiguous) throw new QqInputError('请选择列表中可唯一识别的会话。');
  const argumentsList = ['-SessionKey', directory.session, '-RowKey', choice.key];
  if (!choice.active) argumentsList.push('-OpenRow');
  const result = await runWindowReader(signal, argumentsList);
  if (result.session !== directory.session || result.key !== choice.key || !Array.isArray(result.messages)
      || !result.messages.length || result.messages.length > 30
      || result.messages.some(text => typeof text !== 'string' || !text.trim() || text.length > 4000)) {
    throw new QqInputError('QQ 会话已变化或没有可读文字，未接收本次消息。');
  }
  return { key, label: choice.label, messages: result.messages, pulledAt: Date.now() };
}

module.exports = { listRecentChats, readWindowChat };
