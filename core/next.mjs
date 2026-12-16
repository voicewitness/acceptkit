// next — 从磁盘上的记录推出一个需求还剩的每件事，按顺序列成卡片（docs/002-protocol.md 第二、三节）。
//
// 为什么由工具算：「做到哪了」不能靠执行者记 —— 会话一断、换一个 agent，记忆就没了；
// 每一轮从磁盘重新算，中断了从第 1 张卡片接着做。所以这里只读文件，不写（连轮次文件都不补建）。
//
// 顺序：attention → plan_draft → finding_unclear / blocker_own → round_stale
//       → 每个运行内 device_needed → step_todo → expect_todo → rejected → review_due → report_due
//       → run_needed → stalled
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { readJSONCached } from './json-cache.mjs';
import { isOwnerFinding } from './finding-quality.mjs';
import { join } from 'node:path';
import { surfacesOfCase, loadPlan, planCases, approvedCases, planDelta, checkPlan, readBlockers, returnedPending, caseEdits, caseFingerprints, inheritAnswers, planFingerprint } from './plan-gate.mjs';
import { loadDemands, isDemandActive } from './demand-registry.mjs';
import { worktreePeersOf } from './demand-identity.mjs';
import { loadOps, doableOn } from './ops.mjs';
import { loadRounds, repoSnapshot, demandRecords, resolveState, noShotHolders, shotInRound } from './rounds.mjs';
import { reviewItems, supersededStepKeys, isImage, appShotsIn, assertionGaps, nonUiRead, staticOnlyRun } from './evidence-gate.mjs';
import { hostOfCase } from './hosts.mjs';
import { findingProblems, blockerAskProblems } from './finding-quality.mjs';
import { normalizePlatforms, RUNTIME_PLATFORMS } from './platform.mjs';
import { readConfig } from './project.mjs';
import { claimWordsOf } from './claims.mjs';
import * as C from './cards.mjs';
import { preDue, formatContamination } from './pre-check.mjs';
import { caseEnvProfile, switchCost, currentDeviceEnv, planBatches } from './env-schedule.mjs';
import { setProjectJargon } from './jargon.mjs';
import { loadCache, journalOf } from './replay.mjs';
import { caseInputs } from './input-source.mjs';
import { loadConfigSets } from './configsets.mjs';
import { nonRealSteps, loadProposals } from './trigger-consult.mjs';
import { loadAsks } from './ask-gate.mjs';
import * as CR from './case-review.mjs';
import * as SCOPE from './scope.mjs';
import * as RK from './research-knowledge.mjs';
import { latestReviewItems, getMeta, setMeta } from './store/db.mjs';
import * as ANDROID from '../adapters/android/device.mjs';
import { smokeSpec, smokeState, smokeCaseId } from './smoke.mjs';

export const STALL_HOURS = 2;
// 和报告的节点证据闸同口径（engine.mjs isUINode）：只有 UI 载体的节点要过程截图，其余节点认机器证据
const UI_CARRIERS = new Set(['ui', 'app_ui', 'page']);
const DEVICE_PLATFORMS = new Set(['ios', 'android']);
const DONE = new Set(['pass', 'fail', 'na', 'skip']);

const readJSON = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
// 运行结果按 mtime 缓存：看板逐个需求算卡片，每次都扫全部运行（见 json-cache.mjs）
const readRun = readJSONCached;

// 文字里引着 owner 的原话：「owner MM-DD：…」「owner YYYY-MM-DD 说：…」「owner 原话：…」（例：「owner 1-2：先跳过这组」）。返回那一小段，没有就 null。
// 只认「owner + 日期/原话 + 冒号」这种引述，单提一句 owner（「归 owner 定」「问 owner」）不算答复
export function ownerQuoteIn(s) {
  const m = String(s || '').match(/owner\s*(?:\d{4}-)?\d{1,2}-\d{1,2}[^：:\n]{0,8}[：:]\s*[^；;\n]{2,80}|owner\s*原话\s*[：:]\s*[^；;\n]{2,80}/i);
  return m ? m[0].trim() : null;
}
function walk(nodes, cb, prefix = 'n') {
  (nodes || []).forEach((n, i) => { const id = `${prefix}${i + 1}`; cb(n, id); if (n.children) walk(n.children, cb, `${id}.`); });
}
function caseOf(root, ref) {
  for (const f of [join(root, ref || ''), join(root, 'cases', `${ref}.case.json`)])
    if (ref && existsSync(f) && f.endsWith('.json')) { const c = readJSON(f); if (c) return c; }
  return null;
}
// 运行目录里最新的修改时刻（result.json、截图、证据）—— 判「多久没动静」
function lastTouched(dir) {
  let t = 0;
  const scan = (d, depth) => {
    let ents = []; try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(d, e.name);
      if (e.isDirectory()) { if (depth < 2) scan(p, depth + 1); continue; }
      try { t = Math.max(t, statSync(p).mtimeMs); } catch { /* 刚被删 */ }
    }
  };
  scan(dir, 0);
  return t;
}

// 评审单的默认自检：结构 + 操作库。engine 调用时传 opts.planErrors，带上平台与用例质量检查（那些要加载项目扩展）。
function defaultPlanErrors(root, plan) {
  const ops = loadOps(root), idx = {};
  for (const [k, v] of Object.entries(ops)) idx[k] = { id: k, title: v.title, missing: ['ios', 'android'].filter(pf => !doableOn(v, pf)) };
  const cases = new Set(existsSync(join(root, 'cases')) ? readdirSync(join(root, 'cases')).filter(f => f.endsWith('.case.json')).map(f => f.replace(/\.case\.json$/, '')) : []);
  return checkPlan(plan, idx, cases).errs;
}

// finding 是否在等 owner 拍板 —— 与看板 findingStatus 的「待 owner 定」同口径：
// 已定、执行者已收口、decide 写明执行者自决的，都不算。
const undecided = f => !f.decided_by && !f.settled && !/^执行者|自决|执行者按/.test(String(f.decide || ''));
/** 这条 finding 归 owner 定、还没定（写没写清另算）。看板「等你定」和 next 的 finding 卡片共用这一个判断 */
export const awaitingOwner = f => undecided(f) && isOwnerFinding(f);
/** 归 owner 定、而且写清楚了（性质 / 影响 / 为什么 / 选项齐）：next 出 attention、看板算「等你定」的就是这些；写不清的是执行者的待办 */
export const findingReady = f => awaitingOwner(f) && !findingProblems(f).length;

// 轮次漂移：与 engine roundCodeDrift 同一判据，但只读 —— 没有轮次文件就当没配被测仓
function roundDrift(root, D) {
  const rf = loadRounds(root, D);
  if (!rf?.repos?.length || !rf.rounds?.length) return null;
  const last = rf.rounds[rf.rounds.length - 1];
  const moved = [];
  for (const repo of rf.repos) {
    const now = repoSnapshot(repo.path); const was = last?.code?.[repo.name];
    if (now.error) continue;
    if (!was || was.commit !== now.commit) moved.push(`${repo.name}: ${was ? String(was.commit).slice(0, 10) : '（上一轮未记）'} → ${now.commit.slice(0, 10)} ${now.subject || ''}`);
  }
  return moved.length ? { last, moved } : null;
}

