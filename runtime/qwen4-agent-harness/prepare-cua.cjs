'use strict';

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const files = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const version = '0.3.0-rc.3';
const commit = '181d6850adc0aee018af2e4d66def7f42f23e3be';
const installerSha512 = 'opX24EjsIhQxqQ1itNY2ICHNgUv4G1HCIW4IghYnkUYDsqrClusLOLfJeFDLTR2t7r0Gj8QrEhuNiUVScV0WkA==';
const npmDirectory = path.join(__dirname, 'node_modules', '@deepseek-ai');
const packageName = 'catcake-cua-win32-x64';
const animations = 'dsh-cua-animations';
const cast = 'dsh-app-cast';
const binaries = path.join('native', 'bin', 'win32-x64');
const desktopNative = path.join('lib', 'native', 'win32-x64');
const desktopFiles = [
  'frame-forwarding.json', 'frame-forwarding.node',
  'shared-texture-hop.node', 'shared-texture-ingress.node',
];

async function verifyInputs(installer, sourceDirectory) {
  const hash = createHash('sha512');
  for await (const chunk of files.createReadStream(installer)) hash.update(chunk);
  if (hash.digest('base64') !== installerSha512) throw new Error('DSH installer SHA-512 mismatch');

  const git = (...args) => execFileSync('git', ['-C', sourceDirectory, ...args], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
  }).trim();
  if (git('rev-parse', 'HEAD') !== commit || git('rev-parse', '--show-prefix')) {
    throw new Error(`Expected the DSH source root at ${commit}`);
  }
  if (git('status', '--porcelain', '--untracked-files=no', '--ignore-submodules=untracked')) {
    throw new Error('DSH source contains tracked changes');
  }
  for (const name of ['dsh', 'dsh-app-boot', 'dsh-cua', 'dsh-frame-forwarding', 'dsh-shared-texture', animations, cast]) {
    const manifest = JSON.parse(files.readFileSync(path.join(npmDirectory, name, 'package.json'), 'utf8'));
    if (manifest.name !== `@deepseek-ai/${name}` || manifest.version !== version) {
      throw new Error(`Expected @deepseek-ai/${name}@${version}`);
    }
  }
}

function copyFile(source, target) {
  const info = files.lstatSync(source);
  if (!info.isFile() || !info.size) throw new Error(`Invalid build input: ${source}`);
  files.mkdirSync(path.dirname(target), { recursive: true });
  files.copyFileSync(source, target, files.constants.COPYFILE_EXCL);
}

function copyMatching(source, target, pattern) {
  const names = files.readdirSync(source).filter(name => pattern.test(name));
  if (!names.length) throw new Error(`Missing runtime files in ${source}`);
  for (const name of names) copyFile(path.join(source, name), path.join(target, name));
}

function stagePackage(name, staging) {
  const source = path.join(npmDirectory, name);
  const target = path.join(staging, name);
  copyFile(path.join(source, 'package.json'), path.join(target, 'package.json'));
  copyFile(path.join(source, 'lib/index.js'), path.join(target, 'lib/index.js'));
  copyMatching(path.join(source, 'locale'), path.join(target, 'locale'), /\.json$/);
}

