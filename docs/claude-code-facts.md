# 实测过的 Claude Code 行为

设计套件时用到的事实，都是在真的 Claude Code 上测出来的（一般做法：npm 把指定版本装到单独的目录，本进程起一个记录请求、按剧本回复的假模型，`claude -p` 的环境变量里去掉所有 `CLAUDE*`、`ANTHROPIC*`，再把 `HOME`、`USERPROFILE`、`CLAUDE_CONFIG_DIR` 指到假目录）。内网同事的版本从 2.1.120 到 2.1.259 都有，**套件两头都要兼容**；2026-10-05 又在当时最新的 2.1.289 上测了一遍（见"2.1.289 上实测的"），2026-12-28 测了 2.1.358（见最后一节）。

没写版本的，2.1.120 和 2.1.259 都一样。拿不准的写着"没实测"。换 Claude Code 版本之前，先跑 `dev/probes/` 里的五个探测（见 [dev/README.md](../dev/README.md)）。

## IDEA MCP

2026-10-10 MCP 实测：本机 IDEA 2026.2.3 内置 HTTP MCP 在 `127.0.0.1:64342/stream`，握手返回 `IntelliJ IDEA MCP Server`、协议 `2025-06-18`。启用工具路由后只暴露 `execute_tool`，不是没有工具。已核对项目模块和运行配置；当前测试项目没有运行配置，普通 Run 的停止、重启和旧日志未验证。

### 运行配置的起、停、重启（2026-10-17 实测）

IDEA 2026.2.3 Ultimate，测试项目在 `C:\WorkSpace\TestIdea`：Spring Boot 2.7（运行配置类型 Spring Boot）、Spring MVC 4.3 + pom 里的 tomcat7-maven-plugin（Maven 运行配置 `tomcat7:run`）、没有 pom 的 Spring MVC + IDEA 里登记的本机 Tomcat 9（Tomcat 本地运行配置）。没关工具路由时直接暴露 50 多个工具，和运行有关的是 `get_run_configurations`、`execute_run_configuration`、`xdebug_start_debugger_session`、`xdebug_get_debugger_status`、`xdebug_control_session`，**没有"停止运行"的工具**。

- **每次调用要用户在 IDEA 里点允许**，除非用户在 IDEA 设置 → 工具 → MCP 服务器里开了"不经确认运行命令和运行配置"（brave mode，存在 `%APPDATA%\JetBrains\<版本>\options\mcpServer.xml` 的 `enableBraveMode`）。没点之前调用一直挂着。
- **IDEA 只等 15 秒左右**：客户端只发 POST、没开着 GET `/stream` 的事件流时，超过约 15 秒的调用被丢掉（idea.log 记 `Pending StreamableHttp transport timed out without SSE stream`），客户端拿到 404 或等不到回复。套件自己调 IDEA 时要开着事件流；Claude Code 自己的 MCP 客户端没这个问题。
- **运行配置有错时 IDEA 弹出编辑运行配置的模态框**，不启动；框不关，之后所有 MCP 调用都挂着（连停别的会话都不行）。
- **普通 Run（`execute_run_configuration`，`waitForExit: false`）**：半秒到几秒就返回，只给 `output` 和 `fullOutputPath`（IDEA 临时目录里一直在长的完整输出），没有能用来停的东西。**还在跑的时候再调一次不会重启**：Maven 的 `tomcat7:run` 起了第二份，第二份端口绑不上（`BindException`）但进程不退，旧的那份照样用旧代码答话。用户在 IDEA 里点 Run 起的也一样：调试会话列表里没有它，`xdebug_control_session` 停它回"Session not found"。
- **调试方式（`xdebug_start_debugger_session`，传运行配置名）**能起能停：返回 `sessionId`（就是运行配置名），`xdebug_get_debugger_status` 列得出来，`xdebug_control_session` 的 `STOP` 一两秒内放掉端口。重启 = STOP 再起：Spring Boot 起之前 IDEA 先按运行配置编译，Maven 的 `tomcat7:run` 自己编译，**改过的代码在重启后生效**（Spring Boot 约 7 秒、tomcat7:run 约 24 秒能答话）。不打断点就照常跑，和 Run 一样用。
- tomcat7-maven-plugin 2.2 内嵌的是 Tomcat 7.0.47（Servlet 3.0）：Spring 5 要 Servlet 3.1，`@ResponseBody` 返回时报 `NoSuchMethodError: setContentLengthLong`。用这个插件的老项目配 Spring 4.x。
- 没测：Tomcat 本地运行配置的重启（测试用的那份是手写的，IDEA 弹了编辑框）；IDEA 的"更新"（热替换类和资源）MCP 里没有对应的工具。