// 需求的运行：每条用例只看最新一次（同一用例的旧运行已被后来的接上，它们的待办不是现在的事）
function latestRuns(root, D) {
  const dir = join(root, 'runs');
  if (!existsSync(dir)) return [];
  const byCase = new Map();
  for (const d of readdirSync(dir)) {
    const r = readRun(join(dir, d, 'result.json'));
    if (!r || r.superseded_by) continue;
    if ((r.demand?.id || r.demand) !== D) continue;
    const prev = byCase.get(r.case);
    if (!prev || (r.run_seq || 0) > (prev.r.run_seq || 0)) byCase.set(r.case, { id: d, dir: join(dir, d), r });
  }
  return [...byCase.values()];
}

// 还没测上的断言 → Map<用例, [{id, source, round, why}]>（用例文件不存在时值为 null）。
// 与看板「本轮状态」同一口径（rounds.mjs resolveState：记录按时间归轮、重置、继承；分母是评审单点名的 + 跑过的用例）。
// 只看每条用例的最新运行会漏两种：轮次重置了、最新运行里却已有结论的；评审单点名了、一次没跑过的 ——
// 看板上显示「待测」，执行者 pull 状态时却一张卡片都没有。
function untested(root, D, plan) {
  const dir = join(root, 'runs');
  const all = (existsSync(dir) ? readdirSync(dir) : []).map(d => ({ id: d, dir: join(dir, d), r: readRun(join(dir, d, 'result.json')) }))
    .filter(x => x.r && (x.r.demand?.id || x.r.demand) === D);
  const out = new Map(), keys = [];
  for (const n of new Set([...planCases(plan), ...all.map(x => x.r.case)])) {
    const c = caseOf(root, n);
    if (!c) { out.set(n, null); continue; }
    walk(c.tree, nd => { for (const e of nd.expect || []) keys.push(`${n}::${e.id}`); });
  }
  const byId = new Map(all.map(x => [x.id, x.r]));
  const recs = demandRecords(all.map(x => ({ id: x.id, dir: x.dir, session: x.r.session })), id => byId.get(id));
  // 没有轮次文件：当作只有一轮，没有重置
  const rf = loadRounds(root, D)?.rounds?.length ? loadRounds(root, D) : { rounds: [{ id: 'R1', opened_at: new Date(0).toISOString() }] };
  const carried = new Map();
  const state = resolveState(rf, rf.rounds.length - 1, recs, keys);
  // 有效截图规则：受规则管（端上平台、不是迁移来的）却一张 app 画面都没有的运行
  const bare = (id, rd) => { const r = byId.get(id); return !!r && RUNTIME_PLATFORMS.includes(r.platform || r.device?.platform) && !r.demand?.migrated && !staticOnlyRun(root, r) && !shotsIn(join(dir, id)).some(shotInRound(rf, rd)); };
  const noShot = noShotHolders(state, bare);
  for (const [k, v] of state) {
    const i = k.indexOf('::'), n = k.slice(0, i);
    if (v.source === 'inherited') (carried.get(n) || carried.set(n, new Set()).get(n)).add(k.slice(i + 2));
    if (v.status !== 'todo') continue;
    (out.get(n) || out.set(n, []).get(n)).push({ id: k.slice(i + 2), source: v.source, round: v.round || null, why: v.reason || '' });
  }
  return { todo: out, carried, noShot, caseOfRun: id => byId.get(id)?.case };
}

/** 这条用例里结论继承自更早一轮的断言 id —— next（不出 expect_todo）和 report（不当 todo 拦）共用，两边口径必须一致 */
export const carriedExpects = (root, D, caseName) => untested(root, D, null).carried.get(caseName) || new Set();

/** 一个运行里的卡片（device_needed → step_todo → expect_todo → rejected → review_due → report_due）+ 是否停滞。
 *  carried：这条用例里结论继承自更早一轮的断言 id（untested 的 carried） */
