'use strict';
/*
 * 项目自己的提交规范优先（仓库主人 2026-12-29 定的，lib/commit-spec.js，docs/feedback-20261229-3.md）。
 *   认：专门的文档、commitlint 配置、CONTRIBUTING / AGENTS 里的一节、项目说明里点名的、壳子里的；不是讲 git 提交的不认
 *   查：类型名单、scope、摘要字数、句号，认不出的不查；没有项目规范的照旧按套件的
 *   整条钩子：第一次提交前没读过的拦一次叫它读；commit.js 一样查；说了提交、收工催提交时把那份规范指给它；溯源认正文里的"源自"
 * 用法：node dev/test-commit-spec.js [旧版的 vibe-kit 目录]（给了就拿旧版跑，看哪些项不过）
 */
const fs = require('fs');
const path = require('path');
const H = require('./lib/harness');

const FROM = process.argv[2] && fs.existsSync(path.join(process.argv[2], 'kit')) ? process.argv[2] : null;
const QUIET = { lessons: 'off', autoOnboard: false, commitMode: 'off' };
const denied = (o) => !!o && (o.decision === 'block' || (o.hookSpecificOutput || {}).permissionDecision === 'deny');
const textOf = (o) => (typeof o === 'string' ? o : JSON.stringify(o || ''));
const fwd = (p) => p.replace(/\\/g, '/');
let seq = 0;

// 公司另一个项目的规范，照原样（分支那一节的表格、"不再单列 perf"、正文的 72 字符都在，不能认错）
const SPEC = `# 提交规范

提交格式、type 白名单、摘要长度、正文写法以本文件为准，其他文档只引用不复述。

## 1. 选分支

- 日常开发提交到 \`dev\`。
- 不向 \`main\` 直接提交，只能经合并进入。

## 2. 写提交信息

按此格式：

\`\`\`text
<type>: <中文摘要>

<正文：为什么改，可选>

<页脚：关联项，可选>
\`\`\`

**type 只取以下 8 类，不得新增**：

| type | 用于 |
|---|---|
| \`feat\` | 新功能 |
| \`fix\` | 修补缺陷 |
| \`docs\` | 文档 |
| \`style\` | 只调格式，不改逻辑（空格、换行、分号等） |
| \`refactor\` | 代码重构，既不修缺陷也不加功能 |
| \`test\` | 添加或修改测试 |
| \`chore\` | 构建流程、辅助工具、依赖库等杂项 |
| \`base\` | 基线与项目初始化 |

性能优化按改动性质归入 \`feat\`（有可感知收益）或 \`refactor\`（仅结构调整）；
构建脚本与依赖变更归 \`chore\`，不再单列 \`perf\`、\`build\`、\`ci\`、\`revert\`。

**摘要**

- 用中文，写做了什么，不列文件名。
- 不超过 50 字，结尾不加句号。
- 用动词开头：新增、修复、调整、移除、补充、迁移。
- 不写 scope，不得出现 \`feat(front):\` 这类括号形式。

**正文**

- 写为什么改，不写改了什么。
- 每行不超过 72 字符。

## 6. 提交前逐项检查

- [ ] \`git status\` 只有预期文件
- [ ] type 在白名单内，无 scope，摘要 ≤50 字且无句号

## 8. 推送与合并

- 推送前先 \`git pull --rebase origin dev\`。
`;
const LONG = '新增' + '很长的摘要'.repeat(10);
const h0 = H.makeHome('tcs-unit', FROM, QUIET);
const lib = path.join(h0.kit, 'lib', 'commit-spec.js');
const C = fs.existsSync(lib) ? require(lib) : null;
const call = (fn, ...a) => (C ? C[fn](...a) : '旧版没有');

