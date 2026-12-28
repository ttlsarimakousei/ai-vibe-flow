'use strict';
/*
 * 探测：换了 Claude Code 版本，发给网关的请求本身变了什么。只看 -p 的请求，连假网关，假用户目录，不装套件。
 *   auth   只设 ANTHROPIC_AUTH_TOKEN，和别的认证来源同时在的时候，带不带 x-api-key（更新日志 2.1.353）
 *   model  不指定模型、--model opus / sonnet / haiku、不认识的名字：实际发的模型名、effort、max_tokens
 *   cut    不认识的模型名，回复写到输出上限被截（stop_reason 是 max_tokens），接着写的那次请求 max_tokens 是多少；网关嫌大回 400 时怎么办（更新日志 2.1.326、2.1.329、2.1.330）
 *   tools  一开始给模型哪些工具，设 ENABLE_TOOL_SEARCH=false 以后呢（更新日志 2.1.304：网关后面默认开工具搜索，一部分工具要先搜才有）
 * 用法：node dev/probes/cc-request.js <版本号 | claude.exe> [只看哪几项，逗号分开，默认全看]
 */
const fs = require('fs');
const path = require('path');
const { H, exeOf, brief, isMain, reply, fakeGateway, claudeEnv, runFor } = require('./common');

const EXE = exeOf(process.argv[2]);
const ONLY = String(process.argv[3] || 'auth,model,cut,tools').split(',');
const UNKNOWN = 'Qwen3-Flash-Next';

/** 跑一次 -p，返回主会话的各个请求 [{ body, headers }]，外加 result（最后给用户的话）。cuts：前几次回复按"写到输出上限"收尾；refuse：max_tokens 超过 65536 的回 400，正文是它给的 */
async function ask({ args, env, settings, claudeJson, cuts, refuse }) {
  const h = H.freshHome('prq');
  const proj = H.makeRepo(path.join(h.root, 'w', 'proj'), { 'README.md': '# x\n' });
  for (const f of [path.join(h.cfg, '.claude.json'), path.join(h.home, '.claude.json')]) fs.writeFileSync(f, JSON.stringify(Object.assign({ hasCompletedOnboarding: true }, claudeJson)));
  fs.writeFileSync(path.join(h.cfg, 'settings.json'), JSON.stringify(Object.assign({ permissions: { disableAutoMode: 'disable' } }, settings), null, 2));
  const got = [];
  const gw = await fakeGateway((body, res, req) => {
    if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn');
    got.push({ body, headers: req.headers });
    if (refuse && body.max_tokens > 65536) { got.refused = (got.refused || 0) + 1; res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify(refuse(body))); }
    return got.length - (got.refused || 0) <= (cuts || 0) ? reply(body, res, { type: 'text', text: '写到一半' }, 'max_tokens') : reply(body, res, { type: 'text', text: '好了' }, 'end_turn');
  });
  const r = await runFor(EXE, ['-p', '说句话', '--output-format', 'json'].concat(args || []), { cwd: proj, env: claudeEnv(h, gw.port, Object.assign({ CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, env)) }, 45);
  gw.close();
  try { const j = JSON.parse(r.out.trim().split(/\r?\n/).filter(Boolean).pop()); got.result = (j.is_error ? '报错：' : '') + brief(j.result, 200); } catch (e) { got.result = '没有结果，退出码 ' + r.code + '：' + brief(r.err || r.out, 200); }
  return got;
}

const PARTS = {
  async auth() {
    console.log('[认证头] 都设了 ANTHROPIC_AUTH_TOKEN 和自定义的 ANTHROPIC_BASE_URL');
    for (const [name, o] of [
      ['没有别的', {}],
      ['~/.claude.json 里存着以前登录的 primaryApiKey', { claudeJson: { primaryApiKey: 'sk-ant-probe-primary' } }],
      ['settings.json 里有 apiKeyHelper', { settings: { apiKeyHelper: 'echo probe-helper-key' } }],
      ['另设 ANTHROPIC_CUSTOM_HEADERS=x-api-key: …', { env: { ANTHROPIC_CUSTOM_HEADERS: 'x-api-key: probe-custom' } }],
    ]) { const r = (await ask(o))[0]; console.log('    ' + name + '：authorization=' + (r ? r.headers.authorization || '没有' : '没收到请求') + '；x-api-key=' + (r ? r.headers['x-api-key'] || '没有' : '')); }
  },
  async model() {
    console.log('[模型名]');
    for (const [name, args, env] of [['不指定', [], {}], ['--model opus', ['--model', 'opus'], {}], ['--model sonnet', ['--model', 'sonnet'], {}], ['--model haiku', ['--model', 'haiku'], {}], ['ANTHROPIC_MODEL=' + UNKNOWN, [], { ANTHROPIC_MODEL: UNKNOWN }]]) {
      const r = (await ask({ args, env }))[0]; const b = r ? r.body : {};
      console.log('    ' + name + ' → ' + b.model + '，effort ' + ((b.output_config || {}).effort || '没有') + '，max_tokens ' + b.max_tokens);
    }
  },
  async cut() {
    console.log('[写到输出上限以后] 模型 ' + UNKNOWN);
    for (const [name, env] of [['什么都不设', {}], ['CLAUDE_CODE_MAX_OUTPUT_TOKENS=32000', { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000' }]]) {
      const r = await ask({ cuts: 2, env: Object.assign({ ANTHROPIC_MODEL: UNKNOWN }, env) });
      console.log('    ' + name + '：各次请求的 max_tokens ' + r.map((x) => x.body.max_tokens).join(' → '));
    }
    for (const [name, refuse] of [
      ['官方接口的报错格式', (b) => ({ type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: ' + b.max_tokens + ' > 65536, which is the maximum allowed number of output tokens for ' + b.model } })],
      ['别家网关的报错格式', (b) => ({ error: { message: 'max_tokens is too large: ' + b.max_tokens + '. This model supports at most 65536 completion tokens.', type: 'invalid_request_error', code: 'invalid_value' } })],
    ]) {
      const r = await ask({ cuts: 1, refuse, env: { ANTHROPIC_MODEL: UNKNOWN } });
      console.log('    网关只收 65536 以内的，' + name + '：各次请求的 max_tokens ' + r.map((x) => x.body.max_tokens).join(' → ') + '；最后：' + r.result);
    }
  },
  async tools() {
    console.log('[工具]');
    for (const [name, env] of [['默认', {}], ['ENABLE_TOOL_SEARCH=false', { ENABLE_TOOL_SEARCH: 'false' }]]) {
      const r = (await ask({ env: Object.assign({ CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' }, env) }))[0]; const t = r ? r.body.tools : [];
      console.log('    ' + name + '：' + t.length + ' 个，' + t.map((x) => x.name + (x.defer_loading ? '(后加载)' : '')).join('、'));
    }
  },
};
(async () => {
  console.log('===== ' + EXE + ' =====');
  for (const p of ONLY) if (PARTS[p]) await PARTS[p]();
  H.cleanup();
  process.exit(0);
})().catch((e) => { console.log('出错：' + ((e && e.stack) || e)); H.cleanup(); process.exit(2); });
