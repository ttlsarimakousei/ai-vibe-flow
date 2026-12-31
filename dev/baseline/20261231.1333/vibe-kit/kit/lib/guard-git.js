'use strict';
/*
 * git 相关的检查（2026-11-01 从 guard-commit 拆出来，K 批）：认 push、发布；拆 git 子命令；提交信息格式、整仓 add、gitlink；
 * 新文件没 add；提交方式（关 / 询问 / 自动）能不能提交。规矩写在 hooks/guard-commit.js 开头 1、2、3、9、12 条。
 */
const fs = require('fs');
const path = require('path');
let tidy = null;
try { tidy = require('./tidy.js'); } catch (e) { /* 老版本没有 */ }
let lessons = null;
try { lessons = require('./lessons.js'); } catch (e) { /* 老版本没有 */ }
const { flowState, flowChanges, userSaid, allChanges, nestedRepos, readState, writeState, normKey, expandHome, tailEntries, toolCalls, toolResults, hookLog } = require('./session');
const { preprocess, dynamic, dynamicPath, local, headOf, repoRoot, substitutions } = require('./shell-words');

const TYPES =['feat', 'fix', 'docs', 'style', 'refactor', 'chore', 'release'];

const FORMAT = new RegExp('^(' + TYPES.join('|') + '): {1,2}\\S');

/**
 * 提交信息第一行的格式：项目有自己的提交规范就按它查，没有才按套件的（仓库主人 2026-12-29 定的，lib/commit-spec.js）。合格返回 ''。
 * 找规范时出错不拦：拿套件的格式顶上去，会把照项目规范写对的拦下
 */
function formatIssue(first, dir, j) {
  let spec = null; let why = '';
  // 拦下的话里已经叫它读那份规范了，读之前那一次不再另拦（firstTime 记下来）
  try { const C = require('./commit-spec'); spec = C.find(dir); if (spec) { why = C.check(spec, first); if (why) C.firstTime(spec, j); return why ? C.wrong(spec, first, why) : ''; } } catch (e) {
    if (e && e.code === 'VIBE_HOOK_BUDGET') throw e;
    try { require('./feedback').recordHookError('提交规范', { cwd: dir }, e); } catch (x) { /* 记不了也放行 */ }
    return '';
  }
  return FORMAT.test(first) ? '' : '[vibe-kit] 提交信息不符合公司规范：' + JSON.stringify(first) + '\n格式：类型: 内容（类型后面是英文冒号加一个空格，然后直接写内容，只写一行）。\n类型只能是 ' + TYPES.join(' / ') + '。\n例：feat: 新增修改页面';
}

/*
 * push 的保守兜底：拆命令总有想不到的写法（函数、别名、变量拼命令……）。去掉 heredoc 正文和引号里的内容之后，
 * 只要出现 git [选项] push，就要用户确认——多问一次没有坏处，漏一次就推出去了
 */
