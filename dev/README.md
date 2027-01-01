# dev：测试和打包

改套件用的脚本。不进安装包，装套件的人用不到。

以前这些脚本放在会话的临时目录里，换一台机器就没了，所以挪到这里。

## 怎么用

`test-feedback1007.js auto [旧套件目录]` 验证导出的 #11 至 #17：包装命令、否定归因、审查路径、push 授权、内网发布单独确认、ASCII 确认串和空条件文件。新增数据库文件确认和 JSON 截断验证在 `test-dbcrud.js auto`。旧版 20261007.1653 的专项测试有失败，新版全部通过；#14 的外部技能没有打进套件。

不给 run-all 的 --rt 时，专项只测 Node 钩子，不要求 Python；加 --rt auto 才测数据库参数和 H2。

打包器明确加载 Windows PowerShell 自带的 Archive 模块，避免宿主的 PSModulePath 指向另一份 PowerShell 导致压缩失败；不改系统执行策略。

```bash
node dev/run-all.js
```

加上新旧对比、端到端、连真的 JDBC 数据库：

```bash
node dev/run-all.js --old dev/baseline/20261005.0302/vibe-kit --old dev/baseline/20261001.0303/vibe-kit --claude <claude.exe> --claude <另一个版本的 claude.exe> --rt auto
```

日常只想跑某几套：`--only test-workflow1014.js,test-workflow-intent.js`（文件名，逗号隔开，可以和别的参数一起用）。`e2e` 代表全部端到端（每个 `--claude` 版本都跑），`diff` 代表新旧钩子对比（每个 `--old` 都比）。发版必须全量，不带它。开发中改了提示的说法、默认值，提交之前跑一次（一个 Claude Code 版本、一份钩子对比，加上改到的几套）：

```bash
node dev/run-all.js --only test-1008.js,e2e,diff --claude <2.1.289 的 claude.exe> --old dev/baseline/<最新的基线>/vibe-kit
```

`--since <标签>`：没动过的独立模块（查库 H2、起服务、看页面、查 redis）不测，发版时带上一版的标签（见 [docs/release.md](../docs/release.md)）。规则在 `lib/affected.js`（2026-10-18 用户定的放宽版）：模块自己的目录（技能目录、看页面的执行器）、测试脚本和它 require 的测试支架、测试和模块目录里的脚本直接调到的套件脚本（说明里明写的 `kit/lib/x.js` 也算），从这个标签以来一个都没改过才跳过；不往下追套件脚本 require 到的；判断不了就照测；开头和结尾打印跳过了什么。`node dev/lib/affected.js <标签>` 列出每个模块用到哪些文件、哪些改过。

2026-10-18 起分几段、几路同时跑（实测见 [docs/release-timing.md](../docs/release-timing.md)）：
1. 一般的套 3 路同时跑（`--lanes N`；`--lanes 1` 退回按列表一个接一个，怀疑失败是同时跑引起的时候用）。上一轮各套耗时记在 `.vibe/tmp/run-all-times.json`，跑得久的排前面。
2. 怕机器忙的套等前面跑完再一个一个单独跑：名单在 `run-all.js` 的 SOLO（现在是空的：3 路跑了三轮都没出时序失败），临时加用 `--solo a.js,b.js`。
3. 几份新旧钩子对比一起跑（各用自己的临时目录、不占端口）。
4. 端到端每个 Claude Code 版本一路，几个版本同时跑（`--e2e-lanes N`，默认和版本数一样；假 GitLab、假 redis 的端口每个版本错开 100）。IDEA 开着、内存不够时用 `--e2e-lanes 2`。

结尾打印总用时和每一段的用时。同时跑时每套自带的"桌面上冒没冒窗口"检查，可能把别的套（或者别的程序，比如输入法的更新程序）弹的窗口记到自己头上，报了窗口先按名字看是谁。每套的完整输出存在 `.vibe/tmp/run-all-<年月日-时分>/`，失败时汇总里打印每个失败项和它下面的说明。

测试支架调钩子（`H.hook`）：2026-10-18 起，高频的那几个钩子（`lib/harness.js` 的 `THREAD_HOOKS`：改文件、跑命令、提问框、搜文件、收工检查、工具调完）在工作线程里调（`lib/hook-thread.js`），每份套件载一次反复用，省掉每次起进程的 0.3—0.6 秒；会话开始、用户开口照旧起进程。和起进程跑出来一样的几处做法：输入过一遍 JSON；环境变量指假用户目录、Windows 上不分大小写；`os.homedir()` 跟着 `USERPROFILE` 走；调用时把测试进程的工作目录切到钩子的 `cwd`、调完切回来；套件的钩子和库改了、环境变量变了就换新线程；最多等 60 秒。怀疑是它引起的失败，设环境变量 `VIBE_TEST_HOOK_SPAWN=1` 全部退回起进程重跑对比；要比命令方式本身的（`test-http-hooks.js`），单个调用传 `{ spawn: true }`。

`--old` 可以给几个，新旧对比每个都比一遍。有意改过的地方每一项记着是哪一版改的：拿来比的上一版比它老，两版应该不一样；上一版已经带着这个改动，两版应该一样。

`diff-hooks.js` 的假项目使用 harness 默认的系统临时目录，不把 `TEMP`、`TMP` 覆盖成仓库的 `.vibe/tmp`；否则整个假项目会被识别为过程目录，解包、备份和页面检查的测试前提失效。它只把归档命令作为钩子输入，不执行解包，日志仍放 `.vibe/tmp/<事由>/`。

`--rt` 是查库的技能要的运行环境，见下面"查库的运行环境"。`auto` 是到正式装的位置去找。不给的话连库的那一套不跑，端到端里查库的几项不测。

打包：

```bash
node dev/stamp-and-pack.js
```

它先把《更新说明.md》里两处占位 `@@VER@@` 换成现在的时间（年月日.时分），再跑 `pack.js --version <版本号>`。版本号自己定、或者更新说明里已经写好版本号的，直接跑 `pack.js`：

```bash
node dev/pack.js
```

包名带完整的版本号，比如 `vibe-kit-20260928.1700.zip`：一天发几版，文件名都不一样。打包时顺手在 `dev/baseline/<版本号>/` 留一份这一版的代码（不带看页面的依赖和依赖清单，一兆左右），下一版做新旧对比时当"上一版"用，只留最近四份。

打包时还做两件事（K1-6，2026-11-01）：