H.section('从规范里认出能查的几样');
{
  const r = C ? C.rulesOf(SPEC) : {};
  H.ok('类型：表格里的 8 个，不混进"不再单列"的 perf、build', JSON.stringify(r.types) === JSON.stringify(['feat', 'fix', 'docs', 'style', 'refactor', 'test', 'chore', 'base']), r.types);
  H.ok('不写 scope、摘要最多 50 字（不是正文的 72）、结尾不加句号、英文冒号', r.noScope === true && r.max === 50 && r.noPeriod === true && r.colon === true, r);
  for (const [name, text, want] of [
    ['一条一条列的', '- `feat`: 新功能\n- `fix`: 修 bug\n- `perf`: 性能\n- `docs`: 文档', 'feat,fix,perf,docs'], ['列表不带反引号', '* feat：新功能\n* fix：修 bug\n* test：测试', 'feat,fix,test'],
    ['写在一行里的', '类型只有 `feat`、`fix`、`docs`、`release`。', 'feat,fix,docs,release'], ['竖线隔开的', 'type: feat|fix|docs|chore', 'feat,fix,docs,chore'],
    ['只说不许用的', '不再单列 `perf`、`build`、`ci`、`revert`。', ''], ['分支表不算', '| 分支 | 用途 |\n|---|---|\n| `dev` | 开发 |\n| `main` | 上线 |\n| `test` | 测试 |', ''], ['中文类型的认不出，不查', '- 新增：新功能\n- 修复：修 bug\n- 文档：文档', ''],
    // 复审 1、2：拿不准的不当名单
    ['分支列表不算', '## 分支\n\n- feature：新功能\n- hotfix：紧急\n- release：发版', ''], ['分支写在一行里的不算，后面的类型照认', '分支分为 feature/hotfix/release。\n类型：feat|fix|docs|chore', 'feat,fix,docs,chore'], ['例子不算', '示例：\n\n- feat: 新增登录\n- fix: 修复超时\n- docs: 补说明', ''], ['没列全的不算', '类型有 feat、fix、docs 等。', ''],
    ['命令清单不算', '- build the project\n- test your change\n- merge the latest main', ''], ['类型在表的第二列', '| 说明 | 类型 |\n|---|---|\n| 新功能 | feat |\n| 修 bug | fix |\n| 用例 | test |', 'feat,fix,test'], ['裸列表', '类型：\n- feat\n- fix\n- ui', 'feat,fix,ui'],
  ]) H.ok('类型名单，' + name + '：' + (want || '认不出'), String(call('typesOf', text)) === want, call('typesOf', text));
}

H.section('提交信息合不合项目的规范');
{
  const spec = { rules: C ? C.rulesOf(SPEC) : {}, rel: 'docs/提交规范.md', section: '', file: 'x' };
  for (const [msg, ok, word] of [
    ['feat: 新增修改页面', true], ['test: 补充导出的用例', true], ['base: 初始化项目', true], ['fix: 修复导出漏表头（源自 add-export 2.3）', true], ["Merge branch 'dev'", true], ['feat: ' + '新'.repeat(50), true], ['feat: ' + '新'.repeat(48) + '（源自 add-export 2.3）', true],
    ['release: 1.0', false, /release 不在名单里/], ['perf: 优化查询', false, /perf 不在名单里/], ['feat(front): 迁移前端', false, /不写 scope/], ['fix: 修复了一些代码。', false, /句号/], ['feat: ' + LONG, false, /最多 50 个/], ['feat：新增页面', false, /冒号用英文/], ['新增页面', false, /没写类型/], ['feat(front): ' + LONG + '。', false, /scope[\s\S]*最多 50[\s\S]*句号/],
  ]) { const w = call('check', spec, msg); H.ok('"' + msg.slice(0, 24) + '"：' + (ok ? '合' : '不合，说清哪里不对'), ok ? w === '' : word.test(w), w); }
  // 复审 3、5、6、7：带需求号、图标的写法，不强制的 scope，PR 标题和建议的字数，中文冒号
  const of = (t) => ({ rules: C ? C.rulesOf(t) : {}, rel: 'x', file: 'x' }); const LIST = '\n\n类型：\n- `feat`：新功能\n- `fix`：修 bug\n- `docs`：文档\n';
  for (const [t, msg, ok] of [['格式：`[需求号] type: 描述`', '[PRJ-12] feat: 新增导出', true], ['格式：图标加类型', '✨ feat: 新增导出', true], ['格式：`type #需求号: 描述`', 'feat #123: 新增导出', true], ['格式：`需求号: type 描述`', 'PRJ-12: feat 新增导出', true], ['格式：`[需求号] type: 描述`', '[PRJ-12] perf: 优化查询', false],
    ['格式 type(scope): 描述，不强制写 scope。', 'feat(user): 新增导出', true], ['If there is no scope, omit the parentheses.', 'feat(user): 新增导出', true], ['Do not use scope.', 'feat(user): 新增导出', false], ['## 合并请求\n\nPR 标题不超过 20 字。\n\n## 类型', 'feat: ' + '新'.repeat(30), true], ['摘要建议不超过 20 字，复杂的可以放宽到 50。', 'feat: ' + '新'.repeat(30), true], ['摘要不超过 20 字。', 'feat: ' + '新'.repeat(30), false], ['格式：类型：描述（中文全角冒号）', 'feat：新增导出', true]]) { const w = call('check', of(t + LIST), msg); H.ok('"' + t.replace(/\n/g, ' ').slice(0, 30) + '"，写"' + msg.slice(0, 20) + '"：' + (ok ? '不拦' : '拦下'), ok ? w === '' : !!w && w !== '旧版没有', w); }
  const t0 = Date.now(); call('rulesOf', '#' + ' '.repeat(4000) + '提\n' + ('- ' + ' '.repeat(3000) + 'feat\n').repeat(30)); H.ok('几千个空格的行不卡（复审 12）', Date.now() - t0 < 500, Date.now() - t0);
  const loose = { rules: C ? C.rulesOf('提交信息用中文写清楚改了什么。') : {}, rel: 'x', file: 'x' };
  H.ok('规范里认不出类型的：格式不查，不拿套件的顶上', call('check', loose, '新增页面') === '' && call('check', loose, 'xyz: abc') === '');
}

