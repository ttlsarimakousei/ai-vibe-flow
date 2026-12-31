'use strict';
/*
 * 项目自己的提交规范（仓库主人 2026-12-29 定的："如果当前项目中存在提交规范优先按照当前项目的为准"）。
 *
 * 套件自带一份（claude/rules/20-git-commit.md：7 个类型、只写一行）。项目里有自己的，类型、格式、正文、页脚、推送前要做的都按项目的；
 * 什么时候提交、推送要用户开口、只 add 自己改的、不 force 这几样照旧归套件管，项目的规范放不开它们。
 *
 * 去哪找（用脚本找，不让模型判断）：先看提交的那个仓库，没有再往上看壳子（子项目的规范常写在壳子里）。一个仓库里按这个顺序：
 *   1. 项目说明 .vibe/project.md 里写的一行"提交规范：docs/xx.md"；写"提交规范：用套件的"就不找了
 *   2. 专门的文档：文件名带"提交规范""提交约定"、commit-convention 这类，在根目录、docs、文档、.github 下面三层以内，认得出类型名单的
 *   3. commitlint 的配置
 *   4. CONTRIBUTING、AGENTS、CLAUDE 和名字带"规范""约定"的文档里，讲提交信息、列了类型的那一节
 *   5. 专门的文档，认不出类型名单、但看得出讲的是 git 提交的
 *
 * 能查的只有认得出来的几样：类型名单、许不许写 scope、摘要最多几个字、结尾能不能有句号。**拿不准就不查**，也不拿套件的规矩顶上去：
 * 误拦了，照项目规范写对的提交怎么改都过不去；漏查了，那份规范模型也读过。别的（正文写什么、动词开头）让模型读那份文档，
 * 所以第一次提交之前没读过它的，拦一次，叫它先读。
 */
const fs = require('fs');
const path = require('path');

const CONVENTIONAL = ['build', 'chore', 'ci', 'docs', 'feat', 'fix', 'perf', 'refactor', 'revert', 'style', 'test'];
const DOC_DIRS = ['docs', 'doc', 'document', 'documents', '文档', '规范', '.github', '.gitlab'];
const SKIP_DIR = /^(?:node_modules|target|dist|build|out|\.git|archive|history|openspec)$/i;
const DOC_FILE = /\.(?:md|markdown|txt)$/i;
// 文件名一看就是它的
const OWN_NAME = /提交(?:信息)?(?:规范|约定|格式|规则|说明)|commit[-_ ]?(?:message[-_ ]?)?(?:convention|guide|guideline|rule|spec|standard|format|规范|约定)s?|^(?:git[-_ ]?)?commits?\.(?:md|markdown|txt)$/i;
// 就叫这个名字的，正文没写 git 也认
const EXACT_NAME = /^(?:\d+[-_. ]*)?(?:(?:git|代码)[-_ ]?)?(?:提交(?:信息)?规范|commit[-_ ]?(?:message[-_ ]?)?(?:conventions?|guidelines?|rules?|spec))\.\w+$/i;
const GIT_TALK = /git\s*(?:commit|提交)|commit\s+(?:messages?|msg)|代码提交/i;
// 说的是表单、单据、事务这种提交
const NOT_GIT = /表单|单据|事务|草稿|vuex|附件|作业|审批/i;
const MAYBE_NAME = /规范|约定|convention|standard|guideline|^contributing|^agents\.|^claude\.|(?:^|[-_ ])git(?:[-_ .]|$)/i;
const HEADING = /提交(?:信息|规范|格式|约定|说明|规则)|commit\s*(?:message|convention|format|规范|信息)|^(?:git\s*)?提交(?:和推送|与推送|、推送)?$/i;
/** 是不是讲提交信息的标题：返回标题的文字，不是返回 '' */
function commitHeading(line) { const m = /^#{1,5}\s+(\S.{0,80})$/.exec(line); if (!m) return ''; const x = m[1].replace(/^[\d.、)）\s]+/, '').replace(/[\s#]+$/, ''); return HEADING.test(x) ? x : ''; }
const MAX = 200 * 1024;

const read = (f) => { try { const st = fs.statSync(f); if (!st.isFile() || st.size > MAX) return ''; const t = fs.readFileSync(f, 'utf8'); return t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t; } catch (e) { return ''; } };
const list = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return []; } };
// 一行太长的截断、连着的空格压成一个：几千个空格能让下面的正则试上几秒。行首的缩进留着
const linesOf = (text) => String(text).split(/\r?\n/).map((l) => l.slice(0, 400).replace(/(\S)[ \t]{2,}/g, '$1 ').trimEnd());
/** 提交类型的名单一定有 feat 和 fix；没有的是分支、命令、状态这些 */
const isTypes = (list) => { const s = new Set(list.map((x) => x.toLowerCase())); return list.length >= 3 && (s.has('feat') || s.has('feature')) && s.has('fix'); };

