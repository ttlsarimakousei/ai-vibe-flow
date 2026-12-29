'use strict';
/*
 * 开着浏览器一步步操作（kit/page/live.js，问题表第 95 条，docs/feedback-20261229-5.md）。用本机的 Edge 后台跑，不开窗口；假站点在本进程里。
 *   一闪而过的提示记得住、确认框先回话再等、下拉框和开关这种组件库画的点得到、iframe、新标签页、被弹窗挡着说得清
 *   口令不进输出、不进场景；配置页不许打开；存下来的场景用 scenario-run.js 重放得过
 *   窗口关了、没开过说得清；验证证据只认 expect 查过的；人工模式要先说自测
 *   开关默认关：没开的不做，照场景文件跑；开了，调技能时告诉模型换成这一种
 *   复审查出来的（reviews/claude/20261229-开着浏览器操作-复审.md）每条一个用例
 * 用法：node dev/test-live.js [端口，默认 18941；下一个端口当假配置页] [1|2：只跑一半，两半能同时跑]
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const H = require('./lib/harness');

const PORT = Number(process.argv[2]) || 18941; const PART = process.argv[3] || ''; const BASE = 'http://127.0.0.1:' + PORT;
const h = H.makeHome('live', null, { lessons: 'off', autoOnboard: false });
// 跑假用户目录里的那一份（开关从它的 config.json 读）；依赖没拷进去，用 NODE_PATH 指到源码里的
const PAGE = path.join(h.kit, 'page'); const LIVE = path.join(PAGE, 'live.js'); const lib = require(LIVE); const V = require(path.join(PAGE, 'live-view.js'));
const proj = H.makeRepo(path.join(h.work, 'proj'), { 'pom.xml': '<project/>\n', '.gitignore': '.vibe/\n' });
H.write(path.join(proj, '.vibe', 'login.json'), JSON.stringify({ accounts: [{ name: 'admin', user: 'root1', password: 'S3cret-9' }] })); H.write(path.join(proj, 'a.txt'), 'hi\n');
const posts = [];
const HTML = {
  '/login': '<title>登录</title><label>用户名 <input id=u></label><label>密码 <input id=p type=password></label><button onclick="fetch(\'/api/login\',{method:\'POST\',body:JSON.stringify([u.value,p.value])}).then(()=>location=\'/list\')">登录</button>',
  '/list': `<title>列表</title><style>.el-message{position:fixed;top:9px;left:40%}.mask{position:fixed;inset:0;background:#0005}.sel{position:relative;width:200px;height:30px;border:1px solid}.sel input{width:100%;height:100%}.sel span{position:absolute;inset:0;background:#fff}.sw{display:inline-block;width:40px;height:20px;background:#ccc}.sw input{width:0;height:0;opacity:0;position:absolute}</style>
<h1>订单</h1><div role=alert id=tip></div><table><tr><th>单号</th><th>客户</th><th></th></tr><tbody id=tb></tbody></table>
<label>客户名称 <input id=n></label><div class=sel><input role=combobox aria-label=产品 readonly onclick="opts.hidden=false"><span onclick="opts.hidden=false" id=cur>请选择</span></div><ul id=opts role=listbox hidden><li role=option>键盘</li><li role=option>鼠标</li></ul>
<label for=sw>加急</label><div class=sw onclick="if(event.target!==sw){sw.checked=!sw.checked}"><input type=checkbox role=switch id=sw aria-label=加急></div>
<button id=save>保存</button><button disabled>审批</button><button onclick="box.hidden=false">打开弹窗</button><button onclick="alert('库存不足')">检查库存</button><button onclick="throw new Error('炸了')">出错</button><a href="/other" target=_blank>新窗口</a><label>附件 <input type=file onchange="tip.textContent='选了 '+this.files[0].name"></label><select aria-label=状态><option>全部</option><option>已审批</option></select>
<iframe src="/frame"></iframe><div id=box hidden><div class=mask></div><div role=dialog aria-label=提示 style="position:fixed;top:100px;left:100px;background:#fff"><button onclick="box.hidden=true">知道了</button></div></div>
<script>let rows=[[1,'张三'],[2,'李四']];const draw=()=>tb.innerHTML=rows.map(([i,c])=>'<tr><td>'+i+'</td><td>'+c+'</td><td><button onclick="del('+i+')">删除</button></td></tr>').join('');draw();
const flash=t=>{const m=document.createElement('div');m.className='el-message';m.textContent=t;document.body.append(m);setTimeout(()=>m.remove(),350)};
const del=i=>{if(confirm('确定删除 '+i+' 吗？'))fetch('/api/orders/'+i,{method:'DELETE'}).then(()=>{rows=rows.filter(r=>r[0]!==i);draw();flash('已删除')})};
opts.querySelectorAll('li').forEach(l=>l.onclick=()=>{cur.textContent=l.textContent;opts.hidden=true});
save.onclick=()=>fetch('/api/orders',{method:'POST',body:JSON.stringify([n.value,cur.textContent,sw.checked])}).then(()=>{rows.push([rows.length+7,n.value]);draw();flash('订单已创建：NO-'+Date.now())})</script>`,
  '/hard': `<title>难的</title><style>.el-message{position:fixed;top:9px;left:40%}</style><h1>难的</h1><div id=m></div><div id=tip style="position:fixed;bottom:5px;left:5px"></div><p id=r></p><p id=err></p>
<button onclick="flash('保存成功')">头一次</button><button onclick="flash('保存失败：重复')">再一次</button><button onclick="setTimeout(()=>r.textContent='扣款失败',1200)">晚报错</button><button onclick="flash('闪过失败',150)">闪报错</button>
<button onclick="err.setAttribute('role','alert');err.textContent='名称不能为空'">校验</button><button onclick="err.className='x'+Math.random()">换样式</button><button onclick="tip.textContent='固定区域保存成功';setTimeout(()=>tip.textContent='',400)">改固定的字</button>
<input type=password aria-label=口令 id=pw><button onclick="pw.type='text'">显示口令</button><button onclick="r.textContent='你输入的是'+pw.value;console.error('login fail pwd='+pw.value);fetch('/api/x?password='+pw.value)">泄露</button><div contenteditable=true style="width:200px;height:30px;border:1px solid"></div>
<button onclick="r.textContent='名字='+prompt('名字？')">改名</button><button onclick="setTimeout(()=>{r.textContent=confirm('延迟确认？')?'真删了':'没删'},900)">延迟删</button><button onclick="window.open('/pop')">开了自己关</button><button onclick="window.open('/page2')">新页</button>
<button onclick="location.href='http://127.0.0.1:CFG/'">去配置</button><button onclick="window.open('http://127.0.0.1:CFG/')">新开配置</button><button onclick="cf.src='http://127.0.0.1:CFG/'">框里配置</button><iframe id=cf></iframe><label>附件 <input type=file></label><button onclick="while(1){}">卡死</button><iframe id=outer src="/mid"></iframe>
<script>const flash=(t,ms)=>{const d=document.createElement('div');d.className='el-message';d.textContent=t;document.body.append(d);setTimeout(()=>d.remove(),ms||2500)}</script>`.replace(/CFG/g, PORT + 1),
  '/n': `<title>新</title><style>.el-message,.messager-window{position:fixed;top:9px;left:40%}.c{position:relative;width:300px;height:40px}.c>*{position:absolute;inset:0}</style><p>操作说明：保存成功后返回列表</p><p id=r></p><div id=bar hidden style="position:fixed;left:0;bottom:0;width:120px;height:60px">侧栏里的字</div>
<button onclick="const d=document.createElement('div');d.className='el-message';d.textContent='一直挂着';document.body.append(d)">保存A</button><button onclick="1">别的</button><button onclick="bar.hidden=false">展开侧栏</button><div class=c><button>提交订单</button><div onclick="r.textContent='清空了'">清空全部</div></div>
<div class=c><label><input type=checkbox aria-label=同意 style="opacity:0;width:20px;height:20px">同意</label><button>盖着的</button></div><button onclick="const w=document.createElement('div');w.className='messager-window';w.innerHTML='<div>提示</div><div class=messager-body>易保存成功</div>';document.body.append(w);setTimeout(()=>w.remove(),500)">易提示</button>`,
  '/mid': '<h2>中层</h2><iframe name=inner src="/inner"></iframe>', '/inner': '<label>里层名称 <input></label><button onclick="q.textContent=\'里层已保存\';w.remove()">里层保存</button><p id=q></p><p id=w>里层加载</p>',
  '/pop': '<h1>授权</h1><script>setTimeout(()=>{opener.document.getElementById("r").textContent="授权完成";window.close()},300)</script>', '/page2': '<title>第二页</title><button onclick="this.textContent=\'页内点过\'">页内按钮</button>',
  '/frame': '<button onclick="this.textContent=\'点过了\'">框里的按钮</button>', '/other': '<title>另一页</title><h1>另一页</h1>',
};
const server = http.createServer((q, s) => { if (q.url.startsWith('/api/')) { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { posts.push(q.method + ' ' + q.url + ' ' + b); s.writeHead(200, { 'Content-Type': 'application/json' }); s.end('{"ok":true}'); }); return; } const t = HTML[q.url.split('?')[0]]; s.writeHead(t ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' }); s.end(t ? '<!doctype html>' + t : '没有'); });
const CFG = PORT + 1; const hits = []; const cfgServer = http.createServer((q, s) => { hits.push(q.method + ' ' + q.url); s.setHeader('Content-Type', 'text/html; charset=utf-8'); s.end('<h1>假配置页</h1><button>关掉检查</button>'); });
const env = Object.assign(H.envFor(h), { NODE_PATH: path.join(H.SRC, 'kit', 'page', 'node_modules'), CLAUDE_CODE_SESSION_ID: 'live-test-' + process.pid, TEMP: h.root, TMP: h.root });
const node = (args) => new Promise((resolve) => { const c = spawn(process.execPath, args, { cwd: proj, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; }); const t = setTimeout(() => c.kill(), 90000); c.on('close', (code) => { clearTimeout(t); resolve({ code, out }); }); });
const live = async (...a) => { const t = Date.now(); const r = await node([LIVE].concat(a)); if (process.env.VK_TIME) console.log('    ' + (Date.now() - t) + 'ms ' + a.join(' ').slice(0, 90)); return r; };
const recFile = () => { try { return path.join(h.root, 'vk-live', fs.readdirSync(path.join(h.root, 'vk-live')).find((f) => /\.json$/.test(f))); } catch (e) { return ''; } };

(async () => {
  if (PART !== '2') {
  H.section('命令怎么拆、快照怎么瘦身、选择器怎么转');
  {
    const p = lib.parse(['fill', 'e5', '张', '三', '+', 'click', 'e9', '+', 'open', 'C:/Program Files/Git/orders']); H.ok('+ 隔开；忘了加引号的接回去；Git Bash 换掉的路径换回来', JSON.stringify(p.steps) === JSON.stringify([{ act: 'fill', args: ['e5', '张 三'] }, { act: 'click', args: ['e9'] }, { act: 'open', args: ['/orders'] }]), p);
    H.ok('不认识的动作、少参数：说清', /不认识的动作：点/.test(lib.parse(['点', 'e1']).error) && /少写了参数/.test(lib.parse(['fill', 'e1']).error));
    const rows = '- table [ref=e1]:\n  - rowgroup [ref=e2]:\n' + Array.from({ length: 40 }, (_, i) => '    - row [ref=e' + (100 + i) + ']:\n      - cell "' + i + '" [ref=e' + (200 + i) + ']\n      - cell [ref=e' + (300 + i) + ']:\n        - button "删除" [ref=e' + (400 + i) + ']').join('\n'); const s = V.slim(rows);
    H.ok('表格一行数据一行字，按钮带编号；长的截断，说还有几行', s[1] === '  - row [ref=e100]: 0 | ‹button "删除" e400›' && /还有 25 行/.test(s[s.length - 1]) && V.slim(rows, true).length === 41, s.slice(0, 3));
    H.ok('没名字的包裹层去掉，里面的往外提', JSON.stringify(V.slim('- generic [ref=e1]:\n  - generic [ref=e2]:\n    - button "保存" [ref=e3]')) === '["- button \\"保存\\" [ref=e3]"]');
    const d = V.changes(['- dialog "新建" [ref=e1]:', '  - button "取消" [ref=e2]', '- text: 共 6 单'], ['- text: 共 7 单']); H.ok('弹窗关了只说这一块', JSON.stringify(d.gone) === '["- 没了：dialog \\"新建\\"","- 没了：text: 共 6 单"]' && d.added.length === 1, d);
    H.ok('Git Bash 换掉的别的写法：填的、查的也换回来；没有这个文件的 B:/ 是 /b/；真有的本地文件照文件打开', (() => { const q = (...a) => lib.parse(a).steps[0].args; return q('fill', 'e1', 'C:/Program Files/Git/orders')[1] === '/orders' && q('expect', 'C:/Program Files/Git/api/login')[0] === '/api/login' && q('open', 'B:/index.html')[0] === '/b/index.html' && /^file:\/\/\/.*login\.json$/.test(q('open', path.join(proj, '.vibe', 'login.json').replace(/\\/g, '/'))[0]) && q('fill', 'e1', 'D:/data/Git/x')[1] === 'D:/data/Git/x'; })());
    const f1 = V.changes(['- textbox "客户" [ref=e1]', '- row [ref=e2]: 1 | 张三 | 启用'], ['- textbox "客户" [ref=e1]: 王五', '- row [ref=e2]: 1 | 张三 | 停用', '- alert: 好了']); H.ok('还在的控件、行换了值：标 ~，不说它没了', JSON.stringify(f1) === JSON.stringify({ added: ['~ - textbox "客户" [ref=e1]: 王五', '~ - row [ref=e2]: 1 | 张三 | 停用', '+ - alert: 好了'], gone: [] }), f1);
    H.ok('表格行里下拉框的当前值看得到；密码框的值换掉', V.slim('- row [ref=e1]:\n  - cell "甲" [ref=e2]\n  - cell [ref=e3]:\n    - combobox "状态" [ref=e4]:\n      - option "启用"\n      - option "停用" [selected]')[0] === '- row [ref=e1]: 甲 | ‹combobox "状态": 停用 e4›' && V.slim('- textbox "密码" [ref=e5]:\n  - /placeholder: 请输入\n  - text: ab1', false, new Set(['ab1']))[0] === '- textbox "密码" [ref=e5]: ***');
    H.ok('口令按字面换、地址和报错里的按写法换；和账号一样的短口令不把正文改花', V.hide('x S3cret-9 y ?password=abc&n=1 {"pwd":"q1w2"} 用户 admin1，password=无，token: 说明', new Set(['S3cret-9', 'admin1']), new Set(['admin1'])) === 'x *** y ?password=***&n=1 {"pwd":"***"} 用户 admin1，password=无，token: 说明');
    H.ok('同名的按钮分得出哪个在 iframe 里；没字的那一项不拿横线充数', V.places('- button "编辑" [ref=e1]\n- iframe [ref=e2]:\n  - generic [ref=f1e1]:\n    - text: "-"\n    - button "编辑" [ref=f1e2]', '编辑').join() === 'e1,f1e2（iframe 里）', V.places('- button "编辑" [ref=e1]\n- iframe [ref=e2]:\n  - generic [ref=f1e1]:\n    - text: "-"\n    - button "编辑" [ref=f1e2]', '编辑'));
    const list = Array.from({ length: 30 }, (_, i) => '  - listitem [ref=e' + (i * 2 + 10) + ']:\n    - text: 条目' + i + '\n    - button "编辑" [ref=e' + (i * 2 + 11) + ']').join('\n'); H.ok('同名按钮说得出是哪一项的；找一项带上它的按钮', V.places('- list [ref=e1]:\n' + list, '编辑')[3] === 'e17（条目3）' && V.find('- list [ref=e1]:\n' + list, '条目7').join() === '条目7 ‹button "编辑" e25›', [V.places('- list [ref=e1]:\n' + list, '编辑')[3], V.find('- list [ref=e1]:\n' + list, '条目7')]);
    H.ok('提示存进场景：不要标题那行、单号', V.steadyToast(['提示', '订单已创建：NO-20261']) === '订单已创建' && V.steadyToast(['成功']) === '成功');
    H.ok('语义写法转成场景的选择器：某一行里的按钮', JSON.stringify(V.toScenario("getByRole('row', { name: '1 张三 删除' }).getByRole('button')")) === '{"within":{"role":"row","name":"1 张三 删除"},"role":"button"}' && V.toScenario("locator('#x')") === null);
  }
  }
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r)); await new Promise((r) => cfgServer.listen(CFG, '127.0.0.1', r)); H.write(path.join(h.kit, 'state', 'config-page.json'), JSON.stringify({ port: CFG }));
  let r;
  try {
    if (PART !== '2') {
    H.section('没开窗口、登录、口令不外露');
    { let r = await live('open', BASE + '/login', '--hide'); H.ok('开关默认关：不做，说照场景文件跑、怎么打开，没起窗口', r.code === 2 && /默认关着/.test(r.out) && /场景文件/.test(r.out) && /vk-config/.test(r.out) && !recFile().endsWith('.json'), r); H.setConfig(h, { liveBrowser: true }); }
    { const r = await live('click', '保存'); H.ok('没开过：说清先 open', r.code === 2 && /浏览器窗口没开着/.test(r.out), r); H.ok('close 没开着的：不算错', (await live('close')).code === 0); }
    r = await live('open', BASE + '/login', '--hide'); H.ok('open：列出页面上的控件和编号', r.code === 0 && /textbox "用户名" \[ref=e\d+\]/.test(r.out) && /button "登录" \[ref=e\d+\]/.test(r.out), r.out);
    r = await live('fill', '用户名', '{{login.admin.user}}', '+', 'fill', '密码', '{{login.admin.password}}', '+', 'click', '登录'); H.ok('一条命令三步：登录进列表，说了请求和地址', r.code === 0 && /POST \/api\/login → 200/.test(r.out) && r.out.includes(BASE + '/list') && /row \[ref=\w+\]: 1 \| 张三 \| ‹button "删除" \w+›/.test(r.out), r.out);
    H.ok('口令真填进去了、不在输出里', posts.some((x) => x.includes('S3cret-9')) && !r.out.includes('S3cret-9'), posts);

    H.section('组件库画的控件、一闪而过的提示');
    posts.length = 0; r = await live('fill', '客户名称', '王五', '+', 'select', '产品', '鼠标', '+', 'check', '加急', '+', 'select', '状态', '已审批', '+', 'click', '保存', '+', 'expect', '订单已创建');
    H.ok('被自己盖着的下拉框、藏起来的开关、原生下拉都点得到', posts.some((x) => x === 'POST /api/orders ["王五","鼠标",true]'), [posts, r.out]);
    H.ok('0.35 秒就没了的提示记住了，expect 也认；请求和表格的变化都有', r.code === 0 && /提示（[^）]*）：订单已创建：NO-/.test(r.out) && /POST \/api\/orders → 200/.test(r.out) && /[+~] .*王五/.test(r.out) && /PAGE_LIVE \{"ok":true,"checks":1\}/.test(r.out), r.out);
    r = await live('expect', '不存在的字', '+', 'click', '保存'); H.ok('expect 没过：退出码 1，后面的不做', r.code === 1 && /没有"不存在的字"/.test(r.out) && /后面 1 步没做/.test(r.out) && posts.length === 1 && /PAGE_LIVE \{"ok":false/.test(r.out) === false, r.out);
    r = await live('read', '客户名称', '+', 'expect-not', '不存在的字'); H.ok('read 读值；expect-not', r.code === 0 && /客户名称 = "王五"/.test(r.out), r.out);

    H.section('确认框、重名、点不了的说清原因');
    r = await live('click', '删除'); H.ok('重名的不猜，把候选列出来', r.code === 1 && /叫"删除"的有 3 个，写编号：\w+（1 张三）、\w+（2 李四）/.test(r.out), r.out); const ref = (/1 \| 张三 \| ‹button "删除" (\w+)›/.exec((await live('find', '张三')).out) || [])[1];
    r = await live('click', ref, '+', 'expect', '已删除'); H.ok('弹确认框：停下来等回答，后面的不做', r.code === 1 && /页面弹了确认框："确定删除 1 吗？"/.test(r.out) && /后面 1 步没做/.test(r.out) && !posts.some((x) => /^DELETE/.test(x)), r.out);
    r = await live('click', '保存'); H.ok('没回答就做别的：叫它先回答', r.code === 1 && /先 dialog accept/.test(r.out), r.out); r = await live('dialog', 'accept', '+', 'expect', '已删除'); H.ok('确定以后删掉了、提示记住了', r.code === 0 && posts.some((x) => x.startsWith('DELETE /api/orders/1')) && /已删除/.test(r.out), r.out);
    r = await live('click', '审批'); H.ok('灰着的：说灰着', r.code === 1 && /灰着/.test(r.out), r.out); r = await live('click', '打开弹窗', '+', 'click', '保存'); H.ok('被弹窗挡着：说是哪个弹窗', r.code === 1 && /被弹窗"提示"挡着/.test(r.out), r.out); await live('click', '知道了');
    r = await live('click', '检查库存'); H.ok('alert 自己关掉，话记下来', r.code === 0 && /（浏览器弹框）库存不足/.test(r.out), r.out); r = await live('click', '出错'); H.ok('页面抛错：交回来', /console 报错 1 条：页面抛错：炸了/.test(r.out), r.out);

    H.section('iframe、上传、新标签页、截图、配置页');
    r = await live('click', (/button "框里的按钮" \[ref=(f\d+e\d+)\]/.exec((await live('snap')).out) || [])[1] || 'e0'); H.ok('iframe 里的按钮点得到', r.code === 0 && /点过了/.test(r.out), r.out); r = await live('upload', '附件', 'a.txt'); H.ok('上传文件', r.code === 0 && /选了 a\.txt/.test(r.out), r.out);
    r = await live('save', '下单并删除'); const f = path.join(proj, '.vibe/scenarios/下单并删除.json'); const text = H.read(f); H.ok('存成场景：口令是引用、没有现编的提示号码', r.code === 0 && text.includes('{{login.admin.password}}') && !text.includes('S3cret-9') && /"waitText": "订单已创建"/.test(text) && /"onDialog": "accept"/.test(text) && /"within"/.test(text), text);
    r = await live('click', '新窗口'); H.ok('开了新标签页：切过去、说清', r.code === 0 && /开了新标签页/.test(r.out) && /另一页/.test(r.out), r.out); r = await live('tab', '1', '+', 'shot'); const png = (/截图：(.+?\.png)/.exec(r.out) || [])[1]; H.ok('切回来、截图存成文件', r.code === 0 && fs.existsSync(png || '') && png.includes(path.join('.vibe', 'out', 'live')), r.out);
    const rp = await node([path.join(PAGE, 'scenario-run.js'), f, '--base', BASE]); const bad = rp.out.split('\n').filter((l) => /^\s*×/.test(l)); H.ok('存下来的场景用 scenario-run.js 重放：只有"出错"那个按钮的 console 报错不过', bad.length === 1 && /expectNoConsoleErrors/.test(bad[0]), rp.out.slice(-1800));

    }
    if (PART !== '1') {
    H.section('复审查出来的'); H.setConfig(h, { liveBrowser: true }); await live('open', BASE + '/other', '--hide');
    r = await live('open', '/hard', '+', 'click', '头一次', '+', 'expect', '保存成功', '+', 'click', '再一次', '+', 'expect', '保存成功'); H.ok('上一步留下的提示不算这一步的', r.code === 1 && /✗ expect 保存成功：没有"保存成功".*前面那一步的/.test(r.out) && /保存失败：重复/.test(r.out), r.out);
    r = await live('click', '晚报错', '+', 'expect-not', '扣款失败'); H.ok('1.2 秒后才出来的坏消息：expect-not 查得到', r.code === 1 && /✗ expect-not/.test(r.out), r.out); r = await live('click', '闪报错', '+', 'expect-not', '闪过失败'); H.ok('只闪了一下的坏消息：expect-not 也查得到', r.code === 1 && /刚才提示过"闪过失败"/.test(r.out), r.out);
    r = await live('click', '校验', '+', 'click', '换样式'); H.ok('还挂着的校验提示只报一次', (r.out.match(/名称不能为空/g) || []).length <= 2 && !/名称不能为空 ｜/.test(r.out), r.out); const again = await live('click', '换样式'); H.ok('下一步不再当新提示报', !/提示（/.test(again.out), again.out);
    r = await live('click', '改固定的字'); H.ok('类名认不出、固定在屏幕上的提示也记', /提示（[^）]*）：固定区域保存成功/.test(r.out), r.out);
    r = await live('fill', '里层名称', '赵六', '+', 'click', '里层保存', '+', 'expect', '里层已保存', '+', 'gone', '里层加载'); H.ok('iframe 套 iframe：按名字找得到、查得到、等得到', r.code === 0 && /PAGE_LIVE \{"ok":true/.test(r.out), r.out);
    r = await live('fill', '口令', 'Zq8-private', '+', 'click', '显示口令', '+', 'click', '泄露'); const o2 = r.out + (await live('snap')).out + (await live('find', '你输入的是')).out + (await live('read', '口令')).out; H.ok('口令：显示出来的、打进 console 的、拼进地址的、页面正文里的都换掉', !o2.includes('Zq8-private') && /password=\*\*\*/.test(o2) && /你输入的是\*\*\*/.test(o2), o2);
    r = await live('fill', 'rich1', '正文内容', '+', 'expect', '正文内容'); H.ok('没名字的富文本框：rich1', r.code === 0, r.out);
    r = await live('click', '改名', '+', 'expect', 'x'); H.ok('要输入的框说怎么答', /dialog accept <文字>/.test(r.out), r.out); r = await live('dialog', 'accept', '钱七', '+', 'expect', '名字=钱七', '+', 'click', '延迟删', '+', 'wait', '1300'); H.ok('过一会儿才弹的框：报出来', /弹了确认框："延迟确认？"/.test(r.out), r.out); r = await live('dialog', 'dismiss', '+', 'expect', '没删'); H.ok('取消了', r.code === 0, r.out);
    r = await live('click', '开了自己关', '+', 'wait', '700', '+', 'expect', '授权完成'); H.ok('新窗口自己关了：说现在看的是原来的页面', r.code === 0 && /自己关了/.test(r.out) && !/现在看的是它/.test(r.out), r.out);
    await live('open', '/n'); r = await live('click', '保存A', '+', 'click', '别的', '+', 'expect-not', '一直挂着'); H.ok('N1 还看得见的字：expect-not 不能说没有', r.code === 1 && /✗ expect-not 一直挂着/.test(r.out), r.out);
    r = await live('click', '提交订单'); H.ok('N2 按钮上盖着写了别的字的一层：不点，说被什么挡着', r.code === 1 && /被别的东西挡着.*清空全部/.test(r.out) && !/清空了/.test(r.out), r.out); r = await live('check', '同意'); H.ok('N7 勾选框被别的按钮盖住：说被什么挡着', r.code === 1 && /被别的东西挡着.*盖着的/.test(r.out), r.out);
    r = await live('click', '展开侧栏', '+', 'click', '别的', '+', 'expect', '侧栏里的字'); H.ok('N3 固定在屏幕上常驻的一块：后面照样查得到', r.code === 0, r.out); r = await live('click', '别的', '+', 'expect', '保存成功后返回'); H.ok('N4 点之前就有的字：说一声', r.code === 0 && /最近这一步之前就有/.test(r.out), r.out);
    r = await live('click', '易提示'); H.ok('N8 里外两层的一条提示只报一遍', /提示（[^）]*）：提示 易保存成功\n/.test(r.out + '\n') && !/ ｜ /.test(r.out), r.out);
    r = await live('open', '/nothing'); H.ok('打开的地址返回 404：算没成', r.code === 1 && /返回 404/.test(r.out), r.out);
    r = await live('save', '难的'); const f2 = path.join(proj, '.vibe/scenarios/难的.json'); const hard = JSON.parse(H.read(f2)).steps; H.ok('存场景：404 的没存、说了；prompt 的字、迟到的框各在自己那一步前面；查没有的也存了', /没存进去的：打开失败的 \/nothing/.test(r.out) && !JSON.stringify(hard).includes('/nothing') && hard.some((s, i) => s.onDialog === 'accept' && s.text === '钱七' && JSON.stringify(hard[i + 1]).includes('改名')) && hard.some((s, i) => s.onDialog === 'dismiss' && JSON.stringify(hard[i + 1]).includes('延迟删')) && hard.some((s) => Array.isArray(s.frame) && s.frame.length === 2), JSON.stringify(hard));
    // 用户自己在窗口里点：页面这一头认真的鼠标（工具那一头不忙的时候才报），密码框不说内容
    { const b = require(path.join(H.SRC, 'kit', 'page', 'browser.js')); const got = []; const { browser } = await b.launchBrowser(); const c = await browser.newContext(); await c.exposeBinding('__vkHand', (s, x) => { got.push(x); }); await c.exposeBinding('__vkToast', () => {}); await c.addInitScript(V.watchPage); const p = await c.newPage(); await p.goto(BASE + '/hard'); await p.mouse.click(...(await p.getByRole('button', { name: '校验' }).boundingBox().then((x) => [x.x + 5, x.y + 5]))); await p.getByLabel('口令').click(); await p.evaluate(() => document.querySelector('button').click()); await new Promise((x) => setTimeout(x, 200)); await browser.close(); H.ok('用户自己点的认得出（页面脚本触发的不算）', got.join() === '校验,密码框', got); }
    // 干净地重走一个用例，重放要全过
    r = await live('restart', '+', 'open', BASE + '/login'); H.ok('restart：登录状态和记录都清了', r.code === 0 && /清掉了/.test(r.out), r.out);
    r = await live('open', '/hard', '+', 'fill', '里层名称', '赵六', '+', 'click', '里层保存', '+', 'expect', '里层已保存', '+', 'click', '头一次', '+', 'expect', '保存成功', '+', 'expect-not', '保存失败', '+', 'click', '新页', '+', 'click', '页内按钮', '+', 'expect', '页内点过', '+', 'tab', '1'); H.ok('重走：iframe、提示、查没有、新标签页', r.code === 0, r.out);
    await live('click', '延迟删', '+', 'wait', '1300'); await live('dialog', 'accept', '+', 'expect', '真删了'); r = await live('save', '重走'); const rp2 = await node([path.join(PAGE, 'scenario-run.js'), path.join(proj, '.vibe/scenarios/重走.json'), '--base', BASE]); H.ok('存下来重放：嵌套 iframe、标签页、迟到的框全过', r.code === 0 && rp2.code === 0, rp2.out.slice(-2500) + H.read(path.join(proj, '.vibe/scenarios/重走.json')));
    r = await live('open', 'http://127.0.0.1:' + CFG + '/'); H.ok('配置页不许打开', r.code === 1 && /配置页/.test(r.out), r.out); hits.length = 0;
    r = await live('open', '/hard', '+', 'click', '去配置', '+', 'click', '关掉检查'); H.ok('点链接跳到配置页：拦下，后面不做', r.code === 1 && /配置页/.test(r.out) && /后面 1 步没做/.test(r.out), r.out); r = await live('open', '/hard', '+', 'click', '框里配置'); r = await live('click', '新开配置'); H.ok('嵌进 iframe、新开标签页的配置页：一个请求也没到', hits.length === 0, [hits, r.out]);
    r = await live('open', 'file:///' + path.join(h.kit, 'config.json').replace(/\\/g, '/')); H.ok('套件自己的文件不许当页面打开', r.code === 1 && /套件自己的文件/.test(r.out) && !/liveBrowser/.test(r.out), r.out); await live('tab', '1', '+', 'open', BASE + '/hard'); r = await live('upload', '附件', path.join(h.kit, 'config.json')); H.ok('也不许当附件传', r.code === 1 && /套件自己的文件/.test(r.out), r.out);
    { const t0 = Date.now(); r = await live('click', '卡死'); const r3 = await live('open', BASE + '/other'); H.ok('页面死循环：30 秒内说清，换一页接着能用', r.code === 1 && /卡死了/.test(r.out) && Date.now() - t0 < 45000 && r3.code === 0 && /另一页/.test(r3.out), [Date.now() - t0, r.out, r3.out]); }
    { const slow = live('wait', '不会出来的'); await new Promise((x) => setTimeout(x, 1200)); const t0 = Date.now(); r = await live('close'); H.ok('前一条还在等的时候也关得掉', r.code === 0 && Date.now() - t0 < 5000, r.out); await slow; for (let i = 0; i < 40 && recFile().endsWith('.json'); i++) await new Promise((x) => setTimeout(x, 100)); }
    { const two = await Promise.all([live('open', BASE + '/other', '--hide'), live('open', BASE + '/other', '--hide')]); const n = fs.readdirSync(path.join(h.root, 'vk-live')).filter((x) => /\.lock$/.test(x)).length; H.ok('两条 open 同时来：都做成，锁不留', two.every((x) => x.code === 0) && n === 0, two); }

    }
    if (PART !== '2') {
    H.section('关窗口、进程不留'); if (PART) await live('open', BASE + '/other', '--hide');
    const rec = JSON.parse(H.read(recFile())); r = await live('close'); H.ok('close：关了', r.code === 0 && /关了窗口/.test(r.out)); let alive = true; for (let i = 0; i < 40 && alive; i++) { try { process.kill(rec.pid, 0); await new Promise((x) => setTimeout(x, 100)); } catch (e) { alive = false; } } H.ok('看管进程跟着退了，记录也删了', !alive && !recFile().endsWith('.json'), [alive, recFile()]);
    r = await live('open', BASE + '/other', '--hide'); const rec2 = JSON.parse(H.read(recFile())); process.kill(rec2.pid); await new Promise((x) => setTimeout(x, 400)); r = await live('snap'); H.ok('窗口没了再操作：说清，不自己重开', r.code === 2 && /浏览器窗口没开着/.test(r.out) && /先问一句/.test(r.out), r.out);
    }
  } finally { await live('close'); server.close(); cfgServer.close(); }

  if (PART !== '2') {
  H.section('接进钩子：先说自测才跑、只有查过的算验证');
    const F = require(path.join(h.kit, 'lib', 'flow-policy.js')); const I = require(path.join(h.kit, 'lib', 'intent.js')); const E = require(path.join(h.kit, 'lib', 'evidence.js')); const cmd = 'node "$HOME/.claude/vibe-kit/page/live.js" ';
    H.ok('open、click 算自测，close、save 不算', F.testCommand(cmd + 'open http://127.0.0.1:1/') && F.testCommand(cmd + 'click e1') && !F.testCommand(cmd + 'close') && !F.testCommand(cmd + 'save a'));
    const skill = () => H.hook(h, 'guard-ask', { session_id: 's-live2', cwd: proj, hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'vk-see-page' }, transcript_path: H.transcript(path.join(h.root, 'live2.jsonl'), [H.tr.user('打开浏览器测一下')]) }); const typed = () => H.hook(h, 'task-anchor', { session_id: 's-live3', cwd: proj, hook_event_name: 'UserPromptSubmit', prompt: '/vk-see-page 看订单页', transcript_path: H.transcript(path.join(h.root, 'live3.jsonl'), []) });
    const on = [skill(), typed()].map(H.reasonOf); H.setConfig(h, { liveBrowser: false }); const off = [skill(), typed()].map(H.reasonOf); H.ok('开关开着：模型调技能、用户自己敲，都告诉它用 live.md；关着不说', on.every((x) => /live\.md/.test(x)) && off.every((x) => !/live\.md/.test(x || '')), [on, off]);
    for (const s of ['打开浏览器测一下', '用浏览器点一遍', '在浏览器里操作一下', '开着浏览器跑一遍下单']) H.ok('"' + s + '"：算说了自测', I.explicit(s, 'test') === true); for (const s of ['浏览器兼容性有问题', '不要打开浏览器测', '在浏览器里显示乱码了']) H.ok('"' + s + '"：不算', I.explicit(s, 'test') === false);
    const S = require(path.join(h.kit, 'lib', 'session.js')); const rows = () => (S.readState('evidence').rows || []).length; let n = 0;
    const ran = (stdout) => { const id = 'ev' + (++n); const j = { session_id: 's-live', cwd: proj, tool_name: 'Bash', tool_use_id: id, tool_input: { command: cmd + 'expect 保存成功' }, tool_response: { stdout, stderr: '', interrupted: false }, hook_event_name: 'PostToolUse', transcript_path: H.transcript(path.join(h.root, 'live.jsonl'), [H.tr.user('打开浏览器测一下')]) }; H.hook(h, 'after-tool', j); return rows(); };
    H.ok('没有 expect 的：不记验证证据', ran('✓ 点了 保存') === 0); H.ok('expect 过了：记成页面验证', ran('✓ 页面上有"保存成功"\nPAGE_LIVE {"ok":true,"checks":1}') === 1 && (S.readState('evidence').rows[0] || {}).kind === 'page', S.readState('evidence').rows);
  }
  H.done('开着浏览器一步步操作');
})().catch((e) => { console.log('[X] 测试脚本出错：' + (e && e.stack)); process.exit(1); });
