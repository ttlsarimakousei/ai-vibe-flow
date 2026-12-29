'use strict';
/*
 * PreToolUse 钩子（AskUserQuestion、Skill、SlashCommand）。
 *   AskUserQuestion：始终允许；人工动作、需求疑问、自动审查到限都需要用户选择。
 *   Skill / SlashCommand：模型调 OpenSpec 的技能，不在流程里时要有用户的话（话里明确有 openspec，或者提问框选了探索，用户 2026-11-03 定的），不然拦下让它先问；
 *     调 propose / explore / new 回到提案阶段；archive / verify 不授予 apply。交接技能需要当前用户明确要求。
 *     调 /opsx:apply 的技能：用户还没说开工（不在流程里，或者还在写提案那一段）就拦下——提案、任务清单要他看过、他说了开工才做
 *     开工都要用户许可（提问框选了"开始实施"、说了开工；那一问到点没人答由 ask-timeout 替用户开工，2026-11-18）；开着自动也不自己衔接（第 86 条，2026-11-12：每个 change 的需求审完都问）。
 */
const { readConfigFor, flowState, setFlow, FLOW_SKILL, blockOut, hookLog, cli, confirmApply, entryVoice } = require('../lib/session');
// 三道门（调技能、建变更、写提案）共用这句话：选项不用和"探索"一字不差，答案里带"探索"或点了 /opsx:explore 都认（第 89 条、#467）
const NOT_ENTERED = '改动较大的先用提问框问："要用 /opsx:explore 探索吗（会进入 vk 流程）"，选项写"探索""直接改"（选项里带"探索"两个字就认，例："走 /opsx:explore 探索"）';
let report = null;
try { report = require('../lib/report.js'); } catch (e) { /* 老版本没有 */ }

