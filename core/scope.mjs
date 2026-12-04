// scope —— 写用例之前的研究：这次代码改动要覆盖什么（代码清单 + 调用关系清单），用例声明自己覆盖哪几项，评审时对账。
//
// 为什么要有：谁都可以让 AI「对这个 MR 写测试用例」，写得好不好，第一关是「该测的有没有漏」。
// 漏写的东西审查审不出来（审查只能审写出来的），所以要在写之前由工具把要覆盖的范围机械列全，AI 逐项认领，评审时按账核对。
//
// 工具层不调模型、不认业务词：
//   · 代码清单 = diff 的每个改动块落在哪个函数 / 方法里（按各语言定义行的形状切，不认得的语言按文件算一项）；
//   · 调用关系清单 = 每个改了的函数名在被测仓里被谁引用（git grep 整词），按路径形状分生产 / 测试 / 工具；
//   · 拿到 MR 的代码（拉分支、取 diff）是宿主 agent 的事，这里只收两个 commit 或一份 patch。
// 存储都在项目数据目录（代码知识是业务知识，不进 acceptkit）：
//   state/scope/<需求>.json            这个需求的研究结论（清单、跳过项及理由）
//   state/scope-cache/<仓>/sym/<blob>.json   一个文件版本的函数切分，按 git blob 复用（同一份文件跨 MR 不重算）
//   state/scope-cache/<仓>/refs/<commit>.json 某个版本上「名字 → 引用处」，同一版本跨需求复用，不每次全仓跑
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, basename, extname } from 'node:path';

const git = (cwd, args, max = 256) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: max * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
};
/**
 * git 仓（含 worktree）里，当前分支相对主干改了什么：不用人回答「有没有代码改动」。
 * 主干从常见名字里挑离当前提交最近的那个（分叉点之后的提交数最少）—— 从 develop 拉的分支不会被算成相对 master 的几千个提交
 */
const BASE_CANDIDATES = ['origin/develop', 'origin/main', 'origin/master', 'develop', 'main', 'master'];
export function detectChange(path) {
  const t = args => (git(path, args) || '').trim();
  const head = t(['rev-parse', 'HEAD']); if (!head) return null;
  const branch = t(['rev-parse', '--abbrev-ref', 'HEAD']);
  const originHead = t(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  let best = null;
  for (const ref of [...new Set([originHead, ...BASE_CANDIDATES].filter(Boolean))]) {
    if (!t(['rev-parse', '--verify', '--quiet', ref])) continue;
    const mb = t(['merge-base', 'HEAD', ref]); if (!mb) continue;
    const ahead = +t(['rev-list', '--count', `${mb}..HEAD`]) || 0;
    if (!best || ahead < best.ahead) best = { ref, base: mb, ahead };
  }
  if (!best) return { branch, head, base: null, base_ref: null, ahead: 0, files: 0 };
  const files = (git(path, ['diff', '--name-only', best.base, head]) || '').split('\n').filter(Boolean).length;
  const dirty = (git(path, ['status', '--porcelain', '-uno']) || '').split('\n').filter(Boolean).length;
  return { branch, head, base: best.base, base_ref: best.ref, ahead: best.ahead, files, dirty };
}
/** 评审单记下的代码改动 → scope 命令的参数（每个仓自己的一段） */
export const codeArgs = code => (code?.repos || []).filter(r => r.files).map(r => ` --range ${r.name}=${r.base}..${r.head} --repo ${r.name}=${r.path}`).join('') || (code?.range ? ` --range ${code.range}` : '');

const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, JSON.stringify(v, null, 1) + '\n'); };

export const TEST_PATH = /(^|\/)(tests?|androidTest|unitTest|__tests__|spec|testing)(\/|$)|Tests?\.(kt|java|swift|m|mm|ts|js|py|go|cpp)$|_test\.\w+$/i;
export const TOOL_PATH = /(debug|diag|devtool|tool|panel|mock|demo|sample|example|playground|console|inspector)/i;
// 构建 / CI / 配置 / 文档：不是被测代码，它们的名字不拿去全仓找调用方（实测一次下线改动的 CI 配置词进了查询，主仓一批查 58 分钟没完）
export const BUILD_PATH = /(^|\/)(infra|\.github|\.gitlab|\.circleci|ci|scripts?|fastlane)\/|(^|\/)(Podfile|Gemfile|Fastfile|Makefile|Dangerfile)(\.lock)?$|\.(ya?ml|json|lock|podspec|gradle|toml|md|txt|plist|xcconfig|pbxproj|cfg|ini|rb|sh)$/i;
export const pathKind = p => TEST_PATH.test(p) ? 'test' : BUILD_PATH.test(p) ? 'build' : TOOL_PATH.test(p) ? 'tool' : 'prod';

