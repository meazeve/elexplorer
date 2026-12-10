#!/usr/bin/env node
/**
 * NPC MCP 自检客户端（零依赖）：spawn server.mjs，走完整 MCP 握手并实调工具。
 * 用法：node mcp/test_client.mjs
 * 覆盖：initialize / tools/list / resources/list / npc_roster / npc_context /
 *       npc_set_relation / npc_ask（真 /llm/chat）/ yuanbao_search（未配置→降级）/
 *       npc_grounded_reply（Agent 传入 grounding→真 /llm/chat 接地回答）/
 *       yuanbao_quota（免费额度熔断：status/disable/enable/reset）。
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
// 用临时状态目录，避免自检污染真实 mcp/state（记忆/关系值）
const STATE_TMP = mkdtempSync(join(tmpdir(), 'npc-mcp-test-'));
const child = spawn(process.execPath, [join(HERE, 'server.mjs')], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, ELEX_MCP_STATE_DIR: STATE_TMP },
});
child.stderr.on('data', (d) => process.stderr.write('[server] ' + d.toString()));

let buf = ''; const pending = new Map(); let nextId = 1;
child.stdout.on('data', (d) => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch (_) { continue; }
    if (m.id != null && pending.has(m.id)) {
      const { resolve, reject, timer } = pending.get(m.id);
      clearTimeout(timer); pending.delete(m.id);
      if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
    }
  }
});
function send(method, params, timeoutMs = 90000) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('timeout ' + method)); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
  });
}
function notify(method, params) { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); }
function callTool(name, args) {
  return send('tools/call', { name, arguments: args }).then((r) => {
    const txt = r && r.content && r.content[0] && r.content[0].text;
    let parsed = null; try { parsed = JSON.parse(txt); } catch (_) {}
    return { isError: !!(r && r.isError), parsed, txt };
  });
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra ? ' → ' + extra : '')); }
}

async function main() {
  console.log('=== 1. initialize ===');
  const init = await send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  check('protocolVersion 协商', !!init.protocolVersion, JSON.stringify(init.protocolVersion));
  check('serverInfo', init.serverInfo && init.serverInfo.name === 'elexplorer-npc-mcp');
  check('tools capability', !!(init.capabilities && init.capabilities.tools));
  notify('notifications/initialized', {});

  console.log('=== 2. tools/list & resources/list ===');
  const tl = await send('tools/list', {});
  const names = (tl.tools || []).map((t) => t.name);
  check('7 个工具齐全', ['npc_roster', 'npc_context', 'npc_set_relation', 'npc_ask', 'yuanbao_search', 'npc_grounded_reply', 'yuanbao_quota'].every((n) => names.includes(n)), names.join(','));
  check('每个工具有 inputSchema', (tl.tools || []).every((t) => t.inputSchema && t.inputSchema.type === 'object'));
  const rl = await send('resources/list', {});
  check('worldview 资源', (rl.resources || []).some((r) => r.uri === 'elexplorer://worldview'));
  const rr = await send('resources/read', { uri: 'elexplorer://worldview' });
  const wv = JSON.parse(rr.contents[0].text);
  check('worldview 含共鸣网', /共鸣网/.test(wv.worldview || ''));
  check('worldview 含三少女', (wv.girls || []).length === 3);

  console.log('=== 3. npc_roster / npc_context ===');
  const roster = await callTool('npc_roster', {});
  check('roster ok', roster.parsed && roster.parsed.ok === true);
  check('roster 三少女', roster.parsed && (roster.parsed.girls || []).length === 3);
  const ctx = await callTool('npc_context', { npc: '律析' });
  check('中文名归一化→luxi', ctx.parsed && ctx.parsed.npc === 'luxi');
  check('context 含关系/语气', ctx.parsed && ctx.parsed.relation && typeof ctx.parsed.relation.tone === 'string');

  console.log('=== 4. npc_set_relation 驱动语气（toneLine 先看张力，张力=100-好感*0.6-连击*1.2）===');
  const tense = await callTool('npc_set_relation', { npc: 'luxi', trust: 0, favor: 0, combo: 0 });
  const cold = await callTool('npc_set_relation', { npc: 'luxi', trust: 10, favor: 50, combo: 40 });
  const warm = await callTool('npc_set_relation', { npc: 'luxi', trust: 80, favor: 80, combo: 20 });
  check('零好感零连击→张力高·尖锐', tense.parsed && /尖锐|冷淡|带刺/.test(tense.parsed.relation.tone), tense.parsed && tense.parsed.relation.tone);
  check('低张力低好感→疏离·公事公办', cold.parsed && /疏离|毒舌|公事公办/.test(cold.parsed.relation.tone), cold.parsed && cold.parsed.relation.tone);
  check('低张力高信任好感→克制温柔', warm.parsed && /温柔/.test(warm.parsed.relation.tone), warm.parsed && warm.parsed.relation.tone);

  console.log('=== 5. npc_ask（真 /llm/chat，serve.py 须在跑）===');
  const ask = await callTool('npc_ask', { npc: 'aliu', message: '我今天练琴练得好累，有点想放弃' });
  check('ask ok', ask.parsed && ask.parsed.ok === true, ask.txt && ask.txt.slice(0, 160));
  if (ask.parsed && ask.parsed.ok) {
    check('reply 非空', !!ask.parsed.reply);
    check('≤3 句', (ask.parsed.reply.match(/[。！？!?…]/g) || []).length <= 3, ask.parsed.reply);
    check('命中主线', ask.parsed.meta && ask.parsed.meta.mainline === true);
    check('给了支线', ask.parsed.meta && ask.parsed.meta.side === true);
    check('含称呼「搭档」', /搭档/.test(ask.parsed.reply), ask.parsed.reply);
    check('无第四面墙工程词', !/AI|人工智能|模型|提示词|prompt|程序|代码|系统|参数/.test(ask.parsed.reply), ask.parsed.reply);
    console.log('     台词：' + ask.parsed.reply + '  [source=' + ask.parsed.meta.source + ' ms=' + ask.parsed.meta.ms + ']');
  }

  console.log('=== 6. 上下文记忆：第二轮应注入第一轮 ===');
  const ctx2 = await callTool('npc_context', { npc: 'aliu' });
  check('记忆已记一轮', ctx2.parsed && ctx2.parsed.memory && ctx2.parsed.memory.turns.length >= 1);
  check('digest 含玩家原话', ctx2.parsed && /练琴|累/.test(ctx2.parsed.memory.digest || ''), ctx2.parsed && ctx2.parsed.memory.digest);

  console.log('=== 7. yuanbao_search 未配置→优雅降级 ===');
  const search = await callTool('yuanbao_search', { query: '腾讯云 元宝搜索' });
  check('搜索调用不崩溃', search.parsed != null);
  if (search.parsed && search.parsed.ok === false) {
    check('未配置时给明确提示', /未配置|YB_API_KEY/.test(search.parsed.error || ''), search.parsed.error);
    console.log('     （预期：mcp/.env 未填 key → 降级提示。填 key 后此工具真实联网。）');
  } else if (search.parsed && search.parsed.ok) {
    check('已配置→有结果', Array.isArray(search.parsed.results));
    console.log('     搜索结果数：' + search.parsed.results.length);
  }

  console.log('=== 8. npc_grounded_reply（Agent 传入 grounding→真接地回答）===');
  const grounding = [
    { title: '腾讯云元宝搜索 SearchPro 接口文档', url: 'https://cloud.tencent.com/document/product/wsa', site: 'cloud.tencent.com', passage: 'SearchPro 是联网搜索 API，根据查询词返回相关网页内容，支持 Mode/Cnt/Site/Freshness 参数。' },
    { title: '共鸣网与残响回收', url: 'https://example.com/lore', site: 'example.com', passage: 'Elexplorer 是最后一个没掉线的节点，负责回收掉线节点的回声缓存。' },
  ];
  const gr = await callTool('npc_grounded_reply', { npc: 'lingyue', message: '外面的世界现在怎么样了？', grounding });
  check('grounded ok', gr.parsed && gr.parsed.ok === true, gr.txt && gr.txt.slice(0, 160));
  if (gr.parsed && gr.parsed.ok) {
    check('groundingUsed=true', gr.parsed.groundingUsed === true);
    check('search.source=agent', gr.parsed.search && gr.parsed.search.source === 'agent');
    check('reply 非空且 ≤3 句', !!gr.parsed.reply && (gr.parsed.reply.match(/[。！？!?…]/g) || []).length <= 3, gr.parsed.reply);
    check('含称呼「旅人」', /旅人/.test(gr.parsed.reply), gr.parsed.reply);
    check('无工程词/网址', !/AI|模型|搜索|网页|http|prompt|系统/.test(gr.parsed.reply), gr.parsed.reply);
    console.log('     台词：' + gr.parsed.reply + '  [source=' + gr.parsed.meta.source + ']');
  }

  console.log('=== 9. yuanbao_quota 免费额度护栏（纯协议，无需 key/网络）===');
  const q0 = await callTool('yuanbao_quota', { action: 'status' });
  check('quota status ok', q0.parsed && q0.parsed.ok === true && !!q0.parsed.quota, q0.txt && q0.txt.slice(0, 160));
  check('默认 guard=on/limit2000/allowed', q0.parsed && q0.parsed.quota.guard === true && q0.parsed.quota.limit === 2000 && q0.parsed.quota.allowed === true, q0.parsed && q0.parsed.quota);
  const qd = await callTool('yuanbao_quota', { action: 'disable' });
  check('disable→manualDisabled/!allowed', qd.parsed && qd.parsed.quota.manualDisabled === true && qd.parsed.quota.allowed === false);
  const qe = await callTool('yuanbao_quota', { action: 'enable' });
  check('enable→解除手动禁用/allowed', qe.parsed && qe.parsed.quota.manualDisabled === false && qe.parsed.quota.allowed === true);
  const qr = await callTool('yuanbao_quota', { action: 'reset' });
  check('reset→used0/!disabled', qr.parsed && qr.parsed.quota.used === 0 && qr.parsed.quota.disabled === false);

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  child.stdin.end();
  setTimeout(() => {
    try { child.kill(); } catch (_) {}
    try { rmSync(STATE_TMP, { recursive: true, force: true }); } catch (_) {}
    process.exit(fail ? 1 : 0);
  }, 300);
}

main().catch((e) => { console.error('客户端异常：', e); try { child.kill(); } catch (_) {} process.exit(1); });