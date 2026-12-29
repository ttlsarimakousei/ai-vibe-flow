# 开着浏览器一步步操作

只在用户打开了配置页的"开着浏览器一步步操作"时用（套件会告诉你；没开的跑了也会说没开）。你一条命令做一步或几步，Edge 窗口一直开着，用户在旁边看。

只验接口、和原型或设计图比对、重跑已经存好的场景，照旧用场景文件（SKILL.md）。

## 一个用例从头到尾

```
node "$HOME/.claude/vibe-kit/page/live.js" open http://127.0.0.1:30001/login
node "$HOME/.claude/vibe-kit/page/live.js" fill 用户名 "{{login.admin.user}}" + fill 密码 "{{login.admin.password}}" + click 登录 + expect 首页
node "$HOME/.claude/vibe-kit/page/live.js" click 新建订单
node "$HOME/.claude/vibe-kit/page/live.js" fill 客户名称 张三 + select 产品 键盘 + click 保存 + expect 保存成功
node "$HOME/.claude/vibe-kit/page/live.js" save 新建订单
```

1. 服务先起好（SKILL.md 步骤 1），账号先看 `.vibe/login.json`。
2. `open` 之后它把页面上的控件列出来。后面怎么走心里有数的，几步用单独的 `+` 隔开写在一条命令里，不要一步一条。
3. 每次交回来的有：提示、请求和状态、console 报错、页面变了哪些（`+` 新出现的，`~` 内容变了的）。**看这些判断成没成。**
4. 每个用例至少 `expect` 一次要看到的结果。没有 `expect` 的不算验证过。
5. `save` 存成场景，照它给的命令**马上重放一遍**，过了才算存好。会新增数据的，先把场景里填的内容改成不重复的。
6. 下一个用例先 `restart`（清掉登录和走过的记录），再从 `open` 走起，单独存一个。
7. 全做完 `close`。用户还要接着看的留着，半小时没人动自己关。

## 控件怎么写

- 写名字（`保存`、`客户名称`），或者页面里标的编号（`e12`、`f1e3` 这样的，整个照抄）。iframe 里的也一样写。
- 重名的它不猜，会列出 `e800（条目 799）` 这样的让你挑，照着写编号。
- 编号在页面变了以后会变，用最新一次输出里的。

## 动作

| 要做什么 | 怎么写 |
|---|---|
| 点、双击、右键、移上去 | `click 保存`、`dblclick`、`rightclick`、`hover` |
| 填（先清空）、选下拉 | `fill 客户名称 张三`、`select 产品 键盘` |
| 开关、勾选框 | `check 加急`、`uncheck 加急` |
| 按键 | `press Enter`、`press Enter 搜索框` |
| 上传 | `upload 附件 .vibe/tmp/x/a.xlsx` |
| 浏览器弹的确认框 | `dialog accept`、`dialog dismiss`，要输入的 `dialog accept 张三` |
| 等东西出来、等它消失 | `wait 查询结果`、`gone 加载中`（最多 20 秒） |
| 查有、查没有 | `expect 保存成功`（最近这一步提示过的也算）、`expect-not 失败` |
| 读一个值 | `read 合计` |
| 再看一遍、找一处 | `snap`、`snap 订单列表`、`find 张三` |
| 换标签页、后退、刷新 | `tab 1`、`back`、`reload` |
| 截图 | `shot`、`shot 图表`。先看文字，图表、画布、样式错位这种文字说不清的才读图 |

## 容易出错的

- **会产生数据的操作（保存、提交、删除）只做一次。** 常见组件库的提示当场就记下来了，写在"提示"那一行；没有这一行，看请求的状态、去列表里查有没有多出来，不要再点一次。
- 说"灰着，点不了""被弹窗挡着"的，先处理它说的原因，不要换个写法接着点。
- 说"用户刚才在窗口里自己动过"的，先看它列的页面，从现在的样子接着做；用户那几下不会存进场景，场景里要自己补上。
- 用户关了窗口：先问还要不要看，不要自己再开。
- 连着操作二十几次还没一次 `expect`：停下来读代码，或者告诉用户卡在哪。
