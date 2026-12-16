#!/usr/bin/env node
// dashboard — 验收看板，**按需求组织**。
//
// 结构：左侧 = 需求（一个 bug/诉求一条），右侧 = 该需求下跑过哪些用例、每个用例的 run 历史、
// 每条断言的实测与证据、截图 gallery。项目扩展（pack.mjs）可以再加自己的证据渲染和常备用例库。
//
// 需求从哪来：`cases/<case>.case.json` 的 `demand: {id,title,desc}`。同一 demand.id 的多个用例
// 自动归到一条需求下（一个诉求往往要"复现 + 验证修法"两个用例）。没写 demand 的用例落到「未归档」。
//
// 用法: node core/dashboard.mjs [--asset-base <urlPrefix>] [out.html]（通常由 acceptkit open / 管理页面调用）
//   --asset-base 时截图走 URL（server 按需出图，HTML 只有 KB）；否则内联 data-URI。
//   评审内部数据：只在本地宿主页面(localhost) 的 iframe 里出，从不外发。
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { ORACLE_SAY } from './property-catalog.mjs';
import { createHash } from 'node:crypto';
import { consultFor } from './evidence-consult.mjs';
import { join, dirname, relative } from 'node:path';
import { loadProject, ownerIdentity } from './project.mjs';
import { smokeState, smokeSpec } from './smoke.mjs';
import { claimWordsOf } from './claims.mjs';
import { stepInput, caseInputs } from './input-source.mjs';
import * as CR from './case-review.mjs';
import { surfacesOfCase, inheritAnswers } from './plan-gate.mjs';
import { setProjectJargon } from './jargon.mjs';
import { latestReviewItems } from './store/db.mjs';
import { loadConfigSets } from './configsets.mjs';
import { caseClarity, fillHuman, CLARITY_LABEL, expandHuman, REF_LINE } from './clarity.mjs';

const PROJ = await loadProject();
setProjectJargon(PROJ.config?.quality?.jargon);
if (!PROJ.root) { console.error('acceptkit open: 找不到项目（--project / ACCEPTKIT_PROJECT / 项目目录）'); process.exit(1); }
const ROOT = PROJ.root;
setCardMarkers(PROJ.config.evidence?.cardMarkers);
// 看板的标题与宿主页面消息前缀来自项目配置（dashboard.title / tabTitle / hostMessagePrefix）。
// 嵌在宿主页面里时，宿主按 <前缀>-run / -copy / -copied 收发消息，改前缀要和宿主一起改。
const DASH = PROJ.config.dashboard || {};
const HOST_MSG = String(DASH.hostMessagePrefix || 'acceptkit').replace(/[^\w-]/g, '');
const CASES = join(ROOT, 'cases');
const CFGSETS = loadConfigSets(ROOT);
const RUNS = join(ROOT, 'runs');
import { fmtObserve, claimGaps, claimExpectIds } from './evidence-gate.mjs';
const EVID = join(ROOT, 'evidence');
// 数据模型：需求↔用例多对多（关系在评审单里）；平台适用性算出来；图按身份分类
import { applicability, fmtApplicability, RUNTIME_PLATFORMS, PLATFORM_LABEL, normalizePlatforms } from './platform.mjs';
import { loadDemands, allPlans, planCaseSet, demandsReferencing, isDemandActive, demandStatus, DEMAND_STATUS_LABEL } from './demand-registry.mjs';
import { buildPeerIndex, worktreePeersOf } from './demand-identity.mjs';
import { loadOptimizeState, pairKey } from './optimize.mjs';
import { imageKind, appShotsIn, reviewItems, setCardMarkers, assertionGaps, GAP_TEXT, viaOf, VIA_LABEL, staticOnlyRun } from './evidence-gate.mjs';
import { nextCards, caseStages, STAGES, awaitingOwner, findingReady } from './next.mjs';
import { listLoopBindings, lastLoopStop, latestAssessment, waitAlive, loadLeases } from './store/db.mjs';
import { readsHostFile } from './ops.mjs';
import { approvedCases, planDelta, AUTO_RULES, fmtCheck, judgedByCurrent, UNCOVERED_DISPOSITIONS, normalizeUncovered, uncoveredState } from './plan-gate.mjs';
import { tunePacks } from './timing.mjs';
import { CARD_KINDS } from './cards.mjs';
import { findingProblems, FINDING_KINDS, isOwnerFinding } from './finding-quality.mjs';
import { loadRounds, deriveHistory, demandRecords, resolveState, roundMembers, recordTime, noShotHolders, shotInRound } from './rounds.mjs';
// 预期值从哪来（断言上 oracle）：owner 看得到每个预期的出处；要他定的单独标出来，批准评审单就是在定它
const oracleLine = e => { const o = e?.oracle; if (!o?.from) return '';
  const cite = String(o.cite || '').slice(0, 120), probe = o.probe ? `；去碰：${esc(String(o.probe).slice(0, 40))}` : '';
  return o.from === 'owner' ? `<div class="warnline mm-act">预期值要你定：${esc(cite)}${probe}</div>`
    : `<div class="dim mm-act">预期出处：${esc(ORACLE_SAY[o.from] || o.from)}${cite ? ` —「${esc(cite)}」` : ''}${probe}</div>`; };
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const OUT = process.argv.slice(2).find(a => a.endsWith('.html')) || join(ROOT, 'dashboard.html');
const ASSET_BASE = arg('--asset-base');

// 对象直接 String() 会变成「[object Object]」给 owner 看（12-01 前置条件改成 {text,op_id} 后出过一次）：报出来，取 text 兜住页面
const escObj = s => { if (s && typeof s === 'object' && !Array.isArray(s)) { console.error(`[dashboard] 把对象当文字渲染了：${JSON.stringify(s).slice(0, 120)}\n${new Error().stack.split('\n').slice(2, 4).join('\n')}`); return s.text ?? JSON.stringify(s); } return s; };
const esc = s => String(escObj(s) ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pretty = o => esc(JSON.stringify(o, null, 2));
const isShot = f => /\.(png|jpe?g)$/i.test(f);
// 状态只用一个小圆点表示（颜色在设计层 .d.st-*），不用表情：表情各平台长得不一样，一屏几十个很吵
const ICON = Object.fromEntries([['pass', '通过'], ['fail', '未通过'], ['blocked', '验不了'], ['gap', '缺口'], ['skip', '跳过'], ['todo', '待测']].map(([k, t]) => [k, `<i class="d st-${k}" title="${t}"></i>`]));
// 内嵌 base64 有总量预算。没有预算时整张看板会**生成不出来**：
// 实测一个项目积累到一千多张证据图（单条用例十几 MB 图），
// 内嵌后 HTML 超过 V8 的字符串上限，看板生成直接 `RangeError: Invalid string length` ——
// 看板不是「变慢」而是整个没有，而报错位置在 panels.join() 上，完全看不出是图片造成的。
// 预算用完后改为指向原文件（file:// 相对路径），本地打开照样能看；
// 配了 ASSET_BASE（宿主页代理取图）时不受影响。
const INLINE_BUDGET = Number(process.env.ACCEPTKIT_INLINE_BUDGET || 120e6);
let __inlined = 0, __spilled = 0;
const imgSrc = (rel, full) => {
  // 取图接口按项目根目录解析路径：有完整路径就从它换算，调用方给的 rel 可能是相对运行目录的（证据、截图记录里都是）
  if (ASSET_BASE) return `${ASSET_BASE}?f=${encodeURIComponent(full ? relative(ROOT, full) : rel)}`;
  try {
    const buf = readFileSync(full);
    // base64 膨胀约 4/3；按膨胀后的体积记账，否则预算会超
    if (__inlined + buf.length * 1.37 > INLINE_BUDGET) { __spilled++; return relHref(rel, full); }
    __inlined += buf.length * 1.37;
    return 'data:image/png;base64,' + buf.toString('base64');
  } catch { return ''; }
};
const relHref = (rel, full) => { try { return 'file://' + full; } catch { return ''; } };
export const inlineStats = () => ({ inlined: __inlined, spilled: __spilled, budget: INLINE_BUDGET });
const statusClass = st => {
  const s = String(st ?? '').toLowerCase();
  if (s.startsWith('pass') || s.startsWith('green')) return 'pass';
  if (s.startsWith('fail')) return 'fail';
  if (s.startsWith('partial') || s.startsWith('mixed')) return 'mixed';
  return 'wip';
};

// ---------- 读用例 / run ----------
const loadJSON = p => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

const cases = existsSync(CASES)
  ? readdirSync(CASES).filter(f => f.endsWith('.case.json'))
      .map(f => loadJSON(join(CASES, f))).filter(Boolean)
  : [];

// 用例名 → 用例对象（评审单里要按名字查断言数 + 生成详情页链接）
const ALL_CASES = Object.fromEntries(cases.map(c => [c.case, c]));

// 断言 id → assert 文案（渲染断言表用）
function expectText(c) {
  const out = {};
  (function walk(ns) {
    for (const n of ns || []) { for (const e of n.expect || []) out[e.id] = e; walk(n.children); }
  })(c.tree);
  return out;
}

function collectShots(dir, runId) {
  const out = [];
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (isShot(e.name)) out.push({ name: e.name, rel: `runs/${runId}${p.slice(dir.length)}`, path: p, mtime: statSync(p).mtimeMs });
  } };
  try { walk(dir); } catch { /* empty */ }
  return out.sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

const OPS_REG = (() => { try { return JSON.parse(readFileSync(join(ROOT, 'ops', 'registry.json'), 'utf8')).ops || {}; } catch { return {}; } })();
const runs = existsSync(RUNS)
  ? readdirSync(RUNS, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => {
      const id = e.name, dir = join(RUNS, id);
      const res = loadJSON(join(dir, 'result.json'));
      // 证据不全的 pass 不算通过：和报告同一份判据（assertionGaps），在这里统一改成 gap，后面所有计数、颜色、泳道都按它
      // case_ref 存的是文件路径（cases/<名>.case.json），不是用例名：按路径查不到 ⇒ 断言定义为空 ⇒ via 被当成 ui ⇒
      // 声明了调试器验证的断言被误判「证据不全」（报告那条路径会解析，所以两边不一致）
      const cdef = res && (ALL_CASES[res.case] || ALL_CASES[String(res.case_ref || '').replace(/^.*\//, '').replace(/\.case\.json$/, '')]);
      const cexp = []; (function w(ns) { for (const n of ns || []) { cexp.push(...(n.expect || [])); w(n.children); } })(cdef?.tree);
      if (res?.results) for (const [eid, g] of Object.entries(assertionGaps(dir, res, { expects: cexp, ops: OPS_REG, words: claimWordsOf(PROJ.config) })))
        if (res.results[eid].status === 'pass') res.results[eid] = { ...res.results[eid], status: 'gap', recorded_status: 'pass', gaps: g };
      const meta = loadJSON(join(dir, 'run.json')) || {};
      return { id, dir, res, meta, wild: !res, shots: collectShots(dir, id) };
    }).sort((a, b) => b.id.localeCompare(a.id))
  : [];

// 用例 → 它跑过的那些 run（按 run_seq 升序）。评审单上的用例要就地展开成树、
// 并显示实测状态与截图，就需要这张索引。
const CASE_RUNS = (() => {
  const m = {};
  for (const r of runs) {
    const cn = r.res?.case_ref || r.res?.case;
    if (!cn) continue;
    (m[cn] = m[cn] || []).push(r);
  }
  for (const k of Object.keys(m)) m[k].sort((a, b) => (a.res.run_seq || 0) - (b.res.run_seq || 0));
  return m;
})();

// ---------- 分组：需求 → 用例 → run ----------
// 用例是跨需求复用的资产：一条用例可以出现在多个需求下。需求↔用例的关系只从评审单读，
// 用例文件里的 origin 只是出处。谁都没引用的用例单独成组（不是「未归档」——用例本来就不归档到需求）。
const DEMAND_REG = loadDemands(ROOT);
const PLANS = allPlans(ROOT);
const OPS_FOR_PLAT = (() => { try { return JSON.parse(readFileSync(join(ROOT, 'ops', 'registry.json'), 'utf8')).ops || {}; } catch { return {}; } })();
for (const c of cases) {
  c._runs = runs.filter(r => r.res?.case === c.case).sort((a, b) => (a.res.run_seq || 0) - (b.res.run_seq || 0));
  c._refs = demandsReferencing(ROOT, c.case, PLANS);
  c._demandIds = [...new Set(c._refs.map(x => x.demand))];
  c._ap = applicability(c, OPS_FOR_PLAT, PROJ.config);
}
const demands = new Map();
for (const p of PLANS) {
  const reg = DEMAND_REG.get(p.demand) || {};
  demands.set(p.demand, { id: p.demand, title: reg.title || p.title || p.demand, desc: reg.desc || '', cases: [...planCaseSet(p)].map(n => ALL_CASES[n]).filter(Boolean) });
}
for (const [id, d] of DEMAND_REG) if (!demands.has(id)) demands.set(id, { id, title: d.title, desc: d.desc || '', cases: [] });
{
  const unref = cases.filter(c => !c._demandIds.length);
  if (unref.length) demands.set('（未被引用）', { id: '（未被引用）', title: '没有任何评审单引用的用例', desc: '用例是资产；要用它就 acceptkit plan add-case <D> --surface <S> --reuse <case>。', cases: unref });
}
for (const dm of demands.values()) {
  // 需求的时间戳 = 它下面**最新一次 run** 的时间。run id 以 YYYY-MM-DD 开头，字典序即时间序。
  dm._latest = dm.cases.flatMap(c => c._runs).reduce((m, r) => (r.id > m ? r.id : m), '');
}
// 时间倒序：最近有动静的需求在最上面。
const demandList = [...demands.values()].sort((a, b) => b._latest.localeCompare(a._latest));
const wildRuns = runs.filter(r => r.wild);

// ---------- 项目扩展的证据渲染 ----------
// 项目特有的证据结构（某种探针输出、某种覆盖矩阵、项目自己的常备用例库）只有项目认得：由项目的 pack.mjs 渲染，内核不写死任何一种。
const PACK_H = { esc, pretty, loadJSON, imgSrc, statusClass, join, existsSync, readdirSync, EVID, ROOT };
const packRender = (name, ...a) => {
  const f = PROJ.pack?.[name];
  if (typeof f !== 'function') return null;
  try { return f(...a, PACK_H); } catch (e) { return { error: `项目扩展 ${name} 出错：${e.message}` }; }
};
const runExtras = dir => { const r = packRender('dashboardRunExtras', dir); return typeof r === 'string' ? r : r?.error ? `<p class="dim">${esc(r.error)}</p>` : ''; };
// ---------- 挂载的用例库（项目配置 libraries）----------
// 不绑定某个需求的常备用例：谁都能挂自己的库，一个项目可以挂几份。库文件的格式（通用）：
//   { "tree": [ { "layer": "<分组名>", "cases": [ { "id", "name", "status", "evidence": "<相对 evidenceDir 的 JSON>" } ] } ] }
// 证据 JSON 每个字段出一格（labels 给字段的显示名，没给就用字段名）；screenshots: [相对路径] 出图。
function renderLibrary(L) {
  const tree = loadJSON(join(ROOT, L.file));
  if (!Array.isArray(tree?.tree)) return null;
  const evRoot = join(ROOT, L.evidenceDir || 'evidence');
  const labels = L.labels || {};
  let done = 0, total = 0;
  const secs = tree.tree.map(G => {
    const rows = (G.cases || []).map(c => {
      total++; if (String(c.status).startsWith('pass')) done++;
      const j = c.evidence ? loadJSON(join(evRoot, c.evidence)) : null;
      let ev = '';
      if (j && typeof j === 'object') {
        const keys = Object.keys(labels).filter(k => k in j).concat(Object.keys(j).filter(k => !(k in labels) && k !== 'screenshots'));
        const cards = keys.map(k => `<div class="evc"><div class="evk">${esc(labels[k] || k)}</div><pre>${pretty(j[k])}</pre></div>`).join('');
        const shots = Array.isArray(j.screenshots) ? j.screenshots.map(rel => {
          const full = join(evRoot, rel);
          return existsSync(full) ? `<figure class="gcell"><img loading="lazy" src="${imgSrc(relative(ROOT, full), full)}"/><figcaption>${esc(rel)}</figcaption></figure>` : '';
        }).join('') : '';
        ev = `<div class="evgrid">${cards}${shots ? `<div class="evc" style="grid-column:1/-1"><div class="evk">截图</div><div class="gal">${shots}</div></div>` : ''}</div>`;
      }
      return `<details class="run"><summary><span class="badge ${statusClass(c.status)}">${esc(c.status)}</span> <b>${esc(c.name)}</b> <code>${esc(c.id)}</code></summary>${ev}</details>`;
    }).join('');
    return `<h4>${esc(G.layer)}</h4>${rows}`;
  }).join('');
  const title = L.title || L.id;
  return { key: `lib-${L.id}`, title, intro: L.intro || '', done, total,
    html: `<div class="case"><div class="chead"><span class="badge pass">${done}/${total}</span><b>${esc(title)}</b></div>${secs}</div>` };
}

// ---------- 操作树渲染（按操作树组织，保证可读性）----------
// 为什么不用扁平断言表：读的人要顺着「做了什么操作 → 这一步期望什么 → 实际什么 → 证据」走下来。
// 扁平表把层级和语境全丢了，只剩一串 E1/E2；报告好不好读，靠的就是这棵树。
// 引用了 run 目录里不存在的文件 = 证据腐烂（删了图却没删引用），直接标红，别让它悄悄挂着。
// 证据要能**打开看内容**，否则 chip 只是个文件名，读的人验证不了任何东西
//（打不开的 evidence 等于没有 evidence）。
// 做法：把文件内容随页面一起内联，点 chip 直接在浮层里看。大文件截断并注明，
// 免得把看板撑爆；截图仍走图片浮层。
// 由管理页面（acceptkit serve）出的看板带 --evidence-base：证据不内联，点开时再向服务取。
// 内联时一个大项目的证据有上百 MB，页面要全部下载、解析完，点击才开始生效（看起来就是「点了不跳」）。
const EV_INLINE_LIMIT = 400 * 1024;
const EV_BASE = arg('--evidence-base');
const evStore = new Map();   // id → {name, text, truncated} | {name, src}
// 同一份证据在很多面板里出现（每一轮都列继承来的结论）：按文件只存一份。
// 本地文件模式要把原文内联进页面，总量也要有上限 —— 超了整页生成失败（字符串长度上限），所以超出后只记「原文在哪」
const evByPath = new Map();
let evInlined = 0;
const EV_TOTAL_BUDGET = Number(process.env.ACCEPTKIT_EV_BUDGET || 60e6);
function stashEvidence(rel, full) {
  if (evByPath.has(full)) return evByPath.get(full);
  // 编号由路径决定、不按收录顺序：管理页面按面板分批取证据表，新旧两代看板进程给的面板会合进同一个页面，顺序号会撞
  const id = 'ev' + createHash('sha1').update(relative(ROOT, full)).digest('hex').slice(0, 12);
  evByPath.set(full, id);
  if (EV_BASE) { evStore.set(id, { name: rel, src: `${EV_BASE}?f=${encodeURIComponent(relative(ROOT, full))}` }); return id; }
  let text = '', truncated = false;
  try {
    const buf = readFileSync(full);
    if (evInlined + Math.min(buf.length, EV_INLINE_LIMIT) > EV_TOTAL_BUDGET) {
      evStore.set(id, { name: rel, text: `（页面里放不下了，原文在 ${relative(ROOT, full)}；用 acceptkit open 起管理页面就能直接点开）`, truncated: true });
      return id;
    }
    truncated = buf.length > EV_INLINE_LIMIT;
    text = buf.subarray(0, EV_INLINE_LIMIT).toString('utf8');
    evInlined += text.length;
    if (/\.json$/i.test(rel) && !truncated) {
      try { text = JSON.stringify(JSON.parse(text), null, 1); } catch { /* 保留原文 */ }
    }
  } catch { text = '（读不到该文件）'; }
  evStore.set(id, { name: rel, text, truncated });
  return id;
}
// 复核角标（evidence-gate）：🤖 observe 机判 / ✅ 已复核 / ⏳ 未复核 / ❌ 被驳回。
// 历史 run 没有复核记录 —— 如实显示 ⏳，不默认当成核过。
const rvBadge = rv => {
  if (!rv) return '';
  const s = rv.state;
  // 执行者自审（--by self）不是独立复核：不能和盲审一样打 ✅，否则读的人以为有人核过
  const [mark, tip] = s === 'ok' && rv.by === 'self' ? ['🙋', `只有执行者自审，不算盲审${rv.note ? ' · ' + rv.note : ''}`]
    : s === 'ok' ? [rv.by === 'machine' ? '🤖' : '✅', `已复核${rv.by ? ' · ' + rv.by : ''}${rv.note ? ' · ' + rv.note : ''}`]
    : s === 'pending' ? ['⏳', '未复核' + (rv.note ? ' · ' + rv.note : '')] : ['❌', `驳回（${s}）${rv.note ? '：' + rv.note : ''}`];
  return `<span class="rvb" style="font-size:11px;margin-left:1px" title="${esc(tip)}">${mark}</span>`;
};
const rvOf = (reviews, scope, x) => reviews ? (reviews[`${scope}::${x}`] || { state: 'pending' }) : null;
const evChip = (x, dir, rv = null) => {
  const local = /^(shots|evidence)\//.test(x);
  const full = local && dir ? join(dir, x) : null;
  const missing = local && dir && !existsSync(full);
  const icon = missing ? '⚠️' : isShot(x) ? '📷' : isMachineEvName(x) ? '🧾' : '📄';
  const cls = missing ? 'miss' : isShot(x) ? 'shot' : isMachineEvName(x) ? 'mach' : '';
  if (!missing && full && isShot(x) && existsSync(full)) {
    return `<code class="ev shot open" data-img="${esc(imgSrc(x, full))}" title="点开看截图">${icon}${esc(x)}</code>${rvBadge(rv)}`;
  }
  if (!missing && full && !isShot(x) && existsSync(full)) {
    const id = stashEvidence(x, full);
    return `<code class="ev ${cls} open" data-ev="${id}" title="点开看内容">${icon}${esc(x)}</code>${rvBadge(rv)}`;
  }
  return `<code class="ev ${cls}" ${missing ? 'title="证据文件不存在"' : ''}>${icon}${esc(x)}</code>${rvBadge(rv)}`;
};
const isMachineEvName = x => /^(evidence|runs)\/.+\.(json|txt|log|ndjson)$/i.test(x);
// ── 状态汇总：一套逻辑，三个粒度共用（整轮 whole / 用例 / 树上每条路线 per-path）──
// 要求：用例树要同时给 whole 状态和 per-path 状态，per-path 还要能附上对状态的解释。
// 所以状态不能只是一个点 —— 每一层都要带 ①几条什么状态 ②没过的那些**为什么**没过。
const ROLL_ORDER = ['fail', 'blocked', 'gap', 'todo', 'skip', 'pass', 'na'];
/** 把一组断言状态卷成一个结论；空集合算 todo（没有断言 ≠ 通过）。 */
function rollup(st) {
  for (const k of ROLL_ORDER) if (st.includes(k)) return k;
  return 'todo';
}
/** 收集一棵子树（或一组用例）的断言状态 + 未通过原因，供三个粒度复用。 */
function tallyOf(walkFn, results) {
  const t = { pass: 0, fail: 0, blocked: 0, gap: 0, todo: 0, skip: 0, na: 0 };
  const st = [], why = new Map();      // 原因 → 命中的断言 id
  walkFn(e => {
    const v = results[e.id] || { status: 'todo' };
    const s = v.status || 'todo';
    t[s] = (t[s] || 0) + 1; st.push(s);
    if (s === 'pass') return;
    const r = s === 'blocked'
      ? (v.blocked_kind === 'capability' ? '验不了 · 我的测试能力缺口'
        : v.blocked_kind === 'dependency' ? '验不了 · 外部依赖阻塞' : '验不了 · 未分类')
      : s === 'fail' ? '与契约不符'
      : s === 'gap' ? `记的是通过，但证据不全（${(v.gaps || []).map(g => GAP_TEXT[g] || g).join('；')}）`
      : s === 'skip' ? '本轮跳过'
      : s === 'na' ? `版本不适用（${v.na_since ? `${v.na_since.component} ≥ ${v.na_since.version}` : '未注明版本'}）` : '还没跑';
    if (!why.has(r)) why.set(r, []);
    why.get(r).push(e.id);
  });
  return { tally: t, agg: rollup(st), why, n: st.length };
}
/** 把多份 tallyOf 结果相加（跨用例汇总的唯一正确方式：各算各的再加，不合并 results）。 */
function sumTallies(parts) {
  const t = { pass: 0, fail: 0, blocked: 0, gap: 0, todo: 0, skip: 0, na: 0 };
  const why = new Map(); let n = 0;
  for (const p of parts) {
    for (const k of Object.keys(t)) t[k] += p.tally[k] || 0;
    n += p.n;
    for (const [r, ids] of p.why) why.set(r, (why.get(r) || []).concat(ids));
  }
  return { tally: t, agg: rollup(Object.keys(t).filter(k => t[k] > 0)), why, n };
}
// 阻塞台账按 case::expect 建索引 —— 每条阻塞本来就写明了它卡的是哪条用例的哪条断言，
// 所以它的家在**树上那条断言旁边**，不是页面底下一张和树互不相干的大表
// （阻塞信息应该长在树上）。
const BLOCKERS = (() => {
  const m = {};
  try {
    for (const f of readdirSync(join(ROOT, 'state', 'blockers'))) {
      if (!f.endsWith('.jsonl')) continue;
      for (const line of readFileSync(join(ROOT, 'state', 'blockers', f), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        let b; try { b = JSON.parse(line); } catch { continue; }
        if (!b.case || !b.expect) continue;
        // 工具关闭的（断言后来记成 pass / fail / na）已经不是阻塞，结论就在断言上，不再挂卡片
        if (b.resolved_by === 'tool') continue;
        (m[`${b.case}::${b.expect}`] ||= []).push(b);
      }
    }
  } catch { /* 没有台账目录就是没有阻塞 */ }
  return m;
})();
const blockerState = b => b.resolved ? ['已解决', 'ok'] : b.answer ? ['已答复', 'ok']
  : b.reported ? ['已提 owner，待答复', 'wait'] : ['⚠️ 还没提给 owner', 'bad'];
/** 一条断言旁边的阻塞卡：卡在什么上 + 要什么才能继续 + 提没提给 owner。 */
function blockerChips(caseName, expectId) {
  const list = BLOCKERS[`${caseName}::${expectId}`] || [];
  if (!list.length) return '';
  return list.map(b => {
    const [txt, cls] = blockerState(b);
    return `<div class="blk-card ${cls}"><span class="blk-h">⛔ ${esc(b.id)} <span class="bs ${cls}">${esc(txt)}</span></span>
      <div class="blk-t">${esc(b.text || '')}</div>
      <div class="blk-u"><b>要什么才能继续</b> ${b.unlock ? esc(b.unlock) : '<b>⚠️ 没写解锁条件</b>'}</div>
      ${b.answer ? `<div class="blk-a"><b>owner 答复</b> ${esc(b.answer)}</div>` : ''}
      ${b.resolved_how ? `<div class="blk-a"><b>怎么解的</b> ${esc(b.resolved_how)}</div>` : ''}</div>`;
  }).join('');
}
const walkExpects = (nodes) => (cb) => (function w(ns) {
  for (const n of ns || []) { (n.expect || []).forEach(cb); w(n.children); }
})(nodes);
/** 状态徽章条：几条路线是什么状态。
 *  ⚠️ 不用 ⬜/⏭️ 这类 emoji —— 本机字体渲染成空方块，`⬜74` 会被读成孤零零的「74」，
 *  `✅100` 更会被读成 `✅00`。一律文字标签 + 颜色，宽一点但读得准。 */

// 证据不全 / 验不了的断言：展开就是取证咨询（判据面 → 常见取证入口 + 每个入口要问清的业务问题），
// 和 acceptkit consult 同一份通识。owner 在这里就能看出执行者缺的是哪块业务知识，直接告诉他
function consultHtml(id, assertText, v) {
  if (!['gap', 'blocked'].includes(v.status) || !assertText) return '';
  const k = consultFor({ assert: assertText, situation: v.status === 'blocked' ? 'blocked' : 'gap', gaps: v.gaps || [] });
  return `<details class="consult"><summary>怎么拿到证据</summary><div class="dim">判据面：${k.faces.map(f => esc(f.label)).join(' / ')}</div><ul>${k.surfaces.map(x => `<li><b>${esc(x.where)}</b>：${esc(x.ask)}</li>`).join('')}</ul><div class="dim">执行者：<code>acceptkit consult ${esc(v.run || '<运行>')} --expect ${esc(id)}</code></div></details>`;
}
const TB_LABEL = { pass: '通过', fail: '失败', blocked: '验不了', gap: '证据不全', todo: '待测', skip: '跳过', na: '版本不适用' };
function tallyBadges(t) {
  return [['pass', 'pass'], ['fail', 'fail'], ['blocked', 'blk'], ['gap', 'fail'], ['todo', 'todo'], ['skip', 'skip'], ['na', 'na']]
    .filter(([k]) => t[k]).map(([k, cls]) => `<span class="tb ${cls}">${TB_LABEL[k]} ${t[k]}</span>`).join('');
}
/** 状态解释行：只在有没过的断言时出现，点名原因与具体是哪几条。
 *  ⚠️ 断言 id 只在**单条用例内**唯一（每条用例都有自己的 E1/E2…）。所以跨用例汇总的那两层
 *  （整轮 / 分组）只报原因与条数，不列 id —— 列了是「E1 E2 … E1 E2 …」这种既长又指不到人的噪音。 */
function whyLine(why, { ids: showIds = true, cap = 24 } = {}) {
  if (!why.size) return '';
  return `<div class="whyl">` + [...why.entries()].map(([r, ids]) => {
    const tail = showIds
      ? ` <span class="dim">${esc(ids.slice(0, cap).join(' '))}${ids.length > cap ? ` …另 ${ids.length - cap} 条` : ''}</span>` : '';
    return `<span class="why"><b>${esc(r)}</b> ${ids.length} 条${tail}</span>`;
  }).join('') + `</div>`;
}
// 节点聚合状态：子树里任一 fail→fail；有 blocked→blocked；有 todo→todo；全 pass→pass
function nodeAgg(node, results) {
  return tallyOf(walkExpects([node]), results).agg;
}
// ---------- 操作集：用例只说【做什么】，各平台各自说【怎么做】 ----------
// 操作集要有独立页面，用例里引用到的地方是超链接，像 wiki 的关键词引用。
// 这样三件事同时成立：跨平台复用同一条规格、操作怎么做只有一处定义、某平台缺实现在建用例时就显形。
const OPS = (() => {
  const f = join(ROOT, 'ops', 'registry.json');
  try { return JSON.parse(readFileSync(f, 'utf8')).ops || {}; } catch { return {}; }
})();

/** 用例里的操作引用 —— 渲染成可点的关键词，点了跳到操作集那一条。 */
function opRef(opId, platform) {
  if (!opId) return '';
  const o = OPS[opId];
  if (!o) return `<span class="opref bad" title="操作库里没有这一条">⚠ ${esc(opId)}</span>`;
  // 只有 平台@宿主 配方的操作在该平台也算有做法（具体哪个宿主能做，看操作卡片）
  const r = (o.platforms || {})[platform || ''] || Object.entries(o.platforms || {}).find(([k, x]) => k.split('@')[0] === platform && !x.absent)?.[1];
  const miss = !r ? ' bad' : '';
  const tip = r ? (r.how || '') : `${platform} 侧还没有这个操作的实现`;
  return `<a class="opref${miss}" href="#run=ops" data-op="${esc(opId)}" title="${esc(tip)}">🔗 ${esc(o.title)}</a>`;
}

function renderOps() {
  const ids = Object.keys(OPS);
  if (!ids.length) return '<div class="meta">操作库为空（ops/registry.json）</div>';
  const cards = ids.map(id => {
    const o = OPS[id];
    const plats = Object.entries(o.platforms || {});
    const have = plats.filter(([, r]) => r && !r.absent).map(([k]) => k.split('@')[0]);
    const miss = ['ios', 'android'].filter(p => !have.includes(p));
    const rows = plats.map(([plat, r]) => {
      // steps 是「傻瓜式」那一层：编号 + 怎么做 + 配图。其余键仍按原样列出。
      const stepsHtml = Array.isArray(r?.steps) && r.steps.length
        ? `<ol class="opsteps">` + r.steps.map(s =>
            `<li><b>${esc(s.do || '')}</b><div class="ophow">${esc(s.how || '')}</div>` +
            (s.shot ? `<img class="opshot" src="${imgSrc(s.shot, join(ROOT, s.shot))}" loading="lazy">` : '') +
            `</li>`).join('') + `</ol>`
        : '';
      const body = stepsHtml + Object.entries(r || {}).filter(([k]) => k !== 'steps').map(([k, v]) =>
        `<div class="opkv"><code>${esc(k)}</code> ${esc(Array.isArray(v) ? v.map(e => e && typeof e === 'object' ? JSON.stringify(e) : String(e)).join('  ') : v && typeof v === 'object' ? JSON.stringify(v) : String(v))}</div>`).join('');
      return `<div class="opplat"><div class="opplat-h">${esc(plat)}${r && r.absent ? ' <span class="bk">缺实现</span>' : ''}</div>${body}</div>`;
    }).join('');
    // 谁引用了这条操作 —— 反向索引，等于 wiki 的「链入页面」
    const users = [];
    for (const d of demandList) for (const c of d.cases) {
      walkTree(c.tree || [], (n) => { if (n.op_id === id) users.push(`${c.case}`); });
    }
    const uniq = [...new Set(users)];
    return `<div class="opcard" id="op-${esc(id)}">
      <div class="oph"><b>${esc(o.title)}</b> <code>${esc(id)}</code>
        ${miss.length ? `<span class="bk">${esc(miss.join(','))} 侧缺实现</span>` : '<span class="pill pass">两端都有</span>'}</div>
      <div class="opwhy">${esc(o.why || '')}</div>
      ${rows}
      ${o.notes ? `<div class="opwhy">备注：${esc(o.notes)}</div>` : ''}
      ${Array.isArray(o.pitfalls) && o.pitfalls.length ? `<div class="oppit"><b>坑</b><ul>${o.pitfalls.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      <div class="opusers">被引用：${uniq.length ? uniq.map(u => `<code>${esc(u)}</code>`).join(' ') : '<span class="dim">（还没有用例引用它）</span>'}</div>
    </div>`;
  }).join('');
  return `<div class="meta"><b>操作集</b> —— 用例只说<b>做什么</b>，各平台各自说<b>怎么做</b>。
    用例里带 🔗 的地方点进来就是这一页对应的条目。<br>
    某个操作在某平台没有实现，会在这里直接标出来 —— 那是「这条用例在那个平台跑不了」的<b>提前预警</b>，
    而不是等跑到一半才发现。</div>${cards}`;
}

// 结论树（c.claims）：给人读的那一棵 —— 根是要证明什么，往下分几方面，叶子挂证实它的断言（只显示一句话）。
// 每个节点的状态按它下面全部断言汇总；没证实的点名原因。操作树在它下面，给执行者按顺序跑
function renderClaimMap(c, results = {}, gaps = []) {
  if (!(c?.claims || []).length) return '';
  const byId = new Map(); walkExpects(c.tree || [])(e => byId.set(e.id, e));
  const node = cl => {
    const ids = [...new Set(claimExpectIds(cl))];
    const roll = tallyOf(cb => ids.forEach(id => byId.has(id) && cb(byId.get(id))), results);
    const bad = gaps.find(g => g.startsWith(`「${cl.text}」`));
    const leaves = (cl.proved_by || []).map(id => { const e = byId.get(id), v = results[id] || { status: 'todo' };
      return `<li class="cm-as st-${esc(v.status)}">${ICON[v.status] || '·'} <code class="aid">${esc(id)}</code> ${esc(e ? e.assert : '（不是本用例的断言）')}</li>`; }).join('');
    return `<li class="cm-n"><div class="cm-h"><span class="dot ${statusClass(roll.agg)}"></span> <b>${esc(cl.text)}</b> ${roll.n ? `<span class="pstat">${tallyBadges(roll.tally)}</span>` : ''}`
      + `${bad ? ` <span class="dim">${esc(bad.replace(`「${cl.text}」`, ''))}</span>` : ''}</div>`
      + `<ul class="cm">${(cl.children || []).map(node).join('')}${leaves}</ul></li>`;
  };
  return `<div class="rule cmap"><div class="rk">🧭 结论树：这条用例要证明什么、分哪几方面、每方面由哪几条断言证实</div><ul class="cm cm-root">${c.claims.map(node).join('')}</ul></div>`;
}
// 断言下面折叠着的两样：技术细节（读数位置、依据）与修订记录 —— 给执行者和复核人，owner 默认不用看
const assertExtras = e => {
  const hist = [].concat(e.history || []);
  return (e.detail ? `<details class="exd"><summary class="dim">技术细节</summary><div class="exd-b">${esc(e.detail).replace(/\n/g, '<br>')}</div></details>` : '')
    + (hist.length ? `<details class="exd"><summary class="dim">修订记录 ${hist.length} 条</summary>${hist.map(h => `<div class="exd-b">${typeof h === 'string' ? esc(h) : `<b>${esc(h.at || '')}</b> ${esc(h.text || '')}`}</div>`).join('')}</details>` : '');
};

function renderTree(nodes, results, steps, dir, prefix = 'n', casePlatform = '', reviews = null, caseName = '') {
  return `<ul class="tree">` + (nodes || []).map((n, i) => {
    const nodeId = `${prefix}${i + 1}`;
    // per-path 状态：这条路线下面几条断言、各是什么状态、没过的为什么没过
    const roll = tallyOf(walkExpects([n]), results);
    const agg = roll.agg;
    const tags = Object.entries(n.tags || {}).map(([k, v]) => `<code class="tag">${esc(k)}:${esc(v)}</code>`).join(' ');
    const st = steps[nodeId];
    const stepLine = st && (st.evidence || []).length
      ? `<li class="step">🎞️ <span class="dim">过程证据</span> ${(st.evidence || []).map(x => evChip(x, dir, rvOf(reviews, `step:${nodeId}`, x))).join(' ')}${st.note ? `<div class="ac">${esc(st.note)}</div>` : ''}</li>` : '';
    const asserts = (n.expect || []).map(e => {
      const v = results[e.id] || { status: 'todo' };
      // ⛔ 要说清是谁的问题：能力缺口 = 该修工具；依赖阻塞 = 该上报。两者都不是「被测行为失败」。
      const bk = v.blocked_kind === 'capability'
        ? '<span class="bk cap">验不了 · 我的测试能力缺口</span>'
        : v.blocked_kind === 'dependency' ? '<span class="bk dep">验不了 · 外部依赖阻塞</span>'
        : (v.status === 'blocked' ? '<span class="bk">验不了 · 未分类</span>' : '');
      // 走的是哪条路：界面验证人能直接看图确认；命令行验证带上「为什么界面上看不到」
      const via = viaOf(e), viaTag = via === 'ui' ? `<span class="via ui">${VIA_LABEL.ui}</span>` : `<span class="via cli" title="${esc(e.why_not_ui || '')}">${VIA_LABEL[via]} · ${esc(String(e.why_not_ui || '没写理由').slice(0, 40))}</span>`;
      return `<li class="as-li st-${v.status}">${ICON[v.status] || '·'} <code class="aid">${esc(e.id)}</code> ${esc(e.assert)} ${viaTag} ${bk}` + assertExtras(e) +
        oracleLine(e) +
        (e.expect_data ? `<div class="exd"><b>预期</b> <code>${esc(e.expect_data)}</code></div>` : '') +
        // 「怎么观测才算 pass/fail」—— observe 是可执行规格（acceptkit observe 照它跑）；只有 machine 文本的如实标出未机判化
        (e.observe ? `<div class="exd"><b>观测</b> <code>${esc(fmtObserve(e.observe))}</code></div>`
          : e.machine ? `<div class="exd"><b>观测</b> <span class="dim">（文本，未机判化）</span> ${esc(e.machine)}</div>` : '') +
        (v.actual ? `<div class="ac"><b>实际</b> ${esc(v.actual)}</div>` : '') +
        // finding 可以很长（一条被驳回的复核意见几千字都有）。整段铺开会把它上面的
        // 断言/实际/证据全部挤出视野 —— 超过阈值就折叠，标题留够判断要不要点开。
        (v.finding ? (String(v.finding).length > 160
          ? `<details class="findd"><summary><span class="find">${esc(String(v.finding).slice(0, 140))}…</span> <span class="dim">展开全文（${String(v.finding).length} 字）</span></summary><div class="find">${esc(v.finding)}</div></details>`
          : ` <span class="find">${esc(v.finding)}</span>`) : '') +
        ((v.evidence || []).length ? `<div class="evs">${v.evidence.map(x => evChip(x, dir, rvOf(reviews, e.id, x))).join(' ')}</div>` : '') +
        blockerChips(caseName, e.id) + `</li>`;
    }).join('');
    // 条件 / 说明 / 具体输入 —— QA 那套用例的三件套：这一支在什么条件下成立、
    // 为什么这么判、以及可以直接复制去执行的输入。没有 data 的节点照旧渲染。
    const givenLine = n.given ? `<div class="given"><span class="glbl">条件</span> ${esc(n.given)}</div>` : '';
    const noteLine = n.note ? `<div class="nnote">${esc(n.note)}</div>` : '';
    const dataLine = n.data
      ? `<div class="ndata"><span class="glbl">输入</span><pre>${pretty(n.data)}</pre></div>` : '';
    return `<li class="node st-node-${agg}"><div class="nhead"><span class="dot ${statusClass(agg)}"></span>` +
      `<code class="nid">${nodeId}</code> <b>${esc(n.op)}</b> ${tags} ${opRef(n.op_id, casePlatform)}` +
      (roll.n ? ` <span class="pstat">${tallyBadges(roll.tally)}</span>` : '') + `</div>` +
      whyLine(roll.why) + givenLine + noteLine + dataLine +
      `<ul class="inner">${stepLine}${asserts}</ul>` +
      (n.conclusion ? `<div class="concl">⇒ ${esc(n.conclusion)}</div>` : '') +
      (n.children?.length ? renderTree(n.children, results, steps, dir, `${nodeId}.`, casePlatform, reviews, caseName) : '') + `</li>`;
  }).join('') + `</ul>`;
}


// ---------- 步骤视图：在什么配置下 → 做了哪几步（每步怎么触发） → 每步看到什么 ----------
// 读的人一眼要看清三件事，不用读一段段原文：配置是有名字的一份（点开看每一项）；步骤一行一件事，
// 挂了操作的点开就是那串具体步骤、要填的值单列；预期一句话，结果和证据挂在它后面。原文、观测规格、证据细节在下面的完整操作树里。
const TRIG = { real: ['真实', 'tr-real', '经真实用户 / app 路径触发'], 'mock-global': ['mock 全局', 'tr-mock', '只 mock 了全局信号'],
  injected: ['注入', 'tr-inj', '构造好的输入直接交给判定入口：只验了判定那一段'], unknown: ['说不清', 'tr-unk', '没说清怎么触发：不算真实'] };
function cfgChip(id) {
  const s = CFGSETS[id];
  if (!s) return `<span class="cfg bad" title="配置集里没有这一份">⚠ ${esc(id)}</span>`;
  return `<details class="cfg"><summary>${esc(s.title || id)} <span class="dim">${s.items.length} 项</span></summary><table class="tbl cfgt">${s.items.map(x =>
    `<tr><td><code>${esc(x.key)}</code></td><td><code>${esc(x.value)}</code></td><td>${x.kind === 'mock' ? '<span class="tr tr-mock">mock</span>' : '<span class="dim">环境</span>'}</td><td class="dim">${esc(x.why || '')}</td></tr>`).join('')}</table></details>`;
}
function fragmentOf(opId, platform, params = {}) {
  const o = OPS[opId]; if (!o) return '';
  const r = (o.platforms || {})[platform || ''] || Object.entries(o.platforms || {}).find(([k, x]) => k.split('@')[0] === platform && !x.absent)?.[1];
  const human = fillHuman(expandHuman(OPS, opId, new Set(), platform), params);
  const ownLines = (() => { const r0 = (o.platforms || {})[platform || '']; return [].concat(r0?.human || o.human || []); })();
  const machine = (r?.steps || []).map(x => typeof x === 'string' ? esc(x) : x?.use ? fragmentOf(x.use, platform, x.params || params) : esc(x?.do || x?.cmd || JSON.stringify(x)));
  const tip = human.length ? human.map((x, i) => `${i + 1}. ${x}`).join('\n') : '还没写人看的步骤';
  const body = (human.length ? `<ol>${(ownLines.length ? ownLines : human).map(x => REF_LINE.test(String(x).trim()) ? `<li>${fragmentOf(String(x).trim().slice(1), platform, params)}</li>` : `<li>${esc(fillHuman([x], params)[0])}</li>`).join('')}</ol>` : '<div class="warnline">还没写人看的步骤：跑过一次后要补（ops set ' + esc(opId) + ' --human …）</div>')
    + (machine.length || r?.how ? `<details class="mach"><summary class="dim">机器做法</summary>${machine.length ? `<ol>${machine.map(x => `<li>${x}</li>`).join('')}</ol>` : `<pre class="ophow">${esc(r.how)}</pre>`}</details>` : '');
  return `<details class="frag"><summary title="${esc(tip)}">🔗 ${esc(o.title)}${human.length ? ` <span class="dim">${human.length} 步</span>` : ' <span class="warnline">没写人看的步骤</span>'}</summary>${body}</details>`;
}
// 用例评审状态：一个标签；悬停 / 点开只列低于门槛的项（人话维度名 + 分数 + 理由 + 改法），2 分的灰字「待跑后补准」，3 分不显示
// 不搜被测代码（界面字状态不进指纹），和 next 同口径
function reviewOf(c) {
  if (c.unexecutable) return { status: 'unexecutable', items: [] };
  const sets = CFGSETS, ctx = { ops: OPS, sets, platform: CR.reviewPlatform(c), inputs: new Map(caseInputs(c, OPS, sets).map(x => [x.id, x.from])), surfaces: surfacesOfCase(ROOT, c.case) };
  let recs = []; try { recs = latestReviewItems(ROOT, c.case); } catch { /* 库读不了就当没评 */ }
  return CR.reviewState(CR.caseCard(c, ctx), recs, { liveCaps: false });
}
const RV_CLS = { pass: 'ok', fail: 'bad', stale: 'warn', draft: 'warn', incomplete: 'warn', unexecutable: 'bad' };
const RV_STATE = { missing: '没评', stale: '用例改过要重评', draft: '只有自评、没盲审', low: '低于门槛', ran: '跑过了还是 2 分' };
// 用例写法盲审（清晰度/可判定性）与「实测执行通过」是两回事：标签一律带「用例」主语，避免和后面的「通过 N」撞词。
const RV_LABEL = { pass: '用例已过审', stale: '用例评审过期', draft: '用例待盲审', incomplete: '用例未审全' };
const RV_TIP = {
  pass: '这条用例本身的清晰度盲审已通过（与实测是否通过无关）',
  fail: '这条用例本身的写法有未通过盲审的项，点开看详情（与实测结果无关）',
  stale: '用例内容改动过，需重新做清晰度盲审',
  draft: '仅有执行者自评，尚未完成独立盲审',
  incomplete: '用例清晰度盲审尚未覆盖全部节点或预期',
};
function clarityChip(c, did = null, { compact = false } = {}) {
  if (c.retired) {
    const rt = typeof c.retired === 'object' ? c.retired : { why: String(c.retired || '') };
    return `<details class="rvchip"><summary><span class="mm-st mm-warn">已退役</span></summary><div class="rv-body">`
      + `<div><b>退役原因：</b>${esc(String(rt.why || '已过期'))}</div>`
      + (rt.replaced_by ? `<div style="margin-top:4px"><b>替代用例：</b><code>${esc(rt.replaced_by)}</code></div>` : '')
      + (rt.at ? `<div class="dim" style="margin-top:4px">退役于 ${esc(String(rt.at).replace('T', ' ').slice(0, 16))}${rt.by ? ` · ${esc(rt.by)}` : ''}</div>` : '')
      + `</div></details>`;
  }
  const st = reviewOf(c);
  if (st.status === 'unexecutable') {
    const ux = c.unexecutable && typeof c.unexecutable === 'object' ? c.unexecutable : { why: String(c.unexecutable || '') };
    const why = String(ux.why || '').trim() || '未填写原因';
    const meta = [ux.at ? `标记于 ${String(ux.at).replace('T', ' ').slice(0, 16)}` : '', ux.run ? `来源运行 ${ux.run}` : ''].filter(Boolean).join(' · ');
    // 怎么处理是执行者的事（补齐 / 换成替代用例 / 移出），owner 只看结果：不给他选项、不给命令（12-01 用户：「这个我做不了决策呀」）
    const done = did ? PLANS.find(p => p.demand === did)?.unexec?.[c.case] : null;
    const decideHtml = done && done.choice === 'keep' && !(ux.at && done.at < ux.at)
      ? `<div class="dim" style="margin-top:6px">执行者在补齐，补好就跑：${esc(done.why_choice || '')}</div>`
      : `<div class="dim" style="margin-top:6px">执行者会处理：补得齐就补齐再跑；已有别的用例验到同样的东西就换掉；这次确实验不了就移出并在报告里列为没覆盖。处理结果记在「批准与改动记录」，不需要你定。</div>`;
    return `<details class="rvchip"><summary><span class="mm-st mm-bad">不可执行</span></summary><div class="rv-body">`
      + `<div><b>为什么跑不了：</b>${esc(why)}</div>`
      + (meta ? `<div class="dim" style="margin-top:4px">${esc(meta)}</div>` : '')
      + (ux.fix ? `<div style="margin-top:4px"><b>要补：</b>${esc(ux.fix)}</div>` : '')
      + decideHtml
      + `</div></details>`;
  }
  const bad = st.items.filter(i => i.state === 'low' || i.state === 'ran').sort((a, b) => a.score - b.score);
  const label = st.status === 'fail' ? `用例评审未过 ${bad.length} 处` : (RV_LABEL[st.status] || CR.STATUS_LABEL[st.status]);
  const tip = RV_TIP[st.status] || '';
  // 同一节点下多条预期命中完全相同原因（如 n1.1 下 E1/E2/E3 共享同一根因）时合并为一行并标出全部受影响预期 ID，
  // 避免人眼看到一模一样的 3 条重复项；给 AI 执行的 CLI 修复命令收进折叠区，不裸露在首行标题里。
  const groups = new Map();
  for (const i of bad) {
    const pos = i.pos || i.at || '';
    const key = `${pos}|${i.dim}|${i.score}|${String(i.reason || '').trim()}`;
    const g = groups.get(key) || groups.set(key, { pos, dim: i.dim, score: i.score, reason: String(i.reason || '').trim(), ats: [], fixes: new Set() }).get(key);
    if (i.at && i.at !== pos && !g.ats.includes(i.at)) g.ats.push(i.at);
    if (i.fix) g.fixes.add(i.fix);
  }
  const allFixes = [...new Set(bad.map(i => i.fix).filter(Boolean))];
  const rows = [...groups.values()].slice(0, 8).map(g => {
    const loc = g.ats.length ? `${g.pos}（${g.ats.join('、')}）` : g.pos;
    return `<li><b>${esc(loc)}</b> ${esc(CR.DIM_LABEL[g.dim])} <b>${g.score}/3</b>：${esc(g.reason.slice(0, 140))}${g.reason.length > 140 ? '…' : ''}</li>`;
  }).join('');
  const fixBox = allFixes.length
    ? `<details class="rv-fix"><summary class="dim">给 AI 的修复命令（${allFixes.length} 条）</summary><pre class="flist">${esc(allFixes.join('\n'))}</pre></details>` : '';
  const other = Object.entries(st.counts).filter(([k, v]) => v && RV_STATE[k] && k !== 'low' && k !== 'ran').map(([k, v]) => `${RV_STATE[k]} ${v}`).join(' · ');
  const twos = st.items.filter(i => i.state === 'ok' && i.score === 2).length;
  // 在需求页用例列表（compact）里，「用例本身已过审」是正常静默态，不贴标签以免和后面的「通过 N」（实测结果）互相干扰；仅异常状态亮标
  if (compact && st.status === 'pass' && !rows && !other) {
    return twos ? `<span class="dim" title="用例本身已过清晰度盲审，有 ${twos} 项 2 分待跑后补准">用例 ${twos} 项待补准</span>` : '';
  }
  if (!rows && !other) return `<span class="mm-st mm-${RV_CLS[st.status]}"${tip ? ` title="${esc(tip)}"` : ''}>${esc(label)}</span>${twos ? ` <span class="dim">${twos} 项待跑后补准</span>` : ''}`;
  return `<details class="rvchip"><summary><span class="mm-st mm-${RV_CLS[st.status]}"${tip ? ` title="${esc(tip)}"` : ''}>${esc(label)}</span></summary><div class="rv-body">${rows ? `<ol>${rows}</ol>` : ''}${other ? `<div class="dim">${esc(other)}</div>` : ''}${twos ? `<div class="dim">${twos} 项 2 分：待跑后补准</div>` : ''}${fixBox}</div></details>`;
}
function renderStepView(c, results = {}, dir = null, reviews = null, { evidence = true, howOf = null, weakOf = null } = {}) {
  // 脑图：前置（配置 + 起点）→ 步骤框（一行一个动作，要填的值跟在后面）→ 预期框（一句话 + 结果 + 证据）。
  // 只在不是真实触发时角上标一个小签（注入 / mock / 没说怎么触发）；编号、观测规格这些给执行者的东西不上脑图，在下面完整操作树里
  const caseDefault = typeof c.input === 'string' ? { from: c.input } : c.input || null;
  const RANK = { real: 0, 'mock-global': 1, unknown: 2, injected: 3 }, worse = (a, b) => RANK[b] > RANK[a] ? b : a;
  const cfgMock = ids => ids.some(k => (CFGSETS[k]?.items || []).some(x => x.kind === 'mock'));
  // 脑图上只标会影响「信不信这条结论」的两种：注入、mock。没写清怎么触发是用例的毛病，归检查（Q31）管，不上脑图
  const TAG = { injected: ['注入', 'tr-inj'], 'mock-global': ['mock', 'tr-mock'] };
  const ST = { pass: ['通过', 'ok'], fail: ['未通过', 'bad'], blocked: ['验不了', 'warn'], gap: ['证据不全', 'warn'], todo: ['待测', 'dim'], skip: ['跳过', 'dim'], na: ['不适用', 'dim'] };
  const par = n => Object.entries(n.params || {}).map(([k, v]) => ` <code>${esc(k)}=${esc(typeof v === 'string' ? v : JSON.stringify(v))}</code>`).join('');
  // 前置框和步骤框同一个画法：挂了操作的，写操作名 + 要填的值，下面把人看步骤逐条编号展开（owner 要一眼看到 1、2、3）；
  // 节点上那句长文案是生成的，有人看步骤时不上看板（owner：「本来也是你生成的，谁才是原话」）。没挂操作的才显示节点文案
  const preLine = (n, strong = true) => {
    const o = n.op_id && OPS[n.op_id];
    if (!o) return `<div class="mm-l">${strong ? `<b>${esc(n.op || '')}</b>` : esc(n.op || '')}${par(n)}</div>`;
    const human = fillHuman(expandHuman(OPS, n.op_id, new Set(), c.platform), n.params || {});
    return `<div class="mm-l">${strong ? `<b>${esc(o.title)}</b>` : esc(o.title)}${par(n)}`
      + (human.length ? `<ol class="mm-presteps">${human.map(x => `<li>${esc(x)}</li>`).join('')}</ol>` : `<div class="dim">${esc(n.op || '')}</div><div class="warnline">这个操作还没写人看的步骤</div>`) + '</div>';
  };
  // 不合规的分组（Q43）在看板上就地标出：只在 plan check 里拦，看板照常画，看着像正常分组（owner：「这种分组怎么还有啊」）
  const groupBad = n => [((n.expect || []).length && !(n.children || []).some(k => k.kind !== 'group')) ? '下面没有步骤，预期对的是哪次输入看不出来' : '', /^[A-Z]{1,2}\d+[A-Z]?\s/.test(String(n.op || '')) ? '名字以编号开头，要写这组在做什么' : ''].filter(Boolean);
  const stepLine = n => n.kind === 'group' ? `<div class="mm-l mm-gt">▸ ${esc(n.op || '')}${groupBad(n).map(x => `<div class="warnline">这个分组${esc(x)}（Q43，要改）</div>`).join('')}</div>` : preLine(n, false);
  const howLook = e => {
    if (e.judge === 'human') return `<div class="mm-how"><div class="mm-k">操作步骤</div>人看：${esc(e.human_why || '')}</div>`;
    const b = e.observe?.by ? (e.observe.by[c.platform] || Object.values(e.observe.by)[0]) : e.observe;
    if (!b) return '';
    const see = [].concat(e.see || []), human = see.length ? see : (() => { const o = OPS[b.op], r0 = (o?.platforms || {})[c.platform || '']; const own = [].concat(r0?.human || o?.human || []); return own.length ? own : expandHuman(OPS, b.op, new Set(), c.platform); })();
    const params = Object.entries(b.params || {}).filter(([, v]) => !/^(\$\^)?$/.test(String(v)));
    const mach = `<details class="mach"><summary class="dim">预期校验方式</summary>${b.op ? `<div>观测：<code>${esc(b.op)}</code></div>` : ''}`
      + (params.length ? `<div>${params.map(([k, v]) => `<code>${esc(k)}=${esc(typeof v === 'string' ? v : JSON.stringify(v))}</code>`).join(' ')}</div>` : '')
      + [].concat(b.guard || []).filter(Boolean).map(g => `<div>前提：${esc(fmtCheck(g))}</div>`).join('') + (b.checks || []).map(ch => `<div>通过条件：${esc(fmtCheck(ch))}</div>`).join('') + `</details>`;
    // 只在电脑上读别的步骤写下的结果文件（Q45）：不是要人在 app 上做的操作，也不是从被测端读的 —— 照实标，不画成操作步骤
    const hostFile = b.op && OPS[b.op] && readsHostFile(OPS[b.op], c.platform, null, b.params || {});
    return `<div class="mm-how"><div class="mm-k">${hostFile ? '读数（在电脑上读结果文件，不在 app 上操作）' : '操作步骤'}</div>${hostFile ? '<div class="dim">读的是之前步骤写进运行目录的文件；是注入工具自己的回执时不算从被测端读（Q45）</div>' : ''}${human.length ? `<ol>${human.map(x => REF_LINE.test(String(x).trim()) ? `<li>${fragmentOf(String(x).trim().slice(1), c.platform, b.params || {})}</li>` : `<li>${esc(fillHuman([x], b.params || {})[0])}</li>`).join('')}</ol>` : '<div class="warnline">没写操作步骤：先写大致的（进哪一页、看什么），跑过后改准</div>'}${mach}</div>`;
  };
  const expBox = e => {
    const v = results[e.id] || { status: 'todo' }, st = ST[v.status] || ST.todo, ev = (v.evidence || []).length;
    const how = howOf && EB_HOW[howOf(e.id)];
    const weak = v.status === 'pass' && weakOf ? (weakOf(e.id) || []) : [];
    const stLbl = weak.length ? '弱通过' : st[0];
    const stCls = weak.length ? 'warn' : st[1];
    const actText = String(v.actual || '').trim();
    const actLbl = v.status === 'blocked' ? '卡在' : v.status === 'gap' ? '缺口' : v.status === 'fail' ? '实际' : '实测';
    const actLimit = v.status === 'pass' ? 140 : 220;
    const actHtml = actText ? `<div class="dim mm-act">${actLbl}：${esc(actText.slice(0, actLimit))}${actText.length > actLimit ? '…' : ''}</div>` : '';
    const gapHtml = v.status === 'gap' && Array.isArray(v.gaps) && v.gaps.length
      ? `<div class="warnline mm-act">证据缺口：${esc(v.gaps.map(g => GAP_TEXT[g] || g).join('；'))}</div>` : '';
    const weakHtml = weak.length ? `<div class="warnline mm-act">精度折损：${esc(weak.join('；'))}</div>` : '';
    return `<div class="mm-box mm-exp mm-${stCls}"><div class="mm-k">预期 <span class="dim">${esc(e.id)}</span></div>`
      + `<div>${esc(e.assert || '').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')}</div>${oracleLine(e)}${e.detail ? `<details class="brief"><summary class="dim">依据</summary><div class="brief-full">${esc(e.detail).replace(/\n/g, '<br>')}</div></details>` : ''}` + howLook(e)
      + `<div class="mm-foot"><span class="mm-st mm-${stCls}">${stLbl}</span>${how ? ` <span class="tb todo">${esc(how)}</span>` : ''}${evidence && ev ? ` <span class="evs">${v.evidence.slice(0, 3).map(x => evChip(x, dir, rvOf(reviews, e.id, x))).join(' ')}${ev > 3 ? ` <span class="dim">+${ev - 3}</span>` : ''}</span>` : ''}`
      + `${gapHtml}${weakHtml}${actHtml}</div></div>`;
  };
  const branch = (steps, exps, eff) => {
    const tag = TAG[eff];
    // 没有步骤（预期直接挂在前置上）：不画空的步骤框
    if (!steps) return `<div class="mm-br"><div class="mm-exps">${exps.map(expBox).join('')}</div></div>`;
    const onlyGroups = steps.every(n => n.kind === 'group');
    return `<div class="mm-br"><div class="mm-box mm-step">${tag && !onlyGroups ? `<span class="tr ${tag[1]} mm-tag">${tag[0]}</span>` : ''}<div class="mm-k">${onlyGroups ? '分组' : '步骤'}</div>${steps.map(stepLine).join('')}`
      + `${steps.some(n => n.note) ? `<details class="sv-note"><summary class="dim">说明</summary>${steps.filter(n => n.note).map(n => `<div>${esc(n.note)}</div>`).join('')}</details>` : ''}</div>`
      + `<div class="mm-exps">${exps.length ? exps.map(expBox).join('') : '<div class="dim">（这一步没有预期）</div>'}</div></div>`;
  };
  // 每个根节点是一组：前置框 = 它的配置 + 它自己这一步；下面每个带预期的节点是一条分支，步骤框列出从根往下到它的每一步
  const groups = (c.tree || []).map(root => {
    const cfgs = [...[].concat(c.config || []), ...[].concat(root.config || [])];
    const rootEff = worse(stepInput(root, OPS, caseDefault).from, cfgMock(cfgs) ? 'mock-global' : 'real');
    const brs = [];
    // 根节点自己的预期：步骤就是前置那一步，不再重复写一遍
    if ((root.expect || []).length) brs.push(branch(null, root.expect, rootEff));
    const walk = (n, path, eff, cfgPath) => {
      const cf = [...cfgPath.filter(k => ![].concat(n.config_unset || []).includes(k)), ...[].concat(n.config || [])];
      const e2 = n.kind === 'group' ? worse(eff, cfgMock(cf) ? 'mock-global' : 'real') : worse(worse(eff, stepInput(n, OPS, caseDefault).from), cfgMock(cf) ? 'mock-global' : 'real');
      const p2 = [...path, n];
      if ((n.expect || []).length) brs.push(branch(p2, n.expect, e2));
      (n.children || []).forEach(ch => walk(ch, (n.expect || []).length ? [] : p2, e2, cf));
    };
    (root.children || []).forEach(ch => walk(ch, [], rootEff, cfgs));
    const preTag = TAG[rootEff];
    return `<div class="mm-g"><div class="mm-box mm-pre">${preTag ? `<span class="tr ${preTag[1]} mm-tag">${preTag[0]}</span>` : ''}<div class="mm-k">前置</div>${cfgs.map(cfgChip).join(' ')}${preLine(root)}`
      + `${root.note ? `<details class="sv-note"><summary class="dim">说明</summary>${esc(root.note)}</details>` : ''}</div><div class="mm-brs">${brs.join('')}</div></div>`;
  });
  return `<div class="mm">${groups.join('')}</div>`;
}

// ---------- 用例与执行（需求页）：这个需求的全部用例，一页看清「验了多少、过了多少、每条怎么操作、每条结果和证据」 ----------
// 上面一行总数（含：有几条走真实路径、几条是注入 —— 注入只验了判定那一段，过了也要打折看）；
// 下面按改动面 → 用例 → 步骤 → 预期；可切「树」/「表格」，可按结果筛、按名字搜。每条预期的结果取这个需求下这条用例最近一次运行。
const EB_ST = { pass: '通过', fail: '未通过', blocked: '验不了', gap: '证据不全', todo: '待测', skip: '跳过', na: '不适用' };
const EB_HOW = { observe: '机判', record: '手记', replay: '回放' };
const ebBadgeCls = k => k === 'pass' ? 'pass' : k === 'fail' ? 'fail' : (k === 'blocked' || k === 'gap') ? 'blk' : 'todo';
function caseAssertSearch(c) {
  const parts = [];
  walkTree(c.tree || [], n => (n.expect || []).forEach(e => parts.push(`${e.id} ${e.assert || ''}`)));
  return parts.join(' ');
}
function renderConfigGroups(plan, runsOf) {
  const groups = new Map(), order = [];
  for (const s of plan?.surfaces || []) for (const name of [...(s.reuse || []), ...(s.new || [])]) {
    const c = ALL_CASES[name]; if (!c || order.some(x => x.name === name)) continue; order.push({ name, c });
  }
  for (const { name, c } of order) (c.tree || []).forEach((root, i) => {
    const ids = [...new Set([...[].concat(c.config || []), ...[].concat(root.config || [])])].sort();
    const key = ids.join('+') || '（没指定配置）';
    (groups.get(key) || groups.set(key, { ids, items: [] }).get(key)).items.push({ name, c, root, i });
  });
  const hasCfg = [...groups.values()].some(g => g.ids.length > 0);
  const worstOf = st => st.includes('fail') ? 'fail' : st.includes('blocked') ? 'blocked' : st.includes('gap') ? 'gap' : st.includes('todo') ? 'todo' : 'pass';
  const statBadges = st => {
    const ct = {}; for (const k of st) ct[k] = (ct[k] || 0) + 1;
    return Object.entries(ct).map(([k, n]) => `<span class="tb ${ebBadgeCls(k)}">${EB_ST[k] || k} ${n}</span>`).join(' ');
  };
  const html = [...groups].map(([key, g]) => {
    const title = g.ids.length ? g.ids.map(id => CFGSETS[id]?.title || id).join(' + ') : key;
    // 同一条用例的多个分支收成一行：标题只写一次，展开后每个分支用它那一步的文字当标签（以前一条用例 14 个分支就重复 14 遍标题，看不出分支差在哪）
    const byCase = new Map(); for (const x of g.items) (byCase.get(x.name) || byCase.set(x.name, []).get(x.name)).push(x);
    const body = [...byCase].map(([name, xs]) => {
      const c = xs[0].c, rs = runsOf(name), last = rs[rs.length - 1], res = last?.res?.results || {};
      const howOf = id => [...(last?.res?.timeline || [])].reverse().find(e => e.id === id)?.how;
      const brs = xs.map(({ root, i }) => { const ids = []; (function w(n) { (n.expect || []).forEach(e => ids.push(e.id)); (n.children || []).forEach(w); })(root);
        const st = ids.map(id => (res[id]?.status && EB_ST[res[id].status]) ? res[id].status : 'todo'); return { root, i, st }; });
      const all = brs.flatMap(b => b.st), worst = worstOf(all);
      const label = root => { const o = root.op_id && OPS[root.op_id]; return o ? `${o.title}${Object.keys(root.params || {}).length ? '：' + Object.values(root.params).map(v => typeof v === 'string' ? v : JSON.stringify(v)).join('，') : ''}` : String(root.op || ''); };
      // 单分支用例展开即见步骤，不再多套一层折叠（L1/L8）
      const inner = brs.length === 1
        ? renderStepView({ ...c, config: [], tree: [{ ...brs[0].root, config: [] }] }, res, last?.dir || null, last?.res?.reviews || null, { howOf })
        : brs.map(({ root, i, st }) => `<details class="eb-br" data-st="${[...new Set(st)].join(' ')}"><summary><span class="eb-st st-${worstOf(st)}">${ICON[worstOf(st)] || '·'}</span> <code class="dim">n${i + 1}</code> ${esc(label(root).slice(0, 80))} ${statBadges(st)}</summary>`
          + renderStepView({ ...c, config: [], tree: [{ ...root, config: [] }] }, res, last?.dir || null, last?.res?.reviews || null, { howOf }) + '</details>').join('');
      return `<details class="eb-case" data-st="${[...new Set(all)].join(' ')}" data-q="${esc(`${name} ${c.title || ''} ${caseAssertSearch(c)}`.toLowerCase())}"><summary><span class="eb-st st-${worst}">${ICON[worst] || '·'}</span> <b>${esc(c.title || name)}</b> ${clarityChip(c, plan?.demand || null, { compact: true })} <code class="dim">${esc(name)}</code> ${brs.length > 1 ? `<span class="dim">${brs.length} 个分支</span> ` : ''}${statBadges(all)} <a class="caselink" href="#run=case:${esc(name)}" title="用例详情">↗</a></summary>${inner}</details>`;
    }).join('');
    return `<div class="eb-sf"><div class="sfc-h">${esc(title)} <span class="dim">${byCase.size} 条用例（${g.items.length} 个分支）—— 配好这一份环境，把下面这些一次跑完</span></div>${g.ids.map(cfgChip).join(' ')}${body}</div>`;
  }).join('');
  return { html, hasCfg };
}
// ── 执行精度信号（结合 result.json 与 SQLite 里的 assessRunPost）──
// 把「通过」分层，避免非真实路径 / 手记未盲审 / 偷换观测读法 / 待升机判混进高可信绿灯。
const registeredObserveOp = (e, plat) => (e?.observe?.by ? (e.observe.by[plat]?.op || Object.values(e.observe.by).find(b => b?.op)?.op) : e?.observe?.op) || null;
const allEvReviewedOk = (eid, v, reviews) => {
  const ev = v?.evidence || [];
  return ev.length > 0 && ev.every(x => rvOf(reviews, eid, x)?.state === 'ok');
};
function runPostSignals(c, last) {
  const drift = new Map();
  let apparatusN = 0, escapeN = 0;
  const upgrade = new Set();
  if (!last?.res) return { drift, apparatusN, escapeN, upgrade };
  const res = last.res, plat = res.platform || c?.platform || '';
  apparatusN = (res.apparatus || []).length;
  walkTree(c?.tree || [], n => (n.expect || []).forEach(e => {
    const v = res.results?.[e.id];
    if (!v) return;
    const want = registeredObserveOp(e, plat), got = v.observed?.op;
    if (want && got && want !== got && ['pass', 'fail'].includes(v.status)) drift.set(e.id, { want, got });
    if (v.status === 'pass' && v.why_manual === 'no_recipe_yet' && !v.observed && !e.observe) upgrade.add(e.id);
  }));
  const post = latestAssessment(ROOT, 'run', last.id, 'post');
  if (post?.items) {
    for (const it of post.items) {
      if (it.level === 'ok') continue;
      if (it.dimension === 'escape') escapeN++;
      if (it.dimension === 'noise' && apparatusN < 3) apparatusN = 3;
    }
  }
  return { drift, apparatusN, escapeN, upgrade };
}
function weakReasonsOf(e, v, { tf, hw, reviews, drift }) {
  if (!v || v.status !== 'pass') return [];
  const out = [];
  if (tf && tf !== 'real') out.push(`非真路径（${(TRIG[tf] || TRIG.unknown)[0]}）`);
  if (hw !== 'observe' && !allEvReviewedOk(e.id, v, reviews)) out.push('手记未盲审');
  if (drift) out.push(`换了读法（${drift.want} → ${drift.got}）`);
  if (v.why_manual === 'no_recipe_yet' && !v.observed && !e.observe) out.push('手记待升机判');
  return out;
}
function renderSurfaceUncovered(did, plan, s) {
  const items = normalizeUncovered(s);
  if (!items.length) return '';
  if (items.length === 1 && items[0].legacy) return `<span class="sfc-unc"><b>没覆盖</b> ${esc(clipStr(items[0].what, 140))}</span>`;
  const fMap = new Map((plan?.findings || []).map(f => [f.id, f]));
  const chips = items.map(u => {
    const f = u.disposition === 'finding' && u.ref ? fMap.get(u.ref) : null;
    const closed = u.disposition === 'other_proof' ? !!u.ref
      : u.disposition === 'accepted_risk' ? !!(u.by && u.quote)
      : u.disposition === 'finding' ? !!(f && (f.decided_by || f.settled)) : false;
    const cls = closed ? 'ub-ok' : u.disposition === 'capability_gap' ? 'ub-bad' : 'ub-warn';
    const lbl = u.disposition === 'finding'
      ? (closed ? `已定 · ${u.ref}` : `待拍板 · ${u.ref}`)
      : `${UNCOVERED_DISPOSITIONS[u.disposition] || u.disposition}${u.ref ? ` · ${u.ref}` : ''}${u.by ? ` · ${u.by}` : ''}`;
    const tag = u.disposition === 'finding' && u.ref && !closed
      ? `<a class="ub ${cls}" href="#run=decide&d=${encodeURIComponent(did)}&f=${encodeURIComponent(u.ref)}">${esc(lbl)}</a>`
      : `<span class="ub ${cls}">${esc(lbl)}</span>`;
    return `<span class="ub-item">${tag} ${esc(clipStr(u.what, 90))}${u.impact ? ` <span class="dim">（${esc(clipStr(u.impact, 60))}）</span>` : ''}</span>`;
  }).join('');
  return `<div class="ub-list"><b class="dim">没覆盖</b> ${chips}</div>`;
}
function renderExecBoard(did, plan, runsOf) {
  const surfaces = plan?.surfaces || [];
  const tally = { pass: 0, fail: 0, blocked: 0, gap: 0, todo: 0, skip: 0, na: 0 }, trig = { real: 0, 'mock-global': 0, injected: 0, unknown: 0 };
  const blockedAt = [];
  const howTally = { observe: 0, record: 0, replay: 0 };
  let softPassTotal = 0;
  const rows = [], blocks = [], seenCases = new Set();
  for (const s of surfaces) {
    // 同一改动面内去重：防止一条用例同时出现在 reuse/new 或重复登记时渲染两份、把总数算重
    const cs = [...new Set([...(s.reuse || []), ...(s.new || [])])];
    const caseBlocks = [];
    for (const name of cs) {
      const c = ALL_CASES[name]; if (!c) { caseBlocks.push(`<div class="dim">${esc(name)}（用例文件不在）</div>`); continue; }
      const firstSeen = !seenCases.has(name);
      seenCases.add(name);
      const rs = runsOf(name), last = rs[rs.length - 1], results = last?.res?.results || {};
      const howOf = id => [...(last?.res?.timeline || [])].reverse().find(e => e.id === id)?.how;
      const trigOf = new Map(caseInputs(c, OPS, CFGSETS).map(x => [x.id, x.from]));
      const sig = runPostSignals(c, last);
      const weakMap = new Map();
      const ct = { pass: 0, fail: 0, blocked: 0, gap: 0, todo: 0, skip: 0, na: 0 };
      let softCt = 0;
      const qParts = [];
      walkTree(c.tree || [], n => (n.expect || []).forEach(e => {
        const st = results[e.id]?.status && EB_ST[results[e.id].status] ? results[e.id].status : 'todo';
        const tf = trigOf.get(e.id) || 'unknown';
        const hw = howOf(e.id);
        const v = results[e.id] || {};
        const weak = st === 'pass' ? weakReasonsOf(e, v, { tf, hw, reviews: last?.res?.reviews, drift: sig.drift.get(e.id) }) : [];
        if (weak.length) { weakMap.set(e.id, weak); softCt++; }
        ct[st]++; qParts.push(`${e.id} ${e.assert || ''}`);
        if (!firstSeen) return;
        tally[st]++; trig[tf]++;
        if (st === 'blocked') blockedAt.push([name, e.id]);
        if (weak.length) softPassTotal++;
        if (st !== 'todo' && hw && hw in howTally) howTally[hw]++;
        const rowSt = weak.length ? `${st} soft` : st;
        rows.push(`<tr class="eb-row" data-st="${rowSt}" data-q="${esc(`${name} ${c.title || ''} ${e.id} ${e.assert || ''}`.toLowerCase())}">`
          + `<td><a class="caselink" href="#run=case:${esc(name)}">${esc(c.title || name)}</a><div class="dim"><code>${esc(name)}</code> · ${esc(s.id)}</div></td>`
          + `<td class="eb-op">${esc(String(n.op || '').slice(0, 60))}</td>`
          + `<td><span class="tr ${(TRIG[tf] || TRIG.unknown)[1]}">${(TRIG[tf] || TRIG.unknown)[0]}</span></td>`
          + `<td><code class="aid">${esc(e.id)}</code> ${esc(e.assert || '').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')}</td>`
          + `<td><span class="eb-st st-${weak.length ? 'soft' : st}">${ICON[st] || '·'} ${weak.length ? '弱通过' : EB_ST[st]}</span>${weak.length ? `<div class="warnline">${esc(weak.join('；'))}</div>` : ''}${v.actual && st !== 'pass' ? `<div class="dim">${esc(String(v.actual).slice(0, 120))}${String(v.actual).length > 120 ? '…' : ''}</div>` : ''}</td>`
          + `<td class="dim">${esc(EB_HOW[hw] || '')}</td>`
          + `<td>${(v.evidence || []).length ? `<div class="evs">${v.evidence.slice(0, 2).map(x => evChip(x, last?.dir, rvOf(last?.res?.reviews, e.id, x))).join(' ')}${v.evidence.length > 2 ? ` <span class="dim">+${v.evidence.length - 2}</span>` : ''}</div>` : '<span class="dim">—</span>'}</td></tr>`);
      }));
      const worst = ct.fail ? 'fail' : ct.blocked ? 'blocked' : ct.gap ? 'gap' : ct.todo ? 'todo' : softCt && ct.pass === softCt ? 'soft' : 'pass';
      const solidCt = Math.max(0, ct.pass - softCt);
      const stList = Object.entries(ct).filter(([, n]) => n).map(([k]) => k);
      if (softCt) stList.push('soft');
      // 互斥展示：通过 = 可信通过，弱通过单列，避免「4 条全是弱通过」同时显示「通过 4」「弱通过 4」让人误以为共 8 条
      const caseBadges = [
        ...(solidCt ? [`<span class="tb pass" title="本轮实测通过的预期条数">通过 ${solidCt}</span>`] : []),
        ...(softCt ? [`<span class="tb blk" title="记了通过但存在非真路径、手记未盲审、换了读法或待升机判">弱通过 ${softCt}</span>`] : []),
        ...Object.entries(ct).filter(([k, n]) => k !== 'pass' && n).map(([k, n]) => `<span class="tb ${ebBadgeCls(k)}">${EB_ST[k]} ${n}</span>`),
      ].join(' ');
      caseBlocks.push(`<details class="eb-case" data-st="${stList.join(' ')}" data-q="${esc(`${name} ${c.title || ''} ${qParts.join(' ')}`.toLowerCase())}">`
        + `<summary><span class="eb-st st-${worst}">${worst === 'soft' ? '<i class="d st-soft" title="弱通过"></i>' : (ICON[worst] || '·')}</span> <b>${esc(c.title || name)}</b> ${clarityChip(c, did, { compact: true })} <code class="dim">${esc(name)}</code> `
        + caseBadges
        + (sig.apparatusN >= 3 ? ` <span class="tb blk" title="取证装置故障次数（事后评价 noise）">装置故障 ${sig.apparatusN} 次</span>` : '')
        + `${[].concat(c.config || []).map(id => ` <span class="dim">${esc(CFGSETS[id]?.title || id)}</span>`).join('')}`
        + `${last ? ` <span class="dim">· 最近 <code>${esc(last.id)}</code></span>` : ' <span class="dim">· 还没跑</span>'} <a class="caselink" href="#run=case:${esc(name)}" title="用例详情">↗</a></summary>`
        + renderStepView(c, results, last?.dir || null, last?.res?.reviews || null, { howOf, weakOf: id => weakMap.get(id) || [] }) + `</details>`);
    }
    const uncHtml = renderSurfaceUncovered(did, plan, s);
    const bound = (s.risk || uncHtml) ? `<div class="sfc-bound">${s.risk ? `<span class="dim"><b>坏了会怎样</b> ${esc(clipStr(s.risk, 120))}</span>` : ''}${uncHtml}</div>` : '';
    blocks.push(`<div class="eb-sf"><div class="sfc-h">${esc(s.id)} ${esc(String(s.change || '').split(/\n|。/)[0])}</div>${bound}${caseBlocks.join('')}</div>`);
  }
  const total = Object.values(tally).reduce((a, b) => a + b, 0), done = total - tally.todo;
  const solidPassTotal = Math.max(0, tally.pass - softPassTotal);
  const pct = n => total ? `${Math.round(n * 1000 / total) / 10}%` : '—';
  const meterCounts = { pass: solidPassTotal, soft: softPassTotal, fail: tally.fail, blocked: tally.blocked, gap: tally.gap, skip: tally.skip, na: tally.na };
  const meterLabels = { ...EB_ST, soft: '弱通过' };
  const SEG = ['pass', 'soft', 'fail', 'blocked', 'gap', 'skip', 'na'];
  const howTxt = Object.entries(howTally).filter(([, n]) => n).map(([k, n]) => `${EB_HOW[k]} <b>${n}</b>`).join('，');
  // 「验不了 N」旁边说清卡在哪件事、谁在推、要不要 owner 做什么（12-01 用户：「这里有 7 个验不了，我作为用户应该怎么办」）。
  // 同一件事常被记成好几条阻塞（解锁条件措辞各异、或写「B1 恢复后重跑」）：按引用的阻塞 / 解锁条件第一句归到一起
  const whyBlocked = (() => {
    if (!blockedAt.length) return '';
    const all = inheritAnswers(Object.values(BLOCKERS).flat().filter(b => b.demand === did && !b.resolved));
    const byId = new Map(all.map(b => [b.id, b]));
    const head1 = s => String(s || '').split(/[，,；;。：:]/)[0].trim();
    const rootOf = b => { const ref = /\bB(\d+)\b/.exec(b.unlock || ''); const r = ref && byId.get(`B${ref[1]}`); return r && r !== b ? r : b; };
    const groups = new Map();
    for (const [cn, eid] of blockedAt) {
      const b = all.filter(x => x.case === cn && x.expect === eid).pop();
      const root = b ? rootOf(b) : null, key = root ? head1(root.unlock) || root.id : '';
      const g = groups.get(key) || groups.set(key, { root, bs: [], n: 0 }).get(key); g.n++; if (b) g.bs.push(b);
      // 用最早记的那条讲原因：后记的常是「撤回 / 重跑时」顺手记的，说明写的是过程不是原因
      if (root && g.root && Number(root.id.slice(1)) < Number(g.root.id.slice(1))) g.root = root;
    }
    // 同一个原因（根阻塞说明的第一句）的几组再并一次
    const merged = new Map();
    for (const g of groups.values()) { const k = g.root ? head1(g.root.text) : ''; const m = merged.get(k) || merged.set(k, { root: g.root, bs: [], n: 0 }).get(k); m.n += g.n; m.bs.push(...g.bs); }
    const aiLive = listLoopBindings(ROOT).some(b => b.demand === did && !b.key.startsWith('told:')) || waitAlive(ROOT, did);
    const blkOpt = loadOptimizeState(ROOT).blockers?.[did] || null;
    // 阻塞项 → 它现在挂在谁的卡片上（一份计算：和「等你处理」读的是同一批卡片）
    const blkWho = new Map();
    for (const c of cardsOf(did)) for (const id of [].concat(c.blockers || c.blocker || [])) if (blkWho.get(id) !== 'owner') blkWho.set(id, c.who);
    const rows = [...merged.values()].map(g => {
      if (!g.root) return `<div><b>${g.n} 条</b>没记卡在哪：${aiLive ? '执行者正在补记，不用你做什么' : '当前无 AI 在跑，待执行者恢复后补记'}</div>`;
      // 谁在推只看 next 的卡片（who，core/next.mjs whoOf），不从阻塞项字段自己推：
      // 以前拿 b.reported 当「等你拍板」，而执行者自己的能力缺口也会 reported，于是这里写「需要你拍板」、上面写「没有要你做的事」
      const waitOwner = g.bs.some(b => blkWho.get(b.id) === 'owner');
      const ownGap = !waitOwner && g.bs.some(b => blkWho.get(b.id) === 'exec' && !b.answer);
      const answered = g.bs.some(b => b.answer);
      const who = waitOwner ? '<b>需要你拍板</b>：已上升到上面「等你处理」里，一次答完'
        : ownGap ? (aiLive ? '执行者在补，<b>不用你做什么</b>' : '执行者的活，<b>不用你做什么</b>；当前无 AI 在跑，恢复 AI 会话后会接着做')
        : answered ? (aiLive ? '执行者在推，<b>不用你做什么</b>（你已答过让它处理）' : '执行者在推，<b>不用你做什么</b>（你已答过；恢复 AI 会话后会按答复重测）')
        : blkOpt?.status === 'running' ? '⚙ <b>正在后台研判</b>是否需要你拍板…'
        : aiLive ? '执行者正在处理，<b>不用你做什么</b>'
        : '<b>当前无 AI 在跑</b>（若属工具能力缺口，需恢复 AI 会话处理；若属外部阻塞，系统会在后台自动上升到「等你处理」）';
      return `<div><b>${g.n} 条</b>卡在：${esc(clipStr(head1(g.root.text) || g.root.text, 60))}。要等：${esc(clipStr(head1(g.root.unlock), 60))}。${who}</div>`;
    });
    return `<div class="eb-why">${rows.join('')}</div>`;
  })();
  const head = `<div class="eb-head"><div class="eb-prog"><div class="eb-num"><b>${done}</b><span>/ ${total} 条已执行（${pct(done)}）</span></div>`
    + `<div class="eb-meter" role="img" aria-label="已执行 ${done}/${total}">${SEG.filter(k => meterCounts[k]).map(k => `<i class="st-${k}" style="width:${total ? meterCounts[k] * 100 / total : 0}%" title="${meterLabels[k]} ${meterCounts[k]}"></i>`).join('')}</div>`
    + `<ul class="eb-leg">${[...SEG, 'todo'].filter(k => (k === 'todo' ? tally.todo : meterCounts[k]) || ['pass', 'fail', 'todo'].includes(k)).map(k => {
        const n = k === 'todo' ? tally.todo : meterCounts[k];
        const tip = k === 'soft' ? ' title="记了通过但存在非真路径、未盲审手记、换了读法或待升机判"' : '';
        return `<li${tip}><i class="d st-${k}"></i>${meterLabels[k]}<b>${n}</b></li>`;
      }).join('')}</ul></div>`
    + `<div class="eb-trig"><div>怎么触发：${['real', 'mock-global', 'injected', 'unknown'].filter(k => trig[k]).map(k => `<span class="${k === 'real' ? '' : 'warn'}" title="${esc(TRIG[k][2])}">${TRIG[k][0]} <b>${trig[k]}</b></span>`).join('，') || '还没有'}</div>`
    + (howTxt ? `<div>怎么判的：${howTxt}</div>` : '')
    + (trig.injected ? `<div class="warn">注入的只验了判定那一段，过了也要打折看</div>` : '') + `</div></div>` + whyBlocked;
  const cfg = renderConfigGroups(plan, runsOf);
  const bar = `<div class="eb-bar"><div class="eb-seg" role="tablist"><button class="eb-v on" data-v="tree">按改动面</button>${cfg.hasCfg ? '<button class="eb-v" data-v="cfg">按配置</button>' : ''}<button class="eb-v" data-v="table">表格</button></div>`
    + `<input class="eb-q" placeholder="搜用例名、编号、断言"/>`
    + `<select class="eb-f"><option value="">全部结果</option>${Object.keys(EB_ST).map(k => `<option value="${k}">${EB_ST[k]}</option>`).join('')}<option value="soft">弱通过</option></select></div>`;
  return `<div class="eb" data-did="${esc(did)}">${head}${bar}<div class="eb-tree">${blocks.join('')}</div>${cfg.hasCfg ? `<div class="eb-cfg" hidden>${cfg.html}</div>` : ''}`
    + `<div class="eb-table" hidden><table class="tbl"><thead><tr><th>用例</th><th>步骤</th><th>怎么触发</th><th>预期</th><th>结果</th><th>怎么判的</th><th>证据</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></div>`;
}

// ---------- 一次「执行」= 左侧一行 ----------
// 组织结构（不要按「每个用例的每次 run 各一行」摊在左边 —— 那样同一轮验收会被拆成很多行，
// 需求页还得靠链接互跳到别的 run，那个跳转就是不对的地方）：
//   ① 每提一个验收/复现需求、执行一次 = 一条总记录 = 左侧一行
//   ② 一次执行里验收 X 条用例，X 条按模块分成 Y 组（覆盖率一组、策略回归一组…）
//   ③ 组里才是精细的：输入什么 / 操作什么 / 预期什么 / 实际什么
//   ④ 用例可复用；但结果与证据属于「这一次执行」
// 所以：面板自包含，不出现跨执行的跳转链接；同一用例在本次执行里跑了多轮，
// 取最新一轮为结果，早先几轮只作为「本次执行内的重试」留痕，不另开页。
// 一个用例 = 树上一个可展开节点（不要独立标题、不要「未分组」桶）。
// summary 行自带 ①状态点 ②断言计数徽章 ③日期/run —— 折叠着也能看出这条用例跑成什么样；
// 展开才是逐条路线（per-path 状态 + 没过的原因）与证据。
function caseTreeNode(c, runsOfCase, { compact = false } = {}) {
  const rs = runsOfCase || [];
  const latest = rs.length ? rs[rs.length - 1] : null;
  const results = latest?.res?.results || {};
  const steps = latest?.res?.steps || {};
  const reviews = latest?.res?.reviews || null;
  const dir = latest?.dir || null;
  const roll = tallyOf(walkExpects(c.tree || []), results);
  // 日期只认真的日期。以前无脑 `(started_at || run_id).slice(0,10)`，而 run id 不一定是
  // 日期打头（如 `smoke-login-…`），于是树上出现一个叫「smoke-logi」的「日期」。
  const DATE_RE = /^\d{4}-\d{2}-\d{2}/;
  const dates = rs.map(r => {
    const t = r.res?.started_at || r.res?.recorded_at || '';
    if (DATE_RE.test(t)) return t.slice(0, 10);
    if (DATE_RE.test(r.id || '')) return r.id.slice(0, 10);
    try { return statSync(join(r.dir, 'result.json')).mtime.toISOString().slice(0, 10); } catch { return ''; }
  }).filter(Boolean);
  const dateTxt = dates.length
    ? `${dates[0]}${dates.length > 1 ? ` … ${dates[dates.length - 1]}（${dates.length} 次）` : ''}`
    : (rs.length ? '跑过（无日期）' : '未跑');
  const verdict = latest?.res?.verdict;
  const gaps = latest?.meta?.evidence_gaps || 0;

  // 画廊：只展示被断言/步骤引用、且没被复核驳回的图（孤儿图折叠留档，不冒充「现场截图」）
  let gallery = '', orphansHtml = '';
  if (latest) {
    const rvs = reviews || {};
    const alive = (scope, x) => { const st = rvs[`${scope}::${x}`]?.state; return !st || st === 'ok' || st === 'pending'; };
    const refd = new Set([
      ...Object.entries(results).flatMap(([id, v]) => (v.evidence || []).filter(x => alive(id, x))),
      ...Object.entries(steps).flatMap(([sid, st]) => (st.evidence || []).filter(x => alive(`step:${sid}`, x)))]);
    // 图按身份分三档（不分档的话画廊里各种来路的截图混在一起，读不出哪张是证据）：
    //   判定图 = observe UI 通道产出 / 判定卡 → 主画廊；过程截图（acceptkit shot）→ 折叠「过程」；
    //   手工截图（没有工具痕迹）→ 折叠「不作证据」。孤儿图照旧折叠留档。
    const KIND_LABEL = { ui_observe: '📱 观测截图', card: '🧾 判定卡', process: '🎞 过程', unverified: '⚠️ 手工' };
    const kindOf = s => imageKind(latest.dir, s.rel.replace(`runs/${latest.id}/`, '')) || 'unverified';
    const cell = s => `<figure class="gcell k-${kindOf(s)}"><img loading="lazy" src="${imgSrc(s.rel, s.path)}" alt="${esc(s.name)}"/><figcaption>${KIND_LABEL[kindOf(s)] || ''} ${esc(s.name)}</figcaption></figure>`;
    const isRef = s => refd.has(s.rel.replace(`runs/${latest.id}/`, ''));
    const refShots = latest.shots.filter(isRef);
    const judged = refShots.filter(s => ['ui_observe', 'card'].includes(kindOf(s)));
    const proc = refShots.filter(s => kindOf(s) === 'process');
    const manual = refShots.filter(s => kindOf(s) === 'unverified');
    gallery = judged.map(cell).join('');
    const orphans = latest.shots.filter(s => !isRef(s));
    orphansHtml = (proc.length ? `<details><summary class="dim">🎞 过程截图 ${proc.length} 张（acceptkit shot：证明 app 在跑、停在哪页；不是判定证据）</summary><div class="gal">${proc.map(cell).join('')}</div></details>` : '')
      + (manual.length ? `<details><summary class="dim">⚠️ 手工截图 ${manual.length} 张（没有任何工具痕迹：不知道哪台机器、哪个 pid、读到了什么 —— 不作证据）</summary><div class="gal">${manual.map(cell).join('')}</div></details>` : '')
      + (orphans.length ? `<details><summary class="dim">另有 ${orphans.length} 张图没有被断言/步骤引用、或已被复核驳回（仅留档，不是结果证据）</summary><div class="gal">${orphans.map(cell).join('')}</div></details>` : '');
  }

  const cg = latest ? claimGaps(c || {}, latest.res || {}) : [];
  const claims = renderClaimMap(c || {}, results, cg);
  const retries = rs.slice(0, -1);
  const gates = (latest?.meta?.gates || []).map(g => `<code>${esc(g.action)} → ${esc(g.verdict)}</code>`).join(' ');

  return `<details class="ctree st-${roll.agg}" id="case-node-${esc(c.case)}">
    <summary><span class="dot ${statusClass(roll.agg)}"></span>
      <span class="ct-t">${esc(c.title || c.case)}</span>
      <code class="ct-id">${esc(c.case)}</code>
      <span class="pstat">${roll.n ? tallyBadges(roll.tally) : '<span class="tb todo">无断言</span>'}</span>
      ${latest && latest.shots.length ? `<span class="tb shot">📷${latest.shots.length}</span>` : ''}
      <span class="dim ctree-d">${esc(dateTxt)}${latest ? ` · <code>${esc(latest.id)}</code>` : ''}${verdict ? ` · ${esc(verdict)}` : ''}</span>
      ${gaps ? `<span class="tb fail">证据缺口 ${gaps}</span>` : ''}
      ${latest?.meta?.apparatus ? `<span class="tb todo" title="取证手段自己坏了的次数：不计入结论，但报告的可信度按它折价">🔧 装置故障 ${latest.meta.apparatus}</span>` : ''}
      <a class="caselink" href="#run=case:${esc(c.case)}" title="打开用例详情">↗</a></summary>
    <div class="ctree-b">
      ${whyLine(roll.why)}
      ${retries.length ? `<div class="dim">本次执行内重试 ${retries.length} 轮：${retries.map(r => `<code>${esc(r.id)}</code>`).join(' ')} —— 下面是最后一轮的结果</div>` : ''}
      ${!compact && c.rule ? `<div class="rule"><div class="rk">📐 判定依据（写用例的人定的：预期从哪来、什么情况算失败）</div>${esc(c.rule).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>')}</div>` : ''}
      ${!compact && c.report ? `<div class="rep">${Object.entries(c.report).map(([k, v]) => `<div><span class="k">${esc(k)}</span>${esc(v)}</div>`).join('')}</div>` : ''}
      ${!compact ? claims : ''}
      ${gallery ? `<details class="galwrap" open><summary><b>📷 判定图</b> <span class="dim">observe 截图 / 判定卡 · 点开大图</span></summary><div class="gal">${gallery}</div></details>` : ''}
      ${renderStepView(c, results, dir, reviews)}
      <details class="fulltree"><summary class="dim">完整操作树（原文、观测规格、过程证据）</summary>${renderTree(c.tree || [], results, steps, dir, 'n', c.platform || '', reviews, c.case)}</details>
      ${!compact && dir ? runExtras(dir) : ''}
      ${gates ? `<div class="dim">⛔ 过闸留痕 ${gates}</div>` : ''}
      ${orphansHtml}
    </div></details>`;
}

function renderExecPanel(ex, first) {
  // ── whole 状态：整轮一个结论，按**断言**算，不是按用例的 verdict 算 ──
  // 按 verdict 算会把「一条用例里 9 条没跑、1 条过」读成「通过」；按断言算才是真实覆盖。
  // ⚠️ 断言 id 只在**单条用例内**唯一（每条用例都有自己的 E1..E10）。
  // 以前这里把各用例的 results 合并成一个字典再统计 —— 后一条用例的 E1 会覆盖前一条的 E1，
  // 于是「通过 4 条」被吃成「通过 0 条」。正解是逐用例各算各的，再把计数相加。
  const whole = sumTallies(ex.cases.map(({ c, rs }) =>
    tallyOf(walkExpects(c.tree || []), rs[rs.length - 1]?.res?.results || {})));
  // 标题按**最严重**的状态取名会误导：94 条里 74 条压根没跑、20 条验不了时，
  // rollup 是 blocked，写成「有验不了的」听起来像「试过了但办不到」——把「根本没试」藏了起来。
  // 所以标题先报完成度（通过几条 / 共几条），再点名占比最大的未完成项。
  const wholeTxt = (() => {
    if (!whole.n) return '没有断言';
    const t = whole.tally;
    if (t.pass === whole.n) return `全部通过（${whole.n}/${whole.n}）`;
    if (t.pass + t.na === whole.n) return `全部通过（${t.pass} 条），另 ${t.na} 条版本不适用`;
    const rest = [['fail', '失败'], ['blocked', '验不了'], ['todo', '没跑'], ['skip', '跳过'], ['na', '版本不适用']]
      .filter(([k]) => t[k]).sort((a, b) => t[b[0]] - t[a[0]]);
    const head = t.fail ? '有失败' : '未完成';
    return `${head} —— 通过 ${t.pass}/${whole.n}，` + rest.map(([k, n]) => `${n} ${t[k]} 条`).join('、');
  })();

  // 审批状态：整轮一句话说清「这批用例被批准了没有」—— 以前埋在评审单折叠件的说明文字里。
  const plan = loadPlanFor(ex.demand.id);
  const appr = !plan
    ? `<span class="appr none">无评审单</span>`
    : plan.approved_at
      ? `<span class="appr ok">已批准</span><span class="dim">${esc(plan.approved_by || '')} · ${esc((plan.approved_at || '').slice(0, 10))} · v${esc(String(plan.revision))}</span>`
      : `<span class="appr wait">⚠️ 未批准</span><span class="dim">评审单 v${esc(String(plan.revision))} 还没过闸</span>`;

  return `<section class="panel" data-k="${esc(ex.session)}" ${first ? '' : 'hidden'}>
    <div class="phead"><h1>${esc(ex.demand.title)}</h1><button class="copylink" data-k="${esc(ex.session)}">复制链接</button></div>
    <div class="whole st-${whole.agg}">
      <div class="whole-h"><span class="dot ${statusClass(whole.agg)}"></span><b>整轮状态：${esc(wholeTxt)}</b>
        <span class="pstat">${tallyBadges(whole.tally)}</span>
        <span class="dim">共 ${whole.n} 条断言 · ${ex.cases.length} 个用例 · ${ex.runCount} 次 run</span></div>
      ${whyLine(whole.why, { ids: false })}
      <div class="whole-h" style="margin-top:4px"><span class="dim">审批状态</span>${appr}</div>
    </div>
    <div class="meta">执行 <code>${esc(ex.session)}</code> · ${esc(ex.date)} · 需求 ${esc(ex.demand.id)}</div>
    ${ex.demand.desc ? `<p class="desc">${esc(ex.demand.desc)}</p>` : ''}
    ${ex.supersededBy ? `<div class="wild">↻ 本轮的全部用例已在执行 <code>${esc(ex.supersededBy)}</code> 里以更高 run_seq 完整复跑 —— 本页是历史留痕（当时的受阻/中间态），最终结论以那一轮为准。</div>` : ''}
    ${(ex.cases || []).flatMap(v => v.rs).filter(r => r.res?.superseded_by).map(r => `<div class="wild">⛔ <code>${esc(r.res.run)}</code> 已被 <code>${esc(r.res.superseded_by)}</code> 取代，<b>不补审、不计入复核欠账</b>。${esc(r.res.superseded_note || '（没写原因 —— 该补上）')}</div>`).join('')}
    <div class="ghead" style="margin-top:14px">▍用例树 <span class="dim">改动面 → 用例 → 路线 → 断言 · 默认折叠</span>
      <span class="treebar"><button data-act="bad">只展开没过的</button><button data-act="all">全展开</button><button data-act="none">全折叠</button></span></div>
    ${renderOneTree(ex.demand.id, ex.cases)}
    ${blockerSummary(ex.demand.id)}
  </section>`;
}

// ── 流水线可见化：评审单 + 阻塞台账要出现在看板上 ──
// 不上看板 = owner 只能从对话里看到它们，下次还是得靠他主动问。
function loadPlanFor(demandId) {
  try { return JSON.parse(readFileSync(join(ROOT, 'state', 'plans', `${demandId}.json`), 'utf8')); } catch { return null; }
}
function loadBlockersFor(demandId) {
  try {
    return readFileSync(join(ROOT, 'state', 'blockers', `${demandId}.jsonl`), 'utf8')
      .split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
// ── 一棵树（评审单本身就是用例树，不该是一个独立的东西）──
// 改动面不是「另一份文档」，它就是树的**第一层**：一条改动面 → 它覆盖的用例 → 路线 → 断言 → 阻塞。
// QA 平台上常见的用例集就是这个形状：评审看的内容和执行看的内容是同一棵树，不是两份。
/** 阻塞台账只剩「还没提给 owner」这一类提示 —— 明细已经长在树上对应的断言旁边。 */
function blockerSummary(demandId) {
  const un = loadBlockersFor(demandId).filter(b => !b.reported && !b.resolved);
  if (!un.length) return '';
  return `<div class="wild">⚠️ ${un.length} 条阻塞还没提给 owner：${un.map(b =>
    `<code>${esc(b.case)}/${esc(b.expect)}</code>`).join(' ')} —— 明细在树上对应的断言旁边</div>`;
}

function renderOneTree(demandId, execCases) {
  const plan = loadPlanFor(demandId);
  const inExec = new Map((execCases || []).map(({ c, rs }) => [c.case, rs]));
  const runsOf = (name) => inExec.get(name) || (CASE_RUNS && CASE_RUNS[name]) || [];
  const used = new Set();

  const caseNode = (name) => {
    const cs = ALL_CASES && ALL_CASES[name];
    if (!cs) return `<div class="wild">⚠️ 评审单点名的用例 <code>${esc(name)}</code> 不存在</div>`;
    used.add(name);
    // 执行面板只讲**这一轮**：本轮跑过的用例完整渲染（树 + 证据）；评审单点名但本轮没跑的只留一行存根，
    // 指向用例详情。以前不分 —— 每个面板都把评审单点名的全部用例连同它们别的轮次的证据整棵内联，
    // 需求↔用例改成多对多后一条用例会出现在多张评审单里，看板体积直接翻了三倍。
    if (!inExec.has(name)) {
      const rs = runsOf(name); const last = rs.length ? rs[rs.length - 1] : null;
      return `<div class="ctree st-todo stub"><span class="dot wip"></span> <span class="ct-t">${esc(cs.title || name)}</span> <code class="ct-id">${esc(name)}</code>
        <span class="tb todo">本轮没跑</span>${last ? ` <span class="dim">最近 <code>${esc(last.id)}</code> ${esc(String(last.res?.verdict || ''))}</span>` : ''}
        ${platChips(cs)} <a class="caselink" href="#run=case:${esc(name)}" title="打开用例详情">↗</a></div>`;
    }
    return caseTreeNode(cs, runsOf(name));
  };

  let h = '';
  if (plan) {
    for (const sf of plan.surfaces || []) {
      const names = [...(sf.reuse || []), ...(sf.new || [])];
      const r = sumTallies(names.map(n => {
        const cs = ALL_CASES && ALL_CASES[n]; if (!cs) return { tally: {}, why: new Map(), n: 0, agg: 'todo' };
        const rs = runsOf(n);
        return tallyOf(walkExpects(cs.tree || []), rs.length ? (rs[rs.length - 1].res.results || {}) : {});
      }));
      const sev = sf.severity === '必测' ? '<span class="sev must">必测</span>'
                : sf.severity ? `<span class="sev">${esc(sf.severity)}</span>` : '';
      h += `<details class="ctree sfnode st-${r.agg}">
        <summary><span class="dot ${statusClass(r.agg)}"></span><code class="ct-id">${esc(sf.id)}</code>
          <span class="ct-t">${esc(sf.change || '')}</span> ${sev}
          <span class="pstat">${tallyBadges(r.tally)}</span>
          ${(() => { const n = names.reduce((a, x) => { const rs = runsOf(x); return a + (rs.length ? rs[rs.length - 1].shots.length : 0); }, 0);
                     return n ? `<span class="tb shot">📷${n}</span>` : ''; })()}
          <span class="dim">${names.length} 个用例</span></summary>
        <div class="ctree-b">
          ${sf.risk ? `<div class="sfc-r"><b>坏了会怎样</b> ${esc(sf.risk)}</div>` : ''}
          ${sf.covered ? `<div class="sfc-l"><b>覆盖</b> ${esc(sf.covered)}</div>` : ''}
          ${sf.uncovered ? `<div class="sfc-u"><b>没覆盖</b> ${esc(sf.uncovered)}</div>` : ''}
          ${sf.decide ? `<div class="sfc-d"><b>要你定</b> ${esc(sf.decide)}</div>` : ''}
          ${whyLine(r.why, { ids: false })}
          ${names.length ? names.map(caseNode).join('') : '<div class="dim">这条改动面还没挂用例</div>'}
        </div></details>`;
    }
    // 待测：改动了但还没测上的，挂成同一层的节点（不是另一张表）
    for (const n of plan.not_covered || []) {
      h += `<details class="ctree sfnode st-todo"><summary><span class="dot wip"></span>
        <code class="ct-id">${esc(n.id)}</code><span class="ct-t">待测 · ${esc(n.what)}</span>
        <span class="tb todo">还没测上</span></summary>
        <div class="ctree-b"><div class="sfc-u"><b>现在为什么测不了</b> ${esc(n.why)}</div>
          <div class="sfc-l"><b>什么条件下测得上</b> ${n.unlock ? esc(n.unlock) : '<b>⚠️ 没写</b>'}</div>
          ${n.cost ? `<div class="sfc-l"><b>成本</b> ${esc(n.cost)}</div>` : ''}</div></details>`;
    }
    // 行为变更：不是测试项，是要 owner 拍板的事，同样挂在树上
    for (const f of plan.findings || []) {
      const done = !!f.decided_by || !!f.settled;
      h += `<details class="ctree sfnode st-${done ? 'pass' : 'blocked'}"><summary>
        <span class="dot ${done ? 'pass' : 'wip'}"></span><code class="ct-id">${esc(f.id)}</code>
        <span class="ct-t">行为变更 · ${esc(f.what)}</span>
        <span class="tb ${done ? 'pass' : 'blk'}">${findingStatus(f)[0]}</span></summary>
        <div class="ctree-b">${f.kind ? `<div class="sfc-l"><b>性质</b> ${esc(FINDING_KINDS[f.kind] || f.kind)}</div><div class="sfc-l"><b>影响范围</b> ${esc(f.impact || '')}</div><div class="sfc-l"><b>为什么</b> ${esc(f.why || '')}</div>` : ''}${f.detail ? `<div class="sfc-l"><b>细节</b> ${esc(f.detail)}</div>` : ''}
          ${findingConclusion(f)}</div></details>`;
    }
  }
  // 本轮跑了、但评审单没点名的用例 —— 必须显形，否则「跑了没人评审过的东西」看不见
  const orphan = (execCases || []).filter(({ c }) => !used.has(c.case));
  if (orphan.length) {
    const r = sumTallies(orphan.map(({ c, rs }) => tallyOf(walkExpects(c.tree || []), rs[rs.length - 1]?.res?.results || {})));
    h += `<details class="ctree sfnode st-${r.agg}" open><summary><span class="dot ${statusClass(r.agg)}"></span>
      <span class="ct-t">本轮跑了、但评审单没点名的用例</span>
      <span class="pstat">${tallyBadges(r.tally)}</span><span class="dim">${orphan.length} 个用例</span></summary>
      <div class="ctree-b">${orphan.map(({ c, rs }) => caseTreeNode(c, rs)).join('')}</div></details>`;
  }
  if (!plan) h = `<div class="dim">无用例评审单 —— <code>acceptkit plan new ${esc(demandId)}</code></div>` + h;
  return h;
}
function planCasesOf(plan) {
  const out = new Set();
  for (const s of plan?.surfaces || []) for (const x of [...(s.reuse || []), ...(s.new || [])]) out.add(x);
  return out;
}

// 树遍历 / 断言计数（用例集合视图用；与 acceptkit CLI 的同名逻辑保持一致）
function walkTree(nodes, cb) {
  (nodes || []).forEach(n => { cb(n); if (n.children) walkTree(n.children, cb); });
}
function countExpects(c) {
  let n = 0; walkTree(c.tree || [], node => { n += (node.expect || []).length; });
  return n;
}

// ---------- 用例集合（资产视图）----------
// 用例是资产（操作树 × 断言 × 切面），run 是一次执行。需求面板按 run 讲故事，这里按用例讲家底：
// 每条用例有多少节点/断言、归哪条需求、跑过几次、最近一次结论。
/**
 * 单条用例的详情页 —— 对标常见用例管理平台的详情页：一条用例自己就是一份可读的规格，
 * 不依赖任何一次 run 也能看懂「验什么、什么条件下、喂什么、预期什么」。
 * 之前只有一张清单表格，点不进来，等于清单没有下一层。
 */
/**
 * 引用式用例集（suite）：`includes` 列成员 case id，本身不带成员的断言。
 * 数字全部在渲染时从被引用的用例现算 —— 成员改了这里立刻跟着变，
 * 不存在「两份清单要手工同步」这种必然会腐烂的东西。
 */
function renderIncludes(c) {
  const ids = c.includes || [];
  if (!ids.length) return '';
  const idx = new Map(Object.entries(ALL_CASES));
  let nStrat = 0, nExp = 0;
  const rows = ids.map(id => {
    const m = idx.get(id);
    if (!m) return `<tr><td colspan="4"><span class="bk">⚠ 引用了不存在的用例 <code>${esc(id)}</code></span></td></tr>`;
    let nodes = 0; walkTree(m.tree || [], () => nodes++);
    const e = countExpects(m); nExp += e;
    // 成员里「一条策略 = 一个子节点」，减去根节点即策略数
    const s = Math.max(0, nodes - 1); nStrat += s;
    const runs = (m._runs || []); const last = runs[runs.length - 1];
    return `<tr>
      <td><a class="caselink" href="#run=case:${esc(id)}"><b>${esc(m.title || id)}</b></a><br><small class="mono">${esc(id)}</small></td>
      <td style="text-align:right">${s}</td><td style="text-align:right">${e}</td>
      <td>${last ? `<span class="pill ${statusClass(last.res?.verdict)}">${esc(String(last.res?.verdict))}</span>` : '<span class="dim">未跑</span>'}</td>
    </tr>`;
  }).join('');
  return `<div class="rule"><b>🔗 成员（引用，非复制）</b>
    <div class="dim" style="margin:3px 0 6px">下面的数字在打开本页时从成员用例现算：共 ${ids.length} 个成员 · ${nStrat} 条策略 · ${nExp} 条断言。
    成员改了这里自动跟着变。</div>
    <table class="cases"><thead><tr><th>成员用例</th><th>策略</th><th>断言</th><th>最近</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderCaseDetail(c) {
  const runs = (c._runs || []).slice().sort((a, b) => a.id.localeCompare(b.id));
  const last = runs[runs.length - 1];
  let nodes = 0; walkTree(c.tree || [], () => nodes++);
  // 前置条件两种存法：老用例是字符串；clarify --precondition-set 写成 { text, op_id? | manual: { why } }
  const pre = (c.preconditions || []).map(x => {
    if (!x || typeof x !== 'object') return `<li>${esc(x)}</li>`;
    const how = x.op_id ? ` <span class="dim">· 由操作 <code>${esc(x.op_id)}</code> 建立</span>`
      : x.manual ? ` <span class="dim">· 人工确认：${esc(x.manual.why || '')}</span>` : '';
    return `<li>${esc(x.text || JSON.stringify(x))}${how}</li>`;
  }).join('');
  const cls = Object.entries(c.classifications || {})
    .map(([k, vs]) => `<code class="tag">${esc(k)}: ${esc((vs || []).join(' / '))}</code>`).join(' ');
  // 规格页不带实际/证据，所以每一行必须能点进那次执行的面板（证据在那里），否则是死路。
  const runRows = runs.map(r => `<tr><td>${r.res?.session
      ? `<a class="caselink" href="#run=${esc(r.res.session)}"><code class="mono">${esc(r.id)}</code> → 看实际与证据</a>`
      : `<code class="mono">${esc(r.id)}</code>`}</td>
    <td><span class="pill ${statusClass(r.res?.verdict)}">${esc(String(r.res?.verdict ?? '?'))}</span></td></tr>`).join('')
    || '<tr><td colspan="2" class="dim">还没有跑过</td></tr>';
  // 规格视图：断言只显示预期，不显示某一次的实际（实际属于 run，不属于用例本身）
  // 规格页以前传空结果 ⇒ 每条断言都显示「未跑」，读的人以为没测（看到一片「未跑」会被误导）。
  // 现在填「最近一次记录」：所有 run 里按记录时间取最新那条；证据在那次执行的面板里，这里只写出处。
  const latest = {}, expById = new Map(); walkTree(c.tree || [], n => (n.expect || []).forEach(e => expById.set(e.id, e)));
  for (const r of runs) {
    for (const [eid, x] of Object.entries(r.res?.results || {})) {
      if (!x || x.status === 'todo') continue;
      // 判法改过（观测、判据、前提变了）：按旧判法得出的结论不算这条断言现在的结论 —— 不然改了测法，页面上还挂着旧的「通过」
      { const e = expById.get(eid); if (e && x.observed && !judgedByCurrent(x, e)) continue; }
      const t = recordTime(r.dir, r.res, eid);
      if (!latest[eid] || t >= latest[eid]._t)
        latest[eid] = { status: x.status, blocked_kind: x.blocked_kind, na_since: x.na_since, finding: x.finding,
                        actual: `［最近记录：${r.id} · ${new Date(t).toISOString().slice(0, 16).replace('T', ' ')}］ ${x.actual || ''}`, evidence: [], _t: t };
    }
  }
  const spec = renderTree(c.tree || [], latest, {}, '', 'n', c.platform || '');
  return `<section class="panel" data-k="case:${esc(c.case)}" hidden>
    <div class="phead"><h1>${esc(c.title || c.case)}</h1>
      <button class="copylink" data-k="case:${esc(c.case)}">复制链接</button></div>
    <div class="meta"><code>${esc(c.case)}</code>
      · 被引用于 ${(c._demandIds || []).length ? c._demandIds.map(d => `<a class="caselink" href="#run=${esc(d)}"><code>${esc(d)}</code></a>`).join(' ') : '<span class="dim">（没有评审单引用）</span>'}
      ${c.origin?.id ? `· 出处 <code>${esc(c.origin.id)}</code>` : ''}
      · ${clarityChip(c)} · 平台 ${platChips(c)} · ${nodes} 个操作节点 / ${countExpects(c)} 条断言
      · 跑过 ${runs.length} 次${last ? ` · 最近 <span class="pill ${statusClass(last.res?.verdict)}">${esc(last.res?.verdict ? String(last.res.verdict) : '还没出结论')}</span>` : ''}
      · <a href="#run=allcases" class="opref">← 回用例清单</a></div>
    ${renderIncludes(c)}
    ${c.why ? `<div class="rule"><b>为什么要有这条用例</b><div>${esc(c.why)}</div></div>` : ''}
    ${c.rule ? `<div class="rule"><b>判定依据</b><div class="dim">写用例的人定的：预期从哪来、什么情况算失败</div><div>${esc(c.rule)}</div></div>` : ''}
    ${renderClaimMap(c, latest)}
    ${pre ? `<h3>前置条件</h3><ul class="pre">${pre}</ul>` : ''}
    ${cls ? `<h3>覆盖切面</h3><div>${cls}</div>` : ''}
    <h3>步骤</h3>
    ${renderStepView(c, latest, null, null, { evidence: false })}<div class="dim">证据在某一次执行里：点下面历史执行里的那一次看</div>
    <details class="fulltree"><summary class="dim">完整操作树（原文、观测规格）</summary>${spec}</details>
    <h3>历史执行</h3>
    <table class="cases"><thead><tr><th>run</th><th>结论</th></tr></thead><tbody>${runRows}</tbody></table>
  </section>`;
}

// 平台芯片：算出来的适用性（声明 + 操作库配方），不是谁写的
function platChips(c) {
  const ap = c._ap || applicability(c, OPS_FOR_PLAT, PROJ.config);
  // web 列只在用例显式声明 web 时出现（both = iOS + Android）
  return RUNTIME_PLATFORMS.filter(p => p !== 'web' || ap.web?.declared).map(p => {
    const x = ap[p];
    const cls = !x.declared ? 'na' : x.ok ? 'ok' : 'bad';
    const txt = !x.declared ? `${PLATFORM_LABEL[p]} －` : x.ok ? `${PLATFORM_LABEL[p]} ✓` : `${PLATFORM_LABEL[p]} ✗`;
    const tip = !x.declared ? `用例未声明适用 ${PLATFORM_LABEL[p]}` : x.ok ? `声明适用且用到的操作都有 ${PLATFORM_LABEL[p]} 配方` : `缺配方：${x.missing.join(', ')}`;
    return `<span class="plat ${cls}" title="${esc(tip)}">${txt}</span>`;
  }).join('') + (!normalizePlatforms(c).length ? '<span class="plat bad" title="用例缺 platform 字段，validate 会拒">缺声明</span>' : '');
}
function renderCaseLibrary() {
  const rows = [];
  for (const c of cases) {
    let nodes = 0; walkTree(c.tree || [], () => nodes++);
    const exps = countExpects(c);
    const runs = (c._runs || []).slice().sort((a, b) => a.id.localeCompare(b.id));
    const last = runs[runs.length - 1];
    rows.push({ demandIds: c._demandIds || [], origin: c.origin?.id || '', id: c.case, title: c.title || c.case, c,
                kind: c.kind || 'acceptance', nodes, exps, runN: runs.length,
                lastVerdict: last?.res?.verdict || (runs.length ? '?' : '未跑'), lastRun: last?.id || '' });
  }
  rows.sort((a, b) => a.id.localeCompare(b.id));
  const body = rows.map(r => `<tr>
    <td>${r.demandIds.length ? r.demandIds.map(d => `<a class="caselink" href="#run=${esc(d)}"><code>${esc(d)}</code></a>`).join(' ') : '<span class="dim">—</span>'}${r.origin ? `<br><small class="dim">出处 ${esc(r.origin)}</small>` : ''}</td>
    <td><a class="caselink" href="#run=case:${esc(r.id)}"><b>${esc(r.title)}</b></a><br><small class="mono">${esc(r.id)}</small></td>
    <td>${platChips(r.c)}</td>
    <td>${esc(r.kind)}</td>
    <td style="text-align:right">${r.nodes}</td>
    <td style="text-align:right">${r.exps}</td>
    <td style="text-align:right">${r.runN}</td>
    <td><span class="pill ${statusClass(r.lastVerdict)}">${esc(String(r.lastVerdict))}</span>
        ${r.lastRun ? `<br><small class="mono">${esc(r.lastRun)}</small>` : ''}</td>
  </tr>`).join('');
  const nUnref = rows.filter(r => !r.demandIds.length).length;
  const nNoPlat = rows.filter(r => !normalizePlatforms(r.c).length).length;
  return `<div class="meta">用例是<b>资产</b>（操作树 × 断言 × 切面），可被多条需求的评审单引用；run 是<b>一次为某条需求做的执行</b>。共 ${rows.length} 条用例${nUnref ? `，其中 ${nUnref} 条没有任何评审单引用` : ''}${nNoPlat ? `，<b>${nNoPlat} 条缺 platform 声明</b>` : ''}。
   平台列是算出来的：声明了该平台 且 用到的操作在该平台有配方。新建用例：<code>acceptkit new &lt;case&gt; --demand &lt;D&gt; --surface &lt;S&gt; --platform ios|android|both</code></div>
  <table class="cases"><thead><tr><th>被引用于</th><th>用例</th><th>平台</th><th>类型</th><th>节点</th><th>断言</th><th>run</th><th>最近结论</th></tr></thead>
  <tbody>${body}</tbody></table>`;
}



// 选中态的 key = session id（一次执行），不是下标：加执行不会把已分享的旧链接指到别处。
const caseOf = r => cases.find(c => c.case === r.res?.case);
// session → 需求 登记表（sessions.json，可缺省）。
let sessionDemands = {};
try { sessionDemands = JSON.parse(readFileSync(join(ROOT, 'sessions.json'), 'utf8')); } catch { /* 无登记表=全走反推 */ }
const demandOf = id => demands.get(id) || { id, title: id, desc: '' };

// 按 session 归并成「执行」；一次执行里同一用例可能跑了多轮，按 run_seq 升序留着，取最后一轮为结果。
const execMap = new Map();
for (const r of runs) {
  if (!r.res) continue;
  const c = caseOf(r);
  const sid = r.res.session || `${r.id.slice(0, 10)}-${r.res.demand?.id || c?.origin?.id || '未归档'}`;
  if (!execMap.has(sid)) execMap.set(sid, { session: sid, date: sid.slice(0, 10), byCase: new Map(), runCount: 0 });
  const ex = execMap.get(sid);
  ex.runCount++;
  if (!c) continue;
  if (!ex.byCase.has(c.case)) ex.byCase.set(c.case, { c, rs: [] });
  ex.byCase.get(c.case).rs.push(r);
  // 一次执行可以跨需求（例：回归轮 = D4 的 v0.0.2 资产复跑 + D5 的 v0.0.3 验收同 session）。
  // 以前这里单值覆盖，谁最后被扫到标题就是谁的 —— 跨需求执行的标题会张冠李戴。
  // run 自己记的需求优先（新版 result.json 带 demand）；老 run 退回用例出处
  const did = r.res.demand?.id || c.origin?.id || c.demand?.id || '未归档';
  (ex.demandIds ??= new Set()).add(did);
  ex.demandId = did;
}
const execs = [...execMap.values()].map(ex => {
  for (const v of ex.byCase.values()) v.rs.sort((a, b) => (a.res.run_seq || 0) - (b.res.run_seq || 0));
  // 需求是一等公民：session 登记的需求优先（sessions.json）。回归轮复用别的需求的用例资产，
  // 但需求归属是它自己的——从用例反推只是未登记时的退路。
  const registered = sessionDemands[ex.session]?.demand;
  const ids = [...(ex.demandIds || [ex.demandId])];
  let demand;
  if (registered) {
    demand = { id: registered.id || ex.session, title: registered.title || ex.session, desc: registered.desc || '' };
  } else if (ids.length <= 1) {
    demand = demandOf(ex.demandId);
  } else {
    // 未登记的跨需求执行：标题点名全部需求，不让最后一个用例的需求独占。
    const ds = ids.map(demandOf);
    demand = { id: ids.join('+'),
               title: ds.map(d => `${d.id}·${d.title}`).join(' ＋ '),
               desc: ds.map(d => d.desc).filter(Boolean).join('\n') };
  }
  return { ...ex, demand, cases: [...ex.byCase.values()] };
}).sort((a, b) => b.session.localeCompare(a.session));   // 时间倒序

// 「被取代」标注：一次执行里所有用例都有**更晚 session 的更高 run_seq**，说明这轮已被
// 完整复跑（典型：受阻轮 → 解锁后的实跑轮）。老行保留（历史事实），但必须显式标出去向，
// 否则读者点进旧链接会把受阻态当成终态（看板停在 blocked 轮，会被误读成回归没做完）。
{
  const latestByCase = new Map();   // case -> {seq, session}
  for (const r of runs) {
    if (!r.res?.case) continue;
    const cur = latestByCase.get(r.res.case);
    if (!cur || (r.res.run_seq || 0) > cur.seq) latestByCase.set(r.res.case, { seq: r.res.run_seq || 0, session: r.res.session || '' });
  }
  for (const ex of execs) {
    const laters = ex.cases.map(v => {
      const mine = v.rs[v.rs.length - 1].res.run_seq || 0;
      const g = latestByCase.get(v.c.case);
      return g && g.seq > mine && g.session && g.session !== ex.session ? g.session : null;
    });
    if (laters.length && laters.every(Boolean)) {
      ex.supersededBy = laters.sort((a, b) => laters.filter(x => x === b).length - laters.filter(x => x === a).length)[0];
    }
  }
}

const libs = (PROJ.config.libraries || []).map(renderLibrary).filter(Boolean);

// ---------- 需求执行记录：需求 → 轮（代码版本）→ 断言状态（本轮测 / 继承 / 重置）----------
// 要求：「执行记录按需求记录去展开；需求展开可以看到这个需求测试了几次；代码变更时评估影响范围后继承 & reset 上次的状态；
//   每次执行信息包含 分支名称 / commit 信息 / 最新 commit 时间。」数据与判法见 rounds.mjs、acceptkit round。
const RUN_BY_ID = new Map(runs.filter(r => r.res).map(r => [r.id, r]));
const resById = id => RUN_BY_ID.get(id)?.res || null;
const ST_LABEL = { pass: '通过', fail: '失败', blocked: '验不了', gap: '证据不全', todo: '待测', skip: '跳过', na: '版本不适用' };
const SRC_LABEL = { here: '本轮测', inherited: '继承', reset: '已重置·待测', never: '从没测过' };
const shortTime = iso => iso ? String(iso).replace('T', ' ').slice(0, 16) : '';
function demandCaseKeys(did) {
  const plan = allPlans(ROOT).find(p => p.demand === did);
  const names = new Set(plan ? planCaseSet(plan) : []);
  for (const r of runs) if ((r.res?.demand?.id || r.res?.demand) === did && r.res?.case) names.add(r.res.case);
  const keys = [];
  for (const n of names) { const c = cases.find(x => x.case === n); if (!c) continue; walkExpects(c.tree || [])(e => keys.push(`${n}::${e.id}`)); }
  return keys;
}
const demandRounds = [];
{
  const byDemand = new Map();
  for (const r of runs) { if (!r.res) continue; const did = r.res.demand?.id || r.res.demand; if (!did) continue;
    (byDemand.get(did) || byDemand.set(did, []).get(did)).push({ id: r.id, dir: r.dir, session: r.res.session || r.id.slice(0, 10) }); }
  for (const [did, rs] of byDemand) {
    const rf = loadRounds(ROOT, did) || { demand: did, repos: [], rounds: deriveHistory(rs, resById), _derived: true };
    if (!rf.rounds.length) continue;
    const recs = demandRecords(rs, resById);
    const keys = demandCaseKeys(did);
    const mem = roundMembers(rf, recs);
    const states = rf.rounds.map((_, i) => resolveState(rf, i, recs, keys));
    const last = recs.length ? Math.max(...recs.map(x => x.t)) : 0;
    demandRounds.push({ did, demand: demandOf(did), rf, recs, mem, states, last, runCount: rs.length });
  }
  demandRounds.sort((a, b) => b.last - a.last);
}
// 还没跑过的评审单：侧栏「需求执行记录」按运行建，一次都没跑的需求没有面板 —— 新需求要 owner 批的评审单、
// 要他定的 finding 因此整个看不见（实测：执行者发来的直达链接落到了别的需求，owner 找不到要他批的单子）。
// 近 14 天动过的都单列一节；更早的不再摆（多半已弃用），link 照样能直达
const PLAN_FRESH_MS = 14 * 86400e3;
const planMtime = did => { try { return statSync(join(ROOT, 'state', 'plans', `${did}.json`)).mtimeMs; } catch { return 0; } };
const planOnly = PLANS.filter(p => !demandRounds.some(dr => dr.did === p.demand)).sort((a, b) => planMtime(b.demand) - planMtime(a.demand));
const planOnlyFresh = planOnly.filter(p => Date.now() - planMtime(p.demand) < PLAN_FRESH_MS);

// 运行号 → 它所在那一轮的面板。链接常常直接带运行号（#run=<运行目录名>），而面板是按轮组织的；
// 不认就会落到第一个需求上，读的人以为链接坏了。没有记录的运行归到它需求的最新一轮
const RUN2K = {};
for (const dr of demandRounds) {
  const latest = `round:${dr.did}:${dr.rf.rounds[dr.rf.rounds.length - 1].id}`;
  for (const r of runs) if (r.res && (r.res.demand?.id || r.res.demand) === dr.did) RUN2K[r.id] = latest;
  dr.mem.forEach((m, i) => { for (const run of m.runs) RUN2K[run] = `round:${dr.did}:${dr.rf.rounds[i].id}`; });
  // 评审单面板只在需求还没跑过时有；开跑后旧的 plan:<需求> 链接落到它的最新一轮，不落到别的需求
}
// 需求只有一个地址（#run=<需求>）。以前开跑前后在两个面板（评审单 / 第 N 轮）之间换位置，发出去的链接几分钟后就落空
for (const did of new Set([...demandRounds.map(dr => dr.did), ...planOnly.map(p => p.demand)])) RUN2K[`plan:${did}`] = did;
const stTally = st => { const t = { pass: 0, fail: 0, blocked: 0, gap: 0, todo: 0, skip: 0, na: 0 }; for (const v of st.values()) t[v.status] = (t[v.status] || 0) + 1; return t; };
const aggOf = t => t.fail ? 'fail' : (t.blocked || t.gap || t.todo) ? 'mixed' : 'pass';
function codeTable(rd) {
  const entries = Object.entries(rd.code || {});
  if (!entries.length) return `<div class="meta">这一轮执行时没有记录代码版本（存量）。</div>`;
  return `<table class="tbl"><thead><tr><th>仓</th><th>分支</th><th>commit</th><th>最新 commit 时间</th><th>工作区</th></tr></thead><tbody>` +
    entries.map(([n, c]) => `<tr><td>${esc(n)}</td><td><code>${esc(c.branch || '?')}</code></td>
      <td><code>${esc((c.commit || '').slice(0, 12))}</code> ${esc(c.subject || '')}</td><td>${esc(shortTime(c.committed_at))}</td>
      <td>${c.dirty ? `⚠️ ${c.dirty} 个已跟踪文件未提交` : '干净'}</td></tr>`).join('') + `</tbody></table>
    <div class="meta">代码版本来源：${({ provenance: 'run 的 provenance.json（执行时记录）', snapshot: '开轮时 acceptkit round new 现场取的 git 快照', unknown: '未记录' })[rd.code_source] || esc(rd.code_source)}</div>`;
}
function changesBlock(rd) {
  const ch = Object.entries(rd.changes || {});
  if (!ch.length) return rd.migrated ? `<div class="meta">存量轮：开轮时没有计算改动面。</div>` : '';
  return ch.map(([n, c]) => `<details class="smx"><summary><b>${esc(n)}</b> ${c.from ? `<code>${esc(c.from.slice(0, 10))}</code> → ` : ''}<code>${esc((c.to || '').slice(0, 10))}</code> ·
    ${c.count === null ? '改动面算不出（上一轮的 commit 不在本地历史）' : `${c.count} 个文件`}</summary>
    ${(c.files || []).length ? `<pre class="flist">${esc(c.files.slice(0, 300).join('\n'))}${c.files.length > 300 ? `\n…（共 ${c.files.length} 个）` : ''}</pre>` : ''}</details>`).join('');
}
// ---- findings 进轮面板：finding 及其结论要和轮次集成在一起 ----
const findIds = v => [...new Set(String(v || '').match(/\bF\d+\b/g) || [])];
// plan settle 写的 settled：执行者判断「不用 owner 定」，带理由、可推翻；不等于 owner 拍板（decided_by）
const SETTLED_LABEL = { superseded: '已被更正取代', answered: '已有答案', executor: '执行者自己的活' };
function findingStatus(f) {
  const dec = String(f.decision || '');
  if (f.decided_by && /^待办|^待定|^待 owner/.test(dec)) return ['待办（owner 要求先查）', 'wait'];
  // 旧数据里有执行者用 decide --by executor 自己落定的：不是 owner 拍板，照「执行者收口」显示（现在 decide 已拒收这种）
  if (f.decided_by && /^\s*(executor|agent|执行者)/i.test(f.decided_by)) return ['执行者自己落定（owner 没定过，可推翻）', 'self'];
  if (f.decided_by) return ['已定', 'ok'];
  if (f.settled) return [`执行者已收口 · ${SETTLED_LABEL[f.settled.kind] || f.settled.kind}${f.settled.ref ? ` → ${f.settled.ref}` : ''}（owner 可推翻）`, 'self'];
  if (/^执行者|自决|执行者按/.test(String(f.decide || ''))) return ['执行者自决（owner 可推翻）', 'self'];
  if (!isOwnerFinding(f)) return [`执行者的活（${f.kind === 'env' ? '环境' : '用例 / 工具'}问题，不用你定）`, 'self'];
  return ['待 owner 定', 'bad'];
}
function findingConclusion(f) {
  const last = (f.history || []).slice(-1)[0];
  const parts = [];
  if (f.decided_by) parts.push(`<div class="sfc-l"><b>裁定</b> ${esc(f.decided_by)}${f.decision ? ' —— ' + esc(f.decision) : ''}${f.decision_option ? `（选的是：${esc(f.decision_option.label ? `${f.decision_option.index}. ${f.decision_option.label} => ${f.decision_option.effect}` : `推荐「${f.decision_option.recommend}」`)}）` : ''}</div>`);
  else if (f.settled) parts.push(`<div class="sfc-l"><b>执行者收口 ${esc(String(f.settled.at || '').slice(0, 10))}</b> ${esc(f.settled.note || '')}${f.settled.ref ? `（看 ${esc(f.settled.ref)}）` : ''}</div>`);
  if (!f.decided_by && f.decide) parts.push(`<div class="sfc-d"><b>${f.settled ? '原来问的' : '处置'}</b> ${esc(f.decide)}</div>`);
  if (last?.note) parts.push(`<div class="sfc-l"><b>最近进展 ${esc(String(last.at || '').slice(0, 10))}</b> ${esc(String(last.note).slice(0, 600))}${String(last.note).length > 600 ? '…' : ''}</div>`);
  return parts.join('');
}
function renderFindings(dr, i, st) {
  const plan = allPlans(ROOT).find(p => p.demand === dr.did);
  const fs = plan?.findings || [];
  if (!fs.length) return '<div class="meta">这条需求没有 finding。</div>';
  const rounds = dr.rf.rounds;
  const roundOfT = t => { let k = 0; for (let j = 0; j < rounds.length; j++) if (Date.parse(rounds[j].opened_at) <= t) k = j; return k; };
  const nextStart = i + 1 < rounds.length ? Date.parse(rounds[i + 1].opened_at) : Infinity;
  const linked = new Map();   // F → [[key, state]]
  for (const [k, v] of st) for (const id of findIds(v.finding)) (linked.get(id) || linked.set(id, []).get(id)).push([k, v]);
  const visible = fs.filter(f => !f.at || Date.parse(f.at) < nextStart);
  const cnt = {}; visible.forEach(f => { const [t] = findingStatus(f); cnt[t] = (cnt[t] || 0) + 1; });
  const rows = visible.slice().sort((a, b) => Number(String(b.id).slice(1)) - Number(String(a.id).slice(1))).map(f => {
    const [txt, cls] = findingStatus(f);
    const born = f.at ? roundOfT(Date.parse(f.at)) : null;
    const ln = linked.get(f.id) || [];
    const lt = { pass: 0, fail: 0, blocked: 0, todo: 0, skip: 0, na: 0 }; ln.forEach(([, v]) => lt[v.status]++);
    return `<details class="ctree sfnode st-${cls === 'ok' ? 'pass' : cls === 'bad' ? 'blocked' : 'todo'}"><summary>
      <span class="dot ${cls === 'ok' ? 'pass' : cls === 'bad' ? 'fail' : 'wip'}"></span><code class="ct-id">${esc(f.id)}</code>
      <span class="ct-t">${esc(f.what)}</span> <span class="bs ${cls}">${esc(txt)}</span>
      ${born !== null ? `<span class="dim">第 ${born + 1} 轮提出${born === i ? '（本轮）' : ''}</span>` : ''}
      ${ln.length ? `<span class="dim">关联 ${ln.length} 条断言</span> ${tallyBadges(lt)}` : ''}</summary>
      <div class="ctree-b">${f.kind ? `<div class="sfc-l"><b>性质</b> ${esc(FINDING_KINDS[f.kind] || f.kind)}</div><div class="sfc-l"><b>影响范围</b> ${esc(f.impact || '')}</div><div class="sfc-l"><b>为什么</b> ${esc(f.why || '')}</div>` : ''}${f.detail ? `<div class="sfc-l"><b>细节</b> ${esc(String(f.detail).slice(0, 800))}${String(f.detail).length > 800 ? '…' : ''}</div>` : ''}
        ${findingConclusion(f)}
        ${ln.length ? `<div class="sfc-l"><b>关联断言（本轮状态）</b> ${ln.map(([k, v]) => `<code>${esc(k)}</code> <span class="tb ${v.status === 'blocked' ? 'blk' : v.status}">${ST_LABEL[v.status] || v.status}</span>`).join(' · ')}</div>` : ''}
      </div></details>`;
  }).join('');
  return `<div class="meta">截至本轮共 ${visible.length} 条 · ${Object.entries(cnt).map(([k, v]) => `${esc(k)} ${v}`).join(' · ')}</div>${rows}`;
}
// 一条断言在本轮那条记录的证据：截图出缩略图，其余点开看原文；每份带盲审角标（复核的是内容，见 reviewItems）
const rvMemo = new Map();
// 只要复核状态、不要页面片段（数「能信几成」用）：不碰证据原文 —— 本地文件模式下 recordEvidence 会把原文内联进页面，
// 为了数数把每一轮每条记录的原文都读进来，页面会超出字符串上限、整个生成失败
function evidenceItems(v) {
  const r = v.run && RUN_BY_ID.get(v.run); const e = v.key?.split('::')[1];
  if (!r?.res || !e) return [];
  if (!rvMemo.has(v.run)) rvMemo.set(v.run, new Map(reviewItems(r.res, { any: true, dir: r.dir }).map(x => [x.key, x.rv])));
  const rvs = rvMemo.get(v.run);
  return (r.res.results?.[e]?.evidence || []).map(x => ({ ev: x, rv: rvs.get(`${e}::${x}`) || { state: 'pending' } }));
}
function recordEvidence(v) {
  const r = v.run && RUN_BY_ID.get(v.run); const e = v.key?.split('::')[1];
  if (!r?.res || !e) return { html: '', items: [] };
  if (!rvMemo.has(v.run)) rvMemo.set(v.run, new Map(reviewItems(r.res, { any: true, dir: r.dir }).map(x => [x.key, x.rv])));
  const rvs = rvMemo.get(v.run);
  const evs = r.res.results?.[e]?.evidence || [];
  const items = evs.map(x => ({ ev: x, rv: rvs.get(`${e}::${x}`) || { state: 'pending' } }));
  const shots = items.filter(x => isShot(x.ev) && existsSync(join(r.dir, x.ev)));
  const html = (shots.length ? `<div class="egrid">${shots.slice(0, 4).map(x => `<figure class="gcell"><img loading="lazy" src="${imgSrc(x.ev, join(r.dir, x.ev))}" alt="${esc(x.ev)}"/><figcaption>${esc(x.ev.split('/').pop())}${rvBadge(x.rv)}</figcaption></figure>`).join('')}</div>` : '')
    + items.filter(x => !shots.includes(x)).map(x => evChip(x.ev, r.dir, x.rv)).join(' ');
  return { html, items };
}
// 本轮流程走到哪：评审 → 执行 → 盲审 → 报告 → 完成（docs/001-domain.md「流程」）。
// 最新一轮（算了 next 的）按用例说：每条用例在哪一步（next.mjs caseStages，与执行者 pull 到的卡片同一份计算），
// 整轮是这几步上各有几条 —— 评审单中途加了一条用例，只有那一条在「用例评审」，其余照常往下走；
// 只说「整轮卡在用例评审」会让已经盲审完的几十条看着像没开始。
// 更早的轮次没有「现在的卡片」，仍按整轮的数字说（评审单只有现在这一版，评审这一步对它们不适用）。
const liveMemo = new Map();
function liveOf(dr, i) {
  const plan = allPlans(ROOT).find(p => p.demand === dr.did);
  // 每个需求的最新一轮都按用例说（以前只算最近活跃的两个：新需求一开，正在验的需求就退回整轮视图，又显示成「卡在用例评审」）
  if (i !== dr.rf.rounds.length - 1 || !plan) return null;
  if (!liveMemo.has(dr.did)) {
    let cards = null; try { cards = nextCards(ROOT, dr.did); } catch (e) { console.error(`⚠️ ${dr.did} 的最新一轮算不出卡片，按整轮显示：${e.message}`); }
    liveMemo.set(dr.did, cards && { plan, cards, stages: caseStages(ROOT, cards) });
  }
  return liveMemo.get(dr.did);
}
const STAGE_LABEL = Object.fromEntries(STAGES);
const stageOf = (live, c) => live?.stages.get(c)?.stage || 'done';
function pulledList(dr, cs) {
  const byKind = [...cs.reduce((m, c) => m.set(c.kind, (m.get(c.kind) || 0) + 1), new Map())];
  return `<details class="pulled"><summary>执行者手上的 ${cs.length} 件事：${byKind.map(([k, n]) => `<span title="${esc(CARD_KINDS[k] || '')}">${esc(KIND_CN[k] || k)} ${n}</span>`).join(' · ')}</summary>
      <ol>${cs.slice(0, 12).map(c => `<li><code>${esc(c.kind)}</code> ${esc(c.title)}${c.held?.length ? ` <span class="dim">（${esc(c.detail?.at(-1) || '')}）</span>` : ''}</li>`).join('')}</ol>${cs.length > 12 ? `<div class="dim">……共 ${cs.length} 件</div>` : ''}</details>`;
}
const flowBar = steps => `<div class="flow">${steps.map(([n, [s, d]]) => `<div class="fstep f-${s}"><b>${s === 'done' ? '✓' : s === 'wait' ? '⏸' : s === 'empty' ? '·' : '…'} ${n}</b><span>${esc(d)}</span></div>`).join('<span class="farr">→</span>')}</div>`;
function roundFlow(dr, i, st, mem) {
  const live = liveOf(dr, i);
  const plan = allPlans(ROOT).find(p => p.demand === dr.did);
  const ownerCards = cardsOf(dr.did).filter(c => c.who === 'owner');
  const waitOwner = ownerCards.filter(c => c.subject === 'finding').length;
  const waitApproval = ownerCards.some(c => c.subject === 'plan_approval');
  if (live) return liveFlow(dr, st, live, waitOwner);
  const vals = [...st.values()];
  const todo = vals.filter(v => v.status === 'todo').length;
  // 盲审数的是这一轮所有结论背后的证据（本轮测的 + 继承来的）：继承来的结论照样要有人核过才可信
  const rv = vals.filter(v => v.run).flatMap(v => evidenceItems(v).map(x => x.rv));
  const rvOk = rv.filter(x => x.state === 'ok' && x.by !== 'self').length, rvSelf = rv.filter(x => x.state === 'ok' && x.by === 'self').length;
  const rvBad = rv.filter(x => x.state !== 'ok' && x.state !== 'pending').length, rvWait = rv.filter(x => x.state === 'pending').length;
  const reported = mem.runs.filter(r => existsSync(join(RUNS, r, 'run.md')) && statSync(join(RUNS, r, 'run.md')).mtimeMs >= statSync(join(RUNS, r, 'result.json')).mtimeMs).length;
  const latest = i === dr.rf.rounds.length - 1;
  const added = plan ? planDelta(plan).added.length : 0, kept = plan ? approvedCases(plan).size : 0;
  const steps = [
    ['用例评审', !latest || !plan ? ['done', plan ? '' : '没有评审单'] : !waitApproval ? ['done', plan.approved_at ? `v${plan.revision} 已批准（${plan.approved_by}）` : `v${plan.revision}`]
      : kept ? ['wait', `v${plan.revision} ${added ? `新加 ${added} 条` : '有改动'}等你批准，已批过的 ${kept} 条照常测`] : ['wait', `v${plan.revision} 等你批准`]],
    ['执行', todo ? ['doing', `还有 ${todo} 条没测上 / 共 ${st.size}`] : ['done', `${st.size} 条都有结论`]],
    ['盲审', !rv.length ? ['doing', '结论都没有挂证据']
      : rvBad || rvWait || rvSelf ? ['doing', [`盲审过 ${rvOk}/${rv.length} 份`, rvSelf && `只有自审 ${rvSelf}`, rvWait && `待审 ${rvWait}`, rvBad && `驳回待补 ${rvBad}`].filter(Boolean).join(' · ')]
      : ['done', `${rv.length} 份都盲审过`]],
    ['报告', !mem.runs.length ? ['doing', '本轮还没有运行'] : reported === mem.runs.length ? ['done', `${reported} 个运行都出了`] : ['doing', `${reported}/${mem.runs.length} 个运行出了报告`]],
  ];
  const allDone = steps.every(([, [s]]) => s === 'done');
  steps.push(['完成', allDone && !waitOwner ? ['done', '这一轮做完了'] : ['doing', waitOwner ? `还有 ${waitOwner} 条 finding 等你定` : '前面还有没做完的']]);
  const stuck = steps.find(([, [s]]) => s !== 'done');
  return flowBar(steps) + (stuck ? `<div class="meta">卡在「${stuck[0]}」：${esc(stuck[1][1])}</div>` : '');
}
// 最新一轮从 owner 的角度答三问：做到哪了 / 要我做什么 / 执行者在做什么。
// 不画「评审 → 执行 → …」带箭头的流水线：那读起来是整轮停在第一个红框上，而它其实是 64 条用例的分布 ——
// 中途加一条用例时，几十条已经盲审完的会被看成「还在用例评审」。所以：
//   进度条按用例分段（每条用例在哪一步，next.mjs caseStages，与执行者 pull 到的卡片同一份计算）；
//   「等你」单独一块、是整页唯一的红色，每件写明挡住了什么，并能一键筛出相关用例；
//   执行者那边只是一行灰字。
// 批准要给 owner 决策空间：为什么加（评审单这一版的修订说明）、加的是什么、要验什么、跑它要什么、批或退回各会怎样
const clipStr = (t, n) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n) + '…' : x; };
function approvalDetail(plan, added, kept) {
  const why = (plan.history || []).filter(h => h.revision === plan.revision).map(h => h.change).filter(Boolean);
  const caseBox = c => {
    const cs = ALL_CASES[c] || {}; const sf = (plan.surfaces || []).find(x => [...(x.reuse || []), ...(x.new || [])].includes(c));
    const asserts = []; walkExpects(cs.tree || [])(e => asserts.push(`${e.id} ${e.assert || ''}`));
    return `<div class="apcase"><b>${esc(cs.title || c)}</b> <code class="dim">${esc(c)}</code>
      ${sf ? `<div><span class="dim">改动面</span> ${esc(sf.id)}：${esc(sf.change || '')}</div>` : ''}
      ${cs.why ? `<div><span class="dim">为什么要验</span> ${esc(clipStr(cs.why, 400))}</div>` : ''}
      ${(cs.preconditions || []).length ? `<div><span class="dim">跑它需要</span><ul>${[].concat(cs.preconditions).map(x => `<li>${esc(clipStr(typeof x === 'object' ? x?.text : x, 200))}</li>`).join('')}</ul></div>` : ''}
      <details><summary>要验的 ${asserts.length} 条断言</summary><ol class="apas">${asserts.map(a => `<li>${esc(clipStr(a, 220))}</li>`).join('')}</ol></details></div>`;
  };
  const form = DECIDE_URL ? `<form class="ap" data-d="${esc(plan.demand)}">
      <div class="dim">批了：${added.length ? `执行者开跑这 ${added.length} 条` : '按这一版开测'}${kept ? `；退回：执行者照你的意见改评审单再来问你。两种情况已批过的 ${kept} 条都照常测` : '；退回：执行者照你的意见改评审单再来问你'}。</div>
      <textarea name="note" rows="2" placeholder="补一句（批准时可不写；退回必须写：为什么、要怎么改）"></textarea>
      <button data-a="approve">${added.length ? `同意加这 ${added.length} 条` : '同意这一版'}</button> <button data-a="return" class="ghost">不同意，退回改</button>
      <span class="dim">以 ${esc(OWNER)} 的身份记下</span> <span class="ap-msg dim"></span></form>`
    : `<div class="dim">在终端：<code>acceptkit plan review ${esc(plan.demand)}</code> 看评审稿</div>`;
  return `<div class="apbox">${why.length ? `<div class="apwhy"><span class="dim">${added.length ? '为什么加' : '这一版改了什么'}</span> ${why.map(esc).join('；')}</div>` : ''}${added.length ? `<details class="apd"><summary>看加的是什么、要验哪些、跑它要什么</summary>${added.map(caseBox).join('')}</details>` : ''}${form}</div>`;
}
// 给 owner 看的六栏：next.mjs 的阶段只说「工具这边还有什么卡片」，owner 要的是「这条用例现在是什么状态」——
//   在测 拆成 待开跑 / 正在测（最近 2 小时有动静）：没人在跑的不能说成在测；
//   完成 只算真验完的（没有「验不了」）；没卡片但有验不了的单独一栏，不能被读成通过（「没证据表明不行」≠「行」）。
const COLS = ['review', 'todo', 'running', 'blind', 'cant', 'done'];
const COL_LABEL = { review: '等你批准', todo: '待开跑', running: '正在测', blind: '待复核', cant: '验不了', done: '完成' };
const ACTIVE_MS = 2 * 3600e3;
const runMtime = run => { try { return statSync(join(RUNS, run, 'result.json')).mtimeMs; } catch { return 0; } };
const latestRunOfCase = (did, c) => runs.filter(r => r.res?.case === c && (r.res?.demand?.id || r.res?.demand) === did)
  .sort((x, y) => (y.res.run_seq || 0) - (x.res.run_seq || 0))[0]?.id || null;
function ownerStage(dr, live, st, c) {
  const k = stageOf(live, c);
  if (k === 'review' || k === 'blind') return k;
  if (k === 'exec') { const r = latestRunOfCase(dr.did, c); return r && Date.now() - runMtime(r) < ACTIVE_MS ? 'running' : 'todo'; }
  const blocked = [...st].some(([key, v]) => key.startsWith(`${c}::`) && v.status === 'blocked');
  return blocked ? 'cant' : 'done';
}
// 能信几成：每条有结论的断言归一类（互斥，按「最不可信」优先）。同一份计算也给侧栏用，两处数字对得上
const shotsMemo = new Map();
const runHasShots = run => { if (!shotsMemo.has(run)) shotsMemo.set(run, appShotsIn(join(RUNS, run)).length > 0); return shotsMemo.get(run); };
function trustOf(st) {
  const t = { solid: 0, self: 0, unreviewed: 0, noshot: 0, gap: 0, cant: 0, na: 0, todo: 0 };
  for (const v of st.values()) {
    if (v.status === 'todo') { t.todo++; continue; }
    if (v.status === 'gap') { t.gap++; continue; }   // 记的是通过、证据不全（assertionGaps）：不算能信
    if (v.status === 'blocked') { t.cant++; continue; }
    if (v.status === 'na' || v.status === 'skip') { t.na++; continue; }
    const plat = v.run && RUN_BY_ID.get(v.run)?.res?.platform;
    if (v.run && RUNTIME_PLATFORMS.includes(plat) && !runHasShots(v.run)) { t.noshot++; continue; }
    const rv = evidenceItems(v).map(x => x.rv);
    if (!rv.length || rv.some(x => x.state !== 'ok')) t.unreviewed++;
    else if (rv.some(x => x.by === 'self')) t.self++;
    else t.solid++;
  }
  return t;
}
const KIND_CN = { attention: '等人回答', owner_answered: '照你的答复做', unexec_due: '跑不了的用例待处理', pre_due: '前提待核', proposal_due: '测法建议待定', unexec_fix: '补齐后再跑', handover_due: '旧需求用例交接', plan_draft: '评审单待改', replay_due: '待回放缓存', case_review_due: '用例待评审',
  case_rereview_due: '用例待跑后复评', case_edit_due: '用例改动待登记', trigger_consult: '非真实触发待查',
  finding_unclear: 'finding 待补写', finding_own: '执行者自修项', blocker_own: '执行者自己的能力缺口',
  blocker_unasked: '阻塞待整理提问', round_stale: '被测代码变了', scope_due: '改动待研究', scope_audit_due: '删段五问待答',
  scope_chain_due: '调用链待认领', evidence_gap: '证据待补齐', device_needed: '缺设备', device_wait: '等设备', step_todo: '步骤待截图',
  expect_todo: '断言待判', rejected: '复核驳回待补', review_due: '证据待复核', report_due: '待出报告', observe_upgrade_due: '手记待升机判',
  run_needed: '待开新运行', smoke_needed: '待冒烟', device_changed: '设备变了待核对', smoke_env: '冒烟待查环境',
  smoke_failed: '冒烟没过', shot_missing: '待重测补截图', run_misfiled: '挂错需求', stalled: '运行停滞' };
// 一张 blocker 卡片里可能合并了多条断言（blockers: [B1, B2, B3]）：计数和 --ack 都按展开后的全集算
const blockerIds = cs => [...new Set(cs.flatMap(c => (c.blockers?.length ? c.blockers : [c.blocker]).filter(Boolean)))];
const blockerCount = cs => { const ids = blockerIds(cs); return ids.length || cs.length; };
const blockerGroups = cs => [...cs.reduce((m, c) => { const k = String(c.question || '').trim(); (m.get(k) || m.set(k, []).get(k)).push(c); return m; }, new Map())];
function blockerForm(did, cs) {
  const c0 = cs[0], bids = blockerIds(cs).join(',');
  return DECIDE_URL
    ? `<form class="ak" data-d="${esc(did)}" data-b="${esc(bids)}"><div class="ak-opts">${(c0.options || []).map(o => `<label class="ako"><input type="radio" name="pick" value="${esc(o)}"> <span>${esc(o)}</span></label>`).join('')}</div><div class="ak-foot"><textarea name="note" rows="1" placeholder="补一句（不在选项里的也可以直接写）"></textarea><button>记下答复</button> <span class="ap-msg dim"></span></div></form>`
    : (c0.options || []).map(o => `<div>${esc(o)}</div>`).join('');
}
// 卡片自带「怎么答」的（提问、测法建议、跑不了的用例……，见 core/cards.mjs answerItem）：照卡片画，选项序号和原话交给服务端，
// 服务端从现算的卡片里取命令。看板不再为每种问题单写一套，新加的种类自动能在这里答
const ANSWER_TK = { asks: '回答', handover_drop: '确认缩范围' };
const ANSWER_GROUP = { asks: '个问题等你答', handover_drop: '条旧用例放弃待确认' };
const DEDICATED_ANSWER = new Set(['plan_approval', 'finding', 'blocker']);
function answerBlock(did, c, it) {
  const lines = String(it.question || '').split('\n').filter(Boolean);
  const opts = (it.options || []).map((o, i) => `<label class="ako"><input type="radio" name="pick" value="${i}"> <span><b>${esc(o.label)}</b>${o.effect ? ` <span class="dim">${esc(o.effect)}</span>` : ''}</span></label>`).join('');
  const form = DECIDE_URL
    ? `<form class="aw" data-d="${esc(did)}" data-k="${esc(it.key)}" data-pick="${esc(it.pick || '')}"><div class="ak-opts">${opts}</div><div class="ak-foot"><textarea name="note" rows="1" placeholder="${it.pick === 'required' ? '补一句（可不写）' : '补一句（不在选项里的也可以直接写）'}"></textarea><button>定了</button> <span class="ap-msg dim"></span></div></form>`
    : (it.options || []).map(o => `<div>${esc(o.label)}：${esc(o.effect || '')}</div>`).join('');
  return `<details class="ctree sfnode dz dz-inline"><summary><span class="tk">${ANSWER_TK[c.subject] || '回答'}</span> <b>${esc(clipStr(lines[lines.length - 1] || '', 56))}</b><span class="dz-act">展开回答</span></summary><div class="ctree-b">`
    + (lines.length > 1 ? `<div class="dz-row"><div class="dz-q">${lines.slice(0, -1).map(esc).join('<br>')}</div></div>` : '')
    + (it.context ? `<div class="dz-row"><b>来龙去脉</b><div class="dz-q">${esc(it.context).replace(/\n/g, '<br>')}</div></div>` : '')
    + (it.recommend ? `<div class="dz-row"><b>执行者推荐</b><div class="dz-q">${esc(it.recommend)}</div></div>` : '')
    + `<div class="dz-row"><b>你的决定</b><div>${form}</div></div></div></details>`;
}
const laneName = t => clipStr(String(t || '').split(/[（(：:；;]/)[0], 42);
function liveFlow(dr, st, live, waitOwner) {
  const { plan, cards, stages } = live;
  const names = new Set([...st.keys()].map(k => k.split('::')[0]));
  for (const c of stages.keys()) names.add(c);
  const os = new Map([...names].map(c => [c, ownerStage(dr, live, st, c)]));
  const at = new Map(COLS.map(k => [k, []]));
  for (const c of names) at.get(os.get(c)).push(c);
  const n = k => at.get(k).length;
  const askOf = c => !!stages.get(c)?.ask;
  const reportPending = new Set(cards.filter(c => c.kind === 'report_due').map(c => RUN_BY_ID.get(c.run)?.res?.case).filter(Boolean));
  const stuck = new Set(cards.filter(c => c.kind === 'stalled').map(c => RUN_BY_ID.get(c.run)?.res?.case).filter(Boolean));
  const kept = approvedCases(plan).size;
  // ---- 能信几成：一行，放最上面 ----
  const t = trustOf(st), concl = st.size - t.todo;
  const trust = `<div class="trust"><b>进度：${st.size} 条断言，${concl} 条有结论</b>${t.todo ? `、${t.todo} 条还没测` : ''}${t.na ? `、${t.na} 条不适用` : ''} <span class="dim">· 有结论的里 ${t.solid} 条经过盲审、有 app 截图，可以直接信</span>${[
    t.self && `<span class="t-warn">${t.self} 条只有执行者自审</span>`, t.unreviewed && `<span class="t-warn">${t.unreviewed} 条还没复核</span>`,
    t.noshot && `<span class="t-bad">${t.noshot} 条没有 app 画面佐证</span>`, t.gap && `<span class="t-bad">${t.gap} 条记了通过但证据不全</span>`, t.cant && `<span class="t-bad">${t.cant} 条验不了</span>`,
  ].filter(Boolean).map((x, i) => (i ? ' · ' : '<br>要注意：') + x).join('')}</div>`;
  // ---- 等你：一件一行，就地办完 ----
  // 和需求页顶上的「等你处理」是同一份：都由 ownerTodo 从 next 标成 who=owner 的卡片画（L4 一份计算）。
  // 以前这里另算一遍（评审只认新加的用例、只画阻塞和 finding），会和需求页、执行者手里的卡片对不上
  const asks = ownerTodo(dr.did).map(x => `<li>${x}</li>`);
  // 还没写成问题的阻塞不摆给你：那是执行者的活（blocker_unasked 卡片），这里只说一声有多少
  const unasked = cards.filter(c => c.kind === 'blocker_unasked');
  const unaskedN = unasked.reduce((n, c) => n + (c.blockers?.length || 1), 0);
  const pending = unasked.length ? `<div class="meta">另有 ${unasked.length} 个阻塞（卡住 ${unaskedN} 条断言）执行者还在写成你能拍板的问题，写好了会出现在这里</div>` : '';
  const you = (asks.length ? `<div class="you"><div class="you-h">等你 · ${asks.length} 件</div><ol>${asks.join('')}</ol></div>` : '<div class="you ok">没有等你的事</div>') + pending;
  // ---- 泳道：默认每格只给数字 + 这一面的进度，点开看用例 ----
  const laneOf = new Map();
  for (const sf of plan.surfaces || []) for (const c of [...(sf.reuse || []), ...(sf.new || [])]) if (!laneOf.has(c)) laneOf.set(c, sf.id);
  const lanes = [...(plan.surfaces || []).map(sf => ({ id: sf.id, label: sf.change || sf.id })), { id: '评审单外', label: '调查型用例（不在评审单里）' }]
    .map(l => ({ ...l, cases: [...names].filter(c => (laneOf.get(c) || '评审单外') === l.id) })).filter(l => l.cases.length);
  const cell = (cs, k) => {
    if (!cs.length) return '<span class="kz">—</span>';
    const sub = k === 'todo' ? cs.filter(c => stuck.has(c)).length && `${cs.filter(c => stuck.has(c)).length} 开了没跑完`
      : k === 'done' ? cs.filter(c => reportPending.has(c)).length && `${cs.filter(c => reportPending.has(c)).length} 报告待生成` : 0;
    const hot = cs.filter(askOf).length;
    return `<span class="kn kn-${k}">${cs.length}</span>${hot ? `<span class="kn-ask">${hot} 等你</span>` : ''}${sub ? `<span class="kn-sub">${sub}</span>` : ''}`;
  };
  const chip = c => `<button class="kc${askOf(c) ? ' ask' : ''}" data-f="case:${esc(c)}" title="${esc(c)}">${esc(ALL_CASES[c]?.title || c)}${askOf(c) ? '<em>等你答复</em>' : stuck.has(c) ? '<em class="g">开了没跑完</em>' : reportPending.has(c) ? '<em class="g">报告待生成</em>' : ''}</button>`;
  const laneRow = l => {
    const by = Object.fromEntries(COLS.map(k => [k, l.cases.filter(c => os.get(c) === k)]));
    const pct = Math.round(by.done.length / l.cases.length * 100);
    const words = COLS.filter(k => k !== 'done' && by[k].length).map(k => `<span class="ln-w ln-w-${k}">${COL_LABEL[k]} ${by[k].length}</span>`).join('');
    return `<details class="ln ln2"><summary class="ln2-row"><span class="ln-name" title="${esc(l.label)}"><b>${esc(laneName(l.label) || l.label || l.id)}</b></span>
      <span class="ln-p"><span class="ln-bar"><i style="width:${pct}%"></i></span>${by.done.length}/${l.cases.length} 完成</span><span class="ln2-w">${words}</span></summary>
      <div class="ln2-body"><div class="dim">${esc(l.label)}</div>${COLS.filter(k => by[k].length).map(k => `<div class="ln2-grp"><span class="ln2-k">${COL_LABEL[k]}</span>${by[k].map(chip).join('')}</div>`).join('')}</div></details>`;
  };
  const board = `<div class="lanes"><div class="ln2-row ln-head"><span class="ln-name">这次改了什么 <button class="ln-all">全部展开</button></span><span class="ln-p">完成</span><span class="ln2-w">还差</span></div>${lanes.map(laneRow).join('')}</div>`;
  const line = `<div class="progline"><b>${names.size} 条用例</b>${COLS.map(k => n(k) ? ` · <button class="flt" data-f="o:${k}">${COL_LABEL[k]} ${n(k)}</button>` : '').join('')} · <button class="flt" data-f="">看全部</button></div>`;
  const busy = [n('running') && `${n('running')} 条正在测`, n('todo') && `${n('todo')} 条等执行者开跑${stuck.size ? `（其中 ${stuck.size} 条开了没跑完）` : ''}`, n('blind') && `${n('blind')} 条证据待复核`].filter(Boolean);
  const them = `<div class="meta">执行者那边：${busy.length ? busy.join(' · ') : '没有要做的'}${n('done') === names.size && !waitOwner ? ' —— 这一轮做完了' : ''}</div>` + idleLine(dr.did, cards);
  return trust + you + line + board + them + pulledList(dr, cards);
}
// 执行者手上还有活、却没有会话绑在这条需求上 = 没人在跑，停钩子也拦不住谁。owner 看到一堆「待测」时最想知道的就是这个：
// 谁停的、什么时候、为什么、怎么让它接着做（记录来自 acceptkit loop stop --why）
function idleLine(did, cards) {
  const left = cards.filter(c => c.kind !== 'attention').length;
  if (!left) return '';
  const on = listLoopBindings(ROOT).filter(b => b.demand === did && !b.key.startsWith('told:'));
  if (on.length) return `<div class="meta">▶ 有执行者在跑这条需求（会话 <code>${esc(on[0].key.replace(/^cwd:/, '').slice(0, 8))}</code>，${esc(shortTime(on[0].at))} 接手）${on.length > 1 ? `，另有 ${on.length - 1} 个会话` : ''}</div>`;
  const st = lastLoopStop(ROOT, did);
  return `<div class="idle"><b>⏹ 现在没有执行者在跑这条需求</b>，执行者手上还有 ${left} 件事。`
    + (st ? `上一个执行者（会话 <code>${esc(String(st.session).slice(0, 8))}</code>）${esc(shortTime(st.at))} 自己停下，当时还剩 ${st.left} 件；它写的理由：「${esc(st.why)}」。`
      : '没有记下停的理由：执行者没认领（没跑 acceptkit loop start），或者是在「停要写理由」之前停的。')
    + `<div class="dim">要接着测：在执行会话里说「继续验收 ${esc(did)}」，它会 acceptkit loop start ${esc(did)} 后照 next 往下做。</div></div>`;
}
// 这条用例的结论出自哪个运行，那个运行里工具截的 app 画面：读的人一眼看到「真在 app 上跑过、停在哪页」。
// 一张都没有就直说 —— 以前这里只列断言的文本证据，一个需求跑了两百多个运行，页面上一张能看的图都没有。
function caseShots(es) {
  const recs = es.map(([, v]) => v).filter(v => v.run);
  if (!recs.length) return '';
  const run = recs.sort((x, y) => (y.t || 0) - (x.t || 0))[0].run;
  const plat = RUN_BY_ID.get(run)?.res?.platform;
  if (!RUNTIME_PLATFORMS.includes(plat)) return '';
  const shots = appShotsIn(join(RUNS, run)).filter(m => m.file && existsSync(join(RUNS, run, m.file)));
  if (!shots.length) return `<div class="noshot">这条用例的结论没有一张 app 画面佐证（运行 <code>${esc(run)}</code> 里没有工具截的图）—— 要重测补截图</div>`;
  return `<div class="cshots">${shots.slice(0, 8).map(m => `<figure class="gcell"><img loading="lazy" src="${imgSrc(m.file, join(RUNS, run, m.file))}" alt="${esc(m.file)}"/><figcaption>${esc((m.label || m.file).split('/').pop())}</figcaption></figure>`).join('')}${shots.length > 8 ? `<span class="dim">另 ${shots.length - 8} 张见运行 ${esc(run)}</span>` : ''}</div>`;
}
function renderRoundPanel(dr, i) {
  const rd = dr.rf.rounds[i], st = dr.states[i], mem = dr.mem[i], t = stTally(st);
  const src = {}; for (const v of st.values()) src[v.source] = (src[v.source] || 0) + 1;
  const imp = rd.impact || {};
  const byCase = new Map();
  for (const [k, v] of st) { const [c, e] = k.split('::'); (byCase.get(c) || byCase.set(c, []).get(c)).push([e, v]); }
  // 最新一轮按用例所在的那一步排（等批准的排最前），每行带上它在哪一步
  const live = liveOf(dr, i), rank = c => live ? STAGES.findIndex(([k]) => k === stageOf(live, c)) : 0;
  const caseRows = [...byCase.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0])).map(([c, es]) => {
    const ct = { pass: 0, fail: 0, blocked: 0, todo: 0, skip: 0, na: 0 }; es.forEach(([, v]) => ct[v.status]++);
    const here = es.filter(([, v]) => v.source === 'here').length, reset = es.filter(([, v]) => v.source === 'reset').length;
    // 用例先说人话（标题 + 为什么要验），id 退成小字；每条断言带原文和证据 —— 只看 id 和「通过 4」建立不了信任
    const cs = cases.find(x => x.case === c);
    const asserts = new Map(); if (cs) walkExpects(cs.tree || [])(x => asserts.set(String(x.id), x.assert || ''));
    return `<details class="rcase st-${aggOf(ct) === 'pass' ? 'pass' : ct.fail ? 'fail' : 'todo'}"${live ? ` data-case="${esc(c)}" data-stage="${stageOf(live, c)}" data-o="${ownerStage(dr, live, st, c)}"${live.stages.get(c)?.ask ? ' data-ask="1"' : ''}` : ''}><summary><span class="dot ${statusClass(aggOf(ct))}"></span>
      ${live ? `<span class="stg stg-${ownerStage(dr, live, st, c)}">${COL_LABEL[ownerStage(dr, live, st, c)]}${live.stages.get(c)?.ask ? ' · 等你答复' : ''}</span> ` : ''}<b>${esc(cs?.title || c)}</b> ${tallyBadges(ct)} <small class="dim">本轮测 ${here}${reset ? ` · 重置 ${reset}` : ''} · <a class="caselink" href="#run=case:${esc(c)}">${esc(c)}</a></small></summary>
      ${cs?.why ? `<div class="cwhy">${esc(String(cs.why).slice(0, 400))}${String(cs.why).length > 400 ? '…' : ''}</div>` : ''}
      ${caseShots(es)}
      <table class="tbl"><thead><tr><th>断言</th><th>状态</th><th>来源</th><th>证据</th><th>记录</th></tr></thead><tbody>` +
      es.sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true })).map(([e, v]) => `<tr><td><code class="dim">${esc(e)}</code> ${esc(asserts.get(e) || '')}</td><td><span class="tb ${v.status === 'blocked' ? 'blk' : v.status}">${ST_LABEL[v.status] || v.status}</span>${consultHtml(e, asserts.get(e), v)}</td>
        <td>${SRC_LABEL[v.source] || v.source}${v.source === 'inherited' ? ` ← ${esc(v.round)}` : ''}${v.source === 'reset' ? `（${esc(v.round)}）：${esc(v.reason || '')}` : ''}</td>
        <td class="evcol">${recordEvidence(v).html || (v.run ? '<span class="dim">没有挂证据</span>' : '')}</td>
        <td>${v.run ? `<code>${esc(v.run)}</code> · ${esc(shortTime(new Date(v.t).toISOString()))}${findIds(v.finding).map(id => ` <span class="bs self">${esc(id)}</span>`).join('')}<div class="dim">${esc((v.actual || '').slice(0, 140))}</div>` : ''}</td></tr>`).join('') +
      `</tbody></table></details>`;
  }).join('');
  const sessLinks = mem.sessions.map(sid => execs.find(x => x.session === sid) ? `<a class="caselink" href="#run=${esc(sid)}">${esc(sid)}</a>` : `<code>${esc(sid)}</code>`).join(' · ');
  const k = `round:${dr.did}:${rd.id}`;
  // 有效截图规则：本轮的 run 里工具截的 app 画面（按截图时刻落在本轮之内算）。一张都没有就在状态条下面直说 ——
  // 实测：有一轮的几个 run 全是文本证据，面板却只显示「通过」，读的人要自己去翻证据目录才发现。
  const nextAt = dr.rf.rounds[i + 1]?.opened_at;
  const shots = mem.runs.flatMap(r => appShotsIn(join(RUNS, r)).map(m => ({ ...m, run: r })))
    .filter(m => !m.at || (m.at >= rd.opened_at && (!nextAt || m.at < nextAt)));
  // 迁移进来的 run（规则定下之前按当时的规矩跑的）不追溯 —— 与 report / record 的 legacyRun 同一口径
  const ruled = mem.runs.filter(r => !runs.find(x => x.id === r)?.res?.demand?.migrated);
  // 与 next 的 shot_missing 同一口径（rounds.mjs noShotHolders）：只数本轮结论现在还出自它的运行，被后来的运行覆盖了的不再标红
  const bareRun = (r, rdId) => { const res = runs.find(x => x.id === r)?.res; return !!res && RUNTIME_PLATFORMS.includes(res.platform || res.device?.platform) && !res.demand?.migrated && !staticOnlyRun(ROOT, res) && !shots.some(m => m.run === r) && !appShotsIn(join(RUNS, r)).some(shotInRound(dr.rf, rdId)); };
  const noShotRuns = [...noShotHolders(st, bareRun, { here: true }).keys()];
  const shotLine = !mem.records || !ruled.length ? '' : !shots.length
    ? `<div class="rule bad-rule">⚠️ <b>本轮没有一张 app 操作截图</b>（${ruled.length} 个 run 全是文本证据）。违反有效截图规则：验收过程和结果要有真实 app 画面能证明。这一轮的「通过」只有探针日志支撑。</div>`
    : noShotRuns.length ? `<div class="rule bad-rule">⚠️ 本轮 app 操作截图 ${shots.length} 张，但 ${noShotRuns.length} 个 run 一张都没有：${noShotRuns.map(r => `<code>${esc(r)}</code>`).join(' · ')}</div>`
    : `<div class="meta">这一轮新跑的 ${ruled.length} 个运行截了 ${shots.length} 张 app 画面（继承来的结论有没有画面，看本轮顶部进度摘要）</div>`;
  // 冒烟：这一轮的包过没过冒烟，和用例本身的失败分开说（包没跑通时，用例的 fail 多半是包的问题）
  const smokeLine = Object.keys(PROJ.config.smoke || {}).map(p => {
    const sr = mem.runs.map(r => ({ id: r, r: resById(r) })).filter(x => x.r?.case === `smoke-${p}`)
      .sort((a, b) => (a.r.run_seq || 0) - (b.r.run_seq || 0));
    const sm = smokeState(sr, smokeSpec(PROJ.config, p));
    if (sm.state === 'none') return i === dr.rf.rounds.length - 1 ? `<div class="rule bad-rule">🚬 本轮（${esc(p)}）还没冒烟：冒烟过了才开跑用例</div>` : '';
    const what = [...sm.failed.map(f => `${esc(f.id)} ${esc(f.assert || '')}：${esc(f.actual || f.status)}`), ...sm.env.bad.map(c => `环境 ${esc(c.title || c.id)}${c.why ? `：${esc(c.why)}` : ''}`)];
    return sm.state === 'pass' ? `<div class="meta">🚬 本轮的包冒烟通过（${esc(p)}，运行 <code>${esc(sm.run)}</code>）</div>`
      : sm.state === 'fail' ? `<div class="rule bad-rule">🚬 <b>本轮的包冒烟没过</b>（${esc(p)}，运行 <code>${esc(sm.run)}</code>）：${what.join('；')}。这一轮用例的失败可能是包的问题，不一定是用例本身</div>`
      : `<div class="meta">🚬 本轮冒烟进行中（${esc(p)}，运行 <code>${esc(sm.run)}</code>${sm.todo.length ? `，还没读：${sm.todo.map(esc).join(' ')}` : ''}${sm.env.done ? '' : '，环境还没查'}）</div>`;
  }).join('');
  return `<section class="panel" data-k="${esc(k)}" hidden>
    <div class="phead"><h1>${esc(dr.demand.title)} · 第 ${rd.seq} 轮（共 ${dr.rf.rounds.length} 轮）</h1><button class="copylink" data-k="${esc(k)}">复制链接</button></div>
    ${roundFlow(dr, i, st, mem)}
    ${smokeLine}
    <div class="whole"><b>按断言数</b> ${tallyBadges(t)}
      <span class="dim">共 ${st.size} 条断言 · 本轮测 ${src.here || 0} · 继承 ${src.inherited || 0} · 重置待测 ${src.reset || 0} · 从没测过 ${src.never || 0}</span></div>
    ${shotLine}
    <h3>这一轮覆盖的用例（${byCase.size} 条，点开看每条断言）</h3>${caseRows || '<div class="meta">这一轮还没有用例。</div>'}
    <h3>代码版本</h3>${codeTable(rd)}
    <h3>相对上一轮（${esc(rd.base || '—')}）的改动</h3>${changesBlock(rd) || '<div class="meta">首轮。</div>'}
    <h3>影响评估</h3><div class="rule"><b>${esc(imp.by === 'migration' ? '存量迁移' : `评估人 ${imp.by || '?'} · ${shortTime(imp.at)}`)}</b>${esc(imp.summary || '—')}
      ${(imp.reset || []).length ? `<ul class="pre">${imp.reset.map(x => `<li><code>${esc(x.key)}</code> —— ${esc(x.why || '')}</li>`).join('')}</ul>` : ''}
      <div class="dim">${esc(imp.inherit_note || '')}</div></div>
    <h3>本轮执行</h3><div class="meta">开轮 ${esc(shortTime(rd.opened_at))} · 本轮记录 ${mem.records} 条 · run ${mem.runs.length} 个 · 执行（session）：${sessLinks || '—'}</div>
    <h3>发现（findings）与结论</h3>${renderFindings(dr, i, st)}
  </section>`;
}

// 入口放最上面：用例与操作集是「资产」，执行记录是「流水」。
// 之前把两个入口接在 28 条执行记录后面，等于藏在滚动条底部——找不到就等于没有。
// ---- 「等你定」：待 owner 裁定的 finding 必须在顶层一眼看见 ----
// 之前它们只活在「某一轮」面板里、与已定的混排（实测一个需求有近百条 finding，待决的几条要展开两层才找得到）。
// 要 owner 确认的 finding 必须单独高亮，否则他根本找不到。
// 按需求分组，并默认只看**最近活跃**的需求 —— 全项目累积 103 条「待 owner 定」里，
// 绝大多数是早期需求的历史条目（最早那几轮的，早已不成立）。
// 全部塞进横幅等于噪音，owner 一眼看不出哪几条是现在要他定的。
// 还没跑过的新评审单也算活跃：它的 finding 恰恰是开跑前要 owner 定的
const DEMANDS_MAP = loadDemands(ROOT);
const isActiveDid = did => isDemandActive(DEMANDS_MAP.get(did));
let _peerIndex = null;
const peerIndex = () => (_peerIndex ||= buildPeerIndex(ROOT, { demandsMap: DEMANDS_MAP, plans: PLANS }));
const __activeDids = new Set([...demandRounds.filter(dr => isActiveDid(dr.did)).slice(0, 2).map(dr => dr.did), ...planOnlyFresh.filter(p => isActiveDid(p.demand)).map(p => p.demand)]);   // 侧栏已按最近活跃排序
const pendingAll = allPlans(ROOT).flatMap(p =>
  (p.findings || [])
    .filter(awaitingOwner)          // 只有「待 owner 定」这一类：与 next 的 finding 卡片同一个判断（core/next.mjs）
    .map(f => ({ ...f, demand: p.demand, dtitle: p.title })))
  .sort((a, b) => Number(String(b.id).slice(1)) - Number(String(a.id).slice(1)));
// 「已被后续 finding 取代 / 已有答案 / 执行者自己的活」由执行者用 plan settle 显式收口（带理由、owner 可推翻），
// 这里只认那个字段 —— 以前按「后面的条目点名了前面的 Fxx」来猜，会把「回答了 F89 第 3 项」误当成取代整条 F89。
const pendingFindings = pendingAll.filter(f => __activeDids.has(f.demand));
const pendingOlder = pendingAll.length - pendingFindings.length;
const settledActive = allPlans(ROOT).filter(p => __activeDids.has(p.demand)).flatMap(p => (p.findings || []).filter(f => f.settled && !f.decided_by)).length;

// 横幅只做一件事：告诉 owner「有 N 条在等你」并一步带到裁定页。
// 以前一行塞 6 条截断的 finding 标题 + 一句口径说明，占三行、标题截断看不懂，而且链接 href="#decide"
// 不是面板路由（#run=<键>），点了没反应。条目链接带 &f=<Fxx>：落到裁定页并展开、滚到那一条。
const askOf = f => String(f.decide || f.what).split('\n')[0];
// 写得 owner 定不了的（缺性质 / 影响 / 为什么 / 选项，或被 owner 退回）不算「等你定」——那是执行者的待办。
// 硬摆给 owner = 逼他在看不懂的情况下拍板。
const readyFindings = pendingFindings.filter(findingReady);
const unclearFindings = pendingFindings.filter(f => !findingReady(f));
const pendingByDemand = [...readyFindings.reduce((m, f) => m.set(f.demand, (m.get(f.demand) || 0) + 1), new Map())];
const decideBanner = pendingFindings.length
  ? `<div class="needyou"><a class="ny-go" href="#run=decide"><b>等你定 ${readyFindings.length} 条</b></a>`
    + `<span class="dim">${pendingByDemand.map(([d, n]) => `${esc(d)} ${n} 条`).join(' · ')}${unclearFindings.length ? ` · 另 ${unclearFindings.length} 条执行者还在补写` : ''}</span>`
    + readyFindings.slice(0, 2).map(f =>
        `<a class="ny-item" href="#run=decide&d=${esc(f.demand)}&f=${esc(f.id)}" title="${esc(askOf(f))}"><code>${esc(f.id)}</code> ${esc(askOf(f))}</a>`).join('')
    + `</div>` : '';

// 裁定页：owner 来这里是要**拍板**。每条按 owner 拍板前要问的顺序摆：
// 要你定什么 → 这是什么性质（bug / 设计 / 用例自己的问题…）、影响多大 → 读懂要知道的那件事 → 选项和各自后果、执行者推荐。
// 代码标识、断言原文这类技术细节折叠在最后。能在页面上直接写回（管理页面出的看板才有写入口 —— 本地文件打开时只给命令）。
// 看不懂可以「退回重写」：不算拍板，只记哪里看不懂（原话），执行者改写后回到这里。
const DECIDE_URL = EV_BASE ? EV_BASE.replace(/\/evidence$/, '/decide') : '';
const OWNER = ownerIdentity();   // 在看板上点「批准 / 定」的人：这台电脑的主人（管理页面写回时由服务填同一个身份）
const KIND_SHORT = { product_bug: '产品缺陷', design_gap: '设计缺陷', spec_unclear: '需求没写清', test_defect: '用例/工具的问题', env: '环境问题' };
const LETTERS = 'ABCDEFGH';
function decideCard(f, open, { inline = false } = {}) {
  const opts = f.options || [];
  const rec = String(f.recommend || '');
  const radioName = `${inline ? 'dzi' : 'dz'}-${esc(f.demand)}-${esc(f.id)}`;
  const sum = inline
    ? `<span class="tk">定一件事</span> <b>${esc(askOf(f))}</b> <span class="kd kd-${esc(f.kind)}">${esc(KIND_SHORT[f.kind] || '')}</span> <code class="dim">${esc(f.id)}</code><span class="dz-act">展开拍板</span>`
    : `<span class="dot fail"></span><code class="ct-id">${esc(f.id)}</code><span class="ct-t"><b>${esc(askOf(f))}</b><span class="dim"><span class="kd kd-${esc(f.kind)}">${esc(KIND_SHORT[f.kind] || '')}</span> ${esc(f.what)}${f.at ? ` · ${esc(shortTime(f.at).slice(0, 10))}` : ''}</span></span>`;
  return `<details class="ctree sfnode st-blocked dz${inline ? ' dz-inline' : ''}" data-f="${esc(f.id)}" data-d="${esc(f.demand)}"${open ? ' open' : ''}><summary>${sum}</summary>
      <div class="ctree-b">
        <div class="dz-row"><b>性质</b><div>${esc(FINDING_KINDS[f.kind] || '')}</div></div>
        <div class="dz-row"><b>影响范围</b><div class="dz-q">${esc(f.impact)}</div></div>
        <div class="dz-row"><b>为什么</b><div class="dz-q">${esc(f.why)}</div></div>
        <div class="dz-row"><b>要你定</b><div class="dz-q">${esc(String(f.decide || ''))}</div></div>
        <div class="dz-row"><b>选项</b><div class="dz-opts">${opts.map((o, i) => `<label class="dz-opt"><input type="radio" name="${radioName}" value="${LETTERS[i]}" data-label="${esc(o.label)}"${DECIDE_URL ? '' : ' disabled'}>
          <span><b>${LETTERS[i]}. ${esc(o.label)}</b><span class="dim"> → ${esc(o.effect)}</span></span></label>`).join('')}
          <div class="dz-rec">执行者推荐：${esc(rec)}</div></div></div>
        ${DECIDE_URL ? `<div class="dz-form"><textarea rows="2" placeholder="补充（可不填）；或写下哪里看不懂，点「看不懂，退回」"></textarea>
          <button class="dz-ok">记下决定</button><button class="dz-back">看不懂，退回重写</button><span class="dz-msg dim"></span></div>` : ''}
        ${f.detail ? `<details class="dz-tech"><summary class="dim">技术细节（${String(f.detail).length} 字，给要核对的人看）</summary><pre class="flist">${esc(String(f.detail))}</pre></details>` : ''}
        <details class="dz-tech"><summary class="dim">${DECIDE_URL ? '或在终端' : '裁定命令'}</summary><pre class="flist">acceptkit plan decide ${esc(f.demand)} --finding ${esc(f.id)} --by &lt;你&gt; --quote "&lt;你的原话&gt;"
acceptkit plan bounce ${esc(f.demand)} --finding ${esc(f.id)} --by &lt;你&gt; --quote "&lt;哪里看不懂&gt;"</pre></details>
      </div></details>`;
}
function renderDecide() {
  if (!pendingFindings.length) return '<div class="meta">没有待裁定的 finding。</div>';
  const head = `<div class="meta">最近活跃的需求里写清楚了、等你拍板的 ${readyFindings.length} 条，新的在前。每条按「性质 · 影响 · 为什么 · 选项」摆好，选一个就能定。`
    + (unclearFindings.length ? ` 另有 ${unclearFindings.length} 条执行者还没写清楚，放在最下面，不用你看。` : '')
    + (settledActive ? ` ${settledActive} 条执行者已收口（被更正取代 / 已有答案 / 执行者自己的活），理由在各轮面板的 findings 里，不认可可以直接改判。` : '')
    + (pendingOlder ? ` 早期需求还有 ${pendingOlder} 条没定，在各自的轮面板里。` : '')
    + `</div>`
    + (DECIDE_URL ? `<div class="dz-who dim">在这里定的都以 ${esc(OWNER)} 的身份记下（这台电脑的主人）</div>` : '');
  const groups = pendingByDemand.map(([did]) => {
    const fs = readyFindings.filter(f => f.demand === did);
    return `<h3>${esc(did)} · ${esc(fs[0].dtitle || '')}（${fs.length} 条）</h3>` + fs.map(f => decideCard(f, readyFindings.length <= 3)).join('');
  });
  const unclear = unclearFindings.length ? `<details class="dz-unclear"><summary><h3>执行者还没写清楚（${unclearFindings.length} 条）</h3><span class="dim">缺性质 / 影响 / 为什么 / 选项，或被你退回过；补写合格后自动上去</span></summary>`
    + unclearFindings.map(f => `<div class="sfc-l"><code>${esc(f.demand)}/${esc(f.id)}</code> ${esc(f.what)}<div class="dim">${findingProblems(f).map(x => esc(x)).join('<br>')}</div></div>`).join('')
    + `</details>` : '';
  return head + groups.join('') + unclear;
}

// 定期优化包（core/timing.mjs）：最新一份的内容原样摆出来，处理完的写着怎么处理的
const TUNE_LAST = tunePacks(ROOT).at(-1) || null;
// 顶部一行标签（业界常见的仓库 / 项目页导航）：名字 + 数字，说明放到悬停提示里。以前是左侧 290px 一整栏，窄窗口里内容被挤得只剩一条
const tab = (k, label, cnt, tip, cls = '') => `<button class="nav" data-k="${esc(k)}" title="${esc(tip)}"><b>${label}</b>${cnt === '' || cnt == null ? '' : `<span class="cnt ${cls}">${esc(String(cnt))}</span>`}</button>`;
const navTop = tab('allcases', '用例', cases.length, '全部用例 · 点标题进详情')
  + tab('ops', '操作集', Object.keys(OPS).length, '操作：步骤 + 配图')
  + libs.map(lib => tab(lib.key, esc(lib.title), `${lib.done}/${lib.total}`, '常备用例')).join('')
  + (TUNE_LAST ? tab('tune', '优化包', TUNE_LAST.done ? '' : '待处理', `${TUNE_LAST.id} · ${TUNE_LAST.done ? '已处理' : '还没处理'}`, TUNE_LAST.done ? '' : 'warn') : '');

// 侧栏那颗点 = 面板顶上的 whole 状态，同一套 tallyOf 算出来（按断言，不按用例 verdict）。
// 两处用两套算法时，侧栏会显示「通过」而面板显示「有验不了的」—— 那种自相矛盾不该存在。
// owner 在这个需求上要做的事：批评审单、定 finding、认用例改动、答阻塞问题。每件一句话 + 当场办或一步跳过去
const nextMemo = new Map();
const cardsOf = did => { if (!nextMemo.has(did)) { let cs = []; try { cs = nextCards(ROOT, did) || []; } catch { /* 算不出卡片：当没有 */ } nextMemo.set(did, cs); } return nextMemo.get(did); };
function ownerTodo(did) {
  // 只画 next 标成 who=owner 的卡片（whoOf，core/next.mjs）：要不要你做、做哪几件，看板不自己判。
  // 每张 owner 卡片都必须落成一件；有专门答复区的（批准 / 拍板 / 阻塞）画专门的，其余带答复项的画答复块，
  // 什么都没有的照卡片原话列出来 —— 绝不出现「next 在等你、看板却说没有要你做的事」。
  const plan = PLANS.find(p => p.demand === did), cs = cardsOf(did).filter(c => c.who === 'owner'), out = [];
  const by = sub => cs.filter(c => c.subject === sub);
  for (const ap of by('plan_approval').slice(0, 1)) {
    if (!plan) { out.push(plainOwnerItem(ap)); continue; }
    const { added } = planDelta(plan), kept = approvedCases(plan).size;
    out.push(`<span class="tk">批准</span><b>${added.length ? `同不同意把 ${added.length} 条用例加进这次验收` : `同不同意评审单 v${plan.revision} 的改动`}</b>${kept ? ` <span class="dim">已同意过的 ${kept} 条照常测</span>` : ''}${approvalDetail(plan, added, kept)}`);
  }
  for (const c of by('finding')) {
    const f = (plan?.findings || []).find(x => x.id === c.finding);
    out.push(f ? decideCard({ ...f, demand: did }, false, { inline: true }) : plainOwnerItem(c));
  }
  for (const [q, grp] of blockerGroups(by('blocker'))) {
    const cases = [...new Set(grp.map(c => RUN_BY_ID.get(c.run)?.res?.case).filter(Boolean))];
    const c0 = grp[0];
    out.push(`<details class="ctree sfnode st-blocked dz dz-inline dz-blk"><summary><span class="tk">回答</span> <b>${esc(q)}</b> <span class="dim">卡住 ${cases.length} 条用例、${blockerCount(grp)} 条断言</span><span class="dz-act">展开答复</span></summary><div class="ctree-b">`
      + `${c0.why ? `<div class="dz-row"><b>为什么问你</b><div class="dz-q">${esc(c0.why)}</div></div>` : ''}`
      + `<div class="dz-row"><b>影响用例</b><div class="dim">${cases.slice(0, 4).map(c => esc(clipStr(ALL_CASES[c]?.title || c, 44))).join('；')}${cases.length > 4 ? ' 等' : ''}</div></div>`
      + `${c0.recommend ? `<div class="dz-row"><b>执行者推荐</b><div class="dz-q">${esc(c0.recommend)}</div></div>` : ''}`
      + `<div class="dz-row"><b>答复</b><div>${blockerForm(did, grp)}</div></div></div></details>`);
  }
  // 同一类超过 3 件收成一组（一个需求可能攒了二十几条测法建议），展开后逐条定；「等你处理 N 件」里这一组算一件
  const bySub = new Map();
  for (const c of cs.filter(c => !DEDICATED_ANSWER.has(c.subject))) {
    if (!c.answer?.length) { out.push(plainOwnerItem(c)); continue; }
    for (const it of c.answer) (bySub.get(c.subject) || bySub.set(c.subject, []).get(c.subject)).push(answerBlock(did, c, it));
  }
  for (const [sub, blocks] of bySub) out.push(blocks.length <= 3 ? blocks.join('') : `<details class="ctree sfnode dz dz-inline"><summary><span class="tk">${ANSWER_TK[sub] || '回答'}</span> <b>${blocks.length} ${ANSWER_GROUP[sub] || '件事等你定'}</b><span class="dz-act">展开逐条定</span></summary><div class="ctree-b aw-group">${blocks.join('')}</div></details>`);
  return out;
}
// 没有专门答复区、也没带答复项的 owner 卡片：照卡片原话列出来（标题 + 交给你的那句话）
const plainOwnerItem = c => `<span class="tk">回答</span><b>${esc(c.title || '')}</b>${c.question ? `<div class="dim">${esc(clipStr(c.question, 300))}</div>` : ''}`;

// 侧栏：一个需求一行，不管还没跑、在跑还是跑完 —— 点进去永远是同一个需求页（最上面是等你做的事）。
// 轮次挂在它下面当历史记录；还没跑过的需求只列近 14 天动过的（更早的多半弃用了，link 照样直达）
// 需求页里的轮次切换：一轮一个标签，只有选中的那一轮取完整详情（round:<需求>:<轮> 面板，按需取）
const roundTabs = dr => dr.rf.rounds.map((rd, i) => ({ rd, i })).reverse().map(({ rd, i }) => {
    const ti = stTally(dr.states[i]);
    // 标签只给「已测 / 总条数」：已测 = 本轮测 + 继承来的（有结论的）；重置待测与从没测过的不算
    let tested = 0; for (const v of dr.states[i].values()) if ((v.source === 'here' || v.source === 'inherited') && v.status !== 'todo') tested++;
    const code = Object.values(rd.code || {})[0];
    return `<button class="rtab" data-rk="${esc(`round:${dr.did}:${rd.id}`)}" title="${code ? esc(`${code.branch || '?'} @ ${(code.commit || '').slice(0, 8)}`) : '代码版本未记录'}"><span class="dot ${statusClass(aggOf(ti))}"></span>第 ${rd.seq} 轮${Date.parse(rd.opened_at) > 0 ? ` · ${esc(shortTime(rd.opened_at).slice(0, 10))}` : ''} <small>${tested}/${dr.states[i].size}</small></button>`;
  }).join('');
const DEMAND_NAV = [...demandRounds.map(dr => ({ did: dr.did, dr, t: Math.max(dr.last, planMtime(dr.did)) })),
  ...planOnlyFresh.map(p => ({ did: p.demand, dr: null, t: planMtime(p.demand) }))].sort((a, b) => b.t - a.t);
const ACTIVE_DEMAND_NAV = DEMAND_NAV.filter(x => isActiveDid(x.did));
const ARCHIVED_DEMAND_NAV = DEMAND_NAV.filter(x => !isActiveDid(x.did));
// 需求不在侧栏逐条列：侧栏只有一个「需求」入口，列表是一个面板。
// 以前侧栏每条需求都要算「等你 N 件」（每条跑一遍 nextCards），52 条需求的项目首屏要等 80 多秒（2026-12-01 实测）；
// 现在列表随面板按需取，每行的「等你 N 件」再按行异步补（todo:<需求> 片段），首屏不再为没人看的需求算卡片。
const demandSub = (did, dr, plan) => dr ? `测了 ${dr.rf.rounds.length} 轮 · 最近 ${esc(shortTime(new Date(dr.last).toISOString()).slice(0, 10))}` : (plan?.approved_at ? '已批准，还没开跑' : '还没跑');
const todoChip = did => { if (!isActiveDid(did)) return ''; const n = ownerTodo(did).length; return n ? `<small class="t-bad"><b>等你 ${n} 件</b></small>` : ''; };
function renderDemandList() {
  const rowOf = ({ did, dr }) => {
    const plan = PLANS.find(p => p.demand === did), t = dr ? stTally(dr.states[dr.states.length - 1]) : null;
    const dMeta = DEMANDS_MAP.get(did), dst = demandStatus(dMeta);
    const title = dr ? dr.demand.title : (plan?.title || did);
    const closedTag = dst === 'active' ? '' : ` <span class="pill wip">${esc(DEMAND_STATUS_LABEL[dst] || dst)}${dMeta?.superseded_by ? ` → ${esc(dMeta.superseded_by)}` : ''}</span>`;
    return `<a class="dl-row" href="#run=${esc(encodeURIComponent(did))}"${dst !== 'active' ? ' style="opacity:.72"' : ''}><span class="dot ${t ? statusClass(aggOf(t)) : 'todo'}"></span><span class="nt"><b>${esc(title)}</b>${closedTag}
      <small>${esc(did)} · ${demandSub(did, dr, plan)}</small>${dst === 'active' ? (WORKER ? `<span class="dl-todo" data-did="${esc(did)}"></span>` : todoChip(did)) : ''}
      ${t ? `<span class="navtally">${tallyBadges(t)}</span>` : ''}</span></a>`;
  };
  const activeRows = ACTIVE_DEMAND_NAV.map(rowOf).join('');
  const archivedHtml = ARCHIVED_DEMAND_NAV.length
    ? `<details class="sec"><summary><h3>已归档（${ARCHIVED_DEMAND_NAV.length}）</h3> <span class="dim">已结案 / 已被接替 / 已取消的需求</span></summary><div class="dl">${ARCHIVED_DEMAND_NAV.map(rowOf).join('')}</div></details>`
    : '';
  return `<section class="panel" data-k="demands" hidden><div class="phead"><h1>需求（${ACTIVE_DEMAND_NAV.length}）</h1><button class="copylink" data-k="demands">复制链接</button></div>
  <div class="meta">按最近活动排序；还没跑过的只列近 14 天动过的（更早的用 acceptkit link 直达）</div><div class="dl">${activeRows || '<div class="dim">当前没有进行中的需求</div>'}</div>${archivedHtml}</section>`;
}
const navDemands = tab('demands', '需求', ACTIVE_DEMAND_NAV.length, '按最近活动排序，点进去选一条');
const navDecide = pendingFindings.length ? tab('decide', '等你定', readyFindings.length, '待裁定 finding', 'bad') : '';
// 「等你定」是独立的一节，排在「需求执行记录」标题之前（以前插在标题和需求之间，读起来像需求记录的一部分）
// 用例、操作集这些是 AI 产出、执行时用的资产，owner 很少直接翻：靠右一组、字小一号；主角是需求和等你定
const nav = navDemands + navDecide + '<span class="navgap"></span><span class="navlbl">AI 产出的资产</span>' + navTop + '<div style="display:none">' + execs.map(ex => {
  const w = sumTallies(ex.cases.map(({ c, rs }) =>
    tallyOf(walkExpects(c.tree || []), rs[rs.length - 1]?.res?.results || {})));
  const sup = ex.supersededBy ? ` · <b style="color:var(--muted)">↻ 已被 ${esc(ex.supersededBy)} 复跑取代</b>` : '';
  return `<button class="nav nav-d" data-k="${esc(ex.session)}" data-did="${esc(ex.demand.id)}" ${ex.supersededBy ? 'style="opacity:.55"' : ''}><span class="dot ${statusClass(w.agg)}"></span>
    <span class="nt"><b>${esc(ex.demand.title)}</b>
    <small>${esc(ex.date)} · ${ex.cases.length} 用例 / ${w.n} 断言 · ${ex.runCount} 次 run${sup}</small>
    <span class="navtally">${tallyBadges(w.tally)}</span></span></button>`;
}).join('') + '</div>';

// 面板登记成「键 → 渲染函数」。本地文件一次全渲染；管理页面起的常驻进程（--worker）首屏只给空壳，切到哪一面才渲染哪一面。
// 一个积累了几百轮的项目全渲染要半分钟以上（实测读数据 2s、渲染面板 28s、写 94MB 文件十几秒），几乎全花在没人看的面板上。
const PANELS = new Map();
for (const dr of demandRounds) dr.rf.rounds.forEach((rd, i) => PANELS.set(`round:${dr.did}:${rd.id}`, () => renderRoundPanel(dr, i)));
// 需求页：owner 只认这一个地址。从上往下：等你做的事（当场办或一步跳过去）→ 批准记录（谁批的、记下的原话，
// 记错了一眼看得出）→ 这次要证明什么、做到哪了（按改动面列用例：结论树 + 结果）→ 逐轮记录（折叠）
// 批准后的改动：按自动批准标准记下的（plan.notices 里带 rules 的）。验的范围变了的直接列出来给 owner 看（不挡事），其余折叠；
// 每条规则的「后来被复核驳回」次数 = 标准放过了不该放的信号，据此收紧 AUTO_RULES
function autoApproveStats(plan, did) {
  const st = {};
  for (const n of (plan?.notices || []).filter(n => n.rules?.length)) {
    const rejected = (n.reset || []).some(id => runs.some(r => r.res?.case === n.case && (r.res.demand?.id || r.res.demand) === did
      && Object.entries(r.res.reviews || {}).some(([k, v]) => k.startsWith(`${id}::`) && !['ok', 'pending'].includes(v?.state) && String(v?.at || '') > n.at)));
    for (const rule of n.rules) { const x = (st[rule] ??= { n: 0, rejected: 0 }); x.n++; if (rejected) x.rejected++; }
  }
  return st;
}
function autoEditsHtml(plan, did) {
  const ns = (plan?.notices || []).filter(n => n.rules?.length);
  if (!ns.length) return '';
  const scope = ns.filter(n => n.tier === 'scope'), st = autoApproveStats(plan, did);
  // 每处改动一行摘要（几处、理由开头），明细（改了哪些、改前改后怎么判）点开看 —— 一次改几十条断言时整段铺开会把页面撑爆
  const line = n => `<li><details><summary>${esc(shortTime(n.at))} <b>${esc(ALL_CASES[n.case]?.title || n.case)}</b>：${n.changes.length} 处改动 <span class="dim">—— ${esc(String(n.why || '').slice(0, 60))}${String(n.why || '').length > 60 ? '…' : ''}</span></summary><div>${esc(n.changes.join('；'))}</div><div class="dim">理由：${esc(n.why)}</div>`
    + (n.judged || []).map(j => `<div class="dim">${esc(j.id)} 以前判：${esc(j.before)}；现在判：${esc(j.after)}</div>`).join('')
    + ((n.reset || []).length ? `<div class="dim">${esc(n.reset.join(' '))} 的旧结论已作废，按新判法重测</div>` : '') + '</details></li>';
  return `<div class="rule"><div class="rk">批准后的改动（按自动批准标准通过，不用你再批）</div>`
    + (scope.length ? `<div><b>验的范围变了 ${scope.length} 处</b>（删断言、改断言原话、缩范围），给你看一眼：</div><ul>${scope.map(line).join('')}</ul>` : '')
    + `<details class="apd"><summary>全部 ${ns.length} 处改动，和自动批准标准的表现</summary><ul>${ns.map(line).join('')}</ul>`
    + Object.entries(st).map(([r, x]) => `<div class="dim">${esc(r)} ${esc(AUTO_RULES[r]?.title || '')}：通过 ${x.n} 次${x.rejected ? `，其中 <b>${x.rejected} 次后来被复核驳回</b>（这条规则放过了不该放的，要收紧）` : ''}</div>`).join('')
    + `</details></div>`;
}
const runsOfDemand = did => c => runs.filter(r => r.res?.case === c && (r.res.demand?.id || r.res.demand) === did).sort((a, b) => (a.res.run_seq || 0) - (b.res.run_seq || 0));
function demandBoard(did) {
  const plan = PLANS.find(p => p.demand === did);
  return (plan?.surfaces || []).length ? renderExecBoard(did, plan, runsOfDemand(did)) : '<div class="dim">评审单里还没有用例</div>';
}
// 汇总本需求所有最新运行的事后执行精度信号（换读法 / 装置噪音 / 事前漏网 / 待升机判）
function demandPrecision(did, plan) {
  const runsOf = runsOfDemand(did);
  let driftN = 0, noiseRuns = 0, escapeN = 0, upgradeN = 0;
  for (const name of planCaseSet(plan || {})) {
    const c = ALL_CASES[name]; if (!c) continue;
    const rs = runsOf(name), last = rs[rs.length - 1]; if (!last) continue;
    const sig = runPostSignals(c, last);
    driftN += sig.drift.size;
    if (sig.apparatusN >= 3) noiseRuns++;
    escapeN += sig.escapeN;
    upgradeN += sig.upgrade.size;
  }
  return { driftN, noiseRuns, escapeN, upgradeN };
}
function renderBoundarySec(did, plan) {
  const unc = uncoveredState(plan);
  if (!unc.open.length && !unc.closed.length) return '';
  const row = u => {
    const lbl = u.disposition === 'finding'
      ? (u.closed ? `已定 · ${u.ref}` : `待拍板 · ${u.ref}`)
      : `${UNCOVERED_DISPOSITIONS[u.disposition] || u.disposition}${u.ref ? ` · ${u.ref}` : ''}${u.by ? ` · ${u.by}` : ''}`;
    const cls = u.closed ? 'ub-ok' : u.disposition === 'capability_gap' ? 'ub-bad' : 'ub-warn';
    const badge = u.disposition === 'finding' && u.ref && !u.closed
      ? `<a class="ub ${cls}" href="#run=decide&d=${encodeURIComponent(did)}&f=${encodeURIComponent(u.ref)}">${esc(lbl)}</a>`
      : `<span class="ub ${cls}">${esc(lbl)}</span>`;
    return `<li><code class="dim">${esc(u.surface)}${u.id ? `/${esc(u.id)}` : ''}</code> ${badge} <b>${esc(u.what)}</b>`
      + (u.impact ? `<div class="dim">后果：${esc(u.impact)}</div>` : '')
      + (u.quote ? `<div class="dim">签字原话（${esc(u.by || '')}）：「${esc(u.quote)}」</div>` : '') + `</li>`;
  };
  const sub = [
    unc.open.length ? `未收口盲区 ${unc.open.length} 处` : '',
    unc.closed.length ? `已兜底 / 已签放行 ${unc.closed.length} 处` : '',
    unc.legacy.length ? `待结构化旧文本 ${unc.legacy.length} 处` : '',
  ].filter(Boolean).join(' · ');
  return `<details class="sec rec" id="bound-${esc(did)}"${unc.open.length ? ' open' : ''}><summary><h3>稳定性边界（未覆盖处置）</h3> <span class="dim">${esc(sub)}</span></summary>`
    + (unc.open.length ? `<div class="rule"><div class="rk">⚠️ 未收口盲区（${unc.open.length}）—— 合码前需拍板或补能力</div><ul class="ub-ul">${unc.open.map(row).join('')}</ul></div>` : '')
    + (unc.closed.length ? `<div class="rule"><div class="rk">✅ 已兜底 / 已签放行（${unc.closed.length}）</div><ul class="ub-ul">${unc.closed.map(row).join('')}</ul></div>` : '')
    + `</details>`;
}
// 该需求当前正在占用的设备（未过期的租约，与 device-board 同口径 8h）：让 owner 在需求页一眼看到正绑着哪台机器，不再和「执行会话」混淆
const LEASE_STALE_MS = 8 * 3600e3;
function demandActiveDevices(did) {
  let leases = {};
  try { leases = loadLeases(ROOT) || {}; } catch { return []; }
  const allow = PROJ.config.gate?.allow || [];
  const now = Date.now();
  const out = [];
  for (const [udid, l] of Object.entries(leases)) {
    const ts = Date.parse(l.heartbeat || l.since || '');
    if (Number.isFinite(ts) && now - ts > LEASE_STALE_MS) continue;
    const runRec = l.run ? RUN_BY_ID.get(l.run)?.res : null;
    const runDemand = runRec?.demand?.id || runRec?.demand || null;
    const match = runDemand ? runDemand === did : String(l.holder || '').includes(did);
    if (!match) continue;
    const rawName = String(runRec?.device?.name || '').replace(/\s*▸\s*.*$/, '').trim();
    const allowNote = allow.find(a => a.kind === 'device' && a.value === udid)?.note || '';
    const name = rawName || (udid.startsWith('avd:') ? udid.slice(4) : (allowNote.split(/[（(]/)[0].trim() || udid.slice(0, 8)));
    const plat = PLATFORM_LABEL[l.platform] || l.platform || '';
    const ageMs = Number.isFinite(ts) ? Math.max(0, now - ts) : null;
    const age = ageMs === null ? '' : ageMs < 60e3 ? '刚刚活跃' : ageMs < 3600e3 ? `${Math.round(ageMs / 60e3)} 分钟前活跃` : `${Math.round(ageMs / 3600e3)} 小时前活跃`;
    out.push({ udid, name, plat, age, run: l.run || '', holder: l.holder || '' });
  }
  return out;
}
// 需求页顶部的 AI Harness 1 行摘要：执行会话活态 + 当前绑定设备 + 证据可信度 + 事后执行精度 + 稳定性边界 + AI 自动改范围入口
function harnessStrip(did, plan, dr) {
  const cs = cardsOf(did), parts = [];
  const left = cs.filter(c => c.kind !== 'attention').length;
  const on = listLoopBindings(ROOT).filter(b => b.demand === did && !b.key.startsWith('told:'));
  if (on.length) parts.push(`<span class="hs-tag hs-live" title="当前有 AI 会话通过 acceptkit loop start 推进此需求">▶ AI 执行中 · 会话 <code>${esc(on[0].key.replace(/^cwd:/, '').slice(0, 8))}</code>（队列 ${left} 项）</span>`);
  else if (waitAlive(ROOT, did)) parts.push(`<span class="hs-tag hs-live" title="执行者正通过 acceptkit wait 等待你在看板答复，答完会自动续跑">⏸ 等待你答复（答完自动续跑）</span>`);
  else if (left) parts.push(`<span class="hs-tag hs-warn" title="当前没有 AI 会话执行 acceptkit loop start 推进此需求；这与是否占用测试机无关">⏹ 无 AI 会话在跑（队列还剩 ${left} 项）</span>`);
  else if (dr) parts.push(`<span class="hs-tag hs-ok">✓ 执行者队列已清</span>`);
  // 设备 ID 直接写出来（12-01 用户：「每一个要跑的用例都要申请设备，这里应该展示设备的 id」）—— 找人放行设备、对账都要它。
  // 正占着的写「绑定设备」；没人占着就写这个需求最近一次用的那台（一个需求同一平台一台）
  const act = demandActiveDevices(did);
  for (const d of act) {
    const meta = [d.plat, d.age].filter(Boolean).join(' · ');
    const tip = `当前绑定设备：${d.udid}${d.run ? ` · 运行 ${d.run}` : ''}${d.holder ? ` · ${d.holder}` : ''}`;
    parts.push(`<span class="hs-tag hs-live" title="${esc(tip)}">绑定设备：${esc(d.name)} <code>${esc(d.udid)}</code>${meta ? `（${esc(meta)}）` : ''}</span>`);
  }
  if (!act.length) {
    const planPlat = plan?.platform && ['ios', 'android'].includes(plan.platform) ? plan.platform : null;
    const last = new Map();
    for (const x of RUN_BY_ID.values()) {
      const r = x.res, dv = r?.device, D = r?.demand?.id || r?.demand;
      if (D !== did || !dv || typeof dv !== 'object') continue;
      const id = dv.udid || dv.key || dv.address; if (!id) continue;
      const at = Date.parse(dv.claimed_at || r.created_at || '') || 0, plat = dv.platform || r.platform || '';
      if (planPlat && plat && plat !== planPlat) continue;
      const k = plat || id;
      if (!last.has(k) || last.get(k).at < at) last.set(k, { id, at, plat, name: String(dv.name || '').replace(/\s*▸\s*.*$/, '').trim() || id, run: x.id });
    }
    for (const d of last.values()) parts.push(`<span class="hs-tag" title="最近一次用它的运行：${esc(d.run)}">上次用的设备：${esc(d.name)} <code>${esc(d.id)}</code>${d.plat ? `（${esc(d.plat)}）` : ''}</span>`);
  }
  if (dr) {
    const t = trustOf(dr.states[dr.states.length - 1]);
    if (t.solid) parts.push(`<span class="hs-tag hs-ok">盲审可信 ${t.solid}</span>`);
    if (t.unreviewed) parts.push(`<span class="hs-tag hs-warn">待复核 ${t.unreviewed}</span>`);
    if (t.self) parts.push(`<span class="hs-tag hs-warn">仅自审 ${t.self}</span>`);
    if (t.gap) parts.push(`<span class="hs-tag hs-bad">证据不全 ${t.gap}</span>`);
    if (t.noshot) parts.push(`<span class="hs-tag hs-bad">缺 app 截图 ${t.noshot}</span>`);
  }
  const prec = demandPrecision(did, plan);
  if (prec.driftN) parts.push(`<span class="hs-tag hs-warn" title="实跑观测配方与用例登记不一致（assessRunPost consistency）">换读法 ${prec.driftN} 处</span>`);
  if (prec.noiseRuns) parts.push(`<span class="hs-tag hs-warn" title="取证装置故障 ≥3 次的用例运行（assessRunPost noise）">装置抖动 ${prec.noiseRuns} 条</span>`);
  if (prec.escapeN) parts.push(`<span class="hs-tag hs-warn" title="事后暴露但事前评审规则没抓到（assessRunPost escape）">事前漏网 ${prec.escapeN} 处</span>`);
  if (prec.upgradeN) parts.push(`<span class="hs-tag hs-warn" title="记了 --why-manual no_recipe_yet 的手记通过断言">待升机判 ${prec.upgradeN} 条</span>`);
  const unc = uncoveredState(plan);
  if (unc.open.length) parts.push(`<a class="hs-tag hs-warn hs-jump" href="#bound-${esc(did)}" data-audit="bound-${esc(did)}">未收口盲区 ${unc.open.length} 处${unc.closed.length ? ` · 已兜底 ${unc.closed.length}` : ''} ↓</a>`);
  else if (unc.closed.length) parts.push(`<a class="hs-tag hs-ok hs-jump" href="#bound-${esc(did)}" data-audit="bound-${esc(did)}">边界已闭环 ${unc.closed.length} 处 ↓</a>`);
  const staleReview = [...planCaseSet(plan || {})].map(n => ALL_CASES[n]).filter(Boolean).filter(c => { const s = reviewOf(c).status; return s === 'stale' || s === 'fail'; }).length;
  if (staleReview) parts.push(`<span class="hs-tag hs-warn">用例评审过期/未过 ${staleReview} 条</span>`);
  const scopeEdits = (plan?.notices || []).filter(n => n.rules?.length && n.tier === 'scope').length;
  if (scopeEdits) parts.push(`<a class="hs-tag hs-warn hs-jump" href="#audit-${esc(did)}" data-audit="audit-${esc(did)}">AI 自动改范围 ${scopeEdits} 处 ↓</a>`);
  return parts.length ? `<div class="hstrip">${parts.join('')}</div>` : '';
}
function renderDemandPage(did) {
  const plan = PLANS.find(p => p.demand === did), dr = demandRounds.find(x => x.did === did);
  const dMeta = DEMANDS_MAP.get(did), dst = demandStatus(dMeta), active = dst === 'active';
  const title = dr ? dr.demand.title : (plan?.title || dMeta?.title || did);
  const cs = cardsOf(did);
  const todo = active ? ownerTodo(did) : [];
  const draft = cs.find(c => c.kind === 'plan_draft');
  const on = listLoopBindings(ROOT).filter(b => b.demand === did && !b.key.startsWith('told:'));
  const aiLive = on.length > 0 || waitAlive(ROOT, did);
  const execCards = cs.filter(c => c.kind !== 'attention');

  const peers = active ? worktreePeersOf(ROOT, did, { demandsMap: DEMANDS_MAP, plans: PLANS, peerIndex: peerIndex() }) : [];
  const newerPeers = peers.filter(p => p.relation === 'newer');

  let todoHtml = '';
  if (!active) {
    const supId = dMeta?.superseded_by;
    const supTitle = supId ? (DEMANDS_MAP.get(supId)?.title || PLANS.find(p => p.demand === supId)?.title || supId) : '';
    const ho = dMeta?.handover || [];
    const hoHtml = ho.length
      ? `<details style="margin-top:8px"><summary>旧用例交接表（${ho.length} 条）</summary><ul class="pre">${ho.map(h => `<li><code>${esc(h.case)}</code> → <b>${esc(h.action)}</b>${h.target ? ` <code>${esc(h.target)}</code>` : ''}${h.why ? ` <span class="dim">（${esc(h.why)}）</span>` : ''}</li>`).join('')}</ul></details>`
      : '';
    const icon = dst === 'superseded' ? '↻' : dst === 'completed' ? '✓' : '⏹';
    const label = dst === 'superseded' && supId
      ? `此需求已由 <b>${esc(supId)}</b>（${esc(supTitle)}）接替`
      : `此需求${esc(DEMAND_STATUS_LABEL[dst] || dst)}`;
    todoHtml = `<div class="rule"><div class="rk">${icon} ${label}${dMeta?.closed_at ? ` <span class="dim">· ${esc(shortTime(dMeta.closed_at))}${dMeta.closed_by ? ` · ${esc(dMeta.closed_by)}` : ''}</span>` : ''}</div>`
      + (dMeta?.close_why ? `<div class="dim">原因：${esc(dMeta.close_why)}</div>` : '')
      + (supId ? `<div style="margin-top:8px"><a class="opref" href="#run=${esc(encodeURIComponent(supId))}">前往当前需求 ${esc(supId)} →</a></div>` : '')
      + hoHtml + `</div>`;
  } else if (newerPeers.length) {
    // 同 worktree 已有更新的需求：这是内部状态收敛，由系统后台自动优化（零缩水自动归档，真缩范围只在最新需求里请 owner 拍板）
    const p0 = newerPeers[0];
    const optEntry = loadOptimizeState(ROOT).pairs?.[pairKey(did, p0.id)] || null;
    const pendingDrops = (dMeta?.handover || []).filter(h => h.action === 'dropped' && !h.approved_by);
    const p0Live = listLoopBindings(ROOT).some(b => b.demand === p0.id && !b.key.startsWith('told:')) || waitAlive(ROOT, p0.id);
    if (pendingDrops.length) {
      todoHtml = `<div class="rule"><div class="rk">↻ 自动对账已完成：有 <b>${pendingDrops.length}</b> 条旧用例在 ${esc(p0.id)} 中未承接，请前往 ${esc(p0.id)} 拍板</div>`
        + `<div class="dim">其余旧用例已自动落账；只有这 ${pendingDrops.length} 条涉及验证范围缩水，到 ${esc(p0.id)} 确认后本需求会自动归档。</div>`
        + `<div style="margin-top:8px"><a class="opref" href="#run=${esc(encodeURIComponent(p0.id))}">前往 ${esc(p0.id)} 确认差异 →</a> <b>${esc(p0.title)}</b></div>`
        + `</div>`;
    } else if (optEntry?.status === 'running') {
      todoHtml = `<div class="rule"><div class="rk">⚙ 正在后台自动整理内部状态（对比 ${esc(did)} → ${esc(p0.id)} 用例覆盖）…</div>`
        + `<div class="dim">系统正在后台逐条核对旧用例去向。无覆盖缩水会自动把本需求归档并切到 ${esc(p0.id)}；若有真正未承接的验证点，只会把那条差异交到 ${esc(p0.id)} 请你拍板。页面会自动刷新，你无需在这里操作。</div>`
        + `<div style="margin-top:8px"><a class="opref" href="#run=${esc(encodeURIComponent(p0.id))}">直接看 ${esc(p0.id)} →</a> <b>${esc(p0.title)}</b></div>`
        + `</div>`;
    } else if (optEntry?.status === 'failed' || optEntry?.status === 'skipped') {
      const why = optEntry.status === 'failed' ? `后台自动对账暂未完成（${optEntry.error || '未知错误'}）` : '当前环境未检测到可用的自动对账宿主';
      todoHtml = `<div class="rule"><div class="rk">↻ 同 worktree 已有更新的需求 <b>${esc(p0.id)}</b> · ${esc(why)}</div>`
        + `<div class="dim">${p0Live ? `${esc(p0.id)} 的执行者正在跑，会自动接手完成对账。` : `可在终端运行 <code>acceptkit demand optimize ${esc(did)} --force</code> 重新自动整理，或直接前往 ${esc(p0.id)}。`}</div>`
        + `<div style="margin-top:8px"><a class="opref" href="#run=${esc(encodeURIComponent(p0.id))}">前往 ${esc(p0.id)} →</a> <b>${esc(p0.title)}</b> <span class="dim">（${esc(p0.reasons.join('；'))}${p0.approved ? ' · 已批准' : ''}）</span></div>`
        + `</div>`;
    } else {
      todoHtml = `<div class="rule"><div class="rk">↻ 同 worktree 已有更新的需求 <b>${esc(p0.id)}</b> —— 内部状态待自动整理收口</div>`
        + `<div class="dim">${p0Live ? `${esc(p0.id)} 的执行者正在推进，也会同步完成旧用例对账。` : '无需你手动归档：看板服务会自动在后台比对旧用例覆盖并收口，只有真正缩范围时才会到 ' + esc(p0.id) + ' 请你拍板。'}</div>`
        + `<div style="margin-top:8px"><a class="opref" href="#run=${esc(encodeURIComponent(p0.id))}">前往 ${esc(p0.id)} →</a> <b>${esc(p0.title)}</b> <span class="dim">（${esc(p0.reasons.join('；'))}${p0.approved ? ' · 已批准' : ''}）</span></div>`
        + `</div>`;
    }
  } else if (todo.length) {
    todoHtml = `<div class="ask"><div class="ask-h"><b>等你处理 ${todo.length} 件</b>${waitAlive(ROOT, did) ? '<span class="dim">执行者在等你答，答完会自动接着测</span>' : ''}</div><ol>${todo.map(x => `<li>${x}</li>`).join('')}</ol></div>`
      + (draft && aiLive ? `<div class="dim">执行者还在补评审单，补好会出现在上面让你批。</div>` : '');
  } else if (!aiLive && execCards.length) {
    // 诚实呈现停摆态：没有 AI 在跑且队列还有积压时，绝不误导 owner 说「执行者还在补评审单」
    const topItems = execCards.slice(0, 4).map(c => `<li><code>${esc(c.kind)}</code> ${esc(c.title)}</li>`).join('');
    const cancelBtn = DECIDE_URL ? `<button type="button" class="opref dm-close" data-d="${esc(did)}" data-st="cancelled">取消并归档此需求</button>` : '';
    todoHtml = `<div class="rule"><div class="rk">⏹ 已停摆 · 当前没有 AI 会话在推进（队列还剩 ${execCards.length} 项执行者待办）</div>`
      + `<div class="dim">现在没有要你做的事，但也没有 AI 在跑，所以进度不会自己往前走。当前卡在：</div>`
      + `<ul class="pre">${topItems}${execCards.length > 4 ? `<li class="dim">…… 另有 ${execCards.length - 4} 项</li>` : ''}</ul>`
      + `<div class="dim">想接着跑：在对应工作目录的 AI 会话里说「继续验收」（无需记需求号，acceptkit 会按 worktree 自动定位）${cancelBtn ? ` · ${cancelBtn}` : ''}<span class="dm-msg"></span></div>`
      + `</div>`;
  } else {
    todoHtml = `<div class="ask"><div class="ask-h"><b>现在没有要你做的事</b></div></div>`
      + (draft && aiLive ? `<div class="dim">执行者还在补评审单，补好会出现在上面让你批。</div>` : '');
  }
  const decided = (plan?.findings || []).filter(f => f.decided_by);
  const record = plan?.approved_at ? `<details class="rule apr"><summary><span class="rk">批准记录</span> 评审单 v${esc(String(plan.revision))}：<b>${esc(plan.approved_by || '')}</b> ${esc(shortTime(plan.approved_at))} 批准，记下的原话「${esc(plan.approved_quote || '')}」${decided.length ? ` <span class="dim">· 定了 ${decided.length} 件事，点开看</span>` : ''}</summary>`
    + decided.map(f => `<div>${esc(f.id)} ${esc(askOf(f))} → 定了「${esc(clipStr(f.decision || '', 120))}」（${esc(f.decided_by)}）</div>`).join('')
    + `<div class="dim">这不是你说的批准、或者定的不是你选的，跟执行者说撤回。</div></details>` : '';
  const hist = dr ? `<details class="sec"><summary><h3>执行记录（${dr.rf.rounds.length} 轮）</h3> <span class="dim">每一轮跑了什么、结论从哪来</span></summary><div class="rswitch"><div class="rtabs">${roundTabs(dr)}</div><div class="rbody"></div></div></details>` : '';
  const scopeEdits = (plan?.notices || []).filter(n => n.rules?.length && n.tier === 'scope').length;
  const auditSub = scopeEdits ? `谁批的、AI 实跑后自动改了 ${scopeEdits} 处验证范围（建议抽看）` : '谁批的、批准后自动改了什么';
  return `<section class="panel" data-k="${esc(did)}" hidden>
  <div class="phead"><h1>${esc(title)}</h1><button class="copylink" data-k="${esc(did)}">复制链接</button></div>
  <div class="meta"><code>${esc(did)}</code>${plan ? `<span>评审单 v${esc(String(plan.revision))}</span><span>${(plan.surfaces || []).length} 个改动面</span><span>${planCaseSet(plan).size} 条用例</span>` : '<span>没有评审单</span>'}<span>${dr ? `测了 ${dr.rf.rounds.length} 轮` : '还没跑'}</span>${!active ? `<span>${esc(DEMAND_STATUS_LABEL[dst] || dst)}</span>` : ''}</div>
  ${active ? harnessStrip(did, plan, dr) : ''}${todoHtml}<details class="lazyfrag auto sec" data-fk="board:${esc(did)}"><summary><h3>用例</h3> <span class="dim">按改动面，各用例最新一次运行的结果</span></summary>${WORKER ? '<div class="fragbody"></div>' : `<div class="fragbody">${demandBoard(did)}</div>`}</details>${renderBoundarySec(did, plan)}${hist}${record || autoEditsHtml(plan, did) ? `<details class="sec rec" id="audit-${esc(did)}"><summary><h3>批准与改动记录</h3> <span class="dim">${esc(auditSub)}</span></summary>${record}${autoEditsHtml(plan, did)}</details>` : ''}</section>`;
}
for (const { did } of DEMAND_NAV) PANELS.set(did, () => renderDemandPage(did));
PANELS.set('demands', renderDemandList);
// 页面里按需取的片段（不是独立面板，没有地址）：需求列表每行的「等你 N 件」、需求页里按改动面看用例的大表
const FRAGS = new Map();
for (const { did } of DEMAND_NAV) { FRAGS.set(`todo:${did}`, () => todoChip(did)); FRAGS.set(`board:${did}`, () => demandBoard(did)); }
for (const p of planOnly) { FRAGS.set(`todo:${p.demand}`, () => todoChip(p.demand)); FRAGS.set(`board:${p.demand}`, () => demandBoard(p.demand)); }
if (TUNE_LAST) PANELS.set('tune', () => { let md = ''; try { md = readFileSync(TUNE_LAST.md, 'utf8'); } catch {}
  return `<section class="panel" data-k="tune" hidden><div class="phead"><h1>🔧 优化包 ${esc(TUNE_LAST.id)}</h1></div>
  <div class="meta">${TUNE_LAST.done ? `已处理（${esc(TUNE_LAST.done.done_at.slice(0, 10))}）：${esc(TUNE_LAST.done.note)}` : '还没处理：定期会话照包里每节的「要判断」处理，做完 acceptkit tune done ' + esc(TUNE_LAST.id) + ' --note "…"'}</div>
  <div class="rule" style="white-space:pre-wrap">${esc(md)}</div></section>`; });
for (const p of planOnly) if (!PANELS.has(p.demand)) PANELS.set(p.demand, () => renderDemandPage(p.demand));
if (pendingFindings.length) PANELS.set('decide', () => `<section class="panel" data-k="decide" hidden>
  <div class="phead"><h1>等你定（${readyFindings.length} 条）</h1><button class="copylink" data-k="decide">复制链接</button></div>
  ${renderDecide()}</section>`);
for (const ex of execs) PANELS.set(ex.session, () => renderExecPanel(ex, false));
for (const c of cases) PANELS.set(`case:${c.case}`, () => renderCaseDetail(c));
PANELS.set('allcases', () => `<section class="panel" data-k="allcases" hidden>
  <div class="phead"><h1>用例集合</h1><button class="copylink" data-k="allcases">复制链接</button></div>
  ${renderCaseLibrary()}</section>`);
PANELS.set('ops', () => `<section class="panel" data-k="ops" hidden>
  <div class="phead"><h1>操作集</h1><button class="copylink" data-k="ops">复制链接</button></div>
  ${renderOps()}</section>`);
for (const lib of libs) PANELS.set(lib.key, () => `<section class="panel" data-k="${lib.key}" hidden>
  <div class="phead"><h1>${esc(lib.title)}</h1><button class="copylink" data-k="${lib.key}">复制链接</button></div>
  ${lib.intro ? `<div class="meta">${esc(lib.intro)}</div>` : ''}${lib.html}</section>`);
const WORKER = process.argv.includes('--worker');
// 裁定页、操作集首屏就要用（裁定表单、操作引用跳转在页面加载时绑定），常驻进程也随首屏给
const EAGER = new Set(['decide', 'ops']);
const panels = [...PANELS].map(([k, render]) => WORKER && !EAGER.has(k) ? `<section class="panel" data-k="${esc(k)}" hidden data-lazy></section>` : render()).join('');

// 野生 run 是执行者那边的事：只在生成日志里报，不上 owner 的页面
if (wildRuns.length) console.error(`⚠️  野生 run ${wildRuns.length} 个：${wildRuns.map(r => r.id).join(', ')}`);

// 设计层（design-layer）：一套颜色 / 字号 / 圆角 / 按钮规格，压在旧样式上面；新样式只往这里加
const DESIGN = "/* ── 设计层：一套规格压在上面（颜色 90% 中性、只一种强调色；状态色只用在小圆点和数字上；一种圆角、一种按钮、一条细线）── */\n:root{--bg:#f4f5f3;--panel:#fff;--ink:#1b1d20;--fg:#1b1d20;--muted:#5d6168;--faint:#868a91;--line:#e2e3df;--line2:#eeefeb;\n --act:#2a58c4;--act-ink:#fff;--act-bg:#e9effb;\n --pass:#1f7a4c;--pass-bg:#e5f1ea;--fail:#c2372f;--fail-bg:#fbeceb;--mixed:#9a6408;--mixed-bg:#f6eedd;--wip:#9a9ea5;--wip-bg:#eeefeb;\n --r-sm:6px;--r-md:10px;--sans:-apple-system,BlinkMacSystemFont,\"PingFang SC\",\"Hiragino Sans GB\",\"Segoe UI\",system-ui,sans-serif}\n@media(prefers-color-scheme:dark){:root:not([data-theme=\"light\"]){color-scheme:dark;--bg:#121417;--panel:#1a1d21;--ink:#e7e8ea;--fg:#e7e8ea;--muted:#a3a7ae;--faint:#757980;--line:#2c3036;--line2:#22252a;\n --act:#86a7f3;--act-ink:#0f1830;--act-bg:#1d2740;--pass:#5cc58d;--pass-bg:#15291e;--fail:#f08178;--fail-bg:#2d1817;--mixed:#e0aa55;--mixed-bg:#2b2316;--wip:#757980;--wip-bg:#22252a}}\n:root[data-theme=\"dark\"]{color-scheme:dark;--bg:#121417;--panel:#1a1d21;--ink:#e7e8ea;--fg:#e7e8ea;--muted:#a3a7ae;--faint:#757980;--line:#2c3036;--line2:#22252a;\n --act:#86a7f3;--act-ink:#0f1830;--act-bg:#1d2740;--pass:#5cc58d;--pass-bg:#15291e;--fail:#f08178;--fail-bg:#2d1817;--mixed:#e0aa55;--mixed-bg:#2b2316;--wip:#757980;--wip-bg:#22252a}\nbody{background:var(--bg);color:var(--ink);font:14px/1.6 var(--sans);-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums}\na{color:var(--act)}\n:focus-visible{outline:2px solid var(--act);outline-offset:2px}\n.dim,.chead code{font-family:inherit;color:var(--faint);font-size:12.5px}\ncode,.mono{font-family:var(--mono);font-size:.88em}\n/* 顶栏：白底一条细线，不用黑条 */\n.top{background:var(--panel);color:var(--ink);border-bottom:1px solid var(--line);padding:0 24px;min-height:52px;align-items:center;gap:16px}\n.top h2{font-size:14px;font-weight:600}.top h2 a.home{color:var(--ink)}\n#crumb,#crumb a{color:var(--muted)}#crumb a:hover{color:var(--ink)}#crumb i{color:var(--line)}#crumb span{color:var(--ink);font-weight:500}\n.kbtn{border:1px solid var(--line);background:var(--bg);color:var(--muted);border-radius:var(--r-sm);padding:5px 8px 5px 12px;font-size:13px}\n.kbtn:hover{background:var(--line2);color:var(--ink)}.kbtn kbd{border:1px solid var(--line);color:var(--faint);background:var(--panel)}\n.side{background:var(--panel)}.side .nav.on{box-shadow:inset 0 -2px 0 var(--act)}\n.cnt.bad{background:var(--fail-bg);color:var(--fail)}\n/* 页面骨架 */\n.main{max-width:1180px;padding:32px 32px 80px}\nh1{font-size:24px;font-weight:600;line-height:1.3;letter-spacing:-.01em;margin:0}\n.phead{align-items:flex-start;gap:16px}\n.meta{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:13px;color:var(--muted);margin:8px 0 28px}\n.meta code{color:var(--faint)}\n.copylink{font-size:13px;padding:6px 12px;border-radius:var(--r-sm);border:1px solid var(--line);background:var(--panel);color:var(--muted)}\n.copylink:hover{color:var(--ink);border-color:var(--faint)}\n/* 唯一有分量的一块：等你处理 */\n.ask{background:var(--panel);border:1px solid var(--line);border-radius:var(--r-md);padding:20px 24px 8px;margin:0 0 36px}\n.ask-h b{font-size:16px;font-weight:600}.ask-h>.dim{margin-left:12px}.aw-group>details{margin:6px 0 10px}.eb-why{margin:-8px 0 20px;font-size:13px;color:var(--muted);line-height:1.8}.eb-why b{color:var(--ink);font-weight:600}\n.ask>ol{list-style:none;margin:10px 0 0;padding:0}\n.ask>ol>li{padding:14px 0;border-top:1px solid var(--line2);font-size:14.5px;line-height:1.65}\n.ask>ol>li:first-child{border-top:0;padding-top:2px}\n.ask .tk{display:inline-block;font-size:12.5px;color:var(--muted);margin-right:8px}\n.ny-go,.ask .caselink{display:inline-block;margin-left:10px;font-size:13px;color:var(--act);text-decoration:none;white-space:nowrap}\n.ny-go:hover,.ask .caselink:hover{text-decoration:underline}\n/* 批准块 */\n.apbox{font-size:13.5px;margin:8px 0 4px}.apwhy{color:var(--ink);margin:6px 0 8px}.apwhy .dim{margin-right:6px}\ndetails.apd>summary{cursor:pointer;color:var(--act);font-size:13px}\n.apcase{border:1px solid var(--line);border-radius:var(--r-sm);padding:12px 14px;margin:8px 0;background:var(--bg)}\n.apcase b{font-size:14px}.apcase>div{margin-top:4px}.apcase ul,.apas{margin:4px 0 4px 18px;padding:0}\nform.ap{margin-top:12px}form.ap>.dim{display:block;font-size:13px;color:var(--muted)}\nform.ap textarea{display:block;width:100%;max-width:640px;margin:10px 0;border:1px solid var(--line);border-radius:var(--r-sm);padding:8px 10px;font:inherit;font-size:14px;background:var(--panel);color:var(--ink);resize:vertical}\nform.ap textarea:focus{outline:2px solid var(--act);outline-offset:0;border-color:transparent}\nform.ap button{height:36px;padding:0 16px;border-radius:var(--r-sm);border:1px solid var(--act);background:var(--act);color:var(--act-ink);font:inherit;font-size:14px;font-weight:500;cursor:pointer}\nform.ap button:hover{filter:brightness(1.08)}\nform.ap button.ghost{background:var(--panel);color:var(--ink);border-color:var(--line)}form.ap button.ghost:hover{border-color:var(--faint);filter:none}\n/* 分节：标题 16，节间 36 */\ndetails.sec{margin:36px 0 8px}details.sec>summary{gap:12px}details.sec>summary h3{font-size:16px;font-weight:600}\ndetails.sec>summary:before{color:var(--faint);font-size:12px}\ndetails.sec.rec{opacity:1}details.sec.rec>summary h3{font-size:14px;color:var(--muted);font-weight:500}\n.rule{border-left:1px solid var(--line);background:var(--panel)}\n/* 进度：一个数、一条分段条、一行图例；状态色只在点和条上 */\n.eb-head{display:grid;grid-template-columns:minmax(280px,460px) 1fr;gap:12px 56px;align-items:end;margin:16px 0 24px}\n@media(max-width:760px){.eb-head{grid-template-columns:1fr}}\n.eb-num{display:flex;align-items:baseline;gap:8px}.eb-num b{font-size:28px;font-weight:600;line-height:1}.eb-num span{color:var(--muted);font-size:13.5px}\n.eb-meter{display:flex;height:6px;border-radius:3px;overflow:hidden;background:var(--line2);margin:12px 0 10px}\n.eb-meter i{display:block;height:100%}\n.st-pass .d,.eb-meter .st-pass,.d.st-pass{background:var(--pass)}.d.st-fail,.eb-meter .st-fail{background:var(--fail)}\n.d.st-blocked,.eb-meter .st-blocked,.eb-meter .st-gap{background:var(--mixed)}.d.st-skip,.d.st-na,.eb-meter .st-skip,.eb-meter .st-na{background:var(--faint)}.d.st-todo{background:var(--line)}\n.d{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:1px}\n.eb-leg{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:4px 18px;font-size:13px;color:var(--muted)}.eb-leg b{color:var(--ink);font-weight:600;margin-left:4px}\n.eb-trig{font-size:13px;color:var(--muted);line-height:1.8}.eb-trig b{color:var(--ink);font-weight:600}.eb-trig .warn{color:var(--fail)}\n/* 视图切换：分段控件；搜索和筛选同高 */\n.eb-bar{gap:12px;margin:8px 0 16px}\n.eb-seg{display:inline-flex;padding:2px;background:var(--line2);border-radius:8px}\n.eb-v,.eb-v.on{border:0;background:none;padding:5px 14px;border-radius:6px;color:var(--muted);font:inherit;font-size:13px;cursor:pointer}\n.eb-v.on{background:var(--panel);color:var(--ink);font-weight:500;box-shadow:0 0 0 1px var(--line)}\n.eb-q,.eb-f{height:32px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--panel);color:var(--ink);font:inherit;font-size:13px;padding:0 10px}\n/* 触发方式标签：中性底，只有「注入 / 说不清」用文字色提醒 */\n.tr,.tr-real,.tr-mock,.tr-inj,.tr-unk{background:var(--line2);color:var(--muted);border-radius:4px;font-size:12px;padding:1px 7px}\n.tr-inj,.tr-unk{color:var(--fail)}\n.eb-st.st-fail{color:var(--fail)}.eb-st.st-pass{color:var(--pass)}\ndetails.eb-case,details.ctree{border-color:var(--line);border-radius:var(--r-sm)}\n.sfc{border-left:1px solid var(--line)}\n.d.st-gap{background:var(--mixed)}.d.st-todo{background:none;box-shadow:inset 0 0 0 1.5px var(--faint)}\n.apwhy,.apcase>div,form.ap>div.dim{max-width:780px}\nform.ap>div.dim{display:block}form.ap>.dim:not(div){display:inline;margin-left:10px;font-size:13px}form.ap>span.dim{display:inline}\n.ask .tk{min-width:56px}\ndetails.eb-case>summary,details.ctree>summary{list-style:none;padding:10px 14px}\ndetails.eb-case>summary::-webkit-details-marker{display:none}\ndetails.eb-case>summary:before{content:'';display:inline-block;width:6px;height:6px;border-right:1.5px solid var(--faint);border-bottom:1.5px solid var(--faint);transform:rotate(-45deg);margin:0 12px 2px 2px;transition:transform .15s}\ndetails.eb-case[open]>summary:before{transform:rotate(45deg)}\ndetails.eb-case{margin:6px 0}\n.caselink{color:var(--faint);text-decoration:none}.caselink:hover{color:var(--act)}\n.sfc-h{font-size:13.5px;font-weight:600;margin:4px 0 8px}\n/* 提交结果：成功一行灰字；没写进去要醒目，整句给出来（以前一行小灰字，owner 以为「点了没用」） */\n.msg.err,.dmsg.err,.ap-msg.err,[class*=msg].err{display:block;margin-top:10px;padding:10px 12px;border-radius:var(--r-sm);background:var(--fail-bg);color:var(--fail);font-size:13.5px;line-height:1.6;max-width:780px;font-family:inherit}\n.ap-msg.okmsg{display:block;margin-top:10px;color:var(--pass);font-size:13.5px}\ndetails.eb-case>summary b{font-weight:500}.ask+.dim{display:block;margin:-24px 0 32px;font-size:13px;color:var(--muted)}\n/* 结果计数：中性底，只用文字色区分；通过 / 没过 / 验不了 三种有色，其余灰 */\n.tb,.tb.pass,.tb.fail,.tb.blk,.tb.todo,.tb.skip,.tb.na,.tb.shot{background:var(--line2);color:var(--muted);border-radius:4px;font-size:12px;padding:1px 7px}\n.tb.pass{color:var(--pass)}.tb.fail{color:var(--fail)}.tb.blk{color:var(--mixed)}\n/* 数据有更新：放在顶栏搜索按钮左侧，不盖住 ⌘K */\n.fresh{position:static;flex:none;margin-left:auto;background:var(--bg);border:1px solid var(--line);color:var(--muted);border-radius:var(--r-sm);padding:4px 10px;font-size:12.5px;white-space:nowrap}.fresh a{color:var(--act);margin-left:6px}.fresh:not([hidden])+.kbtn{margin-left:8px}\n/* 顶栏设备情况是执行者那边的事：灰字，不报红 */\n.top .t-bad{color:var(--muted)}.top .devs summary{color:var(--faint)}\n/* 裁定卡：细线卡片，不要左侧粗色条和每行红点；「定了」是唯一实心按钮 */\ndetails.dz,details.ctree.sfnode.dz{border:1px solid var(--line);border-left:1px solid var(--line);background:var(--panel);border-radius:var(--r-md);margin:8px 0}\ndetails.dz .dot{display:none}details.dz>summary{padding:14px 16px;gap:10px}\n.dz .ct-t b{font-size:14.5px;font-weight:500}.dz .ct-id{color:var(--faint);font-size:12px}\n.kd{border:0;background:var(--line2);color:var(--muted);border-radius:4px;font-size:12px;padding:1px 7px}.kd-product_bug{color:var(--fail)}\n.dz-opt{border-color:var(--line);border-radius:var(--r-sm);padding:8px 10px}.dz-opt:has(input:checked){border-color:var(--act);background:var(--act-bg)}\n.dz-ok{height:36px;padding:0 16px;border-radius:var(--r-sm);border:1px solid var(--act);background:var(--act);color:var(--act-ink);font-weight:500}\n.dz-back{height:36px;padding:0 16px;border-radius:var(--r-sm)}\n.panel>h3,[data-k=decide] h3{font-size:15px;font-weight:600;margin:28px 0 8px}\n/* 需求列表：每行细线卡片 */\n.dlist>*,.drow{border-radius:var(--r-md)}\n#devboard .t-bad,#devboard .devs summary .t-bad{color:var(--muted)}.dz .kd{font-weight:400}\n/* Harness 1 行摘要条 + 改动面边界 + 需求页行内拍板卡 */\n.hstrip{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:-14px 0 22px}\n.hs-tag code{font-size:11.5px;color:inherit;opacity:.85;user-select:all}.hs-tag{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;padding:3px 10px;border-radius:999px;border:1px solid var(--line);background:var(--panel);color:var(--muted);text-decoration:none}\n.hs-live{color:var(--act);border-color:color-mix(in srgb,var(--act) 40%,var(--line));background:var(--act-bg)}\n.hs-ok{color:var(--pass);border-color:color-mix(in srgb,var(--pass) 40%,var(--line));background:var(--pass-bg)}\n.hs-warn{color:var(--mixed);border-color:color-mix(in srgb,var(--mixed) 45%,var(--line));background:var(--mixed-bg)}\n.hs-bad{color:var(--fail);border-color:color-mix(in srgb,var(--fail) 45%,var(--line));background:var(--fail-bg)}\n.hs-jump:hover{filter:brightness(1.08);text-decoration:none}\n.sfc-bound{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:12px;margin:-2px 0 8px;line-height:1.55}\n.sfc-bound b{font-weight:600;margin-right:4px}.sfc-unc{color:var(--mixed)}\n.mm-act{margin-top:4px;line-height:1.5;word-break:break-word}\ndetails.dz.dz-inline,details.ctree.sfnode.dz.dz-inline{border:0;border-left:0;background:transparent;margin:0;border-radius:0}\ndetails.dz.dz-inline>summary{padding:0;align-items:center;gap:8px;list-style:none}\ndetails.dz.dz-inline>summary b{font-weight:500;font-size:14.5px;flex:0 1 auto}\ndetails.dz.dz-inline>summary .dz-act{margin-left:auto;font-size:12.5px;color:var(--act);white-space:nowrap}\ndetails.dz.dz-inline[open]>summary .dz-act{color:var(--muted)}\ndetails.dz.dz-inline>.ctree-b{margin-top:10px;padding:12px 14px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--bg)}\n.ak-opts{display:flex;flex-direction:column;gap:6px;width:100%;margin-bottom:6px}\n.ak-opts .ako{display:flex;gap:8px;align-items:flex-start;padding:7px 10px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--panel)}\n.ak-opts .ako:has(input:checked){border-color:var(--act);background:var(--act-bg)}\n.ak-foot{display:flex;gap:8px;align-items:center;flex-wrap:wrap;width:100%}\n.ak-foot button{height:34px;padding:0 14px;border-radius:var(--r-sm);border:1px solid var(--act);background:var(--act);color:var(--act-ink);font-weight:500}\n";
const STYLE = `
.plat{display:inline-block;font-size:11px;padding:1px 6px;border-radius:9px;margin-right:3px;border:1px solid var(--line2)}.plat.ok{color:var(--pass);border-color:var(--pass)}.plat.bad{color:var(--fail);border-color:var(--fail)}.plat.na{color:var(--muted)}
.gcell.k-process img,.gcell.k-unverified img{opacity:.75}
.ctree.stub{padding:4px 8px;font-size:13px}
.rbody .you{display:none}
details.sec{margin:18px 0 6px}details.sec>summary{list-style:none;cursor:pointer;display:flex;align-items:baseline;gap:10px}details.sec>summary::-webkit-details-marker{display:none}
details.sec>summary h3{margin:0;display:inline}details.sec>summary:before{content:'▸';color:var(--muted)}details.sec[open]>summary:before{content:'▾'}
details.sec.rec{margin-top:28px;opacity:.85}
.ln2-row{display:grid;grid-template-columns:minmax(180px,1.6fr) minmax(160px,1fr) minmax(160px,1.4fr);align-items:center;gap:12px;padding:9px 12px;cursor:pointer;list-style:none}.ln2-row::-webkit-details-marker{display:none}
.ln2-w{display:flex;flex-wrap:wrap;gap:6px}.ln-w{font-size:12px;padding:0 7px;border-radius:9px;background:var(--line2);color:var(--muted)}.ln-w-review{background:var(--mixed-bg);color:var(--mixed)}.ln-w-cant{background:var(--fail-bg);color:var(--fail)}.ln2-body{padding:0 12px 10px}.ln2-grp{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:6px 0}.ln2-k{font-size:12px;color:var(--muted);min-width:64px}
@media (max-width:760px){.ln2-row{grid-template-columns:1fr;gap:4px}}
.rtabs{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px}.rtab{display:inline-flex;gap:5px;align-items:center;padding:4px 10px;border-radius:8px;border:1px solid var(--line);background:var(--panel);color:inherit;cursor:pointer;font-size:13px}.rtab.on{border-color:var(--pass);background:var(--line2);font-weight:600}.rtab small{color:var(--muted)}.rbody{border-top:1px solid var(--line);padding-top:8px}.rbody .phead .copylink{display:none}.dl{display:flex;flex-direction:column;gap:4px}.dl-row{display:flex;gap:8px;padding:8px 10px;border-radius:8px;text-decoration:none;color:inherit;border:1px solid var(--line2)}.dl-row:hover{background:var(--line2)}.dl-row .nt{display:flex;flex-direction:column;gap:2px}details.lazyfrag{margin-top:14px}details.lazyfrag>summary{cursor:pointer}
.nav-d{margin-top:6px}.dg-tw{flex:none;width:14px;color:var(--muted);cursor:pointer;text-align:center}.dg-tw:before{content:'▸'}details.dgrp[open]>summary .dg-tw:before{content:'▾'}.dg-tw:hover{color:inherit}.idle{margin:8px 0;padding:8px 10px;border-left:3px solid #d08700;background:var(--line2);border-radius:6px;font-size:13px;line-height:1.6}
.backbtn{margin-right:12px;padding:3px 10px;border-radius:7px;border:1px solid rgba(255,255,255,.35);background:transparent;color:inherit;cursor:pointer;font-size:13px}.backbtn:hover{background:rgba(255,255,255,.12)}
.bs.self{background:#e7f0ff;color:#0a5fbf;padding:1px 6px;border-radius:9px;font-size:11px}.bs.wait{padding:1px 6px;border-radius:9px;font-size:11px}
details.dgrp{margin:6px 0}details.dgrp>summary{list-style:none;cursor:pointer;display:flex;gap:6px;padding:6px 8px;border-radius:8px}details.dgrp>summary::-webkit-details-marker{display:none}details.dgrp>summary:hover{background:var(--line2)}details.dgrp.cur>summary{background:var(--line2)}.nav-r{margin:2px 0 2px 16px;width:calc(100% - 16px)}pre.flist{max-height:280px;overflow:auto;font-size:11px;background:var(--line2);padding:6px 8px;border-radius:6px}details.rcase{margin:4px 0;border-bottom:1px solid var(--line)}details.rcase>summary{cursor:pointer;padding:4px 0}.whole{margin:8px 0;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.needyou{margin:8px 12px;padding:8px 12px;border-radius:9px;background:#fff4e5;border:1px solid #f0a500;color:#7a4b00;display:flex;gap:10px;align-items:center;flex-wrap:nowrap;overflow:hidden;white-space:nowrap;font-size:13px}
.needyou>*{flex:0 0 auto}.needyou>.ny-item{flex:0 1 auto;min-width:0}
.needyou b{color:#b35c00}
.ny-item{display:inline-flex;gap:5px;align-items:center;padding:2px 8px;border-radius:8px;background:#fff;border:1px solid #f0c880;text-decoration:none;color:#7a4b00;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ny-item:hover{background:#ffe9c7}
.ny-go{color:inherit;text-decoration:none}.ny-go:hover b{text-decoration:underline}
details.dz>summary{flex-wrap:nowrap;align-items:flex-start}.dz .ct-t{min-width:0;flex:1 1 0}.dz .ct-t b{font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.dz .ct-t .dim{font-family:inherit;font-size:12px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.dz.flash{outline:2px solid #f0a500}.dz.dz-done{opacity:.55}
.dz-q{white-space:pre-wrap;line-height:1.6;margin:4px 0}.dz-who{margin:6px 0 10px;font-size:13px}.dz-who input{padding:3px 8px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:inherit}
.dz-form{display:flex;gap:8px;align-items:flex-start;margin:6px 0 8px;flex-wrap:wrap}.dz-form textarea{flex:1 1 360px;font:inherit;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:inherit}
.bad-rule{border-left:3px solid var(--fail);color:var(--fail)}
.dz-row{display:grid;grid-template-columns:72px 1fr;gap:8px;margin:6px 0;line-height:1.6}.dz-row>b{color:var(--muted);font-weight:600}
.dz-opts{display:flex;flex-direction:column;gap:6px}.dz-opt{display:flex;gap:8px;align-items:flex-start;padding:6px 8px;border:1px solid var(--line);border-radius:6px;cursor:pointer}.dz-opt:has(input:checked){border-color:var(--pass);background:var(--pass-bg)}.dz-rec{font-size:13px;color:var(--muted)}
.kd{font-size:11px;padding:0 6px;border-radius:8px;border:1px solid var(--line);margin-right:4px}.kd-product_bug{color:var(--fail);border-color:var(--fail)}.dz-tech{margin:6px 0}.dz-unclear{margin-top:18px}.dz-unclear>summary h3{display:inline;margin-right:8px}
.dz-back{padding:5px 12px;border-radius:6px;border:1px solid var(--line);background:var(--panel);color:inherit;cursor:pointer}
.dz-ok{padding:5px 12px;border-radius:6px;border:1px solid var(--pass);background:var(--pass-bg);color:var(--pass);cursor:pointer}.dz-ok:disabled{opacity:.5}
@media (prefers-color-scheme: dark){.needyou{background:#3a2a10;border-color:#a9761f;color:#ffd79a}.needyou b{color:#ffc46b}.ny-item{background:#2a1f10;border-color:#8a6422;color:#ffd79a}.ny-item:hover{background:#3f2d14}}
.navsec{margin:10px 6px 2px;font-size:11px;letter-spacing:.08em;color:var(--muted);text-transform:uppercase}
.navsec:first-child{margin-top:2px}
.caselink{color:inherit;text-decoration:none;border-bottom:1px dashed var(--line)}
.caselink:hover{color:var(--pass);border-bottom-color:var(--pass)}
.rule{margin:10px 0;padding:9px 12px;background:var(--line2);border-radius:7px;font-size:13px;line-height:1.65}
.rule>b{display:block;margin-bottom:3px;font-size:12px;color:var(--fg2)}
ul.pre{margin:4px 0 10px;padding-left:20px;font-size:13px;line-height:1.7}
.given{margin:3px 0 0 26px;font-size:12.5px;color:var(--fg2)}
.glbl{display:inline-block;min-width:30px;padding:0 5px;border-radius:4px;background:var(--line2);font-size:11px;margin-right:5px}
.nnote{margin:3px 0 0 26px;font-size:12px;color:var(--fg2);opacity:.85;line-height:1.55}
.ndata{margin:4px 0 2px 26px}
.ndata pre{margin:2px 0;padding:7px 9px;background:var(--line2);border-radius:6px;font-size:11.5px;overflow:auto;white-space:pre-wrap;word-break:break-all}
.exd{margin:2px 0 0 22px;font-size:12px;color:var(--fg2)}
.exd code{background:var(--line2);padding:1px 5px;border-radius:4px}
.opsteps{margin:6px 0 8px;padding-left:20px}
.opsteps>li{margin:0 0 9px}
.ophow{font-size:12px;color:var(--fg2);margin:2px 0;white-space:pre-wrap;word-break:break-word}
.opshot{display:block;max-width:230px;margin:5px 0;border:1px solid var(--line);border-radius:6px}
.oppit{margin-top:8px;padding:7px 10px;border-left:3px solid var(--fail);background:var(--line2);border-radius:0 6px 6px 0}
.oppit ul{margin:4px 0 0;padding-left:18px}.oppit li{margin:3px 0;font-size:12.5px}
.opref{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:10px;background:var(--line2);
  color:inherit;text-decoration:none;font-size:12px;border:1px solid transparent}
.opref:hover{border-color:var(--pass);text-decoration:none}
.opref.bad{border-color:var(--fail)}
.opcard{border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:10px 0}
.opcard:target{box-shadow:0 0 0 2px var(--pass)}
.oph{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:4px}
.opwhy{font-size:13px;opacity:.85;margin:4px 0 8px}
.opplat{border-left:3px solid var(--line2);padding:2px 0 2px 10px;margin:6px 0}
.opplat-h{font-weight:600;font-size:13px;margin-bottom:2px}
.opkv{font-size:12px;font-family:ui-monospace,Menlo,monospace;opacity:.9;margin:1px 0}
.opusers{font-size:12px;opacity:.8;margin-top:8px;border-top:1px dashed var(--line);padding-top:6px}
.grp{margin:16px 0 20px}
.sfc{border-left:3px solid var(--bd,#e3e5e8);padding:6px 0 6px 10px;margin:8px 0}.sfc-h{font-size:13px;font-weight:600;margin-bottom:4px}.sfc-r,.sfc-l,.sfc-u,.sfc-d{font-size:12px;line-height:1.6;margin:2px 0}.sfc-r b,.sfc-l b,.sfc-u b,.sfc-d b{display:inline-block;min-width:76px;color:var(--muted);font-weight:600}.sfc-r{color:#b4232a}.sfc-u{color:#9a6700}.sfc-d{color:#0a5fbf}:root:not([data-theme=light]) .sfc-r{color:#ff9a9a}:root:not([data-theme=light]) .sfc-u{color:#e3b341}.sev{font-size:11px;padding:1px 6px;border-radius:3px;background:var(--bg2,#eef);color:var(--muted)}.sev.must{background:#b4232a;color:#fff}.tbl{width:100%;border-collapse:collapse;margin:8px 0;font-size:12px}.tbl th{text-align:left;background:var(--line2);color:var(--muted);font-weight:600;padding:6px 8px;border:1px solid var(--line)}.tbl td{padding:6px 8px;border:1px solid var(--line);vertical-align:top}.tbl code{font-size:11px}details.grp>summary{cursor:pointer;list-style:none}details.grp>summary::-webkit-details-marker{display:none}details.grp>summary:before{content:'▸ ';color:var(--muted)}details.grp[open]>summary:before{content:'▾ '}.ghead{font-size:13px;font-weight:700;color:var(--muted);letter-spacing:.02em;margin:0 0 8px;padding-bottom:5px;border-bottom:1px solid var(--line)}
.ghead .dim{font-weight:400}
.pill{display:inline-block;font-size:10.5px;font-weight:620;padding:1px 8px;border-radius:999px;white-space:nowrap;margin-right:3px}
.pill.pass{color:var(--pass);background:var(--pass-bg)}.pill.fail{color:var(--fail);background:var(--fail-bg)}
.pill.mixed{color:var(--mixed);background:var(--mixed-bg)}.pill.wip{color:var(--wip);background:var(--wip-bg)}
details.smx>summary{padding:3px 0}
table.smxt th{text-align:left;font-size:10.5px;color:var(--faint);font-weight:650;padding:4px 8px;border-bottom:1px solid var(--line)}
table.smxt td{font-size:12px;vertical-align:top}
td.inp .kv{display:inline-block;font-family:var(--mono);font-size:11px;background:var(--line2);border-radius:4px;padding:1px 6px;margin:1px 3px 1px 0}
td.inp .kv i{font-style:normal;color:var(--faint);margin-right:5px}
tr.pathrow td{border-bottom:1px solid var(--line2)}
ol.path{margin:4px 0;padding-left:20px;font-size:11px;line-height:1.6}
code.cel{font-family:var(--mono);font-size:10.5px;color:var(--muted);word-break:break-all}
.bk{display:inline-block;font-size:10px;font-weight:650;padding:1px 7px;border-radius:999px;background:var(--wip-bg);color:var(--wip);white-space:nowrap}
.bk.cap{background:var(--mixed-bg);color:var(--mixed)}
.bk.dep{background:var(--line2);color:var(--muted)}
.r-T{color:var(--pass);font-weight:700}.r-F{color:var(--fail);font-weight:700}.r-UNKNOWN{color:var(--wip);font-weight:700}
a.jump{color:inherit}
table.cases{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}
table.cases th{text-align:left;color:var(--muted);font-weight:600;border-bottom:1px solid var(--line);padding:8px 10px;white-space:nowrap}
table.cases td{border-bottom:1px solid var(--line2);padding:9px 10px;vertical-align:top}
table.cases tr:hover td{background:var(--line2)}
table.cases small.mono{font-family:var(--mono);color:var(--faint)}

:root{--bg:#f6f7f9;--panel:#fff;--ink:#1b2130;--muted:#5b6478;--faint:#8a92a6;--line:#e4e7ee;--line2:#eef0f5;
 --pass:#0e9f6e;--pass-bg:#e7f6ef;--fail:#d61f45;--fail-bg:#fce8ec;--mixed:#b26b00;--mixed-bg:#fbf0dd;--wip:#8a94a2;--wip-bg:#eef0f3;
 --mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;--sans:system-ui,-apple-system,"PingFang SC",sans-serif}
@media(prefers-color-scheme:dark){:root{--bg:#0d1017;--panel:#151a23;--ink:#e7eaf1;--muted:#9aa3b6;--faint:#6b7488;--line:#242b38;--line2:#1c222d;
 --pass:#3ad29f;--pass-bg:#0f2a22;--fail:#f2708c;--fail-bg:#2c1620;--mixed:#e0a755;--mixed-bg:#2c2416;--wip:#6b7488;--wip-bg:#1c222d}}
:root[data-theme="dark"]{--bg:#0d1017;--panel:#151a23;--ink:#e7eaf1;--muted:#9aa3b6;--faint:#6b7488;--line:#242b38;--line2:#1c222d;
 --pass:#3ad29f;--pass-bg:#0f2a22;--fail:#f2708c;--fail-bg:#2c1620;--mixed:#e0a755;--mixed-bg:#2c2416;--wip:#6b7488;--wip-bg:#1c222d}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 var(--sans)}
.top{display:flex;align-items:baseline;gap:12px;padding:10px 18px;background:#111;color:#fff}
.top h2{margin:0;font-size:15px}.top small{color:#9aa}
.wrap{display:block}
.side{position:sticky;top:0;z-index:25;display:flex;align-items:stretch;gap:2px;border-bottom:1px solid var(--line);background:var(--panel);padding:0 16px;overflow-x:auto;overflow-y:hidden;white-space:nowrap;scrollbar-width:none}
.side::-webkit-scrollbar{display:none}
.side .nav{width:auto;flex:none;align-items:center;gap:6px;padding:11px 12px 10px;border-radius:0;font-size:13.5px;color:var(--muted)}
.side .nav b{font-weight:500;font-size:13.5px}.side .nav:hover{background:none;color:var(--ink);box-shadow:inset 0 -2px 0 var(--line)}
.side .nav.on{background:none;color:var(--ink);box-shadow:inset 0 -2px 0 var(--ink)}.side .nav.on b{font-weight:650}
.cnt{font-size:11.5px;padding:0 7px;border-radius:10px;background:var(--line2);color:var(--muted);line-height:18px;font-weight:500}
.cnt.bad{background:var(--fail-bg);color:var(--fail)}.cnt.warn{background:var(--mixed-bg);color:var(--mixed)}
.navgap{flex:1 0 16px}.side .navlbl{align-self:center;font-size:11.5px;color:var(--faint);margin-right:2px;white-space:nowrap}
.navlbl~.nav{padding:11px 9px 10px}.navlbl~.nav b{font-size:12.5px;font-weight:400}.navlbl~.nav .cnt{font-size:11px}
.kbtn{margin-left:auto;display:flex;align-items:center;gap:8px;padding:4px 8px 4px 12px;border-radius:7px;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.06);color:#cfd3da;font:inherit;font-size:12.5px;cursor:pointer;align-self:center}
.kbtn:hover{background:rgba(255,255,255,.14)}.kbtn kbd{font:11px var(--mono);padding:1px 5px;border-radius:4px;border:1px solid rgba(255,255,255,.3)}
#pal{position:fixed;inset:0;z-index:60;background:rgba(0,0,0,.35);display:flex;justify-content:center;align-items:flex-start;padding:12vh 16px 0}#pal[hidden]{display:none}
.pal-box{width:min(640px,100%);background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,.3);overflow:hidden}
.pal-box input{width:100%;border:0;border-bottom:1px solid var(--line);padding:14px 16px;font:inherit;font-size:15px;background:transparent;color:var(--ink);outline:none}
.pal-box ul{list-style:none;margin:0;padding:6px;max-height:55vh;overflow:auto}
.pal-box li{display:flex;justify-content:space-between;gap:12px;padding:8px 10px;border-radius:7px;cursor:pointer}.pal-box li b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pal-box li small{color:var(--faint);flex:none}.pal-box li.on,.pal-box li:hover{background:var(--line2)}.pal-box li.none{color:var(--muted);cursor:default}
@media (max-width:760px){.kbtn{font-size:0;padding:6px 8px}.kbtn kbd{font-size:11px}.top small{display:none}.main{padding:14px 16px}}
.nav{display:flex;gap:9px;align-items:flex-start;width:100%;text-align:left;border:0;background:0;padding:9px 10px;border-radius:8px;cursor:pointer;color:inherit;font:inherit}
.nav:hover{background:var(--line2)}.nav.on{background:var(--line2);box-shadow:inset 2px 0 0 var(--pass)}
.nt{display:flex;flex-direction:column;min-width:0}.nt b{font-size:13px}.nt small{color:var(--faint);font-size:11px}
.dot{width:9px;height:9px;border-radius:50%;flex:0 0 auto;margin-top:5px}
/* ── 用例树：折叠着看状态，点开看路线 ── */
details.ctree{border:1px solid var(--line);border-radius:6px;margin:6px 0;background:var(--bg1,transparent)}
details.ctree>summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:7px;flex-wrap:wrap;padding:7px 10px;font-size:13px}
details.ctree>summary::-webkit-details-marker{display:none}
details.ctree>summary:before{content:'▸';color:var(--muted);flex:0 0 auto}
details.ctree[open]>summary:before{content:'▾'}
details.ctree>summary:hover{background:var(--bg2,#f6f7f9)}
details.ctree>summary .dot{margin-top:0}
.ct-t{font-weight:600}
.ct-id{font-size:11px;color:var(--muted)}
.ctree-d{font-size:11px}
.ctree-b{padding:2px 10px 10px;border-top:1px solid var(--line)}
.eb-head{display:flex;gap:28px;align-items:flex-start;flex-wrap:wrap;margin:8px 0 12px}.eb-big b{display:block;font-size:30px;line-height:1.1}.eb-tal{display:grid;gap:3px;font-size:13px}.eb-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0 10px}.eb-v{border:1px solid var(--line);background:var(--panel);color:var(--ink);padding:3px 12px;border-radius:5px;cursor:pointer}.eb-v.on{background:#0a5fbf;color:#fff;border-color:#0a5fbf}.eb-q{flex:1;min-width:160px;max-width:320px;padding:4px 8px;border:1px solid var(--line);border-radius:5px;background:var(--panel);color:var(--ink)}.eb-f{padding:4px;border:1px solid var(--line);border-radius:5px;background:var(--panel);color:var(--ink)}.eb-sf{margin:10px 0 14px}details.eb-case{border:1px solid var(--line);border-radius:6px;margin:6px 0;background:var(--panel)}details.eb-case>summary{cursor:pointer;padding:7px 10px}details.eb-case>.sv{padding:0 10px 8px}.eb-st{white-space:nowrap}.eb-st.st-fail{color:#b4232a}.eb-st.st-pass{color:#116329}.eb-op{max-width:220px;font-size:12px}.eb-table{overflow-x:auto}
.mm{overflow-x:auto;padding:6px 0}.mm-g{display:flex;align-items:center;gap:0;margin:10px 0}.mm-brs{display:flex;flex-direction:column;gap:8px;padding-left:22px;border-left:2px solid var(--line);margin-left:22px;position:relative}.mm-br{display:flex;align-items:center;gap:22px;position:relative;border:1px dashed var(--line);border-radius:10px;padding:8px 10px;background:var(--line2)}.mm-br:nth-child(even){background:transparent}.mm-br::before{content:'';position:absolute;left:-22px;top:50%;width:22px;border-top:2px solid var(--line)}.mm-exps{display:flex;flex-direction:column;gap:6px;position:relative}.mm-exps::before{content:'';position:absolute;left:-22px;top:50%;width:22px;border-top:2px solid var(--line)}.mm-box{border:1px solid var(--line);border-radius:6px;background:var(--panel);padding:6px 9px;font-size:12.5px;line-height:1.55;position:relative}.mm-pre{min-width:180px;max-width:300px;flex:none}.mm-presteps{margin:3px 0 3px 18px;padding:0;font-size:12px;word-break:break-word}.mm-step{width:340px;flex:none}.mm-exp{width:340px}.mm-k{font-size:10.5px;color:var(--faint);margin-bottom:2px}details.brief>summary{cursor:pointer;list-style:none}details.brief>summary::-webkit-details-marker{display:none}.brief-full{margin-top:4px;padding:6px;background:var(--line2);border-radius:4px;font-size:12px;max-height:260px;overflow:auto;word-break:break-word}.warnline{color:#9a6700;font-size:12px}details.mach{margin-top:3px}details.mach>summary{cursor:pointer;font-size:11px}.mm-how ol,details.frag ol{margin:3px 0 3px 18px;padding:0}.mm-how{margin-top:5px;padding-top:4px;border-top:1px dashed var(--line);font-size:12px;color:var(--muted)}.mm-how .mm-k{display:inline;margin-right:4px}.mm-l code{font-size:11px;color:var(--muted)}.mm-tag{position:absolute;right:6px;top:5px}.mm-exp.mm-bad{border-color:#e5534b;background:rgba(229,83,75,.06)}.mm-exp.mm-ok{border-color:#2da44e55}.mm-foot{margin-top:4px;font-size:11.5px}.mm-st{padding:0 6px;border-radius:3px}.mm-st.mm-ok{background:var(--pass-bg);color:var(--pass)}.mm-st.mm-bad{background:var(--fail-bg);color:var(--fail)}.mm-st.mm-warn{background:var(--mixed-bg);color:var(--mixed)}.mm-st.mm-dim{background:var(--line2);color:var(--muted)}
.sv-t td{vertical-align:top}.sv-step td{background:var(--line2)}.sv-id{white-space:nowrap}.sv-op{font-weight:600}.sv-par{margin-top:3px;font-size:12px;color:var(--muted)}.sv-exp td:nth-child(3){padding-left:14px}.sv-ev{min-width:90px}.sv-cfg{margin:6px 0}.tr{display:inline-block;font-size:11px;padding:1px 6px;border-radius:3px;white-space:nowrap}.tr-real{background:#dafbe1;color:#116329}.tr-mock{background:#ddf4ff;color:#0a5fbf}.tr-inj{background:#ffebe9;color:#b4232a}.tr-unk{background:#fff8c5;color:#7d4e00}:root:not([data-theme=light]) .tr-real{background:#12361f;color:#7ee2a8}:root:not([data-theme=light]) .tr-mock{background:#0c2d4a;color:#79b8ff}:root:not([data-theme=light]) .tr-inj{background:#4a1214;color:#ff9a9a}:root:not([data-theme=light]) .tr-unk{background:#3d2e00;color:#e3b341}details.cfg,details.frag{display:inline-block;vertical-align:top;margin-right:6px}details.cfg>summary,details.frag>summary{cursor:pointer;font-size:12px;color:#0a5fbf}.cfgt{margin:4px 0;max-width:640px}details.frag ol{margin:4px 0 4px 18px;font-size:12px}.frag1{font-size:12px;color:#0a5fbf}details.fulltree{margin-top:8px}
details.ctree.gnode{border-style:dashed}
details.ctree.sfnode{border-width:1px 1px 1px 3px;background:var(--bg2,#fafbfc)}
details.ctree.sfnode>summary{font-size:13.5px}
:root:not([data-theme=light]) details.ctree.sfnode{background:rgba(255,255,255,.02)}
/* 左缘按状态着色：一眼扫出哪条路线没过 */
details.ctree.st-fail{border-left:3px solid var(--fail)}
details.ctree.st-blocked{border-left:3px solid var(--wip)}
details.ctree.st-todo{border-left:3px solid var(--line)}
details.ctree.st-pass{border-left:3px solid var(--pass)}
/* 状态计数徽章 */
.pstat{display:inline-flex;gap:3px;flex-wrap:wrap}
.tb{font-size:11px;padding:1px 5px;border-radius:3px;background:var(--bg2,#eef1f4);color:var(--muted);white-space:nowrap}
.tb.pass{background:rgba(35,134,54,.14);color:var(--pass)}
.tb.fail{background:rgba(180,35,42,.14);color:var(--fail)}
.tb.shot{background:rgba(10,95,191,.14);color:#0a5fbf}
:root:not([data-theme=light]) .tb.shot{color:#79b8ff}
details.galwrap{margin:6px 0 10px}
details.galwrap>summary{cursor:pointer;font-size:12px;padding:3px 0}
.tb.blk{background:rgba(154,103,0,.16);color:#9a6700}
.tb.todo{background:var(--bg2,#eef1f4);color:var(--muted)}
.tb.skip{background:var(--bg2,#eef1f4);color:var(--muted)}
.tb.na{background:var(--bg2,#eef1f4);color:var(--muted);text-decoration:line-through dotted}
:root:not([data-theme=light]) .tb.blk{color:#e3b341}
/* 状态解释：没过的为什么没过 —— 每一层都给，不只给最外层 */
.whyl{display:flex;flex-wrap:wrap;gap:6px 14px;margin:3px 0 5px;font-size:11.5px}
.why b{color:#9a6700;font-weight:600}
:root:not([data-theme=light]) .why b{color:#e3b341}
li.node>.nhead .pstat{margin-left:auto}
li.node>.nhead{display:flex;align-items:flex-start;gap:6px;flex-wrap:wrap}
/* 整轮状态卡 */
details.findd{margin:3px 0}
details.findd>summary{cursor:pointer;list-style:none}
details.findd>summary::-webkit-details-marker{display:none}
details.findd>summary:before{content:'▸ ';color:var(--muted)}
details.findd[open]>summary:before{content:'▾ '}
.blk-card{border-left:3px solid var(--wip);background:var(--bg2,#f8f9fa);border-radius:0 4px 4px 0;padding:5px 9px;margin:4px 0;font-size:11.5px;line-height:1.65}
.blk-card.bad{border-left-color:var(--fail)}
.blk-card.ok{border-left-color:var(--pass)}
.blk-h{font-weight:600}
.blk-t{margin-top:2px}
.blk-u b,.blk-a b{display:inline-block;min-width:88px;color:var(--muted);font-weight:600}
.bs{font-weight:400;font-size:11px;padding:0 5px;border-radius:3px;background:rgba(154,103,0,.16);color:#9a6700}
.bs.ok{background:rgba(35,134,54,.16);color:var(--pass)}
.bs.bad{background:rgba(180,35,42,.14);color:var(--fail)}
:root:not([data-theme=light]) .bs{color:#e3b341}
.treebar{float:right;font-weight:400}
.treebar button{font-size:11px;padding:2px 8px;margin-left:5px;border:1px solid var(--line);border-radius:3px;background:transparent;color:var(--muted);cursor:pointer}
.treebar button:hover{background:var(--bg2,#f6f7f9);color:inherit}
.appr{font-size:11.5px;padding:2px 8px;border-radius:3px;font-weight:600}
.appr.ok{background:rgba(35,134,54,.16);color:var(--pass)}
.appr.wait{background:rgba(180,35,42,.14);color:var(--fail)}
.appr.none{background:var(--bg2,#eef1f4);color:var(--muted)}
.cchip{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);border-radius:4px;padding:2px 7px;margin:2px 3px 2px 0;text-decoration:none;color:inherit;font-size:11.5px}
.cchip:hover{background:var(--bg2,#f6f7f9)}
.cchip .dot{margin-top:0;width:7px;height:7px}
.cchip.st-fail{border-left:3px solid var(--fail)}
.cchip.st-blocked{border-left:3px solid var(--wip)}
.cchip.st-pass{border-left:3px solid var(--pass)}
.navtally{display:flex;gap:3px;flex-wrap:wrap;margin-top:3px}
.whole{border:1px solid var(--line);border-radius:6px;padding:9px 12px;margin:10px 0}
.flow{display:flex;flex-wrap:wrap;align-items:stretch;gap:4px;margin:10px 0 4px}.farr{align-self:center;color:var(--faint)}
.fstep{border:1px solid var(--line);border-radius:6px;padding:6px 10px;min-width:110px;display:flex;flex-direction:column;gap:2px}.fstep span{font-size:11px;color:var(--muted)}
.fstep.f-done{border-color:var(--pass);background:color-mix(in srgb,var(--pass) 8%,transparent)}.fstep.f-wait{border-color:var(--fail);background:color-mix(in srgb,var(--fail) 8%,transparent)}.fstep.f-doing{border-style:dashed}.fstep.f-empty{opacity:.55}
.progline{font-size:13px;margin:6px 0 10px;color:var(--muted)}.progline b{color:var(--fg)}.progline button.flt{font:inherit;background:none;border:0;padding:0;color:var(--fg);cursor:pointer;border-bottom:1px dotted var(--muted)}.progline button.flt.on{font-weight:700}.progline button.flt.hot{color:var(--fail)}
.lanes{border:1px solid var(--line);border-radius:10px;overflow:hidden;margin:10px 0 6px;font-size:13px}
.ln-row{display:grid;grid-template-columns:minmax(200px,2fr) repeat(6,minmax(58px,.6fr)) minmax(100px,.9fr);align-items:center;gap:8px;padding:8px 12px}
.ln-head{background:var(--line2,#f2f4f7);color:var(--muted);font-size:12px;font-weight:600}.ln-head .ln-name{display:flex;gap:8px;align-items:center}
details.ln{border-top:1px solid var(--line)}details.ln>summary{list-style:none;cursor:pointer}details.ln>summary::-webkit-details-marker{display:none}details.ln>summary:hover{background:color-mix(in srgb,var(--line) 30%,transparent)}
.ln-name{overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;line-height:1.4}.ln-name b{margin-right:4px}
.ln-c{text-align:center;display:flex;flex-direction:column;align-items:center;line-height:1.2}.kz{color:var(--faint)}
.kn{font-weight:600;font-variant-numeric:tabular-nums}.kn-review{color:var(--fail)}.kn-done{color:var(--pass)}.kn-ask{font-size:11px;color:var(--fail)}.kn-sub{font-size:11px;color:var(--muted)}.kn-cant{color:var(--warn,#b7791f)}.kc em.g{color:var(--muted)}
.trust{font-size:13px;line-height:1.7;margin:8px 0;padding:8px 12px;border:1px solid var(--line);border-radius:8px}.t-ok{color:var(--pass);font-weight:600}.t-warn{color:var(--warn,#b7791f)}.t-bad{color:var(--fail)}
.apwhy{margin:4px 0 6px}ol.bq{margin:4px 0 0 18px;padding:0}label.ako{display:block;margin:2px 0;cursor:pointer}ol.bq li{margin:6px 0}ol.bq li.answered{opacity:.6}.ask-done{color:var(--pass,green);margin-top:4px}details.consult{margin-top:4px;font-size:12px;max-width:520px}details.consult summary{cursor:pointer;color:var(--muted,#888)}details.consult ul{margin:4px 0 4px 16px;padding:0}form.ak,form.aw{display:flex;gap:6px;align-items:flex-start;margin-top:4px;flex-wrap:wrap}form.ak textarea,form.aw textarea{flex:1;min-width:240px;max-width:640px;padding:4px 8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:inherit;font:inherit}form.ak button,form.aw button{font:inherit;padding:3px 12px;border-radius:6px;border:1px solid var(--fail);background:var(--fail);color:#fff;cursor:pointer}
.ln-p{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}.ln-bar{flex:1;height:6px;border-radius:3px;background:var(--line);overflow:hidden}.ln-bar i{display:block;height:100%;background:var(--pass)}
.ln-body{display:grid;grid-template-columns:minmax(200px,2fr) repeat(6,minmax(58px,.6fr)) minmax(100px,.9fr);gap:8px;padding:0 12px 10px}.ln-body>.ln-cards:nth-child(7){grid-column:7/9}.ln-full{font-size:12px;line-height:1.5}
.ln-cards{display:flex;flex-direction:column;gap:4px}
.kc{font:inherit;font-size:12px;text-align:left;border:1px solid var(--line);background:var(--bg);color:var(--fg);border-radius:6px;padding:4px 8px;cursor:pointer;line-height:1.35}.kc:hover{border-color:var(--muted)}.kc.ask{border-color:var(--fail)}.kc em{display:block;font-style:normal;font-size:11px;color:var(--fail)}
button.ln-all{font:inherit;font-weight:400;font-size:11px;border:1px solid var(--line);background:var(--bg);color:var(--muted);border-radius:4px;padding:0 6px;cursor:pointer}
.you-h{font-weight:700;color:var(--fail);margin-bottom:4px}.ask-h{line-height:1.6}.you button.flt.link{font:inherit;font-size:12px;background:none;border:0;color:var(--fg);border-bottom:1px dotted var(--muted);padding:0;cursor:pointer}
details.apd>summary{cursor:pointer;color:var(--muted);font-size:12px;margin:2px 0}
@media (max-width:760px){.ln-row,.ln-body{grid-template-columns:1fr repeat(6,36px)}.ln-p,.ln-body>span,.ln-full{display:none}.ln-body>.ln-cards:nth-child(7){grid-column:auto}.ln-head .ln-name{font-size:11px}}
.apbox{margin:6px 0 2px;font-size:13px;line-height:1.55}.apcase{border-left:3px solid var(--fail);padding:4px 10px;margin:6px 0;background:var(--bg)}.apcase ul,.apas{margin:2px 0 2px 18px;padding:0}.apas{font-size:12px}
form.ap textarea{width:100%;max-width:640px;display:block;margin:6px 0;padding:4px 8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:inherit;font:inherit}
form.ap button{font:inherit;padding:3px 12px;border-radius:6px;border:1px solid var(--fail);background:var(--fail);color:#fff;cursor:pointer}form.ap button.ghost{background:none;color:var(--fg);border-color:var(--line)}
@media (max-width:760px){.kb{grid-template-columns:repeat(5,minmax(90px,1fr))}.kb-lane{grid-column:1/-1}.kb>.kb-h:first-child{display:none}}
.prog{display:flex;height:14px;border-radius:7px;overflow:hidden;margin:12px 0 6px;font-size:10px;line-height:14px;text-align:center;color:#fff}.prog span{min-width:18px}
.p-done{background:var(--pass)}.p-report{background:color-mix(in srgb,var(--pass) 55%,var(--bg))}.p-blind{background:color-mix(in srgb,var(--pass) 30%,var(--muted))}.p-exec{background:var(--muted)}.p-review{background:var(--fail)}
.progline{font-size:13px;margin-bottom:8px}.progline button.flt{font:inherit;background:none;border:0;padding:0;color:var(--fg);text-decoration:underline dotted;cursor:pointer}.progline button.flt.on{font-weight:700}
.you{border:1px solid var(--fail);border-radius:8px;padding:8px 12px;margin:8px 0;background:color-mix(in srgb,var(--fail) 5%,transparent)}.you.ok{border-color:var(--line);background:none;color:var(--muted)}
.you-h{font-weight:700;color:var(--fail);margin-bottom:2px}.you ol{margin:0;padding-left:20px}.you li{margin:4px 0}.you button.flt{font-size:12px;border:1px solid var(--line);background:var(--bg);color:var(--fg);border-radius:4px;padding:0 6px;cursor:pointer}
.top{position:sticky;top:0;z-index:40;align-items:center;flex-wrap:nowrap;min-width:0}
.top h2 a.home{color:inherit;text-decoration:none}.top h2{white-space:nowrap}
#crumb{display:flex;align-items:center;gap:6px;min-width:0;font-size:13.5px;color:#cfd3da;overflow:hidden}#crumb[hidden]{display:none}
#crumb a{color:#cfd3da;text-decoration:none;white-space:nowrap}#crumb a:hover{color:#fff;text-decoration:underline}
#crumb i{font-style:normal;color:#6b7488}#crumb span{color:#fff;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
body.is-detail .side,body.is-detail .tchip,body.is-detail #devboard,body.is-detail .top small{display:none}
body.is-detail .top h2{font-size:13.5px;font-weight:500;opacity:.7}body.is-detail .top h2:after{content:'/';margin-left:8px;color:#6b7488}
.side{top:var(--toph,44px)}
table.tbl{display:block;max-width:100%;overflow-x:auto}
.tchip,.top .devs{position:relative;margin:0;font-size:12.5px;align-self:center}
.tchip>summary,.top .devs>summary{list-style:none;cursor:pointer;padding:3px 10px;border-radius:999px;border:1px solid rgba(255,255,255,.25);color:#cfd3da;white-space:nowrap}
.tchip>summary::-webkit-details-marker,.top .devs>summary::-webkit-details-marker{display:none}
.top .devs>summary b{font-weight:500;color:inherit}.top .devs .t-bad{color:#ff9aa9}.tchip.bad>summary{border-color:#ff9aa9;color:#ffb3bf}
.tpop,.top .devs-pop{position:absolute;top:calc(100% + 8px);left:0;z-index:70;width:min(680px,calc(100vw - 32px));max-height:60vh;overflow:auto;background:var(--panel);color:var(--ink);border:1px solid var(--line);border-radius:10px;box-shadow:0 16px 40px rgba(0,0,0,.25);padding:10px 14px;line-height:1.6}
@media (max-width:760px){.tpop,.top .devs-pop{position:fixed;left:16px;right:16px;top:56px;width:auto}}
.devs{margin:6px 16px;font-size:13px}.devs summary{cursor:pointer}.devs ul{margin:4px 0 4px 18px;padding:0}.devs li{margin:2px 0}.devs li.dv-bad{color:var(--fail)}.devs li.dv-warn{color:var(--warn,#b7791f)}
.fresh{position:fixed;top:8px;right:12px;z-index:50;background:var(--bg);border:1px solid var(--fail);color:var(--fg);border-radius:6px;padding:4px 10px;font-size:12px;box-shadow:0 2px 8px rgba(0,0,0,.12)}.fresh a{margin-left:6px}
.stg{font-size:11px;padding:1px 6px;border-radius:4px;border:1px solid var(--line);color:var(--muted);white-space:nowrap}.stg-review{border-color:var(--fail);color:var(--fail)}.stg-done{border-color:var(--pass);color:var(--pass)}.stg-cant{border-color:var(--warn,#b7791f);color:var(--warn,#b7791f)}
.pulled{margin:4px 0 8px;font-size:12px}.pulled summary{cursor:pointer;color:var(--muted)}.pulled ol{margin:4px 0 0 18px;padding:0}
.via{font-size:11px;padding:0 5px;border-radius:4px;margin-left:4px;white-space:nowrap}.via.ui{background:color-mix(in srgb,var(--pass) 14%,transparent);color:var(--pass)}.via.cli{background:color-mix(in srgb,var(--warn,#b7791f) 16%,transparent);color:var(--warn,#b7791f)}
.cshots{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:6px;margin:6px 0;max-width:900px}.noshot{color:var(--fail);font-size:12px;margin:6px 0}
.cwhy{font-size:12px;color:var(--muted);margin:4px 0 6px;line-height:1.5}.egrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(90px,1fr));gap:4px;margin-bottom:4px;max-width:380px}td.evcol{min-width:260px}td.evcol code.ev{word-break:break-all}
.whole-h{display:flex;align-items:center;gap:9px;flex-wrap:wrap;font-size:13px}
.whole.st-fail{border-left:4px solid var(--fail)}
.whole.st-blocked{border-left:4px solid var(--wip)}
.whole.st-todo{border-left:4px solid var(--line)}
.whole.st-pass{border-left:4px solid var(--pass)}
/* 证据缩略图条 */
.ctree-shots{margin-top:8px;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ctree-shots b{font-size:11px;color:var(--muted);margin-right:4px}
.shot-th img{height:56px;border-radius:4px;border:1px solid var(--line);display:block}

.dot.pass{background:var(--pass)}.dot.fail{background:var(--fail)}.dot.mixed{background:var(--mixed)}.dot.wip{background:var(--wip)}
.main{max-width:1440px;margin:0 auto;min-width:0;padding:20px 24px}
h1{font-size:20px;margin:0 0 4px}.meta{color:var(--faint);font-size:12px;margin-bottom:10px}
.phead{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.copylink{margin-left:auto;border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:6px;font-size:12px;padding:4px 11px;cursor:pointer;white-space:nowrap;font:inherit;font-size:12px}
.copylink:hover{background:var(--line2)}
.copylink.done{color:var(--pass);border-color:var(--pass);background:var(--pass-bg)}
.desc{color:var(--muted);background:var(--panel);border:1px solid var(--line);border-left:3px solid var(--mixed);border-radius:8px;padding:10px 12px;margin:0 0 16px}
.case{background:var(--panel);border:1px solid var(--line);border-radius:11px;margin-bottom:14px;padding:12px 14px}
.chead{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px}
.chead b{font-size:14px}.chead code,.dim{color:var(--faint);font-size:11.5px;font-family:var(--mono)}
.rule{font-size:12.5px;line-height:1.7;background:var(--line2);border:1px solid var(--line);border-left:3px solid var(--pass);border-radius:8px;padding:9px 12px;margin:0 0 10px}
.rule .rk{font-size:11px;font-weight:700;color:var(--muted);margin-bottom:4px}
.cmap ul.cm{list-style:none;margin:2px 0 2px 8px;padding-left:12px;border-left:1px solid var(--line)}
.cmap ul.cm-root{border-left:0;margin-left:0;padding-left:0}
.cmap .cm-h{margin:3px 0}
.cmap .cm-as{font-size:12px;color:var(--muted);margin:1px 0}
details.exd>summary{cursor:pointer;font-size:11.5px}
.exd-b{font-size:12px;line-height:1.6;color:var(--muted);margin:2px 0 4px 12px}
.rep{font-size:12px;color:var(--muted);border-left:2px solid var(--line);padding-left:10px;margin:0 0 10px}
.rep .k{display:inline-block;min-width:80px;color:var(--faint);font-family:var(--mono);font-size:11px}
details.run{border-top:1px solid var(--line2);padding:8px 0}
details.run>summary{cursor:pointer;list-style:none;display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12.5px}
details.run>summary::-webkit-details-marker{display:none}
.badge{font-size:11px;font-weight:650;padding:2px 9px;border-radius:999px;white-space:nowrap}
.badge.pass{color:var(--pass);background:var(--pass-bg)}.badge.fail{color:var(--fail);background:var(--fail-bg)}
.badge.mixed{color:var(--mixed);background:var(--mixed-bg)}.badge.wip{color:var(--wip);background:var(--wip-bg)}
.cont{color:var(--faint);font-size:11px}
table.rt{width:100%;border-collapse:collapse;font-size:12.5px;margin:8px 0}
table.rt td{padding:6px 8px;border-bottom:1px solid var(--line2);vertical-align:top}
table.rt td:first-child{white-space:nowrap;width:1%;font-family:var(--mono);font-size:11.5px}
table.rt td.hd{font-weight:700;color:var(--muted);background:var(--line2);font-family:var(--sans)}
ul.tree{list-style:none;margin:4px 0;padding-left:0}
ul.tree ul.tree{padding-left:16px;border-left:1px dashed var(--line);margin-left:4px}
ul.inner{list-style:none;margin:2px 0 6px;padding-left:18px}
li.node{margin:6px 0}
.nhead{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;font-size:13px}
.nhead b{font-weight:620}
code.nid{font-family:var(--mono);font-size:10.5px;color:var(--faint)}
.mm-gt{font-weight:600;color:var(--muted)}
.eb-br{margin:4px 0 4px 18px}.eb-br>summary{cursor:pointer}
details.rvchip{display:inline-block}details.rvchip[open]{display:block;flex-basis:100%;margin-top:6px}details.rvchip>summary{list-style:none;cursor:pointer}details.rvchip .rv-body{margin-top:6px;padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);font-weight:400;font-size:12px;line-height:1.6}details.rvchip ol{margin:0 0 6px 18px;padding:0;display:flex;flex-direction:column;gap:4px}details.rvchip .rv-fix{margin-top:6px}details.rvchip .rv-fix>summary{cursor:pointer;font-size:11.5px}details.rvchip .rv-fix pre{margin:4px 0 0;font-size:11px;white-space:pre-wrap;word-break:break-all}
code.tag{font-family:var(--mono);font-size:10px;color:var(--muted);background:var(--line2);padding:0 4px;border-radius:3px}
code.aid{font-family:var(--mono);font-size:10.5px;color:var(--muted)}
li.as-li{font-size:12.5px;margin:3px 0;line-height:1.5}
li.as-li.st-fail{color:var(--fail)}li.as-li.st-pass .ac{color:var(--muted)}
li.step{font-size:11.5px;color:var(--faint);margin:2px 0}
.concl{font-size:12.5px;font-weight:600;margin:2px 0 6px 18px;padding:4px 10px;border-left:3px solid var(--pass);background:var(--line2);border-radius:0 6px 6px 0}
.evs{margin-top:2px}
code.ev.mach{color:var(--mixed)}
code.ev.miss{color:var(--fail);text-decoration:line-through}
.probe{border:1px solid var(--line2);border-radius:8px;margin:6px 0;overflow:hidden}
.probe .pk{font-family:var(--mono);font-size:10.5px;color:var(--muted);background:var(--line2);padding:5px 9px}
.probe table.rt{margin:0}
b.ok{color:var(--pass)}b.bad{color:var(--fail)}
table.rt tr.st-fail td:first-child{color:var(--fail)}table.rt tr.st-pass td:first-child{color:var(--pass)}
.as{font-weight:520}.ac{color:var(--muted);font-size:12px;margin-top:3px;white-space:pre-wrap}
.find{display:inline-block;margin-top:4px;font-size:10.5px;font-family:var(--mono);color:var(--fail);background:var(--fail-bg);padding:1px 6px;border-radius:4px}
code.ev{display:inline-block;font-family:var(--mono);font-size:10.5px;color:var(--muted);background:var(--line2);padding:1px 5px;border-radius:4px;margin:1px 2px 1px 0;word-break:break-all}
code.ev.shot{color:var(--pass)}
h5{font-size:11.5px;color:var(--faint);margin:12px 0 2px;font-weight:650;letter-spacing:.03em}
h4{font-size:12px;color:var(--muted);margin:14px 0 2px}
.gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:8px;margin-top:6px}
.gcell{margin:0;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--bg)}
.gcell img{width:100%;height:78px;object-fit:cover;display:block;cursor:zoom-in}
.gcell figcaption{font-size:10px;color:var(--faint);padding:3px 5px;border-top:1px solid var(--line2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.evgrid{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin-top:8px}@media(max-width:760px){.evgrid{grid-template-columns:1fr}}
.evc{border:1px solid var(--line2);border-radius:8px;overflow:hidden;min-width:0}
.evk{font-size:10.5px;color:var(--muted);font-weight:620;padding:6px 9px;background:var(--line2)}
.evc pre{margin:0;padding:9px;font-family:var(--mono);font-size:11px;line-height:1.5;overflow:auto;max-height:260px;white-space:pre}
.wild{background:var(--fail-bg);color:var(--fail);padding:8px 14px;font-size:12px}
#lb{position:fixed;inset:0;background:rgba(0,0,0,.92);display:none;align-items:center;justify-content:center;z-index:80}
#lb img{max-width:92%;max-height:88%}#lb .x{position:absolute;top:8px;right:18px;color:#ccc;font-size:30px;cursor:pointer;z-index:2}
#lb .txt{display:none;background:var(--panel);color:var(--ink);width:88%;max-height:86%;border-radius:10px;overflow:auto;padding:0}
#lb .txt h6{margin:0;padding:10px 14px;font-size:12px;font-family:var(--mono);background:var(--line2);position:sticky;top:0}
#lb .txt pre{margin:0;padding:12px 14px;font-family:var(--mono);font-size:11.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word}
code.ev.open{cursor:pointer;text-decoration:underline dotted}code.ev.open:hover{color:var(--ink);background:var(--line)}
.d.st-soft,.eb-meter i.st-soft{background:var(--mixed)}.eb-st.st-soft{color:var(--mixed)}
.ub-list{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:baseline;font-size:12px}
.ub-item{display:inline-flex;align-items:baseline;gap:5px;flex-wrap:wrap}
.ub{display:inline-block;padding:1px 6px;border-radius:99px;font-size:11px;font-weight:600;text-decoration:none;white-space:nowrap}
.ub-ok{background:var(--pass-bg);color:var(--pass)}.ub-warn{background:var(--mixed-bg);color:var(--mixed)}.ub-bad{background:var(--fail-bg);color:var(--fail)}
a.ub:hover{text-decoration:underline}
.ub-ul{margin:6px 0 0;padding-left:18px;display:flex;flex-direction:column;gap:6px;font-size:12.5px}
`;

// ⌘K 跳转：需求、轮次、用例都能直接搜到，不用在侧栏里一层层找（只列有面板的）
const PALETTE = [
  ...DEMAND_NAV.map(({ did, dr }) => ({ k: did, t: (dr ? dr.demand.title : PLANS.find(p => p.demand === did)?.title) || did, s: '需求 ' + did })),
  ...(pendingFindings.length ? [{ k: 'decide', t: '等你定的 finding', s: readyFindings.length + ' 条' }] : []),
  ...demandRounds.flatMap(dr => dr.rf.rounds.map(rd => ({ k: `round:${dr.did}:${rd.id}`, t: `${dr.did} 第 ${rd.seq} 轮`, s: '轮次' }))),
  ...cases.map(c => ({ k: `case:${c.case}`, t: c.title || c.case, s: '用例 ' + c.case })),
  { k: 'allcases', t: '全部用例', s: '资产' }, { k: 'ops', t: '操作集', s: '资产' },
].filter(x => PANELS.has(x.k));
const PAL_JS = `<script>(function(){const P=AK_PAL;
const pal=document.getElementById('pal');if(!pal)return;const inp=pal.querySelector('input'),ul=pal.querySelector('ul');let hits=[],ix=0;
const e_=x=>String(x).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function render(){const ws=inp.value.trim().toLowerCase().split(' ').filter(Boolean);
 hits=P.filter(x=>{const h=(x.t+' '+x.s+' '+x.k).toLowerCase();return ws.every(w=>h.includes(w));}).slice(0,60);
 ix=Math.min(ix,Math.max(0,hits.length-1));
 ul.innerHTML=hits.map((x,i)=>'<li class="'+(i===ix?'on':'')+'" data-k="'+e_(x.k)+'"><b>'+e_(x.t)+'</b><small>'+e_(x.s)+'</small></li>').join('')||'<li class="none">没有匹配的</li>';
 const on=ul.querySelector('li.on');if(on)on.scrollIntoView({block:'nearest'});}
function open(){pal.hidden=false;inp.value='';ix=0;render();inp.focus();}
function close(){pal.hidden=true;}
function go(k){close();if(pans.some(p=>p.dataset.k===k)){sel(k);window.scrollTo(0,0);}}
document.getElementById('kbtn').addEventListener('click',open);
document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();pal.hidden?open():close();}
 else if(e.key==='/'&&pal.hidden&&!/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)&&!document.activeElement.isContentEditable){e.preventDefault();open();}});
inp.addEventListener('input',()=>{ix=0;render();});
inp.addEventListener('keydown',e=>{if(e.key==='ArrowDown'){ix=Math.min(ix+1,hits.length-1);render();e.preventDefault();}
 else if(e.key==='ArrowUp'){ix=Math.max(ix-1,0);render();e.preventDefault();}
 else if(e.key==='Enter'&&hits[ix])go(hits[ix].k);else if(e.key==='Escape')close();});
ul.addEventListener('click',e=>{const li=e.target.closest('li[data-k]');if(li)go(li.dataset.k);});
pal.addEventListener('click',e=>{if(e.target===pal)close();});})();<\/script>`;

const d = new Date(); const pad = n => String(n).padStart(2, '0');
const now = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

const HTML = `<title>${esc(DASH.tabTitle || DASH.title || 'acceptkit 看板')}</title><style>${STYLE}${DESIGN}</style>
<div class="top"><button id="backbtn" class="backbtn" hidden title="回到上一个页面">← 返回</button><h2><a class="home" href="#run=demands">${esc(DASH.title || ((PROJ.config.name || 'acceptkit') + ' · 验收看板'))}</a></h2><nav id="crumb" hidden></nav><small>生成 ${esc(now)}</small><div id="devboard"></div><button id="kbtn" class="kbtn" title="按 ⌘K 或 / 也能打开">搜索需求 / 用例 / 轮次 <kbd>⌘K</kbd></button></div>
<div class="wrap"><div class="side">${nav}</div><div class="main">${panels}</div></div>
<div id="pal" hidden><div class="pal-box"><input placeholder="输入需求号、用例名、标题里的字…（↑↓ 选，回车打开）" autocomplete="off"><ul></ul></div></div>
<div id="lb"><span class="x">×</span><img/><div class="txt"><h6></h6><pre></pre></div></div>
<script>
const AK_PAL=${JSON.stringify(PALETTE).replace(/</g, '\\u003c')};
const navs=[...document.querySelectorAll('.nav')],pans=[...document.querySelectorAll('.panel')];
const DEMAND_KEYS=${JSON.stringify(DEMAND_NAV.map(x => x.did)).replace(/</g, '\\u003c')};
// 选中态既写进本页 hash(#run=<demandId>), 也上报父页 —— 宿主页把它落到 ?run= 上,
// 于是切 tab 回来 / 分享链接都能落回同一条需求。key 用 demand.id, 不用下标。
// 浏览栈（点了名称跳过去之后必须能返回）：每次切面板记下来处，顶栏「← 返回」与浏览器后退都能回去
let curK=null;const backStack=[];const backBtn=document.getElementById('backbtn');
function syncBack(){if(backBtn)backBtn.hidden=!backStack.length;}
function sel(k,fromBack){if(curK&&curK!==k&&!fromBack){backStack.push(curK);if(backStack.length>50)backStack.shift();try{history.pushState({k},'','#run='+encodeURIComponent(k))}catch(e){}}
 curK=k;syncBack();
 // 侧栏要能一眼看出现在在看哪个：选中的按钮看得见就高亮它；是隐藏的单次执行（链接直达）就高亮它所属的需求。都滚到看得见的地方
 const hit=navs.find(n=>n.dataset.k===k&&!n.dataset.did);const on=hit||(/^case:/.test(k)?navs.find(n=>n.dataset.k==='allcases'):null)||(DEMAND_KEYS.includes(k)||/^round:/.test(k)||navs.some(n=>n.dataset.k===k)?navs.find(n=>n.dataset.k==='demands'):null);
 navs.forEach(n=>n.classList.toggle('on',n===on));
 // 两种页面：标签本身（需求列表、等你定、用例清单…）是列表页，带全局导航和状态；其余是详情页，顶栏只有面包屑，全屏给内容
 const detail=!hit;document.body.classList.toggle('is-detail',detail);
 const cr=document.getElementById('crumb');if(cr){cr.hidden=!detail;if(detail){const it=AK_PAL.find(x=>x.k===k);const m=/^round:(.+):[^:]+$/.exec(k);
  const par=m?AK_PAL.find(x=>x.k===m[1]):null;const ex=(s)=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  cr.innerHTML=(on?'<a href="#run='+encodeURIComponent(on.dataset.k)+'">'+ex(on.querySelector('b').textContent)+'</a><i>/</i>':'')
   +(par?'<a href="#run='+encodeURIComponent(par.k)+'">'+ex(par.s.replace(/^需求 /,''))+'</a><i>/</i>':'')
   +'<span>'+ex(it?it.t:k)+'</span>';}}
 const grp=on?(on.closest('details.dgrp')||(on.dataset.did&&document.querySelector('details.dgrp[data-did="'+CSS.escape(on.dataset.did)+'"]'))):null;
 document.querySelectorAll('details.dgrp').forEach(g=>g.classList.toggle('cur',g===grp));
 if(grp){grp.open=true;document.querySelectorAll('details.dgrp').forEach(g=>{if(g!==grp)g.open=false;});}
 const vis=on&&on.offsetParent?on:(grp?grp.querySelector('summary'):null);
 if(vis&&!fromBack)try{vis.scrollIntoView({block:'nearest'})}catch(e){}
 pans.forEach(p=>p.hidden=p.dataset.k!==k);
 const cur=pans.find(p=>p.dataset.k===k);if(cur&&cur.dataset.lazy!==undefined)loadPanel(cur);else if(cur)setTimeout(()=>afterPanel(cur),0);
 if(!fromBack&&!location.hash.endsWith(encodeURIComponent(k)))try{history.replaceState({k},'','#run='+encodeURIComponent(k))}catch(e){location.hash='run='+encodeURIComponent(k)}
 try{localStorage.setItem(${JSON.stringify(HOST_MSG + ':last:' + ROOT.split('/').pop())},k)}catch(e){}
 try{parent.postMessage({type:'${HOST_MSG}-run',run:k},'*')}catch(e){}}
function notFound(k){let d=document.getElementById('notfound');if(!d){d=document.createElement('div');d.id='notfound';d.className='warnline';d.style.cssText='margin:8px 16px;padding:8px 12px;border:1px solid currentColor;border-radius:8px;font-weight:600';document.body.prepend(d);}d.textContent='找不到「'+k+'」：这个项目里没有这个需求 / 用例 / 运行（链接请用 acceptkit link 生成）。下面显示的是别的内容。';}
window.addEventListener('hashchange',()=>{const m=/run=([^&]+)/.exec(location.hash);if(!m)return;const k=decodeURIComponent(m[1]);if(!pans.some(p=>p.dataset.k===k)){notFound(k);return;}const nf=document.getElementById('notfound');if(nf)nf.remove();if(k!==curK){sel(k);window.scrollTo(0,0);}});
function goBack(){const k=backStack.pop();if(k){sel(k,true);window.scrollTo(0,0);}syncBack();}
if(backBtn)backBtn.onclick=goBack;
window.addEventListener('popstate',()=>{if(backStack.length)goBack();});
navs.forEach(n=>n.onclick=()=>sel(n.dataset.k));
// 点需求那一行 = 看这条需求（最新一轮）。只折叠/展开轮次列表的话，第一条需求默认是展开的，
// 一点反而把它收起来，右侧什么都不变 —— 像是点了没反应。正在看这条需求时再点，才是收起。
document.querySelectorAll('details.dgrp>summary').forEach(s=>s.addEventListener('click',e=>{
 if(e.target.closest('.dg-tw'))return;   // 箭头：原生折叠，不切面板
 const g=s.parentElement,mine=curK&&[...g.querySelectorAll('.nav')].some(n=>n.dataset.k===curK);
 if(g.open&&mine)return;e.preventDefault();g.open=true;sel(g.dataset.latest);window.scrollTo(0,0);}));
// 清单 → 详情：详情面板没有对应的侧栏按钮，所以 sel 之后侧栏保持「用例集合」高亮
document.addEventListener('click',e=>{const a=e.target.closest('.caselink,.opref[href^="#run="]');if(!a)return;
 const m=/run=(.+)$/.exec(a.getAttribute('href')||'');if(!m)return;e.preventDefault();
 sel(decodeURIComponent(m[1]));window.scrollTo(0,0);});
// 评审单的用例引用 → 树上的那条用例：**展开 + 滚过去 + 高亮**。
// 两条教训写死在这里：
//  ① 跳过去看到一个关着的抽屉 = 这次点击没有任何可见结果（L7）；必须 open=true。
//  ② 绝不写 location.hash —— hash 是面板路由（run=<session>），写成 case-node-x
//     会让「复制链接 / 刷新」落到别的面板去（实测落到 allcases）。所以 preventDefault。
document.addEventListener('click',e=>{const b=e.target.closest('.eb-v');if(!b)return;const eb=b.closest('.eb');eb.querySelectorAll('.eb-v').forEach(x=>x.classList.toggle('on',x===b));const cfg=eb.querySelector('.eb-cfg');if(cfg)cfg.hidden=b.dataset.v!=='cfg';eb.querySelector('.eb-tree').hidden=b.dataset.v!=='tree';eb.querySelector('.eb-table').hidden=b.dataset.v!=='table';});
function ebFilter(eb){const q=(eb.querySelector('.eb-q').value||'').toLowerCase().trim(),f=eb.querySelector('.eb-f').value;eb.querySelectorAll('.eb-row').forEach(r=>{r.hidden=(f&&r.dataset.st!==f)||(q&&!r.dataset.q.includes(q));});eb.querySelectorAll('.eb-case').forEach(c=>{c.hidden=(f&&!c.dataset.st.split(' ').includes(f))||(q&&!c.dataset.q.includes(q));});eb.querySelectorAll('.eb-sf').forEach(sf=>{sf.hidden=![...sf.querySelectorAll('.eb-case')].some(c=>!c.hidden);});}
document.addEventListener('click',e=>{const a=e.target.closest('a.hs-jump[data-audit]');if(!a)return;e.preventDefault();const el=document.getElementById(a.dataset.audit);if(!el)return;el.open=true;el.scrollIntoView({behavior:'smooth',block:'start'});});
document.addEventListener('input',e=>{const eb=e.target.closest('.eb');if(eb&&e.target.matches('.eb-q,.eb-f'))ebFilter(eb);});
document.addEventListener('change',e=>{const eb=e.target.closest('.eb');if(eb&&e.target.matches('.eb-f'))ebFilter(eb);});
document.addEventListener('click',e=>{const a=e.target.closest('a.cchip');if(!a)return;
 e.preventDefault();
 const el=document.querySelector(a.getAttribute('href'));if(!el)return;
 let n=el;while(n){if(n.tagName==='DETAILS')n.open=true;n=n.parentElement;}   // 连同祖先分组一起展开
 el.scrollIntoView({behavior:'smooth',block:'start'});
 el.style.transition='box-shadow .2s';el.style.boxShadow='0 0 0 2px var(--pass)';
 setTimeout(()=>{el.style.boxShadow=''},1600);});
// 用例里的操作引用：切到「操作集」面板并滚到对应条目（像 wiki 的关键词跳转）
document.addEventListener('click',e=>{const a=e.target.closest('.opref');if(!a)return;
 e.preventDefault();sel('ops');
 const el=document.getElementById('op-'+a.dataset.op);
 if(el){el.scrollIntoView({behavior:'smooth',block:'center'});
   el.style.transition='box-shadow .2s';el.style.boxShadow='0 0 0 2px var(--pass)';
   setTimeout(()=>{el.style.boxShadow=''},1600);}});
// 展开态持久化：看板是「每次开页现跑生成器」，不记住 = 每次回来都要把刚才点开的重点一遍。
// 只存已展开的 id（白名单），所以新增用例默认仍是折叠的。
(function(){const K='${HOST_MSG}:open-trees';
 const read=()=>{try{return new Set(JSON.parse(sessionStorage.getItem(K)||'[]'))}catch(e){return new Set()}};
 const save=st=>{try{sessionStorage.setItem(K,JSON.stringify([...st]))}catch(e){}};
 window.__restoreOpen=root=>{const st=read();root.querySelectorAll('details.ctree[id]').forEach(d=>{if(st.has(d.id))d.open=true;});root.querySelectorAll('details.rvchip').forEach(d=>{if(!d.dataset.rvb){d.dataset.rvb='1';d.addEventListener('click',e=>e.stopPropagation());}});};
 window.__restoreOpen(document);
 document.addEventListener('toggle',e=>{const d=e.target;
   if(!(d instanceof HTMLDetailsElement)||!d.id||!d.classList.contains('ctree'))return;
   const cur=read();d.open?cur.add(d.id):cur.delete(d.id);save(cur);},true);
 // 每个面板都有一条 treebar，所以只能按 class 做事件委托；早先用 id 选择器，
 // 而 72 个面板里 id 重复，getElementById 永远返回第一个（还在别的面板里）⇒ 按钮点了没反应。
 document.addEventListener('click',e=>{const b=e.target.closest('.treebar button');if(!b)return;
   const act=b.dataset.act;const pan=b.closest('.panel');if(!pan)return;
   const ds=[...pan.querySelectorAll('details.ctree[id]')];
   // 用 classList 不用正则：这段 JS 写在 JS 模板字符串里，反斜杠 b 会被当成退格转义吃掉，
   // 输出成 /<0x08>st-.../ —— 永远匹配不上，而且 grep 看上去完全正常（实测踩到）。
   // 同理：这段注释里一个反引号都不能有，否则直接把外层模板字符串断掉（也实测踩到两次）。
   const BAD=['st-fail','st-blocked','st-gap','st-todo'];
   const pick=act==='all'?ds:act==='none'?[]:ds.filter(d=>BAD.some(c=>d.classList.contains(c)));
   ds.forEach(d=>{const want=pick.includes(d);if(d.open!==want)d.open=want;});});
})();
// 裁定页的条目链接 #run=decide&d=<D>&f=<Fxx>：切到裁定页，等懒加载完成后按 demand+finding 精确展开并滚过去
let pendingFocus=null;
function focusFinding(id,did){const p=document.querySelector('section.panel[data-k="decide"]');if(!p)return;
 if(p.dataset.lazy!==undefined){pendingFocus={id,did};return;}
 const selq=did?'details.dz[data-d="'+CSS.escape(did)+'"][data-f="'+CSS.escape(id)+'"]':'details.dz[data-f="'+CSS.escape(id)+'"]';
 const d=p.querySelector(selq)||p.querySelector('details.dz[data-f="'+CSS.escape(id)+'"]');if(!d)return;
 pendingFocus=null;d.open=true;d.scrollIntoView({block:'center'});d.classList.add('flash');setTimeout(()=>d.classList.remove('flash'),1600);}
// 任何位置的「去裁定」都认（以前只认顶栏那条，轮次面板「等你」框里的同一个链接点了只改地址栏、页面不动）
document.addEventListener('click',e=>{const a=e.target.closest('a[href^="#run=decide"]');if(!a)return;e.preventDefault();
 const href=a.getAttribute('href')||'',f=/[&]f=([^&]+)/.exec(href),dd=/[&]d=([^&]+)/.exec(href);sel('decide');if(f)focusFinding(decodeURIComponent(f[1]),dd?decodeURIComponent(dd[1]):'');else window.scrollTo(0,0);});
(function(){const h=location.hash==='#decide'?'#run=decide':(location.hash||'');const m=/run=([^&]+)/.exec(h);let want=m?decodeURIComponent(m[1]):'';
 const ff=/[&]f=([^&]+)/.exec(h),dd=/[&]d=([^&]+)/.exec(h);if(ff)setTimeout(()=>focusFinding(decodeURIComponent(ff[1]),dd?decodeURIComponent(dd[1]):''),0);
 const RUN2K=${JSON.stringify(RUN2K).replace(/</g, '\\u003c')};
 const has=k=>k&&pans.some(p=>p.dataset.k===k);
 if(!want)try{want=localStorage.getItem(${JSON.stringify(HOST_MSG + ':last:' + ROOT.split('/').pop())})||''}catch(e){}
 const known=has(want)||has(RUN2K[want]);if(!has(want)&&has(RUN2K[want]))want=RUN2K[want];
 // 没指定就落到最近活跃的那个需求的需求页
 const firstD=document.querySelector('details.dgrp');
 // 链接点名了一个不存在的需求 / 用例 / 运行：明说找不到，不静默落到别的需求上（实测用户以为整个结果都错了）
 if(m&&!known)notFound(decodeURIComponent(m[1]));
 sel(known?want:(firstD?firstD.dataset.latest:(has('demands')?'demands':(navs[0]&&navs[0].dataset.k))));})();
// 在页面上直接裁定：POST 给管理页面，由它调 acceptkit plan decide 写回那一条（原话照抄）。
// 裁定人由管理页面填（这台电脑的主人，project.mjs ownerIdentity）；原话是 owner 自己选 / 写的，页面不替他写。
(function(){const URL_=${JSON.stringify(DECIDE_URL)};if(!URL_)return;
 document.addEventListener('click',async e=>{const b=e.target.closest('.dz-ok,.dz-back');if(!b)return;
  const back=b.classList.contains('dz-back');
  const d=b.closest('details.dz'),msg=d.querySelector('.dz-msg'),note=d.querySelector('textarea').value.trim();
  const pick=d.querySelector('.dz-opt input:checked');
  // 选了选项：原话 =「选 A：<选项原文>」+ 补充；没选只写了字也行（不在选项里的决定）
  const q=back?note:(pick?('选 '+pick.value+'：'+pick.dataset.label+(note?'。'+note:'')):note);
  if(!q){msg.textContent=back?'写一句哪里看不懂，执行者照这句重写':'选一个选项，或写下你的决定';d.querySelector('textarea').focus();return;}
  if(!confirm('将以 '+${JSON.stringify(OWNER)}+' 的身份记录：'+q))return;
  b.disabled=true;msg.textContent='写入中…';
  try{const r=await fetch(URL_,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:back?'bounce':'decide',demand:d.dataset.d,finding:d.dataset.f,quote:q})});
   const j=await r.json();if(!r.ok)throw new Error(j.error||r.status);
   const same='details.dz[data-d="'+CSS.escape(d.dataset.d)+'"][data-f="'+CSS.escape(d.dataset.f)+'"]';
   document.querySelectorAll(same).forEach(x=>{if(x.classList.contains('dz-done'))return;x.classList.add('dz-done');x.open=false;const dot=x.querySelector('summary .dot');if(dot)dot.className='dot pass';x.querySelector('summary').insertAdjacentHTML('beforeend',back?'<span class="bs self">已退回重写</span>':'<span class="bs ok">已定</span>');});
   const left=new Set([...document.querySelectorAll('details.dz[data-f]:not(.dz-done)')].map(x=>x.dataset.d+':'+x.dataset.f)).size;
   document.querySelectorAll('.needyou .ny-go b, [data-k=decide] .bs.bad').forEach(x=>{x.textContent=x.tagName==='B'?'等你定 '+left+' 条':String(left)});
  }catch(err){msg.classList.add('err');msg.textContent='没写进去：'+err.message;b.disabled=false;}});})();
const lb=document.getElementById('lb');
document.addEventListener('click',e=>{
 // 复制链接: 嵌在别的页面里时父页知道真实地址, 由它拼链接并写剪贴板；单独打开（acceptkit serve）时自己拼。
 if(e.target.classList.contains('copylink')){
   if(parent===window){var u=location.origin+location.pathname+location.search+'#run='+encodeURIComponent(e.target.dataset.k),b=e.target;
     var done=function(){b.textContent='✓ 已复制';b.classList.add('done');setTimeout(function(){b.textContent='复制链接';b.classList.remove('done')},1600)};
     if(navigator.clipboard)navigator.clipboard.writeText(u).then(done,function(){prompt('复制这个链接',u)});else prompt('复制这个链接',u);}
   else{try{parent.postMessage({type:'${HOST_MSG}-copy',run:e.target.dataset.k},'*')}catch(x){}}}
 else if(e.target.matches('.gcell img')){lb.querySelector('img').src=e.target.src;
   lb.querySelector('img').style.display='';lb.querySelector('.txt').style.display='none';lb.style.display='flex';}
 else if(e.target.matches('code.ev.shot.open')){lb.querySelector('img').src=e.target.dataset.img;
   lb.querySelector('img').style.display='';lb.querySelector('.txt').style.display='none';lb.style.display='flex';}
 else if(e.target.matches('code.ev.open')){
   var d=EV()[e.target.dataset.ev];if(!d)return;
   lb.querySelector('img').style.display='none';
   var t=lb.querySelector('.txt');t.style.display='block';
   var show=function(x){t.querySelector('h6').textContent=d.name+(x.truncated?'  （内容过大，只显示前 400KB）':'');t.querySelector('pre').textContent=x.text;};
   if(d.src){show({text:'加载中…'});fetch(d.src).then(function(r){return r.json()}).then(show,function(){show({text:'（取不到这份证据）'})});}else show(d);
   lb.style.display='flex';}
 else if(e.target===lb||e.target.matches('#lb .x')){lb.style.display='none';}});
// 证据表放在页面最后、第一次点开时才解析：面板和导航先能用，不等它
// 管理页面出的看板只带面板的空壳（data-lazy），第一次切到时才取内容和它用到的那部分证据表（server.mjs splitPanels）；
// 本地文件打开的看板面板全在页面里，不走这里。
function loadPanel(p){delete p.dataset.lazy;p.innerHTML='<div class="meta">加载中…</div>';
 fetch('panel?k='+encodeURIComponent(p.dataset.k)).then(function(r){if(!r.ok)throw new Error(r.status);return r.json()}).then(function(j){
  p.innerHTML=j.html;Object.assign(EV(),j.ev||{});if(window.__restoreOpen)window.__restoreOpen(p);afterPanel(p);if(p.dataset.k==='decide'&&pendingFocus)focusFinding(pendingFocus.id,pendingFocus.did);},
 function(e){p.dataset.lazy='';p.innerHTML='<div class="meta">没取到这一页（'+e.message+'），刷新再试</div>';});}
// 按需取：管理页面起的看板向服务要（panel?k=…）；本地文件打开的看板内容都在页面里，从隐藏面板里拿
const SERVED=!!document.querySelector('meta[name=ak-gen]');
function fetchFrag(k){return fetch('panel?k='+encodeURIComponent(k)).then(function(r){if(!r.ok)throw new Error(r.status);return r.json()}).then(function(j){Object.assign(EV(),j.ev||{});return j.html;});}
function roundHtml(k){if(SERVED)return fetchFrag(k);const s=pans.find(p=>p.dataset.k===k);return Promise.resolve(s?s.innerHTML:'<div class="dim">这一轮没有内容</div>');}
// 需求页里切轮次：只有点中的那一轮取完整详情
function showRound(btn){const sw=btn.closest('.rswitch'),body=sw.querySelector('.rbody'),k=btn.dataset.rk;
 sw.querySelectorAll('.rtab').forEach(b=>b.classList.toggle('on',b===btn));body.dataset.rk=k;body.innerHTML='<div class="meta">加载中…</div>';
 roundHtml(k).then(function(h){if(body.dataset.rk!==k)return;body.innerHTML=h;if(window.__restoreOpen)window.__restoreOpen(body);},function(e){body.innerHTML='<div class="meta">没取到这一轮（'+e.message+'），再点一次</div>';});}
document.addEventListener('click',e=>{const b=e.target.closest('.rtab');if(b){e.preventDefault();showRound(b);}});
// 点开才取的大块（按改动面看用例）
document.addEventListener('toggle',e=>{const d=e.target;if(!d.matches||!d.matches('details.lazyfrag')||!d.open)return;const body=d.querySelector('.fragbody');if(!SERVED||body.dataset.done)return;
 body.dataset.done='1';body.innerHTML='<div class="meta">加载中…</div>';fetchFrag(d.dataset.fk).then(function(h){body.innerHTML=h;if(window.__restoreOpen)window.__restoreOpen(body);},function(e){delete body.dataset.done;body.innerHTML='<div class="meta">没取到（'+e.message+'），收起再点开试试</div>';});},true);
// 面板出现以后：需求页默认取最新一轮；需求列表逐行补「等你 N 件」（一次只取一行：看板进程一次只算一件，别把你点的那一页挤在后面）
let todoQ=Promise.resolve();
function afterPanel(p){p.querySelectorAll('details.lazyfrag.auto').forEach(d=>{if(!d.open)d.open=true;});const t=p.querySelector('.rswitch .rtab');const body=p.querySelector('.rswitch .rbody');if(t&&body&&!body.dataset.rk)showRound(t);
 if(SERVED)p.querySelectorAll('.dl-todo:not([data-done])').forEach(el=>{el.dataset.done='1';todoQ=todoQ.then(()=>fetchFrag('todo:'+el.dataset.did).then(h=>{el.innerHTML=h;},()=>{}));});}
// 「等你」里直接批评审单：POST 给管理页面，由它调 acceptkit plan approve（名字和原话是 owner 自己填的，页面不替任何人签）
document.addEventListener('submit',e=>{if(e.target.closest('form.ap'))e.preventDefault();});
document.addEventListener('click',async e=>{const btn=e.target.closest('form.ap button[data-a]');if(!btn)return;e.preventDefault();const f=btn.closest('form.ap');
 const msg=f.querySelector('.ap-msg'),note=f.note.value.trim(),act=btn.dataset.a;
 if(act==='return'&&!note){msg.textContent='退回要写一句：为什么、要怎么改';f.note.focus();return;}
 // 一点就以主人身份落库：先确认，让人看清会记下什么
 if(!confirm('将以 '+${JSON.stringify(OWNER)}+' 的身份记录：'+btn.textContent.trim()+(note?'。'+note:'')))return;
 const u=${JSON.stringify(DECIDE_URL)};
 // 批准要先过评审门槛，可能要几十秒：按钮先锁住、提示醒目，免得以为没点上又点一次（12-07 实测点了两次）
 const bs=[...f.querySelectorAll('button')];bs.forEach(x=>x.disabled=true);msg.className='ap-msg okmsg';msg.textContent='写入中…要核对用例，可能要半分钟，不用再点';
 try{const r=await fetch(u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:act,demand:f.dataset.d,note,button:btn.textContent.trim()})});
  const j=await r.json();if(j.held){msg.className='ap-msg okmsg';msg.textContent=j.error;f.querySelectorAll('button').forEach(x=>x.disabled=true);setTimeout(()=>location.reload(),3000);return;}if(!r.ok)throw new Error(j.error||r.status);msg.className='ap-msg okmsg';msg.textContent=act==='approve'?'已批准，执行者会开跑':'已退回，执行者会照你的意见改';setTimeout(()=>location.reload(),1500);}
 catch(err){bs.forEach(x=>x.disabled=false);msg.className='ap-msg err';msg.textContent='没写进去：'+err.message}});
document.addEventListener('click',e=>{const b=e.target.closest('button.ln-all');if(!b)return;e.preventDefault();const box=b.closest('.lanes');const ds=[...box.querySelectorAll('details.ln')];const open=!ds.every(d=>d.open);ds.forEach(d=>d.open=open);b.textContent=open?'全部收起':'全部展开';});
// 本机设备一条：管理页面现取（device-board.mjs），本地文件打开的看板取不到就不显示
(function(){const el=document.getElementById('devboard');if(!el||!document.querySelector('meta[name=ak-gen]'))return;
 const load=()=>fetch('devices',{cache:'no-store'}).then(r=>r.ok?r.text():'').then(h=>{if(!h)return;const open=el.querySelector('details')?.open;el.innerHTML=h;const d=el.querySelector('details');if(d)d.open=open===undefined?false:open;}).catch(()=>{});
 load();setInterval(load,15000);})();
// 「等你」里直接答阻塞：POST 给管理页面，由它调 acceptkit blockers --ack（身份由服务填，原话是你写的）
document.addEventListener('submit',async e=>{const f=e.target.closest('form.ak');if(!f)return;e.preventDefault();
 const msg=f.querySelector('.ap-msg'),pk=f.querySelector('input[name=pick]:checked'),extra=f.note.value.trim();
 const note=pk?('选 '+pk.value+(extra?'。'+extra:'')):extra;if(!note){msg.textContent='选一个，或写下你的答复';f.note.focus();return;}
 if(!confirm('将以 '+${JSON.stringify(OWNER)}+' 的身份记下答复：'+note))return;
 msg.textContent='写入中…';
 try{const r=await fetch(${JSON.stringify(DECIDE_URL)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'ack',demand:f.dataset.d,blockers:f.dataset.b.split(','),note})});
  const j=await r.json();if(!r.ok)throw new Error(j.error||r.status);
  const li=f.closest('li'),blk=f.closest('details.dz-blk');const done=document.createElement('div');done.className='ask-done';done.textContent='✓ 已答：'+note+'。执行者会照你的话重测，这一条刷新后从「等你」里移走';
  f.replaceWith(done);if(blk){blk.classList.add('dz-done');blk.querySelector('summary')?.insertAdjacentHTML('beforeend','<span class="bs ok">已答</span>');}
  if(li){li.classList.add('answered');li.querySelectorAll(':scope > .dim').forEach(x=>x.hidden=true);}}
 catch(err){msg.classList.add('err');msg.textContent='没写进去：'+err.message}});
// 「等你」里卡片自带答法的（提问、测法建议、跑不了的用例）：只回传答的是哪件、选了第几个、写了什么，命令由服务端从卡片里取
document.addEventListener('submit',async e=>{const f=e.target.closest('form.aw');if(!f)return;e.preventDefault();
 const msg=f.querySelector('.ap-msg'),pk=f.querySelector('input[name=pick]:checked'),note=f.note.value.trim();
 if(!pk&&f.dataset.pick==='required'){msg.classList.add('err');msg.textContent='先选一项';return;}
 if(!pk&&!note){msg.classList.add('err');msg.textContent='选一项，或写下你的答复';f.note.focus();return;}
 const said=(pk?pk.closest('label').querySelector('b').textContent:'')+(note?(pk?'：':'')+note:'');
 if(!confirm('将以 '+${JSON.stringify(OWNER)}+' 的身份记下：'+said))return;
 msg.classList.remove('err');msg.textContent='写入中…';
 try{const r=await fetch(${JSON.stringify(DECIDE_URL)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'answer',demand:f.dataset.d,key:f.dataset.k,choice:pk?pk.value:null,note})});
  const j=await r.json();
  if(j.held){msg.classList.add('err');msg.textContent=j.error;f.querySelector('button').disabled=true;setTimeout(()=>location.reload(),3000);return;}
  if(!r.ok)throw new Error(j.error||r.status);
  const done=document.createElement('div');done.className='ap-msg okmsg';done.textContent='已记下：'+said+'。执行者会照这个接着做';
  f.replaceWith(done);f.closest('details')?.classList.add('dz-done');}
 catch(err){msg.classList.add('err');msg.textContent='没写进去：'+err.message}});
// 停摆需求页上的归档 / 标记已接替操作
document.addEventListener('click',async e=>{const b=e.target.closest('button.dm-close');if(!b)return;e.preventDefault();
 const d=b.dataset.d,st=b.dataset.st,sup=b.dataset.sup||'';
 const tip=st==='superseded'?'确认将 '+d+' 标记为「已由 '+sup+' 接替」并归档？':'确认取消并归档 '+d+'？';
 if(!confirm(tip))return;
 const box=b.closest('.rule'),msg=box?.querySelector('.dm-msg');
 b.disabled=true;if(msg)msg.textContent=' 提交中…';
 try{const r=await fetch(${JSON.stringify(DECIDE_URL)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'close-demand',demand:d,status:st,superseded_by:sup||undefined})});
  const j=await r.json();if(!r.ok)throw new Error(j.error||r.status);
  if(msg)msg.textContent=' ✓ 已归档，正在刷新…';setTimeout(()=>location.reload(),600);}
 catch(err){b.disabled=false;if(msg)msg.textContent=' 失败：'+err.message;}});
// 「等你」和进度条上的筛选：只看这一类用例（再点「看全部」恢复）
document.addEventListener('click',e=>{const b=e.target.closest('button.flt');if(!b)return;const pan=b.closest('.panel');if(!pan)return;const f=b.dataset.f;
 pan.querySelectorAll('button.flt').forEach(x=>x.classList.toggle('on',x===b&&!!f));
 const rows=[...pan.querySelectorAll('details.rcase')];rows.forEach(d=>{d.hidden=!!f&&(f==='ask'?d.dataset.ask!=='1':f.startsWith('case:')?d.dataset.case!==f.slice(5):f.startsWith('o:')?d.dataset.o!==f.slice(2):d.dataset.stage!==f)});
 if(f.startsWith('case:')){const one=rows.find(d=>!d.hidden);if(one)one.open=true;}
 const first=rows.find(d=>!d.hidden);if(f&&first)first.scrollIntoView({behavior:'smooth',block:'center'});});
// 页面会过时：管理页面出的看板定时问一次「数据变了没」（/version），变了就在右上角说，点一下刷新；
// 后台正在重新生成也说一声。本地文件打开的看板取不到 /version，什么都不显示。
(function(){const m=document.querySelector('meta[name=ak-gen]');if(!m)return;const gen=Number(m.content);
 const chip=document.createElement('div');chip.className='fresh';chip.hidden=true;
 const topEl=document.querySelector('.top'),kbtn=document.getElementById('kbtn');
 if(topEl&&kbtn)topEl.insertBefore(chip,kbtn);else document.body.appendChild(chip);
 const hm=t=>new Date(t).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
 async function poll(){try{const j=await (await fetch('version',{cache:'no-store'})).json();
  if(j.gen>gen){chip.hidden=false;chip.innerHTML='数据有更新（'+hm(j.gen)+'），这页是 '+hm(gen)+' 的<a href="">刷新</a>';}
  else if(j.updating){chip.hidden=false;chip.textContent='数据有变化，正在重新生成…';}
  else chip.hidden=true;}catch(e){}}
 poll();setInterval(poll,15000);})();
function EV(){if(!window.__EV){try{window.__EV=JSON.parse(document.getElementById('evdata').textContent)}catch(x){window.__EV={}}}return window.__EV}
window.addEventListener('message',e=>{if(e.data&&e.data.type==='${HOST_MSG}-copied'){
 var b=document.querySelector('.panel:not([hidden]) .copylink');
 if(b){b.textContent='✓ 已复制';b.classList.add('done');setTimeout(function(){b.textContent='复制链接';b.classList.remove('done')},1600)}}});
</script>
${PAL_JS}
<script id="evdata" type="application/json">__EVDATA__</script>`;

// 证据内容随页面内联（点 chip 在浮层里看）。必须在最后拼：chip 渲染完才知道收了哪些文件。
// `</` 转义掉，否则证据里出现的字面量会提前闭合 <script> 标签，整页脚本当场断掉。
const evJson = JSON.stringify(Object.fromEntries(evStore)).replace(/<\//g, '\\u003c/');
// ⚠️ 必须用**函数式**替换：String.replace 的字符串替换值里 `$'` `$\`` `$&` `$$` 是特殊模式，
// 会被展开成"匹配前/后的内容"。证据原文（例如编码过的配置）里 `$` 和引号满地都是，
// 用字符串替换会把 JSON 拦腰打断 —— 表现是页面上证据 chip 点了没反应（JSON.parse 静默失败）。
if (WORKER) serveWorker();
else {
writeFileSync(OUT, HTML.replace('__EVDATA__', () => evJson));
process.stderr.write(`wrote ${OUT} (${execs.length} 执行 / ${cases.length} 用例集 / ${runs.length} run / 内联证据 ${evStore.size} 份)\n`);
// 溢出必须报出来：图改成 file:// 引用后，看板移动到别的机器就打不开那些图，
// 而页面上看不出区别 —— 不报的话这会表现为「有些证据图莫名空白」。
if (__spilled) process.stderr.write(`⚠️  内嵌预算 ${(INLINE_BUDGET/1e6).toFixed(0)}MB 用完，${__spilled} 张图改为 file:// 引用`
  + `（本机能看，拷走就看不到）。要全内嵌：ACCEPTKIT_INLINE_BUDGET=<字节数>；`
  + `更好的办法是配 ASSET_BASE 让宿主页代理取图。\n`);
}

// 常驻模式（server.mjs 起）：数据只读一次，按面板键渲染。面板正文 + 它引用到的证据表一起回，形状同 /panel 接口
function serveWorker() {
  if (!process.connected) process.exit(0);   // 读数据期间服务就退了：断开事件已经错过，不查会一直留着
  process.send({ type: 'ready', shell: HTML.replace('__EVDATA__', () => evJson) });
  process.on('message', m => {
    if (m?.type !== 'panel') return;
    try {
      const render = PANELS.get(String(m.k)) || FRAGS.get(String(m.k));
      if (!render) return process.send({ id: m.id, body: null });
      const html = render().replace(/^\s*<section\b[^>]*>/, '').replace(/<\/section>\s*$/, '');
      const ev = {};
      for (const x of html.matchAll(/data-ev="([^"]+)"/g)) if (evStore.has(x[1])) ev[x[1]] = evStore.get(x[1]);
      process.send({ id: m.id, body: JSON.stringify({ html, ev }) });
    } catch (e) { process.send({ id: m.id, error: String(e?.stack || e).split('\n').slice(0, 3).join(' ') }); }
  });
  process.on('disconnect', () => process.exit(0));   // 服务退了，这个进程别留着
}
