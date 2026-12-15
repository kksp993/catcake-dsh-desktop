'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function quoteWindowsArgument(value) {
  // Double backslashes before an embedded quote or the closing quote.
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
}

function spawnOwnedProcess(executable, argumentsList, options) {
  if (process.platform !== 'win32') return spawn(executable, argumentsList, options);
  return spawn(powershell, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(__dirname, 'windows-job.ps1'), '-OwnerProcessId', String(process.pid),
  ], {
    ...options,
    env: {
      ...(options.env ?? process.env),
      CATCAKE_JOB_COMMAND_LINE: [executable, ...argumentsList].map(quoteWindowsArgument).join(' '),
    },
  });
}

function stopOwnedProcess(child) {
  // The supervisor owns the only job handle. Killing it closes that handle,
  // terminating every job member even if the immediate child already exited.
  if (child?.pid && child.exitCode === null && child.signalCode === null && !child.killed && !child.kill()) {
    if (child.exitCode === null && child.signalCode === null) {
      throw new Error(`Could not stop managed process ${child.pid}.`);
    }
  }
}

module.exports = { powershell, spawnOwnedProcess, stopOwnedProcess };
