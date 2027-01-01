'use strict';
/*
 * UserPromptSubmit 钩子：防止"被打断后忘了自己在干什么"。
 * 现象：模型正在执行某条 OpenSpec 指令（比如 /opsx:apply），用户中途打断聊了几句，
 * 之后它就忘了原来在执行什么，不再按那条指令的步骤走，开始凭印象做。
 * 做法：用户发消息时，从会话记录里确定性地取出两件事，用一两行带给模型：
 *   1. 刚才有没有打断过，被打断的是哪条流程指令
 *   2. 这个会话在做的 OpenSpec 变更做到第几项，下一项是什么（这个会话没碰过的变更不提，比如壳子里 git pull 下来的同事的）
 * 提醒得不准比不提醒更糟，所以口气分档：
 *   指令发出后紧接着就被打断   → 肯定句：回应完回到这条指令的步骤
 *   中间隔了一两句对话         → 条件句：没做完就接着做，做完了就别回头重跑
 *   隔了三句以上、或任务已全部打勾 → 不提
 * 打断之后用户已经又说了三句以上，也不再提。stdout 的内容会作为上下文交给模型。
 * 顺带的几件事：
 *   连续工作默认自动压缩；仅用户选择旧交接策略时提醒交接线。用量取状态栏或会话记录，不借旧文档恢复许可。
 *   全自动模式开着时，这句话算不算在走 OpenSpec 流程、在流程的哪一段（写提案 plan / 做任务 apply），在这里定（decideFlow）：
 *   不在流程里、或者还在写提案那一段，这一轮照有人在的样子来（全自动只管 apply 之后，用户 2026-10-07 定的）。
 *   这句话开工了（敲了 /opsx:apply、说了"开工""把 1.1 做了"）：告诉用户这次全自动开没开（systemMessage，不进模型的上下文，不打断干活）。
 *   开工前不自动拉代码（2026-10-17 起，用户自己拉）。
 *   用户给了登录账号（"账号 admin 密码 …""用 admin/… 登录"）、说到了怎么启动：提醒记进 .vibe/login.json、项目说明，下次不用再问（第 75 条，lib/login.js promptHint）。
 */
const fs = require('fs');
const path = require('path');
const intent = require('../lib/intent');
const { blockOut, atHome, FLOW_SLASH, FLOW_TAG, APPLY_SLASH, APPLY_TAG, applyIntent, BUG_REPORT, WANTS_PROPOSAL, SMALL_FIX_TEXT, flowState, flowDone, flowAdopt, setFlow, flowTouch, mentionsChange, activeChanges, allChanges, tailEntries, textOf, lastUsageTokens, readConfig, contextPercent, readState, writeState, hookLog, snapshotArtifacts, normKey, handoverStale, convUpdateNotice, proposalReviewed, changeRoots, isTaskNotePrompt, sessionChanges, KIT, cli } = require('../lib/session');
// "不要停""别等我，做完再说""不用问我"：开头是"不 / 别"，意思却是接着做
const KEEP_GOING = /^(不要|不用|别|甭|不必|无需)再?(停|等|问|管我|确认|请示|汇报|担心)/;
// 让它停的话，只认两种。以前只看开头是不是"不用 / 不要 / 别 / 停"："不要停，把剩下的做完"也被当成停，全自动这一轮就按没开算，提问框不拦，活停在那里等人
//   开头就是"停 / 暂停 / 等等 / 等一下 / stop"，后面是标点、语气词或者没了（"停车场加个导出"不算）
//   整句很短（去掉标点不超过 8 个字），开头是"不用 / 不要 / 别做 / 先别 / 算了 / 取消 / 等等"这类
const HALT = /^(请?先?停|暂停|等等|等一下|等会儿?|stop)(了|下|一下|住|吧|啊)*([\s，,。.！!~～…、；;:：]|$)/i;
const SHORT_NO = /^(不用|不要|别[做弄改动写提继管搞跑执推再了急]|先别|算了|取消|先停|暂停|等等|等一下|等会)/;
// "先别改代码，先分析一下原因""不要改代码，只说原因""先别动手"：做任务时说的，这一轮别往下做，收工时不催；再开口照旧接着做（复审 R4）
const HANDS_OFF = /^(?:(?:等等|等一下|你|那|好的?)[，,\s]*)*(?:先别|别|先不要|不要|先不|不用)\s*(?:急着|忙着|着急|再)?\s*(?:(?:改|写|动|碰)\s*(?:任何|这些|这个|里面的?)?\s*(?:代码|源码|文件)|动手|(?:往下|往后|接着|继续)\s*(?:做|改|写))(?:了|吧)?(?=$|[\s，,。.！!；;])/;
function isStop(p) {
  if (KEEP_GOING.test(p)) return false;
  return HALT.test(p) || (SHORT_NO.test(p) && p.replace(/[\s，,。.！!？?~～…、；;:：]/g, '').length <= 8);
}
const EXIT_FLOW = /^(退出流程|不走流程了|不走 ?openspec 了?)[\s。！!，,.~～]*$/i;
const ONLY_PLAN = /只写需求|只(?:写|出)(?:提案|文档)/;
const ASKING = /(?:[？?]|吗|么|呢)[\s。.!！~～]*$/;
/**
 * 这句话之后在不在流程里、在哪一段（用户 2026-11-03 定的，规矩见 lib/session-flow.js 开头）。
 * 返回 { on, cont: 接着原来的流程（不算新进）, stage: plan 写需求 / apply 做任务, applyStart: 这句话开工了（要告诉用户全自动开没开） }
 */