// 看板逐个需求、逐个运行都要问一台设备「现在在哪、这次开机号是多少」（每问一次 adb 要几十到几百毫秒）。
// 按设备记 15 秒（和设备表的刷新间隔一样）：以前按「设备 + 运行当时的开机号」记 3 秒，一个大需求的面板要算十几秒，
// 算到一半就过期、每个老运行各问一遍，一个面板光 adb 就 30s（12-10 实测）。卡片是提示，真动设备时 engine 会再核
const DEV_TTL = 15_000;
const devMemo = new Map();   // key → { at, addr, boot }
function deviceNow(key) {
  const hit = devMemo.get(key);
  if (hit && Date.now() - hit.at < DEV_TTL) return hit;
  const addr = ANDROID.addressOf(key);
  const v = { at: Date.now(), addr, boot: addr ? ANDROID.bootId(addr) : null };
  devMemo.set(key, v);
  return v;
}
function deviceDrift(r) {
  const key = r.device?.key;
  if (!key || !r.device.boot_id || !/^avd:/.test(key)) return null;
  try {
    if (!ANDROID.available()) return null;
    const { addr, boot } = deviceNow(key);
    if (!addr) return { kind: 'gone', why: `${key} 现在没开（停了 / 被关了），之前的地址 ${r.device.address || '?'} 可能已经指向别的设备` };
    if (boot && boot !== r.device.boot_id) return { kind: 'rebooted', why: `${key} 在占用之后重启过（开机号变了），期间谁动过它不知道` };
  } catch { /* 查不了就不报，动设备时 engine 还会再核 */ }
  return null;
}
function runCards(root, cfg, D, { id, dir, r }, blockers, allBlockers, carried = new Set()) {
  const c = caseOf(root, r.case_ref) || caseOf(root, r.case);
  const out = [];
  const results = r.results || {};
  const exps = [], nodes = [];
  if (c) walk(c.tree, (n, nodeId) => {
    for (const e of n.expect || []) exps.push(e);
    nodes.push({ nodeId, op: n.op, tags: n.tags || {}, shows: n.shows || [], expectIds: (n.expect || []).map(e => e.id) });
  });
  else for (const k of Object.keys(results)) exps.push({ id: k });
  // 被阻塞、而用户已经答复的断言：照答复重测，算待办
  const answered = new Map(blockers.filter(b => b.run === id && b.answer && !b.resolved).map(b => [b.expect, b.answer]));
  // 运行里没记、而结论继承自更早一轮的断言不是待办：开轮时的影响评估已经定了它沿用旧结论，
  // 只有被重置的要重测。局部重跑开出的新运行里其余断言都是空的，不排除的话看板说「通过（继承）」，
  // 执行者这边却是一张 expect_todo（与看板同一份计算：rounds.mjs resolveState）。
  // 同一轮里别的运行记过的不算 —— 同一轮里再开一个运行就是要重测。
  const inherited = x => carried.has(x) && (results[x]?.status || 'todo') === 'todo';
  const todo = exps.filter(e => { const s = results[e.id]?.status || 'todo'; return (s === 'todo' && !inherited(e.id)) || (s === 'blocked' && answered.has(e.id)); });

  const pfs = normalizePlatforms(c || r.platform);
  const platform = r.platform || r.device?.platform || (pfs.length === 1 ? pfs[0] : null);
  const web = platform === 'web';
  const uiNode = tags => cfg.report?.uiSteps === 'all' || UI_CARRIERS.has(String(tags?.carrier ?? ''));
  const steps = r.steps || {};
  // 这一步的断言都走到了不用再截的终态，就不再要过程截图：不适用 / 跳过、记了 fail（被测物坏了，报告照样列缺口）、
  // 判不了且进了阻塞台账（000：「判不了」是正当终点）。只有 pass 和还没结论的才非截不可。
  // 执行者把这一步登记成取证手段的问题（apparatus --where step:nN）也算终态 —— 否则 report_due 永远出不来。
  const logged = x => allBlockers.some(b => b.run === id && b.expect === x);
  const settled = x => { const s = results[x]?.status; return inherited(x) || ['na', 'skip', 'fail'].includes(s) || (s === 'blocked' && logged(x) && !answered.has(x)); };
  const stepGivenUp = new Set((r.apparatus || []).map(a => a.where));
  const stepTodo = nodes.filter(n => {
    if (!uiNode(n.tags)) return false;
    if (n.expectIds.length && n.expectIds.every(settled)) return false;
    if (stepGivenUp.has(`step:${n.nodeId}`)) return false;
    const evs = [...(steps[n.nodeId]?.evidence || []), ...n.expectIds.flatMap(x => results[x]?.evidence || [])];
    return !evs.some(isImage);
  });
  const left = todo.length + stepTodo.length;

  const devicePfs = platform ? [platform] : pfs;
  const attention = [];
  if (left && !r.device && devicePfs.length && devicePfs.every(p => DEVICE_PLATFORMS.has(p))) {
    // 上一次 acquire 的结论还作数（之后白名单没改过）：都不能用 → 等人加设备；启动没成 / 只是在等 → 带上原因再 acquire。
    // 只有 acquire 记了 ask（每台都是配置层面的原因：白名单、能力、宿主、本 run 否决过）才问人；
    // 被别的 run 占着、还没开机这类会自己变的，没有 ask，照旧出 device_needed（000：人的注意力只花在人的判断上）
    const last = (r.device_picks || []).filter(p => p.via === 'acquire').pop();
    const cfgAt = (() => { try { return statSync(join(root, 'acceptkit.project.json')).mtimeMs; } catch { return 0; } })();
    const current = last && Date.parse(last.at) > cfgAt;
    if (current && last.decision === 'create' && last.ask) attention.push(C.deviceAttentionCard(id, last.ask, last.ask_detail || []));
    // 只是在等别的 run 放手：整个运行挂起，只出一张等设备的卡（没设备，步骤和断言卡都做不了）
    else if (current && last.decision === 'create' && last.waiting?.length) return { cards: [C.deviceWaitCard(id, last.waiting, last.how || null)], attention, stalled: 0 };
    else out.push(C.deviceNeededCard(id, current && last.decision !== 'reuse' ? last.how || null : null));
  }
  // 占着的设备停了 / 重启过：通知占用它的运行，先核对再往下做（engine liveAddress 同一口径；只核对记过开机号的占用）
  const drift = left && deviceDrift(r);
  if (drift) out.push(C.deviceChangedCard(id, r.device.key, drift));
  // 有执行缓存、这个运行还没回放也还没动过手：先回放（省掉重复的准备和导航），差别大工具自己退回
  if (todo.length && !r.replay) { const cache = loadCache(root, r.case);
    if (cache && cache.from_run !== id && !journalOf(root, id).some(e => ['adb', 'shot', 'observe'].includes(e.argv[0]))) out.push(C.replayDueCard(id, cache)); }
  for (const n of stepTodo) out.push(C.stepTodoCard(id, n, web));
  for (const e of todo) out.push(C.expectTodoCard(id, e, answered.get(e.id) || null));
  // 记了结论、证据不全：同一份判据（assertionGaps）—— 报告列缺口、看板不算通过、这里让执行者先补齐再送盲审
  //（整轮一张 app 画面都没有的，走下面的 shot_missing 开新运行，不在这里重复报）
  const AG = RUNTIME_PLATFORMS.includes(platform) && !r.demand?.migrated && !staticOnlyRun(root, r) && !shotsIn(dir).length ? {} : assertionGaps(dir, r, { expects: exps, ops: loadOps(root), words: claimWordsOf(cfg) });
  const gapIds = exps.map(e => e.id).filter(x => AG[x]);
  if (gapIds.length) {
    // 缺截图的断言若读法本身不是界面通道，重跑 observe 也补不上：卡片要指出该换配方，而不是让执行者空转
    const ops = loadOps(root), nonUi = {};
    for (const e of exps) if (AG[e.id]?.includes('no_ui_shot') && platform) { const x = nonUiRead(e, platform, ops, hostOfCase(c, platform)); if (x) nonUi[e.id] = x; }
    out.push(C.evidenceGapCard(id, gapIds, AG, nonUi));
  }
  const items = reviewItems(r, { any: true, dir });
  const superseded = supersededStepKeys(items);
  const rejected = items.filter(i => i.rv.state !== 'pending' && i.rv.state !== 'ok' && !superseded.has(i.key));
  const pending = items.filter(i => i.rv.state === 'pending');
  for (const it of rejected) out.push(C.rejectedCard(id, it));
  if (pending.length) out.push(C.reviewDueCard(id, pending));
  // 报告拒出的两种阻塞情形，这里同口径挡住 report_due：登记了没提的、记了 blocked 却没登记的
  const unreported = blockers.some(b => b.run === id && !b.reported && !b.resolved);
  const unlogged = exps.filter(e => results[e.id]?.status === 'blocked' && !allBlockers.some(b => b.run === id && b.expect === e.id)).map(e => e.id);
  if (unlogged.length) out.push(C.blockerBackfillCard(D, id, unlogged));
  // 有效截图规则的旧账：规则加上之前记的结论，这个运行里一张 app 画面都没有。事后补截的图证明不了当时，所以要开新运行重测
  //（规则定下之前迁移进来的运行不追溯，与 record / report 的 legacyRun 同口径）
  const concluded = exps.filter(e => ['pass', 'fail'].includes(results[e.id]?.status)).length;
  const noShot = concluded && RUNTIME_PLATFORMS.includes(platform) && !r.demand?.migrated && !staticOnlyRun(root, r) && !shotsIn(dir).length;
  if (!noShot && !gapIds.length && !left && !rejected.length && !pending.length && !unreported && !unlogged.length) {
    // 报告写完后 run.md 比 result.json 新；之后又有记录改动，就要重出
    const md = join(dir, 'run.md'), res = join(dir, 'result.json');
    const fresh = existsSync(md) && statSync(md).mtimeMs >= statSync(res).mtimeMs;
    if (!fresh) out.push(C.reportDueCard(id));
  }
  // 渐进升级：显式标了「暂时没写机判配方（no_recipe_yet）」且用例里还没挂 observe 的手记通过项，
  // 不挡 report_due，在出报告后派生升级卡，推动把高频手记沉淀为可复用的 observe 机判配方。
  const upgradeIds = exps.filter(e => results[e.id]?.status === 'pass' && results[e.id]?.why_manual === 'no_recipe_yet' && !results[e.id]?.observed && !e.observe).map(e => e.id);
  if (upgradeIds.length) out.push(C.observeUpgradeCard(D, id, r.case, upgradeIds));
  const idleH = (Date.now() - lastTouched(dir)) / 3600e3;
  return { cards: out, attention, stalled: left && idleH >= STALL_HOURS ? Math.floor(idleH) : 0 };
}