/** 配置页打开了"开着浏览器一步步操作"的，告诉模型页面自测换成那一种；用户自己敲 /vk-see-page 的由 task-anchor 送 */
function liveNote(cfg) {
  return cfg && cfg.liveBrowser === true ? '[vibe-kit 看页面] 用户在配置页打开了"开着浏览器一步步操作"：页面的自测用 page/live.js 在看得见的窗口里做给他看，用法先读技能目录里的 live.md。走通了 save 存成场景，重跑、回归用场景重放。只验接口、和原型或设计图比对的，照旧写场景文件。' : '';
}
/** 还没到 apply：提案那一段要用户看过、说了开工才开始做任务 */
function applyGate(j) {
  // 用户说了开工、却没认下来（#214：有几个变更、没点名）：说出原因，不再只说"用户还没说开工"
  let why = '';
  try { why = require('../lib/apply-scope').refusal(j); } catch (e) { why = ''; }
  hookLog('guard-ask block Skill opsx:apply（' + (why ? '开工没认下来：' + why.slice(0, 60) : '用户还没说开工') + '）');
  try { require('../lib/feedback.js').countBlock('guard-apply', '[vibe-kit] 还没到 apply', String((j && j.session_id) || '')); } catch (e) { /* 数不了不影响 */ }
  if (why) return blockOut('PreToolUse', '[vibe-kit] 还没到 apply：用户说了开工，但' + why + '。调 /opsx:apply 时参数写上变更名也行（/opsx:apply <变更名>）。');
  return blockOut('PreToolUse', '[vibe-kit] 还没到 apply：用户还没让开工。需求要先写到 tasks、整套审过（review.js run --point tasks，不用问用户）；审过了把要点交代给我：改哪些地方、新加的操作和接口、任务清单；我原话里没提过、你自己加上的，单独列出来。然后用提问框问开不开始实施（问题里写变更名，选项写"开始实施""先不实施"）。我选了、或者我自己敲 /vk-go（或 /opsx:apply），再开始；这一问没人答，到点套件替我开工。');
}
// 套件装的技能（模型能调）。别的 vk- 开头的是给用户敲的命令
const VK_SKILLS = /^vk-(onboard|see-page|cross-review|handover|db-crud|redis)$/i;
function handle(j) {
  const manual = require('../lib/flow-policy').actionIssue(j);
  if (manual) return blockOut('PreToolUse', '[vibe-kit] ' + manual);
  if (/^(Skill|SlashCommand)$/.test(String((j && j.tool_name) || ''))) {
    let out = null;
    try {
      const inp = j.tool_input || {};
      const name = String(inp.skill || inp.command || inp.name || '');
      const first = name.trim().split(/\s+/)[0].replace(/^\//, '');
      // 套件的 /vk-* 命令敲了就算用户点头（开工、提交、推送、归档）：只能用户自己敲，模型调了不算（复审 V12；命令文件也写了 disable-model-invocation）
      // 旧名字（ttls- 开头，2026-11-04 改成 vk-）：项目说明、CLAUDE.md、记忆里可能还写着，调了找不到。直接说新名字
      const old = /^ttls-(onboard|see-page|cross-review|handover|db-crud|redis)$/i.exec(first);
      if (old) return blockOut('PreToolUse', '[vibe-kit] 技能改名了：' + first + ' 现在叫 vk-' + old[1].toLowerCase() + '，照新名字调。脚本的路径也跟着改（~/.claude/skills/vk-' + old[1].toLowerCase() + '/…）。');
      // 技能 2026-11-04 起也是 vk- 开头（vk-see-page、vk-db-crud……）：它们是给模型用的，不算命令
      if (/^vk-[\w-]+$/i.test(first) && !VK_SKILLS.test(first)) return blockOut('PreToolUse', '[vibe-kit] /' + first + ' 是给用户敲的：敲了就算用户点头，你自己调不算。要开工、提交、推送、归档，先问用户，用户说了再做。');
      // 页面自测用哪种方式由配置页的开关定（第 95 条，用户 2026-12-29 定的：默认关，照场景文件跑）。技能里写着"没说就是没开"
      if (/^vk-see-page$/i.test(first)) { const say = liveNote(readConfigFor(j)); if (say) return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: say } }; }
      if (FLOW_SKILL.test(name)) {
        const st = flowState(j);
        const cfg = readConfigFor(j);
        if (/^(opsx:|openspec[-:])apply\b/i.test(first)) {
          // 提问框的答案不触发 UserPromptSubmit，开工许可要在用技能前补读。技能参数里写了变更名的，用它认开哪个
          if (confirmApply(j, { args: name.trim().split(/\s+/).slice(1).join(' ') + ' ' + String(inp.args || '') })) {
            const now = readConfigFor(j);
            out = { systemMessage: '[vibe-kit] 开始 apply：全自动模式' + (now.autoMode ? '开着，只管实现、验证和审查；提交照你选的提交方式。' : '关着。') };
            // 提问框答完那一刻没送到的（升级后还没重开的会话，那个钩子没登记）在这里补：随技能的结果一起到，还没开始改代码
            try { const sr = require('../lib/stage-rules').stageRules(j, 'apply', { autoSwitch: now.autoSession === true }, name + ' ' + String(inp.args || '')); if (sr) out.hookSpecificOutput = { hookEventName: 'PreToolUse', additionalContext: '[vibe-kit 提醒] ' + sr }; } catch (e) { /* 送不了不影响开工 */ }
          }
          // 上面两个判断可能刚把流程写成 apply：重读，别拿旧的那份拦（第 44 条：on:false 时一直拦成"选择开工"）
          const fresh = flowState(j);
          if (!fresh.on || fresh.stage === 'plan') out = applyGate(j);
        } else if (/^(opsx:|openspec[-:])(archive|bulk-archive|verify|sync)\b/i.test(first)) {
          if (!st.on) setFlow(j, true, '调了 ' + first, 'plan');
        } else {
          // 探索、提案、建变更：不在流程里要有用户的话才进；进了在写提案那一段（已经在做任务的会话里再调 propose，也回到这一段：下一个变更的提案也要用户看）
          if (!st.on && !entryVoice(j)) return blockOut('PreToolUse', '[vibe-kit] 用户没说要走 OpenSpec。' + NOT_ENTERED + '；选探索再调。不用走流程的改动直接改。');
          setFlow(j, true, '调了 ' + first, 'plan');
        }
        if (cfg.autoSwitch && !out) hookLog('全自动模式 这个会话调了 ' + first.slice(0, 40) + (st.on ? '' : '，进了 OpenSpec 流程') + (/^(opsx:|openspec[-:])(apply|archive|bulk-archive|verify|sync)\b/i.test(first) ? '' : '：在写提案那一段，照有人在的样子来'));
      }
      // 技能和直接写文件共用手动交接判断，不能靠模型自己调用技能获得许可。
      if (/^(?:vk-|ttls-)?handover$/i.test(first)) {
        if (!require('../lib/session').canWriteHandover(j)) return blockOut('PreToolUse', '[vibe-kit] 当前用户没有要求交接。连续工作用自动压缩，接着处理当前任务；不要自行写交接或 clear。用户明确说交接或执行 /vk-handover 后再写。');
        try { require('../lib/usage.js').bump('handover.write'); } catch (e) { /* 数不了就算了 */ } }
    } catch (e) {
      // 出错放行（硬规矩 2），但要记一条问题反馈：开工门槛、进流程、交接许可都在这一段，以前出错悄悄放过，内网看不出来（全量审核 B2）
      out = null;
      try { require('../lib/feedback.js').recordHookError('guard-ask 调技能', j, e); } catch (err) { /* 记不了就算了 */ }
    }
    return out;
  }
  // 自动阶段仍允许 Ask 澄清需求本身的疑问。做法上的取舍按用户 2026-10-30 定的自己定、记进 revisions.md（开工、收工的提示里说，这里不拦提问框）。
  return null;
}

module.exports = { handle, NOT_ENTERED, liveNote };
if (require.main === module) cli(handle);
