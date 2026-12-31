'use strict';
/*
 * Claude Code 自带的"自动记忆"关没关：settings.json 的 env 里 CLAUDE_CODE_DISABLE_AUTO_MEMORY 这一项归谁管。
 * 安装器（install.js 的 applyAutoMemory）和配置页（ui/kit-api.js）共用这里的判断。
 *
 * 规矩（仓库主人 2026-12-31 定的，问题表第 100 条）：套件只在你改配置页那个开关的时候动它。
 *   第一次装、在配置页改成"关掉"    加上 =1，记成自己加的
 *   在配置页改成"不管它"            是自己加的就去掉，你自己写的不动
 *   别的时候（更新、重装、保存别的开关）  不加也不删
 *   你在 settings.json 里手动删了     不再加，配置页的开关跟着变成"不管它"
 * 以前只看开关：开关是"关掉"、settings.json 里没有就补上，手动删了的每次更新、每保存一次配置页都补回来。
 *
 * 靠安装清单 installed.json 认是谁动的：env 里有这一项 = 套件加的、还没收回；autoMemoryWant = 上次照哪个选项办的（off / on）。
 */
const fs = require('fs');
const path = require('path');

const ENV = 'CLAUDE_CODE_DISABLE_AUTO_MEMORY';
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isMode = (x) => x === 'off' || x === 'on';

/** 上次照哪个选项办的。老版本没记 autoMemoryWant，清单里有它加的那一项就是"关掉"；都没有返回 '' */
function last(man) {
  if (isObj(man.env) && man.env[ENV] !== undefined) return 'off';
  return isMode(man.autoMemoryWant) ? man.autoMemoryWant : '';
}
/** 开关现在选的是哪个。config.json 读不懂、没写这一项的照上次的，都没有就是默认的"关掉" */
function want(cfg, man) { return isMode(cfg.autoMemory) ? cfg.autoMemory : last(man) || 'off'; }
/** 上次照"关掉"办过，开关没再改，settings.json 里却没有这一项了：是你手动删的 */
function dropped(env, cfg, man) { return want(cfg, man) === 'off' && last(man) === 'off' && env[ENV] === undefined; }

/** 读一个 JSON 对象：没有这个文件、是空的返回 {}，读不懂返回 null */
function readObj(file) {
  let t;
  try { t = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? {} : null; }
  try { const v = t.trim() ? JSON.parse(t.replace(/^\uFEFF/, '')) : {}; return isObj(v) ? v : null; } catch (e) { return null; }
}
/** 配置页用：这台电脑上是不是手动删了、安装器还没来得及把开关改过来。哪个文件读不懂都当没删 */
function droppedIn(kitDir) {
  const s = readObj(path.join(path.dirname(path.resolve(kitDir)), 'settings.json'));
  const cfg = readObj(path.join(kitDir, 'config.json'));
  const man = readObj(path.join(kitDir, 'installed.json'));
  return !!(s && cfg && man) && dropped(isObj(s.env) ? s.env : {}, cfg, man);
}

module.exports = { ENV, want, dropped, droppedIn };
