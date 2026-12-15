import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import * as schema from 'zod';
import { AccessError, accountSchema, aliasInput, grantsSchema, mappingSchema, requireScope, searchInput } from './contract.mjs';
import { bindSource, browseDirectory, readAliases, searchMessages } from './database.mjs';

const policySchema = schema.strictObject({
  version: schema.literal(1),
  binding: schema.uuid(),
  revision: schema.uuid(),
  source: schema.strictObject({
    filename: schema.string().refine(isAbsolute),
    identity: schema.string().min(1),
    mapping: mappingSchema,
    account: accountSchema,
  }),
  tokenHash: schema.string().regex(/^[a-f0-9]{64}$/).nullable(),
  allowed: grantsSchema,
});

function digestToken(token) {
  return createHash('sha256').update(token).digest();
}

function loadPolicy(filename) {
  try {
    return policySchema.parse(JSON.parse(readFileSync(filename, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new AccessError('INVALID_PROFILE', 'Cannot validate the local authorization profile. Access denied.');
  }
}

function requirePolicy(policy) {
  if (!policy) throw new AccessError('NOT_AUTHORIZED', 'Authorize an SQLite source with the local CLI first.');
  return policy;
}

function describePolicy(policy) {
  if (!policy) return { authorized: false, allowed: [] };
  return { authorized: true, account: policy.source.account, token_required: Boolean(policy.tokenHash), allowed: policy.allowed };
}

// Serialize local edits so simultaneous CLI commands cannot resurrect a removed grant.
// Readers see either the complete previous policy or the complete next policy.
function updatePolicy(directory, filename, change) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lockPath = `${filename}.lock`;
  let lock;
  try {
    lock = openSync(lockPath, 'wx', 0o600);
  } catch {
    throw new AccessError('PROFILE_BUSY', 'Cannot lock the local profile for editing.');
  }
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    const changed = change(loadPolicy(filename));
    if (!changed) {
      rmSync(filename, { force: true });
      return describePolicy(null);
    }
    const next = policySchema.parse({ ...changed, revision: randomUUID() });
    writeFileSync(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temporary, filename);
    return describePolicy(next);
  } finally {
    closeSync(lock);
    rmSync(lockPath, { force: true });
    rmSync(temporary, { force: true });
  }
}

export function resolveProfileDirectory(location) {
  const directory = resolve(location ?? join(homedir(), '.qq-sql-mcp'));
  if (location === '' || /^[/\\]{2}/.test(directory)) {
    throw new AccessError('INVALID_PROFILE', 'Use a private local directory for --home.');
  }
  return directory;
}

export function createManager(directory) {
  const filename = join(directory, 'access.json');
  const edit = change => updatePolicy(directory, filename, change);
  return {
    authorize({ database, account, mapping, token }) {
      if (token !== undefined && !/^[\x21-\x7e]{32,256}$/.test(token)) {
        throw new AccessError('INVALID_TOKEN', 'Provide a random 32-256 character token on stdin.');
      }
      const source = bindSource(database, account, mapping);
      return edit(() => ({
        version: 1, binding: randomUUID(), source, allowed: [],
        tokenHash: token === undefined ? null : digestToken(token).toString('hex'),
      }));
    },
    status() {
      return describePolicy(loadPolicy(filename));
    },
    directory(filters) {
      return browseDirectory(requirePolicy(loadPolicy(filename)).source, aliasInput.parse(filters));
    },
    allow(conversations) {
      const requested = grantsSchema.min(1).parse(conversations);
      return edit(current => {
        const policy = requirePolicy(current);
        const allowed = grantsSchema.parse([...new Set([...policy.allowed, ...requested])]);
        // Resolve every typed ID in the bound account before committing any grant.
        readAliases(policy.source, requested, {});
        return { ...policy, allowed };
      });
    },
    remove(conversations) {
      const removed = new Set(grantsSchema.min(1).parse(conversations));
      return edit(current => {
        const policy = requirePolicy(current);
        return { ...policy, allowed: policy.allowed.filter(key => !removed.has(key)) };
      });
    },
    revoke() {
      return edit(() => null);
    },
  };
}

// A server process pins a binding, never the contents of the allowlist. Local
// removals take effect without restarting it; a rebind cannot swap in a new account.
export function createReader(directory, { only, token } = {}) {
  const filename = join(directory, 'access.json');
  const binding = loadPolicy(filename)?.binding;
  const restriction = only === undefined ? null : new Set(grantsSchema.min(1).parse(only));
  const suppliedDigest = digestToken(token ?? '');

  function readWithScope(operation) {
    const policy = requirePolicy(loadPolicy(filename));
    if (!binding || policy.binding !== binding) {
      throw new AccessError('BINDING_CHANGED', 'Restart the MCP process after a new authorization.');
    }
    if (policy.tokenHash && !timingSafeEqual(suppliedDigest, Buffer.from(policy.tokenHash, 'hex'))) {
      throw new AccessError('NOT_AUTHORIZED', 'The read token is missing or invalid.');
    }
    const allowed = restriction ? policy.allowed.filter(key => restriction.has(key)) : policy.allowed;
    const result = operation(policy.source, allowed);
    if (loadPolicy(filename)?.revision !== policy.revision) {
      throw new AccessError('AUTH_CHANGED', 'Authorization changed during the query. Result discarded.');
    }
    return result;
  }

  return {
    fetchAliases(argumentsObject) {
      const filters = aliasInput.parse(argumentsObject);
      return readWithScope((source, allowed) => {
        if (filters.conversation) requireScope(allowed, filters.conversation);
        const targets = filters.conversation ? [filters.conversation] : allowed;
        if (!targets.length) return { aliases: [], has_more: false };
        return readAliases(source, targets, filters);
      });
    },
    searchMessages(argumentsObject) {
      const filters = searchInput.parse(argumentsObject);
      return readWithScope((source, allowed) => searchMessages(source, allowed, filters));
    },
  };
}