function stageNativeFiles(installer, staging) {
  const sevenZip = require('7zip-bin-full').path7z;
  const scratch = files.mkdtempSync(path.join(tmpdir(), 'cua-'));
  const unpacked = path.join('resources', 'app.asar.unpacked');
  const packages = path.join(unpacked, 'dsh', 'node_modules', '@deepseek-ai');
  const animationDirectory = path.join(packages, animations, binaries);
  const castHelper = path.join(cast, binaries, 'dsh-app-cast-helper.exe');
  const extract = (...args) => execFileSync(sevenZip, [...args, '-y', `-o${scratch}`], { windowsHide: true });
  try {
    extract('e', installer, '$PLUGINSDIR\\app-64.7z');
    extract('x', path.join(scratch, 'app-64.7z'),
      path.join(animationDirectory, '*'), '-xr!*.pdb', path.join(packages, castHelper),
      ...desktopFiles.map(name => path.join(unpacked, desktopNative, name)));
    copyMatching(path.join(scratch, animationDirectory), path.join(staging, animations, binaries), /^(?!.*\.pdb$).+$/i);
    copyFile(path.join(scratch, packages, castHelper), path.join(staging, castHelper));
    for (const name of desktopFiles) {
      copyFile(path.join(scratch, unpacked, desktopNative, name), path.join(staging, desktopNative, name));
    }
  } finally {
    files.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function buildTextureBridge(sourceDirectory, outputDirectory) {
  const { build } = require('esbuild');
  const desktopSources = path.join(sourceDirectory, 'apps/desktop/src');
  const chatPreload = path.resolve(__dirname, '../../catcake/desktop/dsh-chat-preload.cjs');
  const common = {
    bundle: true, platform: 'node', target: 'node24', external: ['electron'],
    nodePaths: [path.join(__dirname, 'node_modules')], minify: true,
    legalComments: 'linked', absWorkingDir: __dirname,
  };
  // Keep the Host in DSH's own module graph (especially the Cordis services).
  await build({ ...common, format: 'esm', packages: 'external',
    entryPoints: [path.join(sourceDirectory, 'apps/desktop-host/src/shared-texture.ts')],
    outfile: path.join(outputDirectory, 'host.mjs') });
  await build({ ...common, format: 'cjs',
    stdin: { contents: `export { createDesktopSharedTextures } from './shared-texture/main.ts';
      export { DESKTOP_IPC } from './ipc.ts';`, resolveDir: desktopSources },
    define: { 'import.meta.url': 'moduleUrl' },
    banner: { js: `const moduleUrl = require('node:url').pathToFileURL(__filename).href;` },
    outfile: path.join(outputDirectory, 'main.cjs') });
  // One sandboxed preload: the ordinary chat bridge plus the upstream video client.
  await build({ ...common, platform: 'browser', format: 'iife', target: 'chrome140', jsx: 'automatic',
    define: { CATCAKE_CAST_BUILD: 'true', 'process.env.NODE_ENV': '"production"' },
    alias: {
      'dsh-preload': path.join(desktopSources, 'shared-texture/preload.ts'),
      'dsh-frame-client': path.join(npmDirectory, 'dsh-frame-forwarding/src/client'),
      'dsh-cast-client': path.join(npmDirectory, cast, 'src/client'),
      'dsh-pointer': path.join(sourceDirectory, 'packages/computer-use/cua-animations/src/client/Pointer.tsx'),
      '@deepseek-ai/dsh-client-ui-primitives/client': path.join(npmDirectory, 'dsh-client-ui-primitives/src/client/icons/index.tsx'),
      '@deepseek-ai/dsh-client-store': path.join(sourceDirectory, 'packages/client/store/src/index.ts'),
    },
    loader: { '.module.css': 'local-css', '.svg': 'dataurl' },
    entryPoints: [chatPreload], outfile: path.join(outputDirectory, 'chat-preload.cjs') });
  files.writeFileSync(path.join(outputDirectory, 'preload.sha256'),
    createHash('sha256').update(files.readFileSync(chatPreload, 'utf8').replace(/\r\n/g, '\n')).digest('hex'));
}

function packRuntime(staging) {
  // A versioned, locked file dependency, never a copy of a live harness or user profile.
  const manifest = { name: packageName, version, private: true, os: ['win32'], cpu: ['x64'],
    description: 'CatCake Windows CUA assets built from DeepSeek Harness', upstreamCommit: commit };
  files.writeFileSync(path.join(staging, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const [result] = JSON.parse(execFileSync(process.execPath, [process.env.npm_execpath, 'pack', staging,
    '--json', '--offline', '--ignore-scripts', '--pack-destination', __dirname], { cwd: __dirname, encoding: 'utf8' }));
  console.log(`Packed ${result.filename} (${result.size} bytes) ${result.integrity}`);
}

async function main() {
  if (!process.env.npm_execpath || process.argv.length !== 4) throw new Error('Usage: npm run build:cua -- <installer.exe> <source-dir>');
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Requires Windows x64');
  const installer = path.resolve(process.argv[2]);
  const sourceDirectory = path.resolve(process.argv[3]);
  await verifyInputs(installer, sourceDirectory);

  const staging = files.mkdtempSync(path.join(tmpdir(), 'catcake-build-cua-'));
  try {
    stagePackage(animations, staging);
    stagePackage(cast, staging);
    stageNativeFiles(installer, staging);
    copyFile(path.join(sourceDirectory, 'LICENSE'), path.join(staging, 'LICENSE'));
    copyFile(path.join(sourceDirectory, 'THIRD_PARTY_NOTICES.md'), path.join(staging, 'THIRD_PARTY_NOTICES.md'));
    for (const dependency of ['react', 'react-dom', 'scheduler', 'immer', 'zustand', 'zod']) {
      copyFile(path.join(__dirname, 'node_modules', dependency, 'LICENSE'), path.join(staging, 'licenses', `${dependency}.txt`));
    }
    files.writeFileSync(path.join(staging, 'version.txt'), `${version}\n`);
    await buildTextureBridge(sourceDirectory, staging);
    JSON.parse(files.readFileSync(path.join(staging, desktopNative, 'frame-forwarding.json'), 'utf8'));
    packRuntime(staging);
  } finally {
    files.rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