/**
 * nextCards(root, demand, opts) → 卡片数组（空 = 这个需求没有剩下的事）。
 * opts.planErrors(plan) → string[]：评审单硬错（engine 传入完整的自检；不传用结构 + 操作库检查）。
 * 需求不存在（既没登记也没有评审单）→ 抛错，消息是一句能照着改的话。
 */
// 一次 nextCards 里同一个运行目录的截图只扫一遍：按轮次、按卡片各问一次，原来每次都递归读目录（看板冷起 8s+）。
// 只在这一次调用内有效 —— 调用之间截图会变（record 闸要看到刚截的图）
let shotMemo = null;
const shotsIn = d => {
  if (!shotMemo) return appShotsIn(d);
  if (!shotMemo.has(d)) shotMemo.set(d, appShotsIn(d));
  return shotMemo.get(d);
};
/** 这张卡片是谁的活：owner（要交给人回答的）| exec（执行者自己做的）。
 *  「谁的活」只在这里定一次，写进每张卡片的 who；看板的「等你处理」、用例板的「卡在哪、谁在推」都只读 who，
 *  不再各自从阻塞项 / 评审单字段推一遍（L4 一份计算）。以前看板拿 b.reported、「有没有新加用例」自己判，
 *  同一页上一处写「需要你拍板」、另一处写「现在没有要你做的事」（实测出现过不止一次）。
 *  等人的卡片 = attention 且带 question（原样交给人的那句）；还没写成问题的 attention 是执行者要先提的。 */
