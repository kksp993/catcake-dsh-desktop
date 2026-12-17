'use strict';

// Maintainer build only. The working checkout and the npm provider stay intact.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const files = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { path7z } = require('7zip-bin-full');

const version = '0.3.0-rc.3';
const commit = '181d6850adc0aee018af2e4d66def7f42f23e3be';
const packageName = 'catcake-uia-win32-x64';
const expectedLocks = {
  entry: '2fd343ce038aa05bab0b34ad7aafbffe9c1450c6b162adc7b67059bd5eb0acb3',
  protocol: '8b8276143c502429e9fb298e345d7a75ad45dd40650a8d565aef9daa71bfa9cd',
};

function build(sourceDirectory, dotnet, scratch) {
  const git = (...args) => execFileSync('git', ['-C', sourceDirectory, ...args], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
  });
  if (git('rev-parse', 'HEAD').trim() !== commit || require('@deepseek-ai/dsh-cua-windows/package.json').version !== version) {
    throw new Error(`Expected DSH ${version} at ${commit}`);
  }
  const archive = path.join(scratch, 'source.zip');
  git('archive', '--format=zip', `--output=${archive}`, commit, 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'packages/computer-use/cua-windows/native');
  execFileSync(path7z, ['x', archive, `-o${scratch}`, '-y'], { windowsHide: true });
  const native = path.join(scratch, 'packages/computer-use/cua-windows/native');
  const staging = path.join(scratch, 'package');
  const project = path.join(native, 'entry/CuaWindows.csproj');
  const properties = [`-p:CustomAfterMicrosoftCommonTargets=${path.join(__dirname, 'cua-uia.targets')}`,
    // Do not embed the builder's absolute PDB path in the helper or its protocol assembly.
    '-p:DebugType=None', '-p:DebugSymbols=false',
    '-p:NuGetLockFilePath=obj/catcake.lock.json', '-p:EnableWindowsTargeting=true', '-v:quiet'];
  const run = (...args) => execFileSync(dotnet, args, { cwd: scratch, stdio: 'inherit', windowsHide: true,
    env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false' } });
  run('restore', project, '--source', 'https://api.nuget.org/v3/index.json', ...properties);
  for (const [name, expected] of Object.entries(expectedLocks)) {
    const lock = files.readFileSync(path.join(native, name, 'obj/catcake.lock.json'));
    if (createHash('sha256').update(lock).digest('hex') !== expected) throw new Error(`Unexpected ${name} dependency graph`);
  }
  run('publish', project, '--no-restore', '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true',
    '--output', path.join(staging, 'bin'), ...properties);
  for (const filename of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) files.copyFileSync(path.join(scratch, filename), path.join(staging, filename));
  const manifest = { name: packageName, version, private: true, os: ['win32'], cpu: ['x64'], upstreamCommit: commit,
    description: 'CatCake build of DSH Windows CUA with batched Chromium document navigation',
    files: ['bin/dsh-cua-windows.exe', 'bin/dsh-cua-windows.exe.config', 'bin/**/*.dll', 'THIRD_PARTY_NOTICES.md'] };
  files.writeFileSync(path.join(staging, 'package.json'), JSON.stringify(manifest, null, 2));
  const [packed] = JSON.parse(execFileSync(process.execPath, [process.env.npm_execpath, 'pack', staging,
    '--json', '--offline', '--ignore-scripts', '--pack-destination', __dirname], { cwd: __dirname, encoding: 'utf8' }));
  console.log(`Packed ${packed.filename} (${packed.size} bytes) ${packed.integrity}`);
}

if (!process.env.npm_execpath || !process.argv[2] || process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('Windows x64: npm run build:uia -- <DSH source directory> [absolute path to dotnet.exe]');
}
const scratch = files.mkdtempSync(path.join(tmpdir(), 'catcake-uia-'));
try {
  build(path.resolve(process.argv[2]), process.argv[3] ? path.resolve(process.argv[3]) : 'dotnet', scratch);
} finally {
  files.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
