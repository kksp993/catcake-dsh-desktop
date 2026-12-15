import * as schema from 'zod';

export class AccessError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function describeFailure(error) {
  if (error instanceof AccessError) return { code: error.code, message: error.message };
  if (error instanceof schema.ZodError || error?.code?.startsWith('ERR_PARSE_ARGS_')) {
    return { code: 'INVALID_INPUT', message: 'Invalid arguments. See qq-sql-mcp --help.' };
  }
  // Never send SQLite diagnostics, filesystem paths or credentials to an MCP client.
  return { code: 'UNAVAILABLE', message: 'Local operation failed. Check the source and profile permissions.' };
}

export const accountSchema = schema.string().regex(/^[1-9][0-9]{4,14}$/);
export const conversationSchema = schema.string().regex(/^(group|friend):[1-9][0-9]{4,14}$/);
export const grantsSchema = schema.array(conversationSchema).max(128);

const identifier = schema.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);
const commonColumns = { table: identifier, account: identifier, kind: identifier, peer: identifier };
const kindValue = schema.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
export const mappingSchema = schema.strictObject({
  aliases: schema.strictObject({ ...commonColumns, name: identifier, remark: identifier.nullable() }),
  messages: schema.strictObject({ ...commonColumns, id: identifier, time: identifier, sender: identifier.nullable(), text: identifier }),
  kinds: schema.strictObject({ group: kindValue, friend: kindValue }),
  timeUnit: schema.enum(['seconds', 'milliseconds']),
}).refine(mapping => mapping.kinds.group !== mapping.kinds.friend);

const pagingFields = {
  limit: schema.int().min(1).max(50).optional().describe('Page size. Defaults to 20, maximum 50.'),
  offset: schema.int().min(0).max(10000).optional().describe('Zero-based offset, for the same query only.'),
};
const queryField = schema.string().max(100).regex(/^[^\x00]*$/).optional();
const dateField = schema.union([schema.iso.date(), schema.int().min(0).max(253402300799)]).optional();

export const aliasInput = schema.strictObject({
  conversation: conversationSchema.optional().describe('An exact group:<number> or friend:<number> key.'),
  kind: schema.enum(['group', 'friend']).optional(),
  query: queryField.describe('Name, remark, number, full pinyin or pinyin initials.'),
  ...pagingFields,
});

export const searchInput = schema.strictObject({
  conversation: schema.union([conversationSchema, schema.literal('all_groups')])
    .describe('Use the exact conversation key from fetch_qq_alias. all_groups excludes private chats.'),
  query: queryField.describe('Literal substring of message text. Omit for recent messages.'),
  start: dateField.describe('Inclusive Unix seconds or YYYY-MM-DD in UTC+08:00.'),
  end: dateField.describe('Inclusive Unix seconds or YYYY-MM-DD in UTC+08:00.'),
  ...pagingFields,
});

export function requireScope(allowed, conversation) {
  if (!allowed.includes(conversation)) {
    throw new AccessError('OUT_OF_SCOPE', 'The requested conversation is not available in this scope.');
  }
}
