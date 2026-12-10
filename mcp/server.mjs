#!/usr/bin/env node
/**
 * ============================================================
 * 《Elexplorer》NPC MCP 服务器 —— stdio / JSON-RPC 2.0（零依赖）
 * ============================================================
 * 把三少女（律析/阿琉/聆月）暴露成一套 MCP 接口，让 Agent 能：
 *   · 取世界观与角色卡（npc_roster / 资源 elexplorer://worldview）
 *   · 取/调上下文语境（npc_context / npc_set_relation：关系值 + 最近记忆）
 *   · 角色化回答（npc_ask：合乎世界观 + 合乎上下文）
 *   · 调用元宝搜索（yuanbao_search）
 *   · 搜索接地的角色化回答（npc_grounded_reply：搜到事实 → 织进世界观+语境）
 *   · 免费额度熔断（yuanbao_quota：超额静默按量计费，本地计数达上限自动禁用搜索）
 *
 * 世界观唯一真相源 = ../story_bible.js（只读 import，与游戏内 NPC 同源，零漂移）。
 * 生成走 serve.py /llm/chat；搜索复用 yuanbao-search skill 后端。
 * 密钥绝不进源码：搜索 key 只从 mcp/.env（YB_API_KEY）或进程环境读。
 *
 * 协议约定：stdout 只走 JSON-RPC（每行一条），所有日志走 stderr。
 * 注册（Qoder）：manage_app_mcp add，name=elexplorer-npc-mcp，
 *   config={type:"stdio", command:"node", args:["<abs>/mcp/server.mjs"]}（不含任何密钥）。
 * 自检：node mcp/test_client.mjs
 */

import {
  roster, npcContext, setRelation, normalizeNpc,
  npcAsk, npcGroundedReply, searchYuanbao, quotaControl,
} from './npc_core.mjs';
import { CHAR_CARDS, WORLD_BRIEF, SPOILER_GUARD } from '../story_bible.js';

const SERVER_INFO = { name: 'elexplorer-npc-mcp', version: '1.0.0' };
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const log = (...a) => { try { process.stderr.write('[npc-mcp] ' + a.join(' ') + '\n'); } catch (_) {} };

// ---------- 工具定义 ----------
const NPC_ENUM = ['luxi', 'aliu', 'lingyue'];
const TOOLS = [
  {
    name: 'npc_roster',
    description: '列出《Elexplorer》三少女（律析/阿琉/聆月）的角色卡、称呼、声口、世界观与剧透闸门。角色化回答前先读它，确保合乎世界观。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'npc_context',
    description: '取某 NPC 的当前上下文语境：关系值（trust/favor/combo/tension）、语气指令、最近记忆轮次与摘要。回答前用它做到合乎上下文。',
    inputSchema: {
      type: 'object',
      properties: { npc: { type: 'string', enum: NPC_ENUM, description: 'NPC id：luxi=律析 / aliu=阿琉 / lingyue=聆月（也接受中文名）' } },
      required: ['npc'], additionalProperties: false,
    },
  },
  {
    name: 'npc_set_relation',
    description: '调整某 NPC 的关系值（trust 信任 / favor 好感 / combo 连击），驱动 toneLine 语气反差（越信任越克制温柔，越张力越尖锐）。',
    inputSchema: {
      type: 'object',
      properties: {
        npc: { type: 'string', enum: NPC_ENUM },
        trust: { type: 'number', minimum: 0, maximum: 100 },
        favor: { type: 'number', minimum: 0, maximum: 100 },
        combo: { type: 'number', minimum: 0, maximum: 999 },
      },
      required: ['npc'], additionalProperties: false,
    },
  },
  {
    name: 'npc_ask',
    description: '让某 NPC 对玩家的话做角色化回答：注入世界观+角色卡+关系语气+最近记忆，守 ≤3 句/称呼/剧透闸门/第四面墙禁令，并后置校验必拉回主线。生成走 serve.py /llm/chat，不可用时本地模板兜底。会自动记一轮记忆。',
    inputSchema: {
      type: 'object',
      properties: {
        npc: { type: 'string', enum: NPC_ENUM },
        message: { type: 'string', description: '玩家说的话' },
        stage: { type: 'string', description: '当前场景（默认 浮空岛探索）' },
      },
      required: ['npc', 'message'], additionalProperties: false,
    },
  },
  {
    name: 'yuanbao_search',
    description: '调用腾讯云元宝搜索 SearchPro 联网搜索，返回网页结果（标题/摘要/来源/网址）。需在 mcp/.env 配 YB_API_KEY（sk- 开头）或进程环境 YB_API_KEY；未配置时返回明确提示——此时 Agent 可改用已启用的 yuanbao-search-mcp 连接器的 SearchPro 工具，再把结果传入 npc_grounded_reply 的 grounding。受免费额度熔断保护：本月额度用尽会自动禁用（用 yuanbao_quota 查看/重置）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索词（UTF-8 ≤1500 字节）' },
        mode: { type: 'integer', enum: [0, 1, 2], description: '0 公开网页 / 1 权威垂直 / 2 混合，默认 0' },
        cnt: { type: 'integer', enum: [10, 20, 30, 40, 50], description: '返回条数，默认 10' },
        site: { type: 'string', description: '站点过滤，如 zhihu.com' },
      },
      required: ['query'], additionalProperties: false,
    },
  },
  {
    name: 'npc_grounded_reply',
    description: '搜索接地的角色化回答：先拿外界事实（Agent 传入 grounding，或本工具调元宝搜索），再把事实当作「共鸣网残响」织进世界观+上下文做角色化回应——合乎世界观、合乎语境、且用到搜索结果，绝不破第四面墙。搜索失败自动降级为普通角色化回答。',
    inputSchema: {
      type: 'object',
      properties: {
        npc: { type: 'string', enum: NPC_ENUM },
        message: { type: 'string', description: '玩家说的话' },
        query: { type: 'string', description: '搜索词（缺省用 message）' },
        grounding: {
          type: ['array', 'string'],
          description: '可选：Agent 预先搜好的接地素材。数组（搜索结果对象，含 title/passage/url）或已整理文本。传入则不再自行搜索。',
          items: { type: 'object' },
        },
        stage: { type: 'string' },
        cnt: { type: 'integer', enum: [10, 20, 30, 40, 50] },
        mode: { type: 'integer', enum: [0, 1, 2] },
        site: { type: 'string' },
      },
      required: ['npc', 'message'], additionalProperties: false,
    },
  },
  {
    name: 'yuanbao_quota',
    description: '元宝搜索免费额度护栏（成本熔断）。因元宝搜索超额是静默按量计费（不会报错），本服务按本地计数在达到 YB_FREE_QUOTA（默认 2000/月，邀请码活动期可设 6000）时自动禁用搜索、绝不再打 API，跨月自动恢复。action=status（默认，查本月用量/剩余/是否禁用）/ reset（清零并解除禁用，用于新额度或新测试）/ disable（手动禁用）/ enable（解除手动禁用；若额度已用尽仍需 reset 或跨月）。注意：仅统计本服务调用，同一 key 在别处也用会低估账号真实用量；宿主连接器直连 SearchPro 不经此护栏。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'reset', 'disable', 'enable'], description: '默认 status' },
      },
      additionalProperties: false,
    },
  },
];