function decideFlow(j, cfg, note, resumed) {
  let prev = flowState(j);
  // 装这一版之前就开着的会话头一回开口：先照以前的算法接过来（它动过变更就算在流程里）
  if (prev.at === undefined && cfg.autoSwitch) prev = flowAdopt(j);
  // 它动过的变更都归档了：流程走完了
  if (flowDone(j)) { if (prev.on) setFlow(j, false, '变更归档了'); prev = Object.assign({}, prev, { on: false }); }
  const prevStage = prev.stage === 'apply' ? 'apply' : 'plan';
  // 后台任务做完的通知不是用户说的话：跟原来一样
  if (note) return { on: !!prev.on, cont: true, stage: prevStage, applyStart: false };
  const p = String(j.prompt || '').trim();
  const applyCmd = APPLY_SLASH.test(p) || APPLY_TAG.test(p);
  const flowCmd = FLOW_SLASH.test(p) || FLOW_TAG.test(p) || applyCmd;
  let on = !!prev.on;
  let why = prev.why || '';
  let stage = prevStage;
  let paused = false; let aside = false; let drop = false;
  if (flowCmd) { on = true; why = '敲了 OpenSpec 的命令'; stage = applyCmd ? 'apply' : 'plan'; }
  else if (resumed) { on = true; why = '用户明确选择手动交接'; stage = 'plan'; }
  else if (on) {
    if (EXIT_FLOW.test(p)) { on = false; why = '用户说退出流程'; }
    else if (ASKING.test(p) || /^\s*\//.test(p)) { /* 问句、斜杠命令不动阶段 */ }
    // 明说收回开工的（"先别开工""只写需求"）才退回写需求、清开工范围；"停""等等，这个按钮先改成红色"只记暂停，范围留着，说"继续"接着做。
    // 以前用 denied(p, 'apply') 判、又排在"停"前面，"等等，……""不要执行任务 2.3 了，先做 2.4"都把范围清掉，之后说"继续"也改不了代码（全量审核 A4）
    else if (intent.holdsApply(p)) { stage = 'plan'; drop = true; }
    else if (isStop(p) || (stage === 'apply' && HANDS_OFF.test(p))) paused = true;
    else if (looksLikeOutputRequest(p)) aside = true;
    else if (applyIntent(p)) stage = 'apply';
  }
  setFlow(j, on, why, on ? stage : undefined);
  // 命令里点了名的变更：算这个会话在做的（收工时只催它）
  if (flowCmd) { try { for (const c of allChanges(j.cwd || process.cwd())) if (mentionsChange(p, c.name)) flowTouch(j, c.dir, false); } catch (e) { /* 记不了：写它的产物时还会记 */ } }
  const hold = drop || (on && (ONLY_PLAN.test(p) || intent.holdsApply(p)));
  require('../lib/session').updateState(String(j.session_id) + '-flow', (s) => {
    s.paused = paused; s.aside = aside;
    if (hold) s.holdApply = true; else if (applyCmd || (applyIntent(p) && !ASKING.test(p))) s.holdApply = false;
    if (drop) delete s.applyScope;
  });
  if (on && stage === 'apply' && applyIntent(p) && !ASKING.test(p)) {
    // 用户只说"开工"、有几个变更时，看模型刚才那段话点的是哪个（#214）
    let said = '';
    try { const es = j.transcript_path ? tailEntries(j.transcript_path, 3000000) : []; const v = require('../lib/session').lastUserVoice(es); said = require('../lib/session').saidBefore(es, v && v.kind === 'prompt' && v.text === p ? v.pos : es.length); } catch (e) { said = ''; }
    const permit = require('../lib/apply-scope').grant(j, p, '', { said });
    if (!permit.ok) { stage = 'plan'; setFlow(j, true, permit.reason, 'plan'); }
  }
  const nowStage = stage === 'apply' ? 'apply' : 'plan';
  const applyStart = on && nowStage === 'apply' && applyIntent(p) && !ASKING.test(p);
  if (cfg.autoSwitch && (!!prev.on !== on || (on && prevStage !== nowStage))) hookLog('全自动模式 这个会话' + (on ? (prev.on ? '' : '进了 OpenSpec 流程：' + why + '，') + (nowStage === 'apply' ? '在做任务那一段' : '在写需求那一段') : '不在流程里了'));
  return { on, cont: !flowCmd && !resumed && !!prev.on, stage: nowStage, applyStart };
}
/**
 * 切到表外的 change（没有 plan.md、或者不在表里）：/vk-resume <变更名>，不归哪个大任务（问题表第 49、50 条）
 */
function resumeOutside(j, c, S) {
  const list = require('../lib/task-types').tasks(c.dir);
  const done = list.filter((x) => x.done).length;
  // 只要没归档都能切（第 60 条，仓库主人 2026-11-05）：任务都勾完的切过去等用户说要做什么
  const finished = list.length > 0 && done === list.length;
  // 接回就算开工（第 53 条，仓库主人 2026-11-04 定的）：任务写好了的直接进做任务那一段。
  // 还没开工、需求还没整套审过的先审（第 85 条，2026-11-12）；没开工的接回就开自动（2026-11-18 实施一律自动）
  let reviewed = done > 0; try { reviewed = reviewed || (list.length > 0 && require('../lib/flow-policy').allDone(c.dir, 'proposal')); } catch (e) { /* 算不了按没审 */ }
  const stage = list.length && reviewed ? 'apply' : 'plan';
  S.updateState(String(j.session_id) + '-flow', (s) => { delete s.task; s.current = c.name; s.currentDir = c.dir; if (finished) s.keepCurrent = c.name; else delete s.keepCurrent; s.paused = false; s.aside = false; s.holdApply = false; });
  S.setFlow(j, true, '切到 ' + c.name, stage);
  S.flowTouch(j, c.dir, false);
  if (stage === 'apply') { try { require('../lib/apply-scope').grant(j, c.name, ''); } catch (e) { /* 开工范围记不了：改代码时会说 */ } }
  // 接回就开工、还没开着自动的：直接开（2026-11-18 实施一律自动，以前开工前问一次自动还是人工）
  if (stage === 'apply' && !done && S.sessionAuto(j) !== true) { try { require('../lib/auto-run').autoOn(j, '/vk-resume 接回开工'); } catch (e) { /* 记不了：照人工 */ } }
  const step = finished ? FINISHED_STEP : stage === 'apply' ? '接着做任务（自动实施）' : list.length ? '先把需求整套审过（review.js run --change ' + c.name + ' --mode proposal --point tasks，不用问用户），改到过了再问开不开始实施' : '写需求（一次写到 tasks）';
  return { user: '[vibe-kit] 切到 ' + c.name + '（不归哪个大任务）：做到 ' + done + '/' + list.length + '。下一步：' + step + '。', model: '用户敲了 /vk-resume ' + c.name + '，切到这个变更（不归哪个大任务），做到 ' + done + '/' + list.length + '。先读它的文档，再' + step + '。提交、推送、归档的许可不恢复，照常按提交方式和用户的话来。' + linkHints(j, S) };
}
const FINISHED_STEP = '任务都勾完了、还没归档，等用户说要做什么（改问题、补任务、核验、归档），不要自己接着做别的';
/** 切完之后顺带问：没归到大任务、可能是一件事的 change（第 61 条）。不在选 change 的提问框之前问，答案会混 */
function linkHints(j, S) {
  try { if (S.readConfigFor(j).autoSession === true) return ''; const out = S.changeRoots(j.cwd || process.cwd()).flatMap((r) => { const Link = require('../lib/plan-link'); return [Link.tidyHint(path.dirname(r)), Link.groupHint(path.dirname(r))]; }).filter(Boolean); return out.length ? '\n' + out.join('\n') : ''; } catch (e) { return ''; }
}
/**
 * /vk-resume：接回没做完的大任务（用户 2026-11-03 定的）。阶段从文件算；死机前开着自动就接着开；提交、推送、归档的许可不恢复。
 * 写变更名就切到这个 change（第 49、50 条）：状态栏跟着它，打勾不按表的顺序拦，做完了回到表的顺序。写大任务名：回到表的顺序。
 * 不写名字（第 54 条，2026-11-04）：不替用户挑，列出没归档的 change，让模型用提问框问；用户答了，收工钩子照 /vk-resume <名字> 切（resumePicked）。
 * 接回一个任务已经写好的 change 就算开工（第 53 条）。表外的 change 先补进 plan.md（第 55 条）。
 */
const RESUME_CMD = /^\s*\/vk-resume(?:\s+([\s\S]*?))?\s*$/i;
const RESUME_TAG = /<command-name>\s*\/?vk-resume\s*<\/command-name>(?:[\s\S]*?<command-args>([\s\S]*?)<\/command-args>)?/i;
function resumeTask(j) {
  const raw = String(j.prompt || '');
  const m = RESUME_CMD.exec(raw) || RESUME_TAG.exec(raw);
  if (!m) return null;
  const S = require('../lib/session'); const B = require('../lib/big-task');
  const typed = String(m[1] || '').trim();
  if (!typed) return resumeAsk(j, S);
  // 表外的、和大任务有关系的 change 先补进 plan.md：补进这个会话在做的大任务，没有就按规矩挑（第 55、97 条）。没关系的照样切得过去，走 resumeOutside
  try { const cur = B.forSession(j); for (const root of S.changeRoots(j.cwd || process.cwd())) S.planAddUnlisted(path.dirname(root), { prefer: cur ? cur.name : '' }); } catch (e) { /* 补不了照旧 */ }
  const all = B.tasks(j.cwd || process.cwd());
  // 不分大小写；后面多写了话（/vk-resume c2 继续做）认第一个词
  const known = all.flatMap((t) => [t.name].concat(t.changes.map((c) => c.name))).concat(S.allChanges(j.cwd || process.cwd()).map((c) => c.name));
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const want = known.find((n) => n === typed) || known.find((n) => same(n, typed)) || known.find((n) => same(n, typed.split(/\s+/)[0])) || typed;
  const byName = want ? all.find((t) => t.name === want) : null;
  const inTask = want && !byName ? all.find((t) => t.changes.some((c) => c.name === want)) : null;
  const pointed = inTask ? inTask.changes.find((c) => c.name === want) : null;
  if (want && !byName && !inTask) { const c = S.allChanges(j.cwd || process.cwd()).find((x) => x.name === want); if (c) return resumeOutside(j, c, S); }
  if (pointed && pointed.archived) return { user: '[vibe-kit] ' + want + ' 已归档，没切。', model: '用户敲了 /vk-resume ' + want + '，这个变更已归档，没切。告诉用户，不用做别的。' };
  // 只要没归档都能切（第 60 条）：任务都勾完的切过去等用户说要做什么，不回表的顺序
  const finished = !!pointed && pointed.total > 0 && !pointed.todo;
  const open = all.filter((t) => B.phaseOf(t).phase !== 'done');
  if (!open.length) return { user: '[vibe-kit] 没有没做完的大任务。', model: '用户敲了 /vk-resume，但 openspec/plan.md 里没有没做完的大任务。告诉用户，不用做别的。' };
  const task = open.find((t) => t === byName || t === inTask) || null;
  if (!task) {
    const list = open.map((t) => t.name + '（' + B.progressText(t) + '）').join('；');
    return { user: '[vibe-kit] ' + (want ? '没找到 ' + want + '。' : '') + '没做完的大任务：' + list + '。敲 /vk-resume <大任务名或变更名> 接回。', model: '用户敲了 /vk-resume，' + (want ? '没找到 ' + want + '，' : '') + '有几个没做完的大任务：' + list + '。列给用户，等用户敲 /vk-resume <名字>，不要自己选。' };
  }
  S.updateState(String(j.session_id) + '-flow', (s) => { s.task = task.name; s.paused = false; s.aside = false; s.holdApply = false; if (pointed) { s.current = want; if (pointed.dir) s.currentDir = pointed.dir; else delete s.currentDir; } else { delete s.current; delete s.currentDir; } if (finished) s.keepCurrent = want; else delete s.keepCurrent; });
  const ph = B.phaseFor(j, task);
  // 接回就算开工（第 53 条，仓库主人 2026-11-04 定的）：要做的 change 任务已经写好了，直接进做任务那一段，不用再说一次开工
  const target = task.changes.find((c) => c.name === ph.change) || {};
  const ready = ph.phase === 'plan' && (target.total || 0) > 0;
  // 需求写完要先整套审过才开工（第 85 条，2026-11-12）：任务写好了、还没审过的接回写需求那一段，先审
  let reviewed = false; try { reviewed = ready && !!target.dir && require('../lib/flow-policy').allDone(target.dir, 'proposal'); } catch (e) { reviewed = false; }
  const stage = ph.phase === 'explore' || (ph.phase === 'plan' && !reviewed) ? 'plan' : 'apply';
  S.setFlow(j, true, '接回大任务 ' + task.name, stage);
  for (const c of task.changes) if (c.exists) S.flowTouch(j, c.dir, false); // 接回不算碰过：上个会话勾完没审的还要审（oldDone）
  const autoBack = B.taskState(task).auto === true;
  if (autoBack) S.setSessionAuto(j, true, '/vk-resume 接回');
  // 接回就开工、死机前没开着自动的：直接开（2026-11-18 实施一律自动，以前开工前问一次自动还是人工）。
  // 死机前这个 change 在提问框里选过人工的（老版本的选项）不开（复审 20261112 R6）
  const pickedManual = (B.taskState(task).asked || {})[ph.change] === 'off';
  // 死机前用户说过停的（复审 R9）：不开，这个会话记成说过停，他说继续、开工时再开
  const saidStop = B.taskState(task).stopped === true;
  if (reviewed && !autoBack && saidStop) S.updateState(String(j.session_id) + '-flow', (s) => { s.autoStopped = true; return s; });
  else if (reviewed && !autoBack && !pickedManual) { try { require('../lib/auto-run').autoOn(j, '/vk-resume 接回开工'); } catch (e) { /* 记不了：照人工 */ } }
  if (stage === 'apply') { try { require('../lib/apply-scope').grant(j, ph.change || (task.changes.find((c) => c.exists) || {}).name || '', ''); } catch (e) { /* 开工范围记不了：改代码时会说 */ } }
  const STEP = { explore: '接着探索，把结果写进探索记录', plan: ready ? ph.change + ' 的任务写好了、需求还没整套审过：先审（review.js run --change ' + ph.change + ' --mode proposal --point tasks，不用问用户），改到过了再问开不开始实施' : '写 ' + ph.change + ' 的需求（一次写到 tasks）', apply: finished ? want + ' 的' + FINISHED_STEP : '接着做 ' + ph.change + ' 的任务', selftest: '任务都做完了：全面自测', verify: '等用户人工核验', archive: '接着按表的顺序归档 ' + ph.change };
  if (reviewed) STEP.plan = '接着做 ' + ph.change + ' 的任务（任务写好了、需求审过了，接回就算开工）' + (pickedManual ? '，用户死机前选过人工' : saidStop && !autoBack ? '，用户死机前说过停：先等用户说继续、开工再接着自动做' : '，自动实施');
  const rel = task.explore ? '探索记录 ' + task.explore + '（公共几节和 ' + (ph.change || '要做的 change') + ' 那一节）、' : '';
  return {
    user: '[vibe-kit] ' + (pointed ? '切到 ' + want + '，大任务 ' : '接回大任务 ') + task.name + '：' + B.progressText(task) + (autoBack ? '；自动已恢复' : '') + '。下一步：' + STEP[ph.phase] + '。',
    model: '用户敲了 /vk-resume' + (pointed ? ' ' + want + '，切到这个 change（用户定的，不按表的顺序），大任务 ' : '，接回大任务 ') + task.name + '：' + B.progressText(task) + '。先读 ' + task.planFile + '、' + rel + '前面 change 的 design 和 revisions，再' + STEP[ph.phase] + '。提交、推送、归档的许可不恢复，照常按提交方式和用户的话来。' + linkHints(j, S),
  };
}
/** /vk-resume 不写名字（第 54 条，仓库主人 2026-11-04 定的）：不替用户挑，列出没归档的 change，让模型用提问框问 */
function resumeAsk(j, S) {
  const cwd = j.cwd || process.cwd();
  try { for (const root of S.changeRoots(cwd)) S.planAddUnlisted(path.dirname(root), { single: true }); } catch (e) { /* 补不了照旧 */ }
  const list = S.allChanges(cwd);
  if (!list.length) return { user: '[vibe-kit] 没有没归档的 change。', model: '用户敲了 /vk-resume，但没有没归档的 change。告诉用户，不用做别的。' };
  const T = require('../lib/task-types');
  const info = list.map((c) => { const ts = T.tasks(c.dir); const done = ts.filter((x) => x.done).length; return c.name + '（' + (ts.length ? '做到 ' + done + '/' + ts.length : '还没写任务') + '）'; });
  writeState(String(j.session_id) + '-resume-ask', { at: Date.now(), names: list.map((c) => c.name) });
  return {
    user: '[vibe-kit] 没归档的 change：' + info.join('、') + '。在提问框里选一个，或者自己输入名字。',
    model: '用户敲了 /vk-resume，没写名字：不要自己挑，也不要接着做任何 change。现在只做一件事：用一个提问框问用户切到哪个 change，一个 change 一个选项（label 写变更名，description 写进度）；超过 4 个的，问题里写全名字，选项放前 4 个，用户可以在"其他"里输入名字。没归档的有：' + info.join('、') + '。问完就停，不读文件、不改东西；用户选了之后套件会切过去，照那时的提醒做。',
  };
}
/** 第 54 条：/vk-resume 不写名字、提问框问了，用户答了：照 /vk-resume <名字> 切过去。用户写的名字不在表里但真有这个 change 的，先补进 plan.md。返回 { user, model } 或 null */
function resumePicked(j) {
  const k = String(j.session_id || '') + '-resume-ask';
  const st = readState(k);
  if (!st.at) return null;
  const S = require('../lib/session');
  let vs = [];
  try { vs = S.turnVoices(tailEntries(j.transcript_path, 3000000)); } catch (e) { return null; }
  const first = vs[0];
  const m = first ? RESUME_CMD.exec(String(first.text || '')) : null;
  // 这一轮不是那次不带名字的 /vk-resume（用户又说了别的）：作废
  if (!m || String(m[1] || '').trim()) { writeState(k, {}); return null; }
  const answers = vs.slice(1).filter((v) => v.kind === 'answer').flatMap((v) => v.answers.map((x) => String(x.a || '').trim())).filter(Boolean);
  if (!answers.length) return null;
  writeState(k, {});
  const known = S.allChanges(j.cwd || process.cwd()).map((c) => c.name);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const a of answers) {
    const hit = known.find((n) => n.toLowerCase() === a.toLowerCase()) || known.slice().sort((x, y) => y.length - x.length).find((n) => new RegExp('(^|[^\\w.-])' + esc(n) + '($|[^\\w.-])', 'i').test(a));
    if (hit) return resumeTask(Object.assign({}, j, { prompt: '/vk-resume ' + hit }));
  }
  return { user: '[vibe-kit] 没找到 ' + answers.join('、') + ' 这个 change，没切。', model: '用户在提问框里答的是"' + answers.join('、') + '"，这里没有这个没归档的 change，没切。告诉用户没找到，列出没归档的：' + known.join('、') + '；用户要切的话再敲 /vk-resume <名字>。不要自己挑。' };
}
/** 有没做完的大任务、这个会话又没在流程里：第一句话告诉用户一次（模型知道用户不知道，死机回来找不到） */
function resumeHint(j) {
  const k = String(j.session_id || 'unknown') + '-resume-hint';
  if (readState(k).at) return '';
  writeState(k, { at: Date.now() });
  const B = require('../lib/big-task');
  const open = B.tasks(j.cwd || process.cwd()).filter((t) => !t.legacy && B.phaseOf(t).phase !== 'done');
  if (!open.length) return '';
  return '[vibe-kit] 有没做完的大任务：' + open.map((t) => t.name + '（' + B.progressText(t) + '）').join('；') + '。要接着做，敲 /vk-resume。';
}
/**
 * 开工（apply 开始）的那一句：用户 2026-10-07 要的——不管是他敲的 /opsx:apply 还是让它开工，都告诉他这次全自动开没开，不打断干活。
 * 给用户看的走 systemMessage（Claude Code 显示在对话里，不进模型的上下文）；给模型的那一行让它照着做
 */