Claude Code 用户级 MCP 在 `~/.claude.json` 顶层 `mcpServers`；设置 `CLAUDE_CONFIG_DIR` 时改为该目录里的 `.claude.json`，不是 `settings.json`。HTTP 登记要写 `type: "http"`。在假用户目录、假本机 MCP 服务上，2.1.120、2.1.259、2.1.289 的 `claude mcp get` 都能识别此登记，不调用模型接口。官方位置说明见 [MCP 快速入门](https://code.claude.com/docs/en/mcp-quickstart#find-your-configuration-on-disk)。

## 读写文件

- **只认 UTF-8**（2.1.258 / 2.1.260 实测，内网是 2.1.259）：Edit 改 GBK 文件，改的地方对了，但整个文件的中文都变成乱码（U+FFFD），工具照常返回成功；Write 会把文件悄悄转成 UTF-8，GBK 的工程再编译就读错。判断编码只看 BOM。Grep 用 UTF-8 的中文搜 GBK 文件也搜不到。套件的 `guard-encoding` 就是为这个拦的，`tools/to-utf8.js` 用来转。

## 钩子

- SessionStart、UserPromptSubmit、PostToolUse 的 `additionalContext` 都送得到；PreToolUse、PostToolUse、Stop、SessionEnd 都会触发。
- **拦截要用 JSON 输出**（顶层 `decision: "block"` 加 `reason`；PreToolUse 另带 `permissionDecision: "deny"`），退出码 0。Windows 上 Claude Code 可能经 PowerShell 跑钩子，退出码 2 会变成 1，被当成"钩子出错、不拦"。
- PreToolUse 的 `permissionDecision: "ask"`：权限规则里放行了也照样弹确认框。套件的 push 确认用的就是它。
- UserPromptSubmit 钩子用 JSON 输出（`hookSpecificOutput.additionalContext` 加顶层 `systemMessage`）：2.1.120、2.1.289 实测（`dev/probes/cc-system-message.js`）additionalContext 照样送到模型（放在用户消息的 system-reminder 里，和纯文本输出一样），systemMessage 显示在交互界面的对话里、不进模型的上下文。套件开工时用它告诉用户全自动开没开。
- 同一个事件的多个命令钩子是并行跑的；每个钩子起 shell + node 要 0.3 到 0.9 秒。
- **`type: "http"` 的钩子能用**（2.1.120 起），一次 0.1 秒左右，服务不在时当放行。Claude Code 发的钩子请求不带 Origin、Sec-Fetch 这类头。
- **钩子可以带 `if` 条件**（2.1.120、2.1.259、2.1.289 都有，程序里的说明："Permission rule syntax to filter when this hook runs (e.g., "Bash(git *)")… Avoids spawning hooks for non-matching commands"）：对不上就不起钩子进程。2.1.289 实测（`dev/probes/cc-hook-if.js`，2026-10-30）：`Bash(*push*)` 在 `git push`、`git -C x push`、`cd x && git push`、`echo "r $(git push)"`、`` x=`git push` ``、`bash -c "git push"`、`sh -c 'git push'`、`GIT_DIR=x git push` 上都触发，`echo hello`、`git status` 不触发，`echo pushing-notes` 也触发（按子串）；`Bash(git push*)` 漏了 `git -C x push`、`bash -c`、`sh -c`；`Bash(git *)` 漏了 `bash -c`、`sh -c`。
- **PreToolUse 读会话记录时，正在执行的这一次调用已经写进去了**（还没有结果）。判断"上一次改文件"要按"有没有工具结果"区分，不然会把这一次当成上一次。
- 会话开着的时候：钩子脚本改了，下一次调用就是新的；settings.json 里新登记的钩子，会话中就生效。全局 CLAUDE.md 改了、新装的技能，要 `/clear` 之后才读到（套件由用户开口时的钩子把变了的部分送过去）。
- 2.1.259、2.1.263 用 `claude -p` 时，SessionStart 钩子慢一点（几百毫秒）、又有命令方式的 Stop 钩子，答完就不退出。和钩子内容无关，两个空脚本就能复现；2.1.231、2.1.215 没有；Stop 走 HTTP 时没有这个问题。交互方式不受影响。

## 约定、规则、自动记忆

- 规则目录 `~/.claude/rules/*.md`、`项目/.claude/rules/*.md`：没写 `paths` 的会话开始就加载；写了 `paths` 的，**只有 Read 到匹配的文件才加载，一个会话只加载一次**。Write 新建、Grep 都不触发。`paths` 相对规则所在项目的根（`.claude` 的上一级）。（2.1.120、2.1.259、2.1.283 一致）
- 单独一行的 HTML 注释不进上下文，行尾的注释会进。所以元数据可以放在单独一行的注释里，不花 token。
- 自动记忆默认开着（不连 Anthropic 也开着），说明文字每个请求都占系统提示：2.1.120 约 12,700 字符，2.1.259 约 2,300 字符。`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` 能关。套件默认关掉它。

## 上下文和自动压缩

- 不指定模型时，2.1.259 发出去的模型名是 `claude-opus-5`，按 100 万的窗口算。模型名改成它不认识的（比如内网模型的真名），按 20 万算，而且强制执行：19 万左右直接报 `Prompt is too long`。`CLAUDE_CODE_MAX_CONTEXT_TOKENS=1000000` 能告诉它真实窗口。（2.1.323 起不认识的名字改成按 100 万算，见最后一节。）
- **2.1.259 没设压缩窗口时，不按用量自己压缩**：只等模型接口报"请求太长"再补救，内网模型报的错它认不出，上下文会一直涨过 100%。设了 settings.json 的 `autoCompactWindow`（或者环境变量 `CLAUDE_CODE_AUTO_COMPACT_WINDOW`）就在"窗口 − min(最大输出, 2 万) − 1.3 万"处压缩，设到 97.7 万以上会先报 `Prompt is too long`。连续失败 3 次不再试。
- 2.1.120 按阈值压缩照常（默认的模型按 20 万窗口算，约 16.7 万压缩），也认 `autoCompactWindow`。
- `/autocompact <数>` 能在开着的会话里改压缩窗口。（2.1.289、2.1.358 按模型另存，比 `autoCompactWindow` 优先，见最后一节。）`/context` 能看它认为窗口多大。
- 状态栏拿到的 `used_percentage` 被夹在 0 到 100。

## 状态栏

- 输出几行就显示几行（2.1.120、2.1.259 是读代码确认的，2.1.289 是在交互界面里实测的）。
- settings.json 里 `statusLine.refreshInterval`（秒）能让它没有新消息时也定时刷新。

## 权限

- 开着跳过权限模式（`--dangerously-skip-permissions`），**Bash 里 cd 和别的命令串在一条里照样弹确认框**（用户实测确认）。所以套件拦下这种命令，给出不用 cd 的写法（`git -C`、`mvn -f`、`npm --prefix`、写完整路径）。
- 权限规则 `Bash(git push:*)` 按前缀匹配，`git -C 子项目 push` 绕得过去，所以 push 的确认由钩子来做。2026-10-30 起套件不再登记这条规则（用户定的：push 只留钩子一道确认，免得说了推送还弹框）。
- 项目里写 `.claude/settings.local.json` 的 `{"disableAllHooks": true}` 能让所有钩子失效，套件的 `guard-kit` 拦这种写入。
- 2.1.120、2.1.259 都认用户 settings.json 里的 `permissions.defaultMode: "bypassPermissions"`；2.1.259 不认项目、local 设置里写的。
- 拒读规则 `Read(~/.claude/vibe-kit/secrets.json)`、`Read(~/.claude/vibe-kit/router-data/**)` 按路径的字面比（2026-11-21，`dev/probes/cc-read-deny.js`，2.1.289，全量审核 A3）：
  - 挡得住：正常写法、正斜杠、大小写不同、相对路径、`~` 开头、目录联接（它会跟着联接走）。
  - 挡不住：8.3 短名（`CLAUDE~1`）、`\\?\C:\…` 前缀、`\\localhost\C$\…` 管理共享。普通模式下当成"可疑的 Windows 路径"弹权限框（`-p` 里直接不给读）；`--dangerously-skip-permissions` 下令牌和 key 直接读出来。
  - 套件因此给 Read 加了钩子（guard-read 按真实路径比）。2.1.358 自己都挡住了，见最后一节。
- 权限确认框点了允许以后、命令跑完以前，会话记录里一行都不写，也没有别的钩子事件（2026-11-21，`dev/probes/cc-perm-running.js`，2.1.289）：PermissionRequest 之后下一条就是 PostToolUse 和工具结果。ask-timeout 因此认不出"已经批准、还在跑"（全量审核 B4，仓库主人定的不改）。2.1.358 会马上写一条 `call-started`，见最后一节。

## 其他

- `/clear` 不发给模型，触发 SessionStart（`source=clear`）。SessionStart 输出 `initialUserMessage` 能让新会话自动发出第一句话（2.1.259 上 `-p` 也生效）。
- 2.1.259 用 `claude -p` 时不给模型 AskUserQuestion 这个工具，2.1.120 给。提问框的端到端只能在 2.1.120 上测。
- 提问框的结果（2026-10-25 看这台电脑 2.1.299 桌面版的会话记录）：点选项时 tool_result 文字是 `Your questions have been answered: "问题"="答案", …`；自己打字回答时是 `The user answered: "问题"="答案". Read the answers carefully …`。两种都带结构化的 `toolUseResult.answers`（问题 → 答案）。答完后面紧跟一条 `type: "attachment"` 的条目，不是用户消息。
- 用户答完提问框会触发 PostToolUse（2026-12-29，`dev/probes/cc-ask-post.js`，交互界面，2.1.120、2.1.259、2.1.289、2.1.358 四版一样）：`tool_response` 是 `{ questions, answers: { 问题: 答案 } }`（2.1.259 起多一个空的 `annotations`），`additionalContext` 下一次请求就送到模型。那一刻会话记录里还没有这次的答案（tool_result 还没写进去），要认答案只能看 `tool_response`；下一次工具调用的钩子再读会话记录就有了。
- 2.1.120 的会话记录，一个会话第一轮的回复写在用户那句话的前面（文件里的行序，时间戳是对的）；第一轮就弹提问框的，按行往回找"用户上一次开口"会漏掉这次的答案（2026-12-29，`cc-ask-post.js`）。2.1.289、2.1.358 没有这样。
- 内网网关给的工具调用 id 会重复，但只在不同会话之间。同一个对话里 id 重复，2.1.120 会把第二次调用换成"[Tool use interrupted]"。
- 内网网关的回复是整段返回的（攒包在网关那层，不在模型、不在路由）。网关对单次请求体有大小上限（实测约 1 MB，合二十三四万 token），超了直接 413，换模型、`/compact` 都没用。路由记下实测到的上限，快到时状态栏提前警告。
- 路由原样转发请求，上游收到的字节和 Claude Code 发出的逐字节一致，不破坏提示缓存。真正让缓存失效的是换模型、请求被放弃后重发、上下文太长（30 万 token 时热请求比冷请求还慢）。
- 工具起的命令行（Bash、PowerShell）里有 `PYTHONDONTWRITEBYTECODE=1`（2026-10-18 桌面版 Code 页实测：两个工具里都有，Windows 的用户、系统环境变量里都没有，是 Claude Code 自己加的）。从这里起的 Python 都不写 `__pycache__`，测试用的 Python 又不带编好的标准库，查库的技能每条命令都要把标准库和技能的模块重新编译一遍（约 0.4 秒，见 [docs/release-timing.md](release-timing.md)）。2026-10-18 起 `db.py` 在脚本里盖掉它，缓存写到 `~/.db-crud/pycache/`。命令行版 `claude` 的 Bash 工具里有没有没实测。
- 开新会话、建 worktree 时，Claude Code 会把这个目录登记进 `~/.claude.json` 的 `projects`（2026-10-17 桌面版实测：worktree 建好后约 6 秒文件就变了）。所以测试不能拿整个 `~/.claude.json` 的哈希判断"没碰真实用户目录"。

## 2.1.289 上实测的（2026-10-05）

测法：`dev/probes/` 里的四个探测（真的 Claude Code 加假网关），加上端到端五套。

- **`autoCompactWindow` 照样认**（settings.json 顶层）：设 50 万、报 48 万就压缩，报 30 万不压；设 93.3 万、报 91 万就压缩。另外 2.1.289 不设这一项也会按用量压缩了（报 99 万时压缩），不像 2.1.259 那样一直涨。`/autocompact` 按模型各存一份的那个改动没测。
- **没配权限模式时默认进"自动模式"（auto mode）**，`-p` 和交互界面都是，经网关、模型名不认识的也是：
  - 套件装的整条 `Bash` 放行规则在自动模式下不算数。`echo`、`git status`、在项目里 Write / Edit / Read 不过分类器；`node -e`、`curl` 这类每条先发一个分类请求：模型名 `claude-sonnet-5`，不走流式，系统提示约 14 万字符，`max_tokens` 64，带 `stop_sequences`。
  - 分类器要的回答有两种格式（看它拿到的是哪一套提示）：`<block>no</block>` / `<block>yes</block><category>…</category><reason>…</reason>`，或者 `<severity>N</severity>`。答得不合格式：第一段重试 5 次，再用 `max_tokens` 8192 的第二段重试 5 次，然后这条命令被拦下（"Auto mode could not evaluate this action and is blocking it for safety"）。
  - 启动时 stderr 有一句：经网关的会话分类请求照旧计费。
  - **这几种都不进自动模式、没有分类请求**：`permissions.disableAutoMode: "disable"`；`permissions.defaultMode` 写成 `default` 或 `acceptEdits`；命令行 `--dangerously-skip-permissions`。
  - 交互界面：只写 `defaultMode: "default"` 的，会弹一次"Make auto mode your default permission mode?"，默认选中的是 Yes。写 `disableAutoMode` 的不弹，底下显示 `manual mode on`。
  - `permissions.disableAutoMode` 这一项 2.1.120、2.1.259 不认识，但不碍事：设置文件照常生效（放行规则、钩子都在）。
  - 套件没关自动模式之前，端到端五套在 2.1.289 上挂了 31 项（命令被拦、审查代理没跑起来）；套件写上 `disableAutoMode` 之后五套 190 项全过。
- **钩子**：命令方式的 SessionStart、UserPromptSubmit、PreToolUse、Stop 照常（端到端五套）；HTTP 方式的 pre-edit、guard-commit、verify-gate 照常打到路由，拦截和"要确认"都生效。已有的文件没先 Read 就 Write，Claude Code 自己先报错，不走钩子。
- **状态栏**：多行照常显示；`refreshInterval: 30` 起作用（实测相隔 28.8、30.0 秒）；输入里 `context_window.used_percentage`、`current_usage` 在第一次回复之前是 `null`，之后是数字。2.1.289 多了几个字段：`prompt_cache`（`hit_ratio`、`last_miss_cause` 这些）、`cost`、`effort`、`exceeds_200k_tokens`、`prompt_id`。
- 不指定模型时发出去的模型名是 `claude-opus-5-5`；启动时会对网关发一个 `HEAD /api/hello`。
- 交互界面可以在看不见的控制台里跑起来抓屏：Git for Windows 带的 `winpty -Xallow-non-tty -Xplain`，`.claude.json` 里先写好 `hasCompletedOnboarding` 和项目的 `hasTrustDialogAccepted`。
- 测试项目建在用户目录下面时（`%TEMP%` 就在用户目录下面），Claude Code 会往上找到真实的 `~/.claude/CLAUDE.md`，当成上级目录的项目说明读进来（只读，没改）。要完全隔离，把测试项目建在用户目录之外。

## 官方文档里写的、还没实测（2026-10-05 查的）

- 钩子的超时（hooks 文档）：`command`、`http` 默认 600 秒；**在 UserPromptSubmit 上降到 30 秒**。到点就结束钩子、丢掉它的输出，这一轮照常往下走。每个钩子可以用 `timeout` 字段自己定（秒）。套件的"用户开口"钩子里有开工前拉代码，所以安装器给它写明 300 秒。哪个版本开始降到 30 秒文档没说。

## 更新日志里说的、还没实测（2026-10-05 查的，2.1.260 到 2.1.289）

npm 上最新是 2.1.289（2026-10-03）。下面这些来自官方的 CHANGELOG，和套件有关，**没有在真的 Claude Code 上验过**：

- 2.1.277：项目里没有 CLAUDE.md 时读 AGENTS.md。子代理的结果带着"这是子代理的输出"的标头、正文缩进送回主代理（套件认审查结论的正则没有锚定行首；端到端里审查记账在 2.1.289 上是过的）。去掉了 TaskOutput 工具。
- 2.1.281：`--dangerously-skip-permissions` 和自动模式下，危险的 `rm` 等 2 分钟没人答就拒绝并给改法，无人值守的会话不再一直挂着。`settings.json` 加了 `"attribution": false`（注意：老版本碰到这一项会跳过整个设置文件，跨版本共用的文件要写成对象的形式）。
- 2.1.283：`/doctor prompt-audit` 能审 CLAUDE.md、技能、代理里给旧模型写的提示写法。
- 2.1.284：压缩之后还是"Prompt is too long"会再压一次、少留一些。2.1.288：上一次回复报的 token 用量是 0 时，不再直接报"Prompt is too long"，会去压缩。
- 2.1.288：**带 `paths` 的规则和子目录的 CLAUDE.md，Write、Edit 建了或改了范围里的文件也会加载**（以前只有 Read）。PreToolUse 钩子匹配失败或者输入没法序列化时不再跳过，直接拦下。
- 2.1.287：Windows 上 Bash 工具每条命令前少起一个子 shell，快了一些。Opus 4.7 以后和 Fable 在网关上默认 1M 窗口。
- 2.1.271：`cd` 加 git、两次 cd、子 shell 这类命令在跳过权限模式下的确认框，和 `permissions.blockReadsOutsideWorkingDirectories` 有关。

## PostToolUse 实测，2026-10-11

2.1.120、2.1.259、2.1.289 均用真实 CLI 加假网关验证：成功 Bash 的 PostToolUse 包含 tool_use_id，tool_response 为 stdout、stderr、interrupted 等字段；失败 Bash 走 PostToolUseFailure，顶层带 error。没有 exit_code 时不能仅凭它缺失判失败，失败事件与后台运行标记单独排除。

官方完成钩子的 updatedToolOutput 可替换送入模型的结果，旧 MCP 形式为 updatedMCPToolOutput；替换不撤回文件或外部遥测。IDEA 实际替换支持需按部署的 CLI 与 IDE 核对，不能把当前文档当作旧版实测。来源：[Claude Code 钩子文档](https://code.claude.com/docs/en/hooks)。

## PreToolUse 的 updatedInput 实测，2026-10-17

`dev/probes/cc-updated-input.js` 在 2.1.120、2.1.259、2.1.289 上都实测：PreToolUse 钩子输出 `hookSpecificOutput.updatedInput`（整个替换 tool_input），Bash 实际执行的是改写后的命令，不需要同时给 `permissionDecision`。`-p` 模式下只允许原命令（`Bash(echo ORIGINAL)`）时，改写后的命令照样执行了。官方文档说权限规则按改写后的输入查，deny 和 ask 规则不管钩子返回什么都照查。套件集成 OpenSpec 靠这个：模型照常敲 `openspec …`，钩子改成调用套件自带的那份。

## 流式回复断在半截，2026-11-01 实测

`dev/probes/cc-stream-cut.js` 在 2.1.120、2.1.259、2.1.289 上实测（E3）：`claude -p` 经套件的路由（20261031.1436 那一版）接本机假网关，假网关对第一个主请求按剧本出事，之后的照常回完整的。下表"重发"指 Claude Code 自己再发一次同样的请求，拿到完整回复，结果正常；"接着写"指它把半截的回复留作一轮，再发一条 "Your response above was cut off mid-stream…" 让模型接着写，结果也正常；"报错停下"指 `is_error: true`、退出码 1、不重发。

| 怎么断的（路由转给 Claude Code 的样子） | 2.1.120 | 2.1.259 | 2.1.289 |
|---|---|---|---|
| 一段文字中间，HTTP 正常收尾、没有 message_stop（网关自己收了尾，路由照常结束） | 重发（不走流式） | 重发（不走流式） | 重发（流式） |
| 一整段文字发完（content_block_stop），HTTP 正常收尾，没有 message_delta、message_stop | **当成回完了，结果就是半截** | **当成回完了，结果就是半截** | 接着写 |
| 一段文字中间来一个 `event: error`（api_error、overloaded_error 一样） | 重发（不走流式） | 重发（不走流式） | 重发（不走流式） |
| 一整段文字发完之后来 `event: error`（两种类型一样） | 报错停下：`API Error: {"type":"error",…}` | 接着写 | 接着写 |
| 一段文字中间连接断开（路由把客户端的连接也断开） | 重发（不走流式） | 重发（流式） | 重发（流式） |
| 一整段文字发完之后连接断开 | 报错停下：`API Error: The socket connection was closed unexpectedly…` | 接着写 | 接着写 |
| 整个回复发完（有 message_stop）之后连接才断开 | **报错停下（同上），回复其实是全的** | 照常 | 照常 |

- 半截被当成回完了，只在"一整段发完之后、没有 message_stop 就正常收尾"出现，内网在用的 2.1.120、2.1.259 都中招；2.1.289 自己认得出。
- 让 Claude Code 知道没成，报错事件和断开连接效果一样：断在一段中间三个版本都重发；一段发完之后 2.1.259、2.1.289 接着写，2.1.120 报错停下（不重发，但不再装成回完了，用户说"继续"就接着做）。区别是重发的方式：报错事件让三个版本都改成不走流式重发，断开连接时 2.1.259 起照样走流式。报错事件的类型（api_error、overloaded_error）对重不重发没影响。
- 路由的做法（11-01 这一批，E3）：流式回复没收到 message_stop 就结束的（上游中途断开、半天不再发数据、正常收尾却没有 message_stop），一律断开客户端的连接；已经收到 message_stop 之后上游才断开的，照常结束。改完拿同一个探针、改过的路由在三个版本上复测：没有 message_stop 就正常收尾、断在一段中间的，三个版本都重发（2.1.259 起走流式）；一整段发完之后的，2.1.259、2.1.289 接着写，2.1.120 报错停下（`API Error: The socket connection was closed unexpectedly…`），不再把半截当成回完了；发完 message_stop 才断开的，三个版本都照常。

## 失败命令的输出、附加上下文、工具认出自己的会话（实测，2026-11-01）

`dev/probes/cc-tool-context.js` 在 2.1.120、2.1.289 上实测（K3 的失败摘要、表结构提醒、commit.js、checkpoint.js 靠这几条）：

- 失败的 Bash 走 PostToolUseFailure，顶层 `error` 是 `Exit code N`、一个换行，再跟命令的全部输出（stdout、stderr 混在一起）；会话记录里这条 tool_result 是同样的文字、`is_error: true`。
- PostToolUseFailure 的 `hookSpecificOutput.additionalContext` 送得到模型（和 PostToolUse 一样，下一次请求里带着）。
- PreToolUse 不拦、只给 `additionalContext`：工具照常执行，那句话随工具结果一起送到模型。模型读到它时工具已经跑完了，所以"动手之前提醒"不能靠它，要在用户开口、收工这些时机说。
- Bash 工具起的进程里：2.1.259、2.1.289、2.1.358 有环境变量 `CLAUDE_CODE_SESSION_ID`（就是钩子收到的会话号，子代理里也是主会话的；2026-12-28 补测 2.1.259、2.1.358），2.1.120 没有。两版都是：命令执行时，这条 tool_use 已经写进了会话记录（最后一条），记录里带着当前目录 `cwd`。没有环境变量时，工具按"最近改过的会话记录里还没有结果的那条命令"认出自己（lib/edited-files.js 的 findSession）。

## 中途打断和步骤显示（2026-11-03 实测）

交互界面，假用户目录加假网关，`dev/probes/cc-interrupt.js`，权限写 `disableAutoMode`。

| 行为 | 2.1.120 | 2.1.259 | 2.1.289 |
|---|---|---|---|
| 工具跑着时发一句，什么时候送到模型 | 同一轮的下一次请求，放在工具结果的 system-reminder 里 | 同一轮的下一次请求，单独一段文字 | 同左 |
| 这一句触发 UserPromptSubmit 吗 | 不触发 | 按回车就触发，工具还在跑 | 同左 |
| 这一轮 Stop 触发几次 | 一次，在轮末 | 一次，在轮末 | 一次，在轮末 |
| 工具跑着时按 Esc | 工具被终止，Stop 不触发 | 工具被拒绝，Stop 不触发 | 同左 |
| Esc 之后再说一句 | 新一轮，UserPromptSubmit 触发 | 同左 | 同左 |
| 默认给模型的步骤工具 | `TaskCreate` 这一组，系统提示里也让它用 | 没有 | 没有 |
| 设 `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` | 没测 | 有 `TaskCreate` 这一组，屏幕显示步骤 | 同左 |

- 没有步骤工具时调 `TodoWrite` 报 `No such tool available`。2.1.289 设 `CLAUDE_CODE_ENABLE_TASKS=1` 没用，工具不出现。
- 官方工具文档写明步骤工具默认只在 Opus 4.7、Sonnet 4.6、Haiku 4.5 和更早的模型上开，别的模型设 `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`。探针没记模型名，内网走 cc-switch 时模型名不同，要在内网再看一次。

## 几个 change 都不归档时的 OpenSpec（2026-11-03 实测）

自带的 OpenSpec 1.14.3，`dev/probes/os-cross-change.js`。c1 新增一条需求，c2 用 MODIFIED 改同一条，两个都没归档。

| 操作 | 结果 |
|---|---|
| `validate c2 --strict`、`validate --all --strict` | 通过，只多一条 INFO，说归档时会拒绝 |
| 先 `archive c2` | 退出码 1，提示目标规格不存在，没有文件被改，c2 还在 |
| 先 `archive c1` 再 `archive c2` | 都成功，主规格里是 c2 改后的那句 |
| `openspec/plan.md`、`openspec/explore/` | `list`、`validate`、`archive` 都不受影响，归档后还在 |

所以一个大任务最后一起归档时要按拆分表的顺序。顺序错了不会改坏文件。

## 子代理和状态栏长行（2026-11-03 实测）

交互界面，假用户目录加假网关，`dev/probes/cc-subagent.js`、`dev/probes/cc-statusline.js`（`PROBE_LINE`、`PROBE_REFRESH`）。

| 行为 | 2.1.120 | 2.1.259、2.1.289 |
|---|---|---|
| 子代理工具 | `Agent`，有 `run_in_background` | `Agent`，没有这个参数 |
| 默认怎么跑 | 前台：主会话等，工具结果和 PostToolUse 的 `content` 都是子代理全文 | 后台：工具结果只说已启动，主会话这一轮接着走到 Stop；每个子代理做完来一条通知，触发 UserPromptSubmit（`prompt` 以 `<task-notification>` 开头）和新一轮 |
| 一条回复 3 个调用 | 同时跑 | 同时跑 |
| 代理文件不写 model | 请求的 model 和主会话一样 | 同左 |
| 代理文件写 `model: sonnet`（2026-11-05 实测） | 设了 `ANTHROPIC_DEFAULT_SONNET_MODEL` 发它；没设发 `claude-sonnet-4-6`；主会话不受影响 | 同左；没设时 2.1.259 发 `claude-sonnet-5`，2.1.289 发 `claude-sonnet-5-5` |
| 子代理里 Bash 跑 node，stdin 带中文 JSON | 字节一致 | 同左 |
| 子代理里的钩子 | `session_id`、`transcript_path` 和主会话一样，多 `agent_id`、`agent_type`；PreToolUse 拦得到 | 同左 |
| SubagentStop | `last_assistant_message` 是全文（60000 字没截断）；回 `decision: "block"` 加 `reason`，子代理看到 reason 接着写 | 同左 |
| 按 Esc | 子代理的请求断开，工具结果 `[Request interrupted by user for tool use]`；再说一句 UserPromptSubmit 触发 | 子代理的请求不断，后台接着跑；再说一句 UserPromptSubmit 触发 |

- 状态栏超过宽度的行被截断，行尾加 `…`，不折行（80 列，三个版本）。2.1.120 上超宽的第二行没显示出来，原因没查；不超宽的三行都显示。
- `refreshInterval: 10` 实测相隔 10.0 秒（2.1.120、2.1.289）。
- 2.1.120 设 `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` 无害，工具和默认一样是 `TaskCreate` 这一组。
- ◆◇✓●○ 在 winpty 抓屏里没有错位；Windows Terminal、conhost 上占几列要人看一眼。

## 用户开口的钩子拦下斜杠命令（2026-11-04 实测）

`dev/probes/cc-vk-config.js`，交互界面，假用户目录加假网关，2.1.120、2.1.259、2.1.289 一样：

- 敲 `/vk-config`（`disable-model-invocation` 的命令），UserPromptSubmit 回 `decision: "block"` 加 `reason`：不发主会话的模型请求，屏幕上显示 `UserPromptSubmit operation blocked by hook:` 和 reason 那一行。配置页靠这个打开，不花 token。
- winpty 跑在 Git Bash 下，参数 `/vk-config` 会被改写成 `C:/Program Files/Git/vk-config`，`MSYS2_ARG_CONV_EXCL`、`MSYS_NO_PATHCONV` 都不管用，要写 `//vk-config`。


## 子代理的 effort、启动注入、代理文件里的钩子（2026-11-05 实测）

`dev/probes/cc-reviewer-opts.js`，`-p`，假用户目录加假网关：

| | 2.1.120 | 2.1.259 | 2.1.289 |
|---|---|---|---|
| 代理文件写 `effort: low` | 子代理 `output_config.effort` 是 low，主会话不变 | 同左 | 同左 |
| 不写 effort | high | high | sonnet、opus 这类名字 medium；环境变量指定的模型名 high |
| 子代理的 `thinking` | 不发 | `{"type":"adaptive","display":"omitted"}` | 同左 |
| 子代理的 `max_tokens` | 32000 | sonnet 64000，环境变量指定的模型名 32000 | sonnet 128000，环境变量指定的模型名 32000 |

三个版本一样的：

- SubagentStart 钩子的 `additionalContext` 进子代理的第一个请求。
- 代理文件 frontmatter 里的 `hooks`（PreToolUse）只在这个子代理里触发，主会话的 Bash 不触发；Read 拦得到；`permissionDecision: deny` 的理由、`additionalContext` 都送得到模型。

环境变量 `CLAUDE_CODE_EFFORT_LEVEL` 改 `output_config.effort`，`CLAUDE_CODE_DISABLE_THINKING=1` 时请求里没有 `thinking`（2.1.259、2.1.289，`dev/probes/review-effort.js` 假网关核对）。这些只说明 Claude Code 发什么，网关和后面的模型照不照做要看 `review-effort.js` 在内网的结果。

请求里怎么才算关思考（同一天，假网关，`claude -p --model sonnet`）：

| 设置 | 2.1.259 | 2.1.289 |
|---|---|---|
| 什么都不设 | `{"type":"adaptive","display":"omitted"}` | 同左 |
| `CLAUDE_CODE_DISABLE_THINKING=1` | 不带 `thinking` | 同左 |
| `MAX_THINKING_TOKENS=0` | `{"type":"disabled"}` | 不带 `thinking` |
| `alwaysThinkingEnabled: false`（settings） | `{"type":"disabled"}` | 不带 `thinking` |
| `MAX_THINKING_TOKENS=1024` | 和不设一样 | 同左 |

都是整个进程生效，分不开主会话和子代理。

内网网关（2026-11-05，两台电脑，`dev/probes/review-timing.js`、`review-effort.js`）：输出 118—160 token/秒，和上下文大小、同时跑几个无关；第一个 token 约 2 秒。effort 高低对输出没有一致的影响（每种 2 次），不带 `thinking` 字段模型照样想。明确发 `disabled` 没测。

`claude -p` 里关东西（2026-11-06，假网关，2.1.259、2.1.289；2.1.120 只跑了 `dev/e2e-review.js`）：`--tools ""` 不管 MCP，用户配的服务照样启动、工具照样带进请求，要 `--strict-mcp-config`。`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` 在 2.1.259 少一个起标题的请求（2.1.289 本来就没有）。`CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` 不带全局和项目的 CLAUDE.md。

## cd 改写和模型名（2026-11-09 实测）

`dev/probes/cc-cd-rewrite.js`，假网关，2.1.120、2.1.259、2.1.289 三版结果一样：

| 命令 | 跳过权限 | 只允许 `Bash(git:*)` |
|---|---|---|
| `cd 别的仓库 && git status`，不改写 | 执行 | 不执行（要人确认） |
| 钩子 `updatedInput` 改成 `git -C 别的仓库 status` | 执行 | 执行 |
| `cd 当前目录 && git status`，不改写 | 执行 | 执行（cd 到当前目录不算） |
| 钩子去掉 cd | 执行 | 执行 |

权限按改写后的命令查。`-p` 模式下要确认的命令直接不执行；交互模式下跳过权限模式里 cd 串着别的命令照样问（2026-09-30 用户实测），这个探针测不到。

模型名（探针在 scratchpad，没留在仓库；假网关，三版一样）：`--model sonnet` 加 `ANTHROPIC_DEFAULT_SONNET_MODEL=deepseek-flash[1m]` 发的是 `deepseek-flash`（`[1m]` 去掉，加 `context-1m` 的 beta 头）；只设 `ANTHROPIC_MODEL=deepseek-flash[1m]`、`--model sonnet` 发的是 Claude 的 sonnet 名字（2.1.120 `claude-sonnet-4-6`、2.1.259 `claude-sonnet-5`、2.1.289 `claude-sonnet-5-5`）；不给 `--model` 发 `ANTHROPIC_MODEL` 去掉 `[1m]` 的名字。所以 #427 的 `unrecognized_model`（模型写着 `deepseek-flash[1m]`）不是 CLI 报的，多半是网关把 sonnet 映射成了带 `[1m]` 的名字。

## 框显示以后钩子还能不能作答（2026-11-13 实测）

`dev/probes/cc-ask-timeout.js`：交互界面（winpty），假网关、假用户目录，2.1.120、2.1.259、2.1.289、2.1.316（内网在用的）。四版结果一样：

| 做法 | 结果 |
|---|---|
| 模型调 AskUserQuestion | PreToolUse 先跑完，框显示，0.2 秒后 PermissionRequest 钩子被调（提问框也走这个时机）；约 6 秒后 Notification `permission_prompt` |
| PermissionRequest 钩子等 10 秒，`allow` 带 `updatedInput.answers` | 框自己收起，工具返回钩子给的答案，屏幕写"Allowed by PermissionRequest hook"，会话接着走 |
| 等 10 秒，`deny` 带 message | 框收起，模型收到一条出错的工具结果，内容就是 message |
| 用户 5 秒时先答，钩子 14 秒才给决定 | 用户的答案作数；钩子进程不会被结束，一直跑到自己退出，后到的决定不起作用 |
| Bash 的权限确认框，钩子等 10 秒后 `allow` | 框收起，命令执行 |

官方文档（code.claude.com/docs/en/hooks，2026-11-13 读）：PermissionRequest 的决定是 `hookSpecificOutput.decision.behavior` allow / deny，allow 可带 `updatedInput`，deny 可带 `message`；Notification 不能作答；没有"多久没答就怎样"的设置；命令钩子默认超时 600 秒，到点结束、输出丢掉。settings.json 里新加的钩子要重开 Claude Code 才登记得上。

## 后台命令（2026-12-28 实测）

`dev/probes/cc-background.js` 在 2.1.120、2.1.259、2.1.289、2.1.358 上实测（`-p`，假网关），四版一样的写一次：

- **PostToolUse 在启动那一刻就来**，不等命令跑完。`tool_response` 和前台成功的一样（`stdout`、`stderr` 空，`interrupted: false`），只多一个 `backgroundTaskId`（驼峰，不是 `background_task_id`）。2.1.358 还有 `backgroundOutputPath`。
- **前台超时被挪到后台的也一样**：多一个 `timedOutAfterMs`（2.1.120 是 `assistantAutoBackgrounded`）。2.1.358 的 `stdout` 会带已经打出来的半截输出。
- **跑完没有工具钩子**。会话记录里来一条通知，内容四版一样：`<task-notification>` 里有 `<task-id>`、`<tool-use-id>`、`<output-file>`、`<status>`（completed、failed）、`<summary>`（末尾是 `completed (exit code 0)` 或 `failed with exit code 1`）。这台电脑的真实会话记录里还有 `stopped`：上个会话结束时没跑完的，几条会合成一条通知，任务号写在 `<summary>` 里（`Task ids: a, b`）。
- 通知落在三种条目里：`queue-operation`（operation 是 enqueue）、干活中途收到的 `attachment`（type 是 queued_command，正文在 prompt）、收工之后来的用户条目（origin.kind 是 task-notification）。
- 2.1.289、2.1.358 上每条通知还触发一次 UserPromptSubmit（干活中途的也触发）；2.1.120、2.1.259 的 `-p` 里不触发。
- 会话记录里结果条目的 `toolUseResult` 带同样的 `backgroundTaskId`；给模型的文字是 `Command running in background with ID: …` 或者 `Command did not complete within its 2s timeout and was moved to the background (ID: …)`。
- **模型用 TaskStop 停掉的，之后不再来通知**（四版一样，这台电脑的真实记录里 55 次也都没有）。只有那次工具结果：`toolUseResult` 是 `{ message: "Successfully stopped task: <任务号> (<命令>)", task_id, task_type, command }`。
- 用 TaskOutput 等到结果的（2.1.120、2.1.259 有这个工具，2.1.277 删了），通知照样来。
- **子代理里放后台的**：启动那两条在子代理自己的记录里（`<会话号>/subagents/agent-*.jsonl`），完成通知在**主会话的记录**里有一条 `queue-operation`（enqueue），四版一样。钩子收到的 `transcript_path` 是主会话的，所以认得到。2.1.120 上子代理先结束的，它还没跑完的那条不来通知；2.1.259 起照样来。
- 没实测：`/clear` 之后，以前放后台的那条通知落不落在新会话的记录里。
- **来消息时被挪到后台**（2.1.358 交互界面实测，`-p` 里不会）：跑了一分钟以上的命令碰上子代理交结果，`sleep` 开头的命令跑着时用户说话。PostToolUse 照样是空的"成功"加 `backgroundTaskId`，再多 `backgroundedToDeliverMessage`、`backgroundedForAgentReport`；给模型的文字是 `Command was moved to the background (ID: …) so that a message that arrived while it was running can reach you`。`sleep` 开头的命令超时，2.1.289 是结束掉、报 143，2.1.358 是挪到后台。

## 自带 Node、改写命令（2026-12-28 实测）

`dev/probes/cc-own-node.js` 在 2.1.120、2.1.259、2.1.289、2.1.358 上实测，四版一样：

- 钩子的 `command` 写成带引号的 node.exe 完整路径，路径里有空格、中文，跑得起来；PATH 里没有 node 也行。
- 装了 Git for Windows 的电脑上钩子的命令是用 Git Bash 跑的：`shopt -s execfail; exec "A" "x.js"; exec node "x.js"` 这种 bash 写法四版都认。A 不在、不让执行时接着跑后一条；和单独一条比不多花时间（这台电脑上中位数都是 238 毫秒，写成 `A x.js || node x.js` 要多 38 毫秒）。
- 没有 Git Bash 的电脑上用 PowerShell 跑（更新日志 2.1.120；2.1.299 起这种电脑上 PreToolUse 钩子报错会把那次调用拦下）。这台电脑的 Git 在默认位置，藏不掉，拿钩子的 `"shell": "powershell"` 测：上面那种 bash 写法**一个钩子都不跑，也不报错**；路径不带引号的 `C:/…/node.exe "x.js"` 两种 shell 都行，路径里有中文也行；`node "x.js"` 也都行。
- PreToolUse 用 `updatedInput` 改写命令以后：PostToolUse 的 `tool_input` 是**改写后**的，会话记录里的 `tool_use` 是**原来**的。
- PreToolUse 回 `ask` 同时带 `updatedInput`（交互界面）：确认框和 PermissionRequest 里显示的、点了允许以后执行的，都是改写后的命令。
- `claude -p --settings <文件>` 里的 `env` 压得过用户 settings.json 的 `env`。
- 后台起的进程（`detached`）没有控制台：它再起一个控制台程序（`ping`、`timeout`），桌面上会弹出一个终端窗口；`powershell.exe -Command` 在这种进程里直接退出、什么都不做。只用 cmd 自己的命令没事。

## 2.1.358 上实测的（2026-12-28，对照 2.1.289）

内网在用 2.1.316，准备升到 2.1.358。测法：`dev/probes/` 里的脚本，真的 `claude.exe` 加假网关、假用户目录，环境变量照内网装机手册（`ANTHROPIC_AUTH_TOKEN`、自定义的 `ANTHROPIC_BASE_URL`、关掉非必要流量和遥测），2.1.358 和 2.1.289 各跑一遍。**2.1.316 本机没有，没直接测**；括号里的版本号来自更新日志，说的是从哪一版开始变的。真的内网网关、私有模型没连。

"换 Claude Code 版本之前"的五个探测、端到端六套（审查、经验自动收、经验自己记、全自动、更新和令牌、0930 带 `--rt auto`）两版都全过，端到端各 224 项。`run-all.js` 全量回归没跑。

### 命令挪到后台：PostToolUse 看到空的成功

`cc-bg-move.js`，交互界面（`-p` 里不会挪）。命令是一条跑到最后会失败的测试：

| 情形 | 2.1.289 | 2.1.358 |
|---|---|---|
| `run_in_background: true` | 后台跑 | 后台跑 |
| 到了 `timeout` 还没跑完 | 挪到后台 | 挪到后台 |
| 同上，命令以 `sleep` 开头 | 结束掉，PostToolUseFailure，`Exit code 143` | **挪到后台** |
| 命令以 `sleep` 开头，跑着时用户说了一句话（2.1.349） | 等它跑完，报失败 | **两三秒后挪到后台** |
| 不带 `sleep` 的测试，跑到 6 秒、70 秒时用户说了一句话 | 没测 | 等它跑完，报失败 |
| 测试跑了一分钟以上，后台子代理交结果（2.1.352） | 等它跑完，报失败 | **挪到后台** |

- 在后台的，当场就触发 PostToolUse，不是 PostToolUseFailure。`tool_response` 是 `{"stdout":"","stderr":"","interrupted":false,…,"backgroundTaskId":"…"}`，**两版的字段名都是 `backgroundTaskId`**，没有 `background_task_id`。超时挪走的多 `timedOutAfterMs`。2.1.358 都多 `backgroundOutputPath`，来消息挪走的再多 `backgroundedToDeliverMessage: true`、`backgroundedForAgentReport: true`。
- 给模型的结果没标出错，文字有三种：`Command running in background with ID: …`、`Command did not complete within its 5s timeout and was moved to the background (ID: …)`、`Command was moved to the background (ID: …) so that a message that arrived while it was running can reach you; …`。
- 真的结果在后来那条 `<task-notification>` 里：`<tool-use-id>` 是原来那次调用的 id，`<status>failed</status>`，`<summary>` 写着退出码。
- 套件 20261203.2358 把表里在后台的每一种都记成"测试通过"（下一版修了，见上面"后台命令"）：超时、用户说话两种是装着真套件跑的，别的是拿抓到的载荷喂给 `after-tool.js`。
- `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`（在 2.1.358 上试的，更新日志也写了用它避开）：Bash 没有 `run_in_background` 参数，超时报 `Exit code 143`，来消息不挪；代价是子代理改成前台跑，主会话等着它；比 Bash 工具前台上限（工具说明里写最长 10 分钟）还长的命令也没有后台可放，这一点没实测。带着它跑端到端的审查、全自动、0930 三套，都全过（23、36、56 项）。

### 网关迟迟不回

`cc-gateway-wait.js`，第一个请求拖着不回，内网的网关攒完整段再返回就是这样：

| | 2.1.289 | 2.1.358 |
|---|---|---|
| 什么都不设，响应头也不发 | 357 秒断开，重发 | 304 秒断开，重发 |
| 什么都不设，先发响应头、正文拖着 | 没测 | 300 秒断开，重发 |
| `CLAUDE_STREAM_IDLE_TIMEOUT_MS=900000` | 359 秒照样断 | 拖 400 秒，等到了 |
| `CLAUDE_STREAM_IDLE_TIMEOUT_MS=1800000` | 没测 | 拖 660 秒，等到了 |

- 写在 settings.json 的 `env` 里就生效，不用另设 `API_TIMEOUT_MS`。2.1.328 起才管这个（更新日志），所以 2.1.316 上设了没用。拖过 11 分钟的没测。
- 套件的审查（`review.js run` 调 `claude -p`），网关每个请求拖 330 秒：不设，304 秒断开重发，每次都断在回复之前，主会话那边一直是"还在审"；设 900000，一次 330 秒拿到，审查做完。

### 请求里变了什么

`cc-request.js`，`-p`：

| | 2.1.289 | 2.1.358 |
|---|---|---|
| 只设 `ANTHROPIC_AUTH_TOKEN` | 只发 `Authorization: Bearer` | 同左 |
| `~/.claude.json` 里还存着以前登录的 `primaryApiKey` | 多发一个 `x-api-key` | 不发（2.1.353） |
| 另有 `apiKeyHelper`，或 `ANTHROPIC_CUSTOM_HEADERS=x-api-key: …` | 两个头都发 | 同左 |
| 不指定模型、`--model opus` | `claude-opus-5-5` | `claude-opus-5-6` |
| `--model sonnet` | `claude-sonnet-5-5` | `claude-sonnet-5-6` |
| `--model haiku` | `claude-haiku-4-5-20251001`，`max_tokens` 32000 | `claude-haiku-5-5`，`max_tokens` 128000 |
| 不认识的模型名 | 原样发，`max_tokens` 32000，effort high | 同左 |
| 不认识的模型回复写到上限被截，接着写的那次 | `max_tokens` 还是 32000 | 提到 128000 |
| `-p` 里直接给模型的工具 | 26 个 | 13 个，别的要用 `ToolSearch` 搜出来（2.1.304） |

- 网关嫌 128000 太大、回 400：报错是官方接口的格式，按报错里的上限重发；是别的格式，再试一次就退回 32000。两种都接着写完了。设 `CLAUDE_CODE_MAX_OUTPUT_TOKENS=32000` 就一直是 32000。
- 藏在 `ToolSearch` 后面的有 `TaskCreate` 那一组、`WebFetch`、`SendMessage` 等。搜出来的结果以 `tool_reference` 块发给网关，请求带 beta 头 `advanced-tool-use-2025-11-20`；不搜、直接调 `TaskCreate` 也成功。`ENABLE_TOOL_SEARCH=false` 时全部直接给，没有这个 beta 头。

### 上下文窗口、自动压缩、状态栏

`cc-compact.js`（J 到 Q）、`cc-statusline.js`；"交互界面"那一行是装在看不见的控制台里、让上报的用量一句句涨上去看的：

| | 2.1.289 | 2.1.358 |
|---|---|---|
| 不认识的模型名按多大窗口算 | 20 万 | 100 万（2.1.323） |
| 同上，加 `CLAUDE_CODE_MAX_CONTEXT_TOKENS=256000` | 按 25.6 万压缩 | 同左 |
| 同上，加 `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` | 按 20 万 | 按 20 万 |
| 什么都不设，交互界面 | 涨到 90 万也不压 | 34 万没压，39.5 万压了（2.1.334），屏幕写 `autocompacts near 400k tokens` |
| 顶层写了 `autoCompactWindow`（套件写的就是它） | 照它压（试了 50 万、93.3 万） | 照它压（试了 50 万、93.3 万，和套件默认的 73.3 万） |
| `/autocompact 600000` 存到哪 | `modelSettings` 里当前模型名下面的 `autoCompactWindow`，**比顶层的 `autoCompactWindow` 优先** | 同左 |
| 状态栏 `used_percentage` 的分母 | 窗口大小 | 自动压缩的窗口（2.1.336） |

- 40 万不是死的：头一句回复就报 30 万时，它把这次会话的窗口提到 63.2 万（屏幕写 `Raised this conversation's auto-compact window from 400k to 631.9k`），60 万时才压。`-p` 里头一次回复就报 42 万、60 万、80 万的都没压，99 万压了。
- `used_percentage`：窗口 100 万、`autoCompactWindow` 733000、用了 30 万，2.1.289 是 30，2.1.358 是 41。`total_input_tokens`、`current_usage`、`context_window_size` 没变，要按整个窗口算就用这几个（套件的状态栏用的是 `current_usage`，显示的还是 30%）。
- `/compact` 之后、`--continue` 恢复还没说话时，`used_percentage`、`current_usage` 都是 `null`，两版一样。

### 别的变化

- **提问框后面的调用不执行了**（2.1.345，`cc-ask-sibling.js`）：一条回复里依次是提问、Bash、Write，2.1.289 都执行；2.1.358 提问后面的不执行，PreToolUse、PostToolUse 都不触发，给模型的是一条出错的结果 `[Tool call skipped: the turn paused before this call ran. Nothing refused it and it had no effects; re-run it if still needed.]`。提问前面的照常。用户自己答、钩子代答、到点由套件的钩子收框，都一样。
- **git 的信任**（2.1.349，`cc-git-trust.js`）：交互界面、什么都没放行、只信任了仓库里的一个子目录时，在这个子目录里跑 `git status`、`diff`、`log`、`show`、`branch`，2.1.358 每条都问，2.1.289 不问。放行整条 `Bash`（套件的写法）和跳过权限模式下，壳子、没有 git 的壳子、只信任子项目、只信任仓库里的子目录、信任仓库顶层五种都没问。`-p` 两版一样。
- **反斜杠**（2.1.340，`cc-backslash.js`）：15 条带反斜杠的命令，2.1.358 和 Git Bash 全一样；2.1.289 有 8 条不一样，两个连着的反斜杠被压成一个（带引号的 heredoc、`node -e`、`sed`、`grep`）。所以"heredoc 和 `node -e` 会吃掉反斜杠"到 2.1.339 为止。`guard-commit` 用 `updatedInput` 改写的命令（`openspec`、`npx`、`bash -c`、`cd 反斜杠路径 && git`，共 13 条）两版都执行对了，没被当成"钩子把反斜杠翻倍"拒绝（2.1.341）。
- **自动模式**（`cc-automode.js`）：没配权限模式、经网关跑 `-p`，2.1.289 进自动模式、发分类请求；2.1.358 不进，没放行的命令直接不执行。套件写的 `disableAutoMode` 两版都没有坏处。
- **拒读规则**（`cc-read-deny.js --bypass`）：跳过权限模式下，2.1.289 挡不住的 8.3 短名、`\\?\`、`\\localhost\C$` 三种写法，2.1.358 都挡住了。
- **权限确认框点了允许以后**（`cc-perm-running.js`）：2.1.358 马上往会话记录写一条 `type: "call-started"`，带 `toolUseId`、`name`、`input`；2.1.289 到跑完之前一行都不写。
- 失败又没有输出的命令，`error` 从 `Exit code 7` 变成 `Exit code 7`、三个换行、`(Bash returned no output)`。
- 会话记录多了 `api-request-shape`、`api-request-blob`、`api-request`、`api-request-route`、`tools-used` 几种条目，同样 14 步的会话从 237 KB 变成 290 KB。

和 2.1.289 一样的：`updatedInput` 改写、cd 改写、systemMessage 和 additionalContext、钩子的 `if` 条件、PreToolUse 回 `ask`、PostToolUse 和 PostToolUseFailure 的载荷、PermissionRequest 钩子到点代答（输入框里有没发的字时也算数）、`/vk-config` 拦下不发请求、中途打断、子代理默认后台跑、状态栏多行和 10 秒刷新。

### 只看了更新日志，没有实测

- 2.1.319：新消息打断这一轮以后才跑完的调用，PostToolUse 照样触发，但最多给 10 秒。
- 2.1.323：窗口实际不到 100 万、名字又不认识的模型，撑满以后每一轮都会失败，直到 `/clear`；要在撑满之前设 `CLAUDE_CODE_DISABLE_1M_CONTEXT=1`。
- 2.1.326：跳过权限模式下，有些调用也会问，没人能答的直接拒绝；没说是哪些。PowerShell 工具更多命令要问，跳过权限模式下也问。
- 2.1.345：工具、权限、Stop 钩子的输入多了 `model`、`context_window.context_window_size`。修了 Windows 上中文命令输出乱码。
- 2.1.347：设了 `CLAUDE_CONFIG_DIR` 的，`~/.claude` 里的约定不再加载。网关回不明原因的 400，重试一次，再把可选的接口功能关到 `/clear` 为止。
- 2.1.348：慢的 commit、push 不会因为子代理交结果被挪到后台。
- 2.1.353：用户 settings.json 里的 `disableAllHooks` 比项目的 `settings.json` 优先，比不过 `settings.local.json`。
- 2.1.354：Opus 5.6、Sonnet 5.6 默认 effort 是 medium；给 5.5 存的 effort、压缩窗口不带过来。Windows 上超过约 3 万字符的 Bash 命令不再起不来。

## Claude 桌面应用的 Code 页（2026-12-31，实测加官方文档）

桌面应用自带一份 Claude Code，读的是同一份 `~/.claude`（settings.json 的钩子和权限、技能、命令、CLAUDE.md），见官方文档 [Shared configuration](https://code.claude.com/docs/en/desktop.md)。没有真的打开应用看画面，是照它的方式起它自带的 2.1.358（Agent SDK 的 stream-json，要点头的事发 `can_use_tool`），`dev/probes/cc-desktop.js`：

| 事 | 结果 |
|---|---|
| 装的套件 | 用现在的安装器原样装，不用改，没有钩子出错 |
| 敲 `/vk-config` | 开口钩子拦得下，不发模型请求，地址在一条 `system/informational` 里给应用 |
| 提问框没人答 | PermissionRequest 钩子到点收得掉：应用先收到 `can_use_tool`，到点收到 `control_cancel_request`，模型拿到套件那段话 |
| 提问框用户答了 | 照用户的，钩子自己退 |
| 收工检查 | 拦得住，和终端一样 |
| 钩子的 `systemMessage` | 是一条 `system/informational`，发给应用了 |
| 状态栏 | 脚本一次都没被调。步骤条、在跑的服务、上下文提醒看不到；"上下文用了多少"套件会改从会话记录里算 |
| 插件 | 桌面应用里按用户级装的，记在同一份 `settings.json` 的 `enabledPlugins`，终端也加载（官方文档 [discover-plugins](https://code.claude.com/docs/en/discover-plugins)，没实测）。插件的钩子用 `python3` 的，在没装它的 Windows 上每次报 `Python was not found`（微软商店的占位程序，退出码 49），不拦命令；官方的 hookify 就是这样（第 101 条） |
| 会话里的脚本起 `claude -p`（套件的审查、多角度讨论；2027-01-01，`dev/probes/cc-desktop-child.js`） | 起的是应用自带的那份（`CLAUDE_CODE_EXECPATH`），但用不上应用的登录：`Not logged in · … Programs started in a Claude app session can't use the app's sign-in, but subagents can`。真的桌面应用会话里起过一次，也是这句。用户 `settings.json` 的 `env` 配了网关地址和令牌、地址和会话环境变量里的一样，连得上；不一样，走会话的那个，配的不管用（终端里是反过来，`settings.json` 的管用） |
| 认证放在会话的 `ANTHROPIC_AUTH_TOKEN` 里 | 会话里跑的命令看得到这个变量；带 `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1` 时看不到，`settings.json` 的 `env` 配的认证也不算，照样报没登录。应用配了第三方网关时带不带这个变量，没测 |
| 子会话（2027-01-01，照应用 20.12914.0 给模型的工具说明，没真的起） | 模型用 `start_session` 起，左侧显示，做完一轮应用给主会话发一条带它最后一条消息的通知。用户明说要的马上起，模型自己提的出卡片等用户点。钩子、脚本起不了。能选模型、目录、权限模式，不能限制工具 |

官方文档里和内网有关的（[第三方网关版](https://claude.com/docs/third-party/claude-desktop/gateway.md)，没在内网试过）：

- 桌面应用不读 `ANTHROPIC_BASE_URL`，网关在应用里配（Developer → Configure Third-Party Inference），不用登录 Claude 账号。有离线安装包，断网能装，自动更新、模型目录要关掉。
- 网关的模型列表里，名字认不出是 Claude 的不显示：要手写 `inferenceModels`，每个加 `behavesAs`。文档只说接 Claude 模型。
- 网关攒完整段才回的：Code 页 15 分钟没有响应头这次请求就失败，16 分钟没动静会话就结束，调不高。
- 画进度可以用 mod（桌面应用里 2.1.286 起能用，`AbovePrompt` 这一处终端和桌面都画）；mod 能读文件、起进程、定时刷新，放在 `~/.claude/skills/` 下的开会话时加载（[mods](https://code.claude.com/docs/en/plugins/mods/overview.md)）。2.1.289、2.1.358 实测加载得了、起得了进程（`dev/probes/cc-band.js`），2.1.120、2.1.259 当没有、不报错；画面没看过。Claude Code 给子进程设了 `NoDefaultCurrentDirectoryInExePath=1`：`cmd /c x.cmd` 不到当前目录里找，要写 `.\x.cmd`。
- 终端面板的工具 `mcp__terminal__run_in_terminal` 把命令放在 `command` 里，不是 Bash：只配了 `Bash|PowerShell` 的钩子管不到（2027-01-01 看应用给模型的工具说明）。
- 预览面板的 `autoVerify` 默认开，改完文件自己截图检查；在项目的 `.claude/launch.json` 写 `"autoVerify": false` 关掉。写了 `url`、没写命令的是接上已经在跑的服务（[desktop](https://code.claude.com/docs/en/desktop.md)）。
- worktree 默认不开，开了放在 `<项目>/.claude/worktrees/`；被忽略的文件不算改动，归档后约 30 天连目录一起删。
- 会话里的命令看得到 `CLAUDE_CODE_ENTRYPOINT=claude-desktop`（2.1.358 实测），文档没写，只能拿来决定怎么说，不能拿来决定拦不拦。
- 钩子能设会话标题：SessionStart、UserPromptSubmit 回 `hookSpecificOutput.sessionTitle`；2.1.345 起 PreToolUse、PostToolUse、PermissionRequest、Stop 的输入带 `context_window.context_window_size`（[hooks](https://code.claude.com/docs/en/hooks.md)）。2.1.358 实测：设了以后应用收到 `session_title_changed`；UserPromptSubmit 的输入带现在的名字 `session_title`，应用改名（`rename_session`）、自己起的名都算，分不出是谁起的；窗口大小在 PreToolUse、PostToolUse、Stop 里都有，UserPromptSubmit、SessionStart 没有。
