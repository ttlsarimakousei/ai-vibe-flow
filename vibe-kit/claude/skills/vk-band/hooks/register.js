/*
 * 桌面应用没有状态栏，把状态栏那几行画在输入框上面（问题表第 103 条，仓库主人 2027-01-01 定的）。这是 Claude Code 的 mod，不是技能：
 * 安装器放进 ~/.claude/skills/vk-band，开会话时自己加载（2.1.289、2.1.358 实测；2.1.120、2.1.259 不认 mod，当没有）。
 *   只在桌面应用里画、只在那时起进程；终端有状态栏，别的界面照旧什么都不显示
 *   显示什么全由 ~/.claude/vibe-kit/statusline.js 定：照状态栏的样子喂给它会话号、目录、上下文用量，把它打印的带颜色的几行画出来。
 *   它顺手把用量记进套件的状态，提醒和配置页用的就是这个数，和终端里一样
 *   什么时候刷新：会话开始、应用接上来、用户开口、一轮做完；做着事的时候 10 秒一次，闲着 30 秒一次
 * 出错一律不画，不影响会话。
 */
const COLOR = { 31: 'error', 32: 'success', 33: 'warning', 36: 'suggestion' }
const BUSY_MS = 10000
const IDLE_MS = 30000

/** 带颜色码的一行拆成 [{ text, color, dim }]；进度条的方块在应用的字体里对不齐，去掉，百分比留着 */
export function parts(line) {
  const out = []
  let color, dim = false
  for (const piece of line.split(/(\x1b\[\d*m)/)) {
    const code = /^\x1b\[(\d*)m$/.exec(piece)
    if (code) {
      if (code[1] === '2') dim = true
      else if (COLOR[code[1]]) { color = COLOR[code[1]]; dim = false }
      else { color = undefined; dim = false }
      continue
    }
    const text = piece.replace(/[█░]+/g, '')
    if (text) out.push({ text, color, dim })
  }
  return out
}

// 一份模块只服务一个会话，重新加载时从头来
let lines = []
let shown = ''
let running = false
let working = false
let last = 0
let timer

/** 套件的 statusline.js 现在打印的几行 */
async function read($) {
  const root = String((await $.process.hookEnv()).CLAUDE_PLUGIN_ROOT || '').replace(/[\\/]+$/, '')
  const kit = root + '/../../vibe-kit'
  const cwd = await $.session.cwd()
  const { context } = await $.session.usage()
  const size = { context_window_size: context.window }
  if (context.tokens > 0 && context.window > 0) {
    size.used_percentage = (context.tokens * 100) / context.window
    size.current_usage = { input_tokens: context.tokens }
  }
  const stdin = JSON.stringify({ session_id: await $.session.id(), cwd, workspace: { current_dir: cwd }, version: (await $.session.version()).version, context_window: size })
  // 套件自带的 Node；没有就用电脑上的。在套件目录里跑，命令里不带路径，用户名有空格也不用加引号。
  // 要写 .\：Claude Code 给子进程设了 NoDefaultCurrentDirectoryInExePath，只写名字 cmd 不到当前目录里找（复审 1）
  const own = await $.fs.exists(kit + '/vk-node.cmd')
  const r = await $.process.run(own ? ['cmd.exe', '/d', '/c', '.\\vk-node.cmd', 'statusline.js'] : ['node', 'statusline.js'], { cwd: kit, stdin, timeoutMs: 20000 })
  return r.exitCode === 0 ? r.stdout.split(/\r?\n/).filter(l => l.trim()) : []
}

async function refresh($) {
  if (running) return
  running = true
  try {
    if (!(await $.session.surfaces()).includes('desktop')) return
    last = await $.clock.now()
    const next = await read($)
    if (next.join('\n') === shown) return
    lines = next.map(parts)
    shown = next.join('\n')
    $.ui.invalidate('ui.render')
  } catch {
    // 这次没读到：留着上一次的
  } finally {
    running = false
  }
}

/** 做着事的时候每次都刷新，闲着的隔 IDLE_MS 才刷新 */
async function tick($) {
  if (working || (await $.clock.now()) - last >= IDLE_MS - 1000) await refresh($)
}

/** 应用接上来才开始定时；claude -p、终端里的会话不起 */
async function start($) {
  if (timer || !(await $.session.surfaces()).includes('desktop')) return
  timer = $.clock.every(BUSY_MS, () => tick($))
  void refresh($)
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await start($)
    return r
  })
  on('session.attach', async ($, e, next) => {
    const r = await next(e)
    await start($)
    return r
  })
  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      working = true
      void refresh($)
    }
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) {
      working = false
      void refresh($)
    }
    return r
  })
  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => {
    if (e.surface !== 'desktop' || e.props.hasSurvey || !lines.length) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    return h(
      Box,
      { flexDirection: 'column' },
      ...lines.map(line => h(Text, { wrap: 'wrap' }, ...line.map(p => h(Text, { color: p.color, dimColor: p.dim }, p.text)))),
    )
  })
}
