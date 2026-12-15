'use strict';

const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream, promises: files } = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');

// The URL, size and digest are reviewed together. Never accept a release specification over IPC.
const RELEASE = Object.freeze({
  version: '0.5.7',
  url: 'https://github.com/fumingyang2004/Tulpa/releases/download/v0.5.7/Tulpa-MCP-0.5.7-win-x64.zip',
  size: 141953216,
  sha256: '830b95510baf489cbc510ea19bc93656b8138c2b04d9a478d8596ea3e688ccb6',
});
const ASSET_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const RECEIPT = '.catcake-install.json';
const EXECUTABLE = 'Tulpa.exe';
const ARCHIVE = 'package.zip';

class SetupError extends Error {}

async function fetchArchive(fetchRequest, signal) {
  let address = RELEASE.url;
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await fetchRequest(address, { redirect: 'manual', signal });
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
      throw new SetupError(`GitHub 下载失败（HTTP ${response.status}），请检查网络或系统代理后重试。`);
    }
    const target = new URL(location, address);
    if (target.protocol !== 'https:' || !ASSET_HOSTS.has(target.hostname) || target.port || target.username || target.password) {
      throw new SetupError('下载被重定向到非 GitHub 发布地址，已停止。');
    }
    address = target.href;
  }
  throw new SetupError('GitHub 重定向次数过多，请检查网络后重试。');
}

async function downloadArchive({ fetchRequest, directory, release, signal, onProgress }) {
  const response = await fetchArchive(fetchRequest, signal);
  const length = response.headers.get('content-length');
  if (length !== null && Number(length) !== release.size) {
    await response.body.cancel();
    throw new SetupError('安装包大小与官方版本不符，已停止。');
  }
  let received = 0;
  const hash = createHash('sha256');
  await pipeline(response.body, async function* verifyChunks(chunks) {
    for await (const chunk of chunks) {
      received += chunk.byteLength;
      if (received > release.size) throw new SetupError('安装包超出预期大小，已停止。');
      hash.update(chunk);
      onProgress(Math.floor(received * 100 / release.size));
      yield chunk;
    }
  }, createWriteStream(path.join(directory, ARCHIVE), { flags: 'wx' }), { signal });
  if (received !== release.size || hash.digest('hex') !== release.sha256) {
    throw new SetupError('安装包 SHA-256 校验失败，未解压。请检查网络后重试。');
  }
}

async function extractArchive(directory, signal) {
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  await promisify(execFile)(executable, ['-xf', ARCHIVE], {
    cwd: directory, windowsHide: true, signal, timeout: 300000,
  });
}

async function hashLauncher(directory) {
  const launcher = path.join(directory, EXECUTABLE);
  if (!(await files.lstat(launcher)).isFile()) throw new SetupError('未找到 Tulpa.exe。');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(launcher)) hash.update(chunk);
  return hash.digest('hex');
}

class TulpaInstaller {
  constructor({ baseDirectory, fetchRequest, confirm, openPath, release = RELEASE, extract = extractArchive,
    supported = process.platform === 'win32' && process.arch === 'x64' }) {
    this.baseDirectory = baseDirectory;
    this.directory = path.join(baseDirectory, 'Tulpa');
    this.fetchRequest = fetchRequest;
    this.confirm = confirm;
    this.openPath = openPath;
    this.release = release;
    this.extract = extract;
    this.supported = supported;
    this.message = '';
  }