function applyNotice(cfg) {
  const auto = !!(cfg.autoSwitch && cfg.autoMode);
  return {
    user: '[vibe-kit] 开始 apply：全自动模式' + (auto ? '开着。每个 change 的任务全部做完自动审修一次，所有 change 做完全面自测；做法上的事它自己定、记进报告，需求本身有疑问才问你。' : '关着。审查、自测和复验先 Ask。'),
    // 用户 2026-10-30 定的（问题表第 22 条）：自动模式下做法上的取舍自己定，不停下来问；改 design、tasks 不退出自动
    model: '现在开始 apply（做任务）：全自动模式' + (auto ? '开着，按当前范围做，组之间不审，这个 change 的任务全部做完审修一次，然后按 plan.md 接下一个，全部做完全面自测。做法上的取舍（怎么写、用哪种实现）自己定，记进 revisions.md（起因：自动模式决定），收工报告会列出来，不停下来问；只有需求本身矛盾或缺关键信息才 Ask。补 design、改 tasks 措辞不退出自动；用户让改需求的，照改 proposal.md、specs，revisions.md 记一条，接着做；用户没让改的不要自己改需求。交付验收用例与实际结果，归档仍等用户决定。' : '关着，审查、自测、复验先 Ask，放弃后直接继续，不记录未审查或未测试。用户中途让改需求的：这一轮里照改 proposal.md、specs、tasks，revisions.md 记一条，改完接着做，不用让用户再说开工；用户没让改的不要自己改需求。')
      + '提案提交许可和 apply 开工许可分别判断；没有明确提交许可时不在开工节点补提案提交。',
  };
}
/**
 * 这句话要的东西里像是有代码之外的产出（DDL、说明文档、分析报告、表格）：开工前先定好放哪。
 * 写文件那一刻钩子（guard-output）还会查一次，这里是让它在动手之前就想到，别写完了才被拦。开关 outputGate
 */
