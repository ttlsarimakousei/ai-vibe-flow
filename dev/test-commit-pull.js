'use strict';
/*
 * 每次提交前先拉代码（仓库主人 2026-12-29 定的，lib/commit-pull.js，docs/feedback-20261229-4.md）。远端是临时目录里的裸仓库。
 *   没取过的提交拦下、给出命令；取过了、几笔连着提交的放行；落后的叫它合进来；和没提交的改动撞上了先问用户，用户开过口才放行
 *   照提示一步步做，每种状态都走得到提交成功：pull.rebase、merge.autostash、assume-unchanged、别的脏文件（复审 1—4）
 *   规范写着不许变基的用合并；用户说"你自己处理"不算他自己处理；暂存过的先取消暂存再合（2027-01-01，对比审查时查出的）
 *   没配远端、没有对应的远端分支、正在解决冲突、连不上远端的不卡住
 * 用法：node dev/test-commit-pull.js [旧版的 vibe-kit 目录]（给了就拿旧版跑，看哪些项不过）
 */
const fs = require('fs');
const path = require('path');
const H = require('./lib/harness');

const FROM = process.argv[2] && fs.existsSync(path.join(process.argv[2], 'kit')) ? process.argv[2] : null;
const h = H.makeHome('tcp', FROM, { lessons: 'off', autoOnboard: false, commitMode: 'off' });
const denied = (o) => !!o && (o.decision === 'block' || (o.hookSpecificOutput || {}).permissionDecision === 'deny');
const PULL = /提交前先拉/;
const fwd = (p) => p.replace(/\\/g, '/');
let seq = 0;

/** 裸仓库 + 我的克隆 + 同事的克隆；我这里 src/A.java 有没提交的改动。只真建一次，之后拷（建一次要好几秒） */
let tpl = null;
function setup() {
  const n = ++seq; if (!tpl) tpl = build(0);
  const at = (k) => path.join(h.work, k + n); for (const k of ['bare', 'me', 'mate']) fs.cpSync(tpl[k], at(k), { recursive: true });
  for (const k of ['me', 'mate']) { const c = path.join(at(k), '.git/config'); H.write(c, H.read(c).replace(/^(\s*url\s*=\s*).*$/m, '$1' + fwd(at('bare')))); }
  const mate = at('mate'); const push = (file, text) => { H.write(path.join(mate, file), text); H.git(mate, ['add', file]); H.git(mate, ['commit', '-q', '-m', 'fix: 同事改的']); H.git(mate, ['push', '-q']); };
  return { me: at('me'), mate, bare: at('bare'), push };
}
function build(n) {
  const bare = path.join(h.work, 'b' + n + '.git'); fs.mkdirSync(bare, { recursive: true }); H.git(bare, ['init', '-q', '--bare', '-b', 'main']);
  const me = H.makeRepo(path.join(h.work, 'me' + n), { 'src/A.java': 'class A {}\n', 'src/B.java': 'class B {}\n', '.gitignore': '.vibe/\n' });
  H.git(me, ['branch', '-M', 'main']); H.git(me, ['remote', 'add', 'origin', bare]); H.git(me, ['push', '-q', '-u', 'origin', 'main']);
  const mate = path.join(h.work, 'mate' + n); H.git(h.work, ['clone', '-q', bare, mate]); for (const [k, v] of [['user.name', 't'], ['user.email', 't@t']]) H.git(mate, ['config', k, v]);
  H.write(path.join(me, 'src/A.java'), 'class A { int x; }\n');
  return { me, mate, bare };
}
/** 一个会话：说了"提交"；bash 返回跑一条命令时钩子的说法，run 真的跑一条 git 并记进会话记录，answer 是用户答了提问框 */
function session(p) {
  const sid = 'tcp-' + (++seq); const file = path.join(h.root, sid + '.jsonl'); let late = 0; const stamp = (es) => { late += 1500; for (const e of es) e.timestamp = new Date(Date.now() + late).toISOString(); return es; };
  const es = [H.tr.user('提交'), ...H.tr.ran('Edit', { file_path: path.join(p, 'src/A.java'), old_string: 'class A {}', new_string: 'class A { int x; }' }, 'ok')]; for (const e of es) e.timestamp = new Date(Date.now() - 60000).toISOString();
  const s = { es, bash: (command) => H.hook(h, 'guard-commit', { session_id: sid, cwd: p, transcript_path: H.transcript(file, es), hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'b' + (++seq) }), why: (c) => H.reasonOf(s.bash(c || CM)),
    run: (args) => { const r = H.git(p, args); es.push(...stamp(H.tr.ran('Bash', { command: 'git ' + args.join(' ') }, 'ok'))); return r; },
    answer: (a) => { const q = '远端也改了，怎么办？'; es.push(...stamp(H.tr.ran('AskUserQuestion', { questions: [{ question: q, options: [{ label: a }, { label: '别的' }] }] }, 'User has answered your questions: "' + q + '"="' + a + '". You can now continue with the user\'s answers in mind.'))); } };
  return s;
}
const CM = 'git add src/A.java && git commit -m "feat: 加字段"';
const MERGE = ['-c', 'merge.autostash=false', 'merge', '--no-edit', '@{u}'];
const age = (p, min) => { const f = path.join(p, '.git/FETCH_HEAD'); const d = new Date(Date.now() - min * 60000); if (fs.existsSync(f)) fs.utimesSync(f, d, d); };
const src = (p, f) => H.read(path.join(p, 'src', f));