const PUSH_WORD = /(^|[^\w.-])git(\.exe)?((\s+(-C|-c|--git-dir|--work-tree|--namespace)\s+\S+)|(\s+--?[\w-]+(=\S+)?))*\s+push(?=$|[\s;&|)}`])/i;

function pushAnywhere(cmd, ps) {
  const { s } = preprocess(cmd, ps);
  // 引号里的换成一个占位词：提交信息里写的"git push"不算，git -C "$d" push 的目录参数还在
  const bare = s.replace(/"(?:[^"\\`]|\\.|`.)*"|'[^']*'/g, ' Q ');
  if (PUSH_WORD.test(bare)) return true;
  // 命令替换照样会执行：bash 的 $(…) 和 `…`，PowerShell 的 $(…)，在双引号里也一样。以前整段引号当成文字，
  // echo "r $(git push)"、x=`git push` 都放行了（审核 P08）；里面再套引号（echo "$(git -C "$d" push)"）也要认（复审 S2）。
  // 按括号配对取出每一段替换的内容，当一条命令再查一遍
  for (const body of substitutions(s, ps)) if (pushAnywhere(body, ps)) return true;
  return false;
}

/**
 * 跑套件的发布脚本（安装包里的 publish.js、"发布到 GitLab"那个 bat）：它会把安装包 git push 到团队的仓库，
 * 命令里看不到 push 这个词，所以单独认。和 push 一样，一律要用户确认。
 * 别的项目里恰好也叫 publish.js 的不算：旁边得有 install.js 和 kit/VERSION 才是套件的安装包
 */
function publishAnywhere(cmd, cwd) {
  if (/发布到\s*GitLab[^\r\n|;&]*\.bat/i.test(cmd)) return true;
  if (!/publish\.js/i.test(cmd)) return false;
  const base = path.resolve(cwd || process.cwd());
  const dirs = [base];
  const cd = /(?:^|[\s;&|(])(?:cd|chdir|pushd|set-location|sl|push-location)\s+(?:\/d\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+))/gi;
  let m;
  while ((m = cd.exec(cmd))) { try { dirs.push(path.resolve(dirs[dirs.length - 1], local(m[1] || m[2] || m[3]))); } catch (e) { /* 认不出就跳过 */ } }
  const re = /"([^"]*publish\.js)"|'([^']*publish\.js)'|([^\s"'|;&<>()]*publish\.js)/gi;
  while ((m = re.exec(cmd))) {
    const p = local(m[1] || m[2] || m[3]);
    for (const d of dirs) {
      try { const at = path.dirname(path.resolve(d, p)); if (fs.existsSync(path.join(at, 'install.js')) && fs.existsSync(path.join(at, 'kit', 'VERSION'))) return true; } catch (e) { /* 认不出就不算 */ }
    }
  }
  return false;
}

// ---------- git ----------
/**
 * 返回 { sub, args, dir, dyn }。dyn：-C / --git-dir / --work-tree 给的目录写在变量里（git -C "$r" add …），算不出是哪个仓库，
 * 这时 dir 不可信（议题 #2：以前把 "$r" 当成字面的目录名往上找仓库，找到的是外面那层壳子，说"会提交成 gitlink"）
 */
function parseGit(ws, dir) {
  const h = headOf(ws);
  if (h.name !== 'git') return null;
  let i = h.i + 1;
  let at = dir;
  let gitDir = '';
  let dyn = '';
  const to = (w, text) => { if (dynamicPath(w)) dyn = dyn || String(w.raw); else at = path.resolve(at, local(text)); };
  while (i < ws.length && ws[i].text.startsWith('-')) {
    const t = ws[i].text;
    if (t === '-C' && ws[i + 1]) { to(ws[i + 1], ws[i + 1].text); i += 2; continue; }
    if (/^-C.+/.test(t)) { to(ws[i], t.slice(2)); i++; continue; }
    if (t === '--git-dir' && ws[i + 1]) { if (dynamicPath(ws[i + 1])) dyn = dyn || String(ws[i + 1].raw); else gitDir = ws[i + 1].text; i += 2; continue; }
    if (t.startsWith('--git-dir=')) { if (dynamicPath(ws[i])) dyn = dyn || String(ws[i].raw); else gitDir = t.slice(10); i++; continue; }
    if (t === '--work-tree' && ws[i + 1]) { to(ws[i + 1], ws[i + 1].text); i += 2; continue; }
    if (t.startsWith('--work-tree=')) { to(ws[i], t.slice(12)); i++; continue; }
    if (['-c', '--namespace', '--exec-path', '--super-prefix', '--config-env'].includes(t) && ws[i + 1]) { i += 2; continue; }
    i++;
  }
  if (i >= ws.length) return null;
  if (gitDir) { const g = path.resolve(at, local(gitDir)); at = /\.git$/i.test(g) ? path.dirname(g) : g; }
  return { sub: ws[i].text, args: ws.slice(i + 1), dir: at, dyn };
}

/** 提交信息的第一行；取不出来、算不出来返回 null */
function messageOf(args, docs) {
  for (const a of args) {
    const t = a.text;
    if (['-F', '--file', '--no-edit', '-C', '-c', '--reuse-message', '--reedit-message', '--fixup', '--squash'].includes(t) || /^--(file|reuse-message|reedit-message|fixup|squash)=/.test(t)) return null;
  }
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text;
    let val = null;
    let src = null;
    if (t.startsWith('--message=')) { val = t.slice(10); src = args[i]; }
    else if (t === '--message' && args[i + 1]) { val = args[i + 1].text; src = args[i + 1]; }
    else if (/^-[A-Za-z]/.test(t) && !t.startsWith('--')) {
      const k = t.indexOf('m', 1);
      if (k > 0) { const rest = t.slice(k + 1); if (rest) { val = rest; src = args[i]; } else if (args[i + 1]) { val = args[i + 1].text; src = args[i + 1]; } }
    }
    if (val === null) continue;
    const hd = String(val).match(/__HD(\d+)__/);
    if (hd) return ((docs[Number(hd[1])] || '').split(/\r?\n/).find((l) => l.trim()) || '').trim();
    if (dynamic(src)) return null;
    return String(val).split(/\\n|\r?\n/)[0].trim();
  }
  return null;
}

/** git commit -a / --all：短选项组里 m 前面有 a（-am、-a），-mawesome 里的 a 是提交信息的一部分，不算 */
function commitAll(args) {
  for (const a of args) {
    const t = a.text;
    if (t === '--all') return true;
    if (/^-[A-Za-z]/.test(t) && !t.startsWith('--')) { const k = t.indexOf('m', 1); if ((k > 0 ? t.slice(1, k) : t.slice(1)).includes('a')) return true; }
  }
  return false;
}

const WHOLE_ADD = (t) => t === '-A' || t === '--all' || t === '--no-ignore-removal' || (/^-[a-zA-Z]+$/.test(t) && t.includes('A')) || ['.', './', '.\\', '*', './*', '.\\*', ':/', ':/*', ':(top)', ':(top).'].includes(t);

const UPDATE_ADD = (t) => t === '-u' || t === '--update' || (/^-[a-zA-Z]+$/.test(t) && t.slice(1).includes('u'));

const SUBJECT = '只 git add 这一轮改的和新建的文件：git add <文件1> <文件2>。';

const FIRST_IMPORT = '新建的仓库第一次入仓（还没有任何提交）不拦，可以整仓 add。';

/** 新建的仓库，还没有任何提交：这时整仓 add 带不进"原来就有的改动"，里面什么都还没提交过（议题 #2：新仓首次入仓只能整仓加） */
function freshRepo(root) {
  if (!root || !fs.existsSync(path.join(root, '.git'))) return false;
  try { require('./workspace').checkedGit(root, ['rev-parse', '--verify', '-q', 'HEAD'], { max: 5000 }); return false; } catch (e) { return !!e && e.status === 1; }
}

// 目录写在变量里、算不出是哪个仓库的，按会话所在的项目找规范
const specDir = (g, j) => (g.dyn ? (j && j.cwd) || g.dir : g.dir);
/** 项目有自己的提交规范、这个会话还没读过：第一次提交前拦一次叫它读。放在最后查：用户没说提交这类先说，不连着拦两回 */
function specUnread(g, j) {
  const C = require('./commit-spec'); const spec = C.find(specDir(g, j)); return spec ? C.readFirst(spec, j) : '';
}

function gitIssue(g, docs, j) {
  if (g.sub === 'add' && g.dyn) {
    // 目录写在变量里，算不出是哪个仓库：不猜（以前往上找到了外面的壳子，说会提交成 gitlink）。整仓 add 照样不许，话说清楚
    if (g.args.some((a) => a.text !== '--' && (UPDATE_ADD(a.text) || WHOLE_ADD(a.text)))) {
      return '[vibe-kit] 这条 git add 的目录写在变量里（' + g.dyn + '），算不出是哪个仓库。git add -A / . / -u 会把那个仓库工作区里原来就有的改动一起加进去。' + SUBJECT
        + '新建的仓库第一次入仓（还没有任何提交）可以整仓 add，目录要写成确定的路径，一个仓库一条：git -C <仓库目录> add -A；'
        + '用循环的话，取值直接写在 for 里（for r in a b c; do git -C "$r" add -A; done）也认得出来。';
    }
    return '';
  }
  if (g.sub === 'add') {
    const root = repoRoot(g.dir) || g.dir;
    const nested = nestedRepos(root);
    const shell = nested.length > 0 || fs.existsSync(path.join(root, 'workspace.yaml'));
    const gitlink = (list) => '[vibe-kit] ' + root + ' 下面套着别的 git 仓库（各个子项目：' + (list.slice(0, 5).map((p) => path.basename(p)).join('、') || '见 workspace.yaml') + '），这样 add 会把它们提交成 gitlink。' + SUBJECT;
    let fresh = null;
    for (const a of g.args) {
      const t = a.text;
      if (t === '--') continue;
      if (!UPDATE_ADD(t) && !WHOLE_ADD(t)) continue;
      if (WHOLE_ADD(t) && shell) return gitlink(nested);
      if (fresh === null) fresh = freshRepo(root);
      if (fresh) { hookLog('guard-commit 新建的仓库第一次入仓（还没有提交），整仓 add 放行：' + root); break; }
      if (UPDATE_ADD(t)) return '[vibe-kit] git add -u 会把你工作区里原来就有的、已跟踪文件的改动一起加进去。' + SUBJECT;
      return '[vibe-kit] git add -A / git add . 会把你工作区里原来就有的改动、没打算提交的新文件一起加进去。' + SUBJECT + FIRST_IMPORT;
    }
    if (nested.length) {
      for (const a of g.args) {
        if (a.text.startsWith('-') || dynamic(a)) continue;
        const p = normKey(path.resolve(g.dir, local(a.text)));
        const hit = nested.filter((r) => normKey(r) === p || normKey(r).startsWith(p + '/'));
        if (hit.length) return gitlink(hit);
      }
    }
  }
  if (g.sub === 'commit') {
    if (commitAll(g.args)) return '[vibe-kit] git commit -a 会把你工作区里原来就有的、已跟踪文件的改动一起提交。先 git add 这一轮改的和新建的文件，再 git commit -m "类型: 内容"。';
    const msg = messageOf(g.args, docs);
    if (msg !== null) return formatIssue(msg, specDir(g, j), j);
  }
  return '';
}

// ---------- 提交时：它新建的文件有没有 add ----------
/*
 * git 不会自动带上新文件：它这个会话里用 Write 新建的文件，在要提交的这个仓库里还是"未跟踪"（??），而且这条命令里也没 git add 它，
 * 就拦一次，点名是哪些。属于这次提交的一起 add；为了测试临时加的不提交、测完删掉；它确实要先不提交，原样再执行一次就放行（同样的一批只拦一次）。
 * 过程文件（备份、日志）不在这里说：那些本来就不该提交。
 */
/**
 * 用临时 index 提交（GIT_INDEX_FILE=… git add / commit：把工作区里别人没提交的改动隔在外面）：要提交什么看的是那份 index，
 * 真实的 index 里看不到（议题 #5：文件明明 add 进了临时 index，却说"还没 git add"）。
 * 命令里设了就返回 { file: 那份 index 的路径，算不出来是 '' }；没设返回 null
 */
function tempIndexOf(cmd) {
  const s = String(cmd || '');
  if (!/GIT_INDEX_FILE/.test(s)) return null;
  const m = s.match(/GIT_INDEX_FILE\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s;&|)]+))/);
  const v = m ? (m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]) : '';
  // /tmp/… 是 Git Bash 自己的路径，这里换算不出来
  if (!v || /\$[({\w]|`|%\w+%/.test(expandHome(v)) || /^\/(tmp|var|dev|proc)(\/|$)/.test(v)) return { file: '' };
  return { file: local(v) };
}