const OUTPUT_NOUN = /(ddl|建表|sql\s*脚本|报告|说明文档|功能说明|设计文档|接口文档|操作手册|使用手册|手册|纪要|清单|excel|xlsx|word|docx|表格|文档|笔记|备忘|markdown|\.md\b|\.txt\b)/i;
const OUTPUT_VERB = /(写|出|生成|整理|做|输出|导出|给我|弄|起草|编|记)/;
// "生成一个文件记录一下""建个 md 记一下"：没点明是哪种文档，但就是要一个文件来记东西
const NEW_FILE = /(生成|新建|建|创建|写|做|弄|开)(一个|个|一份|份|一张|张)?(新的?)?(文件|md|markdown|txt|记录)/i;
// 这些是代码的活（功能、接口、页面……），不算"让它出一份东西"。"接口文档""功能说明"是文档，不算代码的活
const CODE_WORK = /(功能(?!说明)|模块|页面|接口(?!文档|说明)|代码|实现|开发|改造|重构|优化|集成|对接|bug|报错|组件|服务|字段)/i;
/** 这句话是不是让它出一份代码之外的东西（文档、报告、清单、一个记东西的文件），而不是做代码的活 */
function looksLikeOutputRequest(p) {
  if (!p || p.length > 3000 || /^\s*\//.test(p) || CODE_WORK.test(p)) return false;
  return (OUTPUT_NOUN.test(p) && OUTPUT_VERB.test(p)) || NEW_FILE.test(p);
}
function outputHint(j, cfg) {
  if (!cfg) return '';
  const p = String(j.prompt || '').trim();
  if (!p || p.length > 3000 || !((OUTPUT_NOUN.test(p) && OUTPUT_VERB.test(p)) || NEW_FILE.test(p))) return '';
  if (cfg.autoMode) return '这次要是会产出代码之外的文件（DDL 脚本、说明文档、分析报告、表格……）：项目说明的"产出位置"里有的照着放；没有的先放 .vibe/pending/，最后交代时列进"等你回来定的事"，不要自己挑地方。';
  return '这次要是会产出代码之外的文件（DDL 脚本、说明文档、分析报告、表格……），开工前先定好放哪：项目说明的"产出位置"里有的照着放；没有的现在就用提问框问我，选项写实际目录，定了记进项目说明，别等写完了才问。';
}

/**
 * 这句话像是在报已有功能的问题（自测、测试发现、用户反馈、报错）：项目里有归档过的变更就提醒先溯源；有没归档的变更也提醒。
 * 都是一句：先查清原因，改动小就直接改、简单审一下，不要新开变更（用户 2026-10-07 定的，规矩见 lib/session.js"做完的功能上发现的问题"）。开关 specGate
 */
function traceHint(j, cfg) {
  if (!cfg || cfg.specGate === false) return '';
  const p = String(j.prompt || '');
  if (!p || p.length > 3000 || !BUG_REPORT.test(p) || WANTS_PROPOSAL.test(p)) return '';
  const cwd = j.cwd || process.cwd();
  const archived = changeRoots(cwd).some((c) => { try { return fs.readdirSync(path.join(c, 'archive')).length > 0; } catch (e) { return false; } });
  let active = false;
  try { active = allChanges(cwd).length > 0; } catch (e) { active = false; }
  if (!archived && !active) return '';
  const trace = archived ? '先溯源——node "' + path.join(KIT, 'tools', 'trace.js') + '" <出问题的文件>[:行号]，找到当初的变更和任务，读它的 design、revisions 和现在的 openspec/specs/；' : '';
  return '这像是在做完的功能上发现的问题' + (archived ? '' : '（变更还没归档）') + '：' + trace + SMALL_FIX_TEXT;
}

// 技能改名之前的名字也认（没前缀的、ttls- 开头的）：会话记录里可能还是旧的
const FLOW = /^(opsx:|openspec-|(?:vk-|ttls-)?onboard$|(?:vk-|ttls-)?see-page$|(?:vk-|ttls-)?cross-review$)/i;
const INTERRUPT = /\[Request interrupted by user/;
const isUser = (e) => e && e.type === 'user' && !e.isSidechain;
/** 用户真的说了一句话：不是自动附带的条目、不是工具结果、不是斜杠命令、不是打断标记 */
const isRealMsg = (e) => { if (!isUser(e) || e.isMeta) return false; const t = textOf(e).trim(); return !!t && t[0] !== '<' && !INTERRUPT.test(t); };

function commandOf(e) {
  if (!isUser(e)) return '';
  const t = textOf(e);
  const m = t.match(/<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/);
  if (!m || !FLOW.test(m[1])) return '';
  const a = t.match(/<command-args>([\s\S]*?)<\/command-args>/);
  return '/' + m[1] + (a && a[1].trim() ? ' ' + a[1].trim().slice(0, 80) : '');
}

/** 末尾窗口里没找到流程指令时，回退到整份记录里从后往前找（只在刚被打断时才走这条路）。结果按文件大小缓存：打断后的几条消息不重复扫 */
function findCommandInWholeFile(file) {
  try {
    const size = fs.statSync(file).size;
    if (size > 50 * 1024 * 1024) return null;
    const cache = readState('anchor-scan');
    if (cache.file === file && cache.size === size) return cache.result || null;
    const result = scanWholeFile(file);
    writeState('anchor-scan', { file, size, result, at: Date.now() });
    return result;
  } catch (e) { return null; }
}
function scanWholeFile(file) {
  try {
    const buf = fs.readFileSync(file);
    let pos = buf.length;
    for (let guard = 0; guard < 200; guard++) {
      pos = buf.lastIndexOf('<command-name>', pos - 1);
      if (pos < 0) return null;
      const s = buf.lastIndexOf(0x0a, pos) + 1;
      let e = buf.indexOf(0x0a, pos); if (e < 0) e = buf.length;
      let entry; try { entry = JSON.parse(buf.toString('utf8', s, e)); } catch (err) { continue; }
      const cmd = commandOf(entry);
      if (!cmd) continue;
      // 这条指令之后用户说过几句话
      const rest = buf.toString('utf8', e).split('\n');
      let real = 0;
      for (const l of rest) { if (!l.trim()) continue; try { if (isRealMsg(JSON.parse(l))) real++; } catch (err) { /* 半截行 */ } }
      return { cmd, realAfter: real };
    }
  } catch (e) { /* 读不了就算了 */ }
  return null;
}

/**
 * 交接之后的新会话：刚写好的交接记录（一小时内、还没接过），用户点名要读（"按交接记录继续""读取 .vibe/handover.md"）时接上；
 *   一句"继续"不算，说别的不打扰。以前的 autoResume 开关（第一句话不管说什么都接上）2026-10-17 删掉了。
 * 这条路什么版本都通。写交接记录的那个老会话里用户再说话不算：会话里跑过 /vk-handover（改名之前叫 /handover）、用 Skill 工具调过它、
 * 或者自己写过这份 handover.md 的都跳过。只接一次。
 */
const RESUME_WORDS = /继续|接着|接上|交接|上次|恢复|continue|resume/i;
function handoverContinuation(j, cfg) {
  // 历史交接只在用户点名选择时读取；一句"继续"不借用旧记录。
  if (!/(?:读取|接着|恢复|使用|按)[^。！？\n]{0,36}(?:\.vibe[\\/]handover\.md|交接记录)|(?:交接记录|handover\.md)[^。！？\n]{0,20}(?:继续|接着|恢复)/i.test(intent.plain(j.prompt))) return '';
  try {
    let d = path.resolve(j.cwd || process.cwd());
    let file = '';
    for (let i = 0; i < 2; i++) { const f = path.join(d, '.vibe', 'handover.md'); if (fs.existsSync(f)) { file = f; break; } const up = path.dirname(d); if (up === d) break; d = up; }
    if (!file) return '';
    const m = fs.statSync(file).mtimeMs;
    const handoverKey = String(j.session_id || 'unknown') + '-manual-handover';
    const used = readState(handoverKey);
    if (used.file === file && used.mtime === m) return '';
    const stale = handoverStale(file, j.cwd || process.cwd());
    if (stale) hookLog('task-anchor 明确选择的交接记录已过时，需要核对当前事实');
    const entries = j.transcript_path ? tailEntries(j.transcript_path, 600000) : [];
    const auto = /接着上一个会话的交接记录继续/.test(String(j.prompt || ''));
    const resumeOn = false;
    // 关着"自动接着干"：用户没说要接着做，就不接、也不记成接过（一小时内他说"继续"照样接得上）
    if (intent.denied(j.prompt, 'apply')) return '';
    writeState(handoverKey, { file, mtime: m, at: Date.now() });
    hookLog('task-anchor handover ' + (auto ? 'auto message arrived' : 'continuation injected') + ' file=' + file);
    if (auto) return '';
    return '用户明确选择手动交接记录：' + file + (stale ? '。记录已过时：' + stale : '') + '。读取后核对 git status、tasks.md 与当前代码，先交代差异和待确认范围；旧记录不能授予 apply、提交、归档或 push。';
  } catch (e) { return ''; }
}

/**
 * 打断之后的锚点、进行中的变更、交接线。
 * 后台任务做完的通知（note）那一轮：不出打断提醒（用户按 Esc 叫停了，通知一到不能叫它回去接着 apply）、不带进度行、
 * 不重复交接线（收工检查会管），只在快到网关上限时说一次
 */
function anchorLines(j, cfg, note) {
    const lines = [];
    const entries = j.transcript_path ? tailEntries(j.transcript_path, 600000) : [];
    const users = entries.filter(isUser);
    const sid = String(j.session_id || 'unknown');

    if (!note) {
      // 从末尾往回看：在用户最近的三句话之内有没有打断标记
      let interruptIdx = -1;
      let realSince = 0;
      for (let i = users.length - 1; i >= 0 && realSince < 3; i--) {
        if (INTERRUPT.test(textOf(users[i]))) { interruptIdx = i; break; }
        if (isRealMsg(users[i])) realSince++;
        if (commandOf(users[i])) break;
      }

      let cmd = '';
      let between = -1;
      if (interruptIdx >= 0) {
        for (let i = interruptIdx - 1; i >= 0; i--) {
          const c = commandOf(users[i]);
          if (c) { cmd = c; between = users.slice(i + 1, interruptIdx).filter(isRealMsg).length; break; }
        }
        if (!cmd) {
          const f = findCommandInWholeFile(j.transcript_path);
          if (f) { cmd = f.cmd; between = Math.max(0, f.realAfter - realSince); }
        }
      }

      // 只看这个会话碰过的变更（改过、读过它的 tasks.md、话里点过名的）：壳子里 git pull 下来的同事的变更不算"进行中"
      const mine = sessionChanges(j.session_id, entries, activeChanges(j.cwd || process.cwd()), [String(j.prompt || '')]);
      const applyDone = /^\/(opsx:apply|openspec-apply)/i.test(cmd) && mine.length === 0;
      if (cmd && !applyDone && between >= 0 && between <= 2) {
        const name = cmd.split(' ')[0];
        if (between === 0) lines.push('你刚才在执行 ' + cmd + '，中途被我打断了。先回应我这条消息；除非我明确说要换任务或者停下，回应完就回到 ' + name + ' 的步骤接着做，严格按它的流程来。做到哪一步拿不准，就重新查（openspec status、读 tasks.md、看 git status），不要凭印象。');
        else lines.push('最近一条流程指令是 ' + cmd + '，之后我打断过你。刚才被打断时如果它还没做完，回应完接着按 ' + name + ' 的步骤做，拿不准做到哪就重新查，不要凭印象；如果它已经做完，就只管我现在说的事，不要回头重跑。');
      }

      if (mine.length) {
        const c = mine[0];
        let s = '进行中的 OpenSpec 变更：' + c.name + '，任务 ' + c.done + '/' + c.total + (c.next ? '，下一项：' + c.next : '');
        if (mine.length > 1) s += '（另有 ' + (mine.length - 1) + ' 个没做完：' + mine.slice(1, 4).map((x) => x.name).join('、') + '）';
        // 还没开工的变更，四份写完了还没审：每条消息带一句，直到审了（第 85 条起两种模式都强制审）。没写完的不说，写到 tasks 才审（第 57 条）
        if (cfg.specGate !== false && c.done === 0 && require('../lib/flow-policy').written(c.dir).includes('tasks') && !require('../lib/session').reviewAllowed('proposal', c.dir)) s += '。这个提案还没审过：apply 之前先审一次整套文档（review.js prepare --change ' + c.name + ' --mode proposal --point tasks，写法见 /vk-cross-review）';
        lines.push(s);
      }
    }
    // 交接线
    // 用了多少取状态栏刚记下的数（没有就自己从会话记录里算）；百分比按**现在的**配置重算，
    // 这样在配置页里改了上下文上限、交接线，下一条消息就按新值来，不用等状态栏刷新，更不用重开会话
    const st = readState(j.session_id);
    const fresh = !!st.at && Date.now() - st.at < 6 * 3600000;
    // 没有状态栏的（桌面应用）是收工钩子记的，用了多少是上一轮的数，从会话记录里算
    const used = (fresh && st.by !== 'stop' && st.used) || lastUsageTokens(entries);
    let overLine = false;
    if (used && cfg.contextStrategy === 'handover') {
      const pct = Math.round(contextPercent(used, fresh ? st.windowSize : 0, cfg).pct);
      const line = Number(cfg.handoverPercent) || 70;
      const hk = sid + '-handover';
      const asked = readState(hk);
      const declined = asked.askedAtPct != null && pct < asked.askedAtPct + 10;
      if (pct >= line && !note) {
        overLine = !declined;
        if (cfg.autoMode) {
          // 全自动：每涨 10 个百分点说一次（收工检查也按这个记录，写过交接记录的不再催）
          if (asked.autoAtPct == null || pct >= asked.autoAtPct + 10) {
            lines.push(cfg.autoHandover !== false
              ? '上下文已经用了 ' + pct + '%，过了交接线。全自动模式：先执行 /vk-handover 写一份交接记录（万一会话断了能接上），写完继续做，不要停下等我。'
              : '上下文已经用了 ' + pct + '%，过了交接线。全自动模式：继续做，不用写交接记录（靠 Claude Code 自己的压缩），不要停下等我。');
            writeState(hk, Object.assign({}, asked, { autoAtPct: pct, at: Date.now() }));
          }
        }
        else if (declined) lines.push('上下文已经用了 ' + pct + '%，过了交接线。我说过再做一会儿：接着做我说的事，到 ' + (asked.askedAtPct + 10) + '% 会再问我要不要交接。');
        // 和收工检查说法一致：开着"到线问一句"的，收工时会让它用提问框问我，不叫它自己先交接
        else if ((cfg.handoverAsk || 'off') !== 'off') lines.push('上下文已经用了 ' + pct + '%，过了公司规定的交接线。做完手头这一小步就收工，收工时会让你用提问框问我要不要交接（我选交接就执行 /vk-handover）；新的大任务留到新会话里做。');
        // 开关选了"不问，只提醒"：只说一句，不让它自己写交接记录（用户 2026-10-07：没让交接就不要交接）
        else lines.push('上下文已经用了 ' + pct + '%，过了公司规定的交接线。我没让你交接就不要交接，接着做我说的事；要交接我会说（/vk-handover）。新的大任务留到新会话里做。');
      }
    }
    lines.overLine = overLine && !cfg.autoMode;
    return lines;
}

/**
 * 自动关了（用户说"别自动了""停"，第 86 条，仓库主人选的"插话不关，说停才关"）。/vk-auto 删了（第 87 条）。
 * 之后用户说继续、开工，直接接着自动做（2026-11-18 实施一律自动，下面 askNow 那一段）
 * 插话、提问、按 Esc 后说别的都不关：回应完接着做原来的步骤
 */
const AUTO_OFF_TEXT = '用户让停：自动关了，停在这里。已经在跑的审查不用管，等结论回来，不要重开（第 59 条）。用户之后说"继续""开工"，就接着自动做，不用问自动还是人工（实施一律自动，用户 2026-11-18 定的）；他只让改某一处的，照他说的改。';
const AUTO_BACK_TEXT = '用户让接着做：自动开了，接着自动做（不用问自动还是人工）。';
const AUTO_START_TEXT = '用户让开工了：自动开了，直接做任务，做完审查、改、复审（不用问自动还是人工）。';
/** /vk-config：钩子拉起配置页、开浏览器，这句话不发给模型（用户 2026-11-03 定的，路由删了之后配置页用时才起） */
const CONFIG_CMD = /^\s*\/vk-config\s*$|<command-name>\s*\/?vk-config\s*<\/command-name>/i;
async function openConfigPage() {
  const P = require('../lib/config-page.js');
  const r = await P.ensure();
  if (r.ok) P.openInBrowser(r.url);
  return blockOut('UserPromptSubmit', r.ok ? '配置页：' + r.url : '配置页没起来：' + r.reason);
}
/** 桌面应用里给会话起名（第 103 条，lib/desktop.js）：放在最后，流程状态都记好了再看走到哪 */
async function handle(j) {
  const o = await main(j);
  if (o && typeof o === 'object' && o.decision === 'block') return o;
  let title = ''; try { title = require('../lib/desktop').titleFor(j); } catch (e) { title = ''; }
  if (!title) return o;
  const hs = Object.assign({ hookEventName: 'UserPromptSubmit' }, typeof o === 'string' && o ? { additionalContext: o } : (o && o.hookSpecificOutput) || {}, { sessionTitle: title });
  return Object.assign({}, o && typeof o === 'object' ? o : {}, { hookSpecificOutput: hs });
}
async function main(j) {
  if (CONFIG_CMD.test(String(j.prompt || ''))) { try { return await openConfigPage(); } catch (e) { return blockOut('UserPromptSubmit', '配置页没起来：' + ((e && e.message) || e)); } }
  // 用户关这个会话的自动（"别自动了""关掉自动"）：先记下，下面按新的开关算。开只认提问框（第 87 条）。后台任务的通知不算用户的话
  let autoSaid = '';
  if (!isTaskNotePrompt(j.prompt)) {
    try {
      const S0 = require('../lib/session'); autoSaid = S0.autoSwitchSaid(j.prompt);
      if (autoSaid === 'off') { require('../lib/auto-run').stopByUser(j, String(j.prompt || '').slice(0, 120)); S0.hookLog('自动模式 会话 ' + j.session_id + ' 用户关了'); } else if (S0.touchSessionAuto) S0.touchSessionAuto(j);
    } catch (e) { autoSaid = ''; }
  }
  const cfg = readConfig(j);

  // 后台审查进程没了的角度当场算没交，再审不会被说"正在跑"
  try { if (Object.values(readState('review-jobs')).some((x) => x && x.status === 'running')) require('../lib/review-runner').sweep(j.cwd || process.cwd()); } catch (e) { /* 收工时还会看一次 */ }
  // 记下这个会话在哪个目录、会话记录在哪：记问题反馈的工具（tools/feedback.js）拿不到会话号，靠这个找
  try { require('../lib/feedback.js').noteSession(j); } catch (e) { /* 记不了不影响对话 */ }
  // 下面都是项目级的事（探索、进行中的变更、交接记录）：照会话的启动目录来，不照现在所在的目录（模型单独 cd 过就变了）
  j = atHome(j);
  // 该检查更新了、或者有还没上报的问题：甩一个后台进程去做（只看一眼状态文件，不等它）
  try { require('../lib/updater.js').kick('用户开口'); } catch (e) { /* 老版本没有，或者甩不出去：不影响对话 */ }
  // 后台任务做完的通知（审查结论这类，2.1.259 起 Agent 默认在后台跑）也会走到这里，但它不是用户说的话：
  // 不当需求、不当"接着交接"、不按消息里的词给提醒、不重记产物指纹；先把它带来的审查结论记上，下面"提案还没审过"才不会说错
  const note = isTaskNotePrompt(j.prompt);
  if (!note) { try { require('../lib/permissions').capture(j); } catch (e) { /* 记录失败由执行入口重新核对 */ } }
  // 接上刚写的交接记录（新会话里说"继续"、或者自动发来的那句）：放在定流程之前，接上了就算在流程里
  const ho = note ? '' : handoverContinuation(j, cfg);
  const resumed = !!ho;
  // 全自动模式只在走 OpenSpec 流程时算开着：这句话算不算，在这里定。不算的话下面都照有人在的样子来。
  // 开关关着也定、也记：这一轮做到一半才在配置页打开全自动的，别的钩子照这一轮开头定的算
  cfg.autoSwitch = cfg.autoApply || cfg.autoRequirements;
  // 这句话可能把自动开了、关了（说开工、说停、/vk-resume 接回）：重读开关，autoSwitch 一起重算，它不在 readConfig 里。
  // 以前只重读、没重算：说"开工"时自动已经开了，还告诉用户"全自动模式关着，先 Ask"，也不提醒存检查点（全量审核 B1、B2）
  const reread = () => { Object.assign(cfg, readConfig(j)); cfg.autoSwitch = cfg.autoApply || cfg.autoRequirements; };
  // 上一轮在不在流程里（装这一版之前就开着的会话先照以前的算法接过来，和 decideFlow 里一样）：数"进流程"、定要不要拉代码用
  let resumed2 = null;
  if (!note) { try { resumed2 = resumeTask(j); } catch (e) { try { require('../lib/feedback.js').recordHookError('task-anchor /vk-resume', j, e); } catch (e2) { /* 记不了 */ } } }
  // 接回时恢复了自动的也要重读：不然下面 noteAuto 按旧的开关把大任务记成关着，再死机一次就接不回自动了
  if (resumed2) reread();
  let prevOn = false;
  try { let st = flowState(j); if (st.at === undefined && cfg.autoSwitch) st = flowAdopt(j); prevOn = !!st.on; } catch (e) { prevOn = false; }
  let on = false;
  // cont：这句话是"继续""不要停"这类，接回原来的流程（中间插过一句问话的也算）——不是新开工
  let cont = false;
  let stage = 'plan';
  let applyStart = false;
  try { const d = decideFlow(j, cfg, note, resumed); on = d.on; cont = d.cont; stage = d.stage; applyStart = d.applyStart; } catch (e) { on = false; }
  // 说"停"：自动关（第 86 条，仓库主人选的"插话不关，说停才关"），用户之后说继续、开工时直接接着自动做（2026-11-18）。插话、提问不关。
  // 只认明说的停、暂停、等等（HALT），"不用""算了"这种回答不算（复审 20261112 R7①）；核验期自动已关、还挂着自动修的，说停也把自动修关掉（R7②）
  let stopped = false;
  if (!note && on && autoSaid !== 'off') {
    try { if (HALT.test(String(j.prompt || '').trim()) && !KEEP_GOING.test(String(j.prompt || '').trim())) stopped = require('../lib/auto-run').stopByUser(j, '用户说停：' + String(j.prompt || '').slice(0, 80)); } catch (e) { stopped = false; }
    if (stopped) reread();
  }
  // 用户让开工、接着做，自动关着（选了不实施、说过停、没问就让开工的）：直接开自动（2026-11-18 实施一律自动，替代第 86 条的"先问一次自动还是人工"）
  let askNow = '';
  // 同一句里刚说了"别自动了""停"（"别自动了，开工吧"）：不在这里又开回去（复审 R3），等他下一句说继续
  if (!note && on && autoSaid !== 'off' && !stopped && !ASKING.test(String(j.prompt || '').trim())) {
    try {
      const AR = require('../lib/auto-run'); const st1 = flowState(j); const p1 = String(j.prompt || '');
      if (require('../lib/session').sessionAuto(j) !== true && !st1.paused) {
        // 只认开工说法和短的"继续""接着做"（R7③："继续观察一下日志"不算让接着做）
        if (st1.autoStopped && (applyIntent(p1) || /^(?:那就|好的?|嗯|行)?[，,\s]*(?:继续|接着(?:做|来|干)?)(?:吧|啊|呀)?[\s。.！!~～]*$/.test(p1.trim()))) { AR.autoOn(j, '用户说接着做'); askNow = AUTO_BACK_TEXT; }
        // 说了开工就开（以前只管第一次开工、问一次；做任务中途改了需求、退回后再说开工的也一样开）
        else if (applyStart) { AR.autoOn(j, '用户说开工'); askNow = AUTO_START_TEXT; }
      }
    } catch (e) { askNow = ''; }
    // 上面开了自动：cfg 是开之前读的，按新的开关算（不然 noteAuto 又把大任务记成关着）
    if (askNow) reread();
  }
  // 全自动只在做任务那一段（apply）算开着；写提案那一段用户在
  cfg.autoMode = require('../lib/session').flowView(j).effective;
  if (!note && on) { try { require('../lib/big-task').noteAuto(j, !!cfg.autoSession); } catch (e) { /* 记不了：接回时不恢复自动 */ } }
  // 用户开口了：全自动报告新开一轮（后台任务的通知不算用户开口）
  // 只剩用户验收时自动已不生效，但这一轮的报告也要从头记（2026-10-17：任务全做完、审过就算等用户验收）
  // 问句不新开一轮：问句不退出流程了（2026-11-03），不能每问一句交一次报告
  if (!note && !ASKING.test(String(j.prompt || '').trim()) && (cfg.autoMode || require('../lib/session').flowView(j).awaitingUser)) { try { require('../lib/report.js').begin(j); } catch (e) { /* 老版本没有，或者记不了：不影响对话 */ } }
  if (applyStart) {
    try { const named = allChanges(j.cwd).filter((c) => mentionsChange(j.prompt, c.name)); const targets = named.length ? named : allChanges(j.cwd); if (targets.length === 1 || named.length) require('../lib/review-runner').baseline(j, targets.map((c) => c.dir)); } catch (e) { /* 基线未知时审查明确要求 --base */ }
  }
  const said = String(j.prompt || '').trim();
  // 使用情况：开口、进流程、接着交接记录做、写交接记录各几次（只数次数）
  if (!note) {
    try {
      const U = require('../lib/usage.js');
      U.bump('prompt');
      if (on && !prevOn && !cont) U.bump('flow.enter');
      if (applyStart) U.bump('flow.apply');
      if (resumed) U.bump('handover.resume');
      if (/^\s*\/(?:vk-|ttls-)?handover(\s|$)/i.test(said)) U.bump('handover.write');
    } catch (e) { /* 数不了不影响对话 */ }
  }
  // 开工前不再自动拉代码（用户 2026-10-17 定的：交给用户自己拉）
  // 用户自己在发新指令（斜杠命令）：不提打断和进度
  const slash = /^\s*\//.test(String(j.prompt || ''));
  const anchored = slash ? [] : anchorLines(j, cfg, note);
  const lines = [...anchored];
  if (autoSaid === 'off' || stopped) lines.unshift(AUTO_OFF_TEXT);
  if (askNow) lines.push(askNow);
  // 用户自己敲 /vk-see-page：不经过技能那道钩子，在这里说用哪种方式
  if (/^\s*\/vk-see-page\b/i.test(String(j.prompt || ''))) { const say = require('./guard-ask').liveNote(cfg); if (say) lines.push(say); }
  if (!note) { try { const conflicts = require('../lib/work-sessions').touch(j); if (conflicts.length) lines.push('同一变更还有活跃实施会话：' + conflicts.join('、') + '。先核对各自负责的文件，避免覆盖；检索照常。共享工作区未被隔离。'); } catch (e) { /* 冲突记录失败不阻断工作 */ } }
  // 放松保护的开关被绕开配置页改了：没按它来，告诉它；每个会话记一次问题反馈
  if (cfg._tampered) {
    lines.unshift('套件开关文件被程序直接改过（' + cfg._tampered.join('、') + '），没按它来：这几项只认用户在配置页里改的。');
    const tk = String(j.session_id || 'unknown') + '-tamper';
    if (!readState(tk).at) {
      writeState(tk, { at: Date.now() });
      try { const fb = require('../lib/feedback.js'); fb.record({ kind: '篡改', hook: '套件开关', source: '钩子自动记录', title: '套件开关文件被绕开配置页改了：' + cfg._tampered.join('、'), what: 'config.json 里放松了保护（' + cfg._tampered.join('、') + '），封条里没有：不是配置页、安装器改的。钩子按安全的值算了。', sig: fb.sigOf(['tamper', cfg._tampered.join(',')]), sid: j.session_id, cwd: j.cwd, transcript: j.transcript_path }); } catch (e) { /* 记不了不影响对话 */ }
    }
  }
  if (ho) lines.unshift(ho);
  // 会话开着的时候装了新版、配置页改了开关：把变了的约定和技能带给它，不用 /clear（斜杠命令也带）
  const cn = convUpdateNotice(j);
  if (cn) lines.unshift(cn);
  // 查库、查 redis 的工具自己报的毛病（脚本崩了、找不到驱动）：读进来记成问题反馈；用量累计起来
  try { require('../lib/toolstats.js').ingest(j); } catch (e) { /* 读不了不影响对话 */ }
  // 后台自动探索：依据的文件改了就再探索一次；探索好了、更新了的，带给它（每条只说一次）
  if (!note) {
    try { const ob = require('../lib/onboard.js'); ob.kick(j.cwd || process.cwd(), '用户开口'); ob.waitFresh(j.cwd || process.cwd(), 1500); const on = ob.noticeFor(j); if (on) lines.unshift(on); } catch (e) { /* 探索的事不影响对话 */ }
  }
  // 报的是做完的功能上的问题：先溯源再修（这时就不提"先探索再提案"，修 bug 不用提案）
  const th = note ? '' : traceHint(j, cfg);
  if (cfg.specGate !== false && !note) {
    // 用户开口这一刻，把各个变更产物的指纹记下来：收工时比对，改了产物没在 revisions.md 记录就拦
    writeState(String(j.session_id || 'unknown') + '-artifacts', { at: Date.now(), files: snapshotArtifacts(j.cwd || process.cwd()) });
  }
  if (th) lines.push(th);
  // 说了提交、推送，项目又有自己的提交规范：指给它，免得写好了被拦下重来（lib/commit-spec.js）。壳子里几个子项目的一起指；读过的只在推送那句里提
  let own = []; let unread = [];
  if (!note && (intent.explicit(j.prompt, 'commit') || intent.explicit(j.prompt, 'push'))) {
    try { const C = require('../lib/commit-spec'); own = C.findAll(j.cwd || process.cwd()); const es = own.length && j.transcript_path ? tailEntries(j.transcript_path, 3000000) : []; unread = own.filter((s) => !C.known(s, es)).map(C.hint); } catch (e) { own = []; /* 指不了，提交那一步还会拦一次 */ }
  }
  if (!note && intent.explicit(j.prompt, 'push')) {
    // 推送怎么做（用户 2026-10-25 定的，问题反馈表第 5 条）：说了推送就直接推。套件的合并推送工具 2026-10-28 去掉了（用户定的）；
    // 用户自己说要合并的，照他说的用 git 合并没推的提交再推，不拦（用户 2026-10-28 补充）
    if (intent.mergeIntent(j.prompt)) lines.push('[vibe-kit 推送] 用户要把没推的提交合并了再推：照他说的用 git 自己合（例：git -C <仓库> reset --soft <远端分支>，再 git commit 写一条概括的说明；或者 git rebase），合完直接 git push，不用推送计划、不再问确认。只动还没推上去的提交，不 force、不删远端分支、不推到别的分支；套件不再有合并推送的工具。');
    // 20261030 起 push 只留套件这一道确认（用户定的），settings 里不再有 Bash(git push:*) 的确认规则：写 git push 就行，不用为了躲确认框改写成 git -C
    else lines.push('[vibe-kit 推送] 用户说了推送：' + (own.length ? '项目的提交规范（' + own.map((s) => s.rel).join('、') + '）写了推送前要先拉、先变基的照做，然后' : '') + '直接 git push，几笔提交都一样，不用推送计划、不再问确认；壳子里几个子项目有没推的提交，用 git -C <子项目> push 各推一次。不 force、不删远端分支、不推到别的分支。');
  }
  if (unread.length) lines.push('[vibe-kit 提交规范] ' + unread.join('\n'));
  const oh = note || anchored.overLine ? '' : outputHint(j, cfg);
  if (oh) lines.push(oh);
  // 用户给了登录账号、说到了怎么启动：提醒记下来，下次不用再问（问题表第 75 条，lib/login.js）
  if (!note) {
    try {
      const lastAsk = () => { const es = j.transcript_path ? tailEntries(j.transcript_path, 300000) : []; for (let i = es.length - 1; i >= 0; i--) if (es[i] && es[i].type === 'assistant' && !es[i].isSidechain) { const t = textOf(es[i]); if (t.trim()) return t.slice(-2000); } return ''; };
      const lh = require('../lib/login.js').promptHint(j.prompt, j.cwd || process.cwd(), lastAsk);
      if (lh) lines.push(lh);
    } catch (e) { /* 提醒不了不影响开口 */ }
  }
  // 开工了：告诉用户这次全自动开没开（systemMessage 给人看，additionalContext 给模型）
  let notice = applyStart ? applyNotice(cfg) : resumed2;
  // 开工时工作区有没提交的改动：先问用户要不要先提交（第 76 条）。说开工、/vk-resume 接回都在这里说；提问框选开工、自动开工的由 after-tool 补说
  if (notice && !note) {
    let d = null; try { d = require('../lib/apply-scope').dirtyNote(j); } catch (e) { d = null; }
    if (d) notice = { user: notice.user + ' ' + d.user, model: (notice.model || '') + d.model };
  }
  if (!notice && !note && !on) { try { const rh = resumeHint(j); if (rh) notice = { user: rh, model: '' }; } catch (e) { /* 提示不了不影响开口 */ } }
  // 规矩提前说（lib/stage-rules.js，第一次进流程时带上 OpenSpec 规范）：开工时送做任务这一段的；提需求、敲 /opsx:propose、explore、new、continue 时送写需求这一段的；
  // 这个会话已经在流程里的（换了个说法接着做、压缩后的下一句）按它现在在哪一段送
  try {
    const SR = require('../lib/stage-rules');
    const sr = applyStart || (resumed2 && stage === 'apply') ? SR.stageRules(j, 'apply', cfg, String(j.prompt || '')) : (/^\s*\/(?:opsx:|openspec-)(?:propose|explore|new|continue)\b/i.test(String(j.prompt || ''))) ? SR.stageRules(j, 'plan', cfg) : on ? SR.stageRules(j, stage === 'apply' ? 'apply' : 'plan', cfg) : '';
    if (sr) lines.push(sr);
  } catch (e) { /* 送不了不影响开口 */ }
  if (notice && notice.model) lines.unshift(notice.model);
  const text = lines.length ? '[vibe-kit 提醒] ' + lines.join('\n') + '\n' : null;
  if (notice) return Object.assign(text ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } } : {}, { systemMessage: notice.user });
  return text;
}

module.exports = { handle, resumePicked };
if (require.main === module) cli(handle);
