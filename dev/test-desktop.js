'use strict';
/*
 * 在 Claude 桌面应用里用（问题表第 103 条，2027-01-01，lib/desktop.js、claude/skills/vk-band）。应用不真的起，按它给钩子的输入、环境变量来：
 *   终端面板的命令照平常的规矩查，到点不替用户点允许；照 launch.json 起服务的拦下；会话标题；没有状态栏时的用量
 *   多角度讨论连续没做成的出口、报没登录时说怎么配（终端里也管用）；体检那一行；mod 画什么、什么时候起进程
 * 真的 2.1.358 上的表现见 dev/probes/cc-band.js、cc-desktop.js。
 * 用法：node dev/test-desktop.js [旧版的 vibe-kit 目录]（给了就拿旧版跑，看哪些项不过）
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const H = require('./lib/harness');

const FROM = process.argv[2] && fs.existsSync(path.join(process.argv[2], 'kit')) ? process.argv[2] : null;
const SRC = FROM || H.SRC;
const TERM = 'mcp__terminal__run_in_terminal';
const need = (f) => { try { return require(f); } catch (e) { return null; } };
const denied = (o) => !!o && (o.decision === 'block' || (o.hookSpecificOutput || {}).permissionDecision === 'deny');
const hs = (o) => (o && o.hookSpecificOutput) || {};
const APP = { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' };
/** 带环境变量跑一个钩子：H.hook 在线程里跑，不收环境变量 */
const envHook = (h, name, input, env) => { const r = H.node(h, path.join(h.kit, 'hooks', name + '.js'), [], { cwd: input.cwd, input: JSON.stringify(input), env }); const s = r.out.trim(); if (!s) return null; try { return JSON.parse(s); } catch (e) { return { raw: s }; } };

