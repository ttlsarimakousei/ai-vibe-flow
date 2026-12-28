'use strict';
/*
 * 进 OpenSpec 流程时送给模型的规矩（用户 2026-10-30 定的，审核 R4、M02；J4 后半，2026-11-01）。不写进每个请求都带的全局约定（硬规矩 8）。
 *   hook-rules.md   规范里开头标着 <!-- vibe-kit:钩子送 --> 的（现在是 rules/10-openspec.md）。安装器填好占位符写在套件目录，--sync 也写
 *   写需求、做任务两段的"照做就不会被拦"：以前这些都是拦下以后才告诉模型，模型总要先被拦一次
 * 一个会话每样只送一次，记在 <会话>-stage-rules.json 的 plan、apply、openspec 三个字段。"先存检查点"例外：每个变更开工都送一次（lib/checkpoint.js 的 hintStart）。
 * 什么时候送：
 *   用户开口（task-anchor）  开工、提需求、敲 /opsx:propose 这类、或者这个会话已经在流程里
 *   提问框选了"开始实施"     答完那一刻送做任务那一段的（after-tool 的 answered，2026-12-29）；没人答到点替用户开工的，跟着那句话送（ask-timeout）；
 *                            模型调 /opsx:apply 技能时补一次（guard-ask，升级后没重开的会话）；/vk-resume 在提问框里选了名字的，切过去时送（verify-gate）
 *   工具跑完（after-tool）   上面都没碰上，模型自己跑了 openspec 命令、改了 openspec/ 下的文件：送规范（openspecOnce）
 *   压缩之后（session-start） 钩子送过的规矩压缩后就不在上下文里了：清掉记录，还在流程里的马上重送当前这一段（afterCompact），不在流程里的下次进流程再送
 */
const fs = require('fs');
const path = require('path');
const { KIT, readState, writeState, flowState } = require('./session');

const FILE = 'hook-rules.md';
const key = (j) => { const sid = String((j && j.session_id) || ''); return sid && sid !== 'unknown' ? sid + '-stage-rules' : ''; };
/** 安装器生成的规范。没有（老版本装的、生成失败）返回 ''，不影响别的 */
function hookRules() { try { return fs.readFileSync(path.join(KIT, FILE), 'utf8').trim(); } catch (e) { return ''; } }

/** 规范：这个会话没送过就给一次，送过了给 '' */
function openspecOnce(j) {
  const k = key(j);
  if (!k || readState(k).openspec) return '';
  const text = hookRules();
  if (!text) return '';
  writeState(k, Object.assign({}, readState(k), { openspec: Date.now() }));
  return '这个会话要走 OpenSpec，照下面的规范做：\n' + text;
}
/** 这一段的规矩（第一次进流程时带上规范）：这个会话这一段送过了给 '' */
function stageRules(j, stage, cfg, start) {
  const k = key(j);
  if (!k) return '';
  const had = !!readState(k)[stage];
  // 这个会话开着自动：开工前先存检查点（K3 M07，lib/checkpoint.js；和收工钩子共用"只送一次"的记录，不进全局约定）。start 是这一次开工说的话，认是哪个变更
  let ckpt = '';
  if (stage === 'apply' && cfg && cfg.autoSwitch && (!had || start !== undefined)) { try { ckpt = require('./checkpoint').hintStart(j, start); } catch (e) { ckpt = ''; } }
  if (had) return ckpt;
  const spec = openspecOnce(j);
  writeState(k, Object.assign({}, readState(k), { [stage]: Date.now() }));
  const tool = (n) => 'node "' + path.join(KIT, 'tools', n).split(path.sep).join('/') + '"';
  const head = spec ? spec + '\n\n' : '';
  // 需求阶段没有自动模式（第 85 条，仓库主人 2026-11-12 定的，替代 10-17 的"一份一份写"）：一次写到 tasks，写完强制审修，审过问开不开始实施
  if (stage === 'plan') return head + '写需求这一段的规矩（照做就不会被拦）：探索记录"还没定的"清空了才写；大任务的第一个提案之前先跑一轮多角度讨论：' + tool('review.js') + ' run --mode explore --task <大任务名> --project <项目>，提出的问题它写进"还没定的"，问过用户、清空了再写；需求文档一次写到 tasks（proposal → specs → design → tasks，中间不停、不问审查），写的时候有任何疑问用提问框问，探索记录、用户的话、读过的代码和材料里没有的不写进需求；design.md 要有"## 验收用例"一节；tasks.md 只写实现任务，不写测试、审查、验收任务；四份写完强制审一次整套，不问用户：' + tool('review.js') + ' run --change <变更名> --mode proposal --point tasks，成立的直接改、要用户拿主意的问用户，改到过；审过了按提交方式提交，再用提问框问开不开始实施（问题里写变更名，选项"开始实施""先不实施"；实施一律自动，不问自动还是人工）。';
  return head + (ckpt ? ckpt + '\n' : '') + '做任务这一段的规矩（照做就不会被拦）：起服务自测走 ' + tool('devserver.js') + ' start --name <名字> --port auto -- <原来的命令>，不直接跑 mvn spring-boot:run、npm run dev、catalina；新建的文件提交前要 git add，只 add 这次改的（不用 git add -A、git add .），或者用 ' + tool('commit.js') + ' -m "类型: 内容" 只提交这个会话改过的文件；命令里不串 cd，用 git -C <目录>、mvn -f <目录>/pom.xml、npm --prefix <目录>；组之间不审，这个 change 的任务全部做完审一次：' + tool('review.js') + ' prepare --change <变更名> --mode code --point change。';
}
/** 压缩、/clear 之后：清掉"送过了"的记录。压缩后还在流程里的，返回要马上重送的（规范和当前这一段），别的返回 '' */
function afterCompact(j, cfg) {
  const k = key(j);
  if (!k) return '';
  const had = readState(k);
  if (Object.keys(had).length) writeState(k, {});
  // 开工前先存检查点的提醒也是钩子送过的（lib/checkpoint.js）
  const hint = String(j.session_id) + '-ckpt-hint';
  if (Object.keys(readState(hint)).length) writeState(hint, {});
  if (String(j.source) !== 'compact') return '';
  const f = flowState(j);
  return f && f.on ? stageRules(j, f.stage === 'apply' ? 'apply' : 'plan', cfg) : '';
}
/** 这次工具调用是不是在走 OpenSpec：跑 openspec 建变更、取模板、看状态，或者改了 openspec/ 下的文件 */
function touchesOpenspec(j) {
  const t = String((j && j.tool_name) || '');
  const i = (j && j.tool_input) || {};
  if (/^(Bash|PowerShell)$/.test(t)) return /\bopenspec(?:\.js)?["']?\s+(?:new|instructions|status)\b/i.test(String(i.command || ''));
  if (/^(Edit|Write|MultiEdit)$/.test(t)) return /(^|[\\/])openspec[\\/]/i.test(String(i.file_path || ''));
  return false;
}

module.exports = { FILE, hookRules, openspecOnce, stageRules, afterCompact, touchesOpenspec };