export const whoOf = c => (c?.kind === 'attention' && c.question ? 'owner' : 'exec');
export function nextCards(root, D, opts = {}) {
  const outer = !shotMemo;
  if (outer) shotMemo = new Map();
  try { const cs = nextCardsInner(root, D, opts); for (const c of cs || []) c.who = whoOf(c); return cs; } finally { if (outer) shotMemo = null; }
}
function nextCardsInner(root, D, opts) {
  const demandsMap = loadDemands(root);
  const dMeta = demandsMap.get(D);
  // 已结案 / 已被接替 / 已取消的需求进入终态，不再吐待办卡片
  if (dMeta && !isDemandActive(dMeta)) return [];
  const plan = loadPlan(root, D);
  if (!plan && !dMeta) {
    const known = [...demandsMap.keys()];
    throw new Error(`没有需求 ${D}：先 acceptkit plan new ${D} --title "…"${known.length ? `（现有：${known.slice(0, 12).join(' ')}）` : ''}`);
  }
  if (!plan) return [C.planMissingCard(D)];
  const cfg = (() => { try { return readConfig(root); } catch { return {}; } })();
  setProjectJargon(cfg.quality?.jargon);   // finding / 阻塞问题的人话检查也认项目登记的行话
  const attention = [], draft = [], own = [], rest = [], stalled = [];

  // 1) 显式接替旧需求（--supersedes），或 2) 同 worktree/外部标识下存在更早且仍活跃的旧需求（如历史分裂单）：
  // 统一由当前较新需求的执行者先做覆盖对账（handover_due）；零缩水时工具自动收口旧需求不打扰 owner，
  // 只有执行者标了 dropped（实质缩范围）且尚未经 owner 确认的用例，才生成 attention 卡片只问差异。
  const peerOlderIds = worktreePeersOf(root, D, { demandsMap }).filter(p => p.relation === 'older').map(p => p.id);
  const explicitOld = plan.supersedes || dMeta?.supersedes || null;
  const reconcileFrom = [...new Set([...(explicitOld ? [explicitOld] : []), ...peerOlderIds])];
  const curCases = planCases(plan);
  for (const oldD of reconcileFrom) {
    const oldMeta = demandsMap.get(oldD);
    const oldPlan = loadPlan(root, oldD);
    const isAutoPeer = peerOlderIds.includes(oldD) && isDemandActive(oldMeta);
    const hoList = oldMeta?.handover || [];
    const hoByCase = new Map(hoList.map(x => [x.case, x]));
    const oldActiveCases = oldPlan ? [...planCases(oldPlan)].filter(name => !curCases.has(name) && !caseOf(root, name)?.retired) : [];
    const pendingHandover = oldActiveCases.filter(name => !hoByCase.has(name));
    const unconfirmedDrops = oldActiveCases
      .map(name => hoByCase.get(name))
      .filter(h => h && h.action === 'dropped' && !h.approved_by);
    if (pendingHandover.length) own.push(C.handoverDueCard(D, oldD, pendingHandover, { autoPeer: isAutoPeer }));
    else if (unconfirmedDrops.length) attention.push(C.handoverDropAttentionCard(D, oldD, unconfirmedDrops));
    else if (isAutoPeer) own.push(C.handoverDueCard(D, oldD, [], { autoPeer: true }));
  }

  const errs = opts.planErrors ? opts.planErrors(plan) : defaultPlanErrors(root, plan);
  const approved = approvedCases(plan);
  if (errs.length) draft.push(C.planDraftCard(D, plan, errs));
  // owner 退回了：轮到执行者照意见改；改动面一变就回到等 owner 批（returnedPending）
  else if (returnedPending(plan)) draft.push(C.planReturnedCard(D, plan));
  else if (!plan.approved_at) {
    // 评审时让 owner 看到：这次要批的用例里几条在界面上验、几条用命令行验（各自为什么界面上看不到）
    const delta = planDelta(plan);
    const scope = approved.size ? delta.added : [...planCases(plan)];
    const via = { ui: 0, cli: [] };
    for (const name of scope) { const c = caseOf(root, name); if (c) walk(c.tree, n => { for (const e of n.expect || []) { if ((e.via || 'ui') === 'ui') via.ui++; else via.cli.push({ case: name, id: e.id, via: e.via, why: e.why_not_ui || '' }); } }); }
    // 也让 owner 看到每条断言是怎么触发的：真实路径 / 只 mock 全局 / 直接注入 / 说不清 —— 批的不只是验什么，还有用什么方式测
    const trig = { real: 0, 'mock-global': 0, injected: 0, unknown: 0, list: [] }, ops0 = loadOps(root);
    for (const name of scope) { const c = caseOf(root, name); if (!c || ['probe', 'smoke'].includes(c.kind)) continue;
      for (const x of caseInputs(c, ops0, loadConfigSets(root))) { trig[x.from]++; if (x.from === 'injected' || x.from === 'unknown') trig.list.push({ case: name, id: x.id, from: x.from, alt: x.research?.alt }); } }
    attention.push(C.planApprovalCard(D, plan, delta, approved.size, via, trig, planFingerprint(plan, caseFingerprints(join(root, 'cases'), plan))));
  }

  // 有代码改动：先研究改动；研究里的删段切点，五问逐题答完（答案由 plan check 对账）
  if (!plan.code?.none && SCOPE.codeArgs(plan.code)) { const sc = SCOPE.loadScope(root, D);
    if (!sc) own.push(C.scopeDueCard(D, plan.code, SCOPE.codeArgs(plan.code)));
    else { const due = sc.items.filter(i => i.change === 'cut' && !sc.skipped?.[i.id]).map(i => ({ id: i.id, where: `${i.file.split('/').pop()}#${i.symbol}`,
        miss: SCOPE.CUT_QUESTIONS.map((_, k) => k + 1).filter(q => { const x = sc.audit?.[i.id]?.[q]; return !x || (x.ok && !x.evidence); }),
        callers: [...new Set(sc.graph.filter(g => g.to === i.id && g.kind === 'prod').map(g => `${g.file.split('/').pop()}#${g.caller}`))].slice(0, 3).join('，') })).filter(i => i.miss.length);
      if (due.length) own.push(C.scopeAuditCard(D, due, SCOPE.CUT_QUESTIONS));
      const srcs = RK.knowledgeSources(root), unread = RK.unconsulted(srcs, sc);
      if (unread.length) own.push(C.scopeKnowledgeCard(D, unread));
      const ch = SCOPE.chainItems(sc).filter(i => !sc.chain?.[i.id]).map(i => ({ id: i.id, where: `${i.file.split('/').pop()}#${i.symbol}`, callers: SCOPE.liveCallers(sc, i).length,
        up: (sc.upchains?.[i.id]?.paths || []).map(p => p.join(' ← ')) }));
      if (ch.length) own.push(C.scopeChainCard(D, ch, SCOPE.STABILITY_CRITERIA, srcs.length > 0)); } }
  // 批准后改了判法 / 验的范围、还没记下的用例：执行者自己的活（写为什么改），不找 owner
  // 判成不可执行这一处改动不用执行者另记：移出还是保留由 owner 在 unexecutable 卡片上定（plan unexec），那就是记录
  const ownerScoped = x => !!(caseOf(root, x.case)?.unexecutable || plan.unexec?.[x.case]);
  { const due = caseEdits(root, join(root, 'cases'), plan)
      .map(x => ownerScoped(x) ? { ...x, changes: (x.changes || []).filter(c => !/^判成不可执行/.test(c.what || '')) } : x)
      .filter(x => (x.tier === 'judge' || x.tier === 'scope') && (!ownerScoped(x) || x.changes.length));
    if (due.length) own.push(C.caseEditDueCard(D, due)); }
  // 用例评审（docs/case-review.md）：没盲审 / 过期 / 只有自评 / 低于门槛的 → 执行者打包交盲审、照 fix 改；跑过后还是 2 分的（能照着做、照着看得出）→ 照这次执行实际做的补到 3
  // 这里不搜被测代码（界面字状态不进指纹），上限由 run / plan 的门槛现算
  let reviewDue = [];
  if (getMeta(root, 'review_gate_since')) { const ops = loadOps(root), sets = loadConfigSets(root), due = reviewDue, rerun = [];
    for (const name of planCases(plan)) { const c = caseOf(root, name); if (!c || c.kind === 'smoke' || c.retired) continue;
      const ctx = { ops, sets, platform: CR.reviewPlatform(c), inputs: new Map(caseInputs(c, ops, sets).map(x => [x.id, x.from])),
        surfaces: surfacesOfCase(root, name) };
      const runs = latestRuns(root, D).filter(x => x.r.case === name), last = runs.at(-1);
      const st = CR.reviewState(CR.caseCard(c, ctx), latestReviewItems(root, name), { mode: c.kind === 'probe' ? 'probe' : 'run', liveCaps: false, lastRunAt: last ? (last.r.started_at || last.r.created_at || null) : null });
      if (st.status === 'pass') continue;
      const bad = st.items.filter(i => !['ok', 'warn'].includes(i.state));
      if (st.items.some(i => i.state === 'ran')) { const actions = journalOf(root, last.id).filter(e => e.exit === 0 && !['next', 'read', 'context', 'consult', 'steps', 'report'].includes(e.argv[0])).map(e => e.argv.filter(a => a !== last.id).join(' '));
        rerun.push({ case: name, run: last.id, items: bad.filter(i => i.state === 'ran'), actions }); }
      if (bad.some(i => i.state !== 'ran')) due.push({ case: name, status: st.status, items: bad.filter(i => i.state !== 'ran') });
    }
    if (due.length) own.push(C.caseReviewCard(D, due));
    if (rerun.length) own.push(C.caseRereviewCard(D, rerun)); }
  // 批准卡口（engine planAssessGate → reviewGate）还要每条用例盲审过、逐节点走查过且走查后没再改。
  // 这里同口径先算：批不了就不把「批准」交给 owner，先变成执行者的活 —— 否则 owner 在看板上点了「同意」才被拒（12-01 实测：走查后又改过）
  { const ap = attention.findIndex(c => c.subject === 'plan_approval');
    if (ap >= 0 && getMeta(root, 'review_gate_since')) {
      const unwalked = [...planCases(plan)].filter(n => { const c = caseOf(root, n); if (!c || c.kind === 'smoke') return false;
        let rec = null; try { rec = JSON.parse(getMeta(root, `walk:${n}`) || 'null'); } catch { /* 坏记录当没走查 */ }
        return !rec || rec.fp !== caseFingerprints(join(root, 'cases'), null, [n])[n]; });
      const why = [...reviewDue.map(d => `用例 ${d.case} 盲审没过（${d.items.length} 项），不能批准：照 case_review_due 卡片打包盲审、改到过`),
        ...unwalked.map(n => `用例 ${n} 还没逐节点走查或走查后又改过，不能批准：acceptkit assess --walk --case ${n} 逐个节点看，改完 acceptkit assess --walk-done ${n} --by <你> --seen <全部节点和预期 id> --notes "…"`)];
      if (why.length) { attention.splice(ap, 1); draft.push(C.planDraftCard(D, plan, why)); } } }
  // 用例评审时就查触发方式：不是真实触发的步骤（注入 / 说不清）→ 执行者 consult 读代码、提建议；测法建议等 owner 定；他同意了还没改的 → 执行者去改
  { const ops = loadOps(root), props = loadProposals(root), items = [];
    for (const name of planCases(plan)) { const c = caseOf(root, name); if (!c || ['probe', 'smoke'].includes(c.kind)) continue;
      for (const s of nonRealSteps(c, ops)) {
        const mine = props.filter(p => p.case === name && p.node === s.id);
        // 已经研究过（写了结论）、或有测法建议在等 owner / 他已同意：不再催查
        if (s.decl?.research?.verdict || mine.some(p => p.status !== 'rejected')) continue;
        items.push({ case: name, node: s.id, op: String(s.n.op || ''), from: s.from });
      }
      const adopted = props.filter(p => p.case === name && p.status === 'adopted' && nonRealSteps(c, ops).some(s => s.id === p.node));
      if (adopted.length) own.push(C.triggerAdoptedCard(D, adopted));
    }
    { const due = props.filter(p => p.status === 'proposed' && (p.demand === D || (!p.demand && planCases(plan).has(p.case)))); if (due.length) own.push(C.proposalDueCard(D, due)); }
    if (items.length) own.push(C.triggerConsultCard(D, items)); }
  // 提问台账：待答的合成一张卡
  { const open = loadAsks(root, D).filter(x => x.status === 'open'); if (open.length) attention.push(C.asksCard(D, open)); }
  // 判了不可执行的用例：执行者自己定补齐 / 替代退役 / 移出（用例归执行者管，不问 owner），定了保留的去补齐。
  // 判定晚于处理记录 = 补不了又判了一次，再定。没处理完的这段时间不派它的运行卡（跑不了，派了 wait 会被叫醒空转）
  const unexec = new Set();
  for (const name of planCases(plan)) {
    const c = caseOf(root, name); if (!c || c.retired) continue;
    const raw = c.unexecutable; if (!raw) continue;
    unexec.add(name);
    const ux = typeof raw === 'object' ? raw : { why: String(raw) }, d = plan.unexec?.[name];
    if (!d || (ux.at && d.at < ux.at)) own.push(C.unexecDueCard(D, name, c.title || name, ux));
    else if (d.choice === 'keep') own.push(C.unexecFixCard(D, name, ux, d));
  }
  // owner 答过的（看板上点的、聊天里记的）finding / 提问：执行者照答复做、plan follow 记下做了什么。
  // 只管这个功能上线之后答的（followup_since 第一次算卡片时记下），以前答过的不翻旧账
  { let since = getMeta(root, 'followup_since');
    if (!since) { since = new Date().toISOString(); try { setMeta(root, 'followup_since', since); } catch { /* 库只读：这次按现在算 */ } }
    const items = [
      ...(plan.findings || []).filter(f => f.decided_by && !f.followed && (f.decided_at || '') >= since)
        .map(f => ({ id: f.id, what: f.what || f.decide || '', option: f.decision_option?.label || null, quote: f.decision || '' })),
      ...loadAsks(root, D).filter(x => x.status === 'answered' && !x.followed && (x.answer?.at || '') >= since)
        .map(x => ({ id: x.id, what: x.question || '', option: x.answer.option ? (x.options || [])[Number(x.answer.option) - 1] || x.answer.option : null, quote: x.answer.quote || '' })),
    ];
    if (items.length) own.push(C.ownerAnsweredCard(D, items)); }
  // 写得 owner 定不了的不算「等你定」，是执行者的待办（与看板同口径）
  for (const f of (plan.findings || []).filter(awaitingOwner)) {
    if (findingReady(f)) attention.push(C.findingCard(D, f)); else own.push(C.findingUnclearCard(D, f, findingProblems(f)));
  }
  // 用例 / 环境问题：执行者自己修、自己收口
  for (const f of (plan.findings || []).filter(f => undecided(f) && !isOwnerFinding(f))) own.push(C.findingOwnCard(D, f));

  const runs0 = latestRuns(root, D);
  // 挂错需求的运行：用例不在本需求的评审单里、不是调查型、出处也不是本需求（典型：--skip-plan-gate 开在了别的需求名下）。
  // 它的卡片不是本需求的活：只出一张「改挂」卡，不派重跑（本需求下也开不了跑）。不改挂这张卡就一直在，问题藏不掉。
  const planned = planCases(plan);
  const misfiled = new Set(runs0.filter(x => { const c = caseOf(root, x.r.case_ref || x.r.case);
    return c && !planned.has(x.r.case) && !['probe', 'smoke'].includes(c.kind || 'acceptance') && c.origin?.id !== D; }).map(x => x.id));
  const misCase = new Set(runs0.filter(x => misfiled.has(x.id)).map(x => x.r.case));
  for (const x of runs0.filter(y => misfiled.has(y.id))) own.push(C.runMisfiledCard(D, x.id, x.r.case, caseOf(root, x.r.case_ref || x.r.case)?.origin?.id || null));
  const runs = runs0.filter(x => !misfiled.has(x.id));
  const statusNow = new Map(runs.map(x => [x.r.case, x.r]));
  // 阻塞项按它所在运行里那条断言现在的状态分流：还是 blocked 才可能要问人
  const allBlockers = inheritAnswers(readBlockers(root, D));
  const blockers = allBlockers.filter(b => !b.resolved);
  // 只有自己的能力缺口（capability，且解锁条件没指向一条 finding）不用问人：与 blockers --raise 的分栏同口径
  const ownCap = b => b.kind === 'capability' && !/finding\s*\*{0,2}F\d+/i.test(b.unlock || '');
  const unaskedSeen = new Set();
  const askedGroups = new Map();
  for (const b of blockers) {
    if (misCase.has(b.case)) continue;   // 挂错需求的运行上的阻塞随「改挂」卡走
    const newer = statusNow.get(b.case);
    if (newer && newer.run !== b.run) continue;   // 这条用例已经重跑：以新运行里的阻塞为准，旧运行不再出报告
    const st = readRun(join(root, 'runs', b.run, 'result.json'))?.results?.[b.expect]?.status || 'blocked';
    if (st !== 'blocked') {
      // 后来有了结论：没提过的要关掉（否则 report 拒出）；已提过的不再打扰人
      if (!b.reported && st !== 'todo') own.push(C.blockerStaleCard(D, b, st));
      continue;
    }
    if (b.answer) continue;                                  // 已答复：落到断言卡片上照答复重测
    // 自己的能力缺口：提没提过都还是执行者的活（提过只是告知），一直出卡直到 --resolve 或断言有了结论。
    // 以前「已提过就不出卡」，于是 next 报 0 张、看板写「没有等你的事」，而活一件没做（2026-11-21 实测）。
    // 同一用例同一解锁条件只出一张。
    if (ownCap(b)) {
      const key = `own|${b.case}|${b.unlock || b.text}`;
      if (!unaskedSeen.has(key)) { unaskedSeen.add(key); own.push(C.blockerOwnCard(D, b)); }
      continue;
    }
    // 要 owner 答的，先得写成他能拍板的问题（问句 / 为什么问你 / 选项 + 后果 / 推荐）；没写成的是执行者的活。
    // 同一个解锁条件下的几条只出一张（一个问题常卡住十几条断言）
    if (blockerAskProblems(b).length) {
      const key = `${b.case}|${b.unlock || b.text}`;
      if (!unaskedSeen.has(key)) { unaskedSeen.add(key); own.push(C.blockerUnaskedCard(D, b, allBlockers.filter(x => !x.resolved && x.case === b.case && (x.unlock || x.text) === (b.unlock || b.text)).map(x => x.id))); }
      continue;
    }
    // 同一条用例、同一个问题卡住的几条只出一张卡，答一次覆盖整组（以前一条阻塞一张卡：7 条用例 52 张，同一句话要答 52 遍）
    const q = `${b.case}|${b.ask?.question || b.unlock || b.text}`;
    if (!askedGroups.has(q)) askedGroups.set(q, []);
    askedGroups.get(q).push(b);
  }
  for (const g of askedGroups.values()) {
    // 说明里已经引着 owner 的原话（执行者把答复写进了 unlock / text，而不是 --ack）：不再问他，转成执行者补记
    const quoted = g.map(x => ownerQuoteIn(`${x.unlock || ''}\n${x.text || ''}`)).find(Boolean);
    if (quoted) own.push(C.blockerQuotedAnswerCard(D, g[0], g.map(x => x.id), quoted));
    else attention.push(C.blockerCard(D, g[0], g.map(x => x.id)));
  }

  const drift = roundDrift(root, D);
  if (drift) rest.push(C.roundStaleCard(D, drift.last, drift.moved));

  // 运行按环境亲和度 + 评审单顺序排：贴合当前设备已核对环境的活跃运行先跑，减少来回切环境；无环境差异时严格保持评审单顺序
  const order = [...planCases(plan)];
  const cfgSets = loadConfigSets(root);
  const currentEnv = currentDeviceEnv(root, D, cfgSets, cfg);
  const { todo: untestedBy, carried, noShot, caseOfRun } = untested(root, D, plan);
  const runAffinity = new Map();
  if (currentEnv && runs.length > 1) {
    for (const x of runs) {
      const c = caseOf(root, x.r.case_ref || x.r.case);
      runAffinity.set(x.id, c ? switchCost(currentEnv, caseEnvProfile(c, cfgSets, cfg), cfg).cost : 1e9);
    }
  }
  const hasAffinityDiff = runAffinity.size > 1 && new Set(runAffinity.values()).size > 1;
  runs.sort((a, b) => (hasAffinityDiff ? (runAffinity.get(a.id) - runAffinity.get(b.id)) : 0)
    || ((order.indexOf(a.r.case) + 1) || 1e9) - ((order.indexOf(b.r.case) + 1) || 1e9)
    || a.id.localeCompare(b.id));
  for (const x of runs) {
    const rc = runCards(root, cfg, D, x, blockers, allBlockers, carried.get(x.r.case));
    attention.push(...rc.attention);
    rest.push(...rc.cards);
    if (rc.stalled) stalled.push(C.stalledCard(x.id, rc.stalled));
  }
  // 结论还靠没截图的运行撑着：按当前状态出（与看板红条同一份 noShotHolders），被后来的运行覆盖了的不出
  for (const [run, ks] of noShot) if (!misfiled.has(run)) rest.push(C.shotMissingCard(D, run, caseOfRun(run), ks.map(k => k.slice(k.indexOf('::') + 2))));

  // 还没测上、最新运行里也不开着的断言（开着的上面已出 expect_todo / 阻塞卡片）：要开新运行。先把已开的跑完，再开新的。
  // 按环境批次排序（非破坏性优先、与当前设备环境一致优先、最小化切换代价），单一环境时严格保持评审单顺序。
  // 没批的用例开不了（调查型除外），挂到批准 / 草稿卡片上 —— 问的人要知道批了才能接着测哪些。
  // 按用例判：评审单修订后只有新加的那几条没批，已批过的照常出 run_needed（与 gateRun 同口径）。
  const surfaceOf = name => (plan.surfaces || []).find(s => [...(s.reuse || []), ...(s.new || [])].includes(name))?.id;
  const inPlan = new Set(order);
  const held = [];
  const pendingRunEntries = [];
  for (const [name, es] of untestedBy) {
    if (misCase.has(name)) continue;   // 挂错需求的用例：本需求下开不了跑，由「改挂」卡处理
    const cur = statusNow.get(name);
    const left = es && es.filter(e => DONE.has(cur?.results?.[e.id]?.status || 'todo') || !cur);
    if (es && !left.length) continue;
    const c = caseOf(root, name);
    pendingRunEntries.push({ name, es, cur, left: left || [], c });
  }
  const batchPlan = planBatches(
    pendingRunEntries.map(e => e.c || { case: e.name }),
    { cfgSets, cfg, currentEnv, planOrder: order },
  );
  const batchOrder = new Map(batchPlan.orderedCases.map((n, i) => [n, i]));
  pendingRunEntries.sort((a, b) => (batchOrder.get(a.name) ?? 1e9) - (batchOrder.get(b.name) ?? 1e9));
  const multiBatch = batchPlan.batches.length > 1;
  for (const { name, es, cur, left, c } of pendingRunEntries) {
    const probe = (c?.kind || 'acceptance') === 'probe';
    const bi = multiBatch ? batchPlan.batchByCase.get(name) : null;
    const envBatch = bi ? {
      id: bi.batch.id, label: bi.batch.label, size: bi.batch.size, index: bi.index,
      total_batches: batchPlan.batches.length,
      switch_cost: bi.batch.switch_from_prev.cost,
      switch_diff: bi.batch.switch_from_prev.diff,
    } : null;
    const card = C.runNeededCard(D, name, !!es, surfaceOf(name), left, !!cur, envBatch);
    if (probe || approved.has(name) || (plan.approved_at && !inPlan.has(name))) rest.push(card); else held.push(card);
  }
  const gate = held.length && [...attention, ...draft].find(c => c.subject === 'plan_approval' || c.kind === 'plan_draft');
  if (gate) Object.assign(gate, C.heldByPlan(gate, held));
  // 冒烟闸：项目声明了冒烟项、评审单批过了，这一轮的冒烟没过就不派用例运行（run_needed 收进冒烟卡片里，看得见被挡了什么）
  if (plan.approved_at) {
    const curRound = loadRounds(root, D)?.rounds?.at(-1)?.id;
    for (const p of normalizePlatforms(plan).filter(x => DEVICE_PLATFORMS.has(x))) {
      const spec = smokeSpec(cfg, p); if (!spec) continue;
      if (Array.isArray(spec.demands) && !spec.demands.includes(D)) continue;   // 试用：只闸列出的需求，别的需求照旧
      const sr = runs.filter(x => x.r.case === smokeCaseId(p) && (!curRound || x.r.round === curRound));
      const st = smokeState(sr, spec);
      if (st.state === 'pass') continue;
      const blocked = rest.filter(c => c.kind === 'run_needed');
      for (const c of blocked) rest.splice(rest.indexOf(c), 1);
      const card = st.state === 'none' ? C.smokeNeededCard(D, p, curRound)
        : st.state === 'fail' ? C.smokeFailedCard(D, p, st)
        : !st.env.done && sr.at(-1).r.device ? C.smokeEnvCard(st.run, p) : null;
      if (card) rest.unshift(Object.assign(card, blocked.length ? { held: blocked.map(c => ({ case: c.case, expects: c.expects || [] })), detail: [...(card.detail || []), `冒烟过了才开跑：${blocked.length} 条用例（${blocked.map(c => c.case).slice(0, 6).join('、')}${blocked.length > 6 ? ' 等' : ''}）`] } : {}));
    }
  }
  // 前提与环境没核完的运行：先核前提/环境（acceptkit pre），它的断言卡先不派 —— 派了 observe / record 也会被拒。
  // 分支感知：多臂用例里，如果当前已核对好的环境已经满足其中一支的断言，就先把那一支放行跑完，只暂缓需要切环境的另一支。
  { const roleOf = (c, id) => { let role = null; walk(c.tree, n => { for (const e of n.expect || []) if (e.id === id) role = e.role || null; }); return role; };
    for (const x of runs) {
      const todo = [...own, ...rest].filter(k => k.kind === 'expect_todo' && k.run === x.id); if (!todo.length) continue;
      const c = caseOf(root, x.r.case_ref || x.r.case); if (!c) continue;
      const rdir = join(root, 'runs', x.id);
      const nonPre = todo.filter(k => roleOf(c, k.expect) !== 'precondition');
      if (!nonPre.length) continue;
      const ready = [], blockedByPre = [];
      for (const k of nonPre) {
        const d = preDue(rdir, x.r, c, { cfg, cfgSets, currentEnv, expectId: k.expect });
        if (!d.length) ready.push(k); else blockedByPre.push(k);
      }
      if (!blockedByPre.length) continue;
      // 移除尚未满足前提/环境的断言卡；若同一运行里已有另一支满足前提的断言，先放行它们跑完，不再发互斥的 pre_due
      const blockedSet = new Set(blockedByPre);
      for (const arr of [own, rest]) for (const k of [...arr]) if (blockedSet.has(k)) arr.splice(arr.indexOf(k), 1);
      if (ready.length) continue;
      const due = preDue(rdir, x.r, c, { cfg, cfgSets, currentEnv });
      if (!due.length) continue;
      // 核过、不成立、还在时效里，断言也都记了 blocked：是在等外部条件，不出卡 —— 过了时效/设备改动过会变 stale 再派一次核对
      if (due.every(d => d.why === 'failed') && blockedByPre.every(k => (x.r.results?.[k.expect]?.status || 'todo') === 'blocked')) continue;
      const contam = [...new Set(due.map(d => d.contaminated_by && formatContamination(d.contaminated_by)).filter(Boolean))];
      own.push(C.preDueCard(x.id, due, blockedByPre.map(k => k.expect), contam));
    } }
  // 不可执行的用例：它的运行卡（开跑、待测、待截图……）先不派，等 owner 定了、执行者补齐再说
  const unexecRuns = new Set(runs0.filter(x => unexec.has(x.r.case)).map(x => x.id));
  const live = c => !(c.run && unexecRuns.has(c.run)) && !(c.kind === 'run_needed' && unexec.has(c.case));
  return [...attention, ...draft, ...own.filter(live), ...rest.filter(live), ...stalled.filter(live)];
}