- 生成依赖清单 `vibe-kit/kit/deps.json`，随包带上：看页面（`kit/page`）、自带的 OpenSpec（`kit/openspec`）两个组件，每个顶层包的名字、版本、要求的 Node（`engines.node`）、来源（lock 文件里的下载地址和校验值，没有 lock 的写 `npm:<名字>@<版本>`）、内容哈希，组件要求的 Node 按主包（playwright、@fission-ai/openspec）算，再带上查库执行器的编译记录。主包写的最低版本不满足组件里某个包的要求就不打包。生成的内容只看文件，依赖没变就一字不差；改了依赖要跑一次 `node dev/pack.js --check-only` 把新的清单一起提交（`test-deps-manifest.js` 核对源码里的清单是不是最新的；直接从源码装时安装器也按它核对）。代码在 `kit/lib/deps.js`。
- 核对查库执行器：`DbRunner.java` 的 sha256、每个 `DbRunner*.class` 的 sha256 要和编译记录 `DbRunner.build.json` 对得上，对不上（改了 .java 没重编、class 被换过）不打包。以前比修改时间，重新检出之后说明不了先后。重编：`node dev/build-db-runner.js auto`（找 JDK 的位置和 `--rt auto` 一样，按 `--release 8` 编，同时重写编译记录）。

只想检查、生成清单，不写版本号、不压缩、不留基线：`node dev/pack.js --check-only`。

## 都有什么