H.section('没取过的拦下，取过了放行');
{
  const t = setup(); const s = session(t.me); const why = s.why();
  H.ok('没取过：拦下，给出确切的命令，说清单独跑', PULL.test(why) && why.includes('git -C "' + fwd(t.me) + '" fetch') && /单独跑这一条/.test(why), why);
  H.ok('再来一次还是拦：不是只提醒一次', PULL.test(s.why())); H.ok('和提交写在一条命令里的不算：说法里写明了要单独跑', PULL.test(s.why('git fetch && ' + CM)) && PULL.test(s.why('git pull --rebase --autostash && ' + CM)));
  s.run(['fetch', '-q']); H.ok('取过了、不落后：放行', !denied(s.bash(CM)), s.why());
  H.git(t.me, ['commit', '-q', '-am', 'feat: 加字段']); H.write(path.join(t.me, 'src/B.java'), 'class B { int y; }\n'); const CM2 = 'git add src/B.java && git commit -m "feat: 再加一个"'; H.ok('5 分钟内接着提交第二笔：不用再取', !denied(s.bash(CM2)));
  age(t.me, 6); H.ok('过了 5 分钟：又要取', PULL.test(s.why(CM2))); age(t.me, -10); H.ok('FETCH_HEAD 的时间在以后：不算取过（复审 9）', PULL.test(s.why(CM2)));
}

