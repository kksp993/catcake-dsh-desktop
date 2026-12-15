'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const os = require('node:os');

const execute = promisify(execFile);
const systemDirectory = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const queries = {
  system: 'Get-CimInstance Win32_ComputerSystem | Select-Object Manufacturer,Model,HypervisorPresent',
  board: 'Get-CimInstance Win32_BaseBoard | Select-Object Product,Version',
  cpu: 'Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors,L2CacheSize,L3CacheSize,LoadPercentage',
  memory: 'Get-CimInstance Win32_PhysicalMemory | Select-Object Manufacturer,PartNumber,Capacity,ConfiguredClockSpeed,SMBIOSMemoryType,BankLabel',
  graphics: 'Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate',
  npu: 'Get-PnpDevice -PresentOnly -Class ComputeAccelerator | Select-Object FriendlyName,Status',
  disks: 'Get-Disk | Select-Object Number,FriendlyName,Size,HealthStatus',
  partitions: `Get-Partition | Where-Object DriveLetter | ForEach-Object {
    $volume = $_ | Get-Volume
    [pscustomobject]@{DiskNumber=$_.DiskNumber;Drive=$_.DriveLetter.ToString();Bytes=$_.Size;FreeBytes=$volume.SizeRemaining;FileSystem=$volume.FileSystem}
  }`,
  network: 'Get-NetAdapter -Physical | Select-Object InterfaceDescription,LinkSpeed,Status',
};
const sections = {
  overview: ['system', 'cpu', 'graphics'], cpu: ['cpu'], memory: ['memory'], gpu: ['graphics', 'npu'],
  storage: ['disks', 'partitions'], network: ['network'], system: ['system', 'board'], all: Object.keys(queries),
};

async function readWindowsFields(fields, options) {
  // Only fixed scripts and named fields. No tool argument is evaluated by PowerShell.
  const commands = fields.map(field => `$data.${field} = @(${queries[field]} | Select-Object -First 12)`);
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8', "$ErrorActionPreference = 'SilentlyContinue'", '$data = @{}',
    ...commands, '$data | ConvertTo-Json -Depth 4 -Compress',
  ].join('\n');
  const { stdout } = await execute(path.join(systemDirectory, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], options);
  return JSON.parse(stdout);
}

async function readNvidia(options) {
  const fields = 'name,memory.total,memory.free,driver_version,compute_cap,power.draw,power.default_limit,power.max_limit,pcie.link.gen.max,pcie.link.width.max,temperature.gpu,utilization.gpu';
  const { stdout } = await execute(path.join(systemDirectory, 'nvidia-smi.exe'),
    [`--query-gpu=${fields}`, '--format=csv'], options);
  return stdout.trim().split(/\r?\n/).slice(0, 9).join('\n');
}

async function readHardware(section = 'overview', signal) {
  if (typeof section !== 'string' || !Object.hasOwn(sections, section)) throw new Error('未知硬件类别');
  const result = { sampledAt: new Date().toISOString() };
  if (['overview', 'all', 'system'].includes(section)) result.os = `${os.type()} ${os.release()} ${os.arch()}`;
  if (['overview', 'all', 'memory'].includes(section)) {
    result.ramGiB = { total: +(os.totalmem() / 2 ** 30).toFixed(2), free: +(os.freemem() / 2 ** 30).toFixed(2) };
  }
  if (process.platform !== 'win32') {
    if (['overview', 'all', 'cpu'].includes(section)) result.processor = os.cpus()[0]?.model;
    return { ...result, partial: '详细硬件探测仅支持 Windows' };
  }
  const options = { windowsHide: true, timeout: 12000, maxBuffer: 128 * 1024, signal, cwd: systemDirectory };
  const fields = sections[section];
  const [windows, nvidia] = await Promise.all([
    readWindowsFields(fields, options).catch(() => ({ partial: 'Windows 硬件查询失败' })),
    fields.includes('graphics') ? readNvidia(options).catch(() => '不可用') : null,
  ]);
  signal?.throwIfAborted();
  return { ...result, ...windows, ...(nvidia ? { nvidia } : {}) };
}

module.exports = { readHardware, hardwareSections: Object.keys(sections) };