// ── 每条用例走到哪一步 ──────────────────────────────────────────────
// 一个需求里的用例各走各的：评审单中途加了一条，只有那一条回到「评审」，其余的照常往下走。
// 所以阶段按用例算，整轮只是这些阶段的分布。阶段不另存，从 next 的卡片推出 ——
// 看板和执行者看到的是同一份计算：看板说某条用例在「盲审」，执行者那边就有它的 review_due。
export const STAGES = [
  // 出报告不是一个阶段：工具在最后一条结论 / 复核落下时自动出（engine autoReport）。还没出的（规则之前留下的）算完成，卡片照旧提醒执行者
  ['review', '用例评审'], ['exec', '执行'], ['blind', '盲审'], ['done', '完成'],
];
const STAGE_OF_KIND = { run_needed: 'exec', smoke_env: 'exec', device_changed: 'exec', device_needed: 'exec', step_todo: 'exec', expect_todo: 'exec', rejected: 'exec',
  blocker_own: 'exec', blocker_unasked: 'exec', stalled: 'exec', shot_missing: 'exec', run_misfiled: 'exec', evidence_gap: 'exec', review_due: 'blind', report_due: 'done' };
/** caseStages(root, cards) → Map<用例, {stage, ask}>：用例最靠前的那张卡片定它在哪一步；没有卡片的不在表里（= 完成）。
 *  ask：这条用例上已经问了、等人回答的事（阻塞答复、设备放行）。需求级的卡片（finding、round_stale）不属于哪条用例，不在这里。 */