const TOOL_IMPL = {
  npc_roster: async () => ({ ok: true, ...roster() }),
  npc_context: async (a) => npcContext(a.npc),
  npc_set_relation: async (a) => {
    const id = normalizeNpc(a.npc);
    if (!id) return { ok: false, error: '未知 NPC：' + a.npc };
    return { ok: true, npc: id, relation: setRelation(id, a) };
  },
  npc_ask: async (a) => npcAsk(a),
  yuanbao_search: async (a) => searchYuanbao(a),
  npc_grounded_reply: async (a) => npcGroundedReply(a),
  yuanbao_quota: async (a) => quotaControl(a.action),
};

// ---------- 资源 ----------
function resourceList() {
  const out = [{ uri: 'elexplorer://worldview', name: '世界观（story_bible 同源）', mimeType: 'application/json', description: 'WORLD_BRIEF + 三少女角色卡 + 剧透闸门' }];
  for (const id of NPC_ENUM) {
    out.push({ uri: 'elexplorer://npc/' + id + '/context', name: CHAR_CARDS[id].name + ' · 上下文语境', mimeType: 'application/json', description: '关系值/语气/最近记忆' });
  }
  return out;
}
function resourceRead(uri) {
  if (uri === 'elexplorer://worldview') {
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ worldview: WORLD_BRIEF, spoilerGuard: SPOILER_GUARD, girls: roster().girls }, null, 2) }] };
  }
  const m = /^elexplorer:\/\/npc\/([^/]+)\/context$/.exec(uri || '');
  if (m) {
    const ctx = npcContext(m[1]);
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(ctx, null, 2) }] };
  }
  throw rpcError(-32602, '未知资源：' + uri);
}

// ---------- JSON-RPC 基础 ----------
function rpcError(code, message, data) { const e = new Error(message); e.code = code; e.data = data; return e; }
function ok(id, result) { return { jsonrpc: '2.0', id, result }; }
function err(id, code, message, data) {
  const e = { code, message }; if (data !== undefined) e.data = data;
  return { jsonrpc: '2.0', id: id == null ? null : id, error: e };
}

async function handle(msg) {
  const { id, method, params } = msg;
  const isNotification = id == null;
  switch (method) {
    case 'initialize': {
      const want = params && params.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(want) ? want : '2024-11-05';
      return ok(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
        serverInfo: SERVER_INFO,
      });
    }
    case 'notifications/initialized':
    case 'initialized':
      return null;
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, { tools: TOOLS });
    case 'tools/call': {
      const name = params && params.name;
      const impl = TOOL_IMPL[name];
      if (!impl) return err(id, -32602, '未知工具：' + name);
      try {
        const result = await impl(params.arguments || {});
        const isError = result && result.ok === false;
        return ok(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: !!isError });
      } catch (e) {
        log('tools/call 异常', name, String((e && e.message) || e));
        return ok(id, { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: String((e && e.message) || e) }) }], isError: true });
      }
    }
    case 'resources/list':
      return ok(id, { resources: resourceList() });
    case 'resources/read':
      try { return ok(id, resourceRead(params && params.uri)); }
      catch (e) { return err(id, e.code || -32602, String((e && e.message) || e)); }
    case 'prompts/list':
      return ok(id, { prompts: [] });
    case 'notifications/cancelled':
      return null;
    default:
      if (isNotification) return null;
      return err(id, -32601, '方法不支持：' + method);
  }
}

// ---------- stdio 传输（每行一条 JSON-RPC） ----------
let buf = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) {
      process.stdout.write(JSON.stringify(err(null, -32700, '解析错误')) + '\n');
      continue;
    }
    Promise.resolve(handle(msg)).then((reply) => {
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
    }).catch((e) => {
      log('handle 异常', String((e && e.message) || e));
      if (msg && msg.id != null) process.stdout.write(JSON.stringify(err(msg.id, -32603, '内部错误')) + '\n');
    });
  }
});
process.stdin.on('end', () => { log('stdin 关闭，退出'); process.exit(0); });
process.on('uncaughtException', (e) => { log('uncaught', String((e && e.stack) || e)); });
log('启动', SERVER_INFO.name, SERVER_INFO.version, '（stdout=协议, stderr=日志）');