'use strict';
/*
 * 套件自带的 Node：官方的 Windows 64 位压缩包（2026-12-28）。36 MB，不进 GitHub 仓库；仓库里只有 vibe-kit/kit/node/node.json 记版本和校验值。
 * 打包（dev/pack.js）时用这里下载好的那份，按 sha256 核对后放进安装包。
 *   node dev/fetch-node.js           照 node.json 下载；已经有、校验值对的不再下
 *   node dev/fetch-node.js 24.25.0   换版本：到 nodejs.org 查这一版的校验值，改写 node.json，再下载。换版本的规矩见 docs/release.md
 * 放在 dev/.cache/node/（git 不管）。一直用官方原样的包，不自己重新压：字节不变，同事的电脑换套件版本时不用再下一遍。
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const SPEC = path.join(__dirname, '..', 'vibe-kit', 'kit', 'node', 'node.json');
const CACHE = path.join(__dirname, '.cache', 'node');
const readSpec = () => JSON.parse(fs.readFileSync(SPEC, 'utf8'));
const sha = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch (e) { return ''; } };
/** 下载好、校验值对的那份的路径；没有返回 '' */
function cached() { const s = readSpec(); const f = path.join(CACHE, s.file); return sha(f) === s.sha256 ? f : ''; }
function get(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (r) => {
      if (r.statusCode !== 200) { r.resume(); return reject(new Error(url + ' 返回 ' + r.statusCode)); }
      const all = []; r.on('data', (c) => all.push(c)); r.on('end', () => resolve(Buffer.concat(all))); r.on('error', reject);
    }).on('error', reject);
  });
}
async function main(version) {
  if (version) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('版本号写成 24.25.0 这样');
    const name = 'node-v' + version + '-win-x64'; const base = 'https://nodejs.org/dist/v' + version + '/';
    const sums = String(await get(base + 'SHASUMS256.txt')).split('\n').map((l) => l.trim().split(/\s+/));
    const of = (n) => { const l = sums.find((x) => x[1] === n); if (!l) throw new Error('官方的校验值里没有 ' + n); return l[0]; };
    fs.writeFileSync(SPEC, JSON.stringify({ version, file: name + '.zip', sha256: of(name + '.zip'), exe: name + '/node.exe', exeSha256: of('win-x64/node.exe'), source: base + name + '.zip' }, null, 2) + '\n');
    console.log('node.json 换成 ' + version);
  }
  const have = cached(); if (have) { console.log('已经有了：' + have); return; }
  const s = readSpec(); console.log('下载 ' + s.source); const buf = await get(s.source); const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== s.sha256) throw new Error('下载下来的校验值对不上：要 ' + s.sha256 + '，是 ' + got);
  fs.mkdirSync(CACHE, { recursive: true }); const f = path.join(CACHE, s.file); fs.writeFileSync(f, buf); console.log('下好了：' + f + '，' + (buf.length / 1048576).toFixed(1) + ' MB');
}
module.exports = { cached, readSpec, CACHE };
if (require.main === module) main(process.argv[2]).catch((e) => { console.log('  [X] ' + e.message); process.exitCode = 1; });
