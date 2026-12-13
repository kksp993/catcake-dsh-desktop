'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const VIDEO_MIME_BY_EXT = Object.freeze({
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.ogg': 'video/ogg',
  '.ogv': 'video/ogg',
});

const MAX_CANDIDATES_PER_MESSAGE = 12;

function getVideoMimeType(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return VIDEO_MIME_BY_EXT[ext] || '';
}

function isVideoFilename(filePath) {
  return Boolean(getVideoMimeType(filePath));
}

function normalizeCandidatePath(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.trim();
  if (!text) return '';
  text = text.replace(/^[`'"([{<（【《「『]+|[`'"\])}>）】》」』.,;:!?，。；：！？]+$/g, '');
  if (!text) return '';
  if (/^(?:https?|file|data|blob|javascript|mailto):/i.test(text)) return '';
  if (/^[a-zA-Z]:[\\/]/.test(text) || text.startsWith('\\\\') || text.startsWith('/')) {
    return '';
  }
  const normalized = text.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.includes('\0')) return '';
  const segments = normalized.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return '';
  return segments.join('/');
}

function extractVideoCandidates(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const found = [];
  const seen = new Set();
  const push = (raw) => {
    const clean = normalizeCandidatePath(raw);
    if (!clean || !isVideoFilename(clean)) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push(clean);
  };

  // 1. Inline code spans: `h3-xxxx.mp4`, `videos/demo.mp4`
  const codeRe = /`([^`\r\n]{1,260}\.(?:mp4|webm|m4v|mov|ogg|ogv))`/gi;
  let match;
  while ((match = codeRe.exec(text)) !== null) {
    push(match[1]);
    if (found.length >= MAX_CANDIDATES_PER_MESSAGE) return found;
  }

  // 2. Markdown links: [label](path/to/video.mp4)
  const linkRe = /\[[^\]]*\]\(([^()\s]{1,260}\.(?:mp4|webm|m4v|mov|ogg|ogv))\)/gi;
  while ((match = linkRe.exec(text)) !== null) {
    push(match[1]);
    if (found.length >= MAX_CANDIDATES_PER_MESSAGE) return found;
  }

  // 3. Bare filenames / relative paths in prose (excluding http(s) URLs)
  const bareRe = /(?:^|[\s:："'([{（【《「『])([A-Za-z0-9._\-\u4e00-\u9fa5][A-Za-z0-9._\-\/\u4e00-\u9fa5]{0,220}\.(?:mp4|webm|m4v|mov|ogg|ogv))(?=$|[\s,.;:!?'"\])}>，。；：！？）】》」』])/gi;
  while ((match = bareRe.exec(text)) !== null) {
    const startIdx = match.index;
    const prefix = text.slice(Math.max(0, startIdx - 12), startIdx + 2);
    if (/:\/\/\S*$/.test(prefix)) continue;
    push(match[1]);
    if (found.length >= MAX_CANDIDATES_PER_MESSAGE) return found;
  }

  return found;
}

function isPathInsideDir(targetPath, rootDir) {
  const rel = path.relative(rootDir, targetPath);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveWorkspaceFile(workspaceDir, candidatePath, { requireVideo = false } = {}) {
  if (typeof workspaceDir !== 'string' || !workspaceDir.trim()) return null;
  const cleanRel = normalizeCandidatePath(candidatePath);
  if (!cleanRel) return null;
  if (requireVideo && !isVideoFilename(cleanRel)) return null;

  let realWorkspace;
  try {
    realWorkspace = fs.realpathSync(workspaceDir);
  } catch {
    return null;
  }

  const probeList = [cleanRel];
  if (!cleanRel.includes('/')) {
    probeList.push(`attachments/${cleanRel}`);
  }

  for (const rel of probeList) {
    const fullCandidate = path.resolve(realWorkspace, rel);
    if (!isPathInsideDir(fullCandidate, realWorkspace)) continue;
    let realTarget;
    let stat;
    try {
      realTarget = fs.realpathSync(fullCandidate);
      if (!isPathInsideDir(realTarget, realWorkspace)) continue;
      stat = fs.statSync(realTarget);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size <= 0) continue;
    const normalizedRel = path.relative(realWorkspace, realTarget).replace(/\\/g, '/');
    return {
      relativePath: normalizedRel,
      filename: path.basename(realTarget),
      fullPath: realTarget,
      size: stat.size,
      mimeType: getVideoMimeType(realTarget) || 'application/octet-stream',
    };
  }
  return null;
}

function buildMediaUrl(archiveKey, relativePath) {
  const safeKey = encodeURIComponent(String(archiveKey || 'current'));
  const encodedSegments = String(relativePath || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `dsh-media://workspace/${safeKey}/${encodedSegments}`;
}

function parseMediaUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'dsh-media:' || parsed.hostname !== 'workspace') return null;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const archiveKey = decodeURIComponent(parts[0]);
    const relativePath = parts.slice(1).map((seg) => decodeURIComponent(seg)).join('/');
    if (!archiveKey || !relativePath) return null;
    return { archiveKey, relativePath };
  } catch {
    return null;
  }
}

function parseByteRange(rangeHeader, totalSize) {
  if (typeof rangeHeader !== 'string' || !rangeHeader.startsWith('bytes=')) return null;
  const spec = rangeHeader.slice(6).split(',')[0].trim();
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return { invalid: true };
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return { invalid: true };
  let start;
  let end;
  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr ? Number(endStr) : totalSize - 1;
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= totalSize || end < start) {
    return { invalid: true };
  }
  end = Math.min(end, totalSize - 1);
  return { start, end };
}

function createMediaStreamResponse(resolvedFile, request) {
  const { fullPath, size, mimeType } = resolvedFile;
  const method = String(request?.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405 });
  }
  const rangeHeader = request?.headers?.get ? request.headers.get('range') : null;
  const baseHeaders = {
    'Content-Type': mimeType || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };

  if (rangeHeader) {
    const range = parseByteRange(rangeHeader, size);
    if (!range || range.invalid) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${size}` },
      });
    }
    const chunkLength = range.end - range.start + 1;
    const headers = {
      ...baseHeaders,
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Content-Length': String(chunkLength),
    };
    if (method === 'HEAD') {
      return new Response(null, { status: 206, headers });
    }
    const stream = Readable.toWeb(fs.createReadStream(fullPath, { start: range.start, end: range.end }));
    return new Response(stream, { status: 206, headers });
  }

  const headers = {
    ...baseHeaders,
    'Content-Length': String(size),
  };
  if (method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }
  const stream = Readable.toWeb(fs.createReadStream(fullPath));
  return new Response(stream, { status: 200, headers });
}

module.exports = {
  VIDEO_MIME_BY_EXT,
  getVideoMimeType,
  isVideoFilename,
  normalizeCandidatePath,
  extractVideoCandidates,
  resolveWorkspaceFile,
  buildMediaUrl,
  parseMediaUrl,
  parseByteRange,
  createMediaStreamResponse,
};