H.section('去哪找：专门的文档、commitlint、别的文档里的一节、项目说明点名、壳子');
{
  const mk = (files) => H.makeRepo(path.join(h0.work, 'r' + (++seq)), Object.assign({ 'pom.xml': '<project/>\n' }, files));
  const at = (dir) => { const s = call('find', dir); return s && s.rel ? s.rel + (s.section ? '#' + s.section : '') : s; };
  const SECT = '## 提交规范\n\n- `feat`: 新功能\n- `fix`: 修 bug\n- `docs`: 文档\n\n## 别的\n\n不超过 10 字\n';
  for (const [name, files, want] of [
    ['docs/提交规范.md', { 'docs/提交规范.md': SPEC }, 'docs/提交规范.md'], ['docs 下面第三层', { 'docs/规范/git/commit-convention.md': SPEC }, 'docs/规范/git/commit-convention.md'], ['根目录的', { 'COMMIT_CONVENTION.md': SPEC }, 'COMMIT_CONVENTION.md'],
    ['CONTRIBUTING 里的一节', { 'CONTRIBUTING.md': '# 贡献\n\n' + SECT }, 'CONTRIBUTING.md#提交规范'], ['AGENTS 里"提交和推送"一节', { 'AGENTS.md': '# 说明\n\n### 提交和推送\n\n类型只有 `feat`、`fix`、`docs`、`release`。\n' }, 'AGENTS.md#提交和推送'],
    ['专门的文档在前，别的在后', { 'CONTRIBUTING.md': SECT, 'docs/提交规范.md': SPEC }, 'docs/提交规范.md'], ['项目说明点了名的最先', { '.vibe/project.md': '# 项目说明\n\n- 提交规范：`doc/a.md`\n', 'doc/a.md': SPEC, 'docs/提交规范.md': SPEC }, 'doc/a.md'],
    ['commitlint 默认那一套', { 'commitlint.config.js': "module.exports = { extends: ['@commitlint/config-conventional'] };\n" }, 'commitlint.config.js'], ['package.json 里的 commitlint', { 'package.json': JSON.stringify({ name: 'x', commitlint: { rules: { 'type-enum': [2, 'always', ['feat', 'fix', 'ui']] } } }) }, 'package.json'],
    ['项目说明写了用套件的', { '.vibe/project.md': '- 提交规范：用套件的\n', 'docs/提交规范.md': SPEC }, null], ['没有规范', { 'README.md': '# 项目\n' }, null],
    ['"提交规范"说的是表单提交', { 'docs/表单提交规范.md': '# 表单提交规范\n\n提交前校验必填项，草稿可以多次提交。\n' }, null], ['专门的文档认不出类型，commitlint 认得出：用 commitlint', { 'docs/提交规范.md': '# 提交规范\n\n提交信息的格式按工具来，git commit 时会查。\n', '.commitlintrc.yml': 'extends:\n  - "@commitlint/config-conventional"\nrules:\n  type-enum: [2, always, [feat, fix, ui]]\n' }, '.commitlintrc.yml'], ['专门的文档，类型是中文的', { 'docs/提交规范.md': '# 提交规范\n\n类型：新增、修复、优化。\n' }, 'docs/提交规范.md'],
    ['事务提交规范', { 'docs/事务提交规范.md': '# 事务提交规范\n\n每 500 条 commit 一次，失败 rollback。\n' }, null], ['项目说明点了壳子外面的文档', { '.vibe/project.md': '- 提交规范：见 `docs/组件套件提交规范.md`\n', 'docs/组件套件提交规范.md': SPEC }, 'docs/组件套件提交规范.md'], ['CONTRIBUTING 没讲类型', { 'CONTRIBUTING.md': '## 提交信息\n\n写清楚改了什么。\n' }, null], ['openspec、归档、依赖里的不看', { 'docs/archive/提交规范.md': SPEC, 'openspec/提交规范.md': SPEC, 'node_modules/x/COMMIT_CONVENTION.md': SPEC }, null],
  ]) { const p = mk(files); const got = at(p); H.ok(name + '：' + (want || '没有，用套件的'), got === want, got); }
  const lint = mk({ '.commitlintrc.json': '{"extends":["@commitlint/config-conventional"],"rules":{"type-enum":[2,"always",["feat","fix","ui"]],"header-max-length":[2,"always",30]}}' });
  const ls = call('find', lint); H.ok('commitlint 自己定的类型、第一行长度', !!ls && call('check', ls, 'ui: 调整按钮') === '' && /docs 不在名单里/.test(call('check', ls, 'docs: 写说明')) && /最多 30 个/.test(call('check', ls, 'feat: ' + 'a'.repeat(30))), ls && ls.rules);
  for (const [name, files] of [['类型放在变量里的', { 'commitlint.config.js': "const T = ['feat', 'ui'];\nmodule.exports = { extends: ['@commitlint/config-conventional'], rules: { 'type-enum': [2, 'always', T] } };\n" }], ['只警告的', { '.commitlintrc.json': '{"extends":["@commitlint/config-conventional"],"rules":{"type-enum":[1,"always",["feat","fix"]]}}' }]]) { const s = call('find', mk(files)); H.ok('commitlint ' + name + '：读不准，类型不查', !!s && !!s.rules && !s.rules.types.length && call('check', s, 'ui: 调整按钮') === '', s && s.rules); }
  const deep = mk({ 'docs/提交规范.md': SPEC, 'src/main/A.java': 'class A {}\n' }); H.ok('在子目录里跑也找得到', at(path.join(deep, 'src/main')) === 'docs/提交规范.md');
  const shell = H.makeRepo(path.join(h0.work, 'shell'), { 'docs/提交规范.md': SPEC, 'CLAUDE.md': '# 壳子\n', '.gitignore': 'api/\nweb/\n' }); const api = H.makeRepo(path.join(shell, 'api'), { 'pom.xml': '<project/>\n' }); const web = H.makeRepo(path.join(shell, 'web'), { 'package.json': '{"name":"web"}\n', 'CONTRIBUTING.md': SECT });
  H.ok('壳子的子项目没有自己的：用壳子的', at(api) === 'docs/提交规范.md', at(api)); H.ok('子项目有自己的：用自己的', at(web) === 'CONTRIBUTING.md#提交规范', at(web));
  const s = C && C.find(web); H.ok('只看那一节：别的节里的"不超过 10 字"不算', !!s && s.rules.max === 0, s && s.rules);
}

