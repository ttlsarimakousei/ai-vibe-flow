'use strict';
/*
 * 2026-12-28 第二批（docs/feedback-20261228-2.md）：升 Claude Code 2.1.358 要改的，和自带的 OpenSpec 升到 2.x
 *   网关迟迟不回   settings.json 的 env 写上 CLAUDE_STREAM_IDLE_TIMEOUT_MS，你自己设过的不动（审查那一处在 test-review-cli.js）
 *   压缩线         敲过 /autocompact 的按模型另存，配置页改了压缩线要压得过它；你自己敲的别的数不动
 *   OpenSpec 2.x   /opsx:* 由套件照技能正文生成；场景步骤要写英文 WHEN、THEN，提示说清
 * 自带的 Node 在 test-own-node.js。
 * 用法：node dev/test-feedback1228.js [旧版的 vibe-kit 目录]
 */
const fs = require('fs');
const path = require('path');
const H = require('./lib/harness');

const FROM = process.argv[2] && fs.existsSync(path.join(process.argv[2], 'kit')) ? process.argv[2] : null;
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
const pack = (name, real) => {
  let d; if (!FROM) d = H.makePackage(name, '20270101.0000'); else { d = path.join(H.tempDir(name), 'vibe-kit'); H.copyDir(FROM, d, (n) => n === 'node_modules' || n === '.git'); H.stubDeps(d); }
  if (real) H.copyDir(path.join(H.SRC, 'kit', 'openspec', 'node_modules'), path.join(d, 'kit', 'openspec', 'node_modules'));
  return d;
};