const WORD = /^\**`?([A-Za-z][A-Za-z-]{1,14})`?\**\s*(?:$|[（(:：].*$)/;
// 列的是分支、例子、常用的几个（没说只许用这些）：不当名单
const NOT_LIST = /分支|branch|示例|例子|例如|比如|举例|样例|对照|正确|错误|常用|常见|推荐|example|e\.g\.|such as|common/i;
const OPEN_END = /等(?:等)?\s*[。；;：:）)]?\s*$|可(?:以)?自行|可(?:以)?(?:新增|扩展|自定义|增加)|不限于|and so on|\betc\b|自定义/i;
// 一行里写完的名单：feat、fix、docs；feat|fix|docs；feat, fix, and docs
const SEP = '\\s*(?:[、,，/|&]\\s*(?:(?:and|or)\\b)?|(?:and|or)\\b|以及|还有|和|或|及|与)\\s*'; const ONE = '`?\\b[A-Za-z][a-z]{1,11}\\b`?';
const LISTED = new RegExp(ONE + '(?:' + SEP + ONE + '){1,}', 'g');
const wordsIn = (s) => s.match(/[A-Za-z]{2,12}/g).filter((x) => !/^(?:and|or)$/i.test(x));
// 名单后面还跟着分隔符、and：没列全，不认
const CUT = /^\s*(?:[、,，/|&]\s*(?:`?[A-Za-z]|$)|(?:and|or|plus)\b|以及|还有|和|或|及|与)/i;
/*
 * 列表项、表格的格子里一行写完的，要有凭据才认（复审 20270101：只靠排除词补不完，"feat、fix、refactor 必须写正文"也成了名单，合规的 docs 永远提交不了）：
 * 前面说了是类型（"类型只能用""type:"，表格看左边那一格），不是某几种类型（"必须写正文的类型"），名单后面这句话就完了
 */
const TYPE_CUE = /类型|\btypes?\b|前缀|\bprefix(?:es)?\b|标识|白名单|只能用|只许用|只用|\ballowed\b|\bone of\b/i;
const SOME_TYPES = /(?:要|需|必须|会|触发|关联|带|写|发版|算|属于|进)[^，,。；;:：]{0,20}的\s*(?:提交\s*)?(?:类型|types?)|\btypes?\s+(?:that|which|requir|need|trigger|with)|更新日志|变更日志|发布说明|版本号|触发|changelog|release\s*notes?|semver|trigger|(?:^|[\s（(，,。*])例\s*[:：]|旧的|停用|deprecated/i;
const LIST_END = /^[`*\])）】」"'\s]*(?:(?:这|共)?\s*[\d一二三四五六七八九十]+\s*(?:个|种|类|选一)|之一|其一|其中(?:之一|一个|一种)|中(?:选)?(?:的)?(?:一个|一种|之一)|里(?:选)?(?:的)?(?:一个|一种)?|以内|范围内|内)?[`*\])）】」"'\s]*(?:$|[。；;，,.（(])/;
const MORE = /自行|可(?:以)?(?:新增|扩展|增加)|自定义|不限于/;
// "类型是 feat、fix、perf，要写正文"：说的是这几类怎么样；"类型只能用 feat、fix、docs，必须小写"不是
const THEN = /^[`\s]*[，,]\s*(?:都)?(?:要|必须|需|会|才|就|则|可以)/; const STRICT = /只|仅|必须|限|固定|\bmust\b|\bonly\b|one of|allowed/i;
/** 类型名单：表格的一列、一条一条列的、"类型只有 feat、fix、docs"写在一行里的（单独一行，或者在列表项、表格的格子里），几处都有的并起来。拿不准的返回 [] */
function typesOf(text) {
  const lines = linesOf(text); const out = []; let heading = '';
  const add = (list) => { for (const x of list) if (!out.includes(x)) out.push(x); };
  // 名单上面最近的两行字、所在的标题、紧跟着的一行
  const around = (a, b) => { const up = []; for (let k = a - 1; k >= 0 && up.length < 2; k--) if (lines[k].trim()) { up.push(lines[k]); if (/^#/.test(lines[k])) break; } let k = b; while (k < lines.length && !lines[k].trim()) k++; return { up: heading + '\n' + up.join('\n'), down: k < lines.length && !/^[#|]/.test(lines[k]) ? lines[k] : '' }; };
  const take = (list, a, b) => { const c = around(a, b); if (isTypes(list) && new Set(list).size === list.length && !NOT_LIST.test(c.up) && !OPEN_END.test(up1(c.up)) && !/(?:可(?:以)?自行|可(?:以)?(?:新增|扩展|自定义|增加)|不限于)/.test(c.down)) add(list); };
  const up1 = (x) => x.split('\n')[1] || '';
  // 引出列表、表格的那一行（"类型：""示例："），不是冒号结尾的不算
  const lead = (a) => { let k = a - 1; while (k >= 0 && !lines[k].trim()) k--; return k >= 0 && /[:：]\s*\**$/.test(lines[k]) ? lines[k] : ''; };
  // 单独一行里写完的名单
  const inline = (l) => {
    for (const m of l.matchAll(LISTED)) {
      const list = wordsIn(m[0]); const head = l.slice(0, m.index); const rest = l.slice(m.index + m[0].length);
      // "不再单列 perf、build、ci"说的是不许用的；"feat、fix、docs 等"没列全
      if (!isTypes(list) || /(?:不|禁止|勿|别|去掉|废弃|no\b|not\b)[^，,。；;]{0,10}$/i.test(head) || NOT_LIST.test(heading + head) || CUT.test(rest) || /\b(?:and|or)`?$/i.test(m[0]) || /^\s*(?:等|之类|\.{2,}|…|etc)/i.test(rest)) continue;
      add(list);
    }
  };
  // 列表项、表格的格子里写完的：near 是引出它的话（它自己前面没写字的时候看），all 是标题、表头这些。返回认下来的词，不认返回 []
  const inside = (l, near, all) => {
    const out1 = [];
    for (const m of l.matchAll(LISTED)) {
      const head = l.slice(0, m.index).replace(/^\s*(?:[-*+]|\d+[.、)])\s+(?:\[[ xX]\]\s*)?/, ''); const rest = l.slice(m.index + m[0].length); const own = head.replace(/[`*（(\[【<"“\s]+/g, ' ').trim(); const cue = (own || near).split(/[。；;]/).filter((x) => x.trim()).pop() || '';
      if (!TYPE_CUE.test(cue) || SOME_TYPES.test(cue + ' ' + rest.split(/[。；;]/)[0]) || NOT_LIST.test(all + near + head) || SOME_TYPES.test(all) || /(?:不|禁止|勿|别|去掉|废弃|no\b|not\b)[^，,。；;]{0,10}$/i.test(head) || CUT.test(rest) || !LIST_END.test(rest) || MORE.test(rest) || (THEN.test(rest) && !STRICT.test(cue))) continue;
      out1.push(...wordsIn(m[0]));
    }
    return out1;
  };
  // 几条、几行里的并起来再看是不是类型名单："- 功能类型：feat、fix、perf"和"- 其他类型：docs、chore"
  // 有一条说了是类型、后面跟着英文，却没认下来（"其他类型：docs、chore 等""其他类型：docs"）：名单不全，整块都不认
  const together = (items) => {
    if (items.some((x) => !x.got.length && /(?:类型|\btypes?)[`*\s]*(?:只能是|是|为|有)?[`*\s]*[:：][`*\s]*[A-Za-z]/i.test(x.s) && !NOT_LIST.test(x.s) && !SOME_TYPES.test(x.s))) return;
    const u = [...new Set(items.flatMap((x) => x.got))]; if (isTypes(u)) add(u);
  };
  // 名单写到行尾没写完、下一行接着的，拼成一行
  const joined = (n, end, ok) => { let s = lines[n]; while (/[、,，/|&]\s*$/.test(s) && n + 1 < end && ok(lines[n + 1]) && s.length < 2000) s = s.trimEnd() + ' ' + lines[++n].trim(); return { s, n }; };
  const BULLET = /^\s*(?:[-*+]|\d+[.、)])\s+/;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^#{1,6}\s/.test(l)) { heading = l; continue; }
    if (/^\s*\|/.test(l)) {
      let e = i; while (e < lines.length && /^\s*\|/.test(lines[e])) e++;
      const rows = lines.slice(i, e).map((x) => x.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim()));
      // 表头写了"类型"的那一列，没有就第一列
      const col = Math.max(0, rows[0].findIndex((c) => /类型|type|前缀|prefix|标识/i.test(c)));
      const list = rows.map((r) => (WORD.exec(r[col] || '') || [])[1]).filter((x) => x && !/^type$/i.test(x));
      const had = out.length; if (!/分支|branch|示例|example/i.test(rows[0].join(' '))) take(list, i, e);
      // 没有哪一列是名单：看有没有哪一格里写完的（"| 类型 | feat、fix、docs |"）
      if (out.length === had) together(rows.map((r) => ({ s: r.slice(0, 2).join('：'), got: r.flatMap((c, n) => inside(c, r.slice(0, n).join(' '), [heading, lead(i), rows[0][n] || ''].join('\n') + '\n')) })));
      i = e - 1; continue;
    }
    if (/^\s*(?:[-*+]|\d+[.、)])\s+/.test(l)) {
      const list = []; let e = i;
      for (; e < lines.length; e++) { const m = /^\s*(?:[-*+]|\d+[.、)])\s+(.*)$/.exec(lines[e]); if (!m) { if (/^\s+\S/.test(lines[e])) continue; break; }
        // 名字后面是冒号、括号、破折号、中文说明，或者什么都没有；"- build the project"不是
        const w = WORD.exec(m[1]) || /^\**`([A-Za-z][A-Za-z-]{1,14})`\**\s/.exec(m[1]) || /^\**([A-Za-z][A-Za-z-]{1,14})\**\s*(?:[-—–=]+>?\s|\s[\u4e00-\u9fa5])/.exec(m[1]); if (w) list.push(w[1]); }
      // 一条一条列的不是名单：看有没有哪一条里写完的（"- 类型只能用 feat、fix、docs"，以前认不出，退回套件的 7 个类型，2027-01-01）
      const had = out.length; take(list, i, e);
      if (out.length === had) {
        const items = []; for (let n = i; n < e; n++) { const at = n; const x = joined(n, e, (y) => !BULLET.test(y)); n = x.n; items.push({ s: x.s, near: BULLET.test(x.s) ? lead(i) : lead(at) }); }
        // 前面没写字、只列了几个词的有好几条："类型：- feat、fix - docs、chore"，每一条都只有词才认
        const bare = items.filter((x) => BULLET.test(x.s)); const pure = bare.every((x) => /^[`A-Za-z、,，/|&\s]+$/.test(x.s.replace(BULLET, '')));
        together(items.map((x) => ({ s: x.s, got: bare.length > 1 && !pure && /^[`\s]*[A-Za-z]+`?\s*[、,，/|&]/.test(x.s.replace(BULLET, '')) ? [] : inside(x.s, x.near, heading + '\n' + lead(i) + '\n') })));
      }
      i = e - 1; continue;
    }
    const x = joined(i, lines.length, (y) => /^\s*`?[A-Za-z]/.test(y)); i = x.n; inline(x.s);
  }
  return out;
}

