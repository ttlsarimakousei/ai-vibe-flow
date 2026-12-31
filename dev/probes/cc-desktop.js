'use strict';
/*
 * 探测：Claude 桌面应用的 Code 页里，套件的钩子还作不作数（2026-12-31，仓库主人问"vk套件能适配Claude Desktop吗"）。
 * 桌面应用自己带一份 Claude Code，用 Agent SDK 的方式起它：标准输入输出走 stream-json，要用户点头的事发 can_use_tool 给应用，应用画框。
 * 这里照同样的方式起，应用那一头由脚本扮：收到 can_use_tool 先不答（用户不在），或者过两秒答。没有真的打开桌面应用，画面长什么样看不出来。
 * 看四样：开口钩子拦下 /vk-config 时应用收到什么；提问框没人答，PermissionRequest 钩子到点能不能收掉、应用那头的框撤不撤；用户答了照不照用户的；状态栏脚本跑不跑。
 * 用法：node dev/probes/cc-desktop.js <版本号 | claude.exe>
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { H, exeOf, brief, isMain, reply, fakeGateway, claudeEnv, killTree } = require('./common');

const EXE = exeOf(process.argv[2]);
const PORT = 18799;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lastText = (body) => { const m = (body.messages || []).slice(-1)[0] || {}; return typeof m.content === 'string' ? m.content : (m.content || []).map((c) => c.text || (typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join(' '))).join(' '); };
const ask = (id, q) => ({ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: q, header: '选', multiSelect: false, options: [{ label: '甲（推荐）', description: 'a' }, { label: '乙', description: 'b' }] }] } });

(async () => {
  const main = []; let n = 0;
  const gw = await fakeGateway((body, res) => {
    if (!isMain(body)) return reply(body, res, { type: 'text', text: 'ok' }, 'end_turn', 3000);
    const t = lastText(body); main.push(t); n++;
    if (/问一次没人答/.test(t)) return reply(body, res, ask('toolu_a' + n, '走哪条路？'), 'tool_use', 3000);
    if (/问一次有人答/.test(t)) return reply(body, res, ask('toolu_b' + n, '用哪个颜色？'), 'tool_use', 3000);
    if (/改个文件/.test(t)) return reply(body, res, { type: 'tool_use', id: 'toolu_c' + n, name: 'Write', input: { file_path: path.join(proj, 'src/New.java'), content: 'class New {}\n' } }, 'tool_use', 3000);
    reply(body, res, { type: 'text', text: 'PROBE-OK' }, 'end_turn', 3000);
  });
  const h = H.freshHome('pdesk');
  const inst = H.node(h, path.join(H.SRC, 'install.js'), ['--no-open'], { cwd: h.root, timeout: 180000 });
  const proj = H.makeRepo(path.join(h.root, 'w', 'proj'), { 'pom.xml': '<project/>\n', 'src/A.java': 'class A {}\n', '.gitignore': '.vibe/\n' });
  console.log('===== ' + EXE + '；安装退出码 ' + inst.code + ' =====');
  for (const f of [path.join(h.cfg, '.claude.json'), path.join(h.home, '.claude.json')]) fs.writeFileSync(f, JSON.stringify({ hasCompletedOnboarding: true, projects: { [proj.split(path.sep).join('/')]: { hasTrustDialogAccepted: true } } }));
  const env = claudeEnv(h, gw.port, { VIBE_KIT_ASK_TIMEOUT_MS: '6000', VIBE_KIT_ASK_EXPLORE_TIMEOUT_MS: '6000', VIBE_KIT_ASK_POLL_MS: '300', VIBE_KIT_CONFIG_PORT: String(PORT), VIBE_KIT_NO_BROWSER: '1', VIBE_KIT_CONFIG_NOBODY_MS: '60000' });
  // 探测可能就跑在桌面应用的会话里：把外面那个会话的变量都去掉，只留要扮的
  for (const k of Object.keys(env)) if (/^(CLAUDE_(?!CONFIG_DIR|CODE_GIT_BASH_PATH)|CLAUDECODE$|CLAUDE_AGENT)/.test(k)) delete env[k];
  env.CLAUDE_CODE_ENTRYPOINT = 'claude-desktop';
  const p = spawn(EXE, ['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio', '--setting-sources', 'user,project,local'], { cwd: proj, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const seen = []; let buf = ''; let err = ''; let onAsk = null;
  const send = (o) => p.stdin.write(JSON.stringify(o) + '\n');
  const t0 = Date.now(); const at = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';
  p.stderr.on('data', (d) => { err += d; });
  p.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1); let j; try { j = JSON.parse(l); } catch (e) { continue; }
      seen.push(Object.assign({ _at: at() }, j));
      if (j.type === 'control_request' && j.request && j.request.subtype === 'can_use_tool' && onAsk) onAsk(j);
    }
  });
  const user = (text) => send({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' });
  const turn = async (text, secs) => { const from = seen.length; user(text); for (let i = 0; i < secs * 10; i++) { await sleep(100); if (seen.slice(from).some((x) => x.type === 'result')) break; } return seen.slice(from); };
  const show = (list) => list.filter((x) => !['stream_event', 'rate_limit_event'].includes(x.type)).map((x) => '  ' + x._at + ' ' + x.type + (x.subtype ? '/' + x.subtype : '') + (x.request ? ' ' + x.request.subtype + ' ' + (x.request.tool_name || '') : '') + ' ' + brief(x.type === 'assistant' || x.type === 'user' ? JSON.stringify(x.message.content) : x.result || x.content || x.message || x.request_id || '', 330)).join('\n');
  const allow = (j, input) => send({ type: 'control_response', response: { subtype: 'success', request_id: j.request_id, response: { behavior: 'allow', updatedInput: input || j.request.input } } });
  send({ type: 'control_request', request_id: 'init1', request: { subtype: 'initialize', hooks: null } });
  await sleep(2500);

  let before = main.length;
  console.log('\n== /vk-config\n' + show(await turn('/vk-config', 40))); console.log('  发给模型的请求：' + (main.length - before) + ' 个');
  console.log('\n== 普通一句话\n' + show(await turn('你好', 40)));
  onAsk = null;
  console.log('\n== 提问框，用户不在（钩子 6 秒到点）\n' + show(await turn('问一次没人答', 40)));
  console.log('  模型收到的：' + brief(main.slice(-1)[0], 260));
  onAsk = (j) => { if (j.request.tool_name === 'AskUserQuestion') setTimeout(() => allow(j, Object.assign({}, j.request.input, { answers: { '用哪个颜色？': '乙' } })), 2000); else allow(j); };
  console.log('\n== 提问框，用户 2 秒后选了"乙"\n' + show(await turn('问一次有人答', 40)));
  console.log('  模型收到的：' + brief(main.slice(-1)[0], 260));
  console.log('\n== 改了代码就收工（收工检查该拦一次）\n' + show(await turn('改个文件', 60)));
  console.log('  模型最后收到的：' + brief(main.slice(-1)[0], 300));
  await sleep(1500);
  const S = path.join(h.kit, 'state'); const ses = path.join(S, 'session');
  const files = fs.existsSync(ses) ? fs.readdirSync(ses).flatMap((s) => fs.readdirSync(path.join(ses, s)).map((f) => s.slice(0, 8) + '/' + f)) : [];
  console.log('\n状态栏脚本跑过吗（跑过会记 state.json 的 pct）：' + files.join(' ') + ' | ' + files.filter((f) => /state\.json$/.test(f)).map((f) => brief(H.read(path.join(ses, fs.readdirSync(ses).find((s) => s.startsWith(f.split('/')[0])), f.split('/')[1])), 200)).join(' '));
  console.log('钩子出错的反馈：' + (fs.existsSync(path.join(h.kit, 'feedback')) ? fs.readdirSync(path.join(h.kit, 'feedback')).filter((f) => /\.md$/.test(f)).join('、') || '没有' : '没有'));
  console.log('stderr：' + brief(err, 300));
  p.stdin.end(); await sleep(1500); if (p.exitCode === null) killTree(p.pid);
  try { process.kill(JSON.parse(fs.readFileSync(path.join(S, 'config-page.json'), 'utf8')).pid); } catch (e) { /* 已经退了 */ }
  gw.close(); H.done('桌面模式探测');
})().catch((e) => { console.log('出错：' + ((e && e.stack) || e)); H.cleanup(); process.exit(2); });