H.section('落后了：没撞上的合进来，撞上的先问用户，照提示都走得通');
{
  for (const [name, conf] of [['默认配置', []], ['电脑上设了 pull.rebase（复审 1）', ['pull.rebase', 'true']], ['设了 merge.autostash（复审 3）', ['merge.autostash', 'true']], ['设了 pull.ff=only', ['pull.ff', 'only']]]) {
    const t = setup(); if (conf.length) H.git(t.me, ['config', ...conf]); t.push('src/B.java', 'class B { int mate; }\n'); const s = session(t.me); s.run(['fetch', '-q']); const r = s.why(); s.run(MERGE);
    H.ok(name + '：取回来没合的叫它合，合完放行，没提交的改动还在', /落后远端 1 笔，先合进来/.test(r) && r.includes('-c merge.autostash=false merge --no-edit "@{u}"') && !denied(s.bash(CM)) && /int x/.test(src(t.me, 'A.java')) && /mate/.test(src(t.me, 'B.java')), [r, s.why()]);
  }
  const d = setup(); H.git(d.me, ['commit', '-q', '-am', 'feat: 本地的']); d.push('src/B.java', 'class B { int mate; }\n'); H.write(path.join(d.me, 'src/A.java'), 'class A { int x; int z; }\n'); const sd = session(d.me); sd.run(['fetch', '-q']); const rd = sd.why(); sd.run(MERGE); H.ok('两边都有新提交：合并，不动已有的提交；合完放行', !/rebase/.test(rd) && !denied(sd.bash(CM)) && /int z/.test(src(d.me, 'A.java')), [rd, sd.why()]);
  const v = setup(); H.write(path.join(v.me, 'docs/提交规范.md'), '# 提交规范\n\n- `feat`: 新功能\n- `fix`: 修 bug\n- `docs`: 文档\n\n推送前先 `git pull --rebase`。\n'); H.git(v.me, ['add', 'docs']); H.git(v.me, ['commit', '-q', '-m', 'docs: 规范']); v.push('src/B.java', 'class B { int mate; }\n'); const sv = session(v.me); sv.es.push(...H.tr.ran('Read', { file_path: path.join(v.me, 'docs/提交规范.md') }, 'ok')); sv.run(['fetch', '-q']); const rv = sv.why(); H.ok('项目规范写了变基的：给变基的命令', /rebase --autostash "@\{u\}"（项目的提交规范写了变基）/.test(rv), rv); sv.run(['rebase', '-q', '--autostash', '@{u}']); H.ok('变基完放行', !denied(sv.bash(CM)), sv.why());

  const hit = () => { const c = setup(); c.push('src/A.java', 'class A { int mate; }\n'); const s = session(c.me); s.run(['fetch', '-q']); return Object.assign(c, { s }); };
  const c = hit(); const rc = c.s.why(); H.ok('撞上了：说是哪个文件，不许覆盖，叫它问用户，三个选项', /远端也改了你这里没提交的文件：src\/A\.java/.test(rc) && /不要覆盖、不要 stash/.test(rc) && /提问框/.test(rc) && /"先提交，再合并""这次先不合并，只提交""我自己处理"/.test(rc), rc);
  H.ok('没问就再提交：还是拦', PULL.test(c.s.why())); H.write(path.join(c.me, 'src/B.java'), 'class B { int dirty; }\n'); c.s.answer('先提交，再合并'); H.ok('用户选了"先提交，再合并"：放行', !denied(c.s.bash(CM)), c.s.why());
  H.git(c.me, ['add', 'src/A.java']); H.git(c.me, ['commit', '-q', '-m', 'feat: 加字段']); const m = H.git(c.me, MERGE); H.ok('提交之后照提示合并：还有别的脏文件也合得动，冲突留给它解（复审 4）', fs.existsSync(path.join(c.me, '.git/MERGE_HEAD')) && /<<<<<<<[\s\S]*int x[\s\S]*mate/.test(src(c.me, 'A.java')) && /dirty/.test(src(c.me, 'B.java')), [m.out, m.err]);
  H.write(path.join(c.me, 'src/A.java'), 'class A { int x; int mate; }\n'); age(c.me, 9); H.ok('正在解决冲突：不管取没取过，合并提交放行', !denied(c.s.bash('git add src/A.java && git commit -m "fix: 合并冲突"')), c.s.why('git add src/A.java && git commit -m "fix: 合并冲突"'));
  const w = hit(); w.s.why(); w.s.answer('这次先不合并，只提交'); H.ok('选"这次先不合并"：放行', !denied(w.s.bash(CM))); const o = hit(); o.s.why(); o.s.answer('我自己处理'); H.ok('选"我自己处理"：不提交（复审 7）', /用户说他自己处理/.test(o.s.why()), o.s.why());
  // 复审 2：git 合不进来、又认不出撞在哪：用户开过口、真合过一次就放行
  const u = setup(); H.git(u.me, ['update-index', '--assume-unchanged', 'src/B.java']); H.write(path.join(u.me, 'src/B.java'), 'class B { int local; }\n'); u.push('src/B.java', 'class B { int mate; }\n'); const su = session(u.me); su.run(['fetch', '-q']); const ru = su.why(); const mu = su.run(MERGE); H.ok('assume-unchanged 的文件撞上：合不进来，提示里写了报错就问用户', /报错合不进来的，把报错原文给用户看/.test(ru) && /int local/.test(src(u.me, 'B.java')) && PULL.test(su.why()), [ru, mu.err]); su.answer('先提交，再合并'); H.ok('用户开过口：放行，不会永远拦着', !denied(su.bash(CM)), su.why());
}