try {
  const pkg = pack('t1228');
  const home = (name, before) => {
    const h = H.freshHome(name); if (before) H.write(path.join(h.cfg, 'settings.json'), JSON.stringify(before));
    const s = () => readJson(path.join(h.cfg, 'settings.json')) || {};
    const install = () => H.node(h, path.join(pkg, 'install.js'), ['--no-router', '--no-open'], { cwd: h.root, timeout: 180000 });
    const save = (patch) => { const f = path.join(h.kit, 'config.json'); fs.writeFileSync(f, JSON.stringify(Object.assign(readJson(f) || {}, patch))); return H.node(h, path.join(h.kit, 'install.js'), ['--sync'], { cwd: h.root, timeout: 120000 }); };
    return { h, s, install, save };
  };

  H.section('网关迟迟不回：主会话最多等 30 分钟，不在 5 分钟时断开重发');
  {
    const a = home('t1228-a'); a.install(); H.ok('装的时候写上', (a.s().env || {}).CLAUDE_STREAM_IDLE_TIMEOUT_MS === '1800000', a.s().env);
    const b = home('t1228-b', { env: { CLAUDE_STREAM_IDLE_TIMEOUT_MS: '600000' } }); b.install(); H.ok('你自己设过的不动', b.s().env.CLAUDE_STREAM_IDLE_TIMEOUT_MS === '600000', b.s().env);
    H.node(a.h, path.join(a.h.kit, 'install.js'), ['--uninstall'], { cwd: a.h.root, timeout: 120000 }); H.node(b.h, path.join(b.h.kit, 'install.js'), ['--uninstall'], { cwd: b.h.root, timeout: 120000 });
    H.ok('卸载只收回自己写的', !(a.s().env || {}).CLAUDE_STREAM_IDLE_TIMEOUT_MS && (b.s().env || {}).CLAUDE_STREAM_IDLE_TIMEOUT_MS === '600000', [a.s(), b.s()]);
  }

  H.section('压缩线：敲过 /autocompact 的');
  {
    // 以前照套件给的命令敲过 933000（上限的 90%），现在的默认是 70%；另一个模型自己敲了 50 万
    const models = () => ({ 'claude-opus-5-5': { autoCompactWindow: 933000, effort: 'high' }, 'claude-sonnet-5-5': { autoCompactWindow: 933000 }, 'inner-model': { autoCompactWindow: 500000 } });
    const c = home('t1228-c', { modelSettings: models() }); let r = c.install(); let m = c.s().modelSettings || {};
    H.ok('升级：照套件给的命令敲的那份过时了，去掉；同一个模型的别的设置留着', c.s().autoCompactWindow === 733000 && m['claude-opus-5-5'].autoCompactWindow === undefined && m['claude-opus-5-5'].effort === 'high' && !m['claude-sonnet-5-5'], m);
    H.ok('你自己敲的别的数不动，提醒以它为准', (m['inner-model'] || {}).autoCompactWindow === 500000 && /inner-model 按 500000，以它为准/.test(r.out), r.out.slice(-900));
    r = c.save({ commitMode: 'ask' }); H.ok('保存别的开关：照旧不动', ((c.s().modelSettings || {})['inner-model'] || {}).autoCompactWindow === 500000);
    r = c.save({ autoCompactPercent: 60 }); m = c.s().modelSettings || {};
    H.ok('在配置页改了压缩线：都去掉，照配置页的', c.s().autoCompactWindow === 633000 && !m['inner-model'] && /inner-model 单独存的窗口去掉了/.test(r.out), [m, r.out.slice(-600)]);
    // 开着的会话照配置页给的命令敲一下，再改一次线
    const f = path.join(c.h.cfg, 'settings.json'); const s = c.s(); s.modelSettings = { 'claude-opus-5-6': { autoCompactWindow: 633000 } }; fs.writeFileSync(f, JSON.stringify(s));
    c.save({ commitMode: 'off' }); H.ok('敲的和配置页一样：留着，不折腾', ((c.s().modelSettings || {})['claude-opus-5-6'] || {}).autoCompactWindow === 633000);
    c.save({ autoCompactPercent: 80 }); H.ok('再改线：跟着新的走', c.s().autoCompactWindow === 833000 && !c.s().modelSettings, c.s().modelSettings);
    const s2 = c.s(); s2.modelSettings = { a: { autoCompactWindow: 833000 }, b: { autoCompactWindow: 700000 } }; fs.writeFileSync(f, JSON.stringify(s2));
    c.save({ autoCompactPercent: 0 }); m = c.s().modelSettings || {}; H.ok('选"不管"：照套件的命令敲的去掉，你自己敲的留着', !m.a && (m.b || {}).autoCompactWindow === 700000 && c.s().autoCompactWindow === undefined, c.s());
    c.save({ autoCompactPercent: 80 }); H.ok('从"不管"改回自动压缩：也算改了线，敲过的都去掉', c.s().autoCompactWindow === 833000 && !c.s().modelSettings, c.s().modelSettings);
  }

  H.section('自带的 OpenSpec 2.x：/opsx:* 由套件生成');
  {
    const h = H.freshHome('t1228-os'); const src = pack('t1228-os-pkg', true);
    // 上一版装的：2.x 不再有的文件要收掉
    H.write(path.join(h.kit, 'installed.json'), JSON.stringify({ openspec: ['commands/opsx/ff.md'] })); H.write(path.join(h.cfg, 'commands', 'opsx', 'ff.md'), '旧的\n');
    const r = H.node(h, path.join(src, 'install.js'), ['--no-router', '--no-open'], { cwd: h.root, timeout: 240000 });
    const cmd = (n) => H.read(path.join(h.cfg, 'commands', 'opsx', n + '.md')) || ''; const skill = (n) => H.read(path.join(h.cfg, 'skills', n, 'SKILL.md')) || '';
    const pairs = { explore: 'openspec-explore', propose: 'openspec-propose', new: 'openspec-new-change', continue: 'openspec-continue-change', apply: 'openspec-apply-change', verify: 'openspec-verify-change', archive: 'openspec-archive-change', sync: 'openspec-sync-specs' };
    const bodyOf = (t) => t.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/^\s+/, '').split('\n').filter((l) => !/references\//.test(l)).join('\n').trim();
    const off = Object.entries(pairs).filter(([c, s]) => !cmd(c) || !skill(s) || bodyOf(cmd(c)) !== bodyOf(skill(s)));
    H.ok('八个命令都在，正文和对应的技能一样', r.code === 0 && off.length === 0, [off, r.out.slice(-600)]);
    H.ok('命令列表里的说明是中文', Object.keys(pairs).every((c) => /^description: ".*[\u4e00-\u9fa5]/m.test(cmd(c))), Object.keys(pairs).map((c) => (cmd(c).match(/^description:.*$/m) || [])[0]));
    H.ok('探索、写需求前面有套件的规矩，命令和技能都有', [cmd('explore'), skill('openspec-explore'), cmd('propose'), skill('openspec-propose')].every((t) => /^---\n[\s\S]*?\n---\n\n> \*\*vibe-kit 的规矩/.test(t)));
    const refs = Object.keys(pairs).flatMap((n) => cmd(n).match(/[^\s`(]*references\/[\w.-]+\.md/g) || []); // 2.5.0 起多数技能都带 references/
    H.ok('命令里的参考文件写全路径，文件都在', refs.length > 0 && refs.every((p) => path.isAbsolute(p) && fs.existsSync(p)), refs);
    H.ok('规矩冲着的那两句还在原文里（决定留在对话里、写文件前先问）', /Track decisions in the conversation, not in files/.test(skill('openspec-explore')) && /Before creating a change or writing any files/.test(skill('openspec-explore')));
    H.ok('总入口技能不装（流程的门认具体的技能）', !fs.existsSync(path.join(h.cfg, 'skills', 'openspec')));
    H.ok('上一版装过、这一版没有的收掉', !fs.existsSync(path.join(h.cfg, 'commands', 'opsx', 'ff.md')));
  }
  {
    const h = H.makeHome('t1228-val', FROM, { autoUpdate: 'off' }, { openspec: true }); const p = H.makeRepo(path.join(h.work, 'p'), { 'a.txt': '1\n', 'openspec/config.yaml': 'schema: spec-driven\n' });
    const d = path.join(p, 'openspec', 'changes', 'add-login'); const spec = path.join(d, 'specs', 'user-login', 'spec.md');
    H.write(path.join(d, '.openspec.yaml'), 'schema: spec-driven\n'); H.write(path.join(d, 'proposal.md'), '## Why\n\n用户登录后要能看到上次登录时间，客服每周要查十几次。\n\n## What Changes\n\n- 返回上次登录时间\n\n## Capabilities\n\n### New Capabilities\n- `user-login`: 登录\n'); H.write(path.join(d, 'design.md'), '## Context\n\n见提案。\n'); H.write(path.join(d, 'tasks.md'), '## 1. 登录\n\n- [ ] 1.1 加字段\n');
    const text = (w, t) => '## ADDED Requirements\n\n### Requirement: 返回上次登录时间\n系统 SHALL 在登录成功的响应里返回上次登录时间。\n\n#### Scenario: 登录过的用户\n- **' + w + '** 用户第二次登录成功\n- **' + t + '** 响应里有第一次登录的时间\n';
    const edit = (sid, t) => { H.write(spec, t); return H.reasonOf(H.hook(h, 'after-tool', { session_id: sid, cwd: p, hook_event_name: 'PostToolUse', tool_name: 'Write', tool_use_id: 't', tool_input: { file_path: spec }, tool_response: { type: 'create', filePath: spec }, transcript_path: H.transcript(path.join(h.root, sid + '.jsonl'), [H.tr.user('写需求')]) }, { spawn: true })); };
    const bad = edit('v1', text('当', '那么')); const ok = edit('v2', text('WHEN', 'THEN'));
    H.ok('步骤写成"当""那么"：严格校验不过，提示说清要写英文 WHEN、THEN，带例子', /没过/.test(bad) && /- \*\*WHEN\*\* .*- \*\*THEN\*\*/.test(bad.replace(/\n/g, ' ')) && /写"当""那么"不认/.test(bad), bad);
    H.ok('写英文的过', /过了/.test(ok) && !/没过/.test(ok), ok);
  }
} catch (e) { H.ok('异常', false, e.stack); }
H.done('1228 第二批：2.1.358 和 OpenSpec 2.x');
