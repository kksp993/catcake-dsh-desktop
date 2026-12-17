import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { apply as applyWindows } from '@deepseek-ai/dsh-cua-windows';

export { name, inject, Config } from '@deepseek-ai/dsh-cua-windows';

// Bind helperPath after DSH resolves all preferences. In particular an existing
// blockSystemInput overlay replaces the entire config, not individual fields.
const require = createRequire(import.meta.url);
function resolveBatchedHelper() {
  if (process.platform !== 'win32' || process.arch !== 'x64' || process.env.CATCAKE_CUA_BATCH_READS === '0') return;
  try {
    const manifest = require.resolve('catcake-uia-win32-x64/package.json');
    if (require(manifest).version !== require('@deepseek-ai/dsh-cua-windows/package.json').version) return;
    const directory = join(dirname(manifest), 'bin');
    const required = ['dsh-cua-windows.exe', 'dsh-cua-windows.exe.config', 'CuaProtocol.dll', 'System.Text.Json.dll'];
    if (required.every(filename => existsSync(join(directory, filename)))) return join(directory, 'dsh-cua-windows.exe');
  } catch {
    // The optional package is not needed to run the stock Windows provider.
  }
}

export function apply(context, config) {
  const helperPath = resolveBatchedHelper();
  return applyWindows(context, helperPath ? { ...config, helperPath } : config);
}
