'use strict';
/*
 * 内网导出的议题（2026-12-02 09:10，31 条开放的，docs/feedback-20261202.md）这一批修了的：
 *   #514 命令里有 ['a-b','c-d'] 这种写法：读令牌那道检查拼正则出错，整道检查放行
 *   #502 探索记录的多角度讨论（review.js run --mode explore）是钩子要它跑的，不再问用户要审查许可
 *   #506、#515 问自测的提问框到点没人答、钩子让它自己定：这一轮它定了跑，跑探针、看页面不再拦；用户再开口就不算了
 *   #518 写需求那一段拦改代码：用户说了开工却没认下来的，说出没认下来的原因
 *   #494 review.js --decisions 的路径里有同一条命令前面赋的变量：展开了再核对；展开不了说清是哪个变量
 *   #503 审查入账时等待循环撞上结果写回：不再报 now.lenses.filter is not a function
 *   #504 review.js 的用法说明里写了处理明细 JSON 的样子
 *   #496、#517 验证证据的环境指纹：devserver 改写"跑通的启动"、自动探索改写标题日期、JAVA_HOME 换个写法都不作废证据；对不上时说清为什么
 * 别的几条的测试跟着各自的老测试：#495 test-intent-corpus.js、#519 test-sql-check.js、#500 test-perf.js、#497 #501 test-feedback1102.js
 * 用法：node dev/test-feedback1202.js [旧版的 vibe-kit 目录]（给了就拿旧版跑，看哪些项不过）
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const H = require('./lib/harness');

const FROM = process.argv[2] && fs.existsSync(path.join(process.argv[2], 'kit')) ? process.argv[2] : null;

(async () => {
  const h = H.makeHome('t1202', FROM);
  const KITP = h.kit.replace(/\\/g, '/');
  let seq = 0;
  const tp = (entries) => H.transcript(path.join(h.root, 'tr-' + (++seq) + '.jsonl'), entries);
  const p = H.makeRepo(path.join(h.work, 'p'), { 'pom.xml': '<project/>\n', 'src/A.java': 'class A {}\n', '.gitignore': '.vibe/\n' });
  const bash = (sid, command, entries) => H.hook(h, 'guard-commit', { session_id: sid, cwd: p, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, transcript_path: tp(entries || [H.tr.user('继续')]) });
  const F = require(path.join(h.kit, 'lib', 'feedback.js'));
  const S = require(path.join(h.kit, 'lib', 'session.js'));

  H.section('#514 命令里的 [ 不让读令牌那道检查出错');
  {
    const before = F.listRecords().length;
    // 议题原样：先 cd 到用户目录，node -e 的脚本被当成相对路径，逐段比到 […] 那一段才拼正则
    const cmd = "cd 2>/dev/null; node -e \"for(const c of ['feat-020-survey-year','feat-021-archive-generate-year','feat-022-archive-photo-categories']){const j=require('" + p.replace(/\\/g, '/') + "/.vibe/reviews/'+c+'/code-change.json');console.log(c, JSON.stringify({status:j.status}));}\" 2>&1 | head";
    const r = bash('s-514', cmd);
    const bad = F.listRecords().slice(before).filter((x) => /Invalid regular expression|读令牌和 key/.test(String(x.title) + String(x.what || '')));
    H.ok('不记"读令牌和 key 出错"的问题反馈', bad.length === 0, bad.map((x) => x.title));
    H.ok('不当成读令牌拦', !/令牌/.test(H.reasonOf(r)), H.reasonOf(r));
  }

  H.section('#502 探索记录的多角度讨论不问用户要审查许可');
  {
    const cmd = 'node "' + KITP + '/tools/review.js" run --mode explore --task 订单 --project "' + p.replace(/\\/g, '/') + '"';
    const r = bash('s-502', cmd, [H.tr.user('先探索一下订单导出')]);
    H.ok('人工模式、用户没说审查：explore 不拦"没说要审查"', !/没说要审查/.test(H.reasonOf(r)), H.reasonOf(r));
    const r2 = bash('s-502', 'node "' + KITP + '/tools/review.js" run --mode code --project "' + p.replace(/\\/g, '/') + '" --base HEAD', [H.tr.user('先探索一下订单导出')]);
    H.ok('代码审查照旧要用户说', /没说要审查/.test(H.reasonOf(r2)), H.reasonOf(r2));
  }

  H.section('#506、#515 问自测的提问框到点没人答：这一轮它自己定了跑就不拦');
  {
    const hookFile = path.join(h.kit, 'hooks', 'ask-timeout.js');
    const runAsk = (sid, input) => new Promise((resolve) => {
      const c = spawn(process.execPath, [hookFile], { cwd: p, env: H.envFor(h, { VIBE_KIT_ASK_TIMEOUT_MS: '800', VIBE_KIT_ASK_POLL_MS: '150' }), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      c.stdout.on('data', (x) => { out += x; });
      const timer = setTimeout(() => { try { c.kill(); } catch (e) { /* 已经退了 */ } }, 60000);
      c.on('close', () => { clearTimeout(timer); let o = null; try { o = out.trim() ? JSON.parse(out) : null; } catch (e) { o = { raw: out }; } resolve(o); });
      c.stdin.end(JSON.stringify(Object.assign({ session_id: sid, cwd: p, hook_event_name: 'PermissionRequest', permission_mode: 'default' }, input)));
    });
    const Q = { questions: [{ question: '页面改好了，要不要跑一次页面自测？', header: '自测', multiSelect: false, options: [{ label: '自测（翻开、收起两个页面）', description: '' }, { label: '不用', description: '' }] }] };
    const turn = [H.tr.user('可以增加一下3D特效，翻开、收起 的文案修改一下'), H.tr.call('AskUserQuestion', Q, 'toolu_q515')];
    const sid = 's-515';
    const a = await runAsk(sid, { tool_name: 'AskUserQuestion', tool_input: Q, transcript_path: tp(turn) });
    const msg = String((a && a.hookSpecificOutput && a.hookSpecificOutput.decision && a.hookSpecificOutput.decision.message) || '');
    H.ok('到点收掉，交代里说定了要自测的这一轮直接跑', /这一轮直接跑/.test(msg), msg);
    const probe = 'node "' + KITP + '/page/probe-run.js" .vibe/tmp/coll-3d/probe.js';
    const after = turn.concat([H.tr.result('toolu_q515', msg, true), H.tr.say('我定了跑一次页面自测。')]);
    const r1 = bash(sid, probe, after);
    H.ok('同一轮跑页面探针：不再拦"没说要自测"', !/没说要自测/.test(H.reasonOf(r1)), H.reasonOf(r1));
    const Q2 = { questions: [{ question: '要不要审查一下这次的改动？', header: '审查', multiSelect: false, options: [{ label: '审查（这次改的两个页面）', description: '' }, { label: '不用', description: '' }] }] };
    await runAsk(sid, { tool_name: 'AskUserQuestion', tool_input: Q2, transcript_path: tp(after.concat([H.tr.call('AskUserQuestion', Q2, 'toolu_q515b')])) });
    const st = S.readState(sid + '-ask-timeout');
    H.ok('同一轮先后两个提问框到点（自测、审查）：话题合起来，不盖掉前面的', Array.isArray(st.topics) && st.topics.includes('test') && st.topics.includes('review'), st);
    const r2 = bash(sid, probe, after.concat([H.tr.user('翻开的动画再慢一点')]));
    H.ok('用户再开口（新的一轮、没说自测）：照旧拦', /没说要自测/.test(H.reasonOf(r2)), H.reasonOf(r2));
    const r3 = bash('s-515-other', probe, [H.tr.user('可以增加一下3D特效')]);
    H.ok('没有到点的提问框：照旧拦', /没说要自测/.test(H.reasonOf(r3)), H.reasonOf(r3));
  }

  H.section('#518 写需求那一段拦改代码：说出开工没认下来的原因');
  {
    const A = require(path.join(h.kit, 'lib', 'apply-scope.js'));
    const sid = 's-518';
    H.inFlow(h, sid, [], true, 'plan');
    const entries = [H.tr.user('开工：修好并重编')];
    const file = tp(entries);
    const v = S.lastUserVoice(S.tailEntries(file, 3000000));
    const reason = '有 c1、c2 几个变更，用户说开工时没点名：让用户说"开工 c1"这样带上变更名，或者在提问框的选项里写明';
    S.updateState(sid + '-flow', (s) => { s.applyRefused = { reason, voice: S.voiceKey(v), at: Date.now() }; });
    const t = A.notStarted({ session_id: sid, cwd: p, transcript_path: file }, path.join(p, 'src', 'A.java'));
    H.ok('拦的话里带着没认下来的原因', t.includes(reason) && /没认下来/.test(t), t);
    const t2 = A.notStarted({ session_id: sid, cwd: p, transcript_path: tp([H.tr.user('先看看')]) }, path.join(p, 'src', 'A.java'));
    H.ok('用户没说开工的：照旧说还没说开工', /还没说开工/.test(t2) && !t2.includes(reason), t2);
  }

  H.section('#494 --decisions 的路径里有变量');
  {
    const R = require(path.join(h.kit, 'lib', 'review-runner.js'));
    const dir = path.join(h.work, 'dec');
    H.write(path.join(dir, 'd.json'), JSON.stringify({ findings: [{ id: 'r1', action: 'fixed', reason: '改了 A.java 第 3 行的空值判断' }] }));
    const run = (command) => R.decisionIssue({ session_id: 's-494', cwd: p, tool_name: 'Bash', tool_input: { command } });
    const tool = 'node "' + KITP + '/tools/review.js" run --mode code --project "' + p.replace(/\\/g, '/') + '"';
    const ok1 = run('R="' + dir.replace(/\\/g, '/') + '"; ' + tool + ' --decisions "$R/d.json"');
    H.ok('同一条命令前面赋的 R：展开后读得到，不报无法核对', ok1 === '', ok1);
    const ok2 = run('export R=' + dir.replace(/\\/g, '/') + ' && ' + tool + ' --decisions "${R}/d.json"');
    H.ok('export R=…、${R} 也认', ok2 === '', ok2);
    const bad = run(tool + ' --decisions "$NOPE_1202/d.json"');
    H.ok('展开不了：说清是哪个变量、写完整路径', /\$NOPE_1202/.test(bad) && /完整路径/.test(bad), bad);
    const miss = run(tool + ' --decisions "' + dir.replace(/\\/g, '/') + '/nope.json"');
    H.ok('文件不在：说出读的是哪个路径', /nope\.json/.test(miss) && /不存在/.test(miss), miss);
  }

  H.section('#503 入账写回的结果（lenses 成了数）：看结果不抛错');
  {
    const R = require(path.join(h.kit, 'lib', 'review-runner.js'));
    const opts = { cwd: p, mode: 'code' };
    const key = R.jobKey(p, undefined, 'code', undefined, undefined);
    S.updateState('review-jobs', (o) => { o[key] = { id: 'j503', key, mode: 'code', root: p, status: 'running', started: Date.now() - 1000, deadline: Date.now() + 3600000, lenses: 3, state: {} }; });
    let threw = ''; let r = null;
    try { r = R.status(opts); } catch (e) { threw = String(e && e.message); }
    H.ok('不抛 TypeError', !threw, threw);
    H.ok('照原样返回记录', !!r && r.id === 'j503', r);
    S.updateState('review-jobs', (o) => { delete o[key]; });
  }

  H.section('#504 review.js 的用法说明里有处理明细的样子');
  {
    const r = spawnSync(process.execPath, [path.join(h.kit, 'tools', 'review.js'), '--help'], { encoding: 'utf8', env: H.envFor(h), windowsHide: true });
    H.ok('写了 {"findings":[{"id":…,"action":…,"reason":…}]}，说了不是裸数组', /\{"findings":\[\{"id":"r1","action":"fixed","reason":/.test(r.stdout) && /不是裸数组/.test(r.stdout), r.stdout.slice(-600));
  }

  H.section('#496、#517 验证证据的环境指纹');
  {
    const E = require(path.join(h.kit, 'lib', 'evidence.js'));
    const W = require(path.join(h.kit, 'lib', 'workspace.js'));
    const pm = path.join(p, '.vibe', 'project.md');
    const base = '# 项目说明（vibe-kit 后台自动探索于 2026-11-20 查得）\n\n- 编码：UTF-8\n- 启动：mvn spring-boot:run\n';
    H.write(pm, base);
    const e0 = E.environment(p);
    H.write(pm, base + '- 跑通的启动（backend，2026-11-26）：node devserver.js start --name backend --port auto -- mvn spring-boot:run\n  （端口 30010）\n');
    H.ok('devserver 写进"跑通的启动"一行（带缩进的续行）：环境指纹不变', E.environment(p) === e0);
    H.write(pm, base.replace('2026-11-20', '2026-11-27') + '- 跑通的启动（backend，2026-11-27）：node devserver.js start --name backend --port auto -- mvn spring-boot:run\n');
    H.ok('自动探索换了标题里的日期：环境指纹不变', E.environment(p) === e0);
    H.write(pm, base.replace('UTF-8', 'GBK'));
    H.ok('项目说明里真正的内容变了（编码）：环境指纹变', E.environment(p) !== e0);
    H.write(pm, base);
    const saved = process.env.JAVA_HOME;
    process.env.JAVA_HOME = 'C:\\Program Files\\Java\\jdk1.8.0_251\\';
    const j1 = E.environment(p);
    process.env.JAVA_HOME = '/c/Program Files/Java/jdk1.8.0_251';
    const j2 = E.environment(p);
    process.env.JAVA_HOME = 'c:/program files/java/JDK1.8.0_251';
    const j3 = E.environment(p);
    if (saved === undefined) delete process.env.JAVA_HOME; else process.env.JAVA_HOME = saved;
    H.ok('JAVA_HOME 反斜杠、Git Bash 的 /c/、大小写、末尾斜杠：算同一个', j1 === j2 && j2 === j3, [j1, j2, j3]);
    // 记过证据、代码没变、环境不一样：说清为什么对不上
    const fp = W.fingerprint(p, 'code');
    S.writeState('evidence', { rows: [{ ok: true, kind: 'test', root: fp.root, fingerprint: fp.hash, environment: 'old-env', command: 'mvn -o test', at: Date.now() }] });
    const why = E.staleWhy ? E.staleWhy(p) : '';
    H.ok('对不上时说清是环境变了（node 版本、JAVA_HOME、.vibe 下的配置）', /环境不一样/.test(why) && /JAVA_HOME/.test(why), why);
    S.writeState('evidence', { rows: [{ ok: true, kind: 'test', root: fp.root, fingerprint: 'old-code', environment: E.environment(p), command: 'mvn -o test', at: Date.now() }] });
    H.ok('都是改代码之前跑的：说要重跑', /改动之前跑的/.test(E.staleWhy ? E.staleWhy(p) : ''), E.staleWhy ? E.staleWhy(p) : '');
    S.writeState('evidence', { rows: [] });
  }

  H.done('议题 1202');
})().catch((e) => { H.ok('测试脚本出错', false, e.stack); H.done('议题 1202'); });
