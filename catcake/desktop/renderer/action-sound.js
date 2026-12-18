const VALID_PRESET = /^preset([1-7])$/;
const OVERRIDE_SOURCES = new Set(['click', 'social.poke', 'social.message', 'preview']);

export function presetToSrc(preset) {
  const match = typeof preset === 'string' && VALID_PRESET.exec(preset);
  return match ? `meows/meow${match[1]}.m4a` : null;
}

export function createMeowSelector({ registry, random = Math.random }) {
  const lastPicked = new Map();

  function selectSrc({ actionId, source = 'click', meow = 'auto', customMeowFile = null, soundEnabled = true } = {}) {
    if (!soundEnabled) return null;
    if (meow === 'custom' && customMeowFile) {
      return OVERRIDE_SOURCES.has(source) ? 'meow://' + encodeURIComponent(customMeowFile) : null;
    }
    if (VALID_PRESET.test(meow)) {
      return OVERRIDE_SOURCES.has(source) ? presetToSrc(meow) : null;
    }
    const candidates = registry.get(actionId)?.meows;
    if (!candidates?.length) return null;
    if (candidates.length === 1) return presetToSrc(candidates[0]);
    const previous = lastPicked.get(actionId);
    const pool = previous && candidates.includes(previous)
      ? candidates.filter(item => item !== previous)
      : candidates;
    const index = Math.min(pool.length - 1, Math.floor(random() * pool.length));
    const chosen = pool[index];
    lastPicked.set(actionId, chosen);
    return presetToSrc(chosen);
  }

  return { selectSrc, reset() { lastPicked.clear(); } };
}
