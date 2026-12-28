'use strict';
/*
 * 探测：网关迟迟不回（内网的网关把整段回复攒完才返回），Claude Code 等多久、断了以后怎么重发；请求里带哪几个认证头。
 * 环境变量照内网装机手册写在 settings.json 的 env 里（ANTHROPIC_BASE_URL、ANTHROPIC_AUTH_TOKEN、关掉非必要流量和统计），不是命令行环境。
 * 第一个主请求拖够秒数才回，后面的马上回。
 * 用法：node dev/probes/cc-gateway-wait.js <版本号 | claude.exe> <late | early | headers> [拖多少秒，默认 400] [KEY=VALUE …]
 *   late     拖的时候什么都不发（连响应头都没有）：网关攒完整段再返回就是这样
 *   early    响应头马上发、正文拖着不发
 *   headers  不拖，只看认证头
 *   KEY=VALUE  加进 settings.json 的 env，例：CLAUDE_STREAM_IDLE_TIMEOUT_MS=900000。写成 KEY= 的是去掉这一项
 */
const fs = require('fs');
const path = require('path');
const { H, exeOf, brief, reply, fakeGateway, claudeEnv, runFor } = require('./common');

const EXE = exeOf(process.argv[2]);
const MODE = String(process.argv[3] || 'headers');
const HOLD = MODE === 'headers' ? 0 : Number(process.argv[4]) || 400;
const EXTRA = process.argv.slice(4).filter((a) => /^[A-Za-z_]+=/.test(a)).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]);

(async () => {
  const h = H.freshHome('pgw');
  const proj = H.makeRepo(path.join(h.root, 'w', 'proj'), { 'README.md': '# x\n' });
  const t0 = Date.now(); const sec = (t) => ((t - t0) / 1000).toFixed(1) + 's';
  const reqs = [];
  const gw = await fakeGateway((body, res, req) => {
    const r = { at: Date.now(), stream: !!body.stream, model: body.model, tools: (body.tools || []).length, auth: brief(req.headers.authorization || '（没有）', 30), key: brief(req.headers['x-api-key'] || '（没有）', 30) };
    reqs.push(r);
    res.on('close', () => { if (!res.writableEnded) r.cut = Date.now(); });
    const send = () => { if (r.cut) return; r.sent = Date.now(); if (res.headersSent) { const chunks = []; const fake = { writeHead: () => {}, write: (s) => chunks.push(s), end: () => { res.end(chunks.join('')); } }; return reply(body, fake, { type: 'text', text: '回完了' }, 'end_turn'); } return reply(body, res, { type: 'text', text: '回完了' }, 'end_turn'); };
    if (reqs.length > 1 || !HOLD) return send();
    if (MODE === 'early') { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }); res.flushHeaders(); }
    setTimeout(send, HOLD * 1000);
    return undefined;
  });
  const env = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + gw.port, ANTHROPIC_AUTH_TOKEN: 'probe-token', DISABLE_UPDATES: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' };
  for (const [k, v] of EXTRA) { if (v === '') delete env[k]; else env[k] = v.replace(/\\n/g, '\n'); }
  H.write(path.join(h.cfg, 'settings.json'), JSON.stringify({ env, permissions: { disableAutoMode: 'disable' } }, null, 2));
  const penv = claudeEnv(h, gw.port, {}); delete penv.ANTHROPIC_BASE_URL; delete penv.ANTHROPIC_AUTH_TOKEN;
  console.log('===== ' + EXE + '；' + (HOLD ? (MODE === 'late' ? '响应头也拖着' : '响应头先发、正文拖着') + '，第一个请求拖 ' + HOLD + ' 秒' : '只看认证头') + '；另设 ' + (EXTRA.map((x) => x.join('=')).join(' ') || '（无）') + ' =====');
  const r = await runFor(EXE, ['-p', '说一句话', '--output-format', 'json'], { cwd: proj, env: penv }, HOLD + 420);
  let j = null; try { j = JSON.parse(r.out.trim().split(/\r?\n/).filter(Boolean).pop()); } catch (e) { /* 下面照原文打 */ }
  reqs.forEach((q, i) => console.log('  请求 ' + (i + 1) + '：' + sec(q.at) + (q.stream ? ' 流式' : ' 不走流式') + ' 工具 ' + q.tools + ' 模型 ' + q.model + '；authorization=' + q.auth + ' x-api-key=' + q.key + '；' + (q.cut ? '等了 ' + ((q.cut - q.at) / 1000).toFixed(1) + ' 秒，Claude Code 断开' : q.sent ? '等了 ' + ((q.sent - q.at) / 1000).toFixed(1) + ' 秒，拿到回复' : '没有结果')));
  console.log('结果：' + sec(Date.now()) + (r.killed ? ' 到时间被结束' : ' 退出码 ' + r.code) + '；' + (j ? 'is_error=' + j.is_error + ' ' + brief(j.result, 200) : brief(r.out + r.err, 300)));
  gw.close();
  H.cleanup();
  process.exit(0);
})().catch((e) => { console.log('出错：' + ((e && e.stack) || e)); H.cleanup(); process.exit(2); });