H.section('规范不许变基、"你自己处理"、暂存过的（2027-01-01）');
{
  /** 两边各多一笔：我这边提交了规范，同事改了 B；A 还没提交 */
  const split = (rule) => { const t = setup(); H.write(path.join(t.me, 'docs/提交规范.md'), '# 提交规范\n\n- `feat`: 新功能\n- `fix`: 修 bug\n- `docs`: 文档\n\n' + rule + '\n'); H.git(t.me, ['add', 'docs']); H.git(t.me, ['commit', '-q', '-m', 'docs: 规范']); t.push('src/B.java', 'class B { int mate; }\n'); const s = session(t.me); s.es.push(...H.tr.ran('Read', { file_path: path.join(t.me, 'docs/提交规范.md') }, 'ok')); s.run(['fetch', '-q']); return Object.assign(t, { s }); };
  const no = split('禁止使用 git rebase，统一用 merge。'); const rn = no.s.why(); H.ok('规范写着禁止 rebase：叫它合并，不叫它变基', /先合进来/.test(rn) && rn.includes('merge --no-edit "@{u}"') && !/rebase --autostash/.test(rn), rn);
  const yes = split('不要用 merge，推送前先 rebase。'); H.git(yes.me, ['add', 'src/A.java']); const ry = yes.s.why(); H.ok('规范写着用 rebase、不要用 merge：叫它变基；变基自己会收好暂存的，不用先取消', /rebase --autostash "@\{u\}"/.test(ry) && !/restore --staged/.test(ry), ry);

  // 暂存了远端没改的文件：git 不肯合，照提示取消暂存就能合，走到提交成功
  const st = split('统一用 merge。'); H.write(path.join(st.me, 'src/C.java'), 'class C {}\n'); H.git(st.me, ['add', 'src/A.java', 'src/C.java']); const raw = H.git(st.me, MERGE); const rs = st.s.why(); const UN = ['restore', '--staged', ':/'];
  H.ok('暂存过的、两边都有新提交：git 不肯直接合，提示先取消暂存，写明原来暂存了哪些、合完照着重新 add', !/mate/.test(src(st.me, 'B.java')) && rs.includes('restore --staged ":/"，再单独跑这一条：') && /合完把原来暂存的重新 git add，再提交：src\/A\.java、src\/C\.java。/.test(rs), [raw, rs]);
  st.s.run(UN); st.s.run(MERGE); H.ok('照提示做：合进来了，改过的、新建的文件都在，再提交放行', /mate/.test(src(st.me, 'B.java')) && /int x/.test(src(st.me, 'A.java')) && /class C/.test(src(st.me, 'C.java')) && !denied(st.s.bash(CM)), st.s.why());
  const mm = split('统一用 merge。'); H.git(mm.me, ['add', 'src/A.java']); H.write(path.join(mm.me, 'src/A.java'), 'class A { int x; int later; }\n'); H.ok('同一个文件暂存了一部分：不叫它取消暂存（会丢掉分好的那部分），报错了问用户', /先合进来/.test(mm.s.why()) && !/restore --staged/.test(mm.s.why()) && /把报错原文给用户看/.test(mm.s.why()), mm.s.why());
  // 复审 20270101：改名、删除的旧文件也写出来，不然重新 add 时会漏；只取消了跟踪的，取消暂存就找不回来了
  const mv = split('统一用 merge。'); H.git(mv.me, ['add', 'src/A.java']); H.git(mv.me, ['mv', 'src/A.java', 'src/A2.java']); const rv = mv.s.why(); H.ok('暂存里有改名的：旧文件、新文件都写出来', /再提交：src\/A\.java、src\/A2\.java。/.test(rv), rv);
  const rm = split('统一用 merge。'); H.git(rm.me, ['checkout', '-q', '--', 'src/A.java']); H.git(rm.me, ['rm', '-q', '--cached', 'src/A.java']); const rr = rm.s.why('git commit -m "feat: 不再跟踪"'); H.ok('git rm --cached 过的：不叫它取消暂存', /先合进来/.test(rr) && !/restore --staged/.test(rr), rr);
  const ff = setup(); ff.push('src/B.java', 'class B { int mate; }\n'); H.git(ff.me, ['add', 'src/A.java']); const sf = session(ff.me); sf.run(['fetch', '-q']); const rf = sf.why(); sf.run(MERGE); H.ok('本地没有新提交的：暂存着也合得进来，不多说一步', !/restore --staged/.test(rf) && /mate/.test(src(ff.me, 'B.java')) && !denied(sf.bash(CM)), rf);

  for (const [said, go] of [['你自己处理就行', true], ['冲突你自己解决，两边都留着', true], ['你别管，我自己来', false], ['你不用管了，自己处理', false], ['不用问我，自己处理', true], ['自己处理', false]]) { const c = setup(); c.push('src/A.java', 'class A { int mate; }\n'); const s = session(c.me); s.run(['fetch', '-q']); s.why(); s.answer(said); const r = s.why(); H.ok('用户答"' + said + '"：' + (go ? '是让 Claude 处理，放行' : '他自己处理，先不提交'), go ? !denied(s.bash(CM)) : /用户说他自己处理/.test(r), r); }
}

