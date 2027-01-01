'use strict';
/*
 * 改写一条命令里"命令开头"的某个程序名（2026-12-28 从 openspec.js 抽出来，自带的 OpenSpec 和自带的 Node 共用）。
 * 命令开头 = 整条开头，没加引号的 && || ; | ( { 换行、$( 之后；前面的环境变量赋值（FOO=1）、包装命令（timeout 60、env、time、nohup、nice、
 * then / do / else / if 这类流程词、PowerShell 的 & 调用符、$x = 赋值）跳过；反引号里、双引号里 $( ) 包着的也是命令。别的引号里的不动（echo "a; openspec x"）；bash -c / -lc、sh -c、cmd /c、powershell / pwsh -Command
 * 后面那一截是命令，照样认，替换进引号里时按外层引号转义（外层是哪个 shell 就用哪个的规则）。
 *
 * rewrite(command, ps, pick, opts)：在每个命令开头问一次 pick({ s, at, word, name, ps, quote, wordAt, skipSpaces })，
 *   要换就返回 { len: 从 at 起换掉几个字符, text: 换成什么 }，不换返回 null。没有要换的返回 null。
 *   带 heredoc、here-string 的，正文里的不是命令：默认整条不动；opts.heredoc 为真时把正文挡住，只看外面的
 *   （工具的输入常用 heredoc 给：node …/review.js submit <<'EOF'）。
 */