/** 查这个仓库要用的环境变量：没用临时 index 返回 undefined（照常查）；用了、那份 index 找得到，带上它；找不到返回 null（查不了） */
function indexEnv(st, root, dir) {
  if (!st.tempIndex) return undefined;
  const f = st.tempIndex.file;
  if (!f) return null;
  const cands = path.isAbsolute(f) ? [f] : [path.resolve(root, f), path.resolve(dir, f)];
  const hit = cands.find((p) => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
  return hit ? Object.assign({}, process.env, { GIT_INDEX_FILE: hit }) : null;
}

function newFilesIssue(g, st) {
  const j = st.j;
  if (!j || !j.transcript_path || !j.session_id) return '';
  const root = repoRoot(g.dir);
  if (!root) return '';
  const env = indexEnv(st, root, g.dir);
  // 临时 index 还没建出来（同一条命令里现建现用）、路径算不出来：查不了，不猜
  if (env === null) return '';
  const entries = tailEntries(j.transcript_path, 2000000);
  const res = toolResults(entries);
  const rootKey = normKey(root);
  const mine = new Set();
  for (const c of toolCalls(entries)) {
    if (!/^(Write|NotebookEdit)$/.test(c.name) || !res.has(c.id) || res.get(c.id).error) continue;
    const f = String(c.input.file_path || c.input.notebook_path || '');
    if (!f) continue;
    const abs = path.resolve(j.cwd || st.dir, f);
    const k = normKey(abs);
    if (!k.startsWith(rootKey + '/') || /\/\.(vibe|claude)\//.test(k) || !fs.existsSync(abs)) continue;
    if (tidy && (tidy.isProcessFile(abs) || tidy.processDirOf(abs, root, false))) continue;
    mine.add(abs);
  }
  if (!mine.size) return '';
  const rel = [...mine].map((f) => path.relative(root, f).split(path.sep).join('/')).slice(0, 80);
  let untracked = [];
  try {
    // 同一条命令里有 git add 的，前面读要提交的文件时已经跑过整个仓库的 status：直接用，不再起一条
    const W = require('./workspace'); const want = new Set(rel.map((r) => normKey(path.join(root, r))));
    untracked = !env && addedIn(st, root).length ? W.status(root, { reserveMs: RESERVE_MS }).untracked.filter((r) => want.has(normKey(path.join(root, r))))
      : W.exec(root, ['--no-optional-locks', 'status', '--porcelain', '-z', '-uall', '--'].concat(rel), { max: 8000, reserveMs: RESERVE_MS, env: env || undefined }).split('\0').filter((l) => l.startsWith('?? ')).map((l) => l.slice(3));
  } catch (e) { if (e && e.code === 'ETIMEDOUT') { try { require('./feedback').recordHookError('guard-commit（新建没加的文件）', j, e); } catch (x) { /* 记不了就算了 */ } } return ''; }
  const added = [...st.added];
  const pending = untracked
    .filter((r) => { const k = normKey(path.join(root, r)); return !added.some((a) => k === a || k.startsWith(a.replace(/\/$/, '') + '/')); });
  if (!pending.length) return '';
  const sig = pending.slice().sort().join('|');
  const key = j.session_id + '-newfiles-commit';
  if (readState(key).sig === sig) return '';
  // 记不下"拦过这一批"就放行：不然每次都拦，"原样再执行一次就放行"这条路走不通
  if (!writeState(key, { sig, at: Date.now() })) return '';
  return '[vibe-kit] 你这个会话里新建的这些文件还没 git add，这次提交不会带上它们（git 不会自动加新文件）：' + pending.slice(0, 8).join('、') + (pending.length > 8 ? ' 等 ' + pending.length + ' 个' : '') + '。\n'
    + '- 属于这次提交的（这项任务新加的代码、配置、页面）：一起 git add 再提交。\n'
    + '- 为了测试临时加的（测试页面、调试接口、测试数据、临时脚本）：不要提交，这件事测完就删掉；能放 .vibe/tmp/<事由>/ 的放那里。\n'
    + '- 确实要先留着、不放进这次提交：原样再执行一次这条提交命令就行。';
}

// ---------- 提交方式：关 / 询问 / 自动（用户 2026-10-17 定的，人工和自动都用，替代 autoCommit 档位和 plainCommit） ----------
/*
 * 关：只在用户说了"提交"时提交。询问：用户在就交代改动、用提问框问"提交 / 还要改"；自动模式下用户不在，先不提交、记进报告。
 * 自动：做完一件完整的事才提交（OpenSpec 实施里上次提交之后又勾完任务、审查修复收尾；需求文档定稿；不走 OpenSpec 的改动做完）。
 * 提案产物的提交始终要用户点头，提交方式是自动、需求文档定稿时除外；经验规则文件（套件催着单独提交的）询问、自动都不再问。
 * 怎么算他点了头：会话记录里他最后一次开口（自己打的字、提问框里选的）是"提交"（lib/session.js 的 userSaid）。
 */
function onlyMetadata(g, st) {
  const root = repoRoot(g.dir) || g.dir;
  const rk = normKey(root);
  const added = [...st.added].filter((a) => a === rk || a.startsWith(rk + '/'));
  const kitFile = (a) => /\/\.claude\/rules\/(?:[^/]*lessons-[^/]*|learned-rules)\.md$/i.test(a) || /\/openspec\//i.test(a);
  try {
    const staged = stagedFiles(g, st).map((f) => normKey(path.resolve(root, f)));
    const files = added.concat(staged);
    return files.length > 0 && files.every(kitFile);
  } catch (e) { return false; }
}

// 提交检查起 git 时给后面留的时间：git 到点没回来，还来得及把"读不出、先别提交"说出去，不会整道检查超时放行
const RESERVE_MS = 1500;
/** 同一条命令里前面 git add 过的、在这个仓库里的路径（normKey 的绝对路径） */
function addedIn(st, root) { const rk = normKey(root); return [...st.added].filter((a) => a === rk || a.startsWith(rk + '/')); }
/**
 * 已经暂存的文件（相对仓库根）。几道检查都要，一次提交检查里只起一条 git（#525、#526：以前 diff --cached 重复跑两次，各写死 3 秒，还不进用时明细）。
 * 同一条命令里有 git add 的用整个仓库的 status（后面读这次要提交的文件、新建没加的文件、算指纹都用它），没有的只跑 diff --cached（不看工作区，快）
 */
function stagedFiles(g, st) {
  if (Array.isArray(g.files)) return g.files.slice();
  const root = repoRoot(g.dir) || g.dir; const W = require('./workspace');
  if (addedIn(st, root).length) return W.status(root, { reserveMs: RESERVE_MS }).staged.slice();
  return W.checkedGit(root, ['diff', '--cached', '--name-only', '-z'], { reserveMs: RESERVE_MS }).split('\0').filter(Boolean);
}
/** git add 的一个路径（normKey，可能带通配符）管不管得到这个文件（normKey） */
function addCovers(a, k) {
  if (k === a || k.startsWith(a.replace(/\/$/, '') + '/')) return true;
  // :(glob)…、:!…、:/… 这类特殊写法不拆，当成整个仓库都管得到（复审 R2：认不出就漏了提案提交的确认，按更严的一边算）
  if (/\/:[(!^/]/.test(a)) return true;
  if (!/[*?[]/.test(a)) return false;
  // git 的路径写法里 * 也跨目录；方括号少见，当成一个任意字符
  const re = a.replace(/\[[^\]]*\]/g, '?').replace(/[.+^${}()|\\[\]]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.');
  return new RegExp('^' + re + '(?:/|$)').test(k);
}
/**
 * 这次提交会带上的文件（相对仓库根）：已经暂存的，加上这条命令里 git add 的路径下有改动的。
 * PreToolUse 时同一条命令里的 git add 还没执行，只看暂存区会把"git add 提案 && git commit"当成空提交（2026-10-17 审核问题 1）。
 * Git 出错、超时返回 null，调用方按更严的一边处理。
 * 时间用这次钩子剩下的预算（#523、#524：以前每条写死 3 秒，那台电脑上一条 git status 就要 2—5 秒，git add 和 commit 串在一起必定读不出）
 */
function commitFiles(g, st) {
  // 跑 tools/commit.js 合成的提交（commitToolRun）：要提交的就是它算好的那几个，不看真暂存区
  if (Array.isArray(g.files)) return g.files.slice();
  const root = repoRoot(g.dir) || g.dir;
  try {
    const out = new Set(stagedFiles(g, st));
    const added = addedIn(st, root);
    if (added.length) for (const f of require('./workspace').status(root, { reserveMs: RESERVE_MS }).all) { const k = normKey(path.join(root, f)); if (added.some((a) => addCovers(a, k))) out.add(f); }
    return [...out];
  } catch (e) { return null; }
}

const PROPOSAL_FILE = /(?:^|\/)openspec\/changes\/(?!archive\/)[^/]+\/(?:proposal\.md|design\.md|tasks\.md|specs\/)/;

/**
 * 这次提交只是把已有的提交重新提交一遍（#457：用户让把没推的合并成一条，reset --soft 之后再 commit）：
 * 暂存区的内容和 reset 之前的 HEAD（ORIG_HEAD）一模一样，而且现在的 HEAD 不是它。没有新改动。
 * 只认不带路径、不带 -a 的普通 git commit，这条命令里没有 git add；查不了（没有 ORIG_HEAD、git 出错）算不是
 */
function rewriteOnly(g, st) {
  try {
    if (g.dyn || Array.isArray(g.files) || commitAll(g.args)) return false;
    const root = repoRoot(g.dir) || g.dir; const rk = normKey(root);
    if ([...st.added].some((a) => a === rk || a.startsWith(rk + '/'))) return false;
    // 只认这几个不改提交内容的开关（复审 R10：-p、-i、-o、--pathspec-from-file 提交的是工作区的内容，不是暂存区）。带值的跳过它的值
    const args = g.args.map((a) => String(a.text));
    const valued = /^(?:-m|-F|--message|--file|--author|--date|--cleanup|-C|--reuse-message)$/;
    const plain = /^(?:-[sSnqv]+|--signoff|--gpg-sign|--no-gpg-sign|--no-verify|--no-edit|--allow-empty|--allow-empty-message|--quiet|--verbose|--no-status)$/;
    for (let i = 0; i < args.length; i++) { if (valued.test(args[i])) { i++; continue; } if (/^(?:-m.|--message=|--file=|--author=|--date=|--cleanup=|--reuse-message=)/.test(args[i]) || plain.test(args[i])) continue; return false; }
    // 走 workspace：在钩子的预算里，用时记进"最慢的命令"
    const W = require('./workspace');
    const orig = W.git(root, ['rev-parse', '-q', '--verify', 'ORIG_HEAD^{commit}']).trim();
    const head = W.git(root, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']).trim();
    if (!orig || !head || orig === head) return false;
    // 现在的 HEAD 要是 ORIG_HEAD 的祖先（往回退过）；暂存区和 ORIG_HEAD 一样（退出码 0）。不一样、出错都会抛
    W.checkedGit(root, ['merge-base', '--is-ancestor', head, orig]);
    W.checkedGit(root, ['diff', '--cached', '--quiet', orig, '--']);
    return true;
  } catch (e) { if (e && e.code === 'VIBE_HOOK_BUDGET') throw e; return false; }
}

function consentIssue(g, st, cfg, docs) {
  const j = st.j || {};
  const msg = messageOf(g.args, docs);
  let es = [];
  try { if (j.transcript_path) es = tailEntries(j.transcript_path, 3000000).filter((e) => e && !e.isSidechain); } catch (e) { es = []; }
  const permit = userSaid(es, 'commit').ok ? require('../lib/permissions').allow(j, 'commit', repoRoot(g.dir) || g.dir, j.tool_use_id) : { ok: false };
  if (permit.reason && !permit.ok) return '[vibe-kit] ' + permit.reason + '。交代当前改动后重新确认是否提交。';
  let approved = permit.ok;
  // 用户自己说了合并推送（用户 2026-10-28 补充：去掉的是套件的合并推送工具，用户跟 Claude 说合并推送时照做、不拦）：合并时重新提交算在这句话里
  if (!approved) { try { const ps = userSaid(es, 'push'); if (ps.ok && require('../lib/intent').mergeIntent(ps.text)) approved = true; } catch (e) { /* 认不出照原来的规矩 */ } }
  const fl = flowState(j);
  const files = commitFiles(g, st);
  // 读不出要提交哪些文件：后面按提交方式的判断都做不了，没有用户许可就先问（审核问题 13）
  if (files === null) return approved ? '' : '[vibe-kit] 读不出这次要提交哪些文件（这台电脑上 git 没在钩子的时间里回来，或者出错）。'
    + (addedIn(st, repoRoot(g.dir) || g.dir).length ? 'git add 和 git commit 拆成两条命令，一条一条跑（单独的 git commit 只看暂存区，快得多）。' : '隔几秒原样再跑一次。')
    + '还读不出就先交代改动，用提问框问用户是否提交（问题写"要提交这次的改动吗？"，选项写"提交"和"先不提交"）。';
  const proposalCommit = files.some(f => PROPOSAL_FILE.test(f));
  const S = require('../lib/session'); const P = require('../lib/flow-policy');
  const mode = S.commitModeOf(cfg);
  // 需求文档定稿：提交方式是"自动"才直接提交（需求自动生效时要整套审过；人工时四份都写完，每份用户都看过）。范围按大任务算，plan.md、探索记录算同一笔
  let task = null; try { task = require('../lib/big-task').forSession(j); } catch (e) { task = null; }
  const mine = (c) => (task ? task.changes.some((x) => normKey(x.dir) === normKey(c.dir)) : flowChanges(j).includes(normKey(c.dir)));
  const planRoots = allChanges(st.cwd0).filter(c => mine(c) && P.written(c.dir).length === 4 && (!cfg.autoMode || P.allDone(c.dir, 'proposal'))).map(c => normKey(c.dir) + '/');
  const planFiles = task ? [normKey(task.planFile)].concat(task.explore ? [normKey(task.explore)] : []) : [];
  const automaticPlan = mode === 'auto' && fl.stage === 'plan' && files.length && files.every(f => { const k = normKey(path.resolve(repoRoot(g.dir) || g.dir, f)); return planFiles.includes(k) || planRoots.some(d => k.startsWith(d)); });
  if (automaticPlan) return '';
  // 全自动下提案提交照提交方式走（第 42 条，用户 2026-11-03 定的）：关任何情况都不自动提交，询问在全自动下不问，都不让模型去问用户
  // 写需求那一段没有自动（第 85 条）：开着自动、提交方式"询问"的照人工问提交；"关"照旧不提交也不问
  const autoOn = cfg.autoMode || (S.readConfig(j).autoSession === true && (fl.stage === 'apply' || mode === 'off'));
  if (!approved && proposalCommit && autoOn && mode !== 'auto') return mode === 'off' ? '[vibe-kit] 提交方式是"关"：任何情况下都不自动提交，也不问。接着做，用户说了"提交"再提交。' : '[vibe-kit] 提交方式是"询问"，全自动下不问：先不提交，接着做，收工时列进全自动报告。';
  if (!approved && proposalCommit && fl.stage !== 'apply') return '[vibe-kit] 提案提交要单独确认：先交代定稿内容，用提问框问用户是否提交（问题写"提案定稿了，要提交吗？"，选项写"提交"和"先不提交"）；开工许可不能代替提交许可。';
  if (approved) return '';
  if (mode === 'off') { let again = ''; try { again = cfg.autoMode ? '' : require('./session-voice').askAgain(es, 'commit'); } catch (e) { again = ''; } return '[vibe-kit] 提交方式是"关"：不自动提交，也不问。用户说了"提交"再提交，没说就留给用户自己提交，接着做别的。' + again; }
  // 经验规则文件（套件自己催着单独提交的 docs: 更新经验规则）：询问、自动都不用再问
  if (onlyMetadata(g, st)) return '';
  if (mode === 'ask') return cfg.autoMode
    ? '[vibe-kit] 提交方式是"询问"，自动模式下用户不在：先不提交，收工时列进全自动报告，等用户回来说。接着做别的。'
    : '[vibe-kit] 提交方式是"询问"：先自己把 diff 过一遍（有没有调试代码、误改、漏改），交代改了什么、怎么验的，用提问框问用户（问题写"要提交这次的改动吗？"，选项写"提交"和"还要改"）。用户选了提交再提交；说还要改什么，改完再问。';
  // 自动：做完一件完整的事才提交。OpenSpec 实施里，上次提交之后又勾完了任务、或者审查修复刚收尾；做到一半、审查没收尾不提交
  const current = allChanges(st.cwd0).filter((c) => flowChanges(j).some((d) => normKey(d) === normKey(c.dir)));
  if (!(cfg.autoMode || fl.on && fl.stage === 'apply')) return '';
  // 只是把没推的提交重新提交一遍（reset --soft 之后合成一条，内容和原来的一样，没有新改动）：下面"做完一件事""审查没收尾"管的是新改动，不拦（#457）
  if (rewriteOnly(g, st)) return '';
  if (!current.length) return cfg.autoMode ? '[vibe-kit] 这次提交没有对应的当前 OpenSpec 变更，不能借用全自动许可；交代改动后问用户是否提交。' : '';
  const root = repoRoot(g.dir) || g.dir; const baselines = readState('work-baselines');
  // 开工时没提交的改动一律算用户的（用户 2026-11-10 定的：开工时提示他要不要先提交，不提交就算）。开工之后提交过的（他说了先提交）不再算
  const original = new Set(current.flatMap((c) => ((baselines[normKey(c.dir)] || {}).repos || []).filter((r) => normKey(r.root) === normKey(root)).flatMap((r) => {
    const dirty = r.dirtyFiles || []; if (!dirty.length) return [];
    let committed = new Set();
    try { committed = new Set(require('./workspace').checkedGit(root, ['diff', '--name-only', '-z', r.ref, 'HEAD', '--'], { max: 5000, reserveMs: RESERVE_MS }).split('\0').filter(Boolean)); } catch (e) { committed = new Set(); }
    return dirty.filter((f) => !committed.has(f) && !require('./apply-scope').NOT_USER_DIRTY.test(f));
  })));
  if (original.size) { const mixed = files.filter((f) => original.has(f)); if (mixed.length) return '[vibe-kit] 暂存文件在开工前已有用户改动：' + mixed.join('、') + '（开工时没提交的都算）。先核对 diff 与文件段归属，不能自动全部提交；交代范围后取得用户的明确提交许可。'; }
  // 只有审出了问题、还没处理完的才算"没收尾"（问题表第 25、26 条）：审过之后代码又改了的、连续没拿到结论停了的不算，以前它们一直挡着，自动提交就永远提交不了
  // 说清是哪个变更、哪个审查点、几条、下一步的命令（#455：以前只说"审查还没收尾"，模型对着别的变更 resolve，报"没有待处理结论"）
  const open = current.flatMap((c) => P.reviewable(c.dir, 'code').filter((p) => P.fixPending(c.dir, p, cfg)).map((p) => ({ name: c.name, point: p, rec: P.record(c.dir, p) })));
  if (open.length) {
    const left = (r) => (r.blocking === undefined ? Number(r.issues) || 0 : Number(r.blocking) || 0);
    const what = open.slice(0, 4).map((o) => o.name + ' 的审查点 ' + o.point + (o.rec.status === 'needs_review' ? '（修了，还没复审）' : '（' + left(o.rec) + ' 条 P1、P2 没处理）')).join('；') + (open.length > 4 ? ' 等 ' + open.length + ' 个' : '');
    const first = open[0]; const run = 'review.js run --change ' + first.name + ' --mode code --point ' + first.point;
    const next = first.rec.status === 'needs_review' ? '跑 ' + run + ' 复审' : '逐条核实，成立的改、不成立的写依据，写好处理明细后跑 ' + run + ' --decisions <处理明细>（先登记再复审）；问题清单在 ' + String(first.rec.report || '.vibe/reviews/' + first.name + '/code-' + first.point + '.json').replace(/\\/g, '/');
    return '[vibe-kit] 审查还没收尾：' + what + '。' + next + '。全部修完、验证并审完后一起提交，不逐轮提交。';
  }
  if (current.some((c) => require('./review-runner').inFlight(c.dir))) return '[vibe-kit] 审查还在运行，等结论回来、修完并验证后一起提交。';
  // 先审再提交（第 98 条，2026-12-31）：开着自动、任务都做完了、代码一次都没审过的，收工一定会催审，先提交的话就成了"提交完又开一轮审查"。
  // 审过之后再改的不拦：核验期改用户报的问题，改完一处就提交一处（第 25 条）。只看要提交的文件里有它的代码的变更；只提交需求文档的、早做完的旧变更、
  // 连续没审成停了的不拦。用户自己说了提交的上面已经放行，自动关着的不拦
  if (cfg.autoMode && files.some((f) => !require('./apply-scope').NOT_USER_DIRTY.test(f))) {
    const going = new Set(files.map((f) => normKey(path.resolve(root, f))));
    const due = current.find((c) => P.firstReview(c.dir) && !P.oldDone(j, c.dir) && P.changeFiles(c.dir).some((f) => going.has(normKey(f))));
    if (due) { const pt = P.firstReview(due.dir); return '[vibe-kit] 先审再提交：' + P.reviewWhy(due.dir, pt) + '。先把这句话告诉用户，再跑 review.js run --change ' + due.name + ' --mode code --point ' + pt + '；审过了（有问题的改完、验证完）和这次的改动一起提交，不用单独再提交一次。'; }
  }
  const since = require('../hooks/verify-gate').lastCommitAt(root);
  const reviewReady = current.every((c) => { try { return require('../lib/task-types').tasks(c.dir).length > 0; } catch (e) { return false; } }) && current.some((c) => P.reviewable(c.dir, 'code').some((p) => P.settled(c.dir, p) && (P.record(c.dir, p).at || 0) > since));
  // 任务都勾完了（等用户验收、用户报了问题在改）：改完一处就算做完一件事（问题表第 25 条，2026-10-31）。
  // 以前只认"上次提交之后有新勾的任务或刚收尾的审查"，任务全勾完以后改 bug 永远凑不出来，提交方式选了自动也一直攒着
  // 每个当前变更都有任务、而且都勾完了才算（复审 V9：以前还没写 tasks 的变更也算勾完，几个变更里一个勾完就放行别的半成品）
  const allTicked = current.length > 0 && current.every((c) => { try { const T = require('../lib/task-types'); return T.tasks(c.dir).length > 0 && T.automatedLeft(c.dir).length === 0; } catch (e) { return false; } });
  // 用户这一轮让改的、没对应任务的小改动也算做完一件事（第 76 条，用户 2026-11-10 定的"算，要提交"）：
  // 用户开口的这一轮、上次提交在这句话之前、这句话不是问句、斜杠命令、"继续""开工"这类
  let askedNow = false;
  try {
    const v = S.lastUserVoice(es); const said = v && v.kind === 'prompt' ? String(v.text || '').trim() : '';
    // 复审 P1-2 收紧：这句话得像是让改东西（有"改、加、去掉、换、修……"或者在报问题）；要提交的文件都是这句话之后才用 Edit、Write 改的
    // （这句话之前就改过的是做到一半的任务，不算）。"好的，你继续"这类没有改动的词，不算
    const asks = /改|加上|加个|加一|增加|新增|去掉|删|换|修|调整|调一下|补|挪|移到|重命名|fix|bug/i.test(said) || S.BUG_REPORT.test(said);
    if (said && asks && !S.applyIntent(said) && require('./apply-scope').userTurn(j) && (Number(v.at) || 0) > since && !/^\//.test(said) && !/(?:[？?]|吗|么|呢)[\s。.!！~～]*$/.test(said)) {
      const before = new Set(); const afterSaid = new Set(); const res = S.toolResults(es);
      for (const c of S.toolCalls(es, 0)) {
        if (!/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(String(c.name || '')) || !res.has(c.id) || res.get(c.id).error) continue;
        const f = String((c.input && (c.input.file_path || c.input.notebook_path)) || ''); if (!f) continue;
        (c.i > v.pos ? afterSaid : before).add(normKey(path.resolve(j.cwd || st.cwd0 || root, f)));
      }
      askedNow = files.length > 0 && files.every((f) => { const k = normKey(path.resolve(root, f)); return afterSaid.has(k); });
    }
  } catch (e) { if (e && e.code === 'VIBE_HOOK_BUDGET') throw e; askedNow = false; }
  const ready = reviewReady || allTicked || askedNow || current.some((c) => Object.values(S.syncTicks(c.dir)).some((tick) => tick > since));
  if (!ready) return '[vibe-kit] 提交方式是"自动"，但还没做完一件事：上次提交之后还没有新勾完的任务，也没有刚收尾的审查修复。做完、勾上再提交。';
  return '';
}

/**
 * 普通推送（用户说了推送就直接推）：不带参数（-u 除外）、推到当前分支跟踪的那个远端分支。强推、删远端分支、推到别的分支、
 * 目标看不清（命令里有变量）的返回 false，在确认框里问。原来在 lib/merge-push.js 的 plainAllowed，合并推送取消后挪到这里（2026-10-28）
 */
function plainPush(g) {
  try {
    if (g.dyn) return false;
    const W = require('../lib/workspace');
    const args = g.args.map((a) => a.text);
    if (args.some((a) => a.startsWith('-') && !['-u', '--set-upstream'].includes(a))) return false;
    const root = W.git(g.dir, ['rev-parse', '--show-toplevel']).trim();
    if (!root) return false;
    const ref = W.git(root, ['symbolic-ref', '-q', 'HEAD']).trim();
    if (!ref.startsWith('refs/heads/')) return false;
    const branch = ref.slice(11);
    const remotes = W.git(root, ['remote']).split(/\r?\n/).filter(Boolean);
    const remote = W.git(root, ['config', '--get', 'branch.' + branch + '.remote']).trim() || (remotes.length === 1 ? remotes[0] : '');
    const merge = W.git(root, ['config', '--get', 'branch.' + branch + '.merge']).trim() || ref;
    const pos = args.filter((a) => !a.startsWith('-'));
    if (!remote || pos.length > 2) return false;
    if (pos[0] && pos[0] !== remote) return false;
    if (pos[1] && ![ref, branch, 'HEAD', ref + ':' + merge, branch + ':' + merge.slice(11), 'HEAD:' + merge, 'HEAD:' + merge.slice(11)].includes(pos[1])) return false;
    return true;
  } catch (e) { return false; }
}

// ---------- 跑 tools/commit.js：当成一次 git add + git commit 来查（K3 M09，2026-11-01） ----------
/*
 * commit.js 只提交这个会话改过的文件（lib/edited-files.js 的 commitPlan）。它不能成了绕过提交检查的后门：
 * 这里按它会提交的文件和提交信息合成两条——git add -- <那几个文件>、git commit -m <信息>（g.files 是要提交的文件，
 * commitFiles、onlyMetadata 认它，不看真暂存区）——guard-commit 照 git 的检查走一遍：提交信息格式、提交方式（关 / 询问 / 自动）、
 * 提案材料、过程文件、新文件没带上（--only 只提交一部分时，这个会话新建的别的文件照样点名）。套件自己的文件（含令牌文件）commitPlan 不收。
 * 没拦下的，guard-commit 最后给这次运行记一张票（noteCommitTools）；commit.js 没有票不提交（钩子没跑、出错放行时）。
 * 只看不提交的（help、list、--dry-run）不合成
 */
/** 这一段是不是在跑套件的 tools/commit.js：是的话返回脚本后面的参数（词），不是返回 null */
function commitToolArgs(ws, head, dir) {
  if (!head || head.name !== 'node') return null;
  const rest = ws.slice(head.i + 1);
  const k = rest.findIndex((w) => !String(w.text).startsWith('-'));
  if (k < 0 || dynamicPath(rest[k])) return null;
  const script = path.resolve(dir, local(rest[k].text));
  if (!/[\\/]tools[\\/]commit\.js$/i.test(script)) return null;
  try { if (!require('./session').isKitPath(script, dir)) return null; } catch (e) { return null; }
  return rest.slice(k + 1);
}
function commitToolRun(ws, head, dir, st) {
  const args = commitToolArgs(ws, head, dir);
  if (!args) return null;
  const t = args.map((w) => String(w.text));
  if ((t[0] && /^(help|list|-h|--help)$/i.test(t[0])) || t.includes('--dry-run')) return null;
  let dirWord = null;
  const only = [];
  const msgWords = [];
  for (let i = 0; i < args.length; i++) {
    const x = t[i];
    if (x === '--dir' && args[i + 1]) { dirWord = args[++i]; continue; }
    if (x.startsWith('--dir=')) { dirWord = { text: x.slice(6), raw: String(args[i].raw).replace(/^--dir=/, '') }; continue; }
    if (x === '--only' && args[i + 1]) { only.push(...String(args[++i].text).split(',').map((s) => s.trim()).filter(Boolean)); continue; }
    if (x === '--session' && args[i + 1]) { i++; continue; }
    if ((x === '-m' || x === '--message') && args[i + 1]) { msgWords.push(args[i], args[i + 1]); i++; continue; }
    if (/^-m./.test(x) || x.startsWith('--message=')) msgWords.push(args[i]);
  }
  const dyn = dirWord && dynamicPath(dirWord) ? String(dirWord.raw) : '';
  const at = dirWord && !dyn ? path.resolve(dir, local(dirWord.text)) : dir;
  const root = dyn ? '' : require('./edited-files').repoOf(at);
  const j = st.j || {};
  let plan = { files: [] };
  if (root && j.transcript_path) {
    const E = require('./edited-files');
    plan = E.commitPlan({ entries: E.entriesOf(j.transcript_path), cwd: j.cwd || st.cwd0 || dir, root, only });
  }
  const word = (s) => ({ text: s, raw: JSON.stringify(s) });
  const files = plan.files.map((f) => f.rel);
  const gCommit = { sub: 'commit', args: msgWords, dir: root || at, dyn, files, tool: 'commit.js' };
  if (root) st.commitTools = (st.commitTools || []).concat({ sid: j.session_id, root, files });
  return files.length ? [{ sub: 'add', args: plan.files.map((f) => word(f.abs)), dir: root, dyn: '', tool: 'commit.js' }, gCommit] : [gCommit];
}
/** 这条命令查完、没拦下（放行或要用户确认）：给里面每次 commit.js 记一张票。拦下的不记 */
function noteCommitTools(st) {
  for (const t of (st && st.commitTools) || []) { try { require('./edited-files').writeTicket(t.sid, t); } catch (e) { /* 记不了票：commit.js 不提交，让它改用 git */ } }
}

module.exports = { RESERVE_MS, addedIn, stagedFiles, parseGit, messageOf, pushAnywhere, publishAnywhere, commitAll, gitIssue, tempIndexOf, newFilesIssue, consentIssue, plainPush, commitToolRun, noteCommitTools, formatIssue, specUnread, TYPES, FORMAT };