  async inspect() {
    if (!this.supported) return 'unsupported';
    const directory = await files.lstat(this.directory).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw new SetupError('无法访问 Tulpa 安装目录，请检查本机权限。');
    });
    if (!directory) return 'absent';
    if (!directory.isDirectory()) return 'conflict';
    try {
      const receipt = JSON.parse(await files.readFile(path.join(this.directory, RECEIPT), 'utf8'));
      if (receipt.archive === this.release.sha256 && receipt.launcher === await hashLauncher(this.directory)) return 'installed';
    } catch { /* An unmanaged or incomplete installation must not be replaced or launched. */ }
    return 'conflict';
  }

  async status() {
    const phase = this.pending ? this.phase : await this.inspect();
    return { phase, version: this.release.version, percent: this.percent, message: this.message };
  }

  async perform(action) {
    if (action === 'status') return this.status();
    if (action === 'cancel') {
      this.cancel();
      await this.pending;
      return this.status();
    }
    if (action !== 'install' && action !== 'open') throw new SetupError('不支持此安装操作。');
    if (!this.pending) {
      this.message = '';
      this.phase = 'confirming';
      this.percent = 0;
      this.controller = new AbortController();
      const { signal } = this.controller;
      this.pending = this.run(action, signal).catch(error => {
        if (signal.aborted) this.message = '操作已取消。';
        else if (error instanceof SetupError) this.message = error.message;
        else if (error.code === 'ENOSPC') this.message = '安装盘空间不足，请腾出空间后重试。';
        else if (this.phase === 'downloading') this.message = '下载中断或超时，请检查网络、系统代理和磁盘空间后重试。';
        else if (this.phase === 'opening') this.message = '无法启动 Tulpa，请检查 WebView2 和 .NET Framework 4.8。';
        else this.message = '安装失败，请检查磁盘空间、目录权限和 Windows 自带的 tar.exe 后重试。';
      }).finally(() => {
        this.pending = null;
        this.controller = null;
      });
    }
    return this.status();
  }

  cancel() {
    this.controller?.abort();
  }

  async run(action, signal) {
    const expected = action === 'install' ? 'absent' : 'installed';
    if (await this.inspect() !== expected) return;
    signal.throwIfAborted();
    if (!await this.confirm(action, this.directory)) return;
    signal.throwIfAborted();
    if (action === 'open') {
      this.phase = 'opening';
      if (await this.inspect() !== 'installed') throw new SetupError('安装文件已变化，未启动。');
      signal.throwIfAborted();
      const error = await this.openPath(path.join(this.directory, EXECUTABLE));
      if (error) throw new SetupError('启动失败，请检查 WebView2 和 .NET Framework 4.8。');
      this.message = '已请求打开 Tulpa。在 Tulpa 创建只读链接后，回到这里粘贴连接配置。';
      return;
    }

    // Stage alongside the destination. Only publish a complete new directory, never merge existing chat data.
    await files.mkdir(this.baseDirectory, { recursive: true });
    const staging = await files.mkdtemp(path.join(this.baseDirectory, '.tulpa-'));
    try {
      this.phase = 'downloading';
      await downloadArchive({
        fetchRequest: this.fetchRequest, directory: staging, release: this.release,
        signal: AbortSignal.any([signal, AbortSignal.timeout(15 * 60000)]),
        onProgress: percent => { this.percent = percent; },
      });
      signal.throwIfAborted();
      this.phase = 'extracting';
      await this.extract(staging, signal);
      signal.throwIfAborted();
      const unpacked = path.join(staging, 'Tulpa');
      const launcher = await hashLauncher(unpacked);
      const manifest = JSON.parse(await files.readFile(path.join(unpacked, 'build-manifest.json'), 'utf8'));
      if (manifest.product !== 'Tulpa' || manifest.edition !== 'mcp' || manifest.version !== this.release.version
        || manifest.platform !== 'windows-x64' || manifest.file_sha256?.[EXECUTABLE] !== launcher) {
        throw new SetupError('解压后程序与发布清单不一致，已停止安装。');
      }
      await files.writeFile(path.join(unpacked, RECEIPT), JSON.stringify({ archive: this.release.sha256, launcher }), { flag: 'wx' });
      if (await this.inspect() !== 'absent') throw new SetupError('安装目录已存在，未覆盖任何文件。');
      signal.throwIfAborted();
      await files.rename(unpacked, this.directory);
      this.message = '安装完成。点击「打开 Tulpa」继续，尚未授权读取 QQ。';
    } finally {
      await files.rm(staging, { recursive: true, force: true, maxRetries: 4 });
    }
  }
}

module.exports = { TulpaInstaller };
