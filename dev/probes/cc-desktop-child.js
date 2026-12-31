'use strict';
/*
 * 探测：在 Claude 桌面应用的会话里，套件的审查（脚本起 claude -p）连不连得上模型（2027-01-01，仓库主人问"claude desktop使用时无需调用claude cli来完成审查工作吧"）。
 * 看三样：
 *   1. 会话里跑的命令看得到哪些 ANTHROPIC_*（应用给会话的认证，传不传给它起的程序）；
 *   2. 用户目录里没有登录、没有配网关，claude -p 报什么；
 *   3. settings.json 的 env 里配了网关，claude -p 走不走它（会话的环境变量里已经有一个 ANTHROPIC_BASE_URL）。
 * 桌面应用那一头由脚本扮，网关是假的，令牌是编的。应用自己配第三方网关时到底怎么把认证交给会话，这里看不出来。
 * 用法：node dev/probes/cc-desktop-child.js <版本号 | claude.exe>
 */
const fs = require('fs');
const path = require('path');
const { H, exeOf, brief, reply, fakeGateway, claudeEnv, runFor } = require('./common');

const EXE = exeOf(process.argv[2]);
/** 一次两个一起跑（8 GB 内存），结果按原来的顺序印 */
async function lanes(list, fn) { const out = []; let i = 0; await Promise.all([0, 1].map(async () => { while (i < list.length) { const n = i++; out[n] = await fn(...list[n]); } })); out.forEach((x) => console.log('  ' + x)); }
/** 外面那个会话的变量去掉，只留要扮的 */
function clean(env) { for (const k of Object.keys(env)) if (/^(CLAUDE_(?!CONFIG_DIR|CODE_GIT_BASH_PATH)|CLAUDECODE$|CLAUDE_AGENT)/.test(k)) delete env[k]; return env; }
// 和 kit/lib/review-runner.js 的 askClaude 一样的参数
const REVIEW = (settings) => ['-p', 'PROBE', '--output-format', 'json', '--settings', settings, '--no-session-persistence', '--tools', '', '--strict-mcp-config'];

(async () => {
  console.log('===== ' + EXE + ' =====');
  const desk = { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' };
  console.log('\n== 1. 认证放在会话的环境变量里（ANTHROPIC_AUTH_TOKEN），会话里跑的命令看得到什么');
  await lanes([['只有入口名', desk], ['加 PROVIDER_MANAGED_BY_HOST', Object.assign({ CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1' }, desk)], ['加 HAS_HOST_AUTH_REFRESH', Object.assign({ CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: '1' }, desk)]], async (name, extra) => {
    let tool = ''; let asked = false; const tools = [];
    const gw = await fakeGateway((b, res) => {
      const all = JSON.stringify(b.messages || []); const m = /VARS:([^"]*?):END/.exec(all.slice(all.indexOf('tool_result')));
      tools.push((b.tools || []).map((x) => x.name).length);
      if (asked && m) tool = m[1];
      if (!asked && (b.tools || []).some((x) => x.name === 'Bash')) { asked = true; return reply(b, res, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo "VARS:$(env | cut -d= -f1 | grep -E "^ANTHROPIC|OAUTH|API_KEY" | sort | tr "\\n" " "):END"', description: '列变量名' } }, 'tool_use'); }
      reply(b, res, { type: 'text', text: 'PROBE-OK' }, 'end_turn');
    });
    const h = H.freshHome('pdchild');
    const r = await runFor(EXE, ['-p', 'PROBE', '--output-format', 'json', '--allowedTools', 'Bash'], { cwd: h.root, env: Object.assign(clean(claudeEnv(h, gw.port)), extra) }, 60);
    gw.close();
    return name + '：' + (tool || '没跑到（每个请求的工具数 ' + tools.join('、') + '），' + brief(r.out + r.err, 300));
  });
  // 会话的环境变量里那个地址指一个没人听的端口：走了它就连不上，看得出来
  const dead = 'http://127.0.0.1:9';
  console.log('\n== 2、3. 审查那样起 claude -p（会话传下来的环境变量里没有令牌）');
  await lanes([
    ['用户目录里什么都没配', false, {}],
    ['settings.json 的 env 配了网关，会话带着同一个地址', true, {}],
    ['settings.json 的 env 配了网关，会话带着别的地址', true, { ANTHROPIC_BASE_URL: dead }],
    ['同上，加 PROVIDER_MANAGED_BY_HOST', true, { ANTHROPIC_BASE_URL: dead, CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1' }],
    ['会话带着别的地址，不带入口名那几个变量（对照：终端）', true, { ANTHROPIC_BASE_URL: dead, CLAUDE_CODE_ENTRYPOINT: null, CLAUDE_CODE_CHILD_SESSION: null, CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: null }],
  ], async (name, configured, extra) => {
    const hits = [];
    const gw = await fakeGateway((b, res, req) => { hits.push(req.headers.authorization || req.headers['x-api-key'] || '没有认证头'); reply(b, res, { type: 'text', text: 'PROBE-OK' }, 'end_turn'); });
    const h = H.freshHome('pdchild');
    fs.writeFileSync(path.join(h.cfg, 'settings.json'), JSON.stringify(configured ? { env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + gw.port, ANTHROPIC_AUTH_TOKEN: 'from-settings' } } : {}));
    const settings = path.join(h.root, 's.json'); fs.writeFileSync(settings, JSON.stringify({ disableAllHooks: true }));
    const env = Object.assign(clean(claudeEnv(h, gw.port)), { CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: '1', CLAUDE_CODE_MAX_RETRIES: '0', ANTHROPIC_AUTH_TOKEN: null }, desk, extra);
    for (const k of Object.keys(env)) if (env[k] === null) delete env[k];
    const r = await runFor(EXE, REVIEW(settings), { cwd: h.root, env }, 60);
    gw.close();
    let j = null; try { j = JSON.parse(r.out.trim().split(/\r?\n/).filter(Boolean).pop()); } catch (e) { /* 原样印 */ }
    return name + '：退出码 ' + r.code + '，' + brief(j ? j.result : r.out + r.err, 260) + '；到假网关 ' + hits.length + ' 次' + (hits.length ? '（' + brief(hits.join('、'), 80) + '）' : '');
  });
  H.done('桌面会话里起 claude -p');
})().catch((e) => { console.log('出错：' + ((e && e.stack) || e)); H.cleanup(); process.exit(2); });