const TITLE = /摘要|标题|首行|第一行|主题|subject|header/i;
const OTHER_PART = /正文|页脚|正\s*文|body|footer/i;
// 说的是别的东西的标题，或者只是建议
const NOT_TITLE = /\bPR\b|\bMR\b|合并请求|pull request|merge request|分支|issue|议题|需求标题|缺陷标题/i;
const SOFT = /建议|尽量|最好|推荐|宜|放宽|should|recommend|prefer|try to/i;
/** 摘要最多几个字：那一行说的是摘要（标题、首行），或者它上面最近的小标题说的是。"每行不超过 72 字符"是正文的，PR 标题的、建议的都不算 */
function maxOf(text) {
  const lines = linesOf(text); let heading = '';
  for (let i = 0; i < lines.length; i++) {
    if (/^#{1,6}\s/.test(lines[i])) heading = lines[i];
    const m = /(?:不(?:得|能|要|可)?超过|最多|至多|控制在|小于等于|≤|<=|no more than|max(?:imum)?(?: of)?)\s*(\d{2,3})\s*(?:个)?\s*(?:汉字|中文|字符|字|characters?|chars?)/i.exec(lines[i]) || /(\d{2,3})\s*(?:个)?\s*(?:汉字|字符|字)\s*(?:以内|之内)/.exec(lines[i]);
    if (!m || /每行|per line/i.test(lines[i]) || SOFT.test(lines[i]) || NOT_TITLE.test(lines[i]) || NOT_TITLE.test(heading)) continue;
    const head = lines[i].slice(0, m.index);
    let part = TITLE.test(head) ? 'title' : OTHER_PART.test(head) ? 'other' : '';
    for (let k = i - 1; !part && k >= 0 && i - k <= 8; k--) if (/^\s*(?:#|\*\*|[-*+]?\s*\S{2,8}[:：]?\s*$)/.test(lines[k])) part = TITLE.test(lines[k]) ? 'title' : OTHER_PART.test(lines[k]) ? 'other' : '';
    if (part === 'title') return Number(m[1]);
  }
  return 0;
}
/** 明说了不许写 scope 的才算："不强制写 scope""没有 scope 时省略括号"不是 */
function noScopeOf(text) {
  return linesOf(text).some((l) => !/强制|必须|必填|时|if\b|when\b/i.test(l) && /(?:不写|不要写?|不带|不使用|不允许(?:写|使用|出现)?|不得(?:写|使用|出现)?|禁止(?:写|使用|出现)?|禁用)\s*`?scope\b|(?:do not|don't|never|must not)\s+(?:use|include|add|write)\s+(?:an?\s+)?`?scope\b/i.test(l));
}

const REBASE = /rebase|变基/i; const RB = '(?:git\\s+)?(?:pull\\s+--)?(?:rebas|变基)'; const MG = '(?:git\\s+)?(?:merge|合并)';
const NEVER = new RegExp('禁止|严禁|禁用|杜绝|避免|不(?:要|得|能|可|许|允许|准|用|应|建议|推荐|再|必|需|做)|不\\s*' + RB + '|不是\\s*(?:用\\s*)?' + RB + '|(?:代替|替代|取代)\\s*' + RB + '|无[需须]|没(?:有)?必要|勿|别(?!的|人|处|名)|\\bnot\\b|n[\'’]t\\b|\\bnever\\b|\\bavoid|\\bforbid|\\bprohibit|\\bwithout\\b|\\bno\\s+' + RB
  // 两样都行、更愿意用合并：拿不准，用合并
  + '|(?:instead\\s+of|over|rather\\s+than)\\s+(?:a\\s+)?' + RB + '|' + MG + '\\s*(?:或者?|/|\\bor\\b)\\s*' + RB + '|' + RB + '(?:e|ing)?\\s*(?:或者?|/|\\bor\\b)\\s*' + MG, 'i');
const DO = /用|先|前|走|执行|统一|改成|采用|保持|必须|需要|要求|默认|方式|\bpull\b|\buse\b|\busing\b|\bprefer\b|\brun\b|\balways\b|\bmust\b|\bbefore\b|\bgit\s+rebase\b/i;
/**
 * 这份规范是不是让落后时用变基。写着"禁止 rebase""不要变基"的以前也算写了变基，叫它做了规范不许做的事（2027-01-01）。
 * 说变基的那半句没有否定、又明说了用它的才算（"不要用 merge，统一用 rebase""推送前先 git pull --rebase"），只是提到的（"rebase 会改写历史"）不算；
 * 标题、引出列表和代码块的那一行带否定的，下面几条都不算。拿不准的返回 false，用合并：合并不动已有的提交
 */
function wantsRebase(text) {
  let heading = ''; let lead = '';
  // "避免合并提交"否定的是合并，不是变基
  const no = (s) => NEVER.test(s) && !/(?:合并提交|merge\s*commits?)/i.test(s);
  return linesOf(text).some((l) => {
    if (/^#{1,6}\s/.test(l)) { heading = l; lead = ''; }
    const below = /^\s*(?:[-*+]\s|\d+[.、)]|```|\||(?:git|\$)\s)|^\s{2,}\S/.test(l);
    const yes = REBASE.test(l) && !no(heading) && !(below && no(lead))
      && l.split(/[。；;]|\.\s/).some((s) => s.split(/[，,（）()]/).some((x) => REBASE.test(x) && !NEVER.test(x) && DO.test(x)) && !/^[^，,（(]*(?:禁止|严禁|never|do not|don['’]t|不要|不得|不许|不能)[^，,（(]*[，,]\s*(?:or\s+)?(?:git\s+)?rebase/i.test(s));
    if (!below && l.trim()) lead = l.split(/[。；;]/).filter((x) => x.trim()).pop() || '';
    return yes;
  });
}

/** 一份规范里能查的几样 */
function rulesOf(text) {
  const t = linesOf(text).join('\n');
  return {
    types: typesOf(t), noScope: noScopeOf(t), max: maxOf(t),
    noPeriod: t.split('\n').some((l) => /(?:不(?:加|带|要|用|写|以)|无|没有|去掉|省略)[^\n，,。；;]{0,6}句号/.test(l) && !OTHER_PART.test(l) && !SOFT.test(l)),
    // 写了英文冒号的格式、又没有一处用中文冒号的，中文冒号才算写错
    colon: /(?:<(?:type|类型)>|\btype|\b(?:feat|fix))`?(?:[（(<\[][^\n）)>\]]{0,20}[）)>\]])?!?: /i.test(t) && !/(?:type|类型|feat|fix)[>`]?(?:[（(][^\n）)]{0,20}[）)])?\s*：\s*(?:<|描述|内容|摘要|说明|标题)|全角|中文冒号/i.test(t),
  };
}

/** 讲提交信息的那一节：从标题到下一个同级或更高的标题 */
function sectionOf(text) {
  const lines = linesOf(text); let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) fence = !fence;
    const title = fence ? '' : commitHeading(lines[i]); if (!title) continue;
    const level = /^#+/.exec(lines[i])[0].length; let end = i + 1; let f = false;
    for (; end < lines.length; end++) { if (/^\s*```/.test(lines[end])) f = !f; const h = !f && /^(#+)\s/.exec(lines[end]); if (h && h[1].length <= level) break; }
    const body = lines.slice(i, end).join('\n');
    if (typesOf(body).length) return { title: level === 1 && end === lines.length ? '' : title, body }; // 整份就是它的，不叫"那一节"
  }
  return null;
}

/** 根目录和文档目录里的文档，三层以内，最多看 800 个名字 */
function docFiles(root) {
  const out = []; let left = 800;
  const walk = (dir, depth) => {
    for (const e of list(dir)) {
      if (left-- <= 0) return;
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 3 && !SKIP_DIR.test(e.name)) walk(f, depth + 1); } else if (DOC_FILE.test(e.name)) out.push(f);
    }
  };
  for (const e of list(root)) if (e.isFile() && DOC_FILE.test(e.name)) out.push(path.join(root, e.name));
  for (const e of list(root)) if (e.isDirectory() && DOC_DIRS.includes(e.name.toLowerCase())) walk(path.join(root, e.name), 1);
  walk(path.join(root, '.claude', 'rules'), 2);
  for (const f of ['.claude/CLAUDE.md']) if (fs.existsSync(path.join(root, f))) out.push(path.join(root, f));
  return out;
}

function commitlint(root) {
  const names = list(root).filter((e) => e.isFile()).map((e) => e.name);
  const name = names.find((n) => /^(?:\.commitlintrc(?:\.\w+)?|commitlint\.config\.\w+)$/i.test(n));
  let text = name ? read(path.join(root, name)) : ''; let file = name ? path.join(root, name) : '';
  if (!text && names.includes('package.json')) { try { const c = JSON.parse(read(path.join(root, 'package.json'))).commitlint; if (c) { text = JSON.stringify(c); file = path.join(root, 'package.json'); } } catch (e) { /* 不是 JSON */ } }
  if (!text) return null;
  const words = (x) => (x.match(/[A-Za-z][\w-]*/g) || []);
  // 只认错误级别（2）的；写了 type-enum 又读不出名单的（放在变量里、别的写法），不猜，类型不查
  const LV = "(?:2|(?:\\w+\\.)?Error)"; const q = '["\']?';
  const inline = new RegExp(q + 'type-enum' + q + '\\s*:\\s*\\[\\s*' + LV + '\\s*,\\s*' + q + 'always' + q + '(?:\\s+as\\s+const)?\\s*,\\s*\\[([^\\[\\]]*)\\]').exec(text);
  const block = /^\s*["']?type-enum["']?\s*:\s*\n\s*-\s*2\s*\n\s*-\s*["']?always["']?\s*\n((?:\s*-\s*(?:-\s*)?["']?[\w-]+["']?\s*(?:\n|$))+)/m.exec(text);
  // 类型写在变量里的是 [...types] 这种：带点的不认
  const own = inline && !/\.{3}/.test(inline[1]) ? words(inline[1]) : block ? words(block[1]) : [];
  const custom = /parserPreset|headerPattern|["']?plugins["']?\s*:/.test(text);
  const m = /["']?header-max-length["']?\s*:\s*\[\s*2\s*,\s*["']?always["']?\s*,\s*(\d+)/.exec(text);
  const types = custom ? [] : own.length ? own : /type-enum/.test(text) ? [] : /config-(?:conventional|angular)/i.test(text) ? CONVENTIONAL : [];
  return { file, rules: { types, noScope: /["']?scope-empty["']?\s*:\s*\[\s*2\s*,\s*["']?always/.test(text), max: 0, headerMax: m ? Number(m[1]) : 0, noPeriod: false, colon: types.length > 0 } };
}

/** 项目说明里点了名的：{ file } 或者 { kit: true }（写明用套件的），没写、文件不在返回 null */
function named(root) {
  const m = /^\s*(?:[-*+]\s*)?\**提交规范\**\s*[:：]\s*(.+)$/m.exec(read(path.join(root, '.vibe', 'project.md')));
  if (!m) return null;
  if (/^\**(?:用|按|就用)?\s*套件/.test(m[1])) return { kit: true };
  const p = /\]\(([^)]+)\)/.exec(m[1]) || /`([^`]+)`/.exec(m[1]) || /([^\s，,。；;（(]+\.\w{1,8})/.exec(m[1]);
  const file = p ? path.resolve(root, p[1]) : '';
  if (file && read(file)) return { file };
  try { require('./session').hookLog('项目说明里写的提交规范找不到：' + m[1].slice(0, 120)); } catch (e) { /* 记不了不影响 */ }
  return null;
}

function lookIn(root) {
  const n = named(root);
  if (n && n.kit) return { kit: true };
  if (n) { const t = read(n.file); const s = OWN_NAME.test(path.basename(n.file)) ? null : sectionOf(t); return { file: n.file, section: s ? s.title : '', rules: rulesOf(s ? s.body : t) }; }
  const docs = docFiles(root); let vague = null;
  for (const f of docs) {
    const base = path.basename(f); if (!OWN_NAME.test(base)) continue;
    const t = read(f); const rules = rulesOf(t);
    if (rules.types.length) return { file: f, section: '', rules };
    // 认不出类型名单的排到后面，而且要看得出讲的是 git 提交
    if (!vague && !NOT_GIT.test(base + t.slice(0, 2000)) && (GIT_TALK.test(t) || (EXACT_NAME.test(base) && /类型|格式|标题|摘要|type|format/i.test(t)))) vague = { file: f, section: '', rules };
  }
  const c = commitlint(root); if (c) return { file: c.file, section: '', rules: c.rules };
  for (const f of docs) if (MAYBE_NAME.test(path.basename(f)) || /[\\/]\.claude[\\/]rules[\\/]/.test(f)) { const s = sectionOf(read(f)); if (s) return { file: f, section: s.title, rules: rulesOf(s.body) }; }
  return vague;
}

/**
 * 这个仓库该按哪份提交规范：{ file, rel, section, root, rules }；没有（用套件的）返回 null。一次钩子里只找一遍。
 * dir 是仓库里的任意目录。子项目没有的往上找壳子的，最多三层，只认 git 仓库或者壳子
 */
function find(dir) {
  const start = path.resolve(dir);
  const go = () => {
    const S = require('./session'); let root = start;
    while (!fs.existsSync(path.join(root, '.git'))) { const up = path.dirname(root); if (up === root) { root = start; break; } root = up; }
    for (let at = root, n = 0; n < 4; n++) {
      // 用户目录、盘符根不算项目：那里的 CLAUDE.md 是套件自己的约定
      if (path.dirname(at) === at || fs.existsSync(path.join(at, '.claude', 'vibe-kit'))) break;
      if (n === 0 || fs.existsSync(path.join(at, '.git')) || S.isShell(at)) { const got = lookIn(at); if (got) return got.kit ? null : Object.assign(got, { root: at, rel: path.relative(at, got.file).split(path.sep).join('/') }); }
      at = path.dirname(at);
    }
    return null;
  };
  try { return require('./invocation').memo('commit-spec|' + start.toLowerCase(), go); } catch (e) { if (e && e.code === 'VIBE_HOOK_BUDGET') throw e; return go(); }
}

const nameOf = (spec) => spec.rel + (spec.section ? '"' + spec.section + '"那一节' : '');
const len = (s) => [...s].length;
const TYPED = /^([A-Za-z][\w-]*)(\s*[（(][^）)]*[）)])?(!)?\s*([:：])(\s*)(.*)$/;
/** 提交信息的第一行合不合这份规范：合返回 ''，不合返回哪里不对 */
function check(spec, first) {
  const r = spec.rules; const s = String(first).trim(); const out = [];
  // git 自己写的合并、撤销标题不管
  if (/^(?:Merge|Revert)\b/.test(s)) return '';
  const has = (x) => r.types.some((t) => t.toLowerCase() === x.toLowerCase());
  const m = TYPED.exec(s);
  if (r.types.length && !(m && has(m[1]))) {
    // 规范让在类型前后写需求号、图标的（"[PRJ-12] feat: x""✨ feat: x""PRJ-12: feat x"）：名单里的类型在就行
    const plainHead = m && !/\d/.test(m[1]);
    if (plainHead) out.push('类型 ' + m[1] + ' 不在名单里，只能是 ' + r.types.join(' / '));
    else if (!(s.match(/[A-Za-z]+/g) || []).some(has)) return '没写类型，要有这里面的一个：' + r.types.join(' / ');
  }
  if (m) {
    if (m[2] && r.noScope) out.push('不写 scope，去掉 ' + m[2].trim());
    if (r.colon && has(m[1]) && (m[4] === '：' || !m[5])) out.push('冒号用英文的，后面空一格');
    if (!m[6].trim()) out.push('冒号后面没写内容');
  }
  // 套件让写的来源不占字数
  const title = (m ? m[6] : s).replace(/\s*[（(]源自[^（()）]*[)）]\s*$/, '');
  if (r.max && len(title) > r.max) out.push('摘要 ' + len(title) + ' 个字，最多 ' + r.max + ' 个');
  if (r.headerMax && len(s) > r.headerMax) out.push('第一行 ' + len(s) + ' 个字符，最多 ' + r.headerMax + ' 个');
  if (r.noPeriod && /。$/.test(title)) out.push('结尾不加句号');
  return out.join('；');
}

/** 不合规范时拦下的话 */
function wrong(spec, first, why) {
  return '[vibe-kit] 提交信息不符合这个项目的提交规范（' + nameOf(spec) + '）：' + JSON.stringify(first) + '\n' + why + '。'
    + '\n别的（正文、页脚、怎么开头）也按那份规范来，它和套件的说法不一样的以它为准；没读过先读：' + spec.file;
}
/** 提交、推送之前给模型的一句 */
function hint(spec) {
  return '这个项目有自己的提交规范：' + nameOf(spec) + '。提交信息的类型、格式、正文、页脚，推送前要做的（比如先拉再推），都按它，和套件的说法不一样的以它为准；没读过先读：' + spec.file
    + '。什么时候提交、只 add 自己改的、推送要用户开口，照旧按套件的。';
}
/**
 * 一次工具调用碰的是不是这份规范。只比文件名的话，读过 a 仓库的 CONTRIBUTING.md，b 仓库的也算读过（2027-01-01），所以按完整路径比。
 * 命令里的相对路径照当时的目录、命令里 cd 和 -C 到的目录去接；接出来是另一个真有的文件才算没碰它，接不出来的（写在变量里）算碰过，不多拦一次
 */
function touches(c, spec, cwd) {
  const i = c.input || {}; const base = path.basename(spec.file).toLowerCase(); const shell = /^(?:Bash|PowerShell)$/.test(c.name);
  // Grep 的 glob 里点了名的，接在它搜的目录后面
  const file = shell ? '' : i.file_path || (i.glob && !/[*?{]/.test(i.glob) ? path.join(i.path || '.', i.glob) : i.path) || ''; const cmd = shell ? String(i.command || '') : '';
  if (!(shell ? cmd : String(file)).toLowerCase().includes(base)) return false;
  const S = require('./session'); const { local } = require('./shell-words'); const want = S.normKey(spec.file); const here = cwd || spec.root;
  const at = (p, dirs) => { const all = dirs.map((d) => path.resolve(d, local(p))); return all.some((f) => S.normKey(f) === want) || !all.some((f) => fs.existsSync(f)); };
  if (!shell) return path.basename(String(file).replace(/\\/g, '/')).toLowerCase() === base && at(String(file), [here]);
  // 命令里写到它的地方：往回找到词的开头；在引号里的再从引号算一遍（路径里有空格）。只往回看 400 个字，长命令（heredoc、base64）里用正则去配会卡上十几秒（复审 20270101）
  const low = cmd.toLowerCase(); const named = [];
  for (let k = low.indexOf(base), n = 0; k >= 0 && n < 50; k = low.indexOf(base, k + base.length), n++) {
    const end = k + base.length; const back = cmd.slice(Math.max(0, k - 400), k); named.push(/[^\s"'`;|&<>()=,]*$/.exec(back.slice(-300))[0] + cmd.slice(k, end));
    const q = cmd[end]; if (q === '"' || q === "'") { const o = back.lastIndexOf(q); if (o >= 0 && !back.slice(o).includes('\n')) named.push(back.slice(o + 1) + cmd.slice(k, end)); }
  }
  let cd = here; const dirs = [here];
  for (const m of cmd.matchAll(/(?:^|[\s;&|(])(?:cd|pushd|Set-Location|sl|-C)\s+(?:(?:-(?:Literal)?Path|\/d)\s+)?(?:"([^"\n]{1,400})"|'([^'\n]{1,400})'|([^\s"';&|()]{1,400}))/gi)) { const to = local(m[1] || m[2] || m[3]); dirs.push(path.resolve(here, to), cd = path.resolve(cd, to)); if (dirs.length > 40) break; }
  // git show HEAD:docs/x.md：冒号前面的是版本，不是盘符
  const got = named.map((p) => p.replace(/^[^:/\\]{2,}:/, '')); const exact = (p) => dirs.some((d) => S.normKey(path.resolve(d, local(p))) === want);
  return got.some(exact) || (!got.some((p) => dirs.some((d) => fs.existsSync(path.resolve(d, local(p))))) && got.length > 0);
}
/** 这个会话读过它没有：每次都带着的（CLAUDE.md、.claude/rules）算读过；别的看有没有工具读过这个文件 */
function known(spec, entries) {
  if (/(?:^|\/)(?:CLAUDE\.md|\.claude\/rules\/[^/]+)$/i.test(spec.rel)) return true;
  if (/^AGENTS\.md$/i.test(spec.rel) && /@AGENTS\.md/i.test(read(path.join(spec.root, 'CLAUDE.md')))) return true;
  const S = require('./session');
  try { return S.toolCalls(entries, 0).some((c) => /^(?:Read|Edit|Write|MultiEdit|Bash|PowerShell|Grep)$/.test(c.name) && touches(c, spec, (entries[c.i] || {}).cwd)); } catch (e) { return true; }
}
/** 这个会话第一次说到这份规范：记下来，返回 true；说过了返回 false */
function firstTime(spec, j) {
  const sid = j && j.session_id; if (!sid || sid === 'unknown') return false;
  const S = require('./session'); let fresh = false; const k = S.normKey(spec.file);
  S.updateState(sid + '-commit-spec', (o) => { if (!o[k]) { o[k] = Date.now(); fresh = true; } });
  return fresh;
}
/** 第一次提交之前没读过那份规范：拦一次，叫它先读（一个会话、一份规范只拦一次）。不用拦返回 '' */
function readFirst(spec, j) {
  if (!j || !j.transcript_path || known(spec, require('./session').tailEntries(j.transcript_path, 3000000)) || !firstTime(spec, j)) return '';
  return '[vibe-kit] 提交之前先读这个项目的提交规范，这个会话还没读过：' + spec.file + (spec.section ? '（"' + spec.section + '"那一节）' : '') + '。提交信息按它重新写一遍再提交，它和套件的说法不一样的以它为准。只提醒这一次。';
}
/** 这几个目录（和它们下面的子项目）用到的规范，去重 */
function findAll(dir) {
  const S = require('./session'); const out = [];
  for (const d of [dir].concat(S.isShell(dir) ? S.nestedRepos(dir).slice(0, 8) : [])) { const s = find(d); if (s && !out.some((x) => x.file === s.file)) out.push(s); }
  return out;
}
module.exports = { find, findAll, check, wrong, hint, known, firstTime, readFirst, rulesOf, typesOf, sectionOf, wantsRebase };