H.section('几个仓库、commit.js、不该卡住的');
{
  const a = setup(); const b = setup(); const both = session(a.me).why(CM + ' && git -C "' + fwd(b.me) + '" add src/A.java && git -C "' + fwd(b.me) + '" commit -m "feat: 加字段"'); H.ok('一条命令提交两个仓库：一次说全（复审 8）', both.includes(fwd(a.me) + '" fetch') && both.includes(fwd(b.me) + '" fetch'), both);
  const n = H.makeRepo(path.join(h.work, 'no-remote'), { 'src/A.java': 'class A {}\n' }); H.write(path.join(n, 'src/A.java'), 'class A { int x; }\n'); H.ok('没配远端：不管', !denied(session(n).bash(CM)));
  const f = setup(); H.git(f.me, ['checkout', '-q', '-b', 'feature/x']); H.ok('分支没有对应的远端分支：不管', !denied(session(f.me).bash(CM)));
  const o = setup(); H.git(o.me, ['remote', 'set-url', 'origin', fwd(path.join(h.work, '没有这个.git'))]); H.git(o.me, ['fetch', '-q']); H.ok('取失败不是它跑的（IDEA 在后台取）：照旧叫它取', PULL.test(session(o.me).why())); const so = session(o.me); so.run(['fetch', '-q']); H.ok('它取过、连不上远端：放行，断网也能提交', !denied(so.bash(CM)), so.why());
  const w = setup(); const wt = path.join(h.work, 'wt' + (++seq)); H.git(w.me, ['worktree', 'add', '-q', '-b', 'wt', wt]); H.git(wt, ['branch', '-q', '-u', 'origin/main']); H.write(path.join(wt, 'src/A.java'), 'class A { int x; }\n'); const sw = session(wt); H.ok('worktree 里没取过：一样拦', PULL.test(sw.why())); sw.run(['fetch', '-q']); H.ok('worktree 里取过：放行', !denied(sw.bash(CM)), sw.why());
  const g = setup(); H.setConfig(h, { commitCheck: false }); H.ok('关掉"提交检查"：不管', !denied(session(g.me).bash(CM))); H.setConfig(h, { commitCheck: true });
  const x = setup(); const s = session(x.me); s.es[0] = H.tr.user('改一下 A'); const r = s.why(); H.ok('用户没说提交：先说许可的事，不叫它拉', /提交方式是"关"/.test(r) && !PULL.test(r), r);
  const c = setup(); const sid = 'tcp-tool'; const j = { session_id: sid, cwd: c.me, transcript_path: H.transcript(path.join(h.cfg, 'projects', 'C--tcp', sid + '.jsonl'), session(c.me).es), hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'node "' + fwd(path.join(h.kit, 'tools/commit.js')) + '" -m "feat: 加字段"' }, tool_use_id: 'tool1' }; H.ok('用 commit.js 提交的一样要先取', PULL.test(H.reasonOf(H.hook(h, 'guard-commit', j))), H.reasonOf(H.hook(h, 'guard-commit', j)));
}
H.done('提交前先拉代码');