export function caseStages(root, cards) {
  const caseOfRun = new Map();
  const caseFor = c => {
    if (c.case) return c.case;
    if (!c.run) return null;
    if (!caseOfRun.has(c.run)) caseOfRun.set(c.run, readRun(join(root, 'runs', c.run, 'result.json'))?.case || null);
    return caseOfRun.get(c.run);
  };
  const rank = s => STAGES.findIndex(([k]) => k === s);
  const out = new Map();
  const put = (name, stage, ask = 0) => {
    if (!name) return;
    const cur = out.get(name) || { stage, ask: 0 };
    if (rank(stage) < rank(cur.stage)) cur.stage = stage;
    cur.ask += ask;
    out.set(name, cur);
  };
  for (const c of cards) {
    for (const h of c.held || []) put(h.case, /^smoke_/.test(c.kind) ? 'exec' : 'review');   // 被冒烟挡住的已过评审，停在执行前
    // 还没提给用户的阻塞（没有 question）是执行者要先提的，不算「等你答复」
    if (c.kind === 'attention' && (c.subject === 'blocker' || c.subject === 'device')) put(caseFor(c), 'exec', c.question ? 1 : 0);
    else if (STAGE_OF_KIND[c.kind]) put(caseFor(c), STAGE_OF_KIND[c.kind]);
  }
  return out;
}