H.section('整条钩子：按项目的查，第一次提交前先读，没有项目规范的照旧');
{
  const h = H.makeHome('tcs-hook', FROM, QUIET);
  const project = (files) => { const p = H.makeRepo(path.join(h.work, 'p' + (++seq)), Object.assign({ 'src/A.java': 'class A {}\n', '.gitignore': '.vibe/\n' }, files)); H.write(path.join(p, 'src/A.java'), 'class A { int x; }\n'); return p; };
  const session = (p, said, read) => { const sid = 'tcs-' + (++seq); const es = [H.tr.user(said)]; if (read) es.push(...H.tr.ran('Read', { file_path: read }, 'ok')); es.push(...H.tr.ran('Edit', { file_path: path.join(p, 'src/A.java'), old_string: 'class A {}', new_string: 'class A { int x; }' }, 'ok'));
    const file = path.join(h.cfg, 'projects', 'C--tcs', sid + '.jsonl'); fs.mkdirSync(path.dirname(file), { recursive: true });
    const j = (ev, extra) => Object.assign({ session_id: sid, cwd: p, transcript_path: H.transcript(file, es), hook_event_name: ev }, extra);
    return { sid, bash: (command) => H.hook(h, 'guard-commit', j('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: 'b' + (++seq) })), say: () => textOf(H.hook(h, 'task-anchor', j('UserPromptSubmit', { prompt: said }))), stop: () => { es.push(H.tr.say('改好了')); return H.reasonOf(H.hook(h, 'verify-gate', j('Stop', { stop_hook_active: false }))); } }; };
  const cm = (m) => 'git add src/A.java && git commit -m "' + m + '"';
  const p = project({ 'docs/提交规范.md': SPEC }); const doc = path.join(p, 'docs/提交规范.md');
  const s1 = session(p, '提交'); const r1 = s1.bash(cm('test: 补充用例')); H.ok('没读过规范：第一次提交拦下，叫它先读，给出文件', denied(r1) && /先读这个项目的提交规范/.test(H.reasonOf(r1)) && H.reasonOf(r1).includes('提交规范.md'), H.reasonOf(r1));
  H.ok('只拦一次：合规范的再提交放行', !denied(s1.bash(cm('test: 补充用例'))));
  const r2 = s1.bash(cm('release: 1.0')); H.ok('套件有、项目没有的类型：拦下，说按哪份规范', denied(r2) && /不符合这个项目的提交规范（docs\/提交规范\.md）/.test(H.reasonOf(r2)) && /只能是 feat \/ fix \/ docs \/ style \/ refactor \/ test \/ chore \/ base/.test(H.reasonOf(r2)), H.reasonOf(r2));
  const s2 = session(p, '提交', doc); H.ok('读过了：合规范的直接放行', !denied(s2.bash(cm('base: 初始化工程'))));
  H.ok('scope、句号：拦下', denied(s2.bash(cm('feat(front): 迁移前端'))) && denied(s2.bash(cm('feat: 新增页面。'))));
  H.ok('带正文、页脚的放行', !denied(s2.bash('git add src/A.java && git commit -m "feat: 新增字段" -m "库表多一列，旧数据填 0。" -m "Refs: #123"')));
  H.ok('git add -A 照旧拦：项目规范放不开它', denied(s2.bash('git add -A && git commit -m "feat: 新增字段"')));
  const s3 = session(p, '改一下 A'); const r3 = H.reasonOf(s3.bash(cm('feat: 新增字段'))); H.ok('没说提交照旧拦，先说许可的事，不先叫它读规范（复审 13）', /提交方式是"关"/.test(r3) && !/先读这个项目/.test(r3), r3);
  const s0 = session(p, '提交'); const w0 = H.reasonOf(s0.bash(cm('release: 1.0'))); H.ok('没读过、写得又不对：一次说完（叫它读），改对了不再拦', /不符合这个项目的提交规范/.test(w0) && /没读过先读/.test(w0) && !denied(s0.bash(cm('feat: 新增字段'))), w0);
  const psh = session(p, '推送').say(); H.ok('说"推送"：先照项目规范拉，再推，一句话里不打架（复审 15）', /写了推送前要先拉、先变基的照做，然后直接 git push/.test(psh), psh.slice(0, 600));
  const say = session(p, '提交').say(); H.ok('说"提交"：开口就把那份规范指给它', /提交规范\] 这个项目有自己的提交规范：docs\/提交规范\.md/.test(say), say.slice(0, 500)); H.ok('读过的不再说', !/这个项目有自己的提交规范/.test(session(p, '提交', doc).say()));
  H.ok('没说提交、推送：不提', !/这个项目有自己的提交规范/.test(session(p, '改一下按钮颜色').say()));

  const q = project({}); const s4 = session(q, '提交'); H.ok('没有项目规范：套件的 release 放行，test 拦下、说法和以前一样', !denied(s4.bash(cm('release: 1.0'))) && /提交信息不符合公司规范[\s\S]*类型只能是 feat \/ fix \/ docs \/ style \/ refactor \/ chore \/ release/.test(H.reasonOf(s4.bash(cm('test: 补充用例')))));
  const c = project({ 'CLAUDE.md': '# 说明\n\n## 提交规范\n\n- feat: 新功能\n- fix: 修 bug\n- ui: 界面\n- docs: 文档\n' }); H.ok('规范写在 CLAUDE.md 里（每次都带着）：不叫它读，直接按它查', !denied(session(c, '提交').bash(cm('ui: 调整按钮'))));

  const run = (s, msg) => { const g = s.bash('node "' + fwd(path.join(h.kit, 'tools/commit.js')) + '" -m "' + msg + '"'); const r = H.node(h, path.join(h.kit, 'tools', 'commit.js'), ['-m', msg], { cwd: p, env: { CLAUDE_CODE_SESSION_ID: s.sid } }); return { g, r }; };
  const s5 = session(p, '提交', doc); const bad = run(s5, 'release: 1.0'); H.ok('commit.js：不合项目规范的，钩子和工具都不让', denied(bad.g) && bad.r.code !== 0 && /不符合这个项目的提交规范/.test(bad.r.out), [H.reasonOf(bad.g), bad.r.out]);
  const good = run(s5, 'test: 补充用例'); H.ok('commit.js：项目规范里有的类型提交成功', !denied(good.g) && good.r.code === 0, [H.reasonOf(good.g), good.r.out]);

  H.setConfig(h, { commitMode: 'auto' }); const w = project({ 'docs/提交规范.md': SPEC }); const st = session(w, '改一下 A').stop(); H.ok('收工催提交：信息按项目自己的规范写', /提交规范 docs\/提交规范\.md 写/.test(st) && !/信息按"类型: 内容"/.test(st), st.slice(0, 900));
  { const sh = H.makeRepo(path.join(h.work, 'sh' + (++seq)), { 'CLAUDE.md': '# 壳子\n', '.gitignore': 'api/\nweb/\n.vibe/\n' }); const a = H.makeRepo(path.join(sh, 'api'), { 'src/A.java': 'class A {}\n', 'pom.xml': '<project/>\n', 'docs/提交规范.md': SPEC }); const b = H.makeRepo(path.join(sh, 'web'), { 'src/b.js': '1\n', 'package.json': '{"name":"web"}\n' }); H.write(path.join(a, 'src/A.java'), 'class A { int x; }\n'); H.write(path.join(b, 'src/b.js'), '2\n');
    const x = session(sh, '提交'); H.ok('壳子会话、规范在子项目里：说"提交"也指给它（复审 14）', /这个项目有自己的提交规范：docs\/提交规范\.md/.test(x.say()));
    const sid = 'tcs-' + (++seq); const ed = (f, o, n) => H.tr.ran('Edit', { file_path: f, old_string: o, new_string: n }, 'ok'); const r = H.reasonOf(H.hook(h, 'verify-gate', { session_id: sid, cwd: sh, hook_event_name: 'Stop', stop_hook_active: false, transcript_path: H.transcript(path.join(h.root, sid + '.jsonl'), [H.tr.user('两边都改一下'), ...ed(path.join(a, 'src/A.java'), 'class A {}', 'class A { int x; }'), ...ed(path.join(b, 'src/b.js'), '1', '2'), H.tr.say('改好了')]) }));
    H.ok('收工催提交，两个仓库一个有规范一个没有：各说各的（复审 11）', /api 的按项目自己的提交规范 docs\/提交规范\.md 写/.test(r) && /web 的按"类型: 内容"写/.test(r), r.slice(0, 1200)); }
  const st2 = session(project({}), '改一下 A').stop(); H.ok('没有项目规范的：说法和以前一样', /信息按"类型: 内容"写/.test(st2), st2.slice(0, 900)); H.setConfig(h, { commitMode: 'off' });
  H.setConfig(h, { commitCheck: false }); H.ok('关掉"提交检查"：不查、也不叫它读', !denied(session(p, '提交').bash(cm('随便写')))); H.setConfig(h, { commitCheck: true });

  const g = project({ 'openspec/changes/archive/2026-12-01-add-export/proposal.md': '## Why\n\n导出\n' }); H.git(g, ['commit', '-q', '-am', 'fix: 修复漏表头\n\n源自 add-export 2.3']); const t = H.node(h, path.join(h.kit, 'tools', 'trace.js'), ['src/A.java'], { cwd: g });
  H.ok('溯源：来源写在正文里的也认得出', /源自 add-export 2\.3/.test(t.out), t.out.slice(0, 700));
}
H.done('项目自己的提交规范优先');