(async () => {
  const h = H.makeHome('desk', FROM, { lessons: 'off', autoOnboard: false, commitMode: 'off' });
  const S = require(path.join(h.kit, 'lib', 'session.js'));
  let seq = 0;
  const tp = (...es) => H.transcript(path.join(h.root, 'tr-' + (++seq) + '.jsonl'), es);
  const proj = H.makeRepo(path.join(h.work, 'p'), { 'src/A.java': 'class A {}\n', '.gitignore': '.vibe/\n', 'package.json': '{"scripts":{"dev":"vite"}}\n' });
  const sub = H.makeRepo(path.join(h.work, 'p2'), { 'src/B.java': 'class B {}\n' });
  H.write(path.join(proj, 'src/A.java'), 'class A { int x; }\n');
  const bare = path.join(h.work, 'p.git'); fs.mkdirSync(bare, { recursive: true }); H.git(bare, ['init', '-q', '--bare']); H.git(proj, ['remote', 'add', 'origin', bare]); H.git(proj, ['push', '-q', '-u', 'origin', 'HEAD']);
  const pre = (tool, input, said, cwd) => H.hook(h, 'guard-commit', { session_id: 'd' + (++seq), cwd: cwd || proj, transcript_path: tp(H.tr.user(said || '看看这个类')), hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: 'u' + seq });

  H.section('终端面板：和 Bash 里一样查');
  for (const [c, re] of [['git push', /用户没说推送/], ['git add -A', /git add -A/], ['git commit -am "fix: 改"', /commit -a/], ['npm run dev', /devserver/]]) {
    const o = pre(TERM, { command: c, cwd: proj, title: 't' });
    H.ok('拦下：' + c, denied(o) && re.test(H.reasonOf(o)), o);
  }
  H.ok('读令牌照拦', denied(pre(TERM, { command: 'cat ~/.claude/vibe-kit/secrets.json' })));
  H.ok('平常的命令放行', !pre(TERM, { command: 'git status', cwd: proj }) && !pre(TERM, { command: 'npm test', cwd: proj }, '跑一下测试'));
  H.ok('用户说了推送：放行', !denied(pre(TERM, { command: 'git push', cwd: proj }, '推送')));
  const kitCmd = pre(TERM, { command: 'node "' + path.join(h.kit, 'tools', 'doctor.js') + '"', cwd: proj });
  H.ok('放行的不改写命令（应用要按原样给用户点头）', !kitCmd || !hs(kitCmd).updatedInput, kitCmd);
  H.ok('新标签在别的目录：按那个目录查', /p2/.test(H.reasonOf(pre(TERM, { command: 'git push --force', cwd: sub }, '推送 p2')) + 'p2') && denied(pre(TERM, { command: 'git add .', cwd: sub })));
  H.ok('别的 MCP 的终端命令照旧不按 Bash 查（第 48 条）', !pre('mcp__idea__execute_terminal_command', { command: 'git push' }));
  // 用掉的许可：推送一次一用
  {
    const sid = 'd-push'; const file = tp(H.tr.user('推送'));
    const j = (ev, id, extra) => Object.assign({ session_id: sid, cwd: proj, transcript_path: file, hook_event_name: ev, tool_name: TERM, tool_input: { command: 'git push', cwd: proj }, tool_use_id: id }, extra);
    const first = H.hook(h, 'guard-commit', j('PreToolUse', 'p1')); H.hook(h, 'after-tool', j('PostToolUse', 'p1', { tool_response: [{ type: 'text', text: 'tab_id: 3' }] }));
    const P = S.readState(sid + '-permissions'); const used = Object.values(P.actions || {}).find((a) => a.action === 'push');
    H.ok('推送的许可跑过就算用掉', !denied(first) && !!used && used.consumed === true, P);
  }
  const PT = fs.readFileSync(path.join(SRC, 'install.js'), 'utf8');
  H.ok('安装器给跑完的钩子登记了终端面板', /PostToolUse: \[\{ matcher: '[^']*mcp__terminal__run_in_terminal'/.test(PT));
  const ask = (input) => { const r = H.node(h, path.join(h.kit, 'hooks', 'ask-timeout.js'), [], { cwd: proj, input: JSON.stringify({ session_id: 'd-ask', cwd: proj, hook_event_name: 'PermissionRequest', tool_name: TERM, tool_input: input, transcript_path: tp(H.tr.user('看看')) }), env: { VIBE_KIT_ASK_TIMEOUT_MS: '300', VIBE_KIT_ASK_POLL_MS: '100' } }); try { return (JSON.parse(r.out).hookSpecificOutput || {}).decision || {}; } catch (e) { return { raw: r.out + r.err }; } };
  for (const c of ['git push origin main', 'Remove-Item -Recurse src', 'node devserver.js stop', 'python db.py exec']) { const d = ask({ command: c }); H.ok('确认框没人点，不替用户放：' + c, d.behavior === 'deny', d); }
  H.ok('平常的命令到点照旧放', ask({ command: 'npm test' }).behavior === 'allow');

  H.section('预览面板：照 launch.json 起服务的拦下');
  H.write(path.join(proj, '.claude/launch.json'), JSON.stringify({ version: '0.0.1', configurations: [{ name: 'web', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], port: 3000 }, { name: 'api', program: 'server.js' }, { name: 'up', url: 'http://localhost:31234' }] }).replace('{"name":"web"', '\n  // 前端\n  {"name":"web"'));
  const pv = (i) => pre('mcp__Claude_Browser__preview_start', i);
  const w = pv({ name: 'web' });
  H.ok('写名字的拦下（文件里带注释也认），说走 devserver、带上原来的命令、说面板怎么打开', denied(w) && /devserver\.js/.test(H.reasonOf(w)) && /npm run dev/.test(H.reasonOf(w)) && /只写 url/.test(H.reasonOf(w)), w);
  H.ok('写 program 的也拦', denied(pv({ name: 'api' })));
  H.ok('打开网址、接上已经在跑的、名字对不上的放行', !pv({ url: 'http://127.0.0.1:31234/' }) && !pv({ name: 'up' }) && !pv({ name: '没有' }));
  const start = (env) => String(hs(envHook(h, 'session-start', { session_id: 'd' + (++seq), cwd: proj, hook_event_name: 'SessionStart', source: 'startup' }, env)).additionalContext || '');
  H.ok('会话开头说清只用套件的', /桌面应用里。起服务只用 devserver\.js/.test(start(APP)) && /只写 url/.test(start(APP)));
  H.ok('终端里不说', !/桌面应用里。/.test(start({ CLAUDE_CODE_ENTRYPOINT: 'cli' })));

  H.section('会话标题');
  const HEAD = '| 顺序 | 变更 | 依赖 | 状态 |\n|---|---|---|---|\n';
  const pt = H.makeRepo(path.join(h.work, 'pt'), { 'pom.xml': '<project/>\n', '.gitignore': '.vibe/\n', 'openspec/plan.md': '# 计划\n\n## 订单\n\n探索记录：explore/订单.md\n\n' + HEAD + '| 1 | c2-api | | |\n', 'openspec/explore/订单.md': '# 探索\n\n## 还没定的\n\n无\n\n## change: c2-api\n\nx\n',
    'openspec/changes/c2-api/proposal.md': '## Why\n\nx\n', 'openspec/changes/c2-api/design.md': 'x\n', 'openspec/changes/c2-api/specs/a/spec.md': '## ADDED Requirements\n\n### Requirement: a\nx\n', 'openspec/changes/c2-api/tasks.md': '## 1. 做\n\n- [x] 1.1 一\n- [ ] 1.2 二\n' });
  const dir = path.join(pt, 'openspec', 'changes', 'c2-api');
  const say = (sid, title, env, prompt) => envHook(h, 'task-anchor', Object.assign({ session_id: sid, cwd: pt, transcript_path: tp(H.tr.user(prompt || '这里为什么这样写')), hook_event_name: 'UserPromptSubmit', prompt: prompt || '这里为什么这样写' }, title === undefined ? {} : { session_title: title }), env || APP);
  H.inFlow(h, 'dt1', [dir], true, 'apply');
  const t1 = say('dt1', '应用起的名');
  H.ok('进了流程：前面加变更名和第几步，原来的名字留在后面（复审 2）', hs(t1).sessionTitle === 'c2-api · 实施｜应用起的名', t1);
  H.ok('名字已经对了：不再设', !hs(say('dt1', 'c2-api · 实施｜应用起的名')).sessionTitle);
  H.write(path.join(dir, 'tasks.md'), '## 1. 做\n\n- [ ] 1.1 一\n'); H.inFlow(h, 'dt1', [dir], true, 'plan');
  { const t = hs(say('dt1', 'c2-api · 实施｜应用起的名')).sessionTitle; H.ok('换了一步：只换前面，原来的名字不重复', t === 'c2-api · 写需求｜应用起的名', t); }
  H.write(path.join(dir, 'tasks.md'), '## 1. 做\n\n- [x] 1.1 一\n- [x] 1.2 二\n');
  H.ok('用户改过名：不再动', !hs(say('dt1', '我起的名')).sessionTitle);
  H.inFlow(h, 'dt2', [dir], true, 'apply');
  H.ok('给模型的提醒还在，没被标题盖掉', (() => { const o = say('dt2'); return !!hs(o).sessionTitle && hs(o).hookEventName === 'UserPromptSubmit' && /vibe-kit 提醒/.test(hs(o).additionalContext); })());
  H.inFlow(h, 'dt3', [dir], true, 'apply');
  const cli = say('dt3', undefined, { CLAUDE_CODE_ENTRYPOINT: 'cli' });
  H.ok('终端里不设标题', !hs(cli).sessionTitle, cli);
  H.ok('没进流程不设', !hs(say('dt4', '应用起的名')).sessionTitle);

  H.section('没有状态栏：收工时记用量和真实的窗口');
  const big = (n) => { const e = H.tr.say ? H.tr.say('好') : { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '好' }] } }; const x = Array.isArray(e) ? e[0] : e; x.message.usage = { input_tokens: n }; x.version = '2.1.358'; x.timestamp = new Date().toISOString(); return x; };
  const stop = (sid, n, extra) => H.hook(h, 'verify-gate', Object.assign({ session_id: sid, cwd: sub, transcript_path: tp(H.tr.user('看看'), big(n)), hook_event_name: 'Stop', stop_hook_active: false, context_window: { context_window_size: 200000 } }, extra));
  stop('du1', 170000);
  const u1 = S.readState('du1');
  H.ok('记下用量、窗口、百分比', u1.used === 170000 && u1.windowSize === 200000 && u1.pct === 85, u1);
  const U = S.readState('usage'); const day = Object.values(U.days || {})[0] || {};
  H.ok('使用情况：到 70% 数一次，Claude Code 版本记上', (day.n || {})['ctx.70'] === 1 && JSON.stringify(day).includes('2.1.358'), day);
  S.writeState('du2', { pct: 10, peak: 10, used: 100000, size: 1000000, windowSize: 1000000, cwd: 'x', at: Date.now() });
  stop('du2', 170000);
  H.ok('状态栏刚记过的不改', S.readState('du2').used === 100000, S.readState('du2'));
  H.setConfig(h, { contextStrategy: 'handover', handoverAsk: 'ask', handoverPercent: 70 });
  const q = H.reasonOf(stop('du3', 170000));
  H.ok('选了"问我"：桌面应用里也问；说法是新开会话、按交接记录继续', /上下文已用 85%/.test(q) && /新开一个会话/.test(q) && /按交接记录继续/.test(q), q);
  const line = H.hook(h, 'task-anchor', { session_id: 'du1', cwd: sub, transcript_path: tp(H.tr.user('看看'), big(180000)), hook_event_name: 'UserPromptSubmit', prompt: '接着看' });
  H.ok('下一次开口：用量从会话记录里算，窗口用收工时记的', /已经用了 90%/.test(JSON.stringify(line)), line);
  H.setConfig(h, { contextStrategy: 'compact' });

  H.section('多角度讨论：没登录说怎么配，连续 3 次没做成不再拦');
  const bin = path.join(h.root, 'bin'); fs.mkdirSync(bin, { recursive: true });
  const fake = (name, body) => { H.write(path.join(bin, name + '.js'), "let s='';process.stdin.on('data',(c)=>{s+=c;}).on('end',()=>{" + body + "});"); const f = path.join(bin, name + '.cmd'); fs.writeFileSync(f, '@"' + process.execPath + '" "%~dp0' + name + '.js" %*\r\n'); return f; };
  const noLogin = fake('nologin', "console.log(JSON.stringify({type:'result',is_error:true,result:'Not logged in · Please run /login'}));process.exit(1)");
  const broken = fake('broken', "console.log(JSON.stringify({type:'result',is_error:true,result:'API Error: 502 bad gateway'}));process.exit(1)");
  const good = fake('good', "console.log(JSON.stringify({type:'result',is_error:false,result:JSON.stringify({items:[],summary:'x'}),usage:{output_tokens:5}}))");
  const px = H.makeRepo(path.join(h.work, 'px'), { 'pom.xml': '<project/>\n', '.gitignore': '.vibe/\n', 'openspec/plan.md': '# 计划\n\n## 发货\n\n探索记录：explore/发货.md\n\n' + HEAD + '| | d1 | | |\n', 'openspec/explore/发货.md': '# 探索\n\n## 还没定的\n\n无\n\n## 范围\n\n只改发货\n\n## change: d1\n\n发货接口\n' });
  const B = require(path.join(h.kit, 'lib', 'big-task.js')); const EP = require(path.join(h.kit, 'lib', 'explore-panel.js'));
  const task = () => B.tasks(px).find((t) => t.name === '发货'); const gate = () => EP.gateIssue(task(), { name: 'd1' });
  const go = (exe) => { const r = H.node(h, path.join(h.kit, 'tools', 'review.js'), ['run', '--mode', 'explore', '--task', '发货', '--project', px], { cwd: px, timeout: 120000, env: { VIBE_KIT_CLAUDE_EXE: exe } }); try { return JSON.parse(r.out.trim().split('\n').pop()); } catch (e) { return { raw: r.out + r.err }; } };
  const b1 = go(broken);
  H.ok('第 1 次连不上：照旧拦', b1.status === 'failed' && /多角度讨论/.test(gate()) && /第 1 次/.test(b1.next), b1);
  const a2 = go(broken);
  H.ok('别的错：说出原话，不说登录的事', /502/.test(JSON.stringify(a2.failed)) && !/settings\.json/.test(a2.next) && /多角度讨论/.test(gate()), a2);
  const a3 = go(broken);
  H.ok('第 3 次：说不再拦、交代里怎么写；新建提案放行', /不再拦/.test(a3.next) && /没过多角度讨论/.test(a3.next) && gate() === '', [a3, gate()]);
  {
    const sid = 'dx1'; H.inFlow(h, sid, [], true, 'plan');
    H.hook(h, 'pre-edit', { session_id: sid, cwd: px, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(px, 'openspec/changes/d1/proposal.md'), content: '## Why\n\nx\n' } });
    const rep = JSON.stringify(require(path.join(h.kit, 'lib', 'report.js')).stateOf({ session_id: sid }));
    H.ok('放行的记进收工报告', /没过多角度讨论/.test(rep), rep.slice(0, 600));
  }
  B.setTaskState(task(), { panelFails: null }); const a1 = go(noLogin);
  H.ok('没登录：说出原话，说在 settings.json 配什么，令牌不发到对话里；一次就不再拦，不叫它重跑（复审 3）', a1.status === 'failed' && /Not logged in/.test(JSON.stringify(a1.failed)) && /settings\.json/.test(a1.next) && /ANTHROPIC_AUTH_TOKEN/.test(a1.next) && /不要发到对话里/.test(a1.next) && gate() === '' && !/重来/.test(a1.next), a1);
  const a4 = go(good);
  H.ok('之后做成了：算讨论过，次数清掉', a4.status === 'completed' && !!(B.taskState(task()).panel || {}).at && !B.taskState(task()).panelFails, [a4, B.taskState(task())]);

  H.section('审查：没登录说怎么配');
  const rv = (exe) => { const r = H.node(h, path.join(h.kit, 'tools', 'review.js'), ['run', '--mode', 'code', '--project', proj, '--base', H.git(proj, ['rev-parse', 'HEAD']).out.trim()], { cwd: proj, timeout: 120000, env: { VIBE_KIT_CLAUDE_EXE: exe, VIBE_KIT_REVIEW_NO_RUN: undefined } }); try { return JSON.parse(r.out.trim().split('\n').pop()); } catch (e) { return { raw: r.out + r.err }; } };
  const r1 = rv(noLogin);
  H.ok('没登录：原因是原话，不是"没有 JSON"；说在 settings.json 配什么', r1.status === 'failed' && /Not logged in/.test(JSON.stringify(r1.lost)) && /ANTHROPIC_BASE_URL/.test(r1.next) && !/只补没交的/.test(r1.next), r1);

  H.section('体检：审查用的 claude');
  const doc = (env, settings) => { H.write(path.join(h.cfg, 'settings.json'), JSON.stringify(settings || {})); const r = H.node(h, path.join(h.kit, 'tools', 'doctor.js'), ['--json'], { cwd: proj, timeout: 120000, env: Object.assign({ ANTHROPIC_AUTH_TOKEN: undefined, ANTHROPIC_API_KEY: undefined, ANTHROPIC_BASE_URL: undefined, CLAUDE_CODE_OAUTH_TOKEN: undefined, CLAUDE_CODE_EXECPATH: process.execPath }, env) }); return r.out; };
  const d1 = doc(APP);
  H.ok('没配：提醒，说应用里的登录用不上', /审查用的 claude/.test(d1) && /用不上桌面应用里的登录/.test(d1), d1.slice(0, 1200));
  const d2 = doc(APP, { env: { ANTHROPIC_BASE_URL: 'http://gw.test', ANTHROPIC_AUTH_TOKEN: 'tok-SECRET-9' } });
  H.ok('配了：说用令牌，不显示令牌和地址', /脚本起的 claude 用令牌/.test(d2) && !/tok-SECRET-9|gw\.test/.test(d2), d2.slice(0, 1200));

  const d3 = doc(Object.assign({ CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1' }, APP), { env: { ANTHROPIC_AUTH_TOKEN: 'tok-SECRET-9' } });
  H.ok('应用把登录收着的：说配了也不算（复审 5）', /配也不算/.test(d3), d3.slice(0, 1200));

  H.section('输入框上面那几行（mod）');
  const mod = path.join(SRC, 'claude', 'skills', 'vk-band', 'hooks', 'register.js');
  if (!fs.existsSync(mod)) H.ok('有这个 mod', false);
  else {
    const copies = path.join(h.root, 'mod'); fs.mkdirSync(copies, { recursive: true }); let k = 0;
    const load = async () => { const f = path.join(copies, 'r' + (++k) + '.mjs'); fs.copyFileSync(mod, f); return import(pathToFileURL(f).href); };
    global.h = (type, props, ...kids) => ({ type, props: props || {}, kids });
    const flat = (n) => (n && n.kids ? n.kids.map(flat).join('') : String(n == null ? '' : n));
    /** 扮引擎：surfaces 是接着哪些画面，out 是 statusline.js 打印什么 */
    const engine = async (surfaces, out, opts) => {
      const o = opts || {}; const on = {}; const ran = []; const timers = []; let drawn = 0; let now = 1000;
      const $ = { session: { surfaces: async () => surfaces, cwd: async () => 'C:/w', id: async () => 's1', version: async () => ({ version: '2.1.358' }), usage: async () => ({ context: { window: 200000, tokens: 170000 } }) },
        process: { hookEnv: async () => ({ CLAUDE_PLUGIN_ROOT: 'C:/a b/.claude/skills/vk-band' }), run: async (argv, init) => { ran.push({ argv, init }); if (o.fail) throw new Error('起不来'); return { exitCode: o.code || 0, stdout: typeof out === 'function' ? out() : out, stderr: '' }; } },
        fs: { exists: async () => !o.noNode }, clock: { now: async () => now, every: (ms, fn) => { timers.push({ ms, fn }); return () => {}; } }, ui: { invalidate: () => { drawn++; }, resolve: () => ({ Box: 'Box', Text: 'Text' }) } };
      (await load()).register((ev, a, b) => { on[ev] = b || a; });
      const wait = () => new Promise((r) => setTimeout(r, 20));
      const fire = async (ev, e) => { const r = await on[ev]($, e || {}, async () => 'engine'); await wait(); return r; };
      return { fire, ran, timers, drawn: () => drawn, pass: (ms) => { now += ms; }, draw: (surface, props) => on['ui.render']($, { surface, props: props || {} }, () => 'engine'), wait };
    };
    const OUT = '\x1b[31m⚠ 上下文 85%\x1b[0m\x1b[2m │ \x1b[0mproj\x1b[2m (main)\x1b[0m │ 上下文 \x1b[31m████████\x1b[2m░░\x1b[0m \x1b[31m85%\x1b[0m\n订单：c2-api 1组●\n';
    const a = await engine(['desktop'], OUT); await a.fire('session.start');
    const tree = a.draw('desktop');
    H.ok('应用里：照状态栏的几行画，进度条的方块去掉，颜色带上', tree.type === 'Box' && tree.kids.length === 2 && flat(tree.kids[1]) === '订单：c2-api 1组●' && !/[█░\x1b]/.test(flat(tree)) && /85%/.test(flat(tree)) && tree.kids[0].kids[0].props.color === 'error', JSON.stringify(tree));
    const inp = JSON.parse(a.ran[0].init.stdin);
    H.ok('喂给状态栏的：会话号、目录、真实的窗口和用量；用自带的 Node，在套件目录里跑', inp.session_id === 's1' && inp.context_window.context_window_size === 200000 && inp.context_window.current_usage.input_tokens === 170000 && a.ran[0].argv.includes('.\\vk-node.cmd') && !a.ran[0].argv.some((x) => / /.test(x)) && /vibe-kit$/.test(a.ran[0].init.cwd), a.ran[0]);
    H.ok('同一次会话里终端那一面不画', a.draw('terminal') === 'engine' && a.draw('desktop', { hasSurvey: true }) === 'engine');
    const n0 = a.ran.length; await a.timers[0].fn(); await a.wait(); const idle = a.ran.length - n0;
    a.pass(30000); await a.timers[0].fn(); await a.wait(); const after30 = a.ran.length - n0;
    await a.fire('turn.start'); const n1 = a.ran.length; await a.timers[0].fn(); await a.wait();
    H.ok('闲着 30 秒才刷新一次，做着事每次都刷新；没变的不重画', idle === 0 && after30 === 1 && a.ran.length === n1 + 1 && a.drawn() === 1, [idle, after30, a.ran.length - n1, a.drawn()]);
    const t = await engine(['terminal'], OUT); await t.fire('session.start'); await t.fire('turn.start', {}); await t.fire('turn.complete', {});
    H.ok('终端里：不起进程、不定时、不画', !t.ran.length && !t.timers.length && t.draw('terminal') === 'engine');
    const l = await engine([], OUT); await l.fire('session.start'); H.ok('没有画面接着（claude -p）：不起进程', !l.ran.length && !l.timers.length);
    const bad = await engine(['desktop'], OUT, { fail: true }); const r = await bad.fire('session.start');
    H.ok('状态栏跑不起来：不画，不影响会话', r === 'engine' && bad.draw('desktop') === 'engine');
    {
      // 真的用 cmd 跑一遍这条命令：Claude Code 给子进程设的这个变量会让 cmd 不到当前目录里找（复审 1）
      const d = path.join(h.root, 'nn'); H.write(path.join(d, 'vk-node.cmd'), '@echo ran %1\r\n');
      const c = H.run(h, a.ran[0].argv[0], a.ran[0].argv.slice(1), { cwd: d, env: { NoDefaultCurrentDirectoryInExePath: '1' } });
      H.ok('自带 Node 的那条命令真的跑得起来', c.code === 0 && /ran statusline\.js/.test(c.out), c);
    }
    const nn = await engine(['desktop'], OUT, { noNode: true }); await nn.fire('session.start'); H.ok('没有自带的 Node：用电脑上的', nn.ran[0].argv[0] === 'node');
    // 真的状态栏打印的，拆得开、不留颜色码
    const real = H.node(h, path.join(h.kit, 'statusline.js'), [], { cwd: pt, input: JSON.stringify({ session_id: 'dt1', cwd: pt, workspace: { current_dir: pt }, context_window: { context_window_size: 200000, used_percentage: 85, current_usage: { input_tokens: 170000 } } }) }).out;
    const parts = (await load()).parts; const text = real.split('\n').filter(Boolean).map((x) => parts(x).map((p) => p.text).join(''));
    H.ok('真的状态栏的输出：步骤条在，没有颜色码', text.some((x) => /c2-api/.test(x)) && !/\x1b/.test(text.join('')) && /85%/.test(text[0]), text);
  }

  H.section('安装、卸载');
  {
    const u = H.freshHome('desk-inst'); const ins = H.node(u, path.join(SRC, 'install.js'), ['--no-open'], { cwd: u.root, timeout: 180000 });
    const d = path.join(u.cfg, 'skills', 'vk-band');
    H.ok('装进技能目录，不列成技能', ins.code === 0 && fs.existsSync(path.join(d, '.claude-plugin', 'plugin.json')) && fs.existsSync(path.join(d, 'hooks', 'register.js')) && !/\/vk-band/.test(ins.out), ins.out.slice(-800));
    const un = H.node(u, path.join(u.cfg, 'vibe-kit', 'install.js'), ['--uninstall'], { cwd: u.root, timeout: 180000 });
    H.ok('卸载收回', un.code === 0 && !fs.existsSync(d), un.out.slice(-600));
  }
  H.done('在桌面应用里用');
})().catch((e) => { console.log('出错：' + ((e && e.stack) || e)); H.cleanup(); process.exit(1); });