function rewrite(command, ps, pick, opts) {
  const c = String(command || ''); const docs = []; let text = c;
  if (/<<-?\s*['"]?\w+/.test(c) || /@'|@"/.test(c)) {
    if (!(opts && opts.heredoc) || c.includes('\u0000')) return null;
    const hide = (body) => { docs.push(body); return '\u0000' + (docs.length - 1) + '\u0000'; };
    text = text.replace(/(<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\2[^\n]*\n)([\s\S]*?)(\n[ \t]*\3[ \t]*(?=\r?\n|$|\)))/g, (m, a, q, tag, body, b) => a + hide(body) + b)
      .replace(/(@(['"])[ \t]*\r?\n)([\s\S]*?)(\r?\n\2@)/g, (m, a, q, body, b) => a + hide(body) + b);
    if (!docs.length) return null;
  }
  const out = rewriteSpan(text, !!ps, pick, '', !!ps).replace(/\u0000(\d+)\u0000/g, (m, i) => docs[Number(i)]);
  return out === c ? null : out;
}
// quote：这一截是放在什么引号里的（''、'"'、"'"）；outerPs：那个引号是不是 PowerShell 的。决定替换文字怎么转义
function rewriteSpan(s, ps, pick, quote, outerPs) {
  const edits = []; // { at, len, text }
  let i = 0;
  let start = true; // 现在是不是命令开头
  let tick = false; // 在不在一对反引号里（Bash）
  const n = s.length;
  const isSpace = (ch) => ch === ' ' || ch === '\t';
  const word = (at) => { let j = at; while (j < n && !/[\s;&|(){}'"`<>]/.test(s[j])) j++; return s.slice(at, j); };
  const skipSpaces = (at) => { while (at < n && isSpace(s[at])) at++; return at; };
  const escapeFor = (text) => {
    if (quote === '"') return outerPs ? text.replace(/"/g, '`"') : text.replace(/(["\\$`])/g, '\\$1');
    if (quote === "'") return outerPs ? text.replace(/'/g, "''") : text.replace(/'/g, "'\\''");
    return text;
  };
  // $( 之后 at 起到配对的 ) 的位置，引号、嵌套都算；配不上返回 -1
  const closeOf = (at) => {
    let d = 1;
    for (let k = at; k < n; k++) {
      const c = s[k];
      if (c === '\\') { k++; continue; }
      if (c === "'") { k = s.indexOf("'", k + 1); if (k < 0) return -1; continue; }
      if (c === '"') { k = endOfDq(k) - 1; continue; }
      if (c === '(') d++; else if (c === ')' && --d === 0) return k;
    }
    return -1;
  };
  // 双引号 at 到它结束之后的位置。Bash 的 "$( … )" 里面的引号是另一层
  const endOfDq = (at) => {
    let k = at + 1;
    while (k < n && s[k] !== '"') {
      if ((!ps && s[k] === '\\') || (ps && s[k] === '`')) { k += 2; continue; }
      if (!ps && s[k] === '$' && s[k + 1] === '(') { const e = closeOf(k + 2); if (e > 0) { k = e + 1; continue; } }
      k++;
    }
    return k + 1;
  };
  // 从命令开头 at 看：跳过前缀，问 pick 要不要换；认 bash -c 这类包着命令的
  const atCommand = (at) => {
    let j = skipSpaces(at);
    for (let guard = 0; guard < 6; guard++) {
      const w = word(j);
      if (!w) {
        if (ps && s[j] === '&' && s[j + 1] !== '&') { j = skipSpaces(j + 1); continue; } // PowerShell 的 & 调用符
        return;
      }
      if (ps && /^\$[\w:]+$/.test(w)) { const k = skipSpaces(j + w.length); if (s[k] !== '=' || s[k + 1] === '=') return; j = skipSpaces(k + 1); continue; } // PowerShell 的 $x = 命令
      if (!ps && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { // FOO=1 openspec（值带引号的跳过整个引号）
        let k = j + w.length;
        if (s[k] === '"') k = endOfDq(k); else if (s[k] === "'") { k = s.indexOf("'", k + 1) + 1 || n; }
        j = skipSpaces(k); continue;
      }
      const lw = w.toLowerCase().replace(/\.(exe|cmd|ps1)$/, '');
      if (['env', 'time', 'nohup', 'nice', 'command', 'exec'].includes(lw) || (!ps && /^(?:if|then|elif|else|while|until|do|!)$/.test(w))) { j = skipSpaces(j + w.length); continue; }
      if (lw === 'timeout') { // timeout 60 openspec、timeout -s KILL 60 openspec
        let k = skipSpaces(j + w.length);
        for (let t = 0; t < 4; t++) { const a = word(k); if (/^-/.test(a)) { k = skipSpaces(k + a.length); const b = word(k); if (/^[A-Z]+$|^\d/.test(b)) k = skipSpaces(k + b.length); continue; } if (/^\d+(\.\d+)?[smhd]?$/.test(a)) { k = skipSpaces(k + a.length); } break; }
        j = k; continue;
      }
      const hit = pick({ s, at: j, word: w, name: lw, ps, quote, wordAt: word, skipSpaces });
      if (hit) { edits.push({ at: j, len: hit.len, text: escapeFor(hit.text) }); return; }
      // 包着命令的：后面那一截是命令
      const k = skipSpaces(j + w.length);
      if (!ps && /^(bash|sh|zsh)$/.test(lw) || ps && /^(bash|sh)$/.test(lw)) {
        const f = word(k); if (/^-[a-z]*c[a-z]*$/.test(f)) inner(skipSpaces(k + f.length));
        return;
      }
      if (lw === 'cmd') { const f = word(k); if (/^\/[ck]$/i.test(f)) { const at2 = skipSpaces(k + f.length); if (s[at2] === '"') inner(at2); else wrapped.push(at2); } return; }
      if (/^(powershell|pwsh)$/.test(lw)) {
        let k2 = k; for (let t = 0; t < 6; t++) { const f = word(k2); if (!/^-/.test(f)) break; k2 = skipSpaces(k2 + f.length); if (/^-(c|command)$/i.test(f)) { inner(k2, true); return; } }
        return;
      }
      return;
    }
  };
  const wrapped = []; // cmd /c 后面没加引号的：照命令开头看
  // 引号里的一截当命令看（bash -c "..."、powershell -Command "..."）
  const inner = (at, innerPs) => {
    const q = s[at];
    if (q !== '"' && q !== "'") { wrapped.push(at); return; }
    let k = at + 1;
    while (k < n && s[k] !== q) { if (q === '"' && !ps && s[k] === '\\') k++; if (q === '"' && ps && s[k] === '`') k++; if (q === "'" && ps && s[k] === "'" && s[k + 1] === "'") k++; k++; }
    const body = s.slice(at + 1, k);
    const done = rewriteSpan(body, innerPs === undefined ? ps : innerPs, pick, q, ps);
    if (done !== body) edits.push({ at: at + 1, len: body.length, text: done });
  };
  while (i < n) {
    const ch = s[i];
    if (start) { start = false; atCommand(i); }
    if (ch === "'") { // 单引号里没有转义（PowerShell 的 '' 是一个 '）
      i++; while (i < n && !(s[i] === "'" && !(ps && s[i + 1] === "'"))) { if (ps && s[i] === "'" && s[i + 1] === "'") i++; i++; } i++; continue;
    }
    if (ch === '"') {
      const e = endOfDq(i);
      // 双引号里的 $( … )：里面是命令，按没有外层引号的写法替换。已经在别的引号里的（bash -c "…"）转义绕不清，不动
      if (!ps && !quote) for (let k = i + 1; k < e - 1; k++) {
        if (s[k] === '\\') { k++; continue; }
        if (s[k] !== '$' || s[k + 1] !== '(') continue;
        const c = closeOf(k + 2); if (c < 0) break;
        const body = s.slice(k + 2, c); const done = rewriteSpan(body, ps, pick, '', ps); if (done !== body) edits.push({ at: k + 2, len: body.length, text: done });
        k = c;
      }
      i = e; continue;
    }
    if (!ps && ch === '`') { tick = !tick; i++; if (tick) start = true; continue; }
    if ((!ps && ch === '\\') || (ps && ch === '`')) { i += 2; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(s[i - 1]))) { while (i < n && s[i] !== '\n') i++; continue; } // 注释
    if (ch === '&' && s[i + 1] === '&' || ch === '|' && s[i + 1] === '|') { i += 2; start = true; continue; }
    if (ch === ';' || ch === '|' || ch === '\n' || ch === '(' || ch === '{') { i++; start = true; continue; }
    if (!ps && ch === '$' && s[i + 1] === '(') { i += 2; start = true; continue; }
    i++;
  }
  for (const at of wrapped) atCommand(at);
  // 从后往前替换，位置不乱；同一处只换一次
  const seen = new Set();
  let out = s;
  for (const e of edits.sort((a, b) => b.at - a.at)) { if (seen.has(e.at)) continue; seen.add(e.at); out = out.slice(0, e.at) + e.text + out.slice(e.at + e.len); }
  return out;
}

module.exports = { rewrite };
