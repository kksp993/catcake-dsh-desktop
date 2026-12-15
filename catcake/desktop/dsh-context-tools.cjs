'use strict';

const { readHardware, hardwareSections } = require('./dsh-hardware.cjs');

const tools = [
  {
    name: 'hardware', description: '按需查本机实时硬件与资源，默认概览。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      section: { type: 'string', enum: hardwareSections },
    } },
  },
  {
    name: 'recall', description: '上下文缺失时查已确认记忆和本对话摘录；省略关键词取近期。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      query: { type: 'string', maxLength: 80 },
    } },
  },
];

function createReadOnlyRoute(serverName, definitions, execute) {
  return {
    name: '本机只读查询',
    confirmCall: (_service, name) => definitions.some(tool => tool.name === name),
    async request(options, signal) {
      if (options.method !== 'POST') return new Response(null, { status: 405 });
      const message = JSON.parse(options.body);
      if (!Object.hasOwn(message, 'id')) return new Response(null, { status: 202 });
      const envelope = { jsonrpc: '2.0', id: message.id };
      const reply = result => Response.json({ ...envelope, result });
      if (message.method === 'initialize') return reply({
        protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: serverName, version: '1.0.0' },
      });
      if (message.method === 'ping') return reply({});
      if (message.method === 'tools/list') return reply({ tools: definitions });
      const tool = definitions.find(item => item.name === message.params?.name);
      if (message.method !== 'tools/call' || !tool) {
        return Response.json({ ...envelope, error: { code: -32601, message: 'Unknown method or tool' } });
      }
      const parameters = message.params.arguments ?? {};
      if (typeof parameters !== 'object' || Array.isArray(parameters)
          || Object.keys(parameters).some(key => !Object.hasOwn(tool.inputSchema.properties, key))) {
        return reply({ isError: true, content: [{ type: 'text', text: '参数无效' }] });
      }
      try {
        const data = await execute(tool.name, parameters, signal);
        return reply({ content: [{ type: 'text', text: JSON.stringify(data) }] });
      } catch {
        return reply({ isError: true, content: [{ type: 'text', text: '本机查询不可用' }] });
      }
    },
  };
}

function createContextRoute(recall) {
  return createReadOnlyRoute('catcake', tools, (name, parameters, signal) => {
    const query = parameters.query ?? '';
    if (typeof query !== 'string' || query.length > 80
        || (parameters.section !== undefined && !hardwareSections.includes(parameters.section))) {
      throw new Error('参数无效');
    }
    return name === 'hardware' ? readHardware(parameters.section, signal) : recall(query.trim());
  });
}

module.exports = { createContextRoute, createReadOnlyRoute };