// 各语言「定义行」的形状：[正则, 名字在第几组, 是不是容器（类 / 模块）]。只认形状，不认业务词
const DEFS = {
  objc: [[/^\s*@(?:implementation|interface|protocol)\s+([A-Za-z_]\w*)/, 1, true], [/^\s*[-+]\s*\([^)]*\)\s*([A-Za-z_]\w*)/, 1, false],
    [/^(?:static\s+|inline\s+|extern\s+)*[A-Za-z_][\w\s\*<>,]*?\b([A-Za-z_]\w*)\s*\([^;{]*\)\s*\{?\s*$/, 1, false]],
  swift: [[/^\s*(?:(?:public|private|internal|fileprivate|open|final|@\w+)\s+)*(?:class|struct|enum|protocol|extension|actor)\s+([A-Za-z_]\w*)/, 1, true],
    [/^\s*(?:(?:public|private|internal|fileprivate|open|final|override|static|class|mutating|@\w+(?:\([^)]*\))?)\s+)*func\s+([A-Za-z_]\w*)/, 1, false],
    [/^\s*(?:(?:public|private|internal|fileprivate|override|convenience|required)\s+)*init[?!]?\s*\(/, 0, false]],
  kotlin: [[/^\s*(?:(?:public|private|internal|protected|open|abstract|sealed|data|enum|inner|annotation)\s+)*(?:class|object|interface)\s+([A-Za-z_]\w*)/, 1, true],
    [/^\s*(?:(?:public|private|internal|protected|open|override|suspend|inline|operator|infix|tailrec|abstract|final|@\w+)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*\(/, 1, false]],
  java: [[/^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*(?:class|interface|enum|record)\s+([A-Za-z_]\w*)/, 1, true],
    [/^\s*(?:(?:public|private|protected|static|final|synchronized|native|abstract|default)\s+)+[\w<>\[\],.?\s]+?\s+([a-zA-Z_]\w*)\s*\([^;]*$/, 1, false]],
  js: [[/^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/, 1, true],
    [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, 1, false],
    [/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/, 1, false],
    [/^\s+(?:static\s+|async\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{\s*$/, 1, false]],
  py: [[/^\s*class\s+([A-Za-z_]\w*)/, 1, true], [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, 1, false]],
  go: [[/^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)/, 1, true], [/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, 1, false]],
  cpp: [[/^\s*(?:class|struct|namespace)\s+([A-Za-z_]\w*)\s*[:{]?/, 1, true],
    [/^[A-Za-z_][\w:\*&<>,\s]*?\b((?:\w+::)*~?\w+)\s*\([^;]*\)\s*(?:const)?\s*(?:override)?\s*\{?\s*$/, 1, false]],
};
const LANG = { '.m': 'objc', '.mm': 'objc', '.h': 'objc', '.swift': 'swift', '.kt': 'kotlin', '.kts': 'kotlin', '.java': 'java',
  '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.ts': 'js', '.tsx': 'js', '.jsx': 'js', '.py': 'py', '.go': 'go',
  '.c': 'cpp', '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp' };
export const langOf = f => LANG[extname(f).toLowerCase()] || null;
// 控制流关键字长得像函数调用，不能当定义
const NOT_NAME = new Set(['if', 'for', 'while', 'switch', 'return', 'catch', 'sizeof', 'else', 'do', 'case', 'defer', 'guard', 'when', 'try', 'new', 'delete', 'super', 'self', 'this']);

/** 一个文件按定义行切成若干段：[{ name, container, start, end, isContainer }] */
export function symbolsOf(text, lang) {
  const defs = DEFS[lang]; if (!defs) return [];
  const lines = text.split('\n'), out = [];
  let container = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(\/\/|\*|#(?!pragma)|\/\*)/.test(l)) continue;
    for (const [re, g, isC] of defs) {
      const m = re.exec(l); if (!m) continue;
      const name = g === 0 ? 'init' : m[g];
      if (!name || NOT_NAME.has(name)) continue;
      if (isC) container = name;
      out.push({ name, container: isC ? null : container, start: i + 1, isContainer: isC });
      break;
    }
  }
  // 一段到下一个非容器定义之前；容器段到下一个容器之前（只在没有更细的段时兜底）
  const fns = out.filter(s => !s.isContainer), cons = out.filter(s => s.isContainer);
  // 段的边界：下一个定义、ObjC 的 @end；声明（头文件里以 ; 结尾的方法 / 函数原型）只占它自己那几行，
  // 不然它后面的常量声明、下一个协议头都会并进来（实测一个方法声明吞了 22 行常量声明）
  const ends = lines.map((l, i) => /^\s*@end\b/.test(l) ? i + 1 : 0).filter(Boolean);
  const bound = (start, nextStart) => Math.min(nextStart - 1, ...ends.filter(e => e > start).map(e => e - 1), lines.length);
  fns.forEach((s, i) => {
    s.end = bound(s.start, fns[i + 1]?.start || lines.length + 1);
    for (let j = s.start - 1; j < Math.min(s.end, s.start + 8); j++) { const t = lines[j].replace(/\/\/.*$/, '').trim(); if (t.endsWith('{')) break; if (t.endsWith(';')) { s.end = j + 1; s.decl = true; break; } }
  });
  cons.forEach((s, i) => { s.end = lang === 'objc' ? Math.min((ends.find(e => e > s.start) || lines.length + 1), (cons[i + 1]?.start || lines.length + 1) - 1) : (cons[i + 1]?.start || lines.length + 1) - 1; });
  return out;
}

/** 某一行落在哪一段里：最内层的函数；没有就容器；都没有 = 文件顶层 */
export function enclosing(syms, line) {
  const f = syms.filter(s => !s.isContainer && s.start <= line && line <= s.end).sort((a, b) => b.start - a.start)[0];
  if (f) return f;
  return syms.filter(s => s.isContainer && s.start <= line && line <= s.end).sort((a, b) => b.start - a.start)[0] || null;
}

/** 一份 unified diff（-U0）→ [{ file, oldFile, hunks: [{ oldStart, oldLen, newStart, newLen, added, removed }] }] */
export function parseDiff(text) {
  const files = []; let cur = null, h = null;
  for (const l of String(text || '').split('\n')) {
    let m;
    if (l.startsWith('diff --git ')) { cur = { file: null, oldFile: null, hunks: [] }; files.push(cur); h = null; continue; }
    if (!cur) continue;
    if ((m = /^--- (?:a\/)?(.+)$/.exec(l))) { cur.oldFile = m[1] === '/dev/null' ? null : m[1]; continue; }
    if ((m = /^\+\+\+ (?:b\/)?(.+)$/.exec(l))) { cur.file = m[1] === '/dev/null' ? null : m[1]; continue; }
    if ((m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l))) {
      h = { oldStart: +m[1], oldLen: m[2] === undefined ? 1 : +m[2], newStart: +m[3], newLen: m[4] === undefined ? 1 : +m[4], added: 0, removed: 0, plus: [], minus: [] };
      cur.hunks.push(h); continue;
    }
    if (h && l.startsWith('+') && !l.startsWith('+++')) { h.added++; h.plus.push({ n: h.newStart + h.plus.length, t: l.slice(1) }); }
    else if (h && l.startsWith('-') && !l.startsWith('---')) { h.removed++; h.minus.push(l.slice(1)); }
  }
  return files.filter(f => f.file || f.oldFile);
}

const cacheDir = (root, repo) => join(root, 'state', 'scope-cache', repo);
// 切分规则改了要换版本号：缓存按 blob 存，规则一变旧切分就不对了
const SYM_VER = 'v3';
/** 文件某个版本的切分，按 blob 缓存 */
// 一个版本的「文件 → blob」只取一次（git ls-tree），切分在进程内也记住：调用方成千上万处，逐个问 git 太慢
const TREES = new Map(), SYMS = new Map();
function blobOf(path, rev, file) {
  const k = `${path}@${rev}`;
  if (!TREES.has(k)) { const m = new Map(); for (const l of (git(path, ['ls-tree', '-r', rev]) || '').split('\n')) { const x = /^\d+ blob (\w+)\t(.+)$/.exec(l); if (x) m.set(x[2], x[1]); } TREES.set(k, m); }
  return TREES.get(k).get(file) || '';
}
function symbolsAt(root, repo, path, rev, file) {
  const lang = langOf(file); if (!lang) return { lang: null, syms: [] };
  const blob = blobOf(path, rev, file); if (!blob) return { lang, syms: [] };
  if (SYMS.has(blob)) return { lang, syms: SYMS.get(blob), cached: true };
  const f = join(cacheDir(root, repo), 'sym', `${SYM_VER}-${blob}.json`);
  const hit = readJson(f); if (hit) { SYMS.set(blob, hit); return { lang, syms: hit, cached: true }; }
  const text = git(path, ['cat-file', '-p', blob]); if (text === null) return { lang, syms: [] };
  const syms = symbolsOf(text, lang); writeJson(f, syms); SYMS.set(blob, syms); return { lang, syms };
}

// 名字太短 / 太泛的不查调用方：全仓都是，查出来是噪声
const TOO_COMMON = /^(valueOf|toJSON|fromJSON|isEqual|init|main|load|run|start|stop|get|set|add|remove|update|reset|value|values|name|data|type|description|dealloc|copy|count|close|open|apply|invoke|call|execute|handle|build|create|make|test|setup|setUp|tearDown|viewDidLoad|onCreate|toString|equals|hashCode|default|shared|instance)$/;
// 工作区停在这个提交上、代码文件没有未提交的改动：可以直接读文件，不用 git 逐个取
const worktreeAt = (path, commit) => (git(path, ['rev-parse', 'HEAD']) || '').trim() === commit && !(git(path, ['status', '--porcelain', '-uno']) || '').trim();
/** 某版本上某些名字被谁引用（git grep 整词），按 commit 缓存，跨需求复用 */
function refsAt(root, repo, path, rev, names, { per = 30, paths = null, timeoutMs = 600_000, log = () => {} } = {}) {
  const commit = (git(path, ['rev-parse', rev]) || '').trim();
  // v2：只查代码文件（v1 全仓查，含文档 / 配置里的同名字），换口径不复用旧缓存
  const f = join(cacheDir(root, repo), 'refs', `${commit}-v2${paths?.length ? '-' + createHash('sha256').update(paths.join('\n')).digest('hex').slice(0, 8) : ''}.json`);
  const cache = readJson(f, {}); const out = {}, truncated = [], totals = {}, files = {}, all = {};
  // 没缓存的名字成批查：一次 git grep 带几百个 -e，再按行里出现了哪个名字分回去。
  // 一个名字一次 grep 在大仓里要几秒，一次删上万行的改动有几千个名字，逐个查要跑一个多小时（实测）
  const todo = names.filter(n => !Object.hasOwn(cache, n) || !cache[n]?.hits), unfinished = [];
  // 只在代码文件里找（资源、文档、构建配置里的同名字不是调用方），给了 --refs-path 再收窄；每批有超时，超时的名字记「未查完」，不卡死整条
  // 三方快照（.seer/releases、Pods、vendor）里的同名字不是这个仓的调用方（实测同名命中全在快照里）
  const spec = paths?.length ? paths : [...Object.keys(LANG).map(e => `*${e}`), ':(exclude).seer', ':(exclude)Pods', ':(exclude)Carthage', ':(exclude,glob)**/releases/**'];
  // 一次 grep 带多个 -e 是超线性的（实测 50 个 1 秒、300 个 31 秒）：每批 50 个
  // 名字多、且工作区就停在这个版本上：一次读遍代码文件、切词、和名字集合求交（实测主仓 17 万个代码文件约 4 分钟，名字再多也只读一遍）；
  // 多个 -e 的 git grep 在大仓上一批 50 个也要几分钟
  if (todo.length > 50 && worktreeAt(path, commit)) {
    const t0 = Date.now(); log(`  找调用方 ${repo}：读一遍工作区的代码文件，找 ${todo.length} 个名字…`);
    const want = new Set(todo.filter(n => /^\w+$/.test(n))), odd = todo.filter(n => !want.has(n)), acc = Object.fromEntries(todo.map(n => [n, []]));
    const list = (spawnSync('git', ['ls-files', '-z', '--', ...spec], { cwd: path, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 }).stdout || '').split('\0').filter(Boolean);
    let k = 0;
    for (const file of list) {
      if (++k % 20000 === 0) log(`  已读 ${k}/${list.length} 个文件（${Math.round((Date.now() - t0) / 1000)} 秒）`);
      if (Date.now() - t0 > timeoutMs * 4) { log('  读文件超时，剩下的文件没读'); break; }
      let text; try { text = readFileSync(join(path, file), 'utf8'); } catch { continue; }
      if (text.length > 4_000_000) continue;
      const lines = text.split('\n');
      for (let ln = 0; ln < lines.length; ln++) { const L = lines[ln]; const seen = new Set();
        for (const w of L.match(/\w+/g) || []) if (want.has(w) && !seen.has(w)) { seen.add(w); if (acc[w].length < 400) acc[w].push({ file, line: ln + 1, text: L.trim().slice(0, 160) }); }
        for (const n of odd) { const j = L.indexOf(n); if (j >= 0 && !/\w/.test(L[j - 1] || '') && !/\w/.test(L[j + n.length] || '') && acc[n].length < 400) acc[n].push({ file, line: ln + 1, text: L.trim().slice(0, 160) }); } }
    }
    for (const n of todo) cache[n] = { total: acc[n].length, hits: acc[n] };
    writeJson(f, cache); log(`  读完 ${list.length} 个文件，${Math.round((Date.now() - t0) / 1000)} 秒`);
    todo.length = 0;
  }
  const B = 50, nb = Math.ceil(todo.length / B);
  for (let i = 0; i < todo.length; i += B) {
    const batch = todo.slice(i, i + B), word = new Set(batch.filter(n => /^\w+$/.test(n))), odd = batch.filter(n => !word.has(n));
    const acc = Object.fromEntries(batch.map(n => [n, []]));
    const t0 = Date.now(), k = i / B + 1; log(`  找调用方 ${repo}：第 ${k}/${nb} 批（${batch.length} 个名字）…`);
    const g = spawnSync('git', ['grep', '-n', '-w', '-I', '-F', ...batch.flatMap(n => ['-e', n]), commit, '--', ...spec], { cwd: path, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024, timeout: timeoutMs });
    if (g.error || (g.status !== 0 && g.status !== 1)) { unfinished.push(...batch); log(`  第 ${k}/${nb} 批超时或出错（${Math.round((Date.now() - t0) / 1000)} 秒），这批名字记「未查完」`); continue; }
    const r = g.stdout || ''; log(`  第 ${k}/${nb} 批完成，${Math.round((Date.now() - t0) / 1000)} 秒`);
    for (const l of r.split('\n')) { const m = /^[^:]+:([^:]+):(\d+):(.*)$/.exec(l); if (!m) continue;
      const hit = { file: m[1], line: +m[2], text: m[3].trim().slice(0, 160) }, seen = new Set();
      for (const w of m[3].match(/\w+/g) || []) if (word.has(w) && !seen.has(w)) { seen.add(w); acc[w].push(hit); }
      // 带点的名字（配置 key、类名路径）不按 \w 切：逐个看是不是整段出现
      for (const n of odd) { const k = m[3].indexOf(n); if (k >= 0 && !/\w/.test(m[3][k - 1] || '') && !/\w/.test(m[3][k + n.length] || '')) acc[n].push(hit); } }
    for (const n of batch) cache[n] = { total: acc[n].length, hits: acc[n].slice(0, 400) };
    writeJson(f, cache);
  }
  for (const n of names) {
    if (!cache[n]) { out[n] = []; totals[n] = 0; files[n] = new Set(); all[n] = []; continue; }
    out[n] = cache[n].hits.slice(0, per); totals[n] = cache[n].total; files[n] = new Set(cache[n].hits.map(h => h.file)); all[n] = cache[n].hits;
    if (cache[n].total > per) truncated.push(`${n}：共 ${cache[n].total} 处引用，只列前 ${per} 处`);
  }
  return { refs: out, truncated, totals, files, all, unfinished };
}

// 值得追的标识符：驼峰 / 下划线连起来、8 个字符以上（太短的全仓都是）
const IDENT = /\b(?=[A-Za-z_]*[A-Z_])(?=[A-Za-z0-9_]*[a-z])[A-Za-z_][A-Za-z0-9_]{7,}\b/g, QUOTED = /@?"([A-Za-z_][A-Za-z0-9_.]{5,})"/g;
const keyOf = it => `${it.repo}:${it.file}#${it.symbol}`;
// ---- 删段的运行期链路：从存活调用方往上按符号展开到入口 ----
// 删段（gone 整段删 / cut 删一段函数留着）要验的是留下来的调用链跑起来稳不稳：不崩、调用正常返回或回调、下游仍收到。
// 这些在端上永远看得见，所以有存活生产调用方的删段不许 skip，只能认领到真实触发它的用例（入口 → 链路 → 被删处）。
export const CHAIN_CHANGES = new Set(['gone', 'cut']);
export const STABILITY_CRITERIA = ['不崩（进程、页面都在）', '调用正常返回或回调（每条路径的 completion 都回来，没有挂住）', '下游仍收到（删掉那段后面的消费者照常拿到数据 / 信号 / 请求）'];
const SRC_COMMENT = /^\s*(\/\/|\/\*|\*|#\s*(import|include)\b|@import\b|import\s)/;
/** 这一项现在还活着的生产调用方：整段删的看旧版本里仍存活的调用函数；删段函数看新版本里的引用处 */
// 只认按它自己的名字（或所属类名）找到的调用方：改动行里顺带的常量 / 成员名（anchors）撞上的不是调用它的人
// （12-01 实测一个协议方法报 77 个「存活调用方」，展开全是 contextInfo 这类成员名撞上的无关类）。
// 调用方自己也在这次被整段删掉的，不是「存活」调用方（删掉的声明不能算调用自己的人）。
// 宏（NS_ENUM 这类全大写）不是函数，不当调用方。
const MACRO = /^[A-Z][A-Z0-9_]*$/;
// 整文件删除没有方法名：调用方是按文件里的类型名（类、协议）找到的，这些算；小写的成员名（contextInfo、rules）不算
const TYPE_NAME = /^[A-Z][A-Za-z0-9]{5,}$/;
export function liveCallers(scope, item) {
  const own = item.symbol?.includes('.') ? item.symbol.split('.')[0] : null;
  const goneHere = new Set((scope.items || []).filter(j => j.change === 'gone').map(j => `${j.file}#${j.symbol}`));
  return (scope.graph || []).filter(g => g.to === item.id && g.kind === 'prod' && g.caller && !/^（/.test(g.caller)
    && (!g.via || g.via === item.name || g.via === own || (!item.name && TYPE_NAME.test(g.via) && !MACRO.test(g.via)))
    && !MACRO.test(g.caller.split('.').pop()) && !goneHere.has(`${g.file}#${g.caller}`)
    && sameFamily(g.file, item.file)
    && (item.change === 'gone' ? g.rev === 'base' && g.alive : !g.rev || g.alive));
}
// 调用链只在同一类语言里走：App 里的 ObjC / Swift / C 互相调用，构建用的 Python / Shell 脚本不会在运行时调它（实测 strip_load.py 被当成 7 条链的入口）
const FAMILY = { objc: 'native', swift: 'native', cpp: 'native', kotlin: 'jvm', java: 'jvm', js: 'js', py: 'py', go: 'go' };
export const sameFamily = (a, b) => { const x = FAMILY[langOf(a)], y = FAMILY[langOf(b)]; return !x || !y || x === y; };
/** 要认领运行期链路的删段：生产代码、删段、有存活调用方 */
// 运行时 hook（swizzle 等）挂上去的函数，代码里没有人直接调它 —— 触发它的是被 hook 的原方法，照样要认领链路
export const chainItems = scope => (scope.items || []).filter(i => i.kind === 'prod' && CHAIN_CHANGES.has(i.change) && (i.hook || liveCallers(scope, i).length));
/** 函数在自己文件里被按 selector 引用（@selector / #selector / NSSelectorFromString）：运行时挂上去的入口。返回那一行，没有就 null */
export function hookLine(text, name) {
  if (!name || !/^\w+$/.test(name)) return null;
  const re = new RegExp('(@selector|#selector|NSSelectorFromString)\\s*\\(\\s*@?"?(\\w+\\.)?' + name + '\\b');
  const L = String(text || '').split('\n').find(l => re.test(l) && !SRC_COMMENT.test(l));
  return L ? L.trim().slice(0, 160) : null;
}

function expandUp(root, r, seeds, { depth = 3, per = 30, timeoutMs, log = () => {} } = {}) {
  const head = r.head || 'HEAD', parents = new Map(), label = new Map(), cut = [];
  const keyOf = (file, caller) => `${file}#${caller}`;
  let frontier = [];
  for (const g of seeds) { const k = keyOf(g.file, g.caller); if (!label.has(k)) { label.set(k, `${g.file.split('/').pop()}#${g.caller}`); frontier.push({ k, file: g.file, caller: g.caller }); } }
  // 在给定的几个文件里按整词找一个名字（只读被测版本的内容）
  const fileText = new Map();
  const inFiles = (set, m) => {
    const out = [], re = new RegExp('\\b' + m + '\\b');
    for (const file of [...(set || [])].slice(0, 200)) {
      if (!fileText.has(file)) fileText.set(file, git(r.path, ['show', `${head}:${file}`]) || '');
      fileText.get(file).split('\n').forEach((L, i) => { if (out.length < per && re.test(L)) out.push({ file, line: i + 1, text: L.trim().slice(0, 160) }); });
    }
    return out;
  };
  for (let lv = 1; lv <= depth && frontier.length; lv++) {
    const nameOf = n => n.caller.split('.').pop(), ownerOf = n => n.caller.includes('.') ? n.caller.split('.')[0] : null;
    const usable = frontier.filter(n => { const m = nameOf(n); return m.length >= 4 && (!TOO_COMMON.test(m) || ownerOf(n)); });
    // 通用方法名（start、setModel…）全仓有几十万处：不进全仓搜索，只搜它所属的类名，再到含这个类名的文件里找方法名。
    // 以前带着类名就整名放进 git grep，一层要跑几十分钟（12-01 实测 24 个名字一批 3 分钟还没完）
    const common = n => TOO_COMMON.test(nameOf(n)) || /^set[A-Z]\w{0,6}$/.test(nameOf(n));
    const names = [...new Set(usable.flatMap(n => common(n) ? [ownerOf(n)] : [nameOf(n), ownerOf(n)].filter(Boolean)))];
    if (names.length > 60) cut.push(`第 ${lv} 层 ${names.length} 个名字只查前 60 个`);
    const q = names.slice(0, 60);
    const { refs, totals, files, all } = refsAt(root, r.name, r.path, head, q, { per, timeoutMs, log });
    const next = [];
    for (const n of usable) {
      const m = nameOf(n), own = ownerOf(n), gen = common(n); if (!q.includes(gen ? own : m)) continue;
      if (!gen && totals[m] > per && !own) { cut.push(`${label.get(n.k)} 被引用 ${totals[m]} 处（名字太常见，只看前 ${per} 处）`); }
      const hits = gen ? inFiles(files[own], m) : own ? (all[m] || []).filter(h => files[own]?.has(h.file)).slice(0, per) : (refs[m] || []);
      for (const h of hits) {
        if (!langOf(h.file) || SRC_COMMENT.test(h.text) || pathKind(h.file) !== 'prod') continue;
        const sy = enclosing(symbolsAt(root, r.name, r.path, head, h.file).syms, h.line);
        if (!sy || sy.isContainer || MACRO.test(sy.name) || !sameFamily(h.file, n.file)) continue;
        const caller = sy.container && sy.container !== sy.name ? `${sy.container}.${sy.name}` : sy.name;
        if (caller === n.caller && h.file === n.file) continue;   // 定义本身 / 递归
        const pk = keyOf(h.file, caller);
        const ps = parents.get(n.k) || parents.set(n.k, []).get(n.k); if (!ps.includes(pk)) ps.push(pk);
        if (!label.has(pk)) { label.set(pk, `${h.file.split('/').pop()}#${caller}`); next.push({ k: pk, file: h.file, caller }); }
      }
    }
    if (lv === depth && next.length) cut.push(`到第 ${depth} 层还有 ${next.length} 个调用方没往上追（--depth 加大）`);
    frontier = next;
  }
  return { parents, label, cut, nodes: label.size };
}
function chainsFrom(seeds, up, depth) {
  const paths = []; let truncated = false;
  const walk = (k, acc) => {
    if (paths.length >= 8) { truncated = true; return; }
    const ps = up.parents.get(k) || [], line = [...acc, up.label.get(k)];
    if (!ps.length) { paths.push([...line, '（入口候选：再往上没有生产代码引用）']); return; }
    if (line.length > depth) { truncated = true; paths.push([...line, '…（层数到上限）']); return; }
    for (const p of ps) { if (acc.includes(up.label.get(p))) continue; walk(p, line); }
  };
  for (const g of seeds) walk(`${g.file}#${g.caller}`, []);
  return { paths, truncated };
}

// ---- 不测 / 五问的理由要站得住 ----
// 实测：skip 理由里自己写着「没有单测兜底」照样收下；五问 --ok 只要一句话，「五问全 ok」成了跳过理由
const NO_SAFETY = /(没有|无|缺少?|未)\s*(任何)?\s*(单测|单元测试|测试|UT|用例)\s*(兜底|覆盖)?|(没有|无)\s*兜底|no\s+(unit\s*)?tests?/i;
// 要的是「靠单测兜底」这层意思，不是理由里出现「单测」两个字（「单测流水线的环境脚本」是在说文件是什么）
const UT = String.raw`(?:单测|单元测试|unit\s*tests?|\bUT\b)`;
const CLAIMS_TEST = new RegExp(String.raw`(?:靠|由|有|用|被|已)[^，。；,;]{0,12}${UT}|${UT}[^，。；,;]{0,6}(?:覆盖|兜底|测到|测过|保障|守住|cover)|兜底|测试覆盖`, "i");
export function skipReasonProblem(why, test) {
  if (NO_SAFETY.test(why)) return '理由里自己写着没有测试兜底：这一项要有用例覆盖，不能跳过';
  if (CLAIMS_TEST.test(why) && !test) return '理由说靠单测兜底：用 --test <单测文件>:<行> 指给出来，工具核对文件在';
  return null;
}
/** 证据：<文件>:<行>（相对被测仓或项目目录，或绝对路径）或一个运行 id。返回问题，或 null */
export function evidenceProblem(root, scope, ev) {
  const e = String(ev || '').trim();
  if (!e) return '缺证据';
  if (existsSync(join(root, 'runs', e, 'result.json'))) return null;
  const m = /^(.+):(\d+)$/.exec(e); if (!m) return `${e} 既不是 <文件>:<行>，也不是这个项目里的运行 id`;
  const bases = ['', root, ...(scope?.repos || []).map(r => r.path), ...(scope?.also || []).map(r => r.path)].filter(x => x !== undefined);
  for (const b of bases) { const f = b ? join(b, m[1]) : m[1]; if (!b && !m[1].startsWith('/')) continue;
    if (existsSync(f)) { let n = 0; try { n = readFileSync(f, 'utf8').split('\n').length; } catch { return `${m[1]} 读不了`; } return +m[2] >= 1 && +m[2] <= n ? null : `${m[1]} 只有 ${n} 行`; } }
  return `${m[1]} 在被测仓和项目目录里都找不到`;
}

export const scopePath = (root, D) => join(root, 'state', 'scope', `${D}.json`);
export const loadScope = (root, D) => readJson(scopePath(root, D));

/**
 * 研究：repos = [{ name, path }]，每个仓给 range（base..head）或 patch 文本。
 * 返回并落盘研究结论；同一个 key 的条目沿用旧编号（重跑不把 owner 看过的编号打乱），跳过项保留。
 */
export function research(root, D, repos, { per = 30, by = null, also = [], refsPaths = null, noRefs = false, timeoutMs, depth = 3, log = () => {} } = {}) {
  const prev = loadScope(root, D) || {}, prevIds = new Map((prev.items || []).map(i => [i.key, i.id]));
  let next = Math.max(0, ...(prev.items || []).map(i => +String(i.id).slice(1) || 0)) + 1;
  const items = [], graph = [], notes = [], stats = { files: 0, hunks: 0, cachedFiles: 0 };
  for (const r of repos) {
    const diffText = r.patch ?? git(r.path, ['diff', '-U0', '--no-color', '--find-renames', r.base, r.head]);
    if (diffText === null) { notes.push(`${r.name}：取不到 ${r.base}..${r.head} 的 diff（commit 不在本地？）`); continue; }
    const head = r.head || 'HEAD';
    (r._mod = []);
    for (const fd of parseDiff(diffText)) {
      stats.files++;
      if (fd.file && fd.oldFile !== null && langOf(fd.file) && !BUILD_PATH.test(fd.file)) r._mod.push(fd.file);
      const file = fd.file || fd.oldFile, deleted = !fd.file;
      const { lang, syms, cached } = deleted ? { lang: langOf(file), syms: [] } : symbolsAt(root, r.name, r.path, head, file);
      if (cached) stats.cachedFiles++;
      const bySym = new Map();
      const put = (s, h, n, plus) => {
        const symbol = s ? (s.container && s.container !== s.name ? `${s.container}.${s.name}` : s.name) : (deleted ? '（整个文件删除）' : '（文件顶层）');
        const cur = bySym.get(symbol) || { repo: r.name, file, symbol, name: s?.name || null, lang, lines: s ? [s.start, s.end] : null, hunks: 0, added: 0, removed: 0, at: [], text: [] };
        if (!cur.seen?.has(h)) { (cur.seen ||= new Set()).add(h); cur.hunks++; cur.at.push(h.newLen ? `${h.newStart}-${h.newStart + h.newLen - 1}` : `${h.newStart}（删）`); }
        cur.added += n; cur.text.push(...plus);
        bySym.set(symbol, cur); return cur;
      };
      for (const h of fd.hunks) {
        stats.hunks++;
        if (deleted || !h.plus.length) { const s = deleted ? null : enclosing(syms, Math.max(1, h.newStart)); const c = put(s, h, 0, []); c.removed += h.removed; c.text.push(...h.minus.map(t => '-' + t)); continue; }
        // 加的行逐行归段：一个块跨好几个函数（整文件新增）就拆成好几项
        const groups = new Map();
        for (const pl of h.plus) { const s = enclosing(syms, pl.n); const k = s ? `${s.start}` : 'top'; (groups.get(k) || groups.set(k, { s, rows: [] }).get(k)).rows.push(pl.t); }
        let first = true;
        for (const { s, rows } of groups.values()) { const c = put(s, h, rows.length, rows); if (first) { c.removed += h.removed; c.text.push(...h.minus.map(t => '-' + t)); first = false; } }
      }
      for (const it of bySym.values()) {
        delete it.seen; it.key = keyOf(it); it.id = prevIds.get(it.key) || `K${next++}`; it.kind = pathKind(file);
        // 改动的形状：删了一段、函数还留着（cut）的，调用方照旧在调它 —— 要问的是留下来的那半条调用链还稳不稳，不只是「删掉的效果没了」
        it.change = deleted ? 'gone' : it.name && it.removed > 0 && it.added * 2 <= it.removed ? 'cut' : it.added && !it.removed ? 'add' : 'edit';
        // 锚点：改动行里出现的长标识符（常量名、类名、注册表里的名字）—— 顶层改动没有函数名可查，靠它们找谁在用
        const code = it.text.filter(t => !/^\s*[-]?\s*(\/\/|\/?\*|#\s*(import|include)\b)/.test(t)).map(t => t.replace(/\/\/.*$/, '')).join('\n');
        // 引号里的名字放前面（注册表里的类名、配置 key 常常只以字符串出现），再接代码里的长标识符
        it.anchors = [...new Set([...[...code.matchAll(QUOTED)].map(m => m[1]), ...(code.match(IDENT) || [])])].filter(a => !TOO_COMMON.test(a)).slice(0, 12);
        // 整文件删除：要找的是「被删代码定义的东西原来谁在调」，只取它定义的符号（函数、类），不取它提到的每个标识符（实测 1506 个名字里大多是系统类名，定义只有 205 个）
        if (deleted && r.base) { const bs = symbolsAt(root, r.name, r.path, r.base, file).syms; it.defs = [...new Set(bs.map(x => x.name).filter(n => n && n.length >= 4 && !TOO_COMMON.test(n)))]; it.anchors = it.defs.slice(0, 12); }
        it.text = it.text.slice(0, 40).map(t => t.slice(0, 200));
        items.push(it);
      }
    }
  }
  // 调用关系：改了的函数名、改动行里的名字，在被测仓（改动所在版本）和参考仓（宿主等，只查引用）里被谁引用
  const stem = f => basename(f).replace(/\.\w+$/, '');
  const ownerOf = i => i.symbol.includes('.') ? i.symbol.split('.')[0] : null;
  const COMMENT = /^\s*(\/\/|\/\*|\*|#\s*(import|include)\b|@import\b|import\s)/;
  for (const r of [...repos.map(x => ({ ...x, own: true })), ...also.map(x => ({ ...x, base: null, head: 'HEAD' }))]) {
    const head = r.head || 'HEAD';
    if (noRefs) { notes.push(`${r.name} 没找调用方（--no-refs）`); continue; }
    // 只拿被测代码（生产代码、能切函数的文件）的名字去找调用方；测试 / 工具 / 构建配置的改动不查，说出来
    const mine = (r.own ? items.filter(i => i.repo === r.name) : items).filter(i => i.kind === 'prod' && langOf(i.file) && i.change !== 'gone');
    // 被删的定义原来谁在调：只在改动文件的 base 版本里找（全仓的静态引用编译已经查过；留在改动文件里的引用就是删段切点），秒级
    const gone = r.own && r.base ? items.filter(i => i.repo === r.name && i.change === 'gone' && i.defs?.length) : [];
    if (gone.length && r._mod?.length) {
      const defNames = [...new Set(gone.flatMap(i => i.defs))];
      const g = refsAt(root, r.name, r.path, r.base, defNames, { per: 400, paths: r._mod, timeoutMs, log });
      const headSyms = f => symbolsAt(root, r.name, r.path, head, f).syms;
      for (const it of gone) for (const n of it.defs) for (const h of g.all[n] || []) {
        if (COMMENT.test(h.text) || stem(h.file) === stem(it.file)) continue;
        const s = enclosing(symbolsAt(root, r.name, r.path, r.base, h.file).syms, h.line);
        const caller = s ? (s.container && s.container !== s.name ? `${s.container}.${s.name}` : s.name) : '（文件顶层）';
        // 调用它的函数在新版本里还在：删段切点；同名容器在新版本还定义着的是自引用，不算
        const alive = !!s && headSyms(h.file).some(x => x.name === s.name && (x.container || '') === (s.container || ''));
        if (s && s.isContainer) continue;
        graph.push({ to: it.id, via: n, repo: r.name, file: h.file, line: h.line, caller, kind: pathKind(h.file), text: h.text, rev: 'base', alive });
      }
      const cutCallers = [...new Set(graph.filter(x => x.rev === 'base' && x.alive && x.kind === 'prod').map(x => `${x.file.split('/').pop()}#${x.caller}`))];
      // 原来调用被删定义、现在还活着的函数：它们本身也改了（不改编译不过），按删段过五问 —— 这正是「留下来的那半条调用链」
      for (const x of graph.filter(x => x.rev === 'base' && x.alive)) { const it = items.find(i => i.repo === r.name && i.file === x.file && i.symbol === x.caller);
        if (it && it.change !== 'cut') { it.change = 'cut'; it.cut_why = '原来调用了被删的定义'; } }
      // 动态引用：被删的类名在新版本里还以字符串出现（NSClassFromString、selector 字符串、plist / yaml 注册）—— 编译拦不住，运行时取不到类
      const classes = [...new Set(gone.flatMap(i => symbolsAt(root, r.name, r.path, r.base, i.file).syms.filter(x => x.isContainer).map(x => x.name)))].filter(n => n.length >= 6);
      if (classes.length && worktreeAt(r.path, (git(r.path, ['rev-parse', head]) || '').trim())) {
        // 类只是挪了目录 / 换了文件（新版本里还有它的定义）不算删：运行时取得到，字符串引用不是问题
        const t0 = Date.now(), want = new Set(classes), dyn = [], still = new Set();
        const DEF = /(?:@interface|@implementation|\bclass|\bstruct|\binterface|\bobject)\s+([A-Za-z_]\w{5,})/g;
        const list = (spawnSync('git', ['ls-files', '-z', '--', ':(exclude).seer', ':(exclude)Pods', ':(exclude)Carthage', ':(exclude,glob)**/releases/**'], { cwd: r.path, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 }).stdout || '').split('\0').filter(f => f && !/\.(png|jpe?g|gif|webp|pdf|zip|a|dylib|framework|car|mp4|ttf|otf)$/i.test(f));
        log(`  查被删类名的字符串引用：${classes.length} 个名字，${list.length} 个文件…`);
        for (const file of list) { let text; try { text = readFileSync(join(r.path, file), 'utf8'); } catch { continue; } if (text.length > 4_000_000) continue;
          if (langOf(file)) for (const m of text.matchAll(DEF)) if (want.has(m[1])) still.add(m[1]);
          if (!text.includes('"')) continue;
          const lines = text.split('\n'); for (let ln = 0; ln < lines.length; ln++) for (const m of lines[ln].matchAll(/["']([A-Za-z_][\w]{5,})["']/g)) if (want.has(m[1]) && !COMMENT.test(lines[ln])) dyn.push({ name: m[1], file, line: ln + 1, text: lines[ln].trim().slice(0, 160) }); }
        const moved = classes.filter(n => still.has(n)); if (moved.length) { for (let k = dyn.length - 1; k >= 0; k--) if (still.has(dyn[k].name)) dyn.splice(k, 1); notes.push(`${r.name} ${moved.length} 个被删文件里的类在新版本别处还有定义（挪了位置，不算删）：${moved.slice(0, 8).join('、')}`); }
        for (const d of dyn) { const it = gone.find(i => symbolsAt(root, r.name, r.path, r.base, i.file).syms.some(x => x.isContainer && x.name === d.name)); graph.push({ to: it?.id, via: d.name, repo: r.name, file: d.file, line: d.line, caller: '（字符串引用）', kind: pathKind(d.file), text: d.text, rev: 'head-dynamic' }); }
        notes.push(`${r.name} 被删的 ${classes.length} 个类名在新版本里有 ${dyn.length} 处字符串引用（编译拦不住，运行时取不到类）${dyn.length ? '：' + dyn.slice(0, 8).map(d => `${d.file.split('/').pop()}:${d.line} ${d.name}`).join('；') : ''}（${Math.round((Date.now() - t0) / 1000)} 秒）`);
      }
      notes.push(`${r.name} 被删的 ${defNames.length} 个定义，在改动文件的旧版本里被 ${cutCallers.length} 个仍存活的函数调用（删段切点，逐个核调用链）`);
    }
    const skippedKinds = (r.own ? items.filter(i => i.repo === r.name) : items).filter(i => !(i.kind === 'prod' && langOf(i.file)));
    if (skippedKinds.length && r.own) notes.push(`${r.name} ${skippedKinds.length} 项不是被测代码（测试 / 工具 / 构建配置 / 文档），不拿它们的名字找调用方`);
    // 方法名有类名同现兜着，常见名（valueOf、update）也能查；没有类名的才按常见名单挡掉
    // 系统框架前缀、单个首字母大写的英文词、超长串（编码数据）不是这次改动的名字
    const SYS = /^(NS|UI|CF|CG|XCT|os_|dispatch_|objc_)|^[A-Z][a-z]+$|^.{61,}$/;
    const namesOf = i => [...new Set([i.name, ...(i.anchors || []).filter(a => !SYS.test(a))].filter(n => n && n.length >= 4 && (!TOO_COMMON.test(n) || (n === i.name && i.symbol.includes('.')))))];
    // 方法名短、常撞名（isEmbedded、switchValue 在宿主里有上百处同名）：方法的引用处，所在文件里还得出现它所属的类 / 协议名才算
    const { refs, truncated, totals, files, all, unfinished } = refsAt(root, r.name, r.path, head, [...new Set(mine.flatMap(i => [...namesOf(i), ownerOf(i)].filter(Boolean)))], { per, paths: refsPaths, timeoutMs, log });
    if (unfinished.length) notes.push(`${r.name} ${unfinished.length} 个名字没查完（超时）：${unfinished.slice(0, 12).join('、')}${unfinished.length > 12 ? ' …' : ''}；给 --refs-path <目录> 收窄范围再跑一次`);
    // 改动行里顺带出现的系统 / 通用名字（引用处成百上千）不是这次改动的调用关系：不追，说出来
    const GENERIC = per, generic = Object.entries(totals).filter(([n, t]) => t > GENERIC && !mine.some(i => i.name === n || ownerOf(i) === n)).map(([n, t]) => `${n}（${t} 处）`);
    if (generic.length) notes.push(`${r.name} 这些名字太常见、当成通用名字不追调用方：${generic.join('、')}`);
    const isGeneric = n => totals[n] > GENERIC && !mine.some(i => i.name === n || ownerOf(i) === n);
    notes.push(...truncated.filter(t => { const n = t.split('：')[0]; return !isGeneric(n) && !mine.some(i => i.name === n && ownerOf(i)); }).map(t => `${r.name} ${t}`));
    for (const it of mine) {
      const seen = new Set();
      const owner = ownerOf(it);
      for (const n of namesOf(it).filter(n => !isGeneric(n) || (n === it.name && owner))) for (const h of (n === it.name && owner ? (all[n] || []).filter(h => files[owner]?.has(h.file)).slice(0, per) : refs[n] || [])) {
        // 同一个文件、同名的头文件 / 实现文件、注释和 import 行、文档 / 构建配置里的同名字，都不是调用方
        if (!langOf(h.file) || COMMENT.test(h.text) || (r.name === it.repo && (h.file === it.file || stem(h.file) === stem(it.file)))) continue;
        const k = `${h.file}:${h.line}`; if (seen.has(k)) continue; seen.add(k);
        const { syms } = symbolsAt(root, r.name, r.path, head, h.file);
        const s = enclosing(syms, h.line);
        graph.push({ to: it.id, via: n, repo: r.name, file: h.file, line: h.line, caller: s ? (s.container && s.container !== s.name ? `${s.container}.${s.name}` : s.name) : '（文件顶层）', kind: pathKind(h.file), text: h.text });
      }
    }
  }
  // 有存活生产调用方的删段：顺着调用方按符号往上展开到入口（机械的，判断留给宿主）
  // 删段函数还在、但只被运行时 hook 调：从本文件读出挂载那一行，当作入口
  for (const r of repos) for (const i of items.filter(i => i.repo === r.name && i.kind === 'prod' && i.change === 'cut' && i.name)) {
    const h = hookLine(git(r.path, ['show', `${r.head || 'HEAD'}:${i.file}`]), i.name);
    if (h) i.hook = h; else delete i.hook;
  }
  const upchains = {};
  if (!noRefs && depth > 0) for (const r of repos) {
    const need = items.filter(i => i.repo === r.name && i.kind === 'prod' && CHAIN_CHANGES.has(i.change)).map(i => ({ i, seeds: liveCallers({ graph }, i).filter(g => g.repo === r.name) })).filter(x => x.seeds.length);
    if (!need.length) continue;
    const t0 = Date.now(), up = expandUp(root, r, need.flatMap(x => x.seeds), { depth, per, timeoutMs, log });
    for (const { i, seeds } of need) upchains[i.id] = chainsFrom(seeds, up, depth);
    for (const i of items.filter(i => i.repo === r.name && i.hook && !upchains[i.id])) upchains[i.id] = { paths: [[`${i.file.split('/').pop()}#${i.symbol}`, `（入口：运行时 hook 挂上去的 —— ${i.hook}）`]], truncated: false };
    notes.push(`${r.name} ${need.length} 个有存活调用方的删段，往上展开调用链 ${depth} 层：${up.nodes} 个函数${up.cut.length ? `，${up.cut.length} 处截断（${up.cut.slice(0, 4).join('；')}）` : ''}（${Math.round((Date.now() - t0) / 1000)} 秒）`);
  }
  const skipped = Object.fromEntries(Object.entries(prev.skipped || {}).filter(([id]) => items.some(i => i.id === id)));
  // 认领的链路、读过的关联知识跟着编号走：重研究不丢
  const chain = Object.fromEntries(Object.entries(prev.chain || {}).filter(([id]) => items.some(i => i.id === id)));
  // 删段五问的答案跟着编号走：重研究同一项不丢；那一项不再是删段就不留
  const audit = Object.fromEntries(Object.entries(prev.audit || {}).filter(([id]) => items.some(i => i.id === id && i.change === 'cut')));
  const out = { demand: D, at: new Date().toISOString(), by, repos: repos.map(r => ({ name: r.name, path: r.path, base: r.base || null, head: r.head || null, patch: r.patch ? true : undefined })),
    also: also.map(r => ({ name: r.name, path: r.path })), items, graph, upchains, skipped, audit, chain, consulted: prev.consulted || [], notes, stats };
  writeJson(scopePath(root, D), out);
  return out;
}

// 删一段、函数留着（cut）的项，写用例前逐条过的五问：通用的代码改动风险，不含业务内容。
// 实测：一次下线大改动只回答了「删后哪种效果没了」，留下来的调用链（返回值、回调、nil、线程、副作用）一个切点都没核过
export const CUT_QUESTIONS = [
  '返回值：删后调用方拿到的返回值 / 缺省值，和该有的一样吗',
  '异步回调：每条路径的 completion 都还会回调吗（漏一条，调用方就挂住或泄漏）',
  'nil 与空集合：原来被兜住的 nil / 空集合，现在会不会直接传下去',
  '线程、队列和时序：原来切的队列、加的锁、调用顺序，删完变了没有',
  '夹带的副作用：删掉的那段里，有没有和这次无关、但别人依赖的事（信号投递、上报、计数）',
];

/** 一条用例声明的覆盖项（id 或 key）在这份研究里对应哪几条 */
// covers 的一项写成 "K3"，或 { id: "K3", fails: ["E2"] }：fails = 这一项的代码坏了，这条用例里哪几条预期会失败。
// 只写编号是「认领」，写了 fails 才是「这条用例能抓出这一项的毛病」—— 试跑里有用例认领了改动项，自己却写明坏了端上分不出来
export const coverRef = x => (x && typeof x === 'object' ? { ref: String(x.id || ''), fails: [].concat(x.fails || []).map(String) } : { ref: String(x), fails: [] });
export function resolveCovers(scope, covers) {
  const byId = new Map(scope.items.map(i => [i.id, i])), byKey = new Map(scope.items.map(i => [i.key, i]));
  return [].concat(covers || []).map(coverRef).map(({ ref, fails }) => ({ ref, fails, item: byId.get(ref) || byKey.get(ref) || null }));
}
const expectIds = c => { const out = []; (function w(ns) { for (const n of ns || []) { for (const e of n.expect || []) out.push(e.id); w(n.children); } })(c.tree); return out; };

/** 用例里看不看得到这一项的锚点（函数名、文件名）：声明了覆盖却一个锚点都没有，多半是随手认领 */
export function anchoredIn(item, caseText) {
  const t = String(caseText || '');
  const names = [item.name, item.symbol?.split('.').pop(), basename(item.file).replace(/\.\w+$/, ''), ...(item.anchors || [])].filter(x => x && x.length >= 4 && !/^（/.test(x));
  return names.some(n => t.includes(n));
}

/**
 * 评审时对账：plan 里的用例 × 研究结论。
 * cases = [{ name, c }]；返回 { errs, warns, table }。
 * 硬错：用例没声明覆盖范围；声明的编号不在研究里；生产代码的改动项没有用例覆盖、也没写不测的理由。
 * 提示：跳过项（列给 owner 看）；声明了覆盖但用例里找不到它的锚点；测试 / 工具代码的改动项没覆盖。
 */
export function coverageCheck(scope, cases, { sources = [] } = {}) {
  const errs = [], warns = [], coveredBy = new Map();
  const chainSet = new Set(chainItems(scope).map(i => i.id));
  for (const { name, c } of cases) {
    const cv = [].concat(c.covers || []);
    if (!cv.length) { errs.push(`用例 ${name} 没声明覆盖范围：在用例里写 covers（这次研究的编号，见 acceptkit scope ${scope.demand}）`); continue; }
    const text = JSON.stringify(c), eids = new Set(expectIds(c));
    for (const { ref, item, fails } of resolveCovers(scope, cv)) {
      if (!item) { errs.push(`用例 ${name} 声明覆盖 ${ref}，这次研究里没有这一项（acceptkit scope ${scope.demand} 看清单）`); continue; }
      const missing = fails.filter(e => !eids.has(e));
      if (missing.length) errs.push(`用例 ${name} 说 ${ref} 坏了 ${missing.join(' ')} 会失败，用例里没有这几条预期`);
      if (!fails.length && item.change === 'cut') errs.push(`用例 ${name} 认领了 ${ref}（${item.symbol}）：这一项是删了一段、函数还留着，调用方照旧在调它，要写清删后哪条预期会失败（按五问挑会出事的那一点：acceptkit scope ${scope.demand} 看五问；稳定性预期：${STABILITY_CRITERIA.join(' / ')}）`);
      else if (!fails.length) warns.push(`用例 ${name} 认领了 ${ref}（${item.symbol}），没写它坏了哪条预期会失败：写成 { id: "${ref}", fails: ["<预期>"] }；坏了端上分不出来的先看它还有没有线上代码在调：有就不能跳过，要认领调用链（scope --chain）；没有才能 scope --skip，靠单测兜底的用 --test 指出来`);
      (coveredBy.get(item.id) || coveredBy.set(item.id, []).get(item.id)).push(name);
      if (!anchoredIn(item, text)) warns.push(`用例 ${name} 声明覆盖 ${item.id}（${item.symbol}），但用例里找不到它的锚点（函数名 / 文件名）：确认这条用例真的走到它`);
    }
  }
  // 删段五问：没跳过的删段，五问都要有答案；答「会出事」的，那条用例要认领这一项、预期写进 fails
  for (const i of scope.items.filter(i => i.change === 'cut' && !scope.skipped?.[i.id])) {
    const a = scope.audit?.[i.id] || {}, miss = CUT_QUESTIONS.map((_, k) => k + 1).filter(q => !a[q]);
    const noEv = Object.entries(a).filter(([, x]) => x.ok && !x.evidence).map(([q]) => q);
    if (noEv.length) errs.push(`${i.id}（${i.file.split('/').pop()}#${i.symbol}）第 ${noEv.join('、')} 问答了「不受影响」却没带证据：acceptkit scope ${scope.demand} --audit ${i.id} --q <题号> --ok --why "…" --evidence <文件>:<行>|<运行>，或改答 --risk 认领用例`);
    for (const [q, x] of Object.entries(a).filter(([, x]) => x.defer)) warns.push(`${i.id}（${i.file.split('/').pop()}#${i.symbol}）第 ${q} 问交 ${x.defer} 等 owner 定：${x.why}`);
    if (miss.length) errs.push(`${i.id}（${i.file.split('/').pop()}#${i.symbol}）是删段，留下来的调用链还有第 ${miss.join('、')} 问没答：acceptkit scope ${scope.demand} --audit ${i.id} --q <题号> --ok --why "…" 或 --risk --case <用例> --expect <预期>`);
    for (const [q, x] of Object.entries(a).filter(([, x]) => x.risk)) {
      const hit = cases.find(y => y.name === x.case);
      const cv = hit && resolveCovers(scope, hit.c.covers).find(v => v.item?.id === i.id);
      if (!hit) errs.push(`${i.id} 第 ${q} 问说由 ${x.case} 的 ${x.expect} 抓，这条用例不在评审单里`);
      else if (!cv || !cv.fails.includes(x.expect)) errs.push(`${i.id} 第 ${q} 问说由 ${x.case} 的 ${x.expect} 抓，用例的 covers 里 ${i.id} 的 fails 没有 ${x.expect}`);
    }
  }
  // 被删类名在新版本里还有字符串引用：运行时取不到类，编译不报错 —— 每一处都要有人看过
  for (const g of (scope.graph || []).filter(g => g.rev === 'head-dynamic' && g.kind === 'prod')) (scope.skipped?.[g.to] ? warns : errs).push(`被删的 ${g.via} 在新版本里还有字符串引用 ${g.file.split('/').pop()}:${g.line}（运行时取不到类）：删掉这处引用，或确认它不会被走到后 scope ${scope.demand} --skip ${g.to} --why "…"`);
  // 关联知识：登记了就要读（研究时自动读不带占位符的；带占位符的由宿主填值读）
  const consulted = new Set((scope.consulted || []).filter(c => c.kind === 'doc' || c.exit === 0).map(c => c.id));
  for (const src of sources.filter(x => !consulted.has(x.id)))
    errs.push(`登记的关联知识 ${src.id}（${src.note}）这次研究还没读：acceptkit scope ${scope.demand} --consult ${src.id}${(src.vars || []).map(v => ` --var ${v}=<值>`).join('')}`);
  // 有存活调用方的删段：不许跳过；要认领入口、链路和真实触发它的用例；登记了关联知识的，记下用了哪条
  for (const i of scope.items.filter(i => chainSet.has(i.id))) {
    const where = `${i.id}（${i.file.split('/').pop()}#${i.symbol}）`, cl = scope.chain?.[i.id];
    if (scope.skipped?.[i.id]) errs.push(`${where} 是删段，还有 ${liveCallers(scope, i).length} 处存活的生产调用方：不能跳过，撤回（scope ${scope.demand} --unskip ${i.id}）并认领链路和用例`);
    if (!cl) { errs.push(`${where} 是有存活调用方的删段，还没认领运行期链路：acceptkit scope ${scope.demand} --chain ${i.id} --entry "<真实入口>" --path "<入口 → … → 被删处>" --case <用例>${sources.length ? ' --know <关联知识> | --no-know "<为什么用不上>"' : ''}`); continue; }
    for (const cn of cl.cases || []) { const hit = cases.find(y => y.name === cn);
      if (!hit) errs.push(`${where} 的链路认领了用例 ${cn}，它不在评审单里`);
      else if (!resolveCovers(scope, hit.c.covers).some(v => v.item?.id === i.id)) errs.push(`${where} 的链路认领了用例 ${cn}，它的 covers 里没有 ${i.id}`); }
    if (sources.length && !(cl.know || []).length && !cl.no_know) errs.push(`${where} 的链路没记用了哪条关联知识：--know <${sources.map(x => x.id).join(' | ')}> 或 --no-know "<为什么用不上>"`);
  }
  // 不测的理由要站得住（旧研究里记下的也按现在的规矩核）
  for (const [id, sk] of Object.entries(scope.skipped || {})) { const p = skipReasonProblem(sk.why, sk.test); if (p) errs.push(`${id} 不测的理由不成立：${p}`); }
  const open = scope.items.filter(i => !coveredBy.has(i.id) && !scope.skipped?.[i.id]);
  const openProd = open.filter(i => i.kind === 'prod'), openOther = open.filter(i => i.kind !== 'prod');
  if (openProd.length) errs.push(`${openProd.length} 项生产代码改动没有用例覆盖、也没写不测的理由：${openProd.slice(0, 12).map(i => `${i.id} ${i.file.split('/').pop()}#${i.symbol}`).join('；')}${openProd.length > 12 ? '；…' : ''}`
    + `（补用例并在用例里写 covers，或 acceptkit scope ${scope.demand} --skip <编号> --why "<为什么不测>"）`);
  if (openOther.length) warns.push(`${openOther.length} 项测试 / 工具代码改动没有用例覆盖：${openOther.slice(0, 8).map(i => i.id).join(' ')}`);
  for (const [id, s] of Object.entries(scope.skipped || {})) { const it = scope.items.find(i => i.id === id);
    warns.push(`${id}（${it ? `${it.file.split('/').pop()}#${it.symbol}` : '?'}）不测：${s.why}${s.by ? ` —— ${s.by}` : ''}`); }
  const table = scope.items.map(i => ({ id: i.id, item: `${i.file}#${i.symbol}`, kind: i.kind, change: i.change || null, by: coveredBy.get(i.id) || [], skipped: scope.skipped?.[i.id]?.why || null, chain: chainSet.has(i.id) ? (scope.chain?.[i.id] ? 'claimed' : 'due') : null }));
  return { errs, warns, table };
}
