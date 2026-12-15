import { pinyin } from 'pinyin-pro';

function normalizeSearch(value) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '').replaceAll('\u00fc', 'v');
}

function matchesLabel(label, needle) {
  const normalized = normalizeSearch(label);
  if (normalized.includes(needle)) return true;
  if (!/[a-z]/.test(needle)) return false;
  const syllables = pinyin(normalized, { toneType: 'none', type: 'array', nonZh: 'consecutive' });
  const initials = syllables.map(syllable => syllable[0]).join('');
  return normalizeSearch(syllables.join('')).includes(needle) || normalizeSearch(initials).includes(needle);
}

export function filterAliases(records, { query = '', kind, conversation, offset = 0, limit = 20 }) {
  const needle = normalizeSearch(query);
  const aliases = [];
  let skipped = 0;
  for (const record of records) {
    if (kind && record.kind !== kind) continue;
    if (conversation && record.conversation !== conversation) continue;
    const number = record.conversation.split(':')[1];
    if (needle && record.conversation !== needle && !number.includes(needle) && !matchesLabel(record.name, needle)
        && !matchesLabel(record.remark, needle)) continue;
    if (skipped++ < offset) continue;
    if (aliases.length === limit) return { aliases, has_more: true };
    aliases.push(record);
  }
  return { aliases, has_more: false };
}
