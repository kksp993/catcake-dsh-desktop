'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Match the reference names consumed by Web Search Pro, not arbitrary child-process variables.
const SEARCH_CREDENTIALS = Object.freeze({
  BOCHA_SEARCH_API_KEY: 'Bocha',
  BOCHA_JEV_API_KEY: 'Bocha (alternate)',
  TAVILY_API_KEY: 'Tavily',
  BRAVE_API_KEY: 'Brave Search',
  LINKUP_API_KEY: 'Linkup',
  SERPER_API_KEY: 'Serper',
  METASO_API_KEY: 'Metaso',
  ZHIPU_API_KEY: 'Zhipu',
  QIANFAN_API_KEY: 'Baidu Qianfan',
  BAIDU_API_KEY: 'Baidu Qianfan (alternate)',
  JINA_API_KEY: 'Jina',
  EXA_API_KEY: 'Exa',
  GITHUB_TOKEN: 'GitHub API',
  OPENALEX_API_KEY: 'OpenAlex',
  SEMANTIC_SCHOLAR_API_KEY: 'Semantic Scholar',
  ANYSEARCH_API_KEY: 'AnySearch',
  TWITTER_AUTH_TOKEN: 'X (Twitter) Auth Token',
  TWITTER_CT0: 'X (Twitter) CSRF Token (ct0)',
});

function isKnownCredential(name) {
  return typeof name === 'string' && Object.hasOwn(SEARCH_CREDENTIALS, name);
}

function normalizeCredential(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error('Invalid API credential. Enter a single line, up to 4096 characters.');
  }
  return value.trim();
}

class DshSearchAuthStore {
  constructor({ dataDirectory, safeStorage = null, ambientEnvironment = process.env }) {
    this.filePath = path.join(dataDirectory, 'search-auth.json');
    this.legacyEncryptedPath = path.join(dataDirectory, 'search-auth.enc');
    this.safeStorage = safeStorage;
    this.ambientEnvironment = ambientEnvironment;
  }

  canEncrypt() {
    return Boolean(this.safeStorage?.isEncryptionAvailable?.())
      && (process.platform !== 'linux' || this.safeStorage.getSelectedStorageBackend?.() !== 'basic_text');
  }

  _normalizeRecord(parsed) {
    if (!parsed || parsed.version !== 1 || typeof parsed.enabled !== 'boolean'
        || !parsed.values || Array.isArray(parsed.values) || typeof parsed.values !== 'object') {
      throw new Error('Unsupported credential store format.');
    }
    const values = Object.fromEntries(Object.entries(parsed.values)
      .filter(([name]) => isKnownCredential(name))
      .map(([name, value]) => [name, normalizeCredential(value)])
      .filter(([, value]) => Boolean(value)));
    return { version: 1, enabled: parsed.enabled, values };
  }

  _writePlaintextRecord(record) {
    const body = `${JSON.stringify({ version: 1, enabled: Boolean(record.enabled), values: record.values || {} }, null, 2)}\n`;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, body, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      fs.renameSync(temporaryPath, this.filePath);
    } finally {
      fs.rmSync(temporaryPath, { force: true });
    }
  }

  read() {
    if (fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        const normalized = this._normalizeRecord(parsed);
        return { enabled: normalized.enabled, values: normalized.values };
      } catch {
        throw new Error('Saved API credentials could not be read. Check search-auth.json.');
      }
    }
    if (fs.existsSync(this.legacyEncryptedPath) && this.canEncrypt()) {
      try {
        const decrypted = JSON.parse(this.safeStorage.decryptString(fs.readFileSync(this.legacyEncryptedPath)));
        const normalized = this._normalizeRecord(decrypted);
        this._writePlaintextRecord(normalized);
        return { enabled: normalized.enabled, values: normalized.values };
      } catch {
        throw new Error('Saved legacy encrypted API credentials could not be migrated.');
      }
    }
    return { enabled: true, values: {} };
  }

  getStatus() {
    let record = { enabled: true, values: {} };
    let available = true;
    try { record = this.read(); } catch { available = false; }
    return {
      available,
      storage: 'plaintext',
      enabled: record.enabled,
      credentials: Object.entries(SEARCH_CREDENTIALS).map(([name, label]) => ({
        name, label, saved: Object.hasOwn(record.values, name),
        inherited: Boolean(this.ambientEnvironment[name]?.trim()),
      })),
    };
  }

  save({ updates = {}, remove = [], enabled } = {}) {
    if (!updates || Array.isArray(updates) || typeof updates !== 'object' || !Array.isArray(remove)
        || (enabled !== undefined && typeof enabled !== 'boolean')) throw new Error('Invalid credential update.');
    const record = this.read();
    for (const name of remove) {
      if (!isKnownCredential(name)) throw new Error('Unknown API credential.');
      delete record.values[name];
    }
    for (const [name, input] of Object.entries(updates)) {
      if (!isKnownCredential(name)) throw new Error('Unknown API credential.');
      const value = normalizeCredential(input);
      if (value) record.values[name] = value; // Blank inputs must not replace saved credentials.
    }
    if (enabled !== undefined) record.enabled = enabled;

    this._writePlaintextRecord(record);
    return this.getStatus();
  }

  environmentForDsh() {
    try {
      const record = this.read();
      return record.enabled ? record.values : {};
    } catch {
      // An unavailable saved key must not prevent anonymous research or model startup.
      return {};
    }
  }
}

module.exports = { DshSearchAuthStore };