| 文件 | 干什么 |
|---|---|
| `run-all.js` | 依次跑下面的测试，汇总；结尾查桌面有没有多出窗口、临时目录清没清 |
| `pack.js` | 检查、生成依赖清单、写版本号、压成 zip、解压出来逐个文件核对；`--check-only` 只检查和生成清单 |
| `build-db-runner.js auto` | 按 Java 8 编查库执行器，写编译记录 `DbRunner.build.json`（`lib/db-runner-record.js`） |
| `test-user-rules.js [旧套件目录]` | F8（2026-11-01）：你的补充放 `user/` 生效、更新不碰；`remove.txt` 去掉套件的句子；以前直接改过约定、规范的升级时挪进 `user/`（加的、删的、改的、CRLF），重装不重复挪；没改过的照常更新；技能换新版记提示；配置页提示到点"知道了"；`JAVA_TOOL_OPTIONS` 不盖系统里的（环境变量 `VIBE_KIT_SYSTEM_JAVA_TOOL_OPTIONS` 顶替注册表，harness 默认给空） |
| `test-deps-manifest.js [旧套件目录]` | K1-6 依赖清单（2026-11-01）：在临时目录拼一个仓库跑 `pack.js --check-only`，清单里有每个顶层包、版本和 Node 要求对得上、有来源和哈希，源码里提交的清单是最新的；.java 改了没重编（class 修改时间照样新）、class 被换过不打包；安装器缺包、版本对不上不装，Node 不够的组件说清楚。给旧版目录时 pack.js 取那一版标签上的 |
| `test-lessons.js` | 经验规则：记、合并、升规则、上限、过时、保护、收工检查 |
| `test-feedback0928.js` | 内网 0928 导出的五条问题反馈，照原样复现 |
| `test-feedback0929.js` | 内网 0929 导出的问题反馈：id 重复、审查记账、打勾、放行、全自动模式和报告、不记噪音 |
| `test-feedback0930.js` | 内网 0930 导出的议题 #1 到 #9 照原样复现，加上用下来提的几件事：全自动模式只在走 OpenSpec 流程时算数、变更的过程文件留到归档、调用记录里的错每天汇总、提示规则去掉、报告里"库里改过的" |
| `test-1001.js` | 1001 这一批：安装器写 settings.json 的自动压缩窗口（改开关跟着改、填 0 和卸载时还回原来的）；状态栏三行；使用情况数次数、要传的那一段不带路径；开工前拉代码（真的 git 仓库和远端：快进、分叉、和没提交的改动冲突、没有远端、连不上、壳子、全自动记进报告）；问题列表标上报了没有 |
| `test-1005.js` | 1005 这一批：安装器默认关掉 Claude Code 自带的自动模式（配置页改成"不管它"就去掉、你自己写的不动、卸载只收回自己加的、从上一版升上来也加上）；全局约定里有官方那句；开工前拉代码"本来就是最新"不占上下文。逻辑审查之后改的也在这里：拉代码时合并做到一半不结束（用一个慢的检出过滤器、一个 sleep 的 post-merge 钩子造出来，环境变量 `VIBE_KIT_PULL_PATIENCE_MS` 把"等多久"调小）、`merge.autoStash`、不是壳子不带子项目、登不上的远端（假 GitLab，端口是路由端口加一）、"不要停"不算停、压缩窗口最大 96 万、不能放行的拦截也数。第一个参数是路由端口，第二个给上一版的目录（要比 1005 早的，run-all 会自己挑） |
| `test-1007.js` | 1007 这一批：让它出文档、生成文件不算流程里的活（全自动不作数）；公共配置里被 dev 盖掉的库不算开发库；devserver `--port auto` 自动挑端口（范围、避开、同一个服务同一个端口、`{port}` 和环境变量）；自动提交的"按阶段"那一档。第一个参数是端口 |
| `test-1008.js` | 1008 这一批：归档要用户自测过、说了才做；不走 OpenSpec 的提交要用户点头（开关 plainCommit）；流程分写提案 / 做任务两段，全自动只管做任务那一段，模型自己调 /opsx:apply、提案阶段打勾都拦；开工时告诉用户全自动开没开（systemMessage）；审查过程不进提交；做完的功能上的问题改动小直接改；交接的"不问"只提醒 |
| `test-feedback1010.js` | 1010 整批反馈：真实确认格式、取消、apply 状态、后台 task-id/输出文件/SendMessage、中文目录归属、多版本驱动和项目选择、各档全自动提交、提案收工提交确认、合并push 的临时裸仓库与拒绝推送。参数 [auto或none] [旧套件目录]；旧版应失败，新测试不碰真实远端 |
| `test-feedback1012-workflow.js` | 1012 流程反馈：只读计划、产出位置、待提交文件、探针证据和兼容审查诊断；可给旧版目录 |
| `test-feedback1012-page.js` | 1012 页面探针：系统浏览器读值、断言、同步与异步超时、目录链接边界；可给旧版目录 |
| `test-feedback1012-db.js` | 1012 数据库诊断：只模拟错误，不连接真实业务库；参数 [auto或none] [旧套件目录] |
| `probes/` | 探测，不是回归测试：真的 Claude Code 加假网关，看某个版本在一件事上是怎么做的，输出给人看。`cc-subagent.js`（子代理：前后台、并发、SubagentStop、Esc）、`os-cross-change.js`（几个 change 都不归档时的校验和归档）、`cc-interrupt.js`（中途打断、步骤工具）、`cc-compact.js`（到多少自动压缩）、`cc-automode.js`（没配权限模式进不进自带的自动模式、分类请求长什么样）、`cc-statusline.js`（交互界面里状态栏照不照常，用 winpty 抓屏）、`cc-system-message.js`（用户开口的钩子用 JSON 输出时 systemMessage 显不显示、给模型的提醒送不送到）、`cc-ask-timeout.js`（提问框、权限确认框显示以后 PermissionRequest 钩子还能不能替用户作答，用 winpty）。见下面"换 Claude Code 版本之前" |
| `test-live.js [端口] [1\|2]` | 开着浏览器一步步操作（`kit/page/live.js`、`live-view.js`），两半能同时跑：开关默认关、一闪而过的提示、确认框、组件库画的控件、iframe、新标签页、存成场景再重放、口令不外露。用本机的 Edge 后台跑 |
| `test-page-0929.js` | 看页面的场景：同一步里写断言、上传、应答文件选择框、点被盖住的控件。用本机的 Edge 无头跑 |
| `test-devserver-0929.js [端口] [旧套件目录]` | 起服务的工具：最后一行是结果，停的时候进程清干净；先占端口、过 10 秒才答 HTTP 的（Tomcat 那种，用 `lib/fake-slow-service.js`）等它答了才说起来了，等超时再 start 接着等；一直不答 HTTP 的端口通了 60 秒也算（这一项要等一分钟）；只听 ::1 的也认得 |
| `ui-kit-0929.js` | 配置页重排之后：接口、页面上每个开关都在、保存条、三张表。第二个参数给目录就存截图 |
| `check-old-repro-0929.js` | 拿 20260928.2054 / 2055 跑同样的输入，确认修之前确实有那些毛病 |
| `e2e-auto-0929.js` | 真的 Claude Code 加假模型，全自动模式走两个会话：放行、审查、报告、id 重复的复审、归档 |
| `test-ttls.js` | 改名（技能加前缀，现在是 `vk-`）和并进来的两个技能：从上一版升上来，旧名字的技能删掉、改过的先备份、驱动挪过来、经验规则的文件改名。要一个上一版的目录 |
| `test-vk-names.js [上一版的 vibe-kit 目录]` | ttls- 改成 vk-（2026-11-04）：从 1301 升上来，ttls- 的技能、代理删掉（改过的先备份），不是套件装的同名的不动，ttls-lessons-* 并进 vk-lessons-*，会话里的旧名字照认，模型调 vk- 开头的技能不当命令拦。默认拿 dev/baseline/20261104.1301 |
| `test-dbcrud.js` | 查库：拿 H2（MySQL 兼容模式）走完整的读写循环，最后照冒烟靶场把不连库的判断过一遍。要运行环境的目录 |
| `test-redis.js` | 查 redis：客户端对着假 redis 走一遍；模型跑技能自带的脚本钩子放行，改套件的东西照拦 |
| `test-onboard.js` | 后台自动探索：认工程、只配开发环境的连接、文件改了跟着改、找驱动不拖住项目说明、项目里留着旧技能的提醒 |
| `test-auto-0930.js` | 审查报的问题自动收、自动归并成规则；工具的用量和毛病并进问题反馈 |
| `ui-data-0930.js` | 配置页"数据库驱动"那一页：接口和页面 |
| `e2e-0930.js` | 真的 Claude Code 加假模型：技能清单、后台探索、配置改了跟着改、模型照技能说的查库查缓存 |
| `lib/fake-redis.js` | 假 redis：认客户端会发的那几条命令 |
| `testbed/vk-db-crud/smoke/` | 查库的冒烟靶场：假连接配置、放着各种写法的配置文件的假项目、用例 |
| `docs/vk-db-crud/` | 查库技能的设计说明、维护须知、使用说明、验证记录（从 skytech-skills 搬来的，在这里维护） |
| `lib/fake-site.js` | 假网站：登录失败也返回 200、被按钮盖住的上传控件 |
| `check-old-repro.js` | 拿上一版跑同样的输入，确认修之前确实有那个毛病 |
| `diff-hooks.js` | 同一批输入喂给上一版和这一版的钩子，比输出：没动的地方必须一字不差 |
| `test-install-0928.js` | 用真的 install.js 往假用户目录里装、升级、同步、卸载 |
| `ui-lessons.js` | 起配置页，测"经验规则"的接口；第二个参数给秒数就留着让人看页面 |
| `e2e-lessons.js` | 真的 Claude Code 加假模型，走完整条路 |
| `test-update.js` | 自动更新和发布：维护的人发布，同事的电脑自己发现、自己装上；装坏了退回。同事的电脑勾着"先装新版"（发现就装） |
| `test-commit-tool.js`、`test-fail-summary.js`、`test-checkpoint.js` | K3（2026-11-01）：commit.js 只提交本会话改过的文件；编译测试失败只给摘要；检查点和一键回退 |
| `test-sql-check.js` | K3：改 .sql、Mapper XML 时拿查库技能的表结构缓存核对，对不上提醒、不拦 |
| `test-team-lessons.js [旧套件目录]` | K3：配置页自己加经验规则、候选升成规则，满了不挤人加的；命令失败改好再通过的记成候选 |
| `test-doctor.js [旧套件目录]` | K3：总体检 tools/doctor.js（弄坏一样报一样、退出码、不打印令牌）；全新安装后第一个会话说一次，升级的不说 |
| `test-diag.js [旧套件目录]` | K1-8：本机诊断指标（按天汇总、预算、等锁），不进上报 |
| `test-config-fields.js` | K1-4、J2、第 29—31 条：开关字段表和配置页、手册一致，清洗，"快满时怎么办"两项和文件里四项互相换算，不做开关的固定值和升级时清一次 |
| `config-doc.js [--write\|--check]` | 手册"开关一览"的表从字段表生成 |
| `test-stage-rules.js [旧套件目录]` | J4：OpenSpec 规范不进全局约定，进流程时由钩子送（开口、工具跑完），压缩后还在流程里的重送 |
| `test-update-canary.js [旧套件目录] [端口]` | 发版保护（K2，2026-11-01）：没勾"先装新版"的等发布满 24 小时（用 GIT_COMMITTER_DATE 把发布拨到 25 小时前）、尝鲜组报了有问题的不装、关掉那条以后照常装、查不到按没问题、仓库退回旧版和"立即更新"不等；固定在这一版（什么都不自动装、"立即更新"也不装）、跳过这一版（出了别的版本照常、"立即更新"能装）；开关两份默认值、页面上的这一项 |
| `test-issues.js` | 问题上报：用 SSH 申请令牌、装之前攒下的不传、不重复建、又出现；导出（本机不存）、关掉是另一步；使用情况一台电脑一条议题、一天一条补充，导出时汇总在最后 |
| `test-proposal-files.js` | 提案材料随变更交付；四产物临时引用、忽略材料、暂存区旧内容；普通文档标题不能跳许可；中文事件和归档边界 |
| `test-1017.js [旧套件目录]` | 2026-10-17 第二批：任务清单只写实现（[代码审查][测试][用户验收] 拦下）、新设计要有"## 验收用例"、人工模式需求文档一份一份来；自带 OpenSpec 的命令改写、自动建 openspec/、Node 不够时照原命令跑、三种"指令不支持"提示；安装器装用户级 /opsx 命令（用真的 OpenSpec，别的测试只放占位）、备份同名、卸载收回；旧的提交档位升级后按"询问" |
| `test-auto-mode-kept.js [旧套件目录]` | 问题表第 22 条（2026-10-30）：迁移标记长期保留、丢了的按装之前的版本认；代码里每个固定名字的状态文件都声明了寿命；做任务时只有 proposal、specs 变了才退回人工 |
| `test-confirm-once.js [旧套件目录]` | 问题表第 19 条（2026-10-30）：同一件事说过一次不再确认第二遍。提交、推送、归档认本轮最后一次明确表态，中间答别的提问框不作废，明说"先别"的收回，下一次开口从头算 |
| `test-db-guards.js [旧套件目录]` | 查库、redis 的保护（2026-10-30，Codex 审核）：确认串只能执行一次；提交那一步出错报"结果不明"（H2 加代理连接模拟提交后断开，要 Java 和 H2）；redis 改值保留过期时间（假 redis，含 6 以前不认 KEEPTTL 的） |
| `test-devserver-encoding.js [旧套件目录]` | 问题表第 23 条（2026-10-30）：devserver 起外部 Tomcat 的老项目，静态页面、js、接口、日志里的中文。自己写一个强制 UTF-8 的过滤器（等同 Spring 的 CharacterEncodingFilter forceEncoding）和中文接口，UTF-8、GBK 两种项目各起一次；命令里自己写了 `-Dfile.encoding` 的不再加。要 JDK 17 以下和 Tomcat 9（`%LOCALAPPDATA%\Programs\apache-tomcat-9.*` 或 `VIBE_TEST_TOMCAT`），没有就跳过 |
| `test-devserver-speed.js [旧套件目录]` | devserver 提速和验证证据（2026-10-30，C 批 C1—C3）："改过没有"按内容算（md、openspec、src/test、日志不算，只是提交不算，删文件算）；一次调用只起一个 PowerShell 查进程；证据只算命令针对的仓库、版本查询和 curl 不记、分类和手册一致、环境指纹不含 PATH |
| `test-auto-session.js [旧套件目录]` | 问题表第 24—28 条（2026-10-31）：/vk-auto 按会话开关自动、升级清掉配置里的两个开关；会话开着自动时等验收照样自动、改了需求重定范围；任务全勾完后改 bug 能自动提交；审查轮数处理完不清零、到上限不挡提交；"我要看看系统"算让它起服务 |
| `test-perf.js [旧套件目录]` | 耗时异常自动上报（问题表第 20 条，C7）：命令签名不带路径和参数值；样本够 3 次、慢到 2 倍且多 60 秒才算慢；下依赖、内存只记本机；开关 local、off；同一类 24 小时一次、每天最多 3 条；反馈里没有项目路径 |
| `test-k-batch.js [旧套件目录]` | 11-01 这一批主会话做的：openspec 命令改写认引号和命令开头（H4）；读令牌、改套件、结束进程先查，预算用完照样拦（H2）；app/web 这类泛称不当路径（H5）；一次钩子调用配置、状态只读一次（K1-5） |
| `contracts.js --check` | 测试按契约索引（dev/contracts.md）：每个测试文件都在目录里、契约表引的节都在。新加测试、改节标题后跑 `node dev/contracts.js --write` |
| `test-fixes-1031.js [旧套件目录]` | 10-30 那一批里的零散修复：清理过程文件扫不完整不删（F7）；会话记录 3 MB 里找不到用户那句话往前读（H3） |
| `test-intent-corpus.js [旧套件目录]` | 认用户说法的语料：每种动作"应认 / 不应认"各一串，OA 需求里的话四样都不认，提问框的问题和答案，退回写需求的说法，长句子不卡。加新说法先在这里加一行，再改 `kit/lib/intent.js` |
| `test-commit-pull.js [旧套件目录]` | 每次提交前先拉代码：没拉过的拦、落后的叫它合、撞上的先问用户；没远端、连不上、正在解决冲突的不卡住 |
| `test-desktop.js [旧套件目录]` | 第 103 条，在 Claude 桌面应用里用：终端面板的命令照查、到点不替用户放、照 launch.json 起服务的拦下、会话标题、没有状态栏时的用量、多角度讨论连续没做成的出口、没登录说怎么配、输入框上面那几行 |
| `test-commit-spec.js [旧套件目录]` | 项目自己的提交规范优先：从哪几处找、认得出哪几样、第一次提交前先读、`commit.js` 一样查、没有项目规范的照旧 |
| `test-feedback1231.js [旧套件目录]` | 问题表第 96、97 条：没关系的变更不进大任务的表、误补的不算数、`plan.js new` / `tidy`、状态列自己写回、状态栏每一步写什么 |
| `test-feedback1231-review.js [旧套件目录] [1\|2]` | 问题表第 98 条：先审再提交、用户说了提交不再审、换行符和别人的提交不重审、催审时说清审什么。后面写 1、2 只跑前一半、后一半 |
| `test-feedback1229.js [旧套件目录]` | 全量审核 A1—A5、B1、B2，整条钩子跑：说法认成了什么、放不放行；开工时说自动开没开、五种开工方式的检查点提醒；拦下时怎么补问 |
| `test-push-gate.js [旧套件目录]` | push 只留钩子一道（2026-10-30）：引号里的 `$(…)`、反引号、`bash -c` 里的 push 都认；guard-push 是空壳；钩子全走命令；安装器读不懂 settings.json 退出码 4 |
| `test-secrets.js` | 令牌和模型的 key 不给读；跑发布脚本要确认；安装器加的权限规则 |
| `ui-update.js` | 配置页"更新和上报"的接口，从页面上点更新（配置页用新代码重起）；导出、关掉、使用情况；维护的电脑写死在代码里，测导出时用环境变量 VIBE_KIT_MAINTAINER_HOSTS 把配置页装成那台；第二个参数给秒数就留着让人看页面 |
| `e2e-update.js` | 真的 Claude Code：令牌读不到；会话里后台自己更新、自己上报 |
| `accept-packages.js` | 验收：拿打好的两个压缩包走一遍发布、安装、再发布、自动更新。给三个以上（`<旧包 1> <旧包 2> ... <新包>`）就从每个旧包各升一次，几条路同时跑、端口各错开 10 |
| `stale-asserts.js [标签]` | 找测试里还在用旧说法、旧默认值的地方：测试里的中文片段从标签以来在套件源码里删掉了、现在一处都没有了（注释、每一项的名字、`!/旧说法/.test` 这种反着断言的不算），再列出默认值改了的开关和提到它的测试。拿 20261018.0051 修断言之前的测试试过：找出来的正好是当时发版才发现的那 3 个文件 |
| `lib/affected.js` | `run-all.js --since` 用的：按 git 判断独立模块的测试用到的文件从某个标签以来改没改 |
| `test-router-retire.js [旧套件目录]` | 收回模型路由（第 39 条）：每种现场一个假用户目录，自检过了才动，key 一起删，别的安装的路由不停 |
| `test-config-page.js [旧套件目录]` | 配置页用时才起：只收本机、别的网站的页面拒绝、没心跳退出、不留进程、端口被占换一个、`/vk-config` 钩子不发模型请求 |
| `test-guard-mcp.js [旧套件目录]` | MCP 工具的令牌保护：四层，别的不查 |
| `test-feedback1105.js [旧套件目录]` | 第 59—69 条：审查不重开、子代理名字和用量上限、/vk-resume 都能切、change 的补录和归属、开着 vk-auto 不拦不问、旧 change 不催审 |
| `test-review-timing.js [旧套件目录]` | 审查时机（第 57、58 条）：四份文档写完审一次整套，一个 change 的任务全部做完审一次 |
| `test-statusline-bar.js [旧套件目录]` | 状态栏（第 46、47 条）：没进流程一行，流程里步骤条和下一项，折叠、截断、缓存 |
| `test-no-leftovers.js [旧套件目录]` | 删干净了没有：扫已删的名字（留着的进白名单，写理由和能删的条件）、session.js 没人用的导出、假用户目录真装一遍。`dev/pack.js` 打包前也跑 |
| `prune-deps.js [--check]` | 删随包依赖里运行时用不到的文件（类型声明、TS 源码、source map、包根目录的 README 和更新记录、`playwright-core/lib/vite`）。升级依赖后跑；`pack.js` 打包前查 |
| `probes/cc-background.js <版本> [stop\|agent]` | 探测：放后台、前台超时被挪到后台的命令，钩子拿到什么字段，跑完了会话记录里记什么通知。`stop`：用 TaskStop 停掉、用 TaskOutput 取结果的还来不来通知；`agent`：子代理里放后台的，通知记在哪份记录里 |
| `probes/cc-own-node.js <版本> [ask]` | 探测：钩子命令写成 node.exe 的完整路径跑不跑得起来、电脑上没有 node 时呢；updatedInput 改写以后 PostToolUse 和会话记录里是哪条。`ask`：交互界面里要确认的命令能不能同时改写 |
| `test-own-node.js [旧套件目录]` | 套件自带的 Node：改写和还原、装和装不了的几种情况（校验值不对、跑不起来、加密软件读出来不一样）、没装 Node 的电脑、起不来的退路、开关、卸载、双击的批处理 |
| `test-feedback1228.js [旧套件目录]` | 2026-12-28 第二批：网关等多久、敲过 /autocompact 的压缩线、OpenSpec 2.x 的命令和技能 |
| `e2e-live.js <claude.exe> [标签] [--show]` | 端到端：真的 Claude Code 里照技能敲 `page/live.js`，几条命令用同一个窗口；没说自测的拦下；开关关着的不做。`--show` 开窗口给人看 |
| `e2e-own-node.js <claude.exe> [标签]` | 端到端：电脑上没装 Node，用带官方 Node 包、真 OpenSpec 的安装包装上，真的 Claude Code 里跑套件的工具、openspec、/opsx:propose |
| `fetch-node.js [版本号]` | 下载自带的 Node（官方包，按校验值核对，放 `dev/.cache/node/`）；带版本号就是换版本。`pack.js` 打包时用 |
| `probes/cc-desktop.js <版本 \| claude.exe>` | 探测：照桌面应用的方式（stream-json）起 Claude Code，套件的开口钩子、提问框到点、收工检查、状态栏还作不作数。桌面应用自带的那份在 `%LOCALAPPDATA%\Claude-Data\…\claude-code\<版本>\` |
| `probes/cc-desktop-child.js <版本 \| claude.exe>` | 探测：桌面应用的会话里再起 `claude -p`（套件的审查就是这样起的），连不连得上模型、用谁的地址和令牌。约 15 秒 |
| `probes/cc-band.js <版本 \| claude.exe>` | 探测：输入框上面那几行（`claude/skills/vk-band`）在真的 Claude Code 里加载、起状态栏、记用量，有没有冒出窗口；用官方的 `plugin test` 查画出来的样子。约 40 秒 |
| `probes/cc-vk-config.js` | 探测：敲 /vk-config 发不发模型请求、屏幕上有没有地址 |
| `probes/review-timing.js [--days N] [--anon] [--all-agents]` | 诊断（第 64、71 条）：单个文件，拷到内网直接跑，不用装套件、不发请求。读会话记录，算审查子代理的请求数、每个请求等多久、读了什么、读没读到范围外，主会话的请求花在哪、钩子拦了几次、送了多少字。报告只有路径、次数、时间，没有文件内容和命令参数 |
| `probes/review-effort.js [--model 名字] [--times N]` | 内网对比（第 71 条）：同一段代码按默认、low、medium、high、关掉思考各审几次，看网关认不认 effort。单个文件，会发真请求，不读项目、不留会话记录、关掉钩子 |
| `test-review-cli.js [旧套件目录]` | 审查（第 72 条）：`review.js run` 调假的 claude：提示里有什么、重试、没结论、等不完、几个角度、钩子改 timeout、拦子代理、安装删 vk-reviewer |
| `probes/upgrade-residue.js [--with-router] <旧版 zip>…` | 升级残留（第 73 条）：旧版装好、升到现在、开一次会话，和全新安装比多了什么：文件、settings.json、状态目录 |
| `probes/cc-cd-rewrite.js <版本>` | 探测（第 71 条第 1 点）：cd 串着 git 的命令，钩子改成 `git -C`、去掉 cd 以后，只允许 git 的权限下还停不停 |
| `probes/hook-git-count.js [子仓库数] [旧套件目录]` | 量一下（#421）：壳子带几个子仓库时，每个钩子起几次 git、哪几条重复；跑两遍看跨钩子缓存省了多少，`VIBE_KIT_NO_GIT_CACHE=1` 比较不缓存的 |
| `probes/review-oneshot.js --list` / `--job <编号> [--turns N]` | 内网对比（第 71 条）：拿一次审过的审查，把审查开始那一刻的材料（从会话记录还原，不是现在修过的）一次发给 `claude -p`，和子代理当时的结果比用时、输出、问题。单个文件，会发真请求 |
| `probes/cc-reviewer-opts.js <版本号>` | 探测：代理文件写 effort 时请求里发什么；SubagentStart 的 additionalContext 进不进子代理第一个请求；代理文件里的 hooks 只对子代理生效吗、Read 拦不拦得到、deny 和 additionalContext 送不送得到模型 |
| `probes/up-no-router.js [旧版本号] [端口]` | 探测：真装着旧路由的电脑升到这一版（自动更新、手动安装两条路）：自检不过要用的东西留到新代码跑起来才收 |
| `lib/hook-thread.js` | `H.hook` 在工作线程里调钩子用的线程脚本 |
| `lib/fake-gitlab.js` | 假 GitLab：git 的 http 通道加 issue 的接口 |
| `lib/fake-ssh.js` | 假 ssh：拉仓库、推仓库、申请令牌 |
| `test-feedback1028.js [端口] [旧套件目录]` | 1028 这批（docs/feedback-20261028.md）：审查不截断、超时上报、只回思考时拆批；不走 OpenSpec 的审查登记决定；开工说法和自动模式的提示；产出位置认提问框答的根目录、放行对两种拦截都算；devserver 看日志等服务起来；用量页 |
| `probes/cc-read-deny.js <版本> [--bypass]` | 探测（全量审核 A3）：Read 工具换几种路径写法读令牌（8.3 短名、`\\?\`、管理共享、联接……），权限规则挡不挡得住；每种带一个同目录的对照文件 |
| `probes/cc-perm-running.js <版本> [命令跑几秒]` | 探测（全量审核 B4）：权限确认框点了允许、命令还在跑的时候，会话记录里写了什么 |
| `probes/cc-bg-move.js <版本> <哪几种> [kit] [KEY=VALUE …]` | 探测：Bash 命令后台跑、超时、来消息时被挪到后台，PostToolUse 看到什么、套件的验证记录记成什么。几种：`bg`、`timeout`、`sleep`、`say`、`saytest`、`saylate`、`sub`（后两种要两分钟）；加 `kit` 装上真套件 |
| `probes/cc-gateway-wait.js <版本> <late 或 early 或 headers> [拖多少秒] [KEY=VALUE …]` | 探测：网关拖着不回，等多久断、断了重发不重发，`CLAUDE_STREAM_IDLE_TIMEOUT_MS` 管不管用；不设变量那几种要跑五六分钟 |
| `probes/cc-request.js <版本> [auth,model,cut,tools]` | 探测：请求本身变了什么：认证头、模型名和 `max_tokens`、回复被截以后接着写的上限、直接给模型哪些工具 |
| `probes/cc-ask-post.js <版本> [kit [套件目录]]` | 探测：用户答完提问框，PostToolUse 触发不触发、载荷里有没有答案、附加的话下一次请求送不送得到、那一刻会话记录里有没有答案。`kit`：装上真套件，写需求时选"开始实施"再改代码，看规矩、检查点提醒送到没有，改代码放不放行 |
| `probes/cc-ask-sibling.js <版本> [after 或 before 或 both] [user]` | 探测：同一条回复里提问框前后还排着别的调用，答完以后执不执行 |
| `probes/cc-git-trust.js <版本> [p 或 p-noanswer 或 tui] [allow 或 skip 或 none] [场景]` | 探测：壳子、子项目、仓库的子目录只信任了一个时，`git status`、`diff`、`log` 问不问；`none` 是什么都没放行的对照 |
| `probes/cc-backslash.js <版本> [raw 或 kit] [allow 或 skip]` | 探测：Bash 工具怎么处理反斜杠，和 Git Bash 直接跑比；`kit` 看钩子改写过的命令执行得对不对 |
| `test-feedback1121.js [旧套件目录]` | 11-21 全量审核这一批（docs/feedback-20261121.md）：坏掉的锁文件收得回来、guard-ask 出错记反馈、guard-commit 载入时就崩照样要确认推送、查库工具认有副作用的函数、文档和死代码 |
| `lib/watch-windows.ps1` | 盯着桌面，测试跑的时候冒出来的窗口都记下来，一闪就关的也算 |
| `lib/harness.js` | 公共部分：假用户目录、假会话记录、结尾核对真实文件没变 |

## 拿到别的版本的 Claude Code

每个版本各装在自己的目录里，不要 `npm i -g`（会把自己在用的那个换掉）：

```bash
npm install --prefix "%LOCALAPPDATA%\Programs\claude-code-versions\2.1.120" @anthropic-ai/claude-code@2.1.120
```

程序在 `<那个目录>\node_modules\@anthropic-ai\claude-code\bin\claude.exe`。一个版本两百多 MB。这台电脑上装着 2.1.120、2.1.259 和 2.1.289，以后还要用，不删。

新版 npm（12 起）装完有两个坑，2026-10-16 在另一台电脑上遇到：

- npm 默认不跑包自带的安装脚本，`bin\claude.exe` 只是一个 500 字节的占位文件。装完跑一次 `node <那个目录>\node_modules\@anthropic-ai\claude-code\install.cjs`，它把平台包里的真程序复制过来。这个脚本只做复制，读过再跑。
- 真程序在可选依赖 `@anthropic-ai/claude-code-win32-x64` 里。网络断一下 npm 就悄悄跳过它，不报错。装完看 `node_modules\@anthropic-ai\` 下有没有这个目录、`claude.exe --version` 能不能出版本号，没有就重装那一个版本。

`%LOCALAPPDATA%\Programs` 原来不存在的电脑，在 Claude 桌面版的会话里新建它会被藏起来（见下面"查库的运行环境"）。可以先装在别处（比如 `C:\WorkSpace\vibe-tools\claude-code\<版本>`），`--claude` 直接给那个路径；再由人在自己的 PowerShell 里复制到推荐位置。

上一版的套件直接用 `dev/baseline/` 里留的那份：

```bash
node dev/run-all.js --old dev/baseline/20261001.0303/vibe-kit
```

## 换 Claude Code 版本之前

内网要升 Claude Code、或者官方出了新版想知道套件受不受影响，先把那个版本装到上面说的目录，跑五个探测，再拿它跑端到端：

```bash
node dev/probes/cc-compact.js 2.1.289
```

```bash
node dev/probes/cc-automode.js 2.1.289
```

```bash
node dev/probes/cc-statusline.js 2.1.289
```

```bash
node dev/probes/cc-system-message.js 2.1.289
```

```bash
node dev/probes/cc-updated-input.js 2.1.289
```

`cc-updated-input.js`：PreToolUse 钩子用 `updatedInput` 改写 Bash 命令，实际执行的是不是改写后的（套件集成 OpenSpec 靠它，2026-10-17 三版都实测通过）。

再看两版之间的更新日志，提到下面这些的挑着跑（用法见上面的表）：命令挪到后台 `cc-bg-move.js`，网关超时 `cc-gateway-wait.js`，认证头、模型名、工具 `cc-request.js`，提问框 `cc-ask-post.js`、`cc-ask-sibling.js`、`cc-ask-timeout.js`，git 的信任 `cc-git-trust.js`，反斜杠 `cc-backslash.js`，模型窗口 `cc-compact.js` 的 J 到 Q（`node dev/probes/cc-compact.js <版本> J,K,L`）。2026-12-28 拿 2.1.358 跑过一遍，每条都和 2.1.289 对照。


测试支架和自带的 OpenSpec（2026-10-17 起）：`H.makeHome` 拷套件时不带任何 `node_modules`，所以假用户目录里默认没有自带的 OpenSpec，钩子不改写 `openspec` 命令（和 Node 版本不够的电脑一样），以前的测试不受影响；要测 OpenSpec 的，第四个参数给 `{ openspec: true }`，拷一份真的进去（约 16MB）。`H.makePackage` 和 `H.stubDeps(dir)` 给安装包放的 OpenSpec 是占位，要求 Node 99，安装器照常装完、只说一句"没装自带的 OpenSpec"。占位和依赖清单 `kit/deps.json` 对不上，`H.stubDeps` 顺手删掉清单，安装器照没有清单时的写死检查走；测清单的 `test-deps-manifest.js` 用真的依赖自己生成。

```bash
node dev/run-all.js --claude "%LOCALAPPDATA%\Programs\claude-code-versions\2.1.289\node_modules\@anthropic-ai\claude-code\bin\claude.exe" --rt auto
```

参数给版本号（到上面那个目录里找）或者 `claude.exe` 的路径。探测的输出是给人看的：和 `docs/claude-code-facts.md` 里记的对一遍，有变化的记进去，要改套件的改套件。`cc-automode.js` 加环境变量 `PROBE_CLASSIFIER=garbage` 能看分类模型答得不合格式时会怎样（内网的模型多半就是这种情况）。

## 查库的运行环境

查库的技能要 python 和 java，测试还要一个真的 JDBC 数据库。2026-09-30 起正式装在各自该在的位置，不再放临时目录：

| 装什么 | 装在哪 | 怎么装的 |
|---|---|---|
| Python 3.12 | `%LOCALAPPDATA%\Programs\Python\Python312\` | python.org 在 NuGet 上发的官方包，解开放过去。带 pip |
| JDK 17（Temurin） | `%LOCALAPPDATA%\Programs\Eclipse Adoptium\jdk-17.0.20.1-hotspot\` | Adoptium 的压缩包 |
| H2 | `~/.m2/repository/com/h2database/h2/2.2.224/` | Maven 中央仓库的 jar，放在 Maven 本地仓库该在的位置 |

用户级的环境变量也设了：`PATH` 里加了 Python 和 JDK 的 bin，`JAVA_HOME` 指着 JDK。

`--rt auto` 照这三个位置找（Python 找 `Python3*`，JDK 先认 `JAVA_HOME`，H2 取 `~/.m2` 里最新的）。装在别处的，用环境变量指：`VIBE_TEST_PYTHON`、`VIBE_TEST_JAVA`、`VIBE_TEST_H2`。也可以给一个放着便携版的目录（里面有 `python/python.exe`、`jdk/bin/java.exe`、`h2.jar`）。

在 Claude 桌面版的会话里装东西有两个坑。它是商店应用，跑在容器里：

- 微软安装包（MSI、python.org 的 exe 安装器）装不了，报 2203 / 0x80070003。用压缩包、NuGet 包解开。
- 往 `AppData\Local`、`AppData\Roaming` 下面新建的顶层目录，实际落在应用自己的私有目录里，别的程序看不到。放在已经有的目录下面（`AppData\Local\Programs\…`）才是真的。装完用资源管理器看一眼在不在。

达梦、神通、Oracle、金仓、MySQL 的真库这里测不了，见 `docs/vk-db-crud/验证记录.md`。

便携版目录的做法（2026-10-16）：python.org 在 NuGet 上的 `python` 包，解开后 `tools` 目录就是完整的 Python，放成 `<目录>\python`；Temurin 17 的 zip 解开放成 `<目录>\jdk`；H2 的 jar 放成 `<目录>\h2.jar`。下载后按官方给的校验值核对（NuGet 的 packageHash、Adoptium 接口的 checksum、Maven 中央仓库的 .sha1）。

打包自查和验收解压安装包用 Windows PowerShell 自带的 Expand-Archive（`dev/lib/unzip.js`），不用 tar.exe：tar.exe 按系统代码页转文件名，英文系统上中文文件名转不过去就报错退出。

改了 `DbRunner.java` 要重新编译：`node dev/build-db-runner.js auto`（同时写编译记录，打包按它核对），见 `docs/vk-db-crud/维护须知.md`。

## 推送只推到临时目录

测试里的 `git push`、发布脚本，推的都是临时目录里的裸仓库（假 GitLab）。往真的远端推要用户自己来。

## 几条规矩

- 不碰真实的用户目录。套件拷到临时目录里的假用户目录再跑，结尾核对真实的 `settings.json`、`CLAUDE.md` 没变。真实的 `~/.claude.json` 只核对测试会写进去的部分（临时目录 `vkt-*` 下的项目、MCP 登记）：正在用的 Claude Code 开新会话、建 worktree 时自己会写这个文件，比整个文件会误报（2026-10-17 回归时开了几个并行会话，两套端到端因此报错）。
- 不碰真实的"启动"文件夹。子进程的 `APPDATA`、`LOCALAPPDATA`、`VIBE_KIT_STARTUP_DIR` 都指假目录，结尾核对真实"启动"文件夹里以前路由的自启动脚本没变。2026-09-28 出过事：测试把路由装上了，自启动脚本写进了真的"启动"文件夹。
- 不留进程。结尾查命令行里带着这次测试的临时目录名、还在跑的 node、git、ssh，有就算失败并结束掉。
- 手工试一条命令也要指假的用户目录。2026-09-29 手工跑了一次查库的自检，在真实的用户目录下建出了 `~/.db-crud`。用 `lib/harness.js` 的 `H.run`，或者自己把 `HOME`、`USERPROFILE`、`CLAUDE_CONFIG_DIR` 指到临时目录。
- 钩子默认不甩后台的更新进程（`VIBE_KIT_NO_UPDATE=1`）。测更新的那几套自己把它去掉。
- 钩子默认不甩后台的自动探索（`VIBE_KIT_NO_ONBOARD=1`）：它会往测试的项目里写 `.vibe/project.md`，别的测试的输出就跟着变了。测探索的那几套自己把它去掉。
- 钩子默认不跨调用缓存 git 的结果（`VIBE_KIT_NO_GIT_CACHE=1`，支架加载时也给测试进程自己设上）：测试直接改文件、不经过工具，不会换代，缓存会让后面的钩子看到旧结果。测缓存的那一套（`test-feedback1109-hooks.js`）自己临时去掉。
- 安装包里不能有 jar。数据库的驱动是厂商的，只限内部使用；打包脚本会查。
- 在假用户目录里伪造了套件的文件（比如假的钩子文件），连带变了的状态（`installed.json`）也要改回去。
- 不在桌面留窗口。子进程一律隐藏窗口，不用 detached。
- 临时目录用完自己删。
- 要写进补丁的内容里有反斜杠（正则、Windows 路径）的，不要用 Bash 的 heredoc、`node -e`，它们会吃掉反斜杠。写成文件再跑。
- 同一个对话里工具调用的 id 重复，Claude Code 会把第二次调用换成"Tool use interrupted"，假模型会一直重试。要测 id 重复，分成两个会话。
- `kit/hooks/` 里的文件不能随便删。自动更新装完新版之后的自检，跑的是旧版的代码，它按旧版的名单挨个载钩子，少一个就装回旧版。不用了的钩子留一个空壳（`source-hint.js` 就是）。
- 测全自动模式的行为，先用 `H.inFlow(h, 会话编号, [变更目录])` 把会话记成在 OpenSpec 流程里。不记的话全自动不算数。
- 在测试进程里直接 `require` 套件的模块，`os.homedir()` 是真实的用户目录。要读写用户目录的（查库的留痕 `~/.db-crud`），走 `H.hook`、`H.node`：`H.node` 起子进程；`H.hook` 在工作线程里调时，线程里的 `os.homedir()` 已经改成跟着假的 `USERPROFILE` 走（工作线程里原生的 `os.homedir()` 读的是测试进程自己的环境，会指到真的用户目录）。

## 20261011 专项与兼容性

新增 test-workflow-state、test-workflow-intent、test-workflow-permissions、test-connection-lifecycle、test-diagnostic-redaction、test-review-evidence、test-optimization-runtime、test-optimization-boundaries、test-service-address 和 test-push-preview（2026-10-28 合并推送取消后删掉）。分别覆盖锁崩溃、真人许可、取消、退役连接、假秘密诊断、限时和部分审查、缓存隔离、本地恢复、真实服务地址与推送预览。用最新 baseline 参数再跑，必须检出旧版反例。边界测试还检查旧人工任务、目录联接、二进制材料、重复预算、额外恢复文件和普通开关的脱敏；不能仅断言新模块存在。

经验规则的 CLI 端到端保留兼容代理入口，并故意尝试未经用户确认的提交。代码和规则实际生成后，再发送真人提交指令，核对 Git 历史确实改变。默认独立审查执行器由 review-evidence 和 optimization-boundaries 的假网关测试覆盖，不能把兼容代理测试说成默认执行器测试。

`test-proposal-review-state.js` 核对独立提案审查的有效性：需求、设计、验法改变后旧结论失效；任务勾选、实现代码和生成交付摘要不重开需求审查。本轮修复前有三项真实失败，不能仅用新模块存在作反例。

`node dev/build-db-runner.js auto` 在假环境编译 Java 8 目标，源码、class 和编译记录 `DbRunner.build.json` 一起交付。

`node dev/probes/cc-post-tool.js 2.1.289` 实测完成钩子；2.1.120、2.1.259、2.1.289 都仅连假网关，成功返回 tool_use_id 与 stdout/stderr/interrupted，失败走 PostToolUseFailure，不登记通过。IDEA 输出替换的形状来自官方协议，未在真实 IDE 上注入凭据做破坏性测试。

全回归使用三版 CLI、四份旧基线、--rt auto 和 Windows 窗口监视器。日志放仓库 .vibe/tmp/，全过后再打包、从最新两版压缩包验升级。

`test-usage-identity.js` 用假电脑名和假 GitLab 检查持久随机标识、改名、不同安装及旧议题迁移。假 GitLab 支持正常标题和正文更新；不会改真实 GitLab。旧版有六项反例失败。

`test-archive-extract.js [旧套件目录]` 检查 JAR、ZIP、WAR、TAR、7z、Python 命令行、PowerShell 与 IDEA 终端的解包目录，以及条目和目录列表经重定向或管道落盘。覆盖只读放行、旧 JDK 兼容路径、事由目录、上级目录逃出、目录联接、包装命令的实际工作目录、Windows 完整程序路径、重复执行、简单命令也全拆和全自动；同时确认包装命令仍保留单个 `&` 后的令牌检查和推送确认。未知路径放行，不执行待测命令。旧版应检出漏拦，假项目用完清理。

## 20261012 反馈专项

`test-feedback1012-workflow.js [旧套件目录]` 核对只读计划、产出位置、待提交交付文件、探针结果和兼容审查诊断。`test-feedback1012-page.js [旧套件目录]` 用系统无头浏览器实际验证探针读值、失败、异步和同步超时、路径限制。`test-feedback1012-db.js [auto或none] [旧套件目录]` 用模拟错误检查数据库诊断，不连接真实库。四套已加入全回归；与 20261011.1553 对照须检出反例。

## 20261013 反馈专项

六套 `test-feedback1013-workflow/review/push/diagnostics/feedback/decisions.js [旧套件目录]` 分别检查多变更和复合答案、分片及模拟回包、空远端和单笔推送、钩子预算和只读诊断、重现信息与额度、真人跳过和接受问题。旧版用 `dev/baseline/20261013.0058/vibe-kit`，应检出反例；正常测试全部使用假用户、模拟回复与临时裸仓库。本批不连接真实模型、数据库或 GitLab。完整回归仍按既有三版 CLI、运行环境和窗口监视器执行。

下午清单新增 `test-feedback1013-states.js` 和 `test-feedback1013-context.js`：状态名与未定事项逐词区分；探索清单、显式材料、补充材料变化、实际请求和空材料不发请求。`test-feedback1013-review.js` 增加 JSON 凭据字段与转义引号。三套均可传 `dev/baseline/20261013.1453/vibe-kit` 检查旧版反例，新测试仍在假用户、临时仓库和回环假路由运行。

## 审查时机（2026-11-05，第 57、58 条）

`test-review-timing.js [旧套件目录]` 检查：必审的点只有整套文档（`tasks`）和整个 change（`change`）；单份文档、某一组用户点名才审；整个 change 审全部改动，没点名的文件也在；后面的 change 开工后不把前面审过的重新打开；旧版按组审完的不重审；自动模式写到 tasks 才审、中间催接着写、单独审被拦、组之间不挡；人工模式写完一份提醒看一看、tasks 写完才问；审整套四份都审、不能标 deferred；状态栏。拿 20261104.2337 跑 62 项不过。

## 20261014 两阶段工作流与反馈专项

`test-feedback1014.js [旧套件目录]` 检查 18:27 问题单的 #105、#110、#112—#117：网络等待不耗本机检查预算、查库和缓存命令不收集验证证据、按暂存产物认提案提交、审查批次失败后继续并如实区分覆盖、收工只报套件问题数量和链接、团队产物不写套件诊断。

`test-workflow1014.js [旧套件目录]` 检查两阶段自动模式：两个开关分别生效、需求自动先探索再登记资格、逐产物和整组 1.x 的审查点各自计数、修订让相关结果失效、人工模式审查和自测先 Ask 且放弃后不反复催、定稿提交后衔接 apply、安装升级只关一次两个开关。2026-10-16 补了：部分覆盖的审查点不能借意见处理登记为通过、自测命令不因目录名带 test 误判、只剩用户验收时仍交一次全自动报告且之后不重复交。

两套都用 `dev/baseline/20261013.2358/vibe-kit` 检出旧版反例。只在 HEAD 上新加的断言，要拿修改前的代码再跑一遍（`git archive HEAD vibe-kit` 解到临时目录，作为旧套件目录传入），确认新断言在旧代码上失败、其余照过。不接受旧套件参数的测试（如 `test-1007.js`、`test-1008.js`），可以用 `node -r <预加载脚本>` 把 `H.makeHome` 的默认来源换成那份旧代码。

`diff-hooks.js` 里本版有意改的用例写在 1014 那一段，`since` 是 `NEXT`；打包后按 docs/release.md 换成版本常量。人工提示按"会话 + 输入指纹"只发一次，收工类用例要用自己的会话号，不然结果取决于前面跑过的用例。
