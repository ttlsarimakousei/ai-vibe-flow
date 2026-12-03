'use strict';
/*
 * 内网导出的议题（2026-12-03 17:54，7 条，docs/feedback-20261203.md）：
 *   #529 不走 OpenSpec 的会话，没人答的时候不把范围滚大：收工不把只记了一条 revisions.md 当成在做整个变更；审查只审这次改的文件；
 *        到点只在这一轮请求里定；审查、"改不改"那一问到点后只让改已经改过的文件
 *   #523、#524 git status 慢的电脑上，git add 和 git commit 串在一条里不再"读不出提交文件"；真读不出时说怎么办，不超时放行
 *   #525—#528 提交检查、算指纹起的 git 少了，都进用时明细；仓库根记一天
 * 用法：node dev/test-feedback1203.js [旧版的 vibe-kit 目录]（给了就拿旧版跑，看哪些项不过）
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const H = require('./lib/harness');

const FROM = process.argv[2] && fs.existsSync(path.join(process.argv[2], 'kit')) ? process.argv[2] : null;
const fwd = (f) => String(f).split(path.sep).join('/');

(async () => {
  const h = H.makeHome('t1203', FROM, { askTimeoutMin: 10 });
  const KITP = fwd(h.kit);
  let seq = 0;
  const tp = (entries) => H.transcript(path.join(h.root, 'tr-' + (++seq) + '.jsonl'), entries);
  const S = require(path.join(h.kit, 'lib', 'session.js'));
  const p = H.makeRepo(path.join(h.work, 'p'), { 'pom.xml': '<project/>\n', 'mng/Changepwd.java': 'class Changepwd {}\n', 'exchange/UserController.java': 'class UserController {}\n', '.gitignore': '.vibe/\n' });
  const ch = path.join(p, 'openspec/changes/fix-pentest-findings');
  H.write(path.join(ch, 'proposal.md'), '## Why\n\n渗透整改\n');
  H.write(path.join(ch, 'design.md'), '## 验收用例\n\n- AC-01 x\n');
  H.write(path.join(ch, 'specs/x/spec.md'), '## ADDED Requirements\n');
  H.write(path.join(ch, 'tasks.md'), '## 1. 实现\n\n- [x] 1.1 改 exchange/UserController.java：加管理员校验\n- [x] 1.2 改 mng/Changepwd.java：参数化\n');
  H.write(path.join(ch, 'revisions.md'), '# 修订\n');
  H.git(p, ['add', '-A']); H.git(p, ['commit', '-qm', 'docs: 初始']);
  const day = (Date.now() - 86400000) / 1000; fs.utimesSync(path.join(ch, 'tasks.md'), day, day);

  const ASK = '复测的漏洞：/api/changepwd.do 有 SQL 注入，修一下';
  const code = path.join(p, 'mng/Changepwd.java'); const other = path.join(p, 'exchange/UserController.java'); const rev = path.join(ch, 'revisions.md');
  const edit = (f) => H.tr.ran('Edit', { file_path: f, old_string: 'a', new_string: 'b' }, 'ok');
  fs.writeFileSync(code, 'class Changepwd { }\n');
  fs.appendFileSync(rev, '\n## 2026-12-03\n起因：用户要求\n');
  const stop = (sid, es) => H.reasonOf(H.hook(h, 'verify-gate', { session_id: sid, cwd: p, hook_event_name: 'Stop', transcript_path: tp(es) }));
  const bash = (sid, command, es, cwd) => H.reasonOf(H.hook(h, 'guard-commit', { session_id: sid, cwd: cwd || p, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, transcript_path: tp(es) }));
  const pre = (sid, f, es) => H.reasonOf(H.hook(h, 'pre-edit', { session_id: sid, cwd: p, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: f, old_string: 'class', new_string: 'class ' }, transcript_path: tp(es) }));
  const runAsk = (sid, input) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(h.kit, 'hooks', 'ask-timeout.js')], { cwd: p, env: H.envFor(h, { VIBE_KIT_ASK_TIMEOUT_MS: '800', VIBE_KIT_ASK_POLL_MS: '150' }), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; c.stdout.on('data', (x) => { out += x; });
    const timer = setTimeout(() => { try { c.kill(); } catch (e) { /* 已经退了 */ } }, 60000);
    c.on('close', () => { clearTimeout(timer); let o = null; try { o = JSON.parse(out); } catch (e) { o = null; } resolve(String((((o || {}).hookSpecificOutput || {}).decision || {}).message || out)); });
    c.stdin.end(JSON.stringify(Object.assign({ session_id: sid, cwd: p, hook_event_name: 'PermissionRequest', permission_mode: 'default', tool_name: 'AskUserQuestion' }, input)));
  });
  const q = (question, labels) => ({ questions: [{ question, header: 'x', multiSelect: false, options: labels.map((label) => ({ label, description: '' })) }] });
  /** 问了一句、到点没人答：返回交代的话和之后的会话记录 */
  const timedOut = async (sid, es, input) => {
    const id = 'toolu_' + (++seq); const asked = es.concat([H.tr.call('AskUserQuestion', input, id)]);
    const msg = await runAsk(sid, { tool_input: input, transcript_path: tp(asked) });
    return { msg, es: asked.concat([H.tr.result(id, msg, true), H.tr.say('我定了。')]) };
  };
  const Q_REVIEW = q('本次修改要不要做代码审查？', ['审（推荐）', '不用']);
  const Q_FIX = q('r1（交换端人员列表另两个入口无管理员校验）改不改？', ['改（推荐）', '不改']);
  const whole = 'node "' + KITP + '/tools/review.js" run --change fix-pentest-findings --mode code --point change --project "' + fwd(p) + '"';
  const plainRun = 'node "' + KITP + '/tools/review.js" run --mode code --project "' + fwd(p) + '" --base HEAD';

  H.section('#529 收工：只往 revisions.md 记了一条，不当成在做整个变更');
  {
    const s1 = stop('p-1', [H.tr.user(ASK), edit(code), edit(rev), H.tr.say('改好了')]);
    H.ok('按"本次代码已修改"问，不说变更的任务做完了、不提验收用例', /本次代码已修改/.test(s1) && !/任务全部做完|按验收用例/.test(s1), s1);
    H.ok('问的时候给了只审这次改动的命令，写明不带 --change', /不带 --change/.test(s1) && /run --mode code --project "[^"]*\/p" --base/.test(s1), s1);
    const s2 = stop('p-2', [H.tr.user(ASK), edit(code), edit(path.join(ch, 'tasks.md')), H.tr.say('改好了')]);
    H.ok('改了它的 tasks.md：照旧算在做那个变更', /fix-pentest-findings/.test(s2), s2);
    S.writeState('p-3-flow', { on: true, stage: 'apply', at: Date.now(), changes: [] });
    const s3 = stop('p-3', [H.tr.user(ASK), edit(code), edit(rev), H.tr.say('改好了')]);
    H.ok('在流程里的会话：照旧算在做那个变更，不按"本次代码已修改"问', !/本次代码已修改/.test(s3), s3);
    S.writeState('p-4-flow', { on: false, at: Date.now(), changes: [S.normKey(ch)] });
    const s4 = stop('p-4', [H.tr.user(ASK), edit(code), H.tr.say('改好了')]);
    H.ok('退出流程以后做别的：不带以前在流程里做过的变更', /本次代码已修改/.test(s4) && !/任务全部做完/.test(s4), s4);
  }

  H.section('#529 到点：只在这一轮请求里定');
  const base = [H.tr.user(ASK), edit(code)];
  const r = await timedOut('p-10', base, Q_REVIEW);
  H.ok('审查那一问到点：写明只审改过的文件、不带 --change，别的按不改', /不带 --change/.test(r.msg) && /按不改/.test(r.msg) && /Changepwd\.java/.test(r.msg), r.msg);
  H.ok('还是让它自己定、还说这一轮直接跑', /这一问你自己定/.test(r.msg) && /这一轮直接跑/.test(r.msg), r.msg);
  H.ok('到点后去审整个变更：拦，给出只审这次改动的命令', /不审整个变更/.test(bash('p-10', whole, r.es)) && /--base/.test(bash('p-10', whole, r.es)), bash('p-10', whole, r.es));
  H.ok('到点后加 --all：拦', /不加 --all/.test(bash('p-10', plainRun + ' --all', r.es)));
  H.ok('到点后审这次的改动：不拦', bash('p-10', plainRun, r.es) === '', bash('p-10', plainRun, r.es));

  H.section('#529 到点后只让改已经改过的文件');
  {
    H.ok('没改过的文件：拦', /已经改过的文件之外不动/.test(pre('p-10', other, r.es)), pre('p-10', other, r.es));
    H.ok('改过的文件：不拦', pre('p-10', code, r.es) === '', pre('p-10', code, r.es));
    H.ok('新建一个代码文件：拦', /之外不动/.test(H.reasonOf(H.hook(h, 'pre-edit', { session_id: 'p-10', cwd: p, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(p, 'mng/New.java'), content: 'class New {}\n' }, transcript_path: tp(r.es) }))));
    H.ok('.vibe 里的过程文件：不拦', !/之外不动/.test(pre('p-10', path.join(p, '.vibe/tmp/x/a.js'), r.es)));
    const r2 = await timedOut('p-10', r.es, Q_FIX);
    H.ok('"r1 改不改"再到点：锁不放宽', /之外不动/.test(pre('p-10', other, r2.es)), pre('p-10', other, r2.es));
    const list = (H.read(path.join(p, '.vibe/auto-decisions.json')) || '');
    H.ok('没让改的文件记进"替你定的事"，只记一次', (list.match(/要改 exchange\/UserController\.java/g) || []).length === 1, list.slice(-600));
    H.ok('用户再开口：不拦', pre('p-10', other, r2.es.concat([H.tr.user('UserController 也改一下')])) === '');
    const aq = q('r1 怎么办？', ['改', '不改']);
    const answered = r2.es.concat([H.tr.call('AskUserQuestion', aq, 'toolu_an'), H.tr.result('toolu_an', 'User has answered your questions: "r1 怎么办？"="改"')]);
    H.ok('用户回来答了提问框：不拦', pre('p-10', other, answered) === '', pre('p-10', other, answered));
    const n = await timedOut('p-11', [H.tr.user('复测的漏洞：Changepwd.java 和 UserController.java 都有注入，修一下'), edit(code)], Q_REVIEW);
    H.ok('用户这一轮点了名的文件：不拦', pre('p-11', other, n.es) === '', pre('p-11', other, n.es));
    const m = await timedOut('p-12', base, q('参数为空时怎么处理？', ['返回 400', '当成空串']));
    H.ok('做到一半的取舍（不是审查、改不改）：不锁', pre('p-12', other, m.es) === '' && !/钩子只让改/.test(m.msg), m.msg);
    H.ok('但也写明顺带发现的按不改', /按不改/.test(m.msg), m.msg);
    // 复审 R1：只是带了这些字样的取舍，不锁
    for (const [what, input] of [['"审核"是业务词', q('审核状态字段用哪种类型？', ['tinyint（推荐）', 'varchar'])], ['"审查"是业务词', q('审查结论存哪张表？', ['新建一张（推荐）', '并进原来的'])], ['选项"不改动现有逻辑"', q('老数据怎么兼容？', ['加默认值（推荐）', '不改动现有逻辑'])], ['"r1 版本"', q('r1 版本的接口要保留吗？', ['保留（推荐）', '去掉'])]]) {
      const z = await timedOut('p-15-' + (++seq), base, input);
      H.ok('做到一半的取舍，' + what + '：不锁', !/钩子只让改/.test(z.msg), z.msg);
    }
    const r4 = await timedOut('p-16', base, q('r4（恢复 RSA 后 SSO 改密会失败）怎么处理？', ['改 exchange（推荐）', '留着']));
    H.ok('带审查编号、问怎么处理：锁', /钩子只让改/.test(r4.msg), r4.msg);
    const e0 = await timedOut('p-13', [H.tr.user(ASK)], q('顺带发现的 getDistrictDept 也有注入，怎么修？', ['一起改（推荐）', '先不改']));
    H.ok('还没改过代码就到点：不锁（不然这件事做不下去），写明顺带发现的按不改', pre('p-13', code, e0.es) === '' && /按不改/.test(e0.msg), e0.msg);
    S.writeState('p-14-flow', { on: true, stage: 'apply', at: Date.now(), changes: [S.normKey(ch)] });
    const f = await timedOut('p-14', base, Q_FIX);
    H.ok('在流程里的会话到点：照旧，不锁、记进 revisions.md', !/按不改/.test(f.msg) && /revisions\.md/.test(f.msg) && !/之外不动/.test(pre('p-14', other, f.es)), f.msg);
  }

  H.section('#529 用户说了审查：点名要审的变更才审整个');
  {
    const said = (text) => [H.tr.user(ASK), edit(code), H.tr.say('改好了'), H.tr.user(text)];
    H.ok('只说"审查一下"：不审整个变更，让它问', /用户没点名要审 fix-pentest-findings/.test(bash('p-20', whole, said('审查一下'))), bash('p-20', whole, said('审查一下')));
    H.ok('说"审查一下 fix-pentest-findings"：不拦', !/没点名/.test(bash('p-21', whole, said('审查一下 fix-pentest-findings'))), bash('p-21', whole, said('审查一下 fix-pentest-findings')));
    const aq = q('审查多大？', ['审查 fix-pentest-findings 整个变更', '只审这次改的']);
    const picked = said('先别急').concat([H.tr.call('AskUserQuestion', aq, 'toolu_pk'), H.tr.result('toolu_pk', 'User has answered your questions: "审查多大？"="审查 fix-pentest-findings 整个变更"')]);
    H.ok('提问框选了审整个变更：不拦', !/没点名/.test(bash('p-22', whole, picked)), bash('p-22', whole, picked));
    H.ok('点过名以后说"再审一次"：不拦', !/没点名/.test(bash('p-23', whole, said('审查一下 fix-pentest-findings').concat([H.tr.say('审完了'), H.tr.user('再审一次')]))));
    H.ok('会话自己没改过代码、说"审查一下"：不拦', !/没点名/.test(bash('p-24', whole, [H.tr.user('审查一下')])), bash('p-24', whole, [H.tr.user('审查一下')]));
    const docs = [H.tr.user('把 tasks.md 的 1.2 改清楚，再审查'), edit(code), edit(path.join(ch, 'tasks.md'))];
    H.ok('会话改过它的需求文档：不拦（收工会催它）', !/没点名/.test(bash('p-25', whole, docs)), bash('p-25', whole, docs));
  }

  H.section('#529 不带 --change 的审查只收这个会话改过的文件');
  {
    fs.writeFileSync(other, 'class UserController { }\n');
    const sid = '11111111-2222-4333-8444-555555555555';
    const f = path.join(h.cfg || path.dirname(h.kit), 'projects', 'p', sid + '.jsonl'); H.transcript(f, [H.tr.user(ASK), edit(code)]);
    const prep = (args, env) => { const o = H.node(h, path.join(h.kit, 'tools', 'review.js'), ['prepare', '--mode', 'code', '--project', p, '--base', 'HEAD'].concat(args || []), { cwd: p, env: Object.assign({ VIBE_KIT_REVIEW_NO_RUN: '1', CLAUDE_CODE_SESSION_ID: sid }, env) }); let j = null; try { j = JSON.parse(String(o.stdout || o.out || o).trim().split('\n').pop()); } catch (e) { j = null; } return { j, raw: o }; };
    const scopeText = (x) => ((x.j && x.j.pending) || []).map((y) => H.read(y.scope) || H.read(y.scope.replace(/\.md$/, '.prompt.md')) || '').join('\n');
    const a = prep();
    H.ok('只收会话改过的', /Changepwd\.java/.test(scopeText(a)) && !/UserController\.java/.test(scopeText(a)), scopeText(a).slice(0, 600) || JSON.stringify(a.raw).slice(0, 600));
    const b = prep(['--all']);
    H.ok('--all：两个都收', /Changepwd\.java/.test(scopeText(b)) && /UserController\.java/.test(scopeText(b)), scopeText(b).slice(0, 600) || JSON.stringify(b.raw).slice(0, 600));
    const c = prep([], { CLAUDE_CODE_SESSION_ID: '' });
    H.ok('认不出是哪个会话：照旧按仓库的改动收', /UserController\.java/.test(scopeText(c)), scopeText(c).slice(0, 600) || JSON.stringify(c.raw).slice(0, 600));
    const RR = require(path.join(h.kit, 'lib', 'review-runner.js'));
    H.ok('认不出会话的写进 excluded，说清按全部改动审', !!RR.materials && RR.materials({ cwd: p, mode: 'code', base: 'HEAD' }, null).excluded.some((x) => x.wide), RR.materials ? '' : '没导出 materials');
    H.transcript(f, [H.tr.user(ASK), edit(path.join(p, 'pom.xml'))]);
    const d = prep();
    H.ok('基线之后改过的都不是这个会话改的：说清楚，不当成没问题', /都不是这个会话/.test(JSON.stringify(d.raw)), JSON.stringify(d.raw).slice(0, 600));
    H.git(p, ['checkout', '--', 'exchange/UserController.java']);
  }

  H.section('#529 恢复、压缩之后的本机事实：不在流程里的写明没在做那些变更');
  {
    const W = require(path.join(h.kit, 'lib', 'workflow.js'));
    const t = W.brief(p, { session_id: 'p-30', cwd: p });
    H.ok('写明用户没点名不接着做、不审', /fix-pentest-findings/.test(t) && /没在做这些变更/.test(t), t);
    H.ok('在流程里的不写', !/没在做这些变更/.test(W.brief(p, { session_id: 'p-3', cwd: p })));
  }

  H.section('#523、#524 git status 慢，add 和 commit 串在一条里也读得出');
  {
    H.setConfig(h, { commitMode: 'ask' });
    const g = H.makeRepo(path.join(h.work, 'g'), { 'src/Foo.java': 'a\n', 'openspec/changes/c1/proposal.md': '## Why\n\nx\n' });
    const G = fwd(g); H.write(path.join(g, 'src/Foo.java'), 'b\n');
    const slow = (sec) => { const f = path.join(h.root, 'slow' + sec + '.sh'); fs.writeFileSync(f, '#!/bin/sh\nsleep ' + sec + '\nprintf "t\\0/\\0"\n'); H.git(g, ['config', 'core.fsmonitor', fwd(f)]); };
    const both = 'git -C ' + G + ' add src/Foo.java && git -C ' + G + ' commit -m "fix: 改 foo"';
    slow(4);
    const r4 = bash('g-1', both, [H.tr.user('改一下 foo')], g);
    H.ok('一条 git 要 4 秒：照常按提交方式问，不说读不出', /提交方式是"询问"/.test(r4) && !/读不出/.test(r4), r4);
    slow(14);
    const t0 = Date.now();
    const r14 = bash('g-2', both + ' ', [H.tr.user('改一下 foo')], g);
    H.ok('一条 git 十几秒都没回来：拦下说读不出、让拆成两条，不超时放行', /读不出/.test(r14) && /拆成两条/.test(r14), r14 || '（放行了）');
    H.ok('在 12 秒的钩子预算里说完', Date.now() - t0 < 14500, Date.now() - t0);
    H.git(g, ['config', '--unset', 'core.fsmonitor']);
    await H.sleep(Math.max(0, 15000 - (Date.now() - t0)));
    // 同一条命令里 add 的路径：大小写、目录、通配符都认得出要提交的文件
    const Gg = require(path.join(h.kit, 'lib', 'guard-git.js'));
    H.write(path.join(g, 'openspec/changes/c1/proposal.md'), '## Why\n\ny\n');
    for (const [what, arg] of [['目录', 'openspec'], ['特殊写法', "':(glob)openspec/**/proposal.md'"], ['通配符', 'openspec/changes/*/proposal.md'], ['文件', 'openspec/changes/c1/proposal.md']]) {
      const x = bash('g-3-' + what, 'git -C ' + G + ' add ' + arg + ' && git -C ' + G + ' commit -m "docs: 提案 c1"', [H.tr.user('改一下提案')], g);
      H.ok('add ' + what + '：认得出是提案提交', /提案提交要单独确认/.test(x), x);
    }
    H.ok('导出了共用的读法', typeof Gg.stagedFiles === 'function');
  }

  H.section('#525—#528 少起几条 git，都进用时明细，结果不变');
  {
    const g = H.makeRepo(path.join(h.work, 'n'), { 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n', 'd.txt': 'd\n', '改名前.txt': '一段足够长的内容，改名以后还认得出是同一个文件\n'.repeat(5) });
    H.write(path.join(g, 'a.txt'), 'a2\n'); H.write(path.join(g, 'b.txt'), 'b2\n'); H.git(g, ['add', 'b.txt']); H.write(path.join(g, 'b.txt'), 'b3\n');
    fs.unlinkSync(path.join(g, 'c.txt')); H.git(g, ['rm', '-q', 'd.txt']); H.git(g, ['mv', '改名前.txt', '改名后.txt']); H.write(path.join(g, 'x/新 文件.txt'), 'n\n');
    const W = require(path.join(h.kit, 'lib', 'workspace.js'));
    const list = (args) => require('child_process').execFileSync('git', ['-C', g].concat(args), { encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean).sort();
    const st = W.status ? W.status(g) : { staged: [], changed: [], untracked: [] };
    const same = (a, b) => JSON.stringify(a.slice().sort()) === JSON.stringify(b);
    H.ok('暂存的和 diff --cached 一样（改名的是新名字）', same(st.staged, list(['diff', '--cached', '--name-only', '-z'])), [st.staged, list(['diff', '--cached', '--name-only', '-z'])]);
    H.ok('工作区改过的和 diff 一样', same(st.changed, list(['diff', '--name-only', '-z'])), [st.changed, list(['diff', '--name-only', '-z'])]);
    H.ok('没跟踪的和 ls-files --others 一样', same(st.untracked, list(['ls-files', '--others', '--exclude-standard', '-z'])), [st.untracked, list(['ls-files', '--others', '--exclude-standard', '-z'])]);

    const tr = path.join(h.root, 'trace'); fs.mkdirSync(tr);
    const count = (cmd, text) => {
      for (const f of fs.readdirSync(tr)) fs.unlinkSync(path.join(tr, f));
      H.node(h, path.join(h.kit, 'hooks', 'guard-commit.js'), [], { cwd: g, input: JSON.stringify({ session_id: 'n-' + (++seq), cwd: g, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd }, transcript_path: tp([H.tr.user(text)]) }), env: { GIT_TRACE2_EVENT: fwd(tr), VIBE_KIT_NO_GIT_CACHE: undefined } });
      return fs.readdirSync(tr).length;
    };
    const two = 'git -C ' + fwd(g) + ' add a.txt && git -C ' + fwd(g) + ' commit -m "fix: 改 a"';
    const n1 = count(two, '改一下，改完提交');
    H.ok('add && commit 第一次：最多 6 条 git（以前 10 条）', n1 > 0 && n1 <= 6, n1);
    S.updateState('git-epoch', (o) => { o.n = (Number(o.n) || 0) + 1; });
    const n2 = count(two, '改一下，改完提交');
    H.ok('改过文件以后再来：最多 3 条（仓库根、哈希种类、换行设置不再问）', n2 > 0 && n2 <= 3, n2);
    const n3 = count('git -C ' + fwd(g) + ' commit -m "fix: 改 b"', '改一下');
    H.ok('单独 commit：1 条（以前 diff --cached 跑两次）', n3 === 1, n3);

    const I = require(path.join(h.kit, 'lib', 'invocation.js'));
    const keep = process.env.VIBE_KIT_NO_GIT_CACHE; delete process.env.VIBE_KIT_NO_GIT_CACHE;
    const cp = require('child_process'); const orig = cp.execFileSync;
    const sub = path.join(g, 'x');
    const top = () => S.normKey(I.run(() => W.rootOf(sub), { budgetMs: 12000 }));
    H.ok('子目录的仓库根', top() === S.normKey(g), top());
    S.updateState('git-cache', (o) => { for (const k of Object.keys(o)) o[k].at -= 3600000; });
    H.ok('过了一小时：仓库根还记着', Object.values(S.readState('git-cache')).some((x) => x.near), S.readState('git-cache'));
    H.git(sub, ['init', '-q']);
    H.ok('子目录自己 git init 了：记下的作废', top() === S.normKey(sub), top());
    cp.execFileSync = orig; if (keep !== undefined) process.env.VIBE_KIT_NO_GIT_CACHE = keep;

    let timeline = '';
    I.run(() => { const T = require(path.join(h.kit, 'lib', 'tidy.js')); T.isTracked(path.join(g, 'a.txt')); try { const e = I.budgetError(); timeline = String(e.timeline); } catch (e) { timeline = ''; } }, { budgetMs: 12000 });
    H.ok('过程文件检查起的 git 也进用时明细', /Git ls-files/.test(timeline), timeline);
  }
  H.done('20261203 议题 #523—#529');
})().catch((e) => { H.ok('异常', false, e.stack); H.done('20261203 议题 #523—#529'); });
