#!/usr/bin/env node
// acceptkit 引擎 — 用例 = 操作树(m叉) × 节点断言，融合两套成熟方法：
//   · 分类树法 (Classification Tree Method, Grochtmann/Grimm 1993) —— classifications/tags 给树打切面标签
//   · 步骤级预期结果 (step-wise expected result) —— 每个操作节点挂 ≥0 条 expect(断言)
// 数据：cases/<name>.case.json(用例树) → runs/<run>/result.json(执行结果) → runs/<run>/run.md(报告)
// 定位：每条断言唯一 id + 所在操作路径 A→B→C；证据挂到断言；bug 单直接吐"哪条路径的哪个预期挂了"。
// 内核不含领域知识：白名单、被测 App 特征、私有观测通道、领域命令都来自项目（见 project.mjs）。
import { parseUiDump, readPool } from './screen-read.mjs';
import { judgeParallel } from './parallel.mjs';
import { dropSplashIfPageIsUp } from './android-splash.mjs';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, appendFileSync, renameSync } from 'node:fs';
import { spawnSync, execSync } from 'node:child_process';
import { join, dirname, resolve, sep, basename, isAbsolute, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
// 证据有效性机制（record 当下校验 / 逐份复核 / observe 机判）—— 见 evidence-gate.mjs 头注释
import { checkAtRecord, addPending, reviewItems, reviewGaps, applyReview, reviewPacket, orphanImages, evFingerprint, fpCurrent,
         claimGaps, walkClaims, VERDICTS, rkey, pick, evalPredicate, fmtPred, validateObserve, extractJSON, guardsOf,
         bindingOf, hasBindings, bindingPlatforms,
         apparatusHits, logApparatus } from './evidence-gate.mjs';
// 流水线闸（用例评审 / 阻塞当场上报 / 报告只讲过与不过）—— 见 plan-gate.mjs 头注释
import { surfacesOfCase, loadPlan, savePlan, planPath, planCases, gateRun, checkPlan, caseFingerprints, driftedCases, approvedCases, planDelta, caseEdits, saveSnapshots, judgeSpec, judgedByCurrent,
         raiseBlocker, readBlockers, writeBlockers, inheritAnswers, unreportedFor, closeBlockersFor, scopeFingerprint, planFingerprint,
         UNCOVERED_DISPOSITIONS, normalizeUncovered, uncoveredState } from './plan-gate.mjs';
// 平台适用性（声明 + 按操作库算）与需求登记表（需求↔用例的关系只在评审单里）
import { runAction } from './settings.mjs';
import { loadOps as loadOpsAt, opRecipe as opRecipeAt, doableOn } from './ops.mjs';
import { resolveHost, hostOfCase, caseHosts, hostApp, deviceHosts } from './hosts.mjs';
import * as RP from './replay.mjs';
import { caseInputs, stepInput, countsAsReal, RESEARCH_REAL, INPUTS } from './input-source.mjs';
import * as TC from './trigger-consult.mjs';
import * as CR from './case-review.mjs';
import * as AG from './ask-gate.mjs';
import { caseClarity, executedSince, CLARITY_LABEL, commandOf, CONCRETE_STEP, STRUCT_IN_TEXT, emptySlots, expandHuman, expandRefs, fillHuman } from './clarity.mjs';
import { stepCandidates } from './step-consult.mjs';
import { archiveManifest, commitArchiveManifest } from './store/db.mjs';
import * as ARCH from './archive.mjs';
import { saveReviewCard, getReviewCard, saveReviewItems, latestReviewItems, listCanaries, addCanary, getMeta, setMeta, waitPidFile } from './store/db.mjs';
import { loadConfigSets, writeConfigSet, removeConfigSet, effectiveConfig, configDiff, ITEM_KINDS } from './configsets.mjs';
import { evaluate as qualityOf, formatFindings, standardSummary, QUESTIONS, checkCase, splitAssert, RULES as QRULES } from './case-quality.mjs';
import { uncoveredClaims, claimWordsOf, fmtMissing } from './claims.mjs';
import * as AS from './assess.mjs';
import { PLATFORMS, RUNTIME_PLATFORMS, PLATFORM_LABEL, platformOfUdid, applicability, fmtApplicability, runtimePlatform, normalizePlatforms, platformValue, expectPlatforms } from './platform.mjs';
import { loadDemands, registerDemand, demandsReferencing, demandOfRun, allPlans, planCaseSet,
         isDemandActive, demandStatus, DEMAND_STATUS_LABEL, bindDemand, closeDemand, reopenDemand, recordHandover, removeHandover } from './demand-registry.mjs';
import { matchDemands, locateDemandForCwd, normalizeWorktreePath, worktreePeersOf } from './demand-identity.mjs';
import { optimizeProject } from './optimize.mjs';
import { preDue, recordPre, preGate, resolvePreKey, verifyPreEvidence, deviceContamination, formatContamination } from './pre-check.mjs';
import { planBatches, currentDeviceEnv } from './env-schedule.mjs';
import { setProjectJargon, jargonHits } from './jargon.mjs';
import { imageKind, ASSERT_IMAGE_KINDS, appShotsIn, setCardMarkers, assertionGaps, GAP_TEXT, reviewClaims, staticOnlyRun, viaOf, nonUiRead } from './evidence-gate.mjs';
import { findingProblems, parseOption, FINDING_KINDS, OWNER_REASONS, blockerAskProblems } from './finding-quality.mjs';
import { shotPlaybook, shotNudge } from './shot-guide.mjs';
import { sidecarGate, resolveTarget, serverReachable, startSession, finishSession, listSessions, observeSidecarLog, fridaBin } from './sidecar.mjs';
import { decodePng, blankness, blankVerdict, judgeShot, BLANK_REFUSE } from './shot-check.mjs';
import { scopesOf, validateScope, parseBuild, judge } from './version-scope.mjs';
import { nextCards, carriedExpects, caseStages } from './next.mjs';
import { destructiveKind, judgeDestructive, DESTRUCTIVE_KINDS } from './destructive.mjs';
import { buildContext, formatContext } from './context.mjs';
import { allEntries as allKnowledge } from './knowledge.mjs';
import { consultFor } from './evidence-consult.mjs';
import { formatCards, deviceCard as cardDevice, deviceAttentionCard as cardDeviceAttention, deviceNeededCard as cardDeviceNeeded, deviceWaitCard as cardDeviceWait, doableCards,
         expectCard, stepCard, shotCard, shotSummary, findingStateCard, planStateCard, blockerStateCard, reportCard, reviewPackCard,
         reviewDueCard, rejectedCard } from './cards.mjs';
import { findDef, unknownFlags, pageText, pageList, COMMANDS as PROTO_COMMANDS } from './protocol.mjs';
import { format } from 'node:util';
import * as SCOPE from './scope.mjs';
import * as PROPS from './props.mjs';
import * as RK from './research-knowledge.mjs';
import { addConfig, removeConfig } from './config-edit.mjs';
import { loadRounds, saveRounds, repoSnapshot, changedFiles, deriveHistory, resolveState, demandRecords, roundMembers, recordTime } from './rounds.mjs';
import { loadProject, REPO_ROOT, readUserConfig, readConfig, USER_CONFIG } from './project.mjs';
import { syncIosNames, renameAvd, nameFor, baseName, AVD_NAME } from './device-names.mjs';
import { smokeCase, smokeCaseId, smokeSpec, smokeState, hostChecks, androidChecks } from './smoke.mjs';
import { loadLeases as dbLoadLeases, saveLeases as dbSaveLeases, LeaseConflict, recordApproval, loadQualityBaseline, saveAssessment, latestAssessment, upsertSuggestion, settleMissingSuggestions, decideSuggestion, setSuggestionRetro, listSuggestions, getSuggestion } from './store/db.mjs';
import { mask, maskDeep } from './secrets.mjs';
// Android 设备载体：身份（AVD 名）↔ 地址（adb serial）、状态五问、能力读取 —— 见 skill/devices.md
import * as ANDROID from '../adapters/android/device.mjs';
import { portOwnerSim, portNotOf } from './port-owner.mjs';
import { pickScreen, placeOn, applyDevicePref } from './display.mjs';

const PROJ = await loadProject();
setCardMarkers(PROJ.config.evidence?.cardMarkers);   // 项目自己的出卡工具标记（配置 evidence.cardMarkers）
if (!PROJ.root) { console.error('acceptkit: 找不到项目 —— 用 --project <dir>、环境变量 ACCEPTKIT_PROJECT，或在项目目录里运行（含 acceptkit.project.json）'); process.exit(1); }
const ROOT = PROJ.root;
const PACK = PROJ.pack;
const CFG = PROJ.config;
setProjectJargon(CFG.quality?.jargon);
// 评审单里给 owner 看的文字（改动面说明、修订理由、移出理由……）写进去之前过行话清单（core/jargon.mjs），和用例正文同一份
function plainOrDie(label, text) {
  const h = jargonHits(text); if (!h.length) return;
  die(`「${label}」里有「${h[0].term}」这种说法，owner 在看板上读不懂 —— ${h[0].say}（项目行话登记在配置 quality.jargon）`);
}
const CASES = join(ROOT, 'cases');
const RUNS = join(ROOT, 'runs');
// na = 版本不适用：用例本身没错，只是从某个组件版本起这条断言测的东西不存在了。
//      与 skip 一样不算失败/没跑，但必须带「组件@起始版本」，回归旧版本时照常跑。
const ICON = { pass: '✅', fail: '❌', blocked: '⛔', skip: '⏭️', na: '🚫', todo: '⬜' };
const STATUSES = Object.keys(ICON);

// ---- args ----
function parseArgs(argv) {
  const pos = []; const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') break;   // 之后是原样透传的参数（acceptkit adb --run R -- <adb 参数>），不当 acceptkit 的参数解析
    if (a.startsWith('--')) {
      // --k=v：值可以以 -- 开头（原话可能就是这样写的）；看板转发用户原话一律用这个形式
      const eq = a.indexOf('=');
      const k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      const v = eq > 0 ? a.slice(eq + 1) : (i + 1 < argv.length && !argv[i + 1].startsWith('--')) ? argv[++i] : true;
      if (opt[k] === undefined) opt[k] = v;
      else opt[k] = [].concat(opt[k], v); // repeated flag → array
    } else pos.push(a);
  }
  return { pos, opt };
}
// 清单命令加 --json 时（JSON_MODE），拒收不直接退出而是抛出：批量命令按项接住，其余由分发处输出 {"refused":"…"}。
// 不加 --json 时照旧：打一句话到 stderr，退出码 1。
class Refused extends Error {}
let JSON_MODE = false;
const die = m => { if (JSON_MODE) throw new Refused(m); console.error('acceptkit: ' + m); process.exit(1); };
// 参数里有 U+FFFD = 调用方传进来时文字已经坏了，收下就会原样上看板、上平台（实测：bash 3.2 把 "$U；…" 里全角符号的首字节吞进变量名，
// 变量内容丢了、留下两个乱码字节）。拒收并说怎么改，比事后修已批准的单子便宜
{ const a = process.argv.slice(2).find(x => x.includes('\ufffd')); if (a) die(`参数里有乱码（\ufffd）：${a.slice(0, 60)} —— 文字在传进来之前就坏了。shell 里变量紧挨中文 / 全角符号时写成 "\${U}；…"（加花括号），或把文字写进文件再读`); }

// 🔴 参数白名单：未知参数若被静默收下，命令照样报成功，而改动其实是空操作 ——
//    **静默忽略未知参数 = 让「我以为改了」和「真的改了」看起来一模一样。** 所以一律拒绝。
// decide 的 --by 是拍板的人；写成执行者自己就是自签（曾有执行者 decide --by executor 按默认落定）
const SELF_DECIDER = /^\s*(executor|agent|claude|codex|assistant|bot)\b|^\s*(执行者|自己|我\s*$)/i;
const KNOWN_FLAGS = new Set([
  'no-code', 'no-requirement', 'requirement-file',
  'clear-params','covers','mock','scope','real-twin','waive','danger','confirm','add-node','canary-add','max','config-unset','no-config-unset','capture','remove-expect','remove-node','move-under','precondition-set','precondition-rm','how','because-from','because-step','because-input','role','demand-ref','reads','via','why-not-ui','kind','config','no-config','add-expect','assert','observe-op','checks','twin-of','steps','apply','see','say','param','op-id','to-op','human','unexecutable','item','replace','question','context','not-mine','propose','adopt','reject','repo','node','real','how','prep','catches',
  'demand','demand-title','if-due','timeout','run','session','title','case','expect','status','actual','actual-file',
  'evidence','quote','reset-quotes','supersede','note','finding','step','blocked-kind','unlock','since',
  'review-note','by','verdict','item','next','all','list','count','regen-case','record','set','source',
  'raise','ack','answer','backfill','resolve','by-me','skip-plan-gate','id','text','what','detail','kind',
  'decide','severity','decision','platform','holder','take-over','sim','bundle','action','udid',
  'from-file','force','json','limit','offset','grep','yes','dry-run','try','parallel','prev','tag','why','desc',
  'surface','host','origin','demand-desc','allow-page','port','allow-obscured','include-probes','label',
  'reuse','new','ops','change','risk','covered','uncovered','cost','suggest','what','detail','settle',
  'pack','prune','apply','walk','walk-done','seen','notes','todo','reopen','only',
  // 装置故障（取证手段自己坏了）：分类 / 登记 / 字面量读数放行
  'failure-of','fix','where','allow-literal',
  // 执行者收口 finding（plan settle）
  'ref','undo',
  // finding 写给 owner 拍板的四件事（core/finding-quality.mjs）
  'impact','option','recommend','choice','executable','pin','fail',
  // 过期用例替代 / 退役闭环
  'replaces','replaced-by','retire','unretire',
  // 端上 run 记 fail 却拍不了 app 截图时的理由（有效截图规则）
  'allow-no-shot',
  // 需求执行轮
  'allow-stale-round','assess','reset','reset-why','inherit-all','round','repo',
  // 断言适用版本范围：被测包的组件版本
  'build',
  // 目标闸（租户 / 网址）与 web 载体
  'tenant', 'url', 'web',
  // 选设备的能力要求（device pick / acquire）
  'need', 'approved-by',
  // 结构化未覆盖（plan uncovered）与手记原因（record --why-manual）
  'disposition', 'accept', 'rm', 'why-manual',
  // 需求生命周期、worktree/外部标识绑定与防分裂强确认
  'supersedes', 'superseded-by', 'confirm-new-demand', 'worktree', 'target', 'cwd',
  'for', 'finish', 'confirm-drop', 'reject-drop',
  // 全量环境前提核对与按环境分批执行
  'base', 'cfg', 'override', 'check', 'match', 'override-file', 'open',
]);
// 平台不适用的 na 只由 observe 的平台分流写入。用 Symbol 做键：命令行解析只产出字符串键，
// 造不出它，所以手工 record 绕不过版本范围闸。
const PLATFORM_NA = Symbol('platform-na');
// 断言级平台范围（platforms: ["ios"] 或 platform: "ios"）在本轮平台上不适用时的说明；适用 / 没声明 / 平台未定时返回 null。
// 以前只认 platforms，写成 platform: "ios" 的断言在 Android 轮次照样开成 todo、拿 Android 配方去跑
const platformNaWhy = (e, plat) => { const ps = expectPlatforms(e);
  return plat && ps && !ps.includes(plat) ? `平台不适用：断言只在 ${ps.join(', ')} 上跑，本轮跑在 ${plat}` : null; };
// 本轮平台一定下来（建 run 时单平台用例、占设备时 both 用例）就把不适用的断言预填 na，不开成 todo 挡报告。
// 只动还是 todo 的：已经有结论的不在这里改（要改走 observe，它会按同一条规则改记 na）
function prefillPlatformNa(results, c, plat) {
  const hit = [];
  for (const e of allExpects(c)) {
    const why = platformNaWhy(e, plat);
    if (!why || (results[e.id] && results[e.id].status !== 'todo')) continue;
    results[e.id] = { status: 'na', auto_na: true, na_platform: plat, actual: why, evidence: [] };
    hit.push(e.id);
  }
  return hit;
}
function rejectUnknownFlags(opt, extra = []) {
  const ok = new Set([...KNOWN_FLAGS, ...extra]);
  const bad = Object.keys(opt).filter(k => !ok.has(k));
  if (bad.length) die(`不认识这些参数：${bad.map(x => '--' + x).join(' ')}\n`
    + `   （静默忽略未知参数会让「更新」变成看不出来的空操作，所以一律拒绝。）`);
}
const asList = v => v === undefined ? [] : [].concat(v).flatMap(x => String(x).split(',')).map(s => s.trim()).filter(Boolean);

// ---- case load / tree walk ----
function casePath(name) {
  const p = name.endsWith('.case.json') ? name : join(CASES, `${name}.case.json`);
  if (existsSync(p)) return p;
  if (existsSync(name)) return name;
  // result.json 的 case_ref 存的是相对项目根的路径 —— 从别的 cwd 调（例：复核 hook）也要找得到
  const q = join(ROOT, name);
  return existsSync(q) ? q : p;
}
function loadCase(name) {
  const p = casePath(name);
  if (!existsSync(p)) die(`case not found: ${p}`);
  const c = JSON.parse(readFileSync(p, 'utf8'));
  c._path = p;
  return c;
}
// 用例不在 / 读不了就返回 null，给本来就按「没有用例」降级的调用方。不能写 try { loadCase } catch {}：
// 不加 --json 时 die 直接退出，加了 --json 时 die 抛 Refused 被 catch 吞掉 —— 同一输入两种行为（002：--json 只换输出）
function tryLoadCase(name) {
  if (!name || !existsSync(casePath(String(name)))) return null;
  try { return loadCase(String(name)); } catch { return null; }   // 文件在、JSON 坏了
}
// DFS：对每个节点回调 (node, path[], nodeId) —— path 是从根到该节点的 op 标签数组
// nodeId：按树位置生成的稳定编号（n1 / n1.1 / n1.2.3），用于把「过程证据」挂到操作节点本身。
function walk(nodes, cb, path = [], prefix = 'n') {
  (nodes || []).forEach((n, i) => {
    const here = [...path, n.op];
    const nodeId = `${prefix}${i + 1}`;
    cb(n, here, nodeId);
    if (n.children) walk(n.children, cb, here, `${nodeId}.`);
  });
}
// 所有操作节点（含 nodeId / op / path / 该节点的断言 id 列表）
function allNodes(c) {
  const out = [];
  walk(c.tree, (n, path, nodeId) => out.push({ nodeId, op: n.op, op_id: n.op_id, path, tags: n.tags || {}, shows: n.shows || [], expectIds: (n.expect || []).map(e => e.id) }));
  return out;
}
function allExpects(c) {
  const out = [];
  walk(c.tree, (n, path) => (n.expect || []).forEach(e => out.push({ ...e, op: n.op, path, tags: n.tags || {} })));
  return out;
}

// ---- validate ----

/**
 * 查重 —— 建新用例前必须先跑。
 *
 * 典型问题：先凭清单猜着建了一批用例，之后拿到权威数据源又建了一条覆盖同一批对象的用例。
 * 两套并存，看的人不知道该信哪个。根因是建之前没查「这块是不是已经有人测了」。
 *
 * 三种重叠各自的判据（都只报告，不自动删，因为「重复」和「互补」只有人能判）：
 *  1. 同一个被测对象被多个用例覆盖 —— 对象怎么认由项目配置 dup.objectKey 给（正则，捕获组拼成对象键）；不设就不查这一项；
 *  2. 标题高度相似 —— 去掉标点后的字符集重合度；
 *  3. 断言文本重复 —— 同一句 assert 出现在不同用例里。
 */
function dupCheck() {
  const all = readdirSync(CASES).filter(f => f.endsWith('.case.json'))
    .map(f => ({ f, c: JSON.parse(readFileSync(join(CASES, f), 'utf8')) }));
  // 被测对象怎么从用例里认出来、哪些断言是模板句式，都是项目知识：读项目配置，内核不写死任何一家的命名规范
  const objRe = CFG.dup?.objectKey ? new RegExp(CFG.dup.objectKey, 'gi') : null;
  const tplRe = CFG.dup?.templateAsserts ? new RegExp(CFG.dup.templateAsserts) : null;
  const byStrategy = new Map(); const asserts = new Map(); const titles = [];
  const walk = (ns, fn2) => (ns || []).forEach(n => { fn2(n); walk(n.children, fn2); });

  for (const { c } of all) {
    // 引用式用例集（有 includes）天生就与成员共享被测对象——那是设计，不是重复。
    if (Array.isArray(c.includes) && c.includes.length) continue;
    titles.push({ id: c.case, t: String(c.title || '') });
    walk(c.tree, n => {
      const blob = JSON.stringify([n.op, n.data || {}]);
      for (const m of objRe ? blob.matchAll(objRe) : []) {
        const k = m.slice(1).filter(Boolean).join(' ') || m[0];
        if (!byStrategy.has(k)) byStrategy.set(k, new Set());
        byStrategy.get(k).add(c.case);
      }
      for (const e of n.expect || []) {
        const a = String(e.assert || '').trim();
        if (a.length < 12) continue;
        if (!asserts.has(a)) asserts.set(a, new Set());
        asserts.get(a).add(c.case);
      }
    });
  }
  let n = 0;
  const s1 = [...byStrategy.entries()].filter(([, v]) => v.size > 1);
  if (s1.length) {
    console.log(`\n⚠️  同一个被测对象被多个用例覆盖（${s1.length} 处）—— 确认是互补还是重复：`);
    for (const [k, v] of s1.slice(0, 15)) console.log(`   ${k}  ←  ${[...v].join(' , ')}`);
    n += s1.length;
  }
  // 标题相似度：先把「模板词」剔掉再比。一批用例共用同一个标题句式时，用字符集重合度会把互不相干的用例两两报成重复——区分度恰恰在被判成
  // 「相同」的那几个字之外。所以统计每个 2-gram 在多少条标题里出现过，出现 ≥3 次的算模板，
  // 不参与比较。（第一版就是栽在这上面，留着这段注释免得有人"简化"回去。）
  const grams = s => {
    const x = s.replace(/[\s：:，,。.、（）()【】\[\]0-9]/g, '');
    const out = new Set();
    for (let i = 0; i + 2 <= x.length; i++) out.add(x.slice(i, i + 2));
    return out;
  };
  const df = new Map();
  const gsets = titles.map(o => { const g = grams(o.t); for (const k of g) df.set(k, (df.get(k) || 0) + 1); return g; });
  const distinctive = g => new Set([...g].filter(k => (df.get(k) || 0) < 3));
  for (let i = 0; i < titles.length; i++) for (let j = i + 1; j < titles.length; j++) {
    const A = distinctive(gsets[i]), B = distinctive(gsets[j]);
    if (A.size < 2 || B.size < 2) continue;   // 去掉模板后没剩下什么可比的，不判
    let inter = 0; for (const k of A) if (B.has(k)) inter++;
    const sim = inter / Math.min(A.size, B.size);
    if (sim > 0.7) { console.log(`\n⚠️  标题在【去掉模板词后】仍高度相似 ${(sim * 100) | 0}%：\n   ${titles[i].id}: ${titles[i].t}\n   ${titles[j].id}: ${titles[j].t}`); n++; }
  }
  // 同一句断言出现在多处，只有当它们指向【同一个被测对象】时才是重复。
  // 套在每个对象上的固定句式（项目配置 dup.templateAsserts）是模板，不是重复。
  const s3 = [...asserts.entries()].filter(([, v]) => v.size > 1)
    .filter(([a]) => !(tplRe && tplRe.test(a)));
  if (s3.length) {
    console.log(`\n⚠️  同一句断言出现在多个用例里（${s3.length} 处）：`);
    for (const [a, v] of s3.slice(0, 10)) console.log(`   「${a.slice(0, 54)}…」 ← ${[...v].join(' , ')}`);
    n += s3.length;
  }
  if (!n) console.log(`✅ 未发现重叠：${objRe ? '没有同一个对象被多处覆盖、' : ''}没有近似标题、没有重复断言${objRe ? '' : '（没配 dup.objectKey，没按被测对象查）'}`);
  else console.log(`\n共 ${n} 处待确认。判据：重叠若是「同一件事测两遍」就合并；若是「同一对象的不同侧面」就在各自 why 里写清分工。`);
  return n;
}

function validate(c) {
  const errs = []; const seen = new Set();
  if (!c.case) errs.push('缺 case(用例 id)');
  // 看板按【需求】组织：没有 demand 的用例会掉进「未归档」，跑完了在需求视图里看不见 ——
  // （用例全部跑完，但按需求打开看板却什么都看不到）。
  // 所以需求归属是硬性的，不是可选装饰。
  // 模型变更：用例不归属需求。需求↔用例的关系只在评审单（state/plans/<D>.json）里，
  // 用例文件只留 origin（出处）。旧字段 demand 一律判错，免得又长回单值归属。
  if (c.demand) errs.push('旧字段 demand 已废弃：用例是跨需求复用的资产，需求↔用例的关系在评审单里。'
    + '把它改名为 origin（出处），并用 acceptkit plan add-case <D> --surface <S> --reuse <case> 建立引用');
  // 平台必填：不写就会被按 iOS 解析操作配方（静默缺省），Android 侧没人知道它适不适用。
  const declPlat = normalizePlatforms(c);
  const rawPlat = Array.isArray(c.platform) ? c.platform : (c.platform ? [c.platform] : []);
  const badPlat = rawPlat.filter(x => !PLATFORMS.includes(String(x)));
  // 宿主：引用的必须登记过，且有用例声明的平台
  for (const h of caseHosts(c)) if (!(CFG.hosts || {})[h]) errs.push(`host=${h} 没有登记（已登记：${Object.keys(CFG.hosts || {}).join(' / ') || '无'}）：acceptkit host add ${h} --platform P …`);
  // （多宿主平台没写 host 是质量规则 Q15 管：存量用例记债，不在这里一刀切拦）
  for (const pf of declPlat) {
    const h = hostOfCase(c, pf);
    if (h && CFG.hosts?.[h] && !CFG.hosts[h][pf]) errs.push(`host=${h} 没有 ${PLATFORM_LABEL[pf]} 端（acceptkit host add ${h} --platform ${pf} …）`);
  }
  // device_need：这条用例对设备的能力要求（device acquire 按它过滤），值写成 "8192" 或 ">=8192" 这样的串
  if (c.device_need !== undefined && !(c.device_need && typeof c.device_need === 'object' && !Array.isArray(c.device_need)
      && Object.values(c.device_need).every(v => (typeof v === 'string' && v.trim()) || typeof v === 'number')))
    errs.push('device_need 要写成 { 能力: 要求 }，如 { "ram_mb": ">=8192", "gpu": "host" }，值是字符串或数字');
  // parallel_devices：这条用例本身要多台设备（device acquire --parallel case 拿它当理由，core/parallel.mjs）
  if (c.parallel_devices !== undefined && !(String(c.parallel_devices?.why || '').trim().length >= 8))
    errs.push('parallel_devices 要写成 { "why": "<为什么这条用例要多台设备>" }，why 至少 8 个字');
  if (!c.platform || !declPlat.length) errs.push(`缺 platform（${PLATFORMS.join('|')}，或它们的数组）—— 宿主写在 host 字段，别混进 platform`);
  else if (badPlat.length) errs.push(`platform=${JSON.stringify(c.platform)} 不合法：只能是 ${PLATFORMS.join('|')} 或它们的数组（android_myapp 这种要拆成 platform=android + host=myapp）`);
  else {
    const ap = applicability(c, loadOps(), CFG);
    for (const pf of RUNTIME_PLATFORMS) if (ap[pf].declared && ap[pf].missing.length)
      errs.push(`声明适用 ${PLATFORM_LABEL[pf]}，但用到的操作在 ${PLATFORM_LABEL[pf]} 侧没有配方：${ap[pf].missing.join(' ')}（acceptkit ops <id> 看；要么补配方，要么改 platform）`);
  }
  if (!Array.isArray(c.tree) || !c.tree.length) errs.push('tree 为空');
  const cls = c.classifications || {};
  walk(c.tree, (n, path) => {
    const where = path.join(' → ');
    if (!n.op) errs.push(`节点缺 op：${where}`);
    for (const [k, v] of Object.entries(n.tags || {})) {
      if (!cls[k]) errs.push(`[${where}] tag 切面未声明：${k}`);
      else if (!cls[k].includes(v)) errs.push(`[${where}] tag ${k}=${v} 不在声明的类里：${cls[k].join('/')}`);
    }
    if (n.applies) errs.push(...validateScope(n.applies, `[${where}]`));
    // shows：这一步画面上应该出现的字，shot --step 截图时拿来核对画面
    if (n.shows !== undefined && !(Array.isArray(n.shows) && n.shows.length && n.shows.every(x => typeof x === 'string' && x.trim())))
      errs.push(`[${where}] shows 必须是非空的字符串数组，写这一步画面上应该出现的字，如 ["已退出登录"]`);
    for (const e of n.expect || []) {
      if (e.applies) errs.push(...validateScope(e.applies, `[${where}] ${e.id || '?'}`));
      for (const k of ['platform', 'platforms']) if (e[k] !== undefined) {
        const bad = [].concat(e[k]).filter(x => !PLATFORMS.includes(String(x)));
        if (bad.length || ![].concat(e[k]).length) errs.push(`[${where}] ${e.id || '?'} 的 ${k}=${JSON.stringify(e[k])} 不合法：只能是 ${PLATFORMS.join('|')} 或它们的数组`);
      }
      if (e.platform !== undefined && e.platforms !== undefined) errs.push(`[${where}] ${e.id || '?'} 同时写了 platform 和 platforms，留一个`);
      if (!e.id) errs.push(`[${where}] 有 expect 缺 id`);
      else if (seen.has(e.id)) errs.push(`expect id 重复：${e.id}`);
      else seen.add(e.id);
      if (!e.assert) errs.push(`[${where}] expect ${e.id || '?'} 缺 assert`);
      if (e.observe) errs.push(...validateObserve(e.observe, `[${where}] ${e.id || '?'}`, loadOps()));
    }
  });
  // 主张：标题/摘要里说出口的每句话都要落到断言上（否则标题里承诺的行为可能根本没有断言去验）
  walkClaims(c.claims, ({ cl }) => {
    if (!cl.text) errs.push('claims 有一条缺 text');
    if (!(cl.proved_by || []).length && !(cl.children || []).length) errs.push(`claim「${cl.text}」既没有 proved_by 也没有下一层 children`);
    for (const id of cl.proved_by || []) if (!seen.has(id)) errs.push(`claim「${cl.text}」的 proved_by ${id} 不是本用例的断言`);
  });
  return errs;
}

// ---- coverage (CTM 最小准则：每个 class 至少被一条路径覆盖) ----
function coverage(c) {
  const cls = c.classifications || {};
  const hit = {}; for (const k of Object.keys(cls)) hit[k] = Object.fromEntries(cls[k].map(v => [v, 0]));
  walk(c.tree, n => { for (const [k, v] of Object.entries(n.tags || {})) if (hit[k] && hit[k][v] !== undefined) hit[k][v]++; });
  const uncovered = [];
  for (const [k, m] of Object.entries(hit)) for (const [v, n] of Object.entries(m)) if (n === 0) uncovered.push(`${k}=${v}`);
  return { hit, uncovered };
}

// ---- result store ----
function runDir(run) { return join(RUNS, run); }
function resultPath(run) { return join(runDir(run), 'result.json'); }
function loadResult(run) {
  const p = resultPath(run);
  if (!existsSync(p)) die(`run 无 result.json：${p}（先 acceptkit run）`);
  return JSON.parse(readFileSync(p, 'utf8'));
}
// 存结论时顺手记时间线：运行第一次落盘记开始，每条断言的结论（状态或实际值）一变就记这一刻、是机判还是手记。
// 用时、重复跑在哪儿花时间（acceptkit timing / tune）都从这里算 —— 以前没记，只能拿证据文件的修改时间去猜
function saveResult(run, r) {
  const p = resultPath(run), now = new Date().toISOString(), ev = [];
  let old = null; try { old = JSON.parse(readFileSync(p, 'utf8')); } catch { /* 第一次落盘 */ }
  if (!old) { r.created_at ??= now; ev.push({ at: now, kind: 'created' }); }
  for (const [id, v] of Object.entries(r.results || {})) {
    const o = old?.results?.[id];
    if (!v || ((o?.status || 'todo') === v.status && (o?.actual || '') === (v.actual || ''))) continue;
    v.at = now;
    ev.push({ at: now, id, status: v.status, how: process.env.ACCEPTKIT_REPLAY ? 'replay' : v.observed?.at && Math.abs(Date.parse(now) - Date.parse(v.observed.at)) < 120e3 ? 'observe' : 'record' });
  }
  if (ev.length) r.timeline = [...(r.timeline || []), ...ev].slice(-3000);
  writeFileSync(p, JSON.stringify(r, null, 2));
}
// 断言有了结论（pass / fail / na）：本运行、以及同一用例更早运行上卡这条断言的阻塞，由工具关掉（record 和 observe 共用）
function closeBlockersOn(run, r, c, id, status) {
  const seqOf = x => { try { return JSON.parse(readFileSync(resultPath(x), 'utf8')).run_seq || 0; } catch { return Infinity; } };
  const closed = closeBlockersFor(ROOT, { demand: demandOfRun(ROOT, r, c), run, caseName: r.case, expect: id, status,
    earlier: x => seqOf(x) < (r.run_seq || 0) });
  if (closed.length) console.error(`   📮 ${closed.map(b => b.id).join(' ')} 已由工具关闭：${id} 记成了 ${status}，不再算阻塞`);
}

// 同一 case 的历史 run（扫 runs/*/result.json，按 run_seq 升序）——用来把多次跑挂成链，知道用例最终状态。
function priorRunsForCase(caseId, exceptRun) {
  if (!existsSync(RUNS)) return [];
  const out = [];
  for (const d of readdirSync(RUNS)) {
    if (d === exceptRun) continue;
    const p = join(RUNS, d, 'result.json');
    if (!existsSync(p)) continue;
    try { const r = JSON.parse(readFileSync(p, 'utf8')); if (r.case === caseId) out.push(r); } catch { /* skip */ }
  }
  return out.sort((a, b) => (a.run_seq || 0) - (b.run_seq || 0));
}

// 节点聚合状态：任一 fail→fail；有 blocked→blocked；全 pass→pass；有 todo→todo；否则 skip
function nodeStatus(node, res) {
  const st = [];
  walk([node], n => (n.expect || []).forEach(e => st.push(res.results[e.id]?.status || 'todo')));
  if (st.includes('fail')) return 'fail';
  if (st.includes('blocked')) return 'blocked';
  if (st.includes('todo')) return 'todo';           // 有未记录 → 进行中
  if (st.length && st.every(s => s === 'pass')) return 'pass';
  if (st.includes('pass')) return 'pass';
  return st.length && st.every(s => s === 'na') ? 'na' : 'skip';
}


// ---- demands（看板的一级组织单位）----
// 扫所有 case 收集已存在的需求，用来：① `acceptkit demands` 列出；② new/probe 复用已有 id 时补全 title。
function knownDemands() { return loadDemands(ROOT); }   // 需求登记表 state/demands.json，不再从用例文件收集

// 用例资产视图：用例是【资产】（操作树+断言），run 是【一次执行】。两者分开看。
function cmdCases() {
  if (!existsSync(CASES)) { console.log('（还没有用例）'); return; }
  const { opt } = parseArgs(process.argv.slice(3));
  const want = opt.platform ? String(opt.platform) : null;
  if (want && !RUNTIME_PLATFORMS.includes(want)) die(`--platform 只能是 ${RUNTIME_PLATFORMS.join('|')}`);
  const ops = loadOps(); const plans = allPlans(ROOT); const reg = knownDemands();
  const files = readdirSync(CASES).filter(f => f.endsWith('.case.json')).sort();
  // 分组按「被哪些评审单引用」，一条用例可以出现在多个需求下；谁都没引用的单列
  const byDemand = new Map(); let shown = 0;
  for (const f of files) {
    let c; try { c = JSON.parse(readFileSync(join(CASES, f), 'utf8')); } catch { continue; }
    const ap = applicability(c, ops, CFG);
    if (want && !ap[want].ok) continue;
    shown++;
    let nodes = 0; try { walk(c.tree || [], () => nodes++); } catch { /* skip */ }
    const exp = (() => { try { return allExpects(c).length; } catch { return 0; } })();
    const runs = priorRunsForCase(c.case, null);
    const last = runs.length ? runs[runs.length - 1] : null;
    const refs = demandsReferencing(ROOT, c.case, plans);
    const row = { id: c.case, kind: c.kind || 'acceptance', nodes, exp, runN: runs.length, plat: fmtApplicability(ap),
                  origin: c.origin?.id || '', last: last ? `${last.verdict || last.status || '?'} @${last.run}` : '未跑过' };
    const keys = refs.length ? [...new Set(refs.map(x => x.demand))] : ['（未被任何评审单引用）'];
    for (const k of keys) {
      if (!byDemand.has(k)) byDemand.set(k, { title: reg.get(k)?.title || (k.startsWith('（') ? '用例是资产；要用它就把它加进某条需求的评审单' : ''), rows: [] });
      byDemand.get(k).rows.push(row);
    }
  }
  for (const [id, d] of [...byDemand.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))) {
    console.log(`\n${id}  ${d.title}`);
    for (const r of d.rows) {
      console.log(`   ${r.id.padEnd(34)} ${r.kind.padEnd(11)} ${String(r.nodes).padStart(2)}节点/${String(r.exp).padStart(2)}断言  跑过${String(r.runN).padStart(2)}次  ${r.plat}  最近: ${r.last}${r.origin ? `  出处:${r.origin}` : ''}`);
    }
  }
  console.log(`\n共 ${shown} 条用例${want ? `（只列在 ${PLATFORM_LABEL[want]} 上可执行的）` : ''}。平台列是算出来的：声明了该平台 且 用到的操作在该平台有配方。`);
  console.log('（用例 = 资产；一条用例可被多条需求的评审单引用；run = 一次为某条需求做的执行。）');
}

function cmdDemands({ opt = {} } = {}) {
  const ds = knownDemands(); const plans = allPlans(ROOT);
  if (!ds.size && !plans.length) { console.log('（还没有任何需求；acceptkit plan new <D-id> --title "…" 建第一条）'); return; }
  const ids = [...new Set([...ds.keys(), ...plans.map(p => p.demand)])].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const showAll = !!opt.all;
  const active = [], archived = [];
  for (const id of ids) {
    const d = ds.get(id);
    (isDemandActive(d) ? active : archived).push(id);
  }
  const fmt = id => {
    const d = ds.get(id), p = plans.find(x => x.demand === id);
    const n = p ? planCaseSet(p).size : 0;
    const pst = !p ? '无评审单' : p.approved_at ? `已批准 v${p.revision}` : `未批准 v${p.revision}`;
    const dst = demandStatus(d);
    const tag = dst === 'active' ? '' : `[${DEMAND_STATUS_LABEL[dst] || dst}${d?.superseded_by ? ` → ${d.superseded_by}` : ''}] `;
    return `  ${id.padEnd(6)} ${String(n).padStart(2)} 个用例  ${pst.padEnd(9)} ${p?.platform ? `[${p.platform}] ` : ''}${tag}${d?.title || p?.title || ''}`;
  };
  console.log(`进行中的需求（${active.length}）：`);
  for (const id of active) console.log(fmt(id));
  if (archived.length) {
    if (showAll) {
      console.log(`\n已归档的需求（${archived.length}）：`);
      for (const id of archived) console.log(fmt(id));
    } else {
      console.log(`\n（另有 ${archived.length} 条已结案 / 已接替 / 已取消的需求，加 --all 查看；体检：acceptkit demand audit）`);
    }
  }
  console.log('\n需求↔用例的关系只在评审单里：acceptkit plan add-case <D> --surface <S> --reuse a,b / --new c');
}

// 需求生命周期与身份绑定：locate / bind / close / reopen / handover / audit
async function cmdDemand({ pos, opt }) {
  const sub = pos[0] || die('用法：acceptkit demand <locate|bind|close|reopen|handover|audit> [需求] [...]');

  const emit = obj => { if (JSON_MODE) return obj; console.log(JSON.stringify(obj, null, 2)); };

  if (sub === 'locate') {
    const repoList = asList(opt.repo).map(x => { const [name, ...q] = String(x).split('='); return q.length ? { name, path: q.join('=') } : { name: '', path: name }; }).filter(r => r.path);
    const res = await locateDemandForCwd(ROOT, {
      cwd: opt.cwd ? String(opt.cwd) : process.cwd(),
      repos: repoList,
      worktrees: asList(opt.worktree),
      refs: asList(opt.ref),
      platform: opt.platform ? String(opt.platform) : null,
      title: opt.title ? String(opt.title) : '',
      pack: PACK,
      cfg: CFG,
      userCfg: readUserConfig(),
      helpers: HELPERS,
    });
    if (opt.json || JSON_MODE) return emit({ kind: 'demand_locate', ...res });
    for (const w of res.warnings) console.error(`⚠️  ${w}`);
    if (!res.matches.length) {
      console.log(`未匹配到已有需求（worktrees: ${res.worktrees.join('、') || '无'}${res.refs.length ? `；refs: ${res.refs.join('、')}` : ''}）`);
      return;
    }
    console.log(`匹配到 ${res.matches.length} 条需求（进行中 ${res.activeMatches.length} / 历史 ${res.historicalMatches.length}）：`);
    for (const m of res.matches) {
      const st = DEMAND_STATUS_LABEL[m.status] || m.status;
      console.log(`  ${m.active ? '●' : '○'} ${m.id.padEnd(6)} [${st}${m.superseded_by ? ` → ${m.superseded_by}` : ''}] ${m.title}`);
      console.log(`           匹配依据：${m.reasons.join('；')}`);
    }
    return;
  }

  if (sub === 'bind') {
    const D = String(pos[1] || die('用法：acceptkit demand bind <需求> [--worktree <路径>...] [--ref <外部标识>...]'));
    const wts = asList(opt.worktree).map(normalizeWorktreePath).filter(Boolean);
    const refs = asList(opt.ref);
    if (!wts.length && !refs.length) die('至少给一个 --worktree <路径> 或 --ref <外部标识>');
    const plan = loadPlan(ROOT, D);
    if (!knownDemands().has(D) && !plan) die(`没有需求 ${D}`);
    const cur = bindDemand(ROOT, D, { worktrees: wts, refs, title: plan?.title || D });
    if (opt.json || JSON_MODE) return emit({ kind: 'demand_bind', demand: D, worktrees: cur.worktrees || [], refs: cur.refs || [] });
    console.log(`✓ ${D} 已绑定：worktrees=[${(cur.worktrees || []).join(', ')}] refs=[${(cur.refs || []).join(', ')}]`);
    return;
  }

  if (sub === 'close') {
    const D = String(pos[1] || die('用法：acceptkit demand close <需求> --status completed|superseded|cancelled [--superseded-by <新需求>] [--by <确认人>] --why "<理由>"'));
    const st = String(opt.status || '');
    if (!['completed', 'superseded', 'cancelled'].includes(st)) die('--status 只能是 completed | superseded | cancelled');
    const supBy = opt['superseded-by'] ? String(opt['superseded-by']) : null;
    if (st === 'superseded') {
      if (!supBy) die('关闭为 superseded 必须给 --superseded-by <接替它的需求>');
      if (!knownDemands().has(supBy) && !loadPlan(ROOT, supBy)) die(`接替需求 ${supBy} 不存在`);
    }
    const why = String(opt.why || opt.quote || '').trim();
    if (why.length < 4) die('关闭需求必须给 --why "<理由>"（至少 4 个字）');
    const by = opt.by ? String(opt.by).trim() : null;
    const plan = loadPlan(ROOT, D);
    if (!knownDemands().has(D) && !plan) die(`没有需求 ${D}`);
    const cur = closeDemand(ROOT, D, { status: st, by, why, supersededBy: supBy, title: plan?.title || D });
    if (st === 'superseded' && supBy) {
      const nextPlan = loadPlan(ROOT, supBy);
      if (nextPlan && !nextPlan.supersedes) { nextPlan.supersedes = D; savePlan(ROOT, nextPlan); }
      registerDemand(ROOT, { id: supBy, title: nextPlan?.title || supBy, supersedes: D });
    }
    if (opt.json || JSON_MODE) return emit({ kind: 'demand_close', demand: D, status: cur.status, superseded_by: cur.superseded_by || null, close_why: cur.close_why || '' });
    console.log(`✓ 需求 ${D} 已关闭（${DEMAND_STATUS_LABEL[cur.status]}${cur.superseded_by ? ` → ${cur.superseded_by}` : ''}）：${cur.close_why}`);
    return;
  }

  if (sub === 'reopen') {
    const D = String(pos[1] || die('用法：acceptkit demand reopen <需求> --why "<理由>"'));
    const why = String(opt.why || opt.quote || '').trim();
    if (why.length < 4) die('重开需求必须给 --why "<理由>"（至少 4 个字）');
    const cur = reopenDemand(ROOT, D, { by: opt.by ? String(opt.by) : null, why });
    if (opt.json || JSON_MODE) return emit({ kind: 'demand_reopen', demand: D, status: cur.status });
    console.log(`✓ 需求 ${D} 已重新打开（active）：${why}`);
    return;
  }

  if (sub === 'handover') {
    const oldD = String(pos[1] || die('用法：acceptkit demand handover <旧需求> [--for <接替需求>] --case <用例> --action carried|retired|dropped [--target <新用例>] --why "<理由>"'));
    const dMeta0 = knownDemands().get(oldD);
    const oldPlan = loadPlan(ROOT, oldD);
    const successor = opt.for ? String(opt.for).trim() : (dMeta0?.superseded_by || worktreePeersOf(ROOT, oldD).find(p => p.relation === 'newer')?.id || null);

    // 尝试自动收口：当旧需求仍活跃且所有未退役旧用例都已落账（且所有 dropped 均已经 owner 确认）时，工具自动把旧需求收口为 superseded，全程无需 owner 手动点按钮
    const tryAutoClose = () => {
      if (!successor) return false;
      const latestMeta = knownDemands().get(oldD);
      if (latestMeta && !isDemandActive(latestMeta)) return false;
      const nextPlan = loadPlan(ROOT, successor);
      const nextCases = nextPlan ? planCases(nextPlan) : new Set();
      const hoByCase = new Map((latestMeta?.handover || []).map(x => [x.case, x]));
      const oldActive = oldPlan ? [...planCases(oldPlan)].filter(n => !nextCases.has(n) && !tryLoadCase(n)?.retired) : [];
      const allAccounted = oldActive.every(n => {
        const h = hoByCase.get(n);
        return h && (h.action === 'carried' || h.action === 'retired' || (h.action === 'dropped' && !!h.approved_by));
      });
      if (!allAccounted) return false;
      closeDemand(ROOT, oldD, {
        status: 'superseded',
        by: opt.by ? String(opt.by) : 'acceptkit',
        why: `已由 ${successor} 自动完成覆盖对账并收口（无未批准的覆盖缩水）`,
        supersededBy: successor,
        title: oldPlan?.title || latestMeta?.title || oldD,
      });
      if (nextPlan && !nextPlan.supersedes) { nextPlan.supersedes = oldD; savePlan(ROOT, nextPlan); }
      registerDemand(ROOT, { id: successor, title: nextPlan?.title || successor, supersedes: oldD });
      return true;
    };

    // 空旧单（无未退役旧用例）直接收口
    if (opt.finish) {
      if (!successor) die('--finish 需要指定接替需求 --for <新需求>');
      const closed = tryAutoClose();
      if (!closed) die(`${oldD} 还有未落账的旧用例或待 owner 确认的放弃项，暂不能自动收口`);
      if (opt.json || JSON_MODE) return emit({ kind: 'demand_handover', demand: oldD, auto_closed: true, superseded_by: successor });
      console.log(`✓ ${oldD} 已自动收口为「已被 ${successor} 接替」，无需打扰 owner`);
      return;
    }

    const caseName = String(opt.case || die('缺 --case <旧用例名>'));

    // owner 拍板某条 dropped 用例（同意放弃 / 退回补进新需求）
    if (opt['confirm-drop'] || opt['reject-drop']) {
      const by = String(opt.by || '').trim();
      const quote = String(opt.quote || opt.why || '').trim();
      if (!by || SELF_DECIDER.test(by)) die('确认/拒绝放弃必须由 owner 拍板：--by "<owner>" --quote "<原话>"');
      if (quote.length < 4) die('需要写明原话：--quote "<原话>"');
      if (opt['reject-drop']) {
        removeHandover(ROOT, oldD, caseName);
        if (opt.json || JSON_MODE) return emit({ kind: 'demand_handover', demand: oldD, case: caseName, rejected_drop: true });
        console.log(`↩ 已退回 ${oldD}/${caseName} 的放弃建议（${by}：${quote}），执行者需把对应验证补进 ${successor || '当前需求'} 或重新对账`);
        return;
      }
      const prev = (dMeta0?.handover || []).find(x => x.case === caseName);
      const cur = recordHandover(ROOT, oldD, {
        case: caseName,
        action: 'dropped',
        why: prev?.why || quote,
        approved_by: by,
        approved_quote: quote,
        approved_at: new Date().toISOString(),
      });
      const autoClosed = tryAutoClose();
      if (opt.json || JSON_MODE) return emit({ kind: 'demand_handover', demand: oldD, case: caseName, action: 'dropped', approved_by: by, auto_closed: autoClosed, superseded_by: autoClosed ? successor : null, handover: cur.handover });
      console.log(`✓ ${by} 已确认放弃 ${oldD}/${caseName}（${quote}）${autoClosed ? `；${oldD} 已全部收口并自动归档为由 ${successor} 接替` : ''}`);
      return;
    }

    const action = String(opt.action || '');
    if (!['carried', 'retired', 'dropped'].includes(action)) die('--action 只能是 carried（由新用例承接）| retired（已过时，同步退役资产）| dropped（明确不再验，需 owner 确认）');
    const why = String(opt.why || '').trim();
    if (why.length < 4) die('交接必须写 --why "<理由>"');
    const target = opt.target ? String(opt.target).trim() : null;
    if (action === 'carried') {
      if (!target) die('--action carried 必须给 --target <承接用例名>（或 <新需求>/<用例名>）');
      const targetCase = target.includes('/') ? target.split('/').pop() : target;
      if (successor) {
        const np = loadPlan(ROOT, successor);
        if (np && !planCases(np).has(targetCase)) die(`--target ${targetCase} 不在接替需求 ${successor} 的评审单里`);
      }
    }
    const cur = recordHandover(ROOT, oldD, { case: caseName, action, target, why });
    // retired 同步退役旧用例资产，防止后续需求误复用
    if (action === 'retired') {
      const cf = casePath(caseName);
      if (existsSync(cf)) {
        const c = JSON.parse(readFileSync(cf, 'utf8'));
        c.retired = { at: new Date().toISOString(), why, ...(target ? { replaced_by: target } : {}), from_demand: oldD };
        writeFileSync(cf, JSON.stringify(c, null, 2) + '\n');
      }
    }
    const autoClosed = tryAutoClose();
    if (opt.json || JSON_MODE) return emit({ kind: 'demand_handover', demand: oldD, case: caseName, action, target, auto_closed: autoClosed, superseded_by: autoClosed ? successor : null, handover: cur.handover });
    console.log(`✓ 已登记 ${oldD}/${caseName} 交接去向：${action}${target ? ` → ${target}` : ''}（${why}）${action === 'retired' ? '；旧用例资产已标记 retired' : ''}${autoClosed ? `\n↻ ${oldD} 的全部旧用例已完成无缩水对账，已自动收口归档为「已被 ${successor} 接替」` : action === 'dropped' ? `\n⏳ 放弃旧用例属于缩范围，已自动转成 ${successor || '当前需求'} 的待确认项交 owner 拍板` : ''}`);
    return;
  }

  if (sub === 'audit') {
    const dm = knownDemands();
    const plans = allPlans(ROOT);
    const items = [];
    for (const p of plans) {
      const d = dm.get(p.demand);
      if (!isDemandActive(d)) continue;
      let cards = [];
      try { cards = nextCards(ROOT, p.demand, { planErrors: () => [] }); } catch { /* 忽略损坏单 */ }
      const peers = worktreePeersOf(ROOT, p.demand, { demandsMap: dm, plans });
      const stalled = cards.filter(c => c.kind === 'stalled').length;
      const attn = cards.filter(c => c.kind === 'attention').length;
      const exec = cards.length - attn;
      const flags = [];
      if (peers.length) flags.push(`同 worktree/外部标识另有活跃需求：${peers.map(x => x.id).join('、')}`);
      if (!cards.length) flags.push('队列已清零，可结案（completed）');
      else if (stalled) flags.push(`存在 ${stalled} 条停滞运行`);
      if (flags.length) items.push({ demand: p.demand, title: d?.title || p.title || p.demand, approved: !!p.approved_at, attn, exec, stalled, peers: peers.map(x => x.id), flags });
    }
    if (opt.json || JSON_MODE) return emit({ kind: 'demand_audit', total_active: plans.filter(p => isDemandActive(dm.get(p.demand))).length, items });
    console.log(`需求体检：发现 ${items.length} 条活跃需求值得关注`);
    for (const it of items) {
      console.log(`  · ${it.demand.padEnd(8)} ${it.title.slice(0, 48)}`);
      for (const f of it.flags) console.log(`      - ${f}`);
    }
    return;
  }

  if (sub === 'optimize') {
    const targetDemand = pos[1] ? String(pos[1]).trim() : null;
    const res = await optimizeProject(ROOT, {
      demand: targetDemand,
      force: !!opt.force,
      dryRun: !!opt['dry-run'],
      semantic: !opt['no-semantic'],
      blockers: !opt['no-blockers'],
    });
    if (opt.json || JSON_MODE) return emit({ kind: 'demand_optimize', ...res });
    if (!res.deterministic.length && !res.semantic.length && !(res.blockers || []).length) {
      console.log('✓ 没有待自动整理的内部状态');
      return;
    }
    for (const d of res.deterministic) {
      if (d.carriedByReplaces || d.autoClosed) {
        console.log(`✓ [确定性收敛] ${d.oldD} → ${d.newD}：自动替换 ${d.carriedByReplaces} 条${d.autoClosed ? '，已自动归档' : ''}`);
      }
    }
    for (const s of res.semantic) {
      if (s.skipped) console.log(`⏭️  [跳过] ${s.oldD} → ${s.newD}（${s.skipped}）`);
      else if (s.dryRun) console.log(`🔍 [dry-run] ${s.oldD} → ${s.newD}：待比对 ${s.unaccounted.length} 条旧用例（宿主：${s.host || '未检测到'}）`);
      else if (!s.ok) console.log(`✗ [失败] ${s.oldD} → ${s.newD}：${s.error}`);
      else console.log(`✓ [自动对账] ${s.oldD} → ${s.newD}（${s.host}）：落账 ${s.applied.length} 条，拟放弃 ${s.droppedCount} 条${s.autoClosed ? ' → 已自动归档' : s.droppedCount ? ` → 已转 ${s.newD} 请 owner 拍板` : ''}`);
    }
    for (const b of res.blockers || []) {
      if (b.skipped) console.log(`⏭️  [阻塞跳过] ${b.demand}（${b.skipped}）`);
      else if (b.dryRun) console.log(`🔍 [阻塞 dry-run] ${b.demand}：待分流 ${b.groups} 组阻塞（宿主：${b.host || '未检测到'}）`);
      else if (!b.ok) console.log(`✗ [阻塞分流失败] ${b.demand}：${b.error}`);
      else console.log(`✓ [阻塞分流] ${b.demand}（${b.host}）：升级为 owner 决策 ${b.escalated.length} 组${b.rejected?.length ? `，驳回不合格草稿 ${b.rejected.length} 组` : ''}`);
    }
    return;
  }

  die('用法：acceptkit demand <locate|bind|close|reopen|handover|audit|optimize> [需求] [...]');
}

// 从命令行解析 demand；已知 id 可只给 id（自动补 title/desc）。缺失即报错并给出可用 id 列表。
function resolveDemand(opt, forWhat) {
  const known = knownDemands();
  const id = opt.demand;
  if (!id) {
    const list = [...known.entries()].map(([k, v]) => `  ${k}  ${v.title}`).join('\n');
    die(`${forWhat} 必须指定需求：--demand <id> [--demand-title "…"] [--demand-desc "…"]\n`
      + `没有需求归档的用例跑完了在看板需求视图里看不到（这就是它必填的原因）。\n`
      + (list ? `现有需求：\n${list}\n（复用其一只给 --demand <id> 即可）` : '（目前还没有需求，新建时请一并给 --demand-title）'));
  }
  if (known.has(id) && !opt['demand-title']) return known.get(id);
  const title = opt['demand-title'];
  if (!title) die(`需求 ${id} 是新的，必须同时给 --demand-title "…"（一句话说清这条需求要验什么）`);
  return registerDemand(ROOT, { id, title, desc: opt['demand-desc'] || title });
}

// 把一条用例加进某需求评审单的某个改动面（new/add-case/probe 共用）。已批准的单子要 --why 并升修订。
function addCaseToPlan(demandId, sid, caseName, how, opt) {
  const plan = loadPlan(ROOT, demandId);
  if (!plan) die(`需求 ${demandId} 还没有评审单 —— 先 acceptkit plan new ${demandId} --title "…" [--platform ios|android]`);
  let sf = plan.surfaces.find(x => x.id === sid);
  if (!sf) {
    if (!opt.change) die(`评审单 ${demandId} 里没有改动面 ${sid}；新建它要带 --change "<这条改动面是什么>"（现有：${plan.surfaces.map(x => x.id).join(' ') || '无'}）`);
    sf = { id: sid, change: String(opt.change), reuse: [], new: [], ops: [], note: '' }; plan.surfaces.push(sf);
  }
  if (plan.approved_at) {
    if (!opt.why) die(`评审单 ${demandId} 已批准（v${plan.revision}），往里加用例必须带 --why "<为什么现在才加>"`);
    plan.revision += 1;
    plan.history.push({ revision: plan.revision, at: new Date().toISOString(), by: opt.by ? String(opt.by) : null, change: `${sid}: +${caseName}（${how}）—— ${opt.why}` });
    plan.fingerprints ||= caseFingerprints(CASES, plan);   // 没钉过指纹的旧单子：先记下批过哪些，它们照常跑
    plan.approved_at = null; plan.approved_by = null;
    console.log(`↻ 评审单 ${demandId} 升到 v${plan.revision}：新加的 ${caseName} 等 Owner 批准；已批过的 ${approvedCases(plan).size} 条照常跑`);
  }
  sf[how] = [...new Set([...(sf[how] || []), caseName])];
  savePlan(ROOT, plan);
  console.log(`📎 ${caseName} 已加进 ${demandId} 评审单 ${sid}（${how}）`);
  return plan;
}

// ================= commands =================
function cmdNew({ pos }) {
  const name = pos[0] || die('用法：acceptkit new <case-id> --demand <D-id> --surface <S-id> --platform ios|android|both [--host <宿主>] [--change "…"]');
  const { opt } = parseArgs(process.argv.slice(3));
  const demand = resolveDemand(opt, '新建用例');
  const p = casePath(name);
  if (existsSync(p)) die(`已存在：${p}`);
  const plan = loadPlan(ROOT, demand.id) || die(`需求 ${demand.id} 还没有评审单 —— 用例是为某条改动面写的，先 acceptkit plan new ${demand.id}`);
  const sid = opt.surface ? String(opt.surface) : die(`缺 --surface <S-id>：这条用例覆盖评审单 ${demand.id} 的哪条改动面（现有：${plan.surfaces.map(x => x.id).join(' ') || '无，带 --change 新建'}）`);
  const platform = opt.platform ? String(opt.platform) : plan.platform;
  if (!platform) die(`缺 --platform ${PLATFORMS.join('|')}（评审单 ${demand.id} 也没声明平台）`);
  if (!PLATFORMS.includes(platform)) die(`--platform 只能是 ${PLATFORMS.join('|')}`);
  const tpl = PACK.newCaseTemplate ? PACK.newCaseTemplate({ name, platform, host: opt.host, demand }) : {
    case: name, title: `TODO 标题（${name}）`,
    platform, ...(opt.host ? { host: String(opt.host) } : {}),
    origin: { id: demand.id, title: demand.title },   // 出处：第一次为哪条需求写的。不参与分组/筛选
    classifications: CFG.newCase?.classifications || {   // 切面(CTM)：按需增删
      carrier: ['app', 'web', 'static'],
    },
    tree: [{
      op: '操作A（如：确认开关取值）', tags: { carrier: 'static' },
      expect: [{ id: 'E1', assert: '预期a（人话：看到什么算对）' }],
      children: [{
        op: '操作B（如：在 App 里触发某个场景）', tags: { carrier: 'app' },
        expect: [{ id: 'E2', assert: '预期b' }],
      }],
    }],
  };
  if (!existsSync(CASES)) mkdirSync(CASES, { recursive: true });
  writeFileSync(p, JSON.stringify(tpl, null, 2));
  addCaseToPlan(demand.id, sid, name, 'new', opt);
  console.log(`✍️  用例骨架 → ${p}\n   编辑后跑：acceptkit validate ${name}\n\n${standardSummary(PACK.qualityRules || [])}`);
}

// 用例质量：新增 / 改过的用例按 core/case-quality.mjs 的标准检查；项目特有规则来自 pack.qualityRules
// 带上操作库：Q21（界面上验的断言要用界面通道读）要看配方的 exec。以前这里不传，validate / plan check / run 前检查
// 从来不跑 Q21 —— 实测一个需求里十几条界面断言配着 shell 配方，看板上一直「证据不全」，没有任何检查提示过。
const caseQuality = c => qualityOf(ROOT, c, { packRules: PACK.qualityRules || [], extraKeys: CFG.quality?.extraKeys, cfg: CFG.quality || {}, hosts: CFG.hosts || {}, ops: loadOps(), cfgSets: loadConfigSets(ROOT) });

function cmdValidate({ pos }) {
  const c = loadCase(pos[0] || die('用法：acceptkit validate <case>'));
  const errs = validate(c);
  if (errs.length) { console.error(`❌ ${errs.length} 处问题：`); errs.forEach(e => console.error('   · ' + e)); process.exit(1); }
  const q = caseQuality(c);
  console.log(formatFindings(c.case, q));
  if (q.uninitialized) console.log('   （项目还没登记质量基线，以上只提示不拦：acceptkit doctor --fix）');
  if (q.block.length) { console.error(`❌ ${q.block.length} 处不达标，不能进评审单批准、不能开跑（确属例外：在断言上写 quality_waive）`); process.exit(1); }
  const exp = allExpects(c); let nodes = 0; walk(c.tree, () => nodes++);
  console.log(`✅ ${c.case} 合法：${nodes} 节点 / ${exp.length} 断言 / ${Object.keys(c.classifications || {}).length} 切面`);
}

// 整理一条用例给人读的那一层：断言原文里堆着的修订记录机械挪进 history（一字不改，批准后改也直接通过），
// 再看结论树缺不缺。结论树每层叫什么是写用例的人的事：工具只按操作树列出骨架和还没挂上的断言，不替他起名
function cmdTidy({ pos, opt }) {
  const c = loadCase(pos[0] || die('用法：acceptkit tidy <case> [--write]'));
  const path = c._path, raw = readFileSync(path, 'utf8');
  let split = 0; const still = [];
  walk(c.tree, n => { n.expect = (n.expect || []).map(e => { const x = splitAssert(e); if (x) split++; const y = x || e;
    if (checkCase({ case: c.case, tree: [{ op: '', expect: [y] }] }).some(f => f.rule === 'Q28')) still.push(`${y.id}「${String(y.assert).slice(0, 40)}${String(y.assert).length > 40 ? '…' : ''}」`);
    return y; }); });
  const lines = [`用例 ${c.case}：${allExpects(c).length} 条断言，${split} 条的修订记录挪进了 history（一字不改）`];
  if (still.length) lines.push(`还不是一句人话的 ${still.length} 条 —— 要写用例的人改写：assert 换成「功能坏了这条会不会失败」的一句话，旧正文整段挪进 detail（改写是改意思：批准后改要 plan recheck 写理由，旧结论作废重测）：`, ...still.slice(0, 12).map(x => '   · ' + x), ...(still.length > 12 ? [`   … 另 ${still.length - 12} 条`] : []));
  const q29 = checkCase(c).filter(f => f.rule === 'Q29' || f.rule === 'Q30');
  if (q29.length) {
    lines.push('结论树：', ...q29.map(f => `   · ${f.rule} ${f.at}：${f.msg}`));
    if (!(c.claims || []).length) {
      // 骨架按操作树第一层分组（只有一个根时往下一层）—— 只是起点，分组名留空，由写用例的人填「这一组要证明什么」
      const top = (c.tree || []).length === 1 && (c.tree[0].children || []).length ? c.tree[0].children : (c.tree || []);
      const ids = n => [...(n.expect || []), ...(n.children || []).flatMap(k => ids(k))].map(e => e.id);
      lines.push('   骨架（按操作树分组，text 留空待填；同一类的几组可以合并成一层）：',
        JSON.stringify(top.filter(n => ids(n).length).map(n => ({ text: '', proved_by: ids(n), _op: String(n.op || '').slice(0, 30) })), null, 1).split('\n').map(l => '   ' + l).join('\n'));
    }
  }
  if (opt.write && split) {
    const indent = (/^\{\n([ \t]+)"/.exec(raw) || [, '  '])[1];
    const { _path, ...out } = c; writeFileSync(path, JSON.stringify(out, null, indent) + '\n');
    lines.push(`已写回 ${path}`);
  } else if (split) lines.push('（没写文件：加 --write 写回）');
  console.log(lines.join('\n'));
}

// 执行缓存回放：照这条用例上次跑通的动作放一遍，放完跟基准比；差别大就作废缓存、把回放判出的结论退回待测，按正常流程重跑核对
function cmdReplay({ pos, opt = {} }) {
  const run = pos[0] || die('用法：acceptkit replay <运行> [--again --why "<上次作废是工具的毛病，不是被测物变了>"]');
  if (!existsSync(resultPath(run))) die(`没有运行 ${run}`);
  // 上次回放被工具自己的毛病打断（不是被测物变了）：放回作废的缓存、再回放一次。理由留档
  if (opt.again) {
    const why = opt.why && opt.why !== true ? String(opt.why).trim() : die('replay --again 要带 --why：说清上次作废为什么是工具的毛病');
    const rr = loadResult(run);
    if (!rr.replay || rr.replay.ok) die(`运行 ${run} ${rr.replay ? '上次回放是通过的' : '还没回放过'}，不用 --again`);
    const back = RP.restoreDropped(ROOT, rr.case, run);
    if (!back) die('找不到这次作废的缓存（或已经有新缓存了）：照 next 正常做');
    (rr.replay_retries ||= []).push({ ...rr.replay, why_retry: why, at_retry: new Date().toISOString() });
    delete rr.replay; saveResult(run, rr);
    RP.logCache(ROOT, { kind: 'restored', case: rr.case, run, why, from: back });
  }
  const r0 = loadResult(run), cache = RP.loadCache(ROOT, r0.case);
  if (!cache) die(`用例 ${r0.case} 还没有执行缓存（跑通过一次之后自动建）：照 next 正常做`);
  if (r0.replay) die(`运行 ${run} 已经回放过（${r0.replay.ok ? '通过' : '差别大，缓存已作废'}）：照 next 做`);
  if (cache.from_run === run) die('不能拿缓存来源的运行自己回放');
  const before = new Set(Object.entries(r0.results || {}).filter(([, v]) => v?.status !== 'todo').map(([id]) => id));
  const t0 = Date.now();
  console.log(`↻ 回放 ${r0.case} 的执行缓存（来自 ${cache.from_run}，${cache.steps.length} 步）`);
  const res = RP.replay(ROOT, run, cache, argv => { const s = Date.now();
    const x = spawnSync(process.execPath, [process.argv[1], ...argv], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: { ...process.env, ACCEPTKIT_REPLAY: run } });
    console.log(`   ${x.status === 0 ? '✓' : '✗'} ${argv.join(' ').slice(0, 140)}`); if (x.status !== 0) console.log(`     ${String(x.stderr || x.stdout).trim().split('\n').slice(-3).join('\n     ')}`);
    return { status: x.status, ms: Date.now() - s }; }, { device: r0.device?.key || r0.device?.udid || null });
  const r = loadResult(run), cmp = RP.compare(cache, res.done, r), ms = Date.now() - t0;
  r.replay = { from: cache.from_run, at: new Date().toISOString(), ms, ok: !cmp.big, reasons: cmp.reasons };
  if (cmp.big) {
    RP.dropCache(ROOT, r.case, run, cmp.reasons, r);
    // 回放判出来的结论不能算数：退回待测，正常流程重新判（之后 settleCheck 比一次，分出是被测物真变了还是缓存的毛病）
    for (const [id, v] of Object.entries(r.results || {})) if (!before.has(id) && v?.status !== 'todo')
      r.results[id] = { status: 'todo', actual: '', evidence: [], reset: { at: r.replay.at, prev: v.status, why: '执行缓存回放跟上次差别大，回放判出的结论不算数，按正常流程重测核对' } };
    saveResult(run, r);
    console.log(`⚠️ 跟上次差别大，缓存已作废、回放判出的结论退回待测：\n   · ${cmp.reasons.join('\n   · ')}\n   按正常流程重跑核对：照 next 做`);
    return;
  }
  saveResult(run, r);
  RP.logCache(ROOT, { kind: 'replayed', case: r.case, run, ms, steps: cache.steps.length });
  const left = Object.values(r.results || {}).filter(v => v?.status === 'todo').length;
  console.log(`✓ 回放完，跟上次一致（${Math.round(ms / 1000)} 秒）。${left ? `还有 ${left} 条要自己判（手记的那些）：照 next 做` : '全部断言都有结论了：照 next 做复核'}`);
}

// 用时：按需求 / 用例 / 断言（core/timing.mjs）。不给需求看全项目
async function cmdTiming({ pos, opt }) {
  const T = await import('./timing.mjs');
  const t = T.timingReport(ROOT, { demand: pos[0] || null });
  if (opt.json) { console.log(JSON.stringify({ ...t, demands: t.demands, cases: t.cases.slice(0, Number(opt.limit) || 50), asserts: t.asserts.slice(0, Number(opt.limit) || 50) })); return; }
  console.log(T.fmtTiming(t, Number(opt.limit) || 15));
}
// 定期优化包：看板服务每周打一份（tune build），处理它的会话照包里的上下文做，做完 tune done 记下
async function cmdTune({ pos, opt }) {
  const T = await import('./timing.mjs');
  const sub = pos[0] || 'show';
  if (sub === 'build') {
    if (opt['if-due'] && !T.tuneDue(ROOT)) return;   // 看板服务每天问一次：没到期就不打
    const { json, md, pack } = T.tuneBuild(ROOT); console.log(`✓ 优化包 ${pack.id}：${md}\n  （同内容的机器版：${json}）`); return; }
  if (sub === 'done') {
    const id = pos[1] || die('用法：acceptkit tune done <包日期> --note "<做了什么、没做什么、为什么>"');
    if (!opt.note || opt.note === true) die('tune done 要带 --note：下一份包对照着看这次处理的效果');
    try { T.tuneDone(ROOT, id, String(opt.note)); } catch (e) { die(e.message); }
    console.log(`✓ 优化包 ${id} 记为处理完`); return;
  }
  if (sub !== 'show') die('用法：acceptkit tune [show | build [--if-due] | done <包日期> --note "…"]');
  const ps = T.tunePacks(ROOT);
  if (!ps.length) { console.log('还没有优化包：acceptkit tune build'); return; }
  for (const p of ps.slice(-5)) console.log(`${p.done ? '✓' : '·'} ${p.id}  ${p.md}${p.done ? `  处理完：${p.done.note}` : '  未处理'}`);
  if (T.tuneDue(ROOT)) console.log(`距上一份已超过 ${T.TUNE_EVERY_DAYS} 天：acceptkit tune build`);
}

// 运行挂错了需求（例如用 --skip-plan-gate 开在别的需求名下）时改挂回去。
// 挪运行能把一个需求里的失败 / 阻塞挪出视线，所以护栏是硬的：
//  - 用例在原需求的评审单里 → 不能挪（它的结论就是这个需求的，坏了也得留着）；
//  - 目标需求得真认这条用例（用例出处是它，或它的评审单里有）→ 不许挪到随便哪个需求；
//  - 必须写理由；改挂记录留在运行里，原需求台账上的阻塞写明「改挂到哪、为什么」后关掉，没解决的在目标需求重新登记。
function cmdRefile({ pos, opt }) {
  const run = pos[0] || die('用法：acceptkit refile <运行> --demand <目标需求> --why "<为什么挂错了>"');
  const to = opt.demand ? String(opt.demand) : die('refile 要带 --demand <目标需求>');
  const why = opt.why && opt.why !== true ? String(opt.why).trim() : die('refile 要带 --why "<为什么挂错了>"：挪运行会改变两个需求的结论，理由要留档');
  const r = loadResult(run);
  const from = r.demand?.id || r.demand || null;
  if (!from) die(`运行 ${run} 没有需求归属（旧引擎的运行），不用改挂`);
  if (from === to) die(`运行 ${run} 已经挂在 ${to} 下`);
  if (!knownDemands().has(to) && !loadPlan(ROOT, to)) die(`没有需求 ${to}`);
  const fromPlan = loadPlan(ROOT, from);
  if (fromPlan && planCases(fromPlan).has(r.case))
    die(`用例 ${r.case} 在 ${from} 的评审单里：这个运行的结论就是 ${from} 的，不能挪走（坏了也得留着，重跑去修）`);
  const c = tryLoadCase(r.case_ref || r.case);
  const toPlan = loadPlan(ROOT, to);
  const owns = c?.origin?.id === to || (toPlan && planCases(toPlan).has(r.case));
  if (!owns) die(`${to} 不认用例 ${r.case}（用例出处是 ${c?.origin?.id || '没写'}，${to} 的评审单里也没有）：先让 ${to} 的评审单加上它，或改挂到它的出处需求`);
  const at = new Date().toISOString();
  // 阻塞：原台账上写明改挂、关掉；没解决的在目标台账重新登记（编号按目标台账重排）
  const olds = readBlockers(ROOT, from);
  const mine = olds.filter(b => b.run === run);
  const moved = [];
  for (const b of mine) {
    if (!b.resolved) {
      const nb = raiseBlocker(ROOT, { demand: to, run, caseName: b.case, expect: b.expect, kind: b.kind, text: b.text, unlock: b.unlock });
      if (nb) moved.push(`${b.id}→${nb.id}`);
      Object.assign(b, { resolved: true, resolved_by: 'tool', resolved_at: at, resolved_how: `运行 ${run} 改挂到 ${to}（${why}），阻塞转到 ${to} 的台账${nb ? ' ' + nb.id : ''}` });
    }
  }
  if (mine.length) writeBlockers(ROOT, from, olds);
  const dreg = knownDemands().get(to);
  r.refiled = [...(r.refiled || []), { from, to, at, why }];
  r.demand = { id: to, title: dreg?.title || toPlan?.title || to };
  if (r.session && r.session.endsWith(`-${from}`)) r.session = r.session.slice(0, -from.length) + to;
  r.round = attachRunToRound(to, run, r.session) || null;
  saveResult(run, r);
  console.log(`↪️  ${run}：${from} → ${to}（${why}）${moved.length ? `；阻塞转过去 ${moved.join(' ')}` : ''}`);
  return { run, from, to, why, blockers: moved };
}

function cmdCoverage({ pos }) {
  const c = loadCase(pos[0] || die('用法：acceptkit coverage <case>'));
  const { hit, uncovered } = coverage(c);
  console.log(`分类树覆盖（CTM 最小准则：每个类 ≥1 条路径）— ${c.case}`);
  for (const [k, m] of Object.entries(hit)) console.log(`  ${k}: ` + Object.entries(m).map(([v, n]) => `${v}(${n})`).join(' '));
  if (uncovered.length) { console.log(`⚠️  未覆盖：${uncovered.join(', ')}`); process.exit(2); }
  console.log('✅ 每个类均被覆盖');
}

// 这次 run 为哪条需求跑：--demand 显式给；不给就从评审单反查（恰好一条已批准的评审单引用它才自动选）。
// 调查型（probe）不过评审闸，需求取 --demand 或用例出处。
function resolveRunDemand(c, opt) {
  const isProbe = ['probe', 'smoke'].includes(c.kind || 'acceptance');
  if (opt.demand) return String(opt.demand);
  const refs = demandsReferencing(ROOT, c.case);
  const approved = [...new Set(refs.filter(x => x.approved).map(x => x.demand))];
  const any = [...new Set(refs.map(x => x.demand))];
  if (approved.length === 1) return approved[0];
  if (isProbe && c.origin?.id) return c.origin.id;
  if (approved.length > 1) die(`用例 ${c.case} 被 ${approved.length} 条已批准的评审单引用（${approved.join(' ')}）—— 这次为哪条需求跑要说清：acceptkit run ${c.case} --demand <D-id>`);
  if (any.length) die(`用例 ${c.case} 只被未批准的评审单引用（${any.join(' ')}）—— 先 acceptkit plan approve <D> --by <谁>，或 --demand 指定`);
  die(`用例 ${c.case} 没有被任何需求的评审单引用 —— 用例是资产，跑它得先说为哪条需求跑：\n`
    + `   acceptkit plan add-case <D> --surface <S> --reuse ${c.case}   # 引用存量\n   然后 acceptkit run ${c.case} --demand <D>`);
}

function createRun(c, opt = {}) {
  const demandId = resolveRunDemand(c, opt);
  const isProbe = ['probe', 'smoke'].includes(c.kind || 'acceptance');
  // 闸 1：没做过用例评审的需求不许开跑。
  // 症状是「同一个需求 N 条执行记录里用例都不一样」—— 根因是从没有这一步。
  if (isProbe) { /* 调查型不过评审闸：它就是「只是查个 bug / 复现一下」那条路 */ }
  else if (!opt['skip-plan-gate']) { const g = gateRun(ROOT, c, CASES, demandId); if (g) die(g); }
  else console.error(`   ⚠️  --skip-plan-gate：这一轮声明不走用例评审流程（会写进 run.result，报告里看得见）`);
  // 需求执行轮：代码变了就先开新轮做影响评估，再跑 —— 否则这次 run 会被记到旧代码版本名下。
  const roundDrift = isProbe && c.kind !== 'smoke' ? null : roundCodeDrift(demandId);   // 冒烟要打在这一轮的代码上
  if (roundDrift && !opt['allow-stale-round']) die(roundDrift);
  const errs = validate(c);
  if (errs.length) {
    die(`用例不合法，不能开跑（${errs.length} 处）：\n` + errs.map(e => '   · ' + e).join('\n')
      + `\n修好后重跑 acceptkit run ${c.case}`);
  }
  if (!isProbe) { const q = caseQuality(c); if (q.block.length) die(`用例质量不达标，不能开跑：\n${formatFindings(c.case, q)}`); }
  // 评审门槛（docs/case-review.md）：每项都要有盲审、没过期、≥ 2 分；首次跑也要过，不认 --skip-plan-gate。probe 只看能照着做、照着看得出
  { const g = reviewGate(c.case, { mode: isProbe ? 'probe' : 'run', demand: demandId }); if (g) die(g); }
  // 开跑时的评审状态记进这次运行：报告时评审没过或已过期（跑的时候用例和评审对不上）就不能出 PASS
  const reviewAtRun = (() => { try { const st = reviewStatusOf(c.case, { demand: demandId, mode: isProbe ? 'probe' : 'run' }); return { status: st.status, fps: createHash('sha256').update(st.items.map(i => i.fp).join(',')).digest('hex').slice(0, 12), gate: !!getMeta(ROOT, 'review_gate_since') }; } catch { return null; } })();
  // 关联性：同 case 的历史 run 挂成链。run_seq=第几次跑；prev_run=上一次跑的 id。
  const priors = priorRunsForCase(c.case, opt.run || null);
  const runSeq = priors.length + 1;
  const prevRun = priors.length ? priors[priors.length - 1].run : null;
  const run = opt.run || `${new Date().toISOString().slice(0, 10)}-${c.case}-r${runSeq}`;
  if (!existsSync(runDir(run))) mkdirSync(runDir(run), { recursive: true });
  const results = {};
  for (const e of allExpects(c)) results[e.id] = { status: 'todo', actual: '', evidence: [] };
  // 适用版本范围：用例声明了范围的断言，按被测包版本预填 —— ≥ below 记 na，< below 留 todo 照常跑。
  // 不给 --build 就一律留 todo（宁可多跑，不许静默判不适用），并点名哪些断言等着版本信息。
  let build = {};
  try { build = parseBuild(opt.build); } catch (e) { die(e.message); }
  const scopes = scopesOf(c.tree); const unknownScoped = [];
  for (const [id, sc] of Object.entries(scopes)) {
    const j = judge(sc, build);
    if (j.state === 'na') results[id] = { status: 'na', auto_na: true, evidence: [],
      na_since: { component: sc.component, version: sc.below },
      actual: `版本不适用（建 run 时按用例声明的范围自动判定）：被测包 ${sc.component}@${j.version} ≥ ${sc.below}。${sc.why}` };
    else if (j.state === 'unknown') unknownScoped.push(id);
  }
  { const p0 = runtimePlatform(c, null); const naP = prefillPlatformNa(results, c, p0);
    if (naP.length) console.error(`   ⏭️  ${naP.join(' ')} 声明只适用别的平台，本轮跑在 ${p0}：建 run 时记 na`); }
  if (unknownScoped.length) console.error(`   ⚠️  ${unknownScoped.length} 条断言声明了适用版本范围，但没给 --build 里对应组件的版本 —— 全部留 todo（照常要跑）：${unknownScoped.slice(0, 12).join(' ')}${unknownScoped.length > 12 ? ' …' : ''}`
    + `\n      若被测包已超出范围：acceptkit run ${c.case} --build <组件>@<版本>，或在本 run 里 record 时带 --build`);
  // steps：操作节点级过程证据（每走一步就 record --step，截图落这里）。与断言级证据分开存。
  const steps = {};
  for (const n of allNodes(c)) steps[n.nodeId] = { op: n.op, evidence: [], note: '' };
  // 一次「执行」= 为某条需求跑的一轮验收，里面通常验多条用例（按模块分组）。
  // 看板左侧一行 = 一次执行，不是一次单用例 run —— 否则同一轮验收会被拆成好几行散在左边，
  // 还得靠互相跳链接才能拼回去。
  // 默认按「日期 + 需求」归并；同一天为同一需求做第二轮验收，用 --session 显式区分。
  const session = opt.session ? String(opt.session) : `${run.slice(0, 10)}-${demandId}`;
  const dreg = knownDemands().get(demandId);
  saveResult(run, { case: c.case, run, run_seq: runSeq, prev_run: prevRun, session, ...(reviewAtRun ? { review: reviewAtRun } : {}),
                    demand: { id: demandId, title: dreg?.title || loadPlan(ROOT, demandId)?.title || demandId },
                    platform: runtimePlatform(c, null) || null,   // both 用例在 device claim 时才定
                    case_ref: c._path.replace(ROOT + '/', ''), meta: Object.keys(build).length ? { build } : {}, results, steps,
                    ...(opt['skip-plan-gate'] ? { plan_gate_skipped: true } : {}) });
  const roundId = attachRunToRound(demandId, run, session);
  if (roundId) { const r0 = loadResult(run); r0.round = roundId; saveResult(run, r0); }
  return { run, runSeq, prevRun, session, expects: Object.keys(results).length, round: roundId };
}

function cmdRun({ pos }) {
  const c = loadCase(pos[0] || die('用法：acceptkit run <case> [--demand <D-id>] [--run <run-id>] [--session <id>]'));
  const { opt } = parseArgs(process.argv.slice(3));
  const { run, runSeq, prevRun, session } = createRun(c, opt);
  const nodes = allNodes(c);
  const results = loadResult(run).results;
  console.log(`▶️  run ${run}（第 ${runSeq} 次跑${prevRun ? `，续上次 ${prevRun}` : '，首次'}）建好：${Object.keys(results).length} 断言 / ${nodes.length} 操作节点待记录`);
  console.log(`   为需求 ${loadResult(run).demand?.id} 跑 · 归属执行：${session}（同一执行下的多条用例在看板里合成一行）`);
  const r1 = loadResult(run);
  if (RUNTIME_PLATFORMS.includes(r1.platform)) for (const l of shotPlaybook(shotCtx(run, r1))) console.log(l);
  else console.log(`   过程证据（每走一步就记）：acceptkit record ${run} --step ${nodes[0]?.nodeId || 'n1'} --evidence <截图或落盘产物>`);
  console.log(`   断言结果：acceptkit record ${run} --expect ${nodes[0]?.expectIds?.[0] || 'E1'} --status pass --evidence api:evidence/xx.json`);
  console.log(`   看节点编号：acceptkit steps ${c.case}`);
}

// 回归轮：「拿上一版用例做回归」= 对该需求下**全部 acceptance 用例资产**各建新轮，
// 共享一个 session（看板一行 = 这一轮回归，组内展开各用例规格）。probe(调查型) 默认不进回归，
// --include-probes 显式带上。之后：能跑的按原规格跑；跑不了的逐断言 record blocked --blocked-kind。
function cmdRegress({ pos }) {
  const demandId = pos[0] || die('用法：acceptkit regress <demandId> [--session <id>] [--include-probes]');
  const { opt } = parseArgs(process.argv.slice(3));
  // 回归的对象 = 这条需求评审单点名的全部用例（需求↔用例的关系只在评审单里，不再看用例文件）
  const plan = loadPlan(ROOT, demandId) || die(`需求 ${demandId} 没有评审单 —— 回归轮也要先评审：acceptkit plan new ${demandId}，把要复跑的资产 --reuse 进去`);
  const cases = [];
  for (const name of planCaseSet(plan)) {
    const c = tryLoadCase(name);
    if (!c) { console.error(`   ⚠️ 评审单点名的用例不存在：${name}`); continue; }
    if ((c.kind || 'acceptance') === 'probe' && !opt['include-probes']) continue;
    cases.push(c);
  }
  if (!cases.length) die(`需求 ${demandId} 的评审单里没有可回归的 acceptance 用例（调查型加 --include-probes）`);
  const session = opt.session ? String(opt.session)
    : `${new Date().toISOString().slice(0, 10)}-${demandId}-regress`;
  // 需求是一等公民：回归轮复用别的需求的用例资产，但这轮的需求归属是
  // 它自己的（例：拿上一版的用例回归新版，需求=「新版回归验收」而非上一版那条）。
  // 开轮即登记 session→需求，标题用 --title 给；不给就落个可后补的占位，看板不再从用例反推冒名。
  {
    // 常量名是 ROOT —— 这里曾引用一个本文件里不存在的旧常量名，一跑 regress 就 ReferenceError。
    // 这条路径没有别的调用方兜着，改名时要连这里一起改。
    const sessionsPath = join(ROOT, 'sessions.json');
    let reg = {}; try { reg = JSON.parse(readFileSync(sessionsPath, 'utf8')); } catch { /* 首次 */ }
    if (!reg[session]) {
      // 回归轮的需求就是 <demandId> 本身：它的评审单已经写清复用了谁的资产，不再另造 R-<D> 这种影子需求
      const dreg = knownDemands().get(demandId);
      reg[session] = { demand: { id: demandId,
        title: opt.title ? String(opt.title) : (dreg?.title || plan.title || demandId),
        desc: dreg?.desc || `回归轮：评审单 ${demandId} 点名的全部资产按原规格复跑。` } };
      writeFileSync(sessionsPath, JSON.stringify(reg, null, 1));
      console.log(`📌 session 需求已登记（sessions.json）：${reg[session].demand.title}`);
    }
  }
  const cfgSets = loadConfigSets(ROOT);
  const currentEnv = currentDeviceEnv(ROOT, demandId, cfgSets, CFG);
  const bp = planBatches(cases, { cfgSets, cfg: CFG, currentEnv, planOrder: cases.map(c => c.case) });
  const caseById = new Map(cases.map(c => [c.case, c]));
  console.log(`🔁 回归轮 ${session}：${demandId} 下 ${cases.length} 条用例资产按环境分 ${bp.summary.batch_count} 批建轮${bp.summary.saved_pct > 0 ? `（预计减少 ${bp.summary.saved_pct}% 环境切换代价）` : ''}`);
  for (const b of bp.batches) {
    if (bp.batches.length > 1) console.log(`\n   ── ${b.id}：${b.label}（${b.size} 条${b.switch_from_prev.diff.length ? `；切换：${b.switch_from_prev.diff.join('、')}` : ''}）`);
    for (const cid of b.cases) {
      const c = caseById.get(cid);
      const { run, runSeq, expects } = createRun(c, { session, demand: demandId });
      console.log(`   ▶️  ${c.case.padEnd(34)} → ${run}（第 ${runSeq} 次跑，${expects} 断言待记录）`);
    }
  }
  console.log(`\n   同一 session=看板一行。接下来（回归轮规则）：能跑的按原规格跑并逐条 record；`);
  console.log(`   跑不了的**逐断言** record --status blocked --blocked-kind capability|dependency，`);
  console.log(`   actual 写清邻近证据与解锁条件——范围收窄必须显形。全部记完逐个 report。`);
}

// --supersede <证据>：手工 record 的「撤回」——挂错/被盲审驳回且已由新证据取代的那份摘下（文件留盘作历史），
// 连同它的复核一起删。record 的证据只增不减，没有这条，驳回项永远挂在 report 的缺口里。
// 台账自洽：重新挂回的证据不该还躺在 superseded 里；observe 产出全被撤下后，
// cur.observed 不该还指着那次观测（否则看板/报告以为这条仍由 observe 判定）。
function normalizeLedger(cur) {
  if (cur.superseded) cur.superseded = cur.superseded.filter(x => !(cur.evidence || []).includes(x));
  if (cur.observed && !(cur.evidence || []).some(x => x.startsWith('evidence/obs/') || x.startsWith('shots/obs-'))) delete cur.observed;
}

function supersede(r, scope, cur, paths) {
  normalizeLedger(cur);
  const gone = paths.filter(x => (cur.evidence || []).includes(x));
  for (const x of paths) if (!gone.includes(x)) console.error(`   ⚠️  --supersede ${x} 不在 ${scope} 的证据里，忽略`);
  if (!gone.length) return;
  cur.evidence = cur.evidence.filter(x => !gone.includes(x));
  cur.superseded = [...new Set([...(cur.superseded || []), ...gone])];
  for (const x of gone) delete r.reviews?.[rkey(scope, x)];
  normalizeLedger(cur);
  console.log(`   ↩︎  ${scope} 撤下 ${gone.length} 份证据：${gone.join(', ')}`);
}

// ---- 装置故障闸（evidence-gate D）----
// 这个失败是**被测物**的，还是**取证手段**自己的？两者在报告里的分量完全不同，
// 而执行者在现场最容易把后者当成前者写出去（「app is not running」其实是连错了另一台机器）。
// 分类绑在被分类的那段文本上（指纹）：说法换了就要重新分类 —— 否则「上次说过是 subject」
// 会给新的一段装置故障背书。
const PROJ_MARKERS = CFG.apparatus?.markers || [];
function classifyFailure({ run, r, scope, slot, text, status, opt }) {
  const hits = apparatusHits(text, PROJ_MARKERS);
  const fp = text ? createHash('sha1').update(String(text)).digest('hex').slice(0, 8) : '';
  const kept = slot.failure_of_fp === fp ? slot.failure_of : '';
  const fo = opt['failure-of'] ? String(opt['failure-of']) : kept;
  if (fo && !['subject', 'apparatus'].includes(fo))
    die('--failure-of 只能是 subject（被测物真的这样）或 apparatus（取证手段自己坏了）');
  if (hits.length && !fo) die(`${scope} 的说法里命中了装置故障词 —— 先分类，再写入：\n`
    + `   · ${hits.map(h => `「${h.marker}」${h.why}`).join('\n   · ')}\n`
    + `   同一句话有两种读法，报告里的分量完全不同：\n`
    + `     --failure-of subject     被测物真的这样（它就是不响应 / 它就是没有这个符号）\n`
    + `     --failure-of apparatus   取证手段自己坏了（连错机器 / 探针顺序错 / 抓到上一轮的日志 / 落了空文件）\n`
    + `   判不出来就先跑**阳性对照**：拿必然成立的那一个走同一条取证路径 —— 对照也挂了 = 装置坏了。\n`
    + `   装置故障不计入结论、不压低判定，但必须显形（它是基建该补的清单）。`);
  if (!fo) { delete slot.failure_of; delete slot.failure_of_fp; return; }
  slot.failure_of = fo; slot.failure_of_fp = fp;
  if (fo !== 'apparatus') return;
  if (status === 'fail') die(`${scope} 记成 fail，但你自己把这次失败归给了**装置**（--failure-of apparatus）。\n`
    + `   装置坏了 ⇒ 被测物压根没被证伪过，这不是 fail：\n`
    + `     · 修好装置重跑，按真实读数记 pass/fail；\n`
    + `     · 一时修不好 → --status blocked --blocked-kind capability --unlock "<我要补什么>"。\n`
    + `   这次装置故障本身已经可以登记：acceptkit apparatus ${run} --what "<哪里坏了>" --fix "<怎么绕过的>"`);
  const id = logApparatus(r, { where: scope, text, markers: hits.map(h => h.marker), source: 'record', status });
  console.error(`   🔧 ${id} 已记进本轮装置故障台账（不计缺口、不改判定）——`
    + ` 报告会单列这一节；补一句怎么修的：acceptkit apparatus ${run} --what "${String(text).slice(0, 30)}…" --fix "<办法>"`);
}

// ---- 装置故障台账（evidence-gate D）----
// 为什么需要一条独立命令：装置故障大多**不挂在任何断言上** ——
// 「诊断包装了七次才稳」「探针顺序错了」是一轮里的折腾，断言字段装不下它们。
// 不记下来，这一轮的噪音量就只活在执行者的叙事里，读报告的人看不见，基建也攒不出清单。
function cmdApparatus({ pos }) {
  const run = pos[0] || die('用法：acceptkit apparatus <run> [--what "<取证手段哪里坏了>" --fix "<怎么绕过/修的>" [--where E1|step:n1] [--cost <折腾轮数>]]');
  const { opt } = parseArgs(process.argv.slice(3));
  rejectUnknownFlags(opt);
  const r = loadResult(run);
  if (opt.what) {
    const id = logApparatus(r, { where: opt.where ? String(opt.where) : 'run', text: String(opt.what),
      fix: opt.fix ? String(opt.fix) : '', cost: opt.cost ? Number(opt.cost) : null, source: 'manual' });
    saveResult(run, r);
    console.log(`🔧 ${id} 装置故障已登记：${opt.what}`);
    if (!opt.fix) console.error(`   ⚠️  没写 --fix：绕过/修复的办法就是基建该补的那一条，不写等于白踩`);
    return;
  }
  const aps = r.apparatus || [];
  if (!aps.length) { console.log(`${run} 本轮没有登记装置故障。\n   命中装置故障词的 record 会自动登记；其余（装了几次、探针顺序错了）用 --what 手工记。`); return; }
  console.log(`🔧 ${run} 本轮装置故障 ${aps.length} 次（不计入结论；每一条都是基建该补的清单）`);
  for (const a of aps) console.log(`  ${a.id} [${a.where}] ${a.source === 'review' ? `盲审 ${a.verdict}：` : ''}${a.text}`
    + (a.markers?.length ? `  判据 ${a.markers.join(' ')}` : '') + (a.cost ? `  折腾 ${a.cost} 轮` : '') + `\n       修法：${a.fix || '⚠️ 未写'}`);
}

const appShotsOf = run => appShotsIn(runDir(run));
// 截图引导要的上下文：端、设备地址、run 是否已绑定设备（绑定了 shot 就不用再写 --sim）
function shotCtx(run, r = loadResult(run)) {
  const bound = r.device?.key || r.device?.udid || null;
  const dev = bound && platformOfUdid(bound) === 'android' ? ANDROID.addressOf(bound) : bound;
  return { run, platform: r.platform, dev, bound: !!bound };
}
// 端上 run、不是迁移进来的、到现在一张 app 截图都没有 —— 该提醒截图了
// 纯静态用例（staticOnlyCase）不要求 app 截图
const needsShot = (run, r = loadResult(run)) => RUNTIME_PLATFORMS.includes(r.platform) && !r.demand?.migrated && !staticOnlyRun(ROOT, r) && !appShotsOf(run).length;

function cmdRecord({ pos, opt: given }) {
  const run = pos[0] || die('用法：acceptkit record <run> (--step <nodeId> --evidence .. | --expect <id> --status <s> [--actual ..] [--evidence ..] [--finding Fx])');
  // shot --step 会带着自己的参数转调这里：用调用方给的 opt，否则从命令行解析（否则截图挂不上步骤）
  const { opt } = given ? { opt: given } : parseArgs(process.argv.slice(3));
  // ── 过程证据模式：--step <nodeId> 把证据挂到「操作节点」而不是断言 ──
  if (opt.step) {
    const r = loadResult(run);
    if (!r.steps) r.steps = {};
    const sid = String(opt.step);
    const c = loadCase(r.case_ref || r.case);
    const node = allNodes(c).find(n => n.nodeId === sid) || die(`操作节点 ${sid} 不存在（用 acceptkit steps ${c.case} 看编号）`);
    if (!r.steps[sid]) r.steps[sid] = { op: node.op, evidence: [], note: '' };
    const cur = r.steps[sid];
    const ev = asList(opt.evidence);
    const chk = checkAtRecord({ dir: runDir(run), evidence: ev, actual: '', quotes: [], allowLiteral: opt['allow-literal'] && String(opt['allow-literal']) });
    if (chk.errors.length) die(`拒绝写入 ${sid}：\n   · ${chk.errors.join('\n   · ')}`);
    if (ev.length) cur.evidence = [...new Set([...(cur.evidence || []), ...ev])];
    supersede(r, `step:${sid}`, cur, asList(opt.supersede));
    if (opt.note) cur.note = String(opt.note);
    // 这一步真实产生的值（例：点进的直播间 id）：判据里写 {step.<这一步>.<名>} 引用，不写死
    for (const kv of [].concat(opt.capture || []).map(String)) { const i = kv.indexOf('='); if (i < 1) die(`--capture 写成 名=值（写了 ${kv}）`);
      (cur.captured ||= {})[kv.slice(0, i)] = kv.slice(i + 1); }
    // 步骤的 note 同样会把「我连错了设备」写成过程描述 —— 同一道闸
    classifyFailure({ run, r, scope: `step:${sid}`, slot: cur, text: cur.note || '', status: 'step', opt });
    const pend = addPending(r, `step:${sid}`, ev);
    saveResult(run, r);
    for (const w of chk.warnings) console.error(`   ⚠️  ${w}`);
    nudgeReview(run, pend);
    const shots = (cur.evidence || []).filter(isShot).length;
    console.log(`📍 ${sid} 「${node.op.slice(0, 40)}」 · 证据×${cur.evidence.length}（截图${shots}）`);
    if (!cur.evidence.length) console.error(`   ⚠️  ${sid} 没给 --evidence：每个操作节点都要留过程证据`);
    else if (!shots && !cur.evidence.some(isMachineEv)) console.error(`   ⚠️  ${sid} 只有引用型证据：UI 节点要截图(shots/*.png)，headless 节点要落盘产物(evidence/*.json)`);
    if (needsShot(run, r)) console.error(shotNudge(shotCtx(run, r)));
    return;
  }
  // 命令行来的参数已按清单定义查过（core/protocol.mjs）；observe / shot 转调时给的是代码里的参数
  const id = opt.expect || die('缺 --expect（或用 --step 记过程证据）');
  const status = opt.status || die('缺 --status');
  if (!STATUSES.includes(status)) die(`--status 取值：${STATUSES.join('|')}`);
  const r = loadResult(run);
  if (!r.results[id]) {
    // 演化树支持：调查/探索型 run 的树是边查边长的——case 文件后加的断言
    // 自动同步进 run，而不是 die。直接拒绝会逼着调查绕过工具去做。
    const c2 = loadCase(r.case_ref || r.case);
    if (allExpects(c2).some(e => e.id === id)) {
      r.results[id] = { status: 'todo', actual: '', evidence: [] };
      console.log(`  ➕ 断言 ${id} 系 case 新增，已同步进本 run`);
    } else die(`断言 ${id} 不在该用例里（run=${run}）——先把它加进 case 文件`);
  }
  // 前提与环境核对闸（core/pre-check.mjs）：pass / fail 要在核过前提、被测物标识、基线环境与生效配置集的设备状态上判
  if (status === 'pass' || status === 'fail') {
    const c0 = loadCase(r.case_ref || r.case), e0 = allExpects(c0).find(x => x.id === id);
    const why = preGate(runDir(run), r, c0, run, e0?.role, { expectId: id, cfg: CFG, cfgSets: loadConfigSets(ROOT) });
    if (why) die(`拒绝写入 ${id}：${why}`);
  }
  const cur = r.results[id];
  const prev = { status: cur.status, actual: cur.actual };
  // ── 适用版本范围闸 ────────────────────────────────────────────────────────
  // 范围是用例资产的属性（applies），被测包版本是 run 的属性（meta.build）。两者一比就知道
  // 这条断言在这个包上能不能有 pass/fail/blocked，还是只能是 na —— 矛盾的写入一律拒。
  // 没有这道闸，在已删掉某段功能的包上仍可能把那段功能的断言记成 pass/blocked。
  {
    if (opt.build) {
      let b; try { b = parseBuild(opt.build); } catch (e) { die(e.message); }
      const old = (r.meta || {}).build || {};
      for (const [k, v] of Object.entries(b)) if (old[k] && old[k] !== v)
        die(`本 run 已记被测包 ${k}@${old[k]}，与 --build ${k}@${v} 矛盾 —— 一个 run 只对应一个包`);
      r.meta = { ...(r.meta || {}), build: { ...old, ...b } };
    }
    const rc = loadCase(r.case_ref || r.case);
    const sc = scopesOf(rc.tree)[id];
    const j = judge(sc, (r.meta || {}).build || {});
    // 断言级平台范围（platforms: ["ios"]）：与 applies 对等，只是按端而不是按版本。
    // 本轮平台不在范围里 ⇒ 只能是 na；在范围里 ⇒ 不能记 na（除非版本范围另说）。
    const ep = (allExpects(rc).find(e => e.id === id) || {}).platforms;
    const rp = runtimePlatform(rc, r);
    if (Array.isArray(ep) && rp && !ep.includes(rp)) {
      if (status !== 'na') die(`断言 ${id} 只适用 ${ep.join(' / ')}，本轮跑在 ${rp} —— 只能记 na，不能记 ${status}`);
      opt[PLATFORM_NA] = rp;
    }
    if (status === 'na' && opt[PLATFORM_NA]) {
      // 平台不适用（observe.by 没有这一端的读法）与版本不适用是两回事：它不看组件版本，
      // 不需要 applies。只由 observe 的平台分流内部写入，命令行给不了这个参数。
    } else if (status === 'na') {
      if (!sc) die(`断言 ${id} 在用例里没有声明适用版本范围 —— 先在用例节点上写 applies {component, below, why}，`
        + `再记 na。范围写在资产上，旧版本回归时才会照常跑（只写在 run 里等于没人读）`);
      if (j.state === 'applies') die(`被测包 ${sc.component}@${j.version} < ${sc.below}：断言 ${id} 在这个包上适用，不能记 na`);
      if (j.state === 'unknown') die(`断言 ${id} 的适用范围看 ${sc.component}，但本 run 没记被测包版本 —— 加 --build ${sc.component}@<被测版本>`);
      const want = `${sc.component}@${sc.below}${sc.line ? `#${sc.line}` : ''}`;
      if (opt.since && String(opt.since) !== want) die(`--since ${opt.since} 与用例声明的范围 ${want} 不一致 —— 以用例为准，改用例或去掉 --since`);
      opt.since = want;
    } else if (j.state === 'na') {
      die(`被测包 ${sc.component}@${j.version} ≥ ${sc.below}：断言 ${id} 在这个包上不适用（${sc.why}）—— 只能记 na，`
        + `不能记 ${status}。它在 < ${sc.below} 的版本上仍是有效用例`);
    }
  }
  // 版本不适用：必须说清「从哪个组件的哪个版本起」，否则和 skip 没区别、回归旧版本时也不知道该不该跑。
  if (status === 'na' && opt[PLATFORM_NA]) {
    delete cur.na_since;
    cur.na_platform = String(opt[PLATFORM_NA]);
  } else if (status === 'na') {
    // 组件名口径同 applies（version-scope.mjs）：可带 - _ . :；按版本线限定的写成 <组件>@<版本>#<版本线>
    const m = String(opt.since || '').match(/^([A-Za-z0-9][A-Za-z0-9_.:-]*)@([^#\s]+)(?:#(\S+))?$/);
    if (!m) die('--status na 必须带 --since <组件>@<起始版本>[#<版本线>]（例：组件 LibCore、起始版本 1.2.3）');
    if (!opt.actual && !opt['actual-file'] && !cur.actual) die('--status na 必须写 --actual：这条断言测的东西在哪个版本、因为什么不存在了');
    cur.na_since = { component: m[1], version: m[2], ...(m[3] ? { line: m[3] } : {}) };
    const regP = join(ROOT, 'state', 'applicability.json');
    let reg = {}; try { reg = JSON.parse(readFileSync(regP, 'utf8')); } catch { /* 首次 */ }
    const caseId = r.case || '';
    reg[`${caseId}#${id}`] = { component: m[1], not_applicable_since: m[2], run, at: new Date().toISOString() };
    writeFileSync(regP, JSON.stringify(reg, null, 2));
  } else delete cur.na_since;
  // 🔴 有效截图规则：端上验收默认都要有能证明验收过程和结果的、工具截的 app 画面。
  // 以前只在 report 里查，而 run 不出报告也能记 pass —— 实测出现过一整轮 run 全是文本证据、
  // 一张 app 截图都没有，看板照样显示通过。所以在写结论的这一刻查：端上 run 记 pass 之前，这个 run 里
  // 至少要有一张工具截的 app 画面（acceptkit shot，或 observe UI 通道）。fail 确实拍不了（app 起不来）时
  // 用 --allow-no-shot "<为什么拍不了>" 写明，理由留在结果里；pass 没有这个口子。
  if ((status === 'pass' || status === 'fail') && needsShot(run, r)) {
    const guide = shotPlaybook(shotCtx(run, r)).join('\n');
    if (status === 'pass') die(`拒绝记 ${id}=pass：这个 run 里还没有一张 app 操作截图。判定证据照旧用探针文本，截图是证明这轮真在 app 上跑过、停在什么画面。\n${guide}`);
    if (!opt['allow-no-shot']) die(`拒绝记 ${id}=fail：这个 run 里还没有一张 app 操作截图。\n${guide}\n`
      + `   确实拍不了（例：app 起不来）就加 --allow-no-shot "<为什么拍不了>"`);
    cur.no_shot_reason = String(opt['allow-no-shot']);
  }
  cur.status = status;
  // --actual-file：从文件读 actual。**存在的理由是 shell 引号陷阱**：
  // actual 里写反引号会被 shell 当命令替换执行，把命令输出整段灌进 actual，
  // 而 record 照常返回成功。文本从文件进就没有这一类事故。
  if (opt['actual-file']) {
    const af = String(opt['actual-file']);
    if (!existsSync(af)) die(`--actual-file 指向的文件不存在：${af}`);
    const txt = readFileSync(af, 'utf8').trim();
    if (!txt) die(`--actual-file 是空的：${af}`);
    cur.actual = txt;
  } else if (opt.actual) cur.actual = String(opt.actual);
  if (cur.actual) cur.actual = mask(ROOT, cur.actual);   // #secret 的值不进结果文件
  // 证据路径按运行目录算：写成绝对路径且在运行目录里的，换成相对路径；文件不在就直说，
  // 不然后面的原文核对只会说「没有文本证据」，看不出是路径写错了（12-08 跑分实测）
  const ev = asList(opt.evidence).map(x => {
    if (/^[a-z][\w-]*:(?!\/\/)/i.test(x) && !isAbsolute(x)) return x;   // api:… 这类引用不是文件
    const rel = isAbsolute(x) && resolve(x).startsWith(runDir(run) + sep) ? resolve(x).slice(runDir(run).length + 1) : x;
    if (!existsSync(join(runDir(run), rel))) die(`--evidence ${x} 找不到：证据路径按运行目录算（${runDir(run)}），例：evidence/读数.json。项目里别处的文件先拷进运行目录的 evidence/`);
    return rel;
  });
  // 🔴 图片只有两种身份能挂断言（否则会出现截图内容与断言无关的情况）：
  //   observe UI 通道产出的 ui_observe（读到值的那一刻截的）、或文字排版成的判定卡。
  //   acceptkit shot 的过程截图只证明环境与页面，挂 --step；手工 simctl/screencap 的图没有工具痕迹，不作证据。
  for (const x of ev) {
    const k = imageKind(runDir(run), x);
    if (!k || ASSERT_IMAGE_KINDS.has(k)) continue;
    die(`${x} 不能挂在断言 ${id} 上：它是${k === 'process' ? '过程截图（acceptkit shot）—— 只证明 app 在跑、停在哪页，挂 --step <nN>'
      : '没有任何工具痕迹的图 —— 不知道是哪台机器、哪个 pid、什么时刻、读到了什么'}。\n`
      + `   断言的图由 acceptkit observe 产出（UI 通道：导航到诊断页、读到值那一刻截图；或四段式渲成判定卡）。`);
  }
  // --quote 不按逗号拆（原文片段里常有逗号）；每一条都必须能在所挂文本证据里逐字找到
  const quotes = opt.quote === undefined ? [] : [].concat(opt.quote).map(String);
  supersede(r, id, cur, asList(opt.supersede));
  const allEv = [...new Set([...(cur.evidence || []), ...ev])];
  const chk = checkAtRecord({ dir: runDir(run), evidence: allEv, actual: cur.actual, quotes, allowLiteral: opt['allow-literal'] && String(opt['allow-literal']) });
  if (chk.errors.length) die(`拒绝写入 ${id}：\n   · ${chk.errors.join('\n   · ')}`);
  cur.evidence = allEv;
  normalizeLedger(cur);
  // 🔴 复核结论挂在「断言::证据路径」上，而证据文件的**内容**会变。
  //    按盲审意见补写了证据、路径没变，旧的驳回结论就原样挂着 ——
  //    看板显示「驳回未补」而其实早补了；反过来更糟：被判 ok 的证据后来被改过，ok 会继续生效。
  //    ⇒ 每次 record 都按当前内容对账：指纹对不上（或旧结论根本没记指纹）就作废，重新复核。
  for (const x of allEv) {
    const k = rkey(id, x), rv = r.reviews?.[k];
    if (!rv) continue;
    const now = evFingerprint(runDir(run), x);
    if (now && fpCurrent(rv.fp, now)) continue;      // 内容没变，结论继续有效
    delete r.reviews[k];
    console.error(`   ↩︎ ${x} 的旧复核结论（${rv.state} by ${rv.by}）已作废 —— `
      + (rv.fp ? '证据内容在那之后改过' : '那条结论产生时还没记内容指纹') + '，需重新复核');
  }
  // quotes 原本只增不减 —— 证据被 supersede 之后，指向它的旧 quote 会永远挂着，
  // 盲审在引用面里找不到原文，会判「引用了不存在的东西」。
  if (opt['reset-quotes']) { delete cur.quotes; console.log('   ↩︎ 已清空旧 quotes（证据换过，旧引用不再成立）'); }
  if (quotes.length) cur.quotes = [...new Set([...(cur.quotes || []), ...quotes])];
  if (opt.finding) cur.finding = String(opt.finding);
  if (opt['why-manual'] !== undefined) {
    const wm = String(opt['why-manual']);
    if (!['no_recipe_yet', 'inherently_manual'].includes(wm)) die(`--why-manual 只能是 no_recipe_yet | inherently_manual（写了 ${wm}）`);
    cur.why_manual = wm;
  }
  classifyFailure({ run, r, scope: id, slot: cur, text: cur.actual || '', status, opt });
  // 复核挂在「这份证据能不能证明这条判定」上 —— 判定或 actual 变了，旧的复核结论就不再成立
  let pend = [];
  // blocked 的证据同样要复核 —— 「验不了」这个结论本身最容易过头（阻塞理由编得出来、
  // 归类编得出来）。以前这里只给 pass/fail 排队，于是 blocked 的证据在 reviews 里**没有条目**，
  // `review --next` 靠「缺条目」还找得到它，但任何直接统计 reviews 的人都会漏掉它，
  // 报出「0 条待复核」这种假绿。
  if (status === 'blocked') pend = addPending(r, id, cur.evidence);
  // 被驳回之后**改判**（而不是换证据）时，旧的驳回结论是针对旧判定下的，不该继续挂着 ——
  // 否则 report 永远报「驳回未补」，而我明明已经照复核人说的改了判定。
  // 判据：这份证据还在挂着 + 它的复核状态是「非 ok 非 pending」+ 本次 record 改了 status。
  // 例：按复核人意见把 pass 改成 blocked 之后，旧的 overclaim 结论不该继续卡着报告。
  if (prev.status !== status || cur.actual !== prev.actual) for (const x of cur.evidence) {
    const k = rkey(id, x), rv = r.reviews?.[k];
    if (rv && rv.state !== 'ok' && rv.state !== 'pending') {
      r.reviews[k] = { state: 'pending', at: new Date().toISOString(),
                       note: `判定/actual 已按复核意见改过（${prev.status} → ${status}）（原结论：${rv.state}${rv.note ? ' — ' + rv.note : ''}），需重新复核` };
      if (!pend.includes(k)) pend.push(k);
    }
  }
  if (status === 'pass' || status === 'fail') {
    // 被驳回退回 todo、补齐后恢复原判：那些没被驳回的复核不作废（否则一条驳回会让整批 ok 重审）
    const restored = prev.status === 'todo' && cur.reverted_from === status;
    // ⚠️ 这里原本写的是 `opt.actual && String(opt.actual) !== prev.actual` —— 只认 --actual 这一条路，
    //    于是走 --actual-file 改写 actual 时它一律判「没变」，旧复核结论继续生效。
    //    比的应该是**结果**（cur.actual），不是**入口**（某个具体参数有没有给）。
    const changed = (prev.status !== status && !restored) || (cur.actual !== prev.actual);
    delete cur.reverted_from;
    // 驳回时 applyReview 把理由**追加**进 finding（evidence-gate.mjs:142）。恢复原判时必须把那段摘掉，
    // 否则看板上一条已经补齐并重新过审的断言，会永远挂着「原判已退回 todo」的旧标签。
    // 否则断言补了新证据、盲审全 ok，状态却还挂着旧驳回语，只能靠人肉发现。
    if (restored && cur.finding) {
      // 驳回段是「🔎 证据被驳回（…）→ 原判 X 已退回 todo」整块；驳回理由正文自己就可能含「；」，
      // 先按「；」切再逐段滤会只摘掉开头一截、把理由后半段留在 finding 里。
      // 所以按整块匹配摘除，不按分隔符切。
      const left = String(cur.finding)
        .replace(/(^|；)🔎 证据被驳回（[\s\S]*?→ 原判 \S+ 已退回 todo/g, '')
        .replace(/^；+|；+$/g, '').trim();
      if (left) cur.finding = left; else delete cur.finding;
    }
    if (changed) for (const x of cur.evidence) {
      if (r.reviews?.[rkey(id, x)]) r.reviews[rkey(id, x)] = { state: 'pending', at: new Date().toISOString(), note: '判定/actual 变了，旧复核作废' };
    }
    pend = addPending(r, id, cur.evidence);
    if (changed) pend = cur.evidence.map(x => rkey(id, x));
  }
  // blocked 必须说清是谁的问题 —— 读报告的人要能分清：是用例失败了要提 bug，
  // 还是测试能力有问题。⛔ 不分类就答不了这个问题。
  //   capability = 我的测试能力缺口（造不出输入 / 拿不到证据）→ 该修工具，不该提 bug
  //   dependency = 外部依赖阻塞（别人的代码/服务挡住了）→ 该上报，不算被测对象失败
  // 两者都**不代表被测行为有问题**：被测行为压根没被证伪过。
  if (status === 'blocked') {
    const kind = opt['blocked-kind'];
    if (!kind) die(`${id}=blocked 必须带 --blocked-kind capability|dependency —— `
      + `不写就分不清「我没测成」和「产品有问题」，看板上会被当成缺陷读`);
    if (!['capability', 'dependency'].includes(String(kind)))
      die(`--blocked-kind 只能是 capability（我的能力缺口）或 dependency（外部依赖阻塞）`);
    cur.blocked_kind = String(kind);
    // 「能力缺口不是范围决策」规则的第二面：闸原本只管住 plan 里不许有「不覆盖」栏，
    // 管不住在 --unlock 里把**自己的能力缺口**写成「同意我…/让 owner 定…」。
    // capability = 我的能力缺口 ⇒ 解锁条件必须是**我要做什么**，不是「谁要同意什么」。
    if (String(kind) === 'capability') {
      const u = opt.unlock ? String(opt.unlock) : (cur.unlock || '');
      const ASK = ['同意我', '同意为', '是否同意', '请批准', '要 owner 定', '由 owner 定',
                   '让 owner', 'owner 拍板', '需要拍板', '同意这', '或同意'];
      // 「补缺口需改产品」那一格：缺口在我这、但补它要**往产品里加东西**时，
      // 补不补确实是产品决定。放行条件是**机器可验**的：unlock 里必须引用一条已立案的 finding。
      // 引用不了 finding 就进不了这一格 —— 这道闸是为了防止这一格变成绕过上面规则的后门。
      const citesFinding = /finding\s*\*{0,2}F\d+/i.test(u);
      const hit = citesFinding ? [] : ASK.filter(w => u.includes(w));
      if (citesFinding) console.error(`   ℹ️  ${id} 的解锁条件引用了一条 finding —— 归入`
        + `「能力缺口，但补它要 owner 先定一条 finding」那一格；raise 时会单列。`);
      if (hit.length) die(`${id} 是 capability（我的能力缺口），但解锁条件写成了「要谁同意」：${hit.join(' ')}\n`
        + `   ⛔ 做不到的事是执行阻塞，不是范围决策。capability 的解锁条件必须写\n`
        + `      **我要做什么**（补哪个工具 / 加哪个字段 / 跑哪一步），不是「请 owner 同意」。\n`
        + `   · 真的需要 owner 拍板的只有两类：产品行为变更（acceptkit plan finding）、验证深度。\n`
        + `   · 真的是外部依赖挡住 → --blocked-kind dependency。`);
    }
    // 闸 3：阻塞**当场**登记并提示上报，不许攒到报告里
    // （没测试完成，包括因为某个原因没测试完成，都应该在执行期当场提出来）。
    // 先查项目/宿主知识里是否已有 #executor-owns 自解路径：有则当场拒收，避免绕过 ask 闸把已知自解问题直接记成外部依赖阻塞抛给 owner。
    const cse = loadCase(r.case_ref || r.case);
    const runDemand = demandOfRun(ROOT, r, cse);
    if (String(kind) === 'dependency') {
      const g = AG.askCheck(ROOT, runDemand, `${cur.actual || ''} ${opt.unlock || ''}`, { notMine: opt['not-mine'], rulesOnly: true });
      if (!g.ok) die(`${id}=blocked 命中已有自解规则，不该直接记外部依赖阻塞：${g.msg}`);
      if (g.overrode) cur.not_mine = String(opt['not-mine']);
    }
    const b = raiseBlocker(ROOT, { demand: runDemand, run, caseName: r.case, expect: id,
      kind: String(kind), text: cur.actual || '', unlock: opt.unlock ? String(opt.unlock) : '' });
    if (b && !b.reported) {
      console.error(`   📮 ${b.id} 已登记为「待提给 owner」—— 这条不提，report 出不来：`);
      console.error(`      acceptkit blockers ${runDemand} --raise        # 生成要发的话术并标记已提`);
      if (!b.unlock) console.error(`      ⚠️  没写 --unlock "<解锁条件>"：owner 看不出这条要他做什么`);
    }
  } else if (cur.blocked_kind) { delete cur.blocked_kind; }
  saveResult(run, r);
  closeBlockersOn(run, r, existsSync(casePath(r.case_ref || r.case)) ? loadCase(r.case_ref || r.case) : null, id, status);
  console.log(`${ICON[status]} ${id} = ${status}${opt.finding ? ' ['+opt.finding+']' : ''}${cur.evidence.length ? ' · 证据×'+cur.evidence.length : ''}`);
  // 闸门：pass/fail 必须留证据；fail 必须有截图(UI 视觉证据)。当场警告，别拖到 report 才发现。
  if ((status === 'pass' || status === 'fail') && !cur.evidence.length)
    console.error(`   ⚠️  ${id}=${status} 没给 --evidence：pass/fail 必须留证据${status === 'fail' ? '，fail 尤其要 UI 截图' : ''}`);
  else if (status === 'fail' && !cur.evidence.some(x => isShot(x) || isMachineEv(x)))
    console.error(`   ⚠️  ${id}=fail 只有引用型证据：失败断言要有主证据(UI=截图 / headless=evidence/*.json)`);
  for (const w of chk.warnings) console.error(`   ⚠️  ${w}`);
  nudgeReview(run, pend);
}

// 有证据就提示复核 —— 复核发生在「证据刚产生」时，不在收口时（那时已经在向人汇报了）
function nudgeReview(run, keys) {
  if (!keys.length) return;
  console.log(`   🔎 ${keys.length} 份证据待复核 —— 现在就审，别攒到 report：acceptkit review ${run} --next`);
}

// ---- 证据复核（evidence-gate B）----
// 审的人只看「断言 + 证据原文」下结论（盲审包）。执行者自审记 --by self，report 会单列：
// 执行者自己看过的证据最容易被放过（比如一张其实停在登录页的截图）。
function cmdReview({ pos }) {
  const run = pos[0] || die('用法：acceptkit review <run> [--list | --next | --count | --item <key> --verdict <v> --note .. --by blind|owner|self [--claims \'[{"id":"C1","where":"…"}]\']]');
  const { opt } = parseArgs(process.argv.slice(3));
  const r = loadResult(run);
  const c = loadCase(r.case_ref || r.case);
  // 列表/回写看全部证据（含已退回 todo 的断言上的，驳回理由要看得见）；report 的缺口口径只算 pass/fail 断言
  // 被后续 run 取代的轮次不补审：它跑的是用例的旧版本，那些断言在现用例里可能已不存在，
  // 补审等于给一份作废的规格做复核（例：用例整份重建后，旧轮次的断言在现用例里已全部消失）。
  if (r.superseded_by) {
    console.log(`⏭  ${run} 已被 ${r.superseded_by} 取代，不再补审。原因：`);
    console.log(`   ${r.superseded_note || '（没写原因 —— 该补上）'}`);
    if (opt.count) { console.log(JSON.stringify({ run, pending: 0, rejected: 0, total: 0, superseded_by: r.superseded_by })); return; }
    if (!opt.item) return;   // 仍允许显式回写单条（留痕用）
  }
  const items = reviewItems(r, { any: true, dir: runDir(run) });
  const pending = items.filter(i => i.rv.state === 'pending');
  const rejected = items.filter(i => i.rv.state !== 'pending' && i.rv.state !== 'ok');
  if (opt.count) { console.log(JSON.stringify({ run, pending: pending.length, rejected: rejected.length, total: items.length })); return; }
  if (opt.item) {
    const key = String(opt.item);
    if (!reviewItems(r, { any: true, dir: runDir(run) }).some(i => i.key === key)) die(`没有这个复核条目：${key}（acceptkit review ${run} 看全部）`);
    const verdict = opt.verdict ? String(opt.verdict) : die(`缺 --verdict（${Object.keys(VERDICTS).join('|')}）`);
    if (verdict !== 'ok' && !opt.note) die('驳回必须带 --note 写清理由 —— 否则被退回的人不知道该补什么');
    const by = String(opt.by || 'self');
    const evPath = key.split('::').slice(1).join('::');
    // 🔴 「先回写结论、再动文件」的机器闸：只靠自觉守不住 ——
    //    拿到盲审结论后先去补证据、再回写，一条描述旧内容的结论就会被挂到新内容上。
    //    内容指纹拦不住它（回写时文件已是新的，当然"对得上"），所以这里改成比
    //    **生成盲审包时给复核人看的那一版** 与 **现在这一版**。
    const shownFp = r.shown?.[key];
    const nowFp = evFingerprint(runDir(run), evPath);
    if (shownFp && nowFp && shownFp !== nowFp) die(
      `拒绝回写 ${key}：复核人看到的内容（${shownFp}）与现在盘上的内容（${nowFp}）**不是同一版**。\n`
      + `   多半是你拿到结论后先去补了证据、才回来回写 —— 那条结论描述的是补之前的东西。\n`
      + `   正确顺序：**先回写结论，再动文件**；已经改了就把它当新内容重新送审（再跑一次 review --next）。`);
    let raw = null; if (opt.claims) { try { raw = JSON.parse(String(opt.claims)); } catch { die('--claims 要写 JSON：[{"id":"C1","where":"证据第几行"},…]'); } }
    const ca = claimAnswers(r, key, verdict, raw);
    if (ca.error) die(`${key}：${ca.error}（单条回写用 --claims '<JSON>'）`);
    let out; try { out = applyReview(r, key, verdict, opt.note ? String(opt.note) : '', by,
                                     { fp: evFingerprint(runDir(run), evPath), claims: ca.claims }); } catch (e) { die(e.message); }
    saveResult(run, r);
    const left = reviewItems(r).filter(i => i.rv.state === 'pending').length;
    console.log(`${verdict === 'ok' ? '✅' : '❌'} ${key} → ${verdict}${by === 'self' ? '（自审：不算独立复核，report 单列）' : ''}`
      + (out.reverted ? `\n   ↩️  ${key.split('::')[0]} 原判 ${out.reverted} 已退回 todo —— 补证据或改判后重新 record` : '')
      + `\n   剩余待复核 ${left}`);
    return;
  }
  if (opt.all) {   // 一次吐出全部盲审包：交给一个独立 subagent 批量审
    const nodes = allNodes(c), exps = allExpects(c);
    r.shown ??= {};
    for (const it of pending) {
      r.shown[it.key] = evFingerprint(runDir(run), it.ev);   // 记下「复核人看到的是哪一版」
      console.log(reviewPacket({ key: it.key, c, r, dir: runDir(run), words: claimWordsOf(CFG),
        expectOf: id => exps.find(e => e.id === id), nodeOf: nid => nodes.find(n => n.nodeId === nid) }) + '\n');
    }
    saveResult(run, r);
    console.log(`（待复核共 ${pending.length} 条；逐条回写：acceptkit review ${run} --item '<key>' --verdict <v> --note .. --by blind）`);
    return;
  }
  if (opt.next) {
    const it = pending[0];
    if (!it) { console.log(`✅ ${run} 没有待复核的证据${rejected.length ? `（驳回 ${rejected.length} 条待处理）` : ''}`); return; }
    const nodes = allNodes(c), exps = allExpects(c);
    r.shown ??= {}; r.shown[it.key] = evFingerprint(runDir(run), it.ev); saveResult(run, r);
    console.log(reviewPacket({ key: it.key, c, r, dir: runDir(run), words: claimWordsOf(CFG),
      expectOf: id => exps.find(e => e.id === id), nodeOf: nid => nodes.find(n => n.nodeId === nid) }));
    console.log(`\n回写：acceptkit review ${run} --item '${it.key}' --verdict <v> [--note "<理由>"] --by blind`);
    console.log(`（待复核共 ${pending.length} 条）`);
    return;
  }
  const icon = s => s === 'ok' ? '✅' : s === 'pending' ? '⏳' : '❌';
  console.log(`证据复核 · ${run}（${items.length} 条：待审 ${pending.length} · 驳回 ${rejected.length}）`);
  for (const i of items) console.log(`  ${icon(i.rv.state)} ${i.key}${i.rv.state !== 'pending' ? `  [${i.rv.state}${i.rv.by ? ' by ' + i.rv.by : ''}] ${i.rv.note || ''}` : ''}`);
  if (pending.length) console.log(`\n下一条：acceptkit review ${run} --next`);
}

// ---- reviewq：跨 run 的盲审队列（程序化管理，不靠手工删文件；存储结构支持局部更新）----
// 真值只在 runs/<run>/result.json（reviews + shown 指纹），这里不另存第二份状态。
// state/review/packets/<run>/<断言>__<证据>__<指纹>.txt  盲审包缓存：指纹进文件名 ⇒ 内容没变就命中、不重写；
//                                                       内容变了自然是新文件。旧包只在 --prune 时清，从不隐式删。
// state/review/applied/<时刻>.jsonl                       每次 --apply 的回写流水，只追加。
const REVIEWQ = join(ROOT, 'state', 'review');
const rqSlug = s => String(s).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
const rqPacketName = (key, fp) => {
  const [scope, ...rest] = key.split('::');
  return `${rqSlug(scope)}__${rqSlug(rest.join('::'))}__${fp || 'nofp'}.txt`;
};

function rqScan({ demand, run }) {
  const out = [];
  for (const d of readdirSync(RUNS).sort()) {
    if (run && d !== run) continue;
    const p = resultPath(d);
    if (!existsSync(p)) continue;
    let r; try { r = JSON.parse(readFileSync(p, 'utf8')); } catch { continue; }
    if (r.superseded_by) continue;                       // 被取代的轮次不补审（与 cmdReview 同口径）
    if (demand && (r.demand?.id || demandOfRun?.(d)) !== demand) continue;
    const items = reviewItems(r, { any: true, dir: runDir(d) });
    // 机判 ok 的、断言说的效果又比观测读到的宽：机判只证明谓词，主张没人核过 —— 照样排进盲审（老运行里这样关掉的复核也在内）
    let exps = null;
    const wide = i => {
      if (i.rv.state !== 'ok' || i.rv.by !== 'machine' || i.scope.startsWith('step:') || r.results?.[i.scope]?.status !== 'pass') return false;
      try { exps ??= allExpects(loadCase(r.case_ref || r.case)); } catch { return false; }
      const e = exps.find(x => x.id === i.scope);
      return !!e && uncoveredClaims(e, { ops: loadOps(), platform: r.platform, words: claimWordsOf(CFG), usedOp: r.results[i.scope].observed?.op }).missing.length > 0;
    };
    const pending = items.filter(i => i.rv.state === 'pending' || wide(i));
    const rejected = items.filter(i => i.rv.state !== 'pending' && i.rv.state !== 'ok');
    if (!pending.length && !rejected.length) continue;
    out.push({ run: d, r, pending, rejected });
  }
  return out;
}

// ---- --json 返回的状态卡片：每次从磁盘现读，就是「最新的完整状态」（docs/002-protocol.md 第一节）----
function reviewsOf(run, r, scope) {
  const out = {};
  for (const it of reviewItems(r, { any: true, dir: runDir(run) })) if (it.scope === scope) out[it.ev] = { state: it.rv.state, note: it.rv.note || '' };
  return out;
}
// scope = 断言 id，或 step:<节点>（与复核键的前半段同口径）
function scopeCard(run, scope) {
  const r = loadResult(run); const c = loadCase(r.case_ref || r.case);
  if (scope.startsWith('step:')) {
    const sid = scope.slice(5);
    return stepCard(run, allNodes(c).find(n => n.nodeId === sid) || { nodeId: sid, op: '' }, r.steps?.[sid], reviewsOf(run, r, scope));
  }
  return expectCard(run, allExpects(c).find(x => x.id === scope) || { id: scope }, r.results?.[scope], reviewsOf(run, r, scope), demandOfRun(ROOT, r, c));
}

function cmdReviewQ({ pos }) {
  const { opt } = parseArgs(process.argv.slice(2));
  const demand = opt.demand ? String(opt.demand) : null;
  const onlyRun = opt.run ? String(opt.run) : null;

  if (opt.apply) return rqApply(String(opt.apply), opt);
  // --reopen <key> --run <R> --why "…"：证据文件没变、但被判的上下文变了（例：步骤 note 被盲审判 overclaim 后改写），
  // 把那条复核重新排进待审。指纹没变就不会自动失效，所以要显式重开；理由必填，进流水。
  if (opt.reopen) {
    const run = onlyRun || die('--reopen 要配 --run <run>');
    const why = opt.why ? String(opt.why) : die('--reopen 要写 --why：为什么旧结论不再适用');
    const r = loadResult(run); const key = String(opt.reopen);
    if (!r.reviews?.[key]) die(`没有这条复核：${key}`);
    const prev = r.reviews[key];
    r.reviews[key] = { state: 'pending', at: new Date().toISOString(), note: `重开：${why}（原 ${prev.state}${prev.by ? ' by ' + prev.by : ''}：${prev.note || ''}）` };
    saveResult(run, r);
    const dir = join(REVIEWQ, 'applied'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, new Date().toISOString().replace(/[:.]/g, '-') + '-reopen.jsonl'),
      JSON.stringify({ at: new Date().toISOString(), run, key, action: 'reopen', why, prev }) + '\n');
    console.log(`↩️  ${run} ${key} 重开待审（原 ${prev.state}）`);
    return JSON_MODE ? scopeCard(run, key.split('::')[0]) : undefined;
  }

  const scan = rqScan({ demand, run: onlyRun });
  const totP = scan.reduce((s, x) => s + x.pending.length, 0);
  const totR = scan.reduce((s, x) => s + x.rejected.length, 0);

  if (opt.pack) {
    const limit = opt.limit ? Number(opt.limit) : Infinity;
    let made = 0, hit = 0, n = 0; const index = [];
    for (const { run, r, pending } of scan) {
      if (!pending.length) continue;
      const c = loadCase(r.case_ref || r.case);
      const nodes = allNodes(c), exps = allExpects(c);
      const dir = join(REVIEWQ, 'packets', run); mkdirSync(dir, { recursive: true });
      let dirty = false;
      for (const it of pending) {
        if (n >= limit) break; n++;
        const fp = evFingerprint(runDir(run), it.ev);
        // 包的内容 = 断言/步骤文字 + note + 证据原文。只按证据指纹命名会在「证据没变、note 改了」时命中旧包，
        // 复核人看到的是旧 note。⇒ 文件名再带上包内容本身的哈希。
        const body = reviewPacket({ key: it.key, c, r, dir: runDir(run), words: claimWordsOf(CFG),
          expectOf: id => exps.find(e => e.id === id), nodeOf: nid => nodes.find(x => x.nodeId === nid) }) + '\n';
        const ph = createHash('sha1').update(body).digest('hex').slice(0, 8);
        const f = join(dir, rqPacketName(it.key, `${fp}-${ph}`));
        if (existsSync(f)) hit++; else { writeFileSync(f, body); made++; }
        r.shown ??= {};
        if (r.shown[it.key] !== fp) { r.shown[it.key] = fp; dirty = true; }   // 「复核人看到的是哪一版」，回写时比对
        index.push({ run, key: it.key, fp, packet: f });
      }
      if (dirty) saveResult(run, r);
      if (n >= limit) break;
    }
    const idx = join(REVIEWQ, `index${demand ? '-' + demand : ''}${onlyRun ? '-' + rqSlug(onlyRun) : ''}.jsonl`);
    mkdirSync(REVIEWQ, { recursive: true });
    writeFileSync(idx, index.map(x => JSON.stringify(x)).join('\n') + (index.length ? '\n' : ''));
    console.log(`📦 盲审包：本次 ${index.length} 份（新写 ${made} · 命中缓存 ${hit}）${n < totP ? `；队列共 ${totP}，--limit 截到 ${n}` : ''}`);
    console.log(`   清单：${idx}`);
    console.log(`   回写：每行 {"run","key","verdict","note"} 写进一个 .jsonl → acceptkit reviewq --apply <文件> --by blind`);
    console.log(`         包里列了主张清单的，判 ok 那行还要带 "claims":[{"id":"C1","where":"证据第几行"},…]，每条都要有`);
    return JSON_MODE ? reviewPackCard({ index: idx, made, cached: hit, packets: index.map(x => ({ run: x.run, key: x.key, packet: x.packet })) }) : undefined;
  }

  if (opt.prune) {
    // 只删「已不在任何 run 的待审队列里」的包；其余一律保留
    const live = new Set();
    for (const { run, pending } of rqScan({})) for (const it of pending)
      live.add(join(run, rqPacketName(it.key, evFingerprint(runDir(run), it.ev)).replace(/\.txt$/, '')));
    const root = join(REVIEWQ, 'packets'); let gone = 0, kept = 0;
    if (existsSync(root)) for (const run of readdirSync(root)) for (const f of readdirSync(join(root, run))) {
      // 文件名是 <key>__<证据指纹>-<包哈希>.txt：证据指纹那段对得上就算仍在队列（包哈希随 note 变，旧包也只在 prune 时清）
      const stem = join(run, f).replace(/-[0-9a-f]{8}\.txt$/, '');
      if (live.has(stem)) { kept++; continue; }
      if (opt['dry-run']) { console.log(`  would prune ${run}/${f}`); gone++; continue; }
      unlinkSync(join(root, run, f)); gone++;
    }
    console.log(`🧹 ${opt['dry-run'] ? '将清' : '已清'} ${gone} 份陈旧包，保留 ${kept} 份在队列中的`);
    return JSON_MODE ? { pruned: gone, kept, dry_run: !!opt['dry-run'] } : undefined;
  }

  // 默认：看队列
  if (JSON_MODE) return { results: scan.flatMap(x => [...(x.pending.length ? [reviewDueCard(x.run, x.pending)] : []), ...x.rejected.map(it => rejectedCard(x.run, it))]) };
  console.log(`盲审队列${demand ? ' · ' + demand : ''}：待审 ${totP} · 驳回未补 ${totR}（${scan.length} 个 run）`);
  for (const x of scan) console.log(`  ${String(x.pending.length).padStart(3)} 待审 ${String(x.rejected.length).padStart(3)} 驳回  ${x.run}`);
  if (totP) console.log(`\n下一步：acceptkit reviewq --pack${demand ? ' --demand ' + demand : ''}  → 交独立 subagent → acceptkit reviewq --apply <verdicts.jsonl> --by blind`);
}

// 主张两条以上的断言判 ok：每条主张都要写出在证据哪里看到；有一条找不到就不是 ok。
// 以前盲审把「判定里有 alert 这个动作名」当成了「弹窗出来了」，整体判 ok，没人逐条对过。reviewq --apply 和 review --item 共用这一道。
function claimAnswers(r, key, verdict, raw) {
  const scope = key.split('::')[0];
  if (verdict !== 'ok' || scope.startsWith('step:')) return { claims: null };
  const need = reviewClaims(allExpects(loadCase(r.case_ref || r.case)).find(x => x.id === scope), claimWordsOf(CFG));
  if (!need.length) return { claims: null };
  const got = new Map((Array.isArray(raw) ? raw : []).map(x => [String(x?.id), String(x?.where || '').trim()]));
  const lack = need.filter(x => !got.get(x.id) || /^(不存在|没有|无|找不到|未找到|n\/?a|none|-)$/i.test(got.get(x.id)));
  if (lack.length) return { error: `判 ok 要逐条写出每条主张在证据哪里（claims:[{"id":"C1","where":"…"}]）；${lack.map(x => `${x.id}「${x.text.slice(0, 30)}」`).join('、')} 没答或答了找不到 —— 找不到就判 insufficient，note 写是哪一条` };
  return { claims: need.map(x => ({ ...x, where: got.get(x.id) })) };
}

function rqApply(file, opt) {
  if (file !== '-' && !existsSync(file)) die(`--apply 指向的文件不存在：${file}`);
  const text = file === '-' ? readFileSync(0, 'utf8') : readFileSync(file, 'utf8');
  const lines = text.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  const byDefault = String(opt.by || 'blind');
  const byRun = new Map(); const log = []; let ok = 0, bad = 0, reverted = 0;
  // 一行一个结果（--json 时原样返回）：被拒的那行带 refused，其余照常回写
  const results = [];
  const refuse = (line, m, v = {}) => { console.log(`❌ ${m}`); bad++; results.push({ line, ...(v.run ? { run: v.run } : {}), ...(v.key ? { key: v.key } : {}), refused: m }); };
  for (const [i, line] of lines.entries()) {
    let v; try { v = JSON.parse(line); } catch { refuse(i + 1, `第 ${i + 1} 行不是 JSON`); continue; }
    const { run, key, verdict } = v; const note = v.note || ''; const by = v.by || byDefault;
    if (!run || !key || !verdict) { refuse(i + 1, `第 ${i + 1} 行缺 run/key/verdict`, v); continue; }
    if (!VERDICTS[verdict]) { refuse(i + 1, `${run} ${key}：verdict=${verdict} 不认（${Object.keys(VERDICTS).join('|')}）`, v); continue; }
    if (verdict !== 'ok' && !note) { refuse(i + 1, `${run} ${key}：驳回必须带 note`, v); continue; }
    if (!byRun.has(run)) { if (!existsSync(resultPath(run))) { refuse(i + 1, `没有 run ${run}`, v); continue; } byRun.set(run, loadResult(run)); }
    const r = byRun.get(run);
    const it = reviewItems(r, { any: true, dir: runDir(run) }).find(x => x.key === key);
    if (!it) { refuse(i + 1, `${run} 没有复核条目 ${key}`, v); continue; }
    const evPath = key.split('::').slice(1).join('::');
    const now = evFingerprint(runDir(run), evPath), shown = r.shown?.[key];
    if (shown && now && shown !== now) { refuse(i + 1, `${run} ${key}：复核人看到的 ${shown} ≠ 现在的 ${now}，先 --pack 重新出包`, v); continue; }
    const ca = claimAnswers(r, key, verdict, v.claims);
    if (ca.error) { refuse(i + 1, `${run} ${key}：${ca.error}`, v); continue; }
    const out = applyReview(r, key, verdict, note, by, { fp: now, claims: ca.claims });
    if (out.reverted) reverted++;
    ok++; log.push({ at: new Date().toISOString(), run, key, verdict, note, by, fp: now, reverted: out.reverted || null });
    results.push({ line: i + 1, run, key });
  }
  for (const [run, r] of byRun) saveResult(run, r);
  if (log.length) {
    const dir = join(REVIEWQ, 'applied'); mkdirSync(dir, { recursive: true });
    const f = join(dir, new Date().toISOString().replace(/[:.]/g, '-') + '.jsonl');
    writeFileSync(f, log.map(x => JSON.stringify(x)).join('\n') + '\n');
    console.log(`📝 流水：${f}`);
  }
  console.log(`回写 ${ok} 条（驳回致退回 todo ${reverted}）· 拒收 ${bad} 条`);
  if (bad) process.exitCode = 1;
  if (JSON_MODE) return { results: results.map(x => x.refused ? x : { line: x.line, key: x.key, ...scopeCard(x.run, x.key.split('::')[0]) }) };
}

// 观测「没成」的那几次（采样没抽中 / 通道没拿到判据）不改断言状态，但要留台账：
// 否则这一刻的截图在 run 目录里成了孤儿（report 报 orphan_image），而「试过 299 发没抽中」这件事本身也消失了。
// 只追加；状态、证据、复核一概不动。
function noteAttempt(r, id, a) {
  r.results ??= {};
  const cur = (r.results[id] ??= { status: 'todo' });
  cur.attempts = [...(cur.attempts || []), { at: new Date().toISOString(), ...a }];
}

// ---- observe（evidence-gate C）：断言自己声明「在哪观测 / 取哪个值 / 什么算 pass」----
// 工具执行观测、原文落盘、按谓词判、渲染四段式卡片、回写结果 —— 结果性证据由机制产出，
// 不再是人拿一段输出去「解释」成 pass（人工解释时，规格写的观测对象和实际取证的对象可能根本不是同一个，且没人发现）。
function cmdObserve({ pos }) {
  const run = pos[0] || die('用法：acceptkit observe <run> [--expect <id,..> | --todo] [--from-file <已采集的原始输出>] [--dry-run | --try]');
  const { opt } = parseArgs(process.argv.slice(3));
  const r = loadResult(run);
  const c = loadCase(r.case_ref || r.case);
  let ids = opt.expect ? asList(opt.expect) : allExpects(c).filter(e => e.observe).map(e => e.id);
  // --todo：只观测当前是 todo 的（含被盲审驳回退回的）—— 补证据时不碰已经 pass/fail/blocked 的断言（局部更新）
  if (opt.todo) { const r0 = loadResult(run); ids = ids.filter(id => (r0.results?.[id]?.status || 'todo') === 'todo'); }
  if (!ids.length) die('这个用例没有带 observe 的断言 —— 先在 case 里给断言写 observe 规格（acceptkit ops 看 kind=observe 的操作）');
  // 🔴 --dry-run 若只在部分通道生效，UI 通道会照样驱动 app、发几百次 emit ——
  //    一个「只看看」的开关在真机上真跑了，正是 silent no-op 的反面。dry-run 一律在这里截住：只列计划，不碰设备。
  if (opt['dry-run']) {
    const exps = allExpects(c);
    console.log(`observe 计划 · ${run}（${ids.length} 条，--dry-run 不执行）`);
    for (const id of ids) {
      const e = exps.find(x => x.id === id); const o = e?.observe || {};
      console.log(`  ${id.padEnd(4)} 现状=${r.results?.[id]?.status || 'todo'}  op=${o.op || '-'}  ${JSON.stringify(o.params || {}).slice(0, 160)}`);
    }
    return JSON_MODE ? { results: ids.map(id => ({ ...scopeCard(run, id), dry_run: true })) } : undefined;
  }
  // 有效截图规则（与 record 同一道闸，见 cmdRecord）：这个运行里还没有 app 画面、观测也不是 UI 通道时，
  // pass / fail 不落盘。observeOne 在打印判定之前就拦下（返回 held），不打 ✅、不写证据、不动阻塞台账；
  // 这里只负责把「没记」说出来并以非零退出 —— 以前先打 ✅ 再退回，执行者看输出以为记上了。
  const heldWhy = `判定出来了但没记：本运行还没有 app 截图，先 acceptkit shot ${run} --step <nN> 截一张当前 app 画面，再重跑 observe（和 record 同一条规则）`;
  // --try：真执行（可以用推测的配方），打印判定，不写回结果 —— 配方先试通、核对，再 ops verify，再正式观测
  if (opt.try) {
    const scratch = structuredClone(r);
    for (const id of ids) observeOne(run, scratch, c, id, opt);
    console.error('   --try：以上判定没有写进运行结果');
    return JSON_MODE ? { results: ids.map(id => ({ expect: id, tried: true })) } : undefined;
  }
  if (!JSON_MODE) {
    const blocked = [];
    const badPick = [];
    for (const id of ids) { const h = observeOne(run, r, c, id, opt)?.held; if (h === 'bad_pick') badPick.push(id); else if (h) blocked.push(id); }
    saveResult(run, r);
    if (badPick.length && !blocked.length) die(`${badPick.join('、')} 没记：判据的 pick 取到的是对象，见上面每条的改法`);
    if (blocked.length) die(`${blocked.join('、')} 判定出来了但没记：这个运行里还没有一张 app 操作截图。先截图，再重跑 observe。\n${shotPlaybook(shotCtx(run, r)).join('\n')}`);
    return;
  }
  // --json：一条一个结果。被拒的（规格不对、通道没拿到判据）带 refused，其余照常观测、写回
  const refused = new Map();
  let held = false;
  for (const id of ids) {
    const tried = (r.results?.[id]?.attempts || []).length;
    let got; try { got = observeOne(run, r, c, id, opt); } catch (e) { if (!(e instanceof Refused)) throw e; refused.set(id, e.message); continue; }
    if (got?.held) { refused.set(id, got.held === 'bad_pick' ? '判据的 pick 取到的是对象，判不了：改用例，把 pick 写到值上' : heldWhy); held = true; continue; }
    const a = (r.results?.[id]?.attempts || [])[tried];
    if (a) refused.set(id, `${ATTEMPT_WORDS[a.outcome] || a.outcome}${a.why ? `：${a.why}` : ''}，没改记录${a.shot ? `（这一刻的截图 ${a.shot}）` : ''}`);
  }
  saveResult(run, r);
  if (needsShot(run, r)) console.error(shotNudge(shotCtx(run, r)));
  if (held) process.exitCode = 4;   // 有判定没落盘：非零退出，别让「输出正常」被当成记上了
  return { results: ids.map(id => refused.has(id) ? { expect: id, refused: refused.get(id) } : scopeCard(run, id)) };
}
// observe 没成的那几次（noteAttempt 的 outcome）怎么跟执行者说
const ATTEMPT_WORDS = {
  not_sampled: '重复触发都没走到目标分支（没抽中不是 fail）：再观测一次',
  offscreen_read: '读值在视图树里有、截图上看不到：先把那一行摆进画面再观测',
  channel_failure: '观测没拿到判据：修通道再观测',
};

// UI 观测通道：截图不是独立动作，是观测的副产品。
// 按配方的 steps 把 app 导航到能看见判据的页面（诊断控制台的决策明细等），抓一次 UI 层级，
// 读出画面上的文本 → 按 read 规则抠值 → 同一刻截图。图、读到的文本、判定来自同一个动作，
// 没有「先判定、再找一张图来配」的缝隙。字符串匹配式的"相关性闸"挡不住找个恰好有那几个字的页面，这个能。
// 截图 OCR：视图树会把被盖住的下层页面一起吐出来，读值可能来自屏幕上看不见的那一层
// —— 这会造成假 pass（截图是首页，读值来自下层详情页）。读值必须在截图上看得见才算数。
function ocrText(png) {
  if (PACK.ocr) return PACK.ocr(png, HELPERS);
  const bin = join(PROJ.cacheDir, 'bin', 'ocr');
  if (!existsSync(bin)) {
    if (process.platform !== 'darwin') return null;   // 内置 OCR 用系统 Vision 框架，仅 macOS
    mkdirSync(join(PROJ.cacheDir, 'bin'), { recursive: true });
    spawnSync('swiftc', ['-O', join(REPO_ROOT, 'adapters', 'ocr', 'ocr.swift'), '-o', bin], { encoding: 'utf8', timeout: 180_000 });
  }
  const r = spawnSync(bin, [png], { encoding: 'utf8', timeout: 60_000 });
  return r.status === 0 ? r.stdout : null;
}
const ocrNorm = (x) => String(x).replace(/\s+\S*(Label|TextField\w*)$/, '').replace(/[\p{So}\p{Sk}\uFE0F\u2139]/gu, '')
  .replace(/[\s·•・。．，,、：:;；（）()「」\[\]【】<>＞…\-—_|/！!]+/g, '').toLowerCase();
function visibleOnShot(ocr, val) {
  const o = ocrNorm(ocr.replace(/\n/g, ''));
  const parts = String(val).replace(/\s+\S*(Label|TextField\w*)$/, '').split(/\s{2,}/).filter(q => ocrNorm(q));
  return parts.length === 0 || parts.every(q => o.includes(ocrNorm(q)));
}

// 整行与 OCR 全文的最佳窗口相似度（1 - 编辑距离/长度，都先 ocrNorm）；不足 8 字返回 0 —— 短串模糊匹配没有区分度
function fuzzyOnShot(ocr, line) {
  const t = ocrNorm(String(line).replace(/\s+\S*(Label|TextField\w*)$/, '')), o = ocrNorm(ocr.replace(/\n/g, ''));
  if (t.length < 8 || !o.length) return 0;
  const n = t.length; let best = 0;
  // 半全局编辑距离：t 必须整段对齐，o 里任意起止（经典 approximate substring matching）
  let prev = new Array(n + 1).fill(0).map((_, i) => i);
  for (let j = 1; j <= o.length; j++) {
    const cur = [0];
    for (let i = 1; i <= n; i++) cur[i] = Math.min(prev[i] + 1, cur[i - 1] + 1, prev[i - 1] + (t[i - 1] === o[j - 1] ? 0 : 1));
    best = Math.max(best, 1 - cur[n] / n);
    prev = cur;
  }
  return best;
}

function execObserveUI(recipe, params, dir, udid, ctx = {}) {
  // Android：步骤用 adb 驱动（{serial}），画面层级取 uiautomator dump，截图取 screencap —— 读值与截图仍是同一动作。
  // 没有这一支时，Android 上「界面上验」的断言永远截不到读值那一刻的图，evidence_gap 怎么重试都补不上。
  const android = ctx.platform === 'android';
  if (android && !udid) return { error: 'Android 的 UI 通道要本 run 占着的设备：先 acceptkit device acquire --run <运行>' };
  let port = android ? '' : resolvePort(recipe, udid, ctx);
  if (udid && !android) { const bad = portNotOf(port, udid); if (bad) return { error: bad }; }
  // 没占设备就按端口认设备 = 谁在这个端口上就读谁：同机两台模拟器时读到的是别人那台。iOS 也和 Android 一样先占设备
  if (!udid) return { error: `${android ? 'Android' : 'iOS'} 的 UI 通道要本 run 占着的设备：先 acceptkit device acquire --run <运行>（不按端口猜是哪台）` };
  const sim = udid;
  const adb = android ? `${adbPath()} -s ${sim}` : '';
  //  步骤间传值：一步可以 `capture: {名字: "正则"}` 把自己的输出抓进 vars，
  //  后面的步骤用 `{var.名字}` 引用。为什么需要：
  //  记录列表是**活的流** —— 真实 app 流量与调试通道自己的本地调用都在持续产生记录，
  //  「点列表第一行」永远点不到你刚 emit 的那条（点进去的往往是 app 自身的真实流量）。
  //  唯一可靠的锁定方式是拿 emit 回的记录 id 去筛 —— 那个 id 只有运行时才知道。
  const vars = {};
  const fill = (t) => String(t).replace(/\{port\}/g, port).replace(/\{udid\}/g, sim).replace(/\{serial\}/g, sim)
    .replace(/\{param\.([a-zA-Z0-9_]+)\}/g, (_, k) => params[k] === undefined ? '' : String(params[k]))
    .replace(/\{var\.([a-zA-Z0-9_]+)\}/g, (_, k) => vars[k] === undefined ? '' : String(vars[k]));
  const ran = [];
  for (const st of recipe.steps || []) {
    if (!st.cmd) continue;
    if (!android && /\{port\}/.test(st.cmd)) { const bad = portNotOf(port, sim); if (bad) return { error: `步骤「${st.do}」开跑前：${bad}`, raw: ran.join('\n') }; }
    const cmd = fill(st.cmd);
    if (/\{param\./.test(cmd)) return { error: `步骤「${st.do}」里的参数没填上：${cmd}` };
    if (/\{var\./.test(cmd)) return { error: `步骤「${st.do}」引用了还没被 capture 的变量：${cmd}` };
    // Android 配方的驱动脚本直接调 adb：login shell 的 PATH 里常常没有 SDK 的 platform-tools（实测：
    // 驱动脚本报 FileNotFoundError: 'adb'，界面观测一条都跑不起来）。工具已经找到 adb，就把它所在目录放进 PATH。
    // login shell 会按 profile 重置 PATH，所以前缀要写进命令本身，不能只靠 env。
    const adbDir = android && adbPath() !== 'adb' ? dirname(adbPath()) : null;
    const x = spawnSync('bash', ['-lc', adbDir ? `export PATH="${adbDir}:$PATH"; ${cmd}` : cmd], { encoding: 'utf8', timeout: st.timeout_ms || 60_000, maxBuffer: 64 * 1024 * 1024 });
    const out = (x.stdout || '') + (x.stderr || '');
    for (const [k, re] of Object.entries(st.capture || {})) {
      const m = out.match(new RegExp(re));
      if (!m) return { error: `步骤「${st.do}」的 capture「${k}」没抓到（正则 ${re}）—— 抓不到就别往下走，否则后面锁定的是别人的决策\n   命令：${cmd.slice(0, 300)}\n   输出末尾：${out.trim().slice(-400) || '（无输出）'}`, raw: ran.join('\n') };
      vars[k] = m.length > 1 ? m[1] : m[0];
    }
    ran.push(`$ ${cmd}\n${out.trim().slice(0, 20000)}`);
    // 步骤跑的那几秒里端口可能换到另一台（老通道端口在两台模拟器间来回换）：连之前核过不够，跑完再核一次，中途换了主人这一步就不算数
    if (!android && /\{port\}/.test(st.cmd) && !/--relaunch|launch\b/.test(cmd)) { const bad = portNotOf(port, sim); if (bad) return { error: `步骤「${st.do}」跑的时候端口换了主人：${bad}`, raw: ran.join('\n') }; }   // 步骤输出就是自证（装包时刻 / pid / 采样），别截短（截太短会把 pid 与采样信息丢掉）
    if (x.status !== 0 && !st.ignore_failure) return { error: `步骤「${st.do}」失败（exit ${x.status}）：${cmd}\n${(x.stderr || x.stdout || '').slice(0, 300)}`, raw: ran.join('\n') };
    if (st.settle_ms) spawnSync('sleep', [String(st.settle_ms / 1000)]);
  }
  spawnSync('sleep', [String((recipe.settle_ms || 800) / 1000)]);
  // 步骤里可能冷启过（--relaunch）：主 app 换了端口就跟过去，读画面与截图都要对着它
  const moved = android ? '' : resolvePort(recipe, sim, ctx);
  if (moved && moved !== String(port)) { ran.push(`（冷启后主 app 端口 ${port} → ${moved}）`); port = moved; }
  if (!android) { const bad = portNotOf(port, sim); if (bad) return { error: `读画面前：${bad}`, raw: ran.join('\n') }; }
  // 读项全是 OCR 的（判据面是只停一两秒的提示之类）：先截图再抓层级。高负载时抓一次层级要十几秒，
  // 先抓层级再截图，截到的已经是提示消失之后的画面（实测：提示 1.9 秒，截图落在 11 秒后）
  const allOcr = android && (recipe.read || []).length > 0 && (recipe.read || []).every(r => r.source === 'ocr');
  const ts0 = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  const tmpEarly = allOcr ? join(process.env.TMPDIR || '/tmp', `acceptkit-obs-${process.pid}-${ts0}-early.png`) : null;
  const early = allOcr ? spawnSync('bash', ['-c', `${adb} exec-out screencap -p > ${JSON.stringify(tmpEarly)}`], { encoding: 'utf8', timeout: 30_000 }) : null;
  if (allOcr) ran.push(`（读项全是 OCR：先截图 ${new Date().toISOString()}，再抓层级）`);
  const h = android ? androidScreen(adb) : fetchHierarchy(port);
  if (h.unknown) return { error: `导航完了但拿不到 UI 层级：${h.reason}`, raw: ran.join('\n') };
  // 抓树前后各核一次。仍有的缺口：抓树那几秒里端口换到别台又换回来，两次都核得过 —— 项目侧要靠选端口时不用会换台的通道来堵
  if (!android) { const bad = portNotOf(port, sim); if (bad) return { error: `读画面时端口换了主人：${bad}`, raw: ran.join('\n') }; }
  const seq = (android ? h.nodes.map(n => n.text) : h.nodes.filter(h.visible).map(h.textOf)).map(t => t.trim()).filter(Boolean);
  const texts = [...new Set(seq)];
  const read = {}, readMatch = {};
  for (const rd of recipe.read || []) {
    if (rd.source === 'ocr') continue;   // 截图之后从同一张图的 OCR 里读（见下）
    const re = new RegExp(rd.pattern === undefined && rd.desc ? /^[\s\S]+$/.source : fill(rd.pattern), rd.flags || '');
    if (rd.desc && !android) return { error: `read「${rd.key}」用了 desc（按 content-desc 找节点），只有 Android 支持；iOS 用 pattern / after`, raw: ran.join('\n') };
    const pool = readPool(rd, { seq, texts, nodes: android ? h.nodes : [] }, fill);
    const hitLine = pool.find(t => re.test(t));
    const m = hitLine ? hitLine.match(re) : null;
    read[rd.key] = m ? (m.length > 1 ? (m.length === 2 ? m[1] : m.slice(1)) : m[0]) : null;
    if (m) readMatch[rd.key] = m[0];
  }
  // 截图：就在读值这一刻；sidecar 记下读到了什么，让图可追溯到判定
  const ts = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  const rel = `shots/obs-${ctx.id || 'x'}-${ts}.ui.png`;
  mkdirSync(join(dir, 'shots'), { recursive: true });
  // simctl io 在 Xcode 27 上直写外接卷报 Operation not permitted：先写 $TMPDIR 再拷进运行目录（与 shot 同一处理）
  const tmpPng = join(process.env.TMPDIR || '/tmp', `acceptkit-obs-${process.pid}-${ts}.png`);
  const shot = early && early.status === 0 && existsSync(tmpEarly) ? (renameSync(tmpEarly, tmpPng), early)
    : android ? spawnSync('bash', ['-c', `${adb} exec-out screencap -p > ${JSON.stringify(tmpPng)}`], { encoding: 'utf8', timeout: 30_000 })
    : spawnSync('xcrun', ['simctl', 'io', sim, 'screenshot', tmpPng], { encoding: 'utf8' });
  if (shot.status === 0 && existsSync(tmpPng)) { try { writeFileSync(join(dir, rel), readFileSync(tmpPng)); unlinkSync(tmpPng); } catch { /* 拷不过去下面按没截到处理 */ } }
  const ok = shot.status === 0 && existsSync(join(dir, rel)) && statSync(join(dir, rel)).size > 1024;
  // 界面通道的结论就靠这张图：没截到不许记 pass（实测踩过：截图写失败时照样判 pass、证据里只有原文）
  if (!ok) return { error: `读到值的那一刻没截到图（${String(shot.stderr || shot.stdout || '').trim().slice(0, 200) || '文件不存在或过小'}）`, raw: ran.join('\n') };
  // 读值必须在截图上可见：看不见的置空（等于没读到），并在原文与侧车里记下
  let ocr_check = null;
  if (ok) {
    const ocr = ocrText(join(dir, rel));
    if (ocr === null) ocr_check = { status: 'ocr_unavailable' };
    else {
      const offscreen = [], how = {};
      for (const [k, v] of Object.entries(read)) {
        if (v === null || v === undefined) continue;
        const vals = Array.isArray(v) ? v : [v];
        if (vals.every(x => x === null || x === '' || visibleOnShot(ocr, x))) { how[k] = 'exact'; continue; }
        // 值本身太短或被 OCR 认歪时，退一步核「整条命中行」：精确包含，或 ≥8 字的整行与截图某段相似度 ≥0.8
        // （例：等宽 JSON 行「"scene" : "some_engine_switch"」被 OCR 认成「sone enaine switch」）。
        // 屏外的行在截图上找不到任何相近片段，所以这一步不会把被盖住的读值放进来。
        const line = readMatch[k];
        const fz = line ? fuzzyOnShot(ocr, line) : 0;
        if (line && (visibleOnShot(ocr, line) || fz >= 0.8)) { how[k] = visibleOnShot(ocr, line) ? 'line_exact' : `line_fuzzy:${fz.toFixed(2)}`; continue; }
        offscreen.push(k); read[k] = null;
      }
      // source:"ocr" 的读项：视图树读不到的窗口（例：内部登录校验 / SSO 之类的独立窗口，UI 层级抓取
      // 里没有它的任何文字，UI 通道读到的是被盖住的下层页面）—— 直接在这张截图的 OCR 文本里按行匹配。
      // 值就取自图本身，天然「在屏上」，不再过上面的屏外闸。
      const ocrLines = ocr.split('\n').map(t => t.trim()).filter(Boolean);
      if ((recipe.read || []).some(r => r.source === 'ocr')) ran.push(['── 截图 OCR 全文 ──', ...ocrLines].join('\n'));
      for (const rd of (recipe.read || []).filter(r => r.source === 'ocr')) {
        const pat = fill(rd.pattern);
        const re = new RegExp(pat, rd.flags || '');
        let hitLine = ocrLines.find(t => re.test(t));
        // 正则里明写了跨行（[\s\S] 或 \n）：作者要的是「同一条记录里这几个字段都在」，逐行永远匹配不上。
        // 逐行没中才在整屏文本上再试；单行正则不走这条，免得把不相干的两行拼出假阳性。
        // 实例：一条断言要同一条记录里的三个字段都在，而 OCR 槽只有两个。
        if (!hitLine && /\[\\s\\S\]|\\n/.test(pat) && re.test(ocrLines.join('\n'))) hitLine = ocrLines.join('\n');
        const m = hitLine ? hitLine.match(re) : null;
        read[rd.key] = m ? (m.length > 1 ? (m.length === 2 ? m[1] : m.slice(1)) : m[0]) : null;
        how[rd.key] = m ? 'ocr_source' : 'ocr_source_miss';
        if (m) ran.push(`（OCR 读值 ${rd.key}：截图上的行「${hitLine}」）`);
      }
      ocr_check = { status: offscreen.length ? 'offscreen_values_dropped' : 'all_visible', offscreen, how };
      if (offscreen.length) ran.push(`（OCR 闸：${offscreen.join('、')} 的读值不在截图上 —— 来自被盖住的下层视图，作废）`);
    }
  }
  // 事中检测：读到的值在这张图上认得出（OCR 闸留下的非空读值），几乎纯色也只是空页面
  const seen = () => Object.entries(ocr_check?.how || {}).some(([k, h]) => h !== 'ocr_source_miss' && ![null, undefined, ''].includes(read[k]));
  const bk = ok ? observeBlank(dir, rel, ran, ctx, seen) : {};
  if (bk.error) return bk;
  const blank = bk.blank || null;
  const pid = android ? androidPid(adb, appOf('android', ctx).package) : appPid(sim, appOf('ios', ctx).bundle);
  const meta = { kind: 'ui_observe', ...(android ? { platform: 'android' } : {}), run: ctx.run, op: ctx.op, udid: sim, port, pid, at: new Date().toISOString(),
                 page_title: h.pageTitle || null, texts_read: read, vars, ocr_check, visible_text_count: texts.length, steps: (recipe.steps || []).map(s => s.do),
                 checks: { blank, screen_text_source: 'hierarchy', screen_text_excerpt: mask(ROOT, texts.join(' ')).slice(0, 300) } };
  return { data: { page_title: h.pageTitle || null, read, texts, vars }, raw: ran.concat(['── 画面可见文本 ──', ...texts]).join('\n'),
           cmdLine: `[ui] ${(recipe.steps || []).map(s => s.do).join(' → ')} → 读画面 → 截图`,
           ...(ok ? { ui_shot: rel, ui_meta: meta } : {}) };
}

// observe 的 ui / web 通道共用：读值那一刻的截图几乎纯色，就什么都证明不了 —— 删图，按通道失败处理。
// seen() = 读到的值在这张图上认得出（空状态之类的页面本来就几乎是空的）：只提示。只在几乎纯色时才调（web 要跑 OCR）。
// 拒收要说清另一条路：白屏本身就是被测物的问题时记 fail，别用 --record-channel-failure 记成取证手段的缺口。
// → { blank }（写进 sidecar）| { error, raw }（调用方原样返回）
function observeBlank(dir, rel, ran, ctx, seen) {
  let blank = null;
  try { const img = decodePng(readFileSync(join(dir, rel))); blank = img && blankness(img); } catch { /* 解不开：不当成纯色 */ }
  const released = !!blank && blank.ratio >= BLANK_REFUSE && seen();
  const v = blankVerdict(blank, { readable: released, what: `等画面出来再观测；等够了还是这样、白屏本身就是被测 app 的问题：`
    + `acceptkit record ${ctx.run || '<run>'} --expect ${ctx.id || '<E>'} --status fail --failure-of subject --actual "<等了多久、画面上是什么>"`
    + `（这个 run 还没有 app 截图时再加 --allow-no-shot "读值那一刻画面是纯色，截图被事中检测拒收"）` });
  if (v?.refuse) { try { unlinkSync(join(dir, rel)); } catch {} return { error: `读值那一刻的截图：${v.refuse}`, raw: ran.join('\n') }; }
  if (v?.hint) ran.push(`（事中检测：${v.hint}）`);
  return { blank: blank && { ratio: blank.ratio, color: blank.color, ...(released ? { released_by: 'read_on_shot' } : {}) } };
}

// 被测 App 的调试端口：由项目 pack.resolvePort 决定（按进程定，别按「上次是几号」猜）；
// 没有钩子时用 ACCEPTKIT_APP_PORT → 配方里的 port → 宿主登记的 ios.port。
// 给了设备就只认此刻在这台上监听的端口：核不到返回空（调用方报「没有 app 在监听」），不回落到固定端口 ——
// 冷启后 app 还没开始监听时，固定端口往往正被同机另一台模拟器占着，读到的是别人那台（实测 2026-12-01）。
const resolvePort = (recipe, udid, ctx = {}) => {
  const p = (PACK.resolvePort ? PACK.resolvePort(recipe, udid, HELPERS) : null)
    || process.env.ACCEPTKIT_APP_PORT || recipe.port || appOf('ios', ctx).port || '';
  return udid && p && portOwnerSim(p) !== udid ? '' : p;
};

// 观测执行器注册表：内置通用通道 + 项目 pack.observers 提供的私有通道（同一个接口）。
// 通道不存在 ≠ 判定：返回 error，由 observeOne 走后备通道或显式记为能力缺口。
const WEB_CLI = join(REPO_ROOT, 'adapters', 'web', 'cli.mjs');
const packPath = () => (PACK._none ? null : join(ROOT, CFG.pack || 'pack.mjs'));
function webCli(args) {
  const pp = packPath();
  const x = spawnSync(process.execPath, [WEB_CLI, ...args, ...(pp ? ['--pack', pp] : [])], { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  const line = (x.stdout || '').trim().split('\n').pop() || '';
  try { return JSON.parse(line); } catch { return { ok: false, error: `web 载体没有返回 JSON：${(x.stderr || x.stdout || '').slice(0, 300)}` }; }
}
const webPort = (params = {}, recipe = {}, ctx = {}) => String(params.port || recipe.port || process.env.ACCEPTKIT_WEB_PORT || appOf('web', ctx).port || '');
// 一个验收运行一个标签页（记在运行结果 browser.target）：observe / shot 只连它。
// 以前连的是端口上「当前那个标签页」：上一个运行留下的页面被下一个运行截进去当结论图（实测一个纯接口用例的 5 张结论图拍的全是别的运行的发布单）。
// res：调用方手里的运行结果（observe 末尾会整份写回，在这里改它才不会被覆盖）；不给就现读现写。
function runTab(run, port, { res = null, url = null } = {}) {
  const r = res || loadResult(run);
  const cur = r.browser && String(r.browser.port) === String(port) ? r.browser.target : null;
  const x = webCli(['tab', '--port', String(port), ...(cur ? ['--target', cur] : []), ...(url ? ['--url', url] : [])]);
  if (!x.ok) return { error: `开不了运行 ${run} 自己的标签页：${x.error}` };
  if (x.target !== cur) { r.browser = { port: Number(port), target: x.target, opened_at: new Date().toISOString() }; if (!res) saveResult(run, r); }
  return { target: x.target, fresh: !!x.fresh };
}
const blankTabHint = run => `运行 ${run} 自己的标签页刚开、还是空白：先在里面打开要验的页面 —— acceptkit browser --run ${run} <网址>（登录态和这个浏览器里别的标签页共用），或在观测配方里写 url`;
const webTab = (params = {}, recipe = {}, ctx = {}) => String(params.tab || recipe.tab || appOf('web', ctx).tabMatch || '');
const BUILTIN_OBSERVERS = {
  ui: execObserveUI,
  // Web 页面：在页面里求值读判据，同一刻截图。读值与截图来自同一个动作（与 App 的 UI 通道同一纪律）。
  web: (recipe, params, dir, udid, ctx) => {
    const port = webPort(params, recipe, ctx);
    if (!port) return { error: 'web 观测缺调试端口（宿主登记的 web.port / 配方 port / ACCEPTKIT_WEB_PORT）' };
    const expr = params.eval || recipe.eval;
    if (!expr) return { error: 'web 观测缺 eval（在页面里求值的表达式，返回判据）' };
    const ts = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
    const rel = `shots/obs-${ctx.id || 'x'}-${ts}.ui.png`;
    mkdirSync(join(dir, 'shots'), { recursive: true });
    // 不在界面上验的断言（via=cli 读接口等）没有页面结论：不出页面截图，免得一张无关的页面图冒充结论图
    const e0 = ctx.c ? allExpects(ctx.c).find(x => x.id === ctx.id) : null;
    const pageShot = !e0 || viaOf(e0) === 'ui';
    const args = ['observe', '--port', port, '--eval', expr, ...(pageShot ? ['--out', join(dir, rel)] : [])];
    const url = params.url || recipe.url;
    if (ctx.run) {
      const t = runTab(ctx.run, port, { res: ctx.res });
      if (t.error) return { error: t.error };
      if (t.fresh && !url) return { error: blankTabHint(ctx.run) };
      args.push('--target', t.target);
    } else { const tab = webTab(params, recipe, ctx); if (tab) args.push('--tab', tab); }
    if (url) args.push('--url', String(url).replace(/\{project\}/g, ROOT));   // {project} = 项目目录（本地页面用 file://{project}/…）
    if (params.wait_ms || recipe.wait_ms) args.push('--wait', String(params.wait_ms || recipe.wait_ms));
    if (params.wait_for || recipe.wait_for) args.push('--wait-for', String(params.wait_for || recipe.wait_for));
    if (params.reload_eval) args.push('--reload-eval', String(params.reload_eval));
    if (params.click) args.push('--click', String(params.click), ...(params.click_eval ? ['--click-eval', String(params.click_eval)] : []));
    const r = webCli(args);
    if (!r.ok) return { error: `web 观测失败：${r.error || '未知错误'}` };
    const meta = { kind: 'ui_observe', platform: 'web', run: ctx.run, op: ctx.op, port, url: r.url, page_title: r.title,
                   at: new Date().toISOString(), texts_read: r.value, obscuring_check: r.obscuring_check, ...(r.reveal ? { reveal: r.reveal } : {}), ...(r.waited ? { waited: r.waited } : {}) };
    let shotOk = pageShot && existsSync(join(dir, rel)) && statSync(join(dir, rel)).size > 1024;
    const hints = [];
    if (!pageShot) hints.push(`（${ctx.id} 不在界面上验，没有页面结论，不出结论截图）`);
    // 结论图要拍到读到的值：页面上一个也找不到、或找到了却滚不进视口 → 这张图证明不了结论，不当结论图
    if (shotOk && r.reveal && r.reveal.found && !r.reveal.found.length && r.reveal.missing?.length) {
      shotOk = false; hints.push(`截图里找不到读到的值（${r.reveal.missing.slice(0, 3).join(' / ')}）：读值不是从这个画面上来的，这张图不当结论图。先把显示这些值的页面打开（acceptkit browser --run ${ctx.run} <网址>），再重跑 observe`);
    } else if (shotOk && r.reveal?.in_view === false) {
      shotOk = false; hints.push('读到的值在页面上，但滚不进视口：这张图拍不到它，不当结论图');
    }
    // 同一运行里别的断言的结论图和这张逐字节相同：多半是同一屏顶部，拍不到各自的判据
    if (shotOk) {
      const h = createHash('md5').update(readFileSync(join(dir, rel))).digest('hex');
      const twin = readdirSync(join(dir, 'shots')).find(f => f !== rel.slice(6) && /^obs-.+\.ui\.png$/.test(f) && !f.startsWith(`obs-${ctx.id}-`)
        && createHash('md5').update(readFileSync(join(dir, 'shots', f))).digest('hex') === h);
      if (twin) { meta.same_as = `shots/${twin}`; hints.push(`这张结论图和 ${twin} 一模一样：两条断言的判据不该在同一屏的同一处，核对截到的是不是各自的判据`); }
    }
    if (shotOk) {
      // 和 ui 通道同一道纯色闸。读值来自页面结构不是图，所以「图上认得出」要 OCR 在截图上找到读到的字
      const words = [];
      const leaf = v => { if (typeof v === 'string' && v.trim().length >= 2) words.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(leaf); };
      leaf(r.value);
      let ocr = null;   // 只在几乎纯色时才跑 OCR：别的画面用不着它
      const seen = () => { ocr = words.length ? ocrText(join(dir, rel)) : null; return ocr !== null && words.some(w => visibleOnShot(ocr, w)); };
      const bk = observeBlank(dir, rel, hints, ctx, seen);
      if (bk.error) return bk;
      meta.checks = { blank: bk.blank, screen_text_source: ocr !== null ? 'ocr' : 'none',
                      screen_text_excerpt: ocr ? mask(ROOT, ocr.replace(/\s+/g, ' ').trim()).slice(0, 300) : '' };
    }
    return { data: r.value, raw: [JSON.stringify({ url: r.url, title: r.title, value: r.value }, null, 1), ...hints].join('\n'),
             cmdLine: `[web] ${expr.slice(0, 120)} @ ${r.url}`, ...(shotOk ? { ui_shot: rel, ui_meta: meta } : {}) };
  },
  'file-grep': (recipe, params, dir) => {
    const f = join(dir, params.file || '');
    if (!params.file || !existsSync(f)) return { error: `日志文件不在 run 目录：${params.file}` };
    const re = new RegExp(params.pattern, params.flags || '');
    const matches = [];
    readFileSync(f, 'utf8').split('\n').forEach((t, i) => { if (re.test(t)) matches.push({ n: i + 1, text: t.slice(0, 400) }); });
    return { data: { file: params.file, pattern: params.pattern, count: matches.length, matches: matches.slice(0, 200) },
             cmdLine: `grep -nE '${params.pattern}' ${params.file}（run 目录内）` };
  },
  // 读 run 目录里的 JSON 产物（例：注入器的结果文件），按 pick 判逐条用例
  // 外挂观测会话（acceptkit sidecar start / stop 落盘的）：只读运行目录里的会话日志与元数据，不碰设备
  'sidecar-log': (recipe, params, dir) => observeSidecarLog(recipe, params, dir),
  'json-file': (recipe, params, dir) => {
    const f = join(dir, params.file || '');
    if (!params.file || !existsSync(f)) return { error: `JSON 文件不在 run 目录：${params.file}` };
    try { return { data: JSON.parse(readFileSync(f, 'utf8')), cmdLine: `读取 run 目录内 ${params.file}` }; }
    catch (e) { return { error: `不是合法 JSON：${params.file}（${e.message}）` }; }
  },
};
// 证据强度（docs/architecture.md「观测降级」）：S1 被测对象主动暴露的诊断接口 / S2 日志·网络·页面·产物 / S3 截图识别 / S4 人工
const STRENGTH_RANK = { S1: 1, S2: 2, S3: 3, S4: 4 };
const DEFAULT_STRENGTH = { ui: 'S2', web: 'S2', 'file-grep': 'S2', 'json-file': 'S2', 'sidecar-log': 'S2' };
const strengthOf = (recipe) => recipe.strength || PACK.observerStrength?.[recipe.exec] || DEFAULT_STRENGTH[recipe.exec] || 'S2';

function execObserve(recipe, params, dir, udid, ctx = {}) {
  const fn = (PACK.observers || {})[recipe.exec] || BUILTIN_OBSERVERS[recipe.exec];
  if (!fn) return { error: `缺少观测扩展「${recipe.exec}」（内置：${Object.keys(BUILTIN_OBSERVERS).join('/')}；项目 pack.observers：${Object.keys(PACK.observers || {}).join('/') || '无'}）`, missing_extension: recipe.exec };
  return fn(recipe, params, dir, udid, ctx, HELPERS);
}

const CAPTURE_REF = /\{step\.([A-Za-z0-9.]+?)\.([A-Za-z_][\w-]*)\}/g;
function resolveCaptures(o, r, c, run, id) {
  if (!o) return o;
  const pos = new Map(); walk(c.tree, (n, path, nodeId) => { pos.set(nodeId, nodeId); if (n.nid) pos.set(n.nid, nodeId); });
  const missing = [];
  const sub = v => typeof v === 'string' ? v.replace(CAPTURE_REF, (m, ref, k) => { const at = pos.get(ref), got = at && r.steps?.[at]?.captured?.[k];
    if (got == null) { missing.push({ ref: at || ref, k }); return m; } return String(got); })
    : Array.isArray(v) ? v.map(sub) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sub(x)])) : v;
  const out = sub(o);
  if (missing.length) die(`${id} 的判据要用这次运行里步骤记下的真实值，还没记：\n${missing.map(x => `   acceptkit record ${run} --step ${x.ref} --capture ${x.k}=<这一步真实产生的值> --evidence <截图或产物>`).join('\n')}`);
  return out;
}
function observeOne(run, r, c, id, opt) {
  const e = allExpects(c).find(x => x.id === id) || die(`断言 ${id} 不在用例里`);
  // 适用版本范围先于观测：被测包不在范围里的断言没有被测对象，观测只会拿别的东西来判。
  // 实例：旧流程已删的包上，「开关关」那一支的 observe 读到的是新流程的结果，一批断言被判成 pass ——
  // record 有这道闸，observe 的写入路径没有。这里经 cmdRecord 记 na，闸与 record 同一处。
  {
    const sc = scopesOf(c.tree)[id];
    if (sc && judge(sc, (r.meta || {}).build || {}).state === 'na') {
      console.error(`🚫 ${id}：被测包不在适用范围（${sc.component} < ${sc.below} 才适用）—— 不观测，记 na`);
      if (opt.try) return;   // 试跑不写结果
      cmdRecord({ pos: [run], opt: { expect: id, status: 'na', actual: `[applies] ${sc.why || ''}`.slice(0, 1200),
        'blocked-kind': '' } });
      // cmdRecord 自己落了盘；调用方手里的 r 是旧的，不刷新的话 cmdObserve 末尾会拿它把 na 覆盖回去
      Object.assign(r, loadResult(run));
      return;
    }
  }
  // 断言声明了 platforms 且本轮平台不在里面：记 na，不跑任何配方（以前会拿另一端的参数跑本端配方，
  // 参数全空，记出假 blocked 或静默不记）。已经记错的（例如假 blocked）重跑 observe 就改成 na，阻塞随之关掉。
  const naWhy = platformNaWhy(e, runtimePlatform(c, r));
  if (naWhy) {
    console.error(`⏭️  ${id}：${naWhy} —— 不观测，记 na`);
    if (opt.try) return;
    cmdRecord({ pos: [run], opt: { expect: id, status: 'na', actual: naWhy, since: '', 'blocked-kind': '', [PLATFORM_NA]: runtimePlatform(c, r) } });
    Object.assign(r, loadResult(run));
    return;
  }
  const o0 = e.observe || die(`${id} 没有 observe 规格${e.machine ? `（只有文本 machine：${e.machine}）` : ''}`);
  const plat = runtimePlatform(c, r) || die(`${c.case} 是 platform=both 的用例，这轮跑在哪端要先 device acquire --run ${run}（它会把平台记进 run）`);
  // 一条断言一个目的、各端一份翻译：按本轮平台取那一支。
  // 该平台没译 ⇒ **na**（这条在这一端不适用/还没译），不是 fail 也不是 blocked ——
  // 把「还没译」记成 fail 会读成产品缺陷，记成 blocked 会读成装置坏了，两种都误导。
  const o = resolveCaptures(bindingOf(o0, plat), r, c, run, id);
  if (o === null) {
    const have = bindingPlatforms(o0).join(' / ') || '（空）';
    console.error(`⏭️  ${id}：${plat} 上还没有这条断言的读法（已译：${have}）—— 记 na，不是 fail`);
    if (opt.try) return;
    cmdRecord({ pos: [run], opt: { expect: id, status: 'na', actual: `${plat} 未译：observe.by 里只有 ${have}`,
      since: '', 'blocked-kind': '', [PLATFORM_NA]: plat } });
    Object.assign(r, loadResult(run));   // 同上：别让末尾的 saveResult 把 na 覆盖掉
    return;
  }
  if (!normalizePlatforms(c).length) die(`${c.case} 没声明 platform —— 不再按 iOS 缺省解析操作配方，先把 platform 写上`);
  // 前提与环境核对闸放在执行观测之前：没核完就不去碰设备（观测本身也会改 app 状态，比如导航到诊断页）
  if (!opt.try) {
    const why = preGate(runDir(run), r, c, run, e.role, { expectId: id, cfg: CFG, cfgSets: loadConfigSets(ROOT) });
    if (why) die(`${id} 不观测：${why}`);
  }
  const host = hostOfCase(c, plat);
  const tryGuess = { tryGuess: !!opt.try };
  const recipe = opRecipe(o.op, plat, host, tryGuess);
  if (recipe.error) die(recipe.error);
  const dir = runDir(run);
  const get = (params, rc = recipe) => {
    if (rc.error) return { error: rc.error };
    if (rc.absent) return { error: `该观测操作在 ${PLATFORM_LABEL[plat] || plat} 侧没有实现` };
    if (opt['from-file'] && rc === recipe && rc.exec === 'diag') {
      const src = resolve(String(opt['from-file']));
      if (!existsSync(src)) die(`--from-file 不存在：${src}`);
      return { raw: readFileSync(src, 'utf8'), cmdLine: `（离线复判）读取已采集的原始输出 ${src.startsWith(dir) ? src.slice(dir.length + 1) : src}` };
    }
    return execObserve(rc, params, dir, r.device?.key ? liveAddress(run, r) : r.device?.udid, { run, id, c, op: o.op, platform: plat, res: r });
  };
  const parse = (x) => {
    if (x.error) return { error: x.error };
    if (x.data) return { data: x.data };
    const d = extractJSON(x.raw);
    if (!d) return { error: '输出里抠不出 JSON（通道不通？看 raw）' };
    if (d.ok === false) return { error: `命令返回 ok:false —— ${JSON.stringify(d.error || d.message || d).slice(0, 200)}` };
    return { data: d };
  };
  // --set k=v 覆盖规格里的参数（例：老 run 的日志不在约定位置 evidence/app.log，而在 evidence/run3/app.log）
  const sets = Object.fromEntries([].concat(opt.set ?? []).map(s => { const i = String(s).indexOf('='); return [String(s).slice(0, i), String(s).slice(i + 1)]; }));
  // 观测降级（docs/architecture.md）：主通道不可用时按 fallback 顺序尝试后备通道；实际用的是哪条、强度几级都记下来。
  let main = get({ ...(o.params || {}), ...sets });
  let pm = parse(main);
  let usedRecipe = recipe, usedOp = o.op, usedChecks = o.checks;
  const ladder = [{ op: o.op, ok: !pm.error, error: pm.error || null }];
  if (pm.error) for (const fb of o.fallback || []) {
    const rc = fb.op ? opRecipe(fb.op, plat, host, tryGuess) : recipe;
    const m2 = get({ ...(fb.params || {}), ...sets }, rc);
    const p2 = parse(m2);
    ladder.push({ op: fb.op || o.op, ok: !p2.error, error: p2.error || null });
    if (!p2.error) { main = m2; pm = p2; usedRecipe = rc; usedOp = fb.op || o.op; usedChecks = fb.checks || o.checks; break; }
  }
  const strength = strengthOf(usedRecipe.error ? {} : usedRecipe);
  // 前提（阳性对照）：可以有多条，每条可带自己的 params 单独观测一次 ——
  // 例：「0 次 event_x」要配「同一份日志里 hit_y > 0」；有的还要再加「写入闸没被关过」。
  // 前提可以换一种观测方式（gd.op）—— 例：主判定查日志，前提「写入闸开着」要读运行时属性
  const gs = guardsOf(o).map(gd => {
    const rc = gd.op ? opRecipe(gd.op, plat, host, tryGuess) : recipe;
    const px = (gd.params || gd.op) ? parse(get({ ...(gd.op ? {} : (o.params || {})), ...sets, ...(gd.params || {}) }, rc)) : pm;
    const V = px.error ? [] : pick(px.data, gd.pick);
    return { gd, px, V, ok: !px.error && evalPredicate(V, gd.predicate) };
  });
  const badG = gs.find(x => !x.ok);
  const pg = badG?.px || gs[0]?.px;   // 落盘用：优先留下不成立的那条前提的原文

  let status, reason; const lines = [];
  // 通道失败 / 画面上一个判据都没读到 ≠ 判定。例：目标行被惯性滚出屏幕，read=null，若照记就成了 FAIL；
  // 导航失败则被记成 blocked:capability —— 两个都是执行缺口。不改记录，报错退出，修通道再观测。
  if (!pm.error && main.ui_meta?.vars?.reached === '0' && !opt['record-channel-failure']) {
    console.error(`⚠️  ${id}：重复触发 ${main.ui_meta.vars.emits} 发都没走到目标分支 —— 没抽中不是 fail，不改记录（截图 ${main.ui_shot || '无'} 如实是最后一发）`);
    noteAttempt(r, id, { outcome: 'not_sampled', emits: Number(main.ui_meta.vars.emits) || null, shot: main.ui_shot || null });
    process.exitCode = 4; return;
  }
  // OCR 闸把某个读值判为「不在截图上」时，凡是用到它的判定都不能下结论 —— 那是取景/层级问题，不是产品不符（照记会误记成 fail）
  const dropped = main.ui_meta?.ocr_check?.offscreen || [];
  if (!pm.error && dropped.length && (o.checks || []).some(ch => dropped.some(k => String(ch.pick).includes(`read.${k}`)))
      && !opt['record-channel-failure']) {
    console.error(`⚠️  ${id}：读值 ${dropped.join('、')} 在视图树里有、截图上看不到（OCR 闸置空），不改记录 —— 先把那一行摆进画面再观测`
      + (main.ui_shot ? `（截图：${main.ui_shot}）` : ''));
    noteAttempt(r, id, { outcome: 'offscreen_read', dropped, shot: main.ui_shot || null });
    process.exitCode = 3; return;
  }
  const unread = !pm.error && (usedRecipe.exec === 'ui' || usedRecipe.exec === 'web') && (usedChecks || []).length
    && (usedChecks || []).every(ch => pick(pm.data, ch.pick).every(v => v === null || v === undefined));
  if ((pm.error || unread) && !opt['record-channel-failure']) {
    console.error(`⚠️  ${id}：观测没拿到判据，不改记录 —— ${pm.error || '画面上没读到 ' + o.checks.map(ch => ch.pick).join('、')}`
      + (main.ui_shot ? `（这一刻的截图：${main.ui_shot}）` : ''));
    noteAttempt(r, id, { outcome: 'channel_failure', why: String(pm.error || 'unread').slice(0, 200), shot: main.ui_shot || null });
    process.exitCode = 3; return;
  }
  if (pm.error) { status = 'blocked'; reason = `观测通道失败：${pm.error}`; }
  else if (badG) {
    for (const x of gs) { lines.push(`前提 ${x.gd.pick} = ${JSON.stringify(x.V).slice(0, 300)}  → ${x.ok ? '成立' : `不成立（要求 ${fmtPred(x.gd.predicate)}）`}`); if (!x.ok) break; }
    status = 'blocked'; reason = `前提不成立，无从判定：${badG.gd.why || '输入/阳性对照没有出现'}`;
  } else {
    for (const x of gs) lines.push(`前提 ${x.gd.pick} = ${JSON.stringify(x.V).slice(0, 300)}  → 成立`);
    // pick 落在对象上（例：read.hit 是 {"_":[…]}）时，any_match 拿到的是 "[object Object]"，静默判不成立。这是判据写错了，不是被测物的结论：不记，点名改法
    const objPick = (usedChecks || []).map(ch => [ch, pick(pm.data, ch.pick)]).find(([ch, V]) => !['nonempty', 'empty', 'count_gt'].includes(Object.keys(ch.predicate || {})[0])
      && [].concat(V).some(v => v && typeof v === 'object' && !Array.isArray(v)));
    if (objPick) {
      const [ch, V] = objPick, keys = Object.keys([].concat(V).find(v => v && typeof v === 'object') || {});
      console.log(`⏸ ${id} 没记：判据 ${ch.pick} 取到的是对象（键：${keys.join(' / ') || '无'}），${Object.keys(ch.predicate)[0]} 判不了对象 —— 改用例，把 pick 写到值上（例：${ch.pick}.${keys[0] || '<键>'}）`);
      return { held: 'bad_pick', status: null };
    }
    const res = (usedChecks || []).map(ch => {
      const V = pick(pm.data, ch.pick); const ok = evalPredicate(V, ch.predicate);
      lines.push(`${ch.pick} = ${JSON.stringify(V).slice(0, 300)}  → ${ok ? '成立' : '不成立'}（要求 ${fmtPred(ch.predicate)}）`);
      return ok;
    });
    status = res.every(Boolean) ? 'pass' : 'fail';
    reason = status === 'pass' ? '全部判定条件成立' : `判定条件不成立：${usedChecks.filter((_, i) => !res[i]).map(ch => ch.pick).join('、')}`;
  }
  // 最低证据强度：实际强度弱于断言要求的，不记通过，记能力缺口（降级必须显式）。
  if (status === 'pass' && o.min_strength && STRENGTH_RANK[strength] > STRENGTH_RANK[o.min_strength]) {
    status = 'blocked';
    reason = `证据强度不够：实际 ${strength}（${usedOp}），断言要求至少 ${o.min_strength}`;
  }
  if (usedOp !== o.op) lines.push(`（主通道 ${o.op} 不可用：${ladder[0].error}；降级到 ${usedOp}，强度 ${strength}）`);
  // 有效截图规则（与 record 同一道闸）：这个运行还没有 app 截图、这次也不是 UI 通道（读值那一刻会截图），
  // pass / fail 就不记。在打印之前拦：以前先打「✅ = pass」再把结果退回去，执行者看输出以为记上了。
  // 正式观测才拦；--try / --dry-run 本来就不写，照常打印判定。
  if (['pass', 'fail'].includes(status) && !main.ui_shot && !opt.try && !opt['dry-run'] && needsShot(run, r)) {
    console.log(`⏸ ${id} 判定${status === 'pass' ? '成立' : '不成立'}（${status}）但没记：本运行还没有 app 截图，先 acceptkit shot ${run} --step <nN> 再重跑 observe\n   ${lines.join('\n   ')}`);
    return { held: 'no_shot', status };
  }
  console.log(`${ICON[status]} ${id} = ${status}  ← observe ${o.op}${o.params?.command ? ' ' + o.params.command : ''}\n   ${lines.join('\n   ')}\n   ${reason}`);
  if (opt['dry-run'] || opt.try) {
    if (recipe.state === 'guess') console.error(`   （试跑用的是推测的配方 ${o.op}：核对读到的值和截图对得上，再 acceptkit ops verify ${o.op} --platform ${plat}${host ? ` --host ${host}` : ''}，之后才记结论）`);
    return;
  }

  // 原文 + 解析 + 四段式 + 卡片，全部进 run 目录；卡片是「判定所需信息全在图上」的视觉证据
  const ts = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  const base = `obs-${id}-${ts}`;
  mkdirSync(join(dir, 'evidence', 'obs'), { recursive: true });
  const evs = [];
  const put = (rel, body) => { writeFileSync(join(dir, rel), mask(ROOT, body)); evs.push(rel); };
  // UI 通道：读到值那一刻截的图就是这条断言的视觉证据（sidecar 里有页面标题、读到的文本、pid）
  if (main.ui_shot) { evs.push(main.ui_shot); if (main.ui_meta) { main.ui_meta.expect = id; writeFileSync(join(dir, main.ui_shot + '.json'), JSON.stringify(main.ui_meta, null, 2)); } }
  if (main.raw !== undefined) put(`evidence/obs/${base}.raw.txt`, main.raw);
  // .json / .txt 是工具对原文的摘要，单看判不了（盲审一律 insufficient），而一份被驳回就会把整条断言退回 todo。
  // 有 raw 时它们只落盘、不挂成断言证据；没有 raw 的通道才把 .txt 挂上兜底。
  const hasRaw = main.raw !== undefined;
  const side = (rel, body) => { writeFileSync(join(dir, rel), mask(ROOT, body)); };
  if (pm.data) (hasRaw ? side : put)(`evidence/obs/${base}.json`, JSON.stringify(pm.data, null, 1));
  if (guardsOf(o).some(gd => gd.params) && pg?.data && pg !== pm) put(`evidence/obs/${base}.guard.json`, JSON.stringify(pg.data, null, 1));
  const verdictWord = { pass: 'PASS', fail: 'FAIL', blocked: 'BLOCKED' }[status];
  (hasRaw ? side : put)(`evidence/obs/${base}.txt`, [
    `########## ${c.case} / ${id} ##########`,
    `采集时间: ${new Date().toISOString()}`, '',
    `断言: ${id} — ${e.assert}`,
    `预期: ${(usedChecks || []).map(ch => `${ch.pick} ${fmtPred(ch.predicate)}`).join(' 且 ')}${guardsOf(o).length ? `（前提：${guardsOf(o).map(gd => `${gd.pick} ${fmtPred(gd.predicate)}`).join('；')}）` : ''}`,
    `命令: ${main.cmdLine || '—'}`,
    `实际:`, ...lines.map(l => '      ' + l),
    `判定: ${verdictWord} —— ${reason}`, '',
  ].join('\n'));
  // 不再渲染文字卡片：文字转成的图片是无效证据；图只认 UI 通道读值那一刻的 app 截图（上面的 ui_shot）

  if (!r.results[id]) r.results[id] = { status: 'todo', actual: '', evidence: [] };
  const cur = r.results[id];
  const restored = cur.status === 'todo' && cur.reverted_from === status;
  const changed = cur.status !== status && !restored;
  delete cur.reverted_from;
  cur.status = status;
  cur.actual = mask(ROOT, `[observe] ${reason}；${lines.join('；')}`.slice(0, 1200));
  // 重新观测 = 新结论**替换**旧的：同一断言先前 observe 产出的证据摘下（文件留在磁盘作历史），
  // 否则新的 BLOCKED 旁边还挂着旧的 FAIL，自相矛盾。
  // 只摘 obs-<id>-* 不够 —— 手挂的执行计划、旧摘要会一直挂着，被盲审逐份驳回后把新结论也拖回 todo。
  //    observe 产出的是这条结果性断言的全部判据，旧证据一律摘下（留在 superseded 台账，文件不删）。
  const stale = (cur.evidence || []).filter(x => !evs.includes(x));
  cur.evidence = [...new Set([...evs, ...(cur.evidence || []).filter(x => !stale.includes(x))])];
  if (stale.length) { cur.superseded = [...new Set([...(cur.superseded || []), ...stale])]; for (const x of stale) delete r.reviews?.[rkey(id, x)]; }
  cur.observed = { op: usedOp, exec: usedRecipe?.exec || null, at: new Date().toISOString(), offline: !!opt['from-file'], strength, spec: judgeSpec(e),
                   ...(ladder.length > 1 ? { ladder } : {}) };
  delete cur.why_manual;
  if (status === 'blocked') cur.blocked_kind = badG?.gd.blocked_kind || 'capability'; else delete cur.blocked_kind;
  // 前提不成立判 blocked 时也要进阻塞台账（否则 observe 判的 blocked 会绕过台账，直到 report 才被闸撞出来）
  if (status === 'blocked') {
    const demand = demandOfRun(ROOT, r, c);
    const b = raiseBlocker(ROOT, { demand, run, caseName: c.case, expect: id, kind: cur.blocked_kind,
      text: cur.actual, unlock: badG ? `让前提成立：${badG.gd.why || badG.gd.pick || '见 observe 规格的 guard'}`
        : pm.error ? `修好观测通道：${pm.error}`
        : '接入证据强度够的观测通道（断言的 min_strength），或由 owner 决定这条降低要求' });
    if (b && !b.reported) console.error(`   📮 已登记阻塞 ${b.id}（${id}）—— 补解锁条件与复盘后 acceptkit blockers ${demand} --raise`);
  } else closeBlockersOn(run, r, c, id, status);
  r.reviews ??= {};
  // 机判只证明「谓词成立」。断言说的效果（弹窗 / 拦截 / 上报……）比谓词读到的那一层宽时，不能由工具自己把复核关掉：
  // 实测一条「拦截 + 弹窗」只读了判定里的动作名，机判 ok 关掉了复核，从没进盲审，弹窗有没有出来没人看过。这种排进盲审，逐条主张去核。
  const wide = status === 'pass' ? uncoveredClaims(e, { ops: loadOps(), platform: plat, host, words: claimWordsOf(CFG), usedOp }).missing : [];
  const wideNote = wide.length ? `断言说的比观测读到的宽（${wide.map(fmtMissing).join('；')}）：机判只证明谓词成立，交盲审逐条核主张` : '';
  if (wideNote) console.error(`   🔎 ${id}：${wideNote}`);
  for (const x of cur.evidence) {
    const k = rkey(id, x);
    // 带内容指纹：没有 fp 的机判会在下一次 record 对账时被当成「没记指纹」作废（observe 之后再 record 补证据，obs 证据会被打回 pending）
    if (evs.includes(x)) r.reviews[k] = wideNote ? { state: 'pending', at: new Date().toISOString(), note: wideNote }
      : { state: 'ok', by: 'machine', note: 'observe 谓词机判：原文与判定由工具产出', at: new Date().toISOString(), fp: evFingerprint(runDir(run), x) };
    else if (changed && r.reviews[k]) r.reviews[k] = { state: 'pending', at: new Date().toISOString(), note: '判定变了，旧复核作废' };
  }
}

// 渲染操作树为 markdown 嵌套列表；每节点带聚合状态点，每断言带 icon + actual + 证据
function renderTree(nodes, c, res, depth = 0, prefix = 'n') {
  let md = '';
  (nodes || []).forEach((n, idx) => {
    const nodeId = `${prefix}${idx + 1}`;
    const ns = nodeStatus(n, res);
    const tags = n.tags ? ' `' + Object.entries(n.tags).map(([k, v]) => `${k}:${v}`).join(' ') + '`' : '';
    md += `${'  '.repeat(depth)}- ${ICON[ns]} \`${nodeId}\` **${n.op}**${tags}\n`;
    // 过程证据（节点级）：走这一步时留下的截图/API 原文，独立于断言证据
    const st = (res.steps || {})[nodeId];
    if (st && (st.evidence || []).length) {
      md += `${'  '.repeat(depth + 1)}- 🎞️ *过程证据*：${st.evidence.map(renderEv).join(' ')}${st.note ? ' — ' + st.note : ''}\n`;
    }
    for (const e of n.expect || []) {
      const r = res.results[e.id] || { status: 'todo' };
      const act = r.actual ? ` — ${r.actual}` : '';
      const find = r.finding ? ` **[${r.finding}]**` : '';
      const ev = (r.evidence || []).map(x => renderEv(x)).join(' ');
      // 判定方式与证据强度（只有记了强度的观测结论才显示；降级要写出来）
      const how = r.observed?.strength ? ` ⟨判定：${r.observed.op} · ${r.observed.strength}${r.observed.ladder ? ` · 降级自 ${r.observed.ladder[0].op}` : ''}⟩` : '';
      md += `${'  '.repeat(depth + 1)}- ${ICON[r.status]} \`${e.id}\` ${e.assert}${act}${find}${how}${ev ? ' ' + ev : ''}\n`;
    }
    if (n.conclusion) md += `${'  '.repeat(depth + 1)}- ⇒ **${n.conclusion}**\n`;
    if (n.children) md += renderTree(n.children, c, res, depth + 1, `${nodeId}.`);
  });
  return md;
}
// 证据带类型图标：📷=截图(进 gallery)，🧾=机器证据(run 目录下的 evidence 文件)，📄=引用(src:/api:)。
function isShot(x) { return /\.(png|jpe?g)$/i.test(x); }
// 机器证据 = 这次 run 真正落盘的产物（探针 evidence JSON、spec、日志）。headless 验收的**主证据**
// 就是它 —— 不是截图。区分开是因为闸门要按载体判：UI 操作认截图，headless 探针认这个。
function isMachineEv(x) { return /^(evidence|runs)\/.+\.(json|txt|log|ndjson)$/i.test(x); }
function renderEv(x) { return `${isShot(x) ? '📷' : isMachineEv(x) ? '🧾' : '📄'}\`${x}\``; }
// 节点/断言的载体：从 case 的 tags.carrier 读。app/ui = 有界面可拍；其余 = headless。
const UI_CARRIERS = new Set(['ui', 'app_ui', 'page']);
// 项目配置 report.uiSteps = 'all'：用例不打 carrier 标签的项目，所有步骤都按界面步骤要求截图
function isUINode(tags) { return CFG.report?.uiSteps === 'all' || UI_CARRIERS.has(String(tags?.carrier ?? '')); }

function cmdReport({ pos }) {
  const run = pos[0] || die('用法：acceptkit report <run> [--force]');
  const res = loadResult(run);
  // 旧引擎产生的运行（没有需求归属）按当时的规矩出过报告；用现在更严的规则重出会改写历史结论（例如 PASS → PARTIAL）。
  // 默认保留原报告；确实要按新规则重出，显式 --force。
  if (!res.demand && !parseArgs(process.argv.slice(3)).opt.force)
    die(`run ${run} 是旧引擎产生的运行（没有需求归属），已有的报告是按当时规则出的；按现在的规则重出会改写历史结论。保留原报告；确实要重出加 --force`);
  const c = loadCase(res.case_ref || res.case);
  const exps = allExpects(c);
  const tally = Object.fromEntries(STATUSES.map(s => [s, 0]));
  for (const e of exps) tally[res.results[e.id]?.status || 'todo']++;
  const fails = exps.filter(e => res.results[e.id]?.status === 'fail');
  const cov = coverage(c);
  let verdict = tally.fail ? 'FAIL' : (tally.blocked || tally.todo) ? 'PARTIAL' : 'PASS';
  // 证据有效性闸（evidence-gate）：未复核/被驳回的证据、没被任何断言引用的图、没证实的主张。
  // 证据还没人核过，就不能叫 PASS。
  const rg = reviewGaps(res, runDir(run));
  const gapUnreviewed = rg.pending, gapRejected = rg.rejected;
  const gapOrphan = orphanImages(runDir(run), res);
  const gapClaims = claimGaps(c, res);
  // 🔴 挂在 pass/fail 断言上的图必须是 observe 产出（ui_observe）或判定卡（card）。
  //    过程截图 / 手工截图占了断言证据位 = 「有图就过」的老病（这类图大多与断言无关）。
  const gapBadImage = [];
  for (const e of exps) {
    const rr = res.results[e.id] || {};
    if (rr.status !== 'pass' && rr.status !== 'fail') continue;
    for (const x of rr.evidence || []) { const k = imageKind(runDir(run), x); if (k && !ASSERT_IMAGE_KINDS.has(k)) gapBadImage.push(`${e.id}:${x}(${k})`); }
  }
  if (verdict === 'PASS' && (gapUnreviewed.length || gapRejected.length || gapClaims.length)) verdict = 'PARTIAL';
  // 评审：开跑时没过（项目接入门槛之后），或用例在跑的过程中改了、评审对不上 —— 结论不能算 PASS
  const reviewGap = res.review?.gate && (res.review.status !== 'pass' ? `开跑时用例评审${CR.STATUS_LABEL[res.review.status] || res.review.status}` : null);
  if (verdict === 'PASS' && reviewGap) { verdict = 'PARTIAL'; res.verdict_notes = [...[].concat(res.verdict_notes || []).filter(x => !/^评审：/.test(x)), `评审：${reviewGap}，判定降为 PARTIAL`]; console.error(`⚠️ ${reviewGap}：判定降为 PARTIAL`); }
  // 证据体检闸门：①断言级 pass/fail 必须有证据；②fail 必须有截图；
  // ③ 执行过的操作节点必须有过程证据 —— 只查断言级的话，全 pass 的 run
  //    只在末尾留几张图也能 gaps=0（evidence 应是全过程，不是最后一步）。
  // 闸门按**载体**判，不一刀切要截图。
  // 病根：headless 探针根本没有 UI 可拍，为了过闸去 `simctl io screenshot` 拍一张首页 ——
  // 那是**凑数证据**，比没有更糟：它让缺口检查失效，看板上还堆一排毫不相干的图。
  // 现在：UI 载体的节点认截图；其余节点认「机器证据」= 这次 run 落盘的 evidence 文件
  // (探针 JSON / spec / 日志)。两者都没有 = 缺口。
  const gapNoEv = [], gapFailWeak = [], gapStepWeak = [];
  const nodes = allNodes(c);
  const steps = res.steps || {};
  const tagsOf = id => nodes.find(n => n.expectIds.includes(id))?.tags;
  const primaryEv = (evs, tags) => isUINode(tags) ? evs.some(isShot) : evs.some(x => isShot(x) || isMachineEv(x));
  for (const e of exps) {
    const r = res.results[e.id] || {};
    if (r.status !== 'pass' && r.status !== 'fail') continue;
    const ev = r.evidence || [];
    if (!ev.length) gapNoEv.push(e.id);
    else if (r.status === 'fail' && !primaryEv(ev, tagsOf(e.id))) gapFailWeak.push(e.id);
  }
  // 节点级：只要该节点有断言被判过 pass/fail，就算「执行过」，必须留主证据
  for (const n of nodes) {
    const executed = n.expectIds.some(id => ['pass', 'fail'].includes(res.results[id]?.status));
    if (!executed) continue;
    const stepEv = (steps[n.nodeId]?.evidence) || [];
    const assertEv = n.expectIds.flatMap(id => res.results[id]?.evidence || []);
    if (!primaryEv([...stepEv, ...assertEv], n.tags)) gapStepWeak.push(`${n.nodeId}(${n.op.slice(0, 18)})`);
  }
  const gapFailNoShot = gapFailWeak, gapStepNoShot = gapStepWeak;
  
  // 把 verdict 回写进 result.json，让 history 不用重算就能读到每次跑的终态。
  res.verdict = verdict; saveResult(run, res);

  const fm = [
    '---',
    `case: ${c.case}`,
    `title: ${c.title || c.case}`,
    `run: ${run}`,
    `run_seq: ${res.run_seq || 1}`,
    `prev_run: ${res.prev_run || ''}`,
    `verdict: ${verdict}`,
    `tally: {${STATUSES.map(s => `${s}: ${tally[s]}`).join(', ')}}`,
    `coverage_uncovered: [${cov.uncovered.join(', ')}]`,
    `method: Classification-Tree-Method × step-wise-expected-result`,
    '---', '',
  ].join('\n');

  let md = fm;
  md += `# ${c.title || c.case} — 验收报告（操作树）\n\n`;
  md += `> **判定 ${verdict}** · ✅${tally.pass} ❌${tally.fail} ⛔${tally.blocked} ⏭️${tally.skip} 🚫${tally.na} ⬜${tally.todo}（共 ${exps.length} 断言）\n\n`;
  // 🔴 反模式二的闸门：整轮跑完看板上一张图都没有。
  // 此前只有「步骤级」检查，而它接受 machine evidence 顶替截图 —— headless 用例每步都有
  // evidence/*.json，于是 gaps=0 而画廊空空。文档里写着「删掉凑数截图后只留纯文本」是错的，
  // 却没有任何东西检查它。正解不是回去拍 app（那是反模式一），是把四段式证据渲染成卡片：
  //   （后来改判：文字渲染出的卡片也不算有效图片证据，见下方 no_visual 的提示。）
  const anyImage = (() => {
    const walk = (d) => { let n = 0;
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const f = join(d, e.name);
        if (e.isDirectory()) n += walk(f);
        else if (/\.(png|jpe?g)$/i.test(e.name)) n++;
      }
      return n; };
    try { return walk(runDir(run)); } catch { return 0; }
  })();
  const gapNoVisual = anyImage ? [] : ['run'];
  // 🔴🔴 有效截图规则：光有图不够，必须有**有效的 app 操作截图**。
  // no_visual 只数 png，而文字渲染出的卡片也是 png —— 于是可以整轮
  // 没有一张真实 app 截图却判 gaps=0。这一条只认 `acceptkit shot` 产出的图（带 sidecar），
  // 因为只有工具自己截的那张才保证了：app 真在跑、画面没被遮蔽层挡着、被测物可追溯。
  const appShots = appShotsOf(run);
  // 「这一轮压根没在端上跑过」的 run 不该被这条闸要求截图 —— 它没有可拍的过程。
  // 判据取最窄的一条：**没有任何 pass / fail 断言**（= 没有任何一条在端上被判过）。
  // 只要有一条 pass 或 fail，就说明确实在端上验过，那就必须有 app 截图。
  // 依据是证据规则本身：「没执行的操作节点不挂过程证据（它只能证明"没做"）」。
  // 例：断言全 skip、已被后续轮次取代的 run，或全 blocked「本轮未跑」的 run，
  // 本来就没东西可拍，不该卡在这条闸上。
  const nothingRan = !exps.some(e => ['pass', 'fail'].includes(res.results?.[e.id]?.status));
  const gapNoAppShot = (appShots.length || nothingRan) ? [] : ['run'];
  if (!appShots.length && nothingRan) console.error(`ℹ️  这一轮没有 app 操作截图，但也没有任何 pass/fail 断言 —— 它没在端上跑过，有效截图规则不适用。`);
  // 被 --allow-obscured 放行的图单独列出来：它们**可能**无效，读报告的人有权知道。
  const obscuredShots = appShots.filter(m => m.allow_obscured_reason).map(m => m.file);
  // 🔴 被测物标识：没有它，报告里的 PASS 不知道是对哪份代码成立的。
  const gapNoProvenance = existsSync(join(runDir(run), 'evidence', 'provenance.json')) ? [] : ['run'];
  // 迁移前的 run（demand 由迁移补的）按当时的规矩记的图：只提示，不计缺口、不改结论 —— 规矩不追溯
  const legacyRun = !!res.demand?.migrated;
  // 没有 app 内真实截图的验收不被接受 —— 每条 pass/fail 都要挂一张
  // UI 通道在读到判据那一刻截的 app 图（sidecar kind=ui_observe）；文本证据照留，但单有文本不算验收完。
  // 判据和看板、next 是同一份（evidence-gate assertionGaps）：报告说是缺口的，看板上就不会是「通过」
  const AG = assertionGaps(runDir(run), res, { expects: exps, ops: loadOps(), words: claimWordsOf(CFG) });
  const gapNoUiShot = exps.filter(e => AG[e.id]?.includes('no_ui_shot')).map(e => e.id);
  const gapNotCollected = exps.filter(e => AG[e.id]?.includes('not_tool_collected')).map(e => e.id);
  const gapCount = gapNoEv.length + gapFailNoShot.length + gapStepNoShot.length + gapNoVisual.length + gapNoAppShot.length + gapNoProvenance.length
    + gapUnreviewed.length + gapRejected.length + gapOrphan.length + gapClaims.length + gapNoUiShot.length + gapNotCollected.length + (legacyRun ? 0 : gapBadImage.length);
  if (verdict === 'PASS' && (gapNoUiShot.length || gapNotCollected.length)) verdict = 'PARTIAL';
  if (verdict === 'PASS' && gapBadImage.length && !legacyRun) verdict = 'PARTIAL';
  if (gapCount) {
    md += `## ⚠️ 证据缺口（${gapCount} 处，必须补齐）\n\n`;
    if (gapNoEv.length) md += `- **无任何证据**（pass/fail 却没证据）：\`${gapNoEv.join('` `')}\`\n`;
    if (gapNotCollected.length) md += `- **声明了命令行验证，但证据不是 observe 亲自采的**（读的是执行者交来的文件；把采集命令登记成操作库配方，由 observe 去跑）：\`${gapNotCollected.join('` `')}\`\n`;
    if (gapNoUiShot.length) md += `- **pass/fail 没有 app 内真实截图**（要 \`acceptkit observe\` 的 UI 通道在读到判据那一刻截的图）：\`${gapNoUiShot.join('` `')}\`\n`;
    if (gapFailNoShot.length) md += `- **fail 缺主证据**（UI 载体要截图；headless 要 run 目录下的证据文件）：\`${gapFailNoShot.join('` `')}\`\n`;
    if (gapNoAppShot.length) md += `- **整轮没有有效的 app 操作截图**（有效截图规则）：验收过程与结果必须有能证明它的真实 app 截图。\n`
      + `  用 \`acceptkit shot ${run} --sim <udid> --label <名字>\` 截 —— 它会先查遮蔽层（登录页/权限弹窗/协议页），挡着就拒绝并告诉你怎么关。\n`;
    if (obscuredShots.length) md += `- ⚠️ **有 ${obscuredShots.length} 张截图是被 \`--allow-obscured\` 放行的**（画面存在遮蔽层）：\`${obscuredShots.join('` `')}\` —— 复核时要单独确认它们是否仍能支撑结论。\n`;
    if (gapStepNoShot.length) md += `- **操作节点缺主证据**（每走一步就留一次；UI=截图，headless=探针产物）：\`${gapStepNoShot.join('` `')}\`\n`;
    if (gapUnreviewed.length) md += `- **证据未复核**（${gapUnreviewed.length} 份；\`acceptkit review ${run} --next\`）：\`${gapUnreviewed.slice(0, 20).join('` `')}\`${gapUnreviewed.length > 20 ? ' …' : ''}\n`;
    if (gapRejected.length) md += `- **证据被驳回、尚未补齐**：\`${gapRejected.join('` `')}\`\n`;
    if (gapOrphan.length) md += `- **孤儿图**（run 目录里有、但没有任何断言/步骤引用 —— 看板不展示；要么挂到它证明的断言上，要么移出 run 目录）：\`${gapOrphan.join('` `')}\`\n`;
    if (gapClaims.length) md += `- **用例主张未被证实**：${gapClaims.map(x => `\n  - ${x}`).join('')}\n`;
    if (gapBadImage.length && !legacyRun) md += `- **断言证据位上挂了非判定图**（过程截图 / 手工截图只证明环境，不证明判定；断言的图由 observe 产出或渲成判定卡）：\`${gapBadImage.join('` `')}\`\n`;
    md += `\n> 证据 = 全过程，不是最后一步。UI 载体留 \`shots/NN-xxx.png\`，headless 载体留 \`evidence/NN-xxx.json\`（探针产物 / spec / 日志）。
> **不要为了过闸拍无关截图** —— 凑数证据比缺证据更糟，它让这个闸门失效。\n\n`;
  }
  // ── 闸 3/4：报告只讲「过」和「不过」；没测完的必须在执行期就提过 ──
  // 测试报告一般只讲通过和不通过的内容，不讲「我没测试完成」；
  //   没测试完成（包括因为某个原因没测试完成）都应该在执行期当场提出来。
  // 所以 blocked 不进报告正文，改成附录「执行期已上报的阻塞」+ owner 的答复；
  // 而**只要还有一条阻塞没提给 owner，报告就不许出**（这是让阻塞当场上报真正发生的唯一办法）。
  const demandId = demandOfRun(ROOT, res, c);
  const blks = demandId ? readBlockers(ROOT, demandId).filter(b => b.run === run) : [];
  // ⚠️ 这里漏了 `!b.resolved`，而 `blockers --raise` 的 todo 集合是 `!reported && !resolved` ——
  //    于是「我自己解掉但没提过」的条目会被这道闸永远判成「还没提」，而 --raise 又永远不会提它，
  //    报告被死锁。两边口径必须一致。
  const unreported = blks.filter(b => !b.reported && !b.resolved);
  const blockedIds = exps.filter(e => res.results[e.id]?.status === 'blocked').map(e => e.id);
  // 自审补洞：blocked 挡住了，todo 却能直接穿过去 —— 而 todo 同样是「没测完」，
  // 只是连「为什么没测」都没写。报告里不许出现它：要么去跑，要么记成 blocked 并提给 owner。
  // 结论继承自更早一轮的（开轮时影响评估定了沿用）不是「没测完」：next 不给它出卡片，这里也不能拦，否则 next 说该出报告、report 却出不来
  const carried = demandId ? carriedExpects(ROOT, demandId, c.case) : new Set();
  const inheritedIds = exps.filter(e => (res.results[e.id]?.status || 'todo') === 'todo' && carried.has(e.id)).map(e => e.id);
  const todoIds = exps.filter(e => (res.results[e.id]?.status || 'todo') === 'todo' && !carried.has(e.id)).map(e => e.id);
  if (todoIds.length) die(`报告不出 —— 还有 ${todoIds.length} 条断言是 todo（连「为什么没测」都没写）：${todoIds.join(', ')}\n`
    + `   报告只讲「过」和「不过」。这些要么去跑，要么记成 blocked 并说清解锁条件：\n`
    + `   acceptkit record ${run} --expect <id> --status blocked --blocked-kind capability|dependency --unlock "<owner 要做什么>"`);
  const unlogged = blockedIds.filter(id => !blks.some(b => b.expect === id));
  if (unreported.length || unlogged.length) die([`报告不出 —— 这一轮还有没提给 owner 的阻塞。`,
    ...(unlogged.length ? [`   · ${unlogged.length} 条 blocked 没登记进阻塞台账（多半是闸上线前记的）：${unlogged.join(', ')}\n`
      + `     补登记：acceptkit blockers ${demandId || '<demand>'} --backfill ${run}`] : []),
    ...(unreported.length ? [`   · ${unreported.length} 条已登记但还没提：${unreported.map(b => b.id).join(', ')}\n`
      + `     生成话术并标记已提：acceptkit blockers ${demandId} --raise`] : []),
    `   为什么卡住：报告里出现「因为 XXX 没测完」= 这条本该在执行期就提给 owner，而不是让他从报告里读到。`].join('\n'));

  md += `## 操作树 × 节点断言\n\n每个操作(节点)挂它自己的预期；断言前的图标=该预期实测；断言后 📷=截图 📄=文本证据；节点前图标=其子树聚合。\n\n`;
  md += renderTree(c.tree, c, res) + '\n';

  md += `## 分类树覆盖（CTM）\n\n`;
  for (const [k, m] of Object.entries(cov.hit)) md += `- **${k}**：` + Object.entries(m).map(([v, n]) => `${v}(${n})`).join(' ') + '\n';
  md += cov.uncovered.length ? `- ⚠️ 未覆盖：${cov.uncovered.join(', ')}\n\n` : `- ✅ 全覆盖\n\n`;
  if (demandId) {
    const dPlan = loadPlan(ROOT, demandId);
    const relSurfaces = (dPlan?.surfaces || []).filter(s => [...(s.reuse || []), ...(s.new || [])].includes(c.case));
    const unc = relSurfaces.length ? uncoveredState({ surfaces: relSurfaces, findings: dPlan?.findings || [] }) : null;
    if (unc && (unc.open.length || unc.closed.length)) {
      md += `## 稳定性边界（未覆盖与处置）\n\n`;
      if (unc.open.length) {
        md += `- ⚠️ **未收口盲区（${unc.open.length}）**：\n`;
        for (const u of unc.open) md += `  - [${UNCOVERED_DISPOSITIONS[u.disposition] || u.disposition}${u.ref ? ` · ${u.ref}` : ''}] ${u.surface}/${u.id || ''} ${u.what}${u.impact ? `（后果：${u.impact}）` : ''}\n`;
      }
      if (unc.closed.length) {
        md += `- ✅ **已兜底 / 已签放行（${unc.closed.length}）**：\n`;
        for (const u of unc.closed) md += `  - [${UNCOVERED_DISPOSITIONS[u.disposition] || u.disposition}${u.ref ? ` · ${u.ref}` : ''}${u.by ? ` · ${u.by}` : ''}] ${u.surface}/${u.id || ''} ${u.what}\n`;
      }
      md += '\n';
    }
  }

  if (fails.length) {
    md += `## 发现（失败断言 → 精确定位）\n\n`;
    for (const e of fails) {
      const r = res.results[e.id];
      md += `### ❌ \`${e.id}\`${r.finding ? ` [${r.finding}]` : ''} — ${e.assert}\n`;
      md += `- **操作路径**：${e.path.join(' → ')}\n`;
      md += `- **切面**：${Object.entries(e.tags).map(([k, v]) => `${k}:${v}`).join(' ') || '—'}\n`;
      md += `- **实际**：${r.actual || '（未记录）'}\n`;
      const evs = r.evidence || [];
      md += `- **证据**：${evs.length ? evs.map(renderEv).join(' · ') : '⚠️ 无证据'}${evs.length && !evs.some(isShot) ? '（⚠️ 无截图）' : ''}\n`;
      md += '\n';
    }
  }

  // 一个需求同一平台本该只用一台：这一轮另起了第二台的，理由摆给 owner 看（core/parallel.mjs）
  if ((res.parallel_devices || []).length) {
    md += `## 第二台设备（双跑）\n\n`;
    md += res.parallel_devices.map(p => `- 本轮用 ${res.device?.key || '?'}，需求原来那台是 ${p.with}（run ${p.with_run}）· 理由 ${p.kind}：${p.why}`
      + (p.quote ? `（${p.approved_by} 原话「${p.quote}」）` : p.case_why ? `（用例：${p.case_why}）` : p.unfit ? `（那台：${p.unfit.join('；')}）` : '')).join('\n') + '\n\n';
  }

  if (inheritedIds.length) {
    md += `## 沿用上一轮结论（本运行没重测）\n\n`;
    md += `> 开轮时的影响评估判定这些断言不受改动影响，结论沿用更早一轮；它们不计入本运行的通过 / 不通过，看板「本轮状态」里显示为继承。\n\n`;
    md += inheritedIds.map(id => `- \`${id}\` — ${exps.find(e => e.id === id)?.assert || ''}`).join('\n') + '\n\n';
  }

  if (blks.length) {
    md += `## 附录：执行期已上报的阻塞（不计入结论）\n\n`;
    md += `> 这些断言**没有被证伪过**，所以既不算通过也不算不通过。每一条在执行当时就提给了 owner，`
       + `下表的 \`提出时间\` 与 \`owner 答复\` 是那次沟通的留痕。\n\n`;
    md += `| # | 断言 | 归类 | 解锁条件 | 提出时间 | owner 答复 |\n|---|---|---|---|---|---|\n`;
    for (const x of blks) md += `| ${x.id} | \`${x.expect}\` | ${x.kind} | ${x.unlock || '⚠️ 未写'} | ${(x.raised_at || '').slice(0, 16).replace('T', ' ')} | ${x.answer || '（待答复）'} |\n`;
    md += `\n`;
  }

  // ── 本轮装置故障（evidence-gate D）──
  // 🔴 这一节**不计证据缺口、不改判定**：装置故障一旦压低结论，隐瞒它就有了收益。
  //    它只做两件事 —— 给这份报告的可信度标价，给基建出清单。
  const aps = res.apparatus || [];
  if (aps.length) {
    md += `## 本轮装置故障（${aps.length} 次）\n\n`;
    md += `> 这些是**取证手段自己**坏了（连错设备 / 探针顺序错 / 抓到上一轮的日志 / 证据落空 / 装了多次才稳），`
       + `与被测物的行为无关，所以**不计入结论、不改判定**。保留它们有两个用处：\n`
       + `> ① 一轮里装置坏了 ${aps.length} 次，这份报告的可信度就该按这个数字折价；\n`
       + `> ② 每一条都是基建该补的清单 —— 不记下来，下一轮还会再踩一次。\n\n`;
    md += `| # | 在哪 | 现象 | 判据 | 怎么绕过 / 修的 |\n|---|---|---|---|---|\n`;
    const cell = x => String(x || '').replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 200);
    for (const a of aps) md += `| ${a.id} | ${a.where === 'run' ? '整轮' : '`' + a.where + '`'} | ${cell(a.text)}`
      + `${a.cost ? `（折腾 ${a.cost} 轮）` : ''} | ${a.markers?.length ? a.markers.map(m => '`' + m + '`').join(' ')
      : a.source === 'review' ? `盲审 ${a.verdict}` : '执行者登记'} | ${cell(a.fix) || '⚠️ 未写'} |\n`;
    md += `\n`;
  }

  md += `## MACHINE-READABLE（AI 解析）\n\n\`\`\`json\n` + JSON.stringify({
    case: c.case, run, verdict, tally, coverage: cov,
    demand: demandId, platform: res.platform || res.device?.platform || c.platform || null,
    evidence_gaps: { no_evidence: gapNoEv, no_ui_shot: gapNoUiShot, fail_no_screenshot: gapFailNoShot, step_no_screenshot: gapStepNoShot, no_visual: gapNoVisual, no_app_shot: gapNoAppShot, obscured_shots: obscuredShots, no_provenance: gapNoProvenance,
                     unreviewed: gapUnreviewed, rejected: gapRejected, orphan_image: gapOrphan, unproven_claim: gapClaims, bad_assert_image: gapBadImage, self_reviewed_only: rg.selfOnly },
    expectations: exps.map(e => ({ id: e.id, path: e.path, tags: e.tags, assert: e.assert, ...res.results[e.id] })),
    blockers_raised: blks.map(b => ({ id: b.id, expect: b.expect, kind: b.kind, unlock: b.unlock, raised_at: b.raised_at, answer: b.answer, resolved: !!b.resolved, resolved_how: b.resolved_how })),
    apparatus_failures: aps,
  }, null, 2) + `\n\`\`\`\n`;

  const out = join(runDir(run), 'run.md');
  writeFileSync(out, mask(ROOT, md));   // #secret 的值不进报告
  // run.json：给看板用（显式状态 + 标题）
  const dashStatus = verdict === 'PASS' ? 'pass' : verdict === 'FAIL' ? 'fail' : tally.pass ? 'mixed' : 'wip';
  // parent_run → 看板显示 ↳续 标记（第 N 次跑挂在上一次上），title 带 rN 便于区分同 case 多次跑。
  const rtitle = (c.title || c.case) + (res.run_seq > 1 ? ` · 第${res.run_seq}次` : '');
  // gates 也要进看板：跑过哪些租户闸、拦没拦，是"这轮动过什么"的安全审计线索
  const gates = (res.gates || []).map(g => ({ action: g.action, verdict: g.verdict, tenants: [...new Set((g.checked || []).map(c => c.val))], ...(g.destructive ? { destructive: g.destructive } : {}) }));
  writeFileSync(join(runDir(run), 'run.json'), JSON.stringify({ title: rtitle, status: dashStatus, parent_run: res.prev_run || null, session_id: res.case, demand: demandId, platform: res.platform || res.device?.platform || null, evidence_gaps: gapCount, apparatus: aps.length, gates }, null, 2));
  console.log(`📄 报告 → ${out}（${verdict}；✅${tally.pass} ❌${tally.fail}）+ run.json(status=${dashStatus})`);
  // 报告地址：直接给网址（管理页面上停在这份报告），不只给文件路径 —— 用户要「报告地址」时要的是能点开的链接。
  // 走 acceptkit link，网址规则只在 links.mjs 一处。--no-start：出报告不顺手起 / 重启管理页面 ——
  // 后台起的服务活得比这次调用久（测试里会占住缺省端口，真的 link 就起不来）；要起由 link / open 来。
  const lk = spawnSync(process.execPath, [join(REPO_ROOT, 'bin', 'acceptkit.mjs'), 'link', run, '--json', '--no-start'], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, ACCEPTKIT_PROJECT: ROOT } });
  let url = null; try { url = JSON.parse(lk.stdout).url; } catch { /* 取不到就如实说 */ }
  console.log(url ? `🔗 报告地址：${url}` : `🔗 报告地址没取到（${(lk.stderr || '').trim().replace(/^acceptkit: /, '') || '管理页面没起来'}）：acceptkit link ${run}`);
  const freed = releaseLeasesOfRun(run);
  if (freed.length) console.log(`🔓 已自动释放本轮占着的机器：${freed.join(', ')}`);
  if (gapNoProvenance.length) console.error(`⚠️  这轮没有被测物标识（evidence/provenance.json）——\n` +
    `    报告里的结论将不知道是对哪个分支/哪个 commit/哪套依赖版本成立的。\n` +
    ((PACK.commands || {}).provenance
      ? `    验收开始前先跑：acceptkit provenance ${run} --target "<在验什么>" --repo NAME=PATH [--pin K=V] [--device S] [--artifact F]`
      : `    验收开始前先记下被测物：acceptkit sut ${run} --target "<在验什么>" [--repo 名字=路径] [--app <包名> --device <设备>] [--url <网址>]`));
  if (gapNoAppShot.length) console.error(`⚠️  有效截图规则：这一轮没有任何**有效的 app 操作截图** —— 验收过程和结果必须有真实 app 画面能证明。\n` +
    `    acceptkit shot ${run} --sim <udid> --label <名字> [--expect E | --step nN]\n` +
    `    它会先查遮蔽层（登录页 / 权限弹窗 / 隐私协议页 / Loading 蒙层），挡着就拒绝并告诉你怎么关 —— 别拍一张被挡住的无效图。`);
  if (obscuredShots.length) console.error(`⚠️  有 ${obscuredShots.length} 张截图带 --allow-obscured（画面有遮蔽层）：${obscuredShots.join(' ')} —— 复核会盯这几张。`);
  // 把四段式排版成图的「证据卡片」是**无效图片证据**，一律不许再渲：
  //   它只是把文字转成了图片，不比文字本身多证明任何东西。
  // 所以这一条只保留「过程截图」那一半，删掉引导去渲卡片的那一半 —— 判据面没有 UI 的断言
  // 本来就不该有图，缺图不是缺口，不许为了过闸配图。
  if (gapNoVisual.length) console.error(`⚠️  这轮跑完 run 目录里一张图都没有。\n` +
    `    如果这一轮**有** app 操作，补过程截图：acceptkit shot ${run} --sim <udid> --label <名字> [--expect E | --step nN]\n` +
    `    如果这一轮全是运行时值/决策记录/CLI 原文（判据面没有 UI），那就**不该有图** —— 判据交给文本原文，\n` +
    `    ⛔ 不许用卡片渲染工具把四段式排版成图来过这个闸（那是无效图片证据）。`);
  if (gapNoEv.length + gapFailNoShot.length + gapStepNoShot.length) console.error(`⚠️  证据缺口 ${gapCount} 处：${gapNoEv.length ? '无证据['+gapNoEv.join(',')+'] ' : ''}${gapFailNoShot.length ? 'fail无截图['+gapFailNoShot.join(',')+'] ' : ''}${gapStepNoShot.length ? '操作节点无过程截图['+gapStepNoShot.join(',')+']' : ''} —— 证据要覆盖全过程，补 --step/--evidence 后重跑`);
  if (gapUnreviewed.length || gapRejected.length) console.error(`🔎 证据复核：待审 ${gapUnreviewed.length} · 驳回未补 ${gapRejected.length} —— acceptkit review ${run} --next`);
  if (gapOrphan.length) console.error(`🖼  孤儿图 ${gapOrphan.length} 张（没有断言/步骤引用，看板不展示）：${gapOrphan.join(', ')}`);
  if (gapClaims.length) console.error(`📣 用例主张未证实：\n   · ${gapClaims.join('\n   · ')}`);
  if (gapBadImage.length) console.error(`🖼  ${gapBadImage.length} 张非判定图占着断言证据位${legacyRun ? '（早期格式的 run（证据身份规则生效前），只提示不计缺口）' : '（用 record --supersede 摘下，改挂 --step）'}：${gapBadImage.join(' ')}`);
  if (rg.selfOnly.length) console.error(`   ℹ️  ${rg.selfOnly.length} 份证据只有执行者自审（--by self），不是独立复核`);
  if (aps.length) console.error(`🔧 本轮装置故障 ${aps.length} 次（取证手段自己坏了，不计入结论）：${aps.map(a => a.id).join(' ')}`
    + `${aps.some(a => !a.fix) ? ` —— ${aps.filter(a => !a.fix).length} 条没写修法，补：acceptkit apparatus ${run}` : ''}`);
  return reportCard(run, { verdict, tally, md: out, json: join(runDir(run), 'run.json'), url, gaps: gapCount });
}

function cmdBug({ pos }) {
  const run = pos[0] || die('用法：acceptkit bug <run> --expect <失败断言 id>');
  const { opt } = parseArgs(process.argv.slice(3));
  const id = opt.expect || die('缺 --expect');
  const res = loadResult(run);
  const c = loadCase(res.case_ref || res.case);
  const e = allExpects(c).find(x => x.id === id) || die(`断言 ${id} 不存在`);
  const r = res.results[id] || {};
  const lines = [
    `# BUG · ${c.title || c.case} · ${id}${r.finding ? ` [${r.finding}]` : ''}`, '',
    `- **状态**：${ICON[r.status] || ''} ${r.status || 'todo'}`,
    `- **操作路径**：${e.path.join(' → ')}`,
    `- **切面**：${Object.entries(e.tags).map(([k, v]) => `${k}:${v}`).join(' ') || '—'}`,
    `- **预期**：${e.assert}`,
    e.machine ? `- **机器谓词**：\`${e.machine}\`` : '',
    `- **实际**：${r.actual || '（未记录）'}`,
    (r.evidence || []).length ? `- **证据**：\n${r.evidence.map(x => `  - \`${x}\``).join('\n')}` : '- **证据**：（无）',
    '', `> 复现：按操作路径逐步执行到「${e.op}」，检查预期「${e.assert}」。`,
  ].filter(Boolean);
  console.log(lines.join('\n'));
}

// acceptkit history <case> — 同一用例多次跑的链 + 最终状态（首次/二次/三次…的演进）。
function cmdHistory({ pos }) {
  const c = loadCase(pos[0] || die('用法：acceptkit history <case>'));
  const runs = priorRunsForCase(c.case, null);
  if (!runs.length) { console.log(`${c.case}：暂无 run`); return; }
  console.log(`用例 ${c.case} 的历史（共 ${runs.length} 次跑）：`);
  for (const r of runs) {
    const v = r.verdict || '(未 report)';
    const fails = Object.entries(r.results || {}).filter(([, x]) => x.status === 'fail').map(([id]) => id);
    console.log(`  第${r.run_seq || '?'}次  ${r.run}  → ${v}${fails.length ? '  ❌' + fails.join(',') : ''}${r.prev_run ? '  ↳续 ' + r.prev_run : ''}`);
  }
  const last = runs[runs.length - 1];
  console.log(`\n最终状态（最新一次 ${last.run}）：${last.verdict || '(未 report)'}`);
}

// 列出操作节点编号（记过程证据时用）
function cmdSteps({ pos }) {
  const c = loadCase(pos[0] || die('用法：acceptkit steps <case> 或 acceptkit steps <run>'));
  const nodes = allNodes(c);
  console.log(`${c.case} 的操作节点（过程证据挂这里）：`);
  for (const n of nodes) {
    const depth = (n.nodeId.match(/\./g) || []).length;
    console.log(`  ${'  '.repeat(depth)}${n.nodeId.padEnd(7)} ${n.op.slice(0, 60)}${n.expectIds.length ? '  [' + n.expectIds.join(',') + ']' : ''}`);
  }
  console.log(`\n每走一步就记：acceptkit record <run> --step ${nodes[0]?.nodeId || 'n1'} --evidence shots/NN-xxx.png`);
  const plat = c.platform || '(未声明 —— validate 会拒)';
  const withOp = nodes.filter(n => n.op_id);
  if (withOp.length) {
    console.log(`\n本用例引用的操作（平台 = ${plat}，怎么做见操作库 acceptkit ops <id>）：`);
    for (const n of withOp) {
      const pf = plat === 'both' ? 'ios' : plat;
      const r = opRecipe(n.op_id, pf, hostOfCase(c, pf));
      console.log(`  ${n.nodeId}  ${n.op_id} —— ${r.title || ''}`);
      if (r.error || r.absent) console.error(`      ⚠️ ${r.error || r.note}`);
      else {
        console.log(`      怎么做：${r.how}`);
        if (r.switches) console.log(`      开关：${r.switches.join(' ')}`);
        if (r.caveat) console.log(`      ⚠️ ${r.caveat}`);
      }
    }
  }
}

// ---- probe：调查/复现型 run 的正规入口 ----
// 病因：工具若只服务"验收用例"，一遇到"临时复现个 bug/查个问题"
// 就没有对应命令 → 手建 runs/xxx/ 堆散文件 → 绕过工具 → 看板只能"推断" → 收口全靠自觉。
// probe 把调查也纳入 acceptkit：一步生成最小调查 case(可后续 record --step 追加节点/断言)+ run，
// 走一样的 record/report/证据闸门/看板收口。调查不再是工具之外的野路子。
function cmdProbe({ pos }) {
  const slug = pos[0] || die('用法：acceptkit probe <slug> [标题] --demand <D-id> [--demand-title "…"] --platform ios|android [--host <宿主>]');
  const title = pos.slice(1).join(' ') || `调查：${slug}`;
  const { opt } = parseArgs(process.argv.slice(3));
  const caseId = `probe-${slug}`;
  const p = casePath(caseId);
  if (!existsSync(p)) {
    const demand = resolveDemand(opt, '新建调查');
    const platform = opt.platform ? String(opt.platform) : (loadPlan(ROOT, demand.id)?.platform || die(`新建调查要给 --platform ${PLATFORMS.join('|')}（需求 ${demand.id} 的评审单也没声明平台）`));
    if (!PLATFORMS.includes(platform)) die(`--platform 只能是 ${PLATFORMS.join('|')}`);
    // 宿主：--host 优先；没给就看这条需求评审单里同平台的用例是不是都在同一个宿主上跑。不写宿主，选设备不按宿主筛，
    // 会挑中、甚至开起一台装着别的 app 的模拟器（实测：要在主 App 上取证，先后开了两台示例 App 的小模拟器）
    const hostIds = Object.keys(CFG.hosts || {});
    let host = opt.host ? String(opt.host) : null;
    if (host && hostIds.length && !hostIds.includes(host)) die(`没有登记宿主 ${host}（已登记：${hostIds.join(' / ')}）`);
    if (!host) {
      const plan = loadPlan(ROOT, demand.id);
      const hs = new Set([...(plan ? planCases(plan) : [])].map(n => { try { return hostOfCase(loadCase(n), platform); } catch { return null; } }).filter(Boolean));
      if (hs.size === 1) host = [...hs][0];
      else if (hostIds.length > 1) console.error(`⚠️  没给 --host，需求 ${demand.id} 的用例在 ${hs.size ? [...hs].join(' / ') : '（没有用例）'} 上跑，推不出这次在哪个宿主上：选设备不按宿主筛。要在某个 App 上取证就加 --host <宿主>`);
    }
    const tpl = {
      case: caseId, title, kind: 'probe', platform, ...(host ? { host } : {}), origin: { id: demand.id, title: demand.title },
      note: '调查/复现型 run。节点边查边加：acceptkit record <run> --step <nodeId> --evidence ...；结论断言直接 record --expect FINDING1 --status fail/pass。',
      classifications: { phase: ['repro', 'root-cause', 'verify'] },
      tree: [{
        op: 'P1 复现/取证（贴 API、页面、日志证据）', tags: { phase: 'repro' },
        expect: [{ id: 'FINDING1', assert: 'TODO：这次调查的结论（复现成立/根因/是否 bug）' }],
      }],
    };
    if (!existsSync(CASES)) mkdirSync(CASES, { recursive: true });
    writeFileSync(p, JSON.stringify(tpl, null, 2));
    console.log(`🔎 调查 case → ${p}（可随时编辑加节点/断言）`);
  }
  process.argv.splice(3, process.argv.length - 3, ...(opt.demand ? ['--demand', String(opt.demand)] : []));
  cmdRun({ pos: [caseId] });
  console.log(`   记结论：acceptkit record <上面的 run> --expect FINDING1 --status fail --actual "..." --evidence api:evidence/xx.json`);
  console.log(`   收口：acceptkit report <run>  —— 出 run.md + run.json，看板不再"推断"`);
}

// ---- 冒烟闸（core/smoke.mjs）----
// acceptkit smoke <D> [--platform p]：按项目声明（smoke.<平台>.items）生成冒烟用例、为 D 开一次冒烟运行；
// acceptkit smoke env <run> [--apk <本地被测包>]：冒烟前查环境，原始读数落 evidence/smoke-env.json、结论记进 run（smoke_env）。
// 冒烟没过，next 不出 run_needed（见 next.mjs）。
function cmdSmoke({ pos, opt }) {
  if (pos[0] === 'env') return cmdSmokeEnv({ pos: pos.slice(1), opt });
  const D = pos[0] || die('用法：acceptkit smoke <需求> [--platform ios|android]  ·  acceptkit smoke env <运行> [--apk <本地被测包>]');
  const plan = loadPlan(ROOT, D) || die(`需求 ${D} 没有评审单：冒烟挡在用例运行前面，先有评审单`);
  const plats = opt.platform ? [String(opt.platform)] : normalizePlatforms(plan).filter(p => RUNTIME_PLATFORMS.includes(p));
  if (plats.length !== 1) die(`要说清在哪个平台冒烟：--platform ${plats.join('|') || 'ios|android'}`);
  const p = plats[0];
  const spec = smokeSpec(CFG, p) || die(`项目没声明 ${p} 的冒烟项：在 acceptkit.project.json 写 smoke.${p}.items（每项 { id, assert, observe }，形状和用例断言一样），可选 smoke.${p}.env（override_files / max_swap_pct / max_load_per_core）`);
  if (!(spec.items || []).length) die(`smoke.${p}.items 是空的：至少声明一项（例：装配成功 / 冷启后决策数 > 0）`);
  const c = smokeCase(spec, p);
  if (!existsSync(CASES)) mkdirSync(CASES, { recursive: true });
  writeFileSync(casePath(c.case), JSON.stringify(c, null, 2) + '\n');
  const { run } = createRun(loadCase(c.case), { demand: D });
  const ret = { kind: 'smoke', demand: D, platform: p, run, items: c.tree[0].expect.map(e => e.id),
    note: `依次：${ak(`device acquire --run ${run}`)} → 装好这一轮的被测包（过目标闸）→ ${ak(`smoke env ${run}${p === 'android' ? ' --apk <本地被测包>' : ''}`)} → ${ak(`observe ${run} <冒烟项>`)} 逐项读数` };
  if (JSON_MODE) return ret;
  console.log(`🚬 冒烟运行 ${run} 建好（${D} · ${p}，${ret.items.length} 项：${ret.items.join(' ')}）\n   ${ret.note}\n   冒烟没过，这一轮不开用例运行；包修好出新包、开新一轮再冒烟`);
  return ret;
}
const ak = s => `acceptkit ${s}`;
function cmdSmokeEnv({ pos, opt }) {
  const run = pos[0] || die('用法：acceptkit smoke env <运行> [--apk <本地被测包>]');
  if (!existsSync(resultPath(run))) die(`没有运行 ${run}`);
  const r = loadResult(run);
  if (!/^smoke-/.test(r.case)) die(`${run} 不是冒烟运行（用例 ${r.case}）：acceptkit smoke <需求> 开冒烟运行`);
  const p = r.platform || die(`${run} 还没定平台`);
  const spec = smokeSpec(CFG, p) || {};
  const env = spec.env || {};
  const checks = hostChecks({ maxSwapPct: env.max_swap_pct ?? 80, maxLoadPerCore: env.max_load_per_core ?? 1.5, platform: p, freeSims: env.free_sims_per_platform ?? undefined });
  if (p === 'android') {
    const addr = runDeviceAddress(run, opt) || die(`${run} 还没有设备：先 acceptkit device acquire --run ${run}`);
    const pkg = appOf('android', { run }).package || die('宿主没登记 Android 包名：acceptkit host add <宿主> --platform android --package <包名>');
    const key = r.device?.key || addr;
    const same = k => k && deviceAliases(key).includes(k);
    const installs = [], seen = [];
    for (const x of existsSync(join(ROOT, 'runs')) ? readdirSync(join(ROOT, 'runs')) : []) {
      let rr; try { rr = JSON.parse(readFileSync(resultPath(x), 'utf8')); } catch { continue; }
      if (!same(rr.device?.key || rr.device?.udid)) continue;
      for (const g of rr.gates || []) if (/install|安装|装包|重装/i.test(g.action || '')) installs.push(Date.parse(g.at));
      if (x !== run) seen.push({ run: x, demand: rr.demand?.id || rr.demand || null, t: statSync(resultPath(x)).mtimeMs });
    }
    const last = seen.sort((a, b) => b.t - a.t)[0];
    const adb = args => { const q = spawnSync(ANDROID.adbBin(), ['-s', addr, ...args], { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 << 20 }); return { ok: q.status === 0, out: (q.stdout || '').trim() }; };
    checks.push(...androidChecks({ adb, pkg, apk: opt.apk ? resolve(String(opt.apk)) : null, overrideFiles: env.override_files || [],
      installs: installs.filter(Number.isFinite), lastRun: last ? { run: last.run, demand: last.demand, at: new Date(last.t).toISOString() } : null,
      ops: (() => { try { return readFileSync(join(dirname(USER_CONFIG), 'device-ops.jsonl'), 'utf8').trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } })
        .filter(o => o && ((o.devices || []).some(same) || same(o.device))); } catch { return []; } })() }));
  }
  const rel = 'evidence/smoke-env.json';
  mkdirSync(join(runDir(run), 'evidence'), { recursive: true });
  writeFileSync(join(runDir(run), rel), JSON.stringify({ at: new Date().toISOString(), platform: p, checks }, null, 2) + '\n');
  const r2 = loadResult(run);
  // 比对通过的本地包哈希记进运行：对接方要拿它对上「实际测的是哪个包」，不用再去翻证据文件
  const pkgOk = checks.find(c => c.id === 'pkg_sha' && c.ok === true), pkgSha = pkgOk ? (String(pkgOk.reading || '').match(/local .* sha256=([0-9a-f]{64})/) || [])[1] || null : null;
  r2.smoke_env = { at: new Date().toISOString(), evidence: rel, checks: checks.map(({ id, title, ok, why }) => ({ id, title, ok, ...(why ? { why } : {}) })), ...(pkgSha ? { pkg_sha256: pkgSha } : {}) };
  saveResult(run, r2);
  const bad = checks.filter(c => c.ok !== true);
  const ret = { kind: 'smoke_env', run, ok: !bad.length, checks, evidence: rel };
  if (JSON_MODE) return ret;
  console.log(`冒烟环境检查 ${run}（原始读数：${rel}）`);
  for (const c of checks) console.log(`  ${c.ok === true ? '✓' : c.ok === false ? '✗' : '?'} ${c.title}${c.why ? ' —— ' + c.why : ''}`);
  if (bad.length) { console.log(`   有 ${bad.length} 项没过（? = 读不到，也算没过）：处理完再跑一次 smoke env`); process.exitCode = 4; }
  return ret;
}

// ---- 目标闸 (target gate) ----
// 任何「会改被测端状态」的动作（装包、重装、清数据、改存储、连真机、对后台的写操作）之前必须过闸。
// **无法确认目标 = 不放行**（缺省拒绝）——白名单才是安全的那一侧，黑名单永远补不全。
// 白名单是项目数据（acceptkit.project.json 的 gate），不是代码：
//   allow:      [{ "value": "<设备号/包名/租户号>", "kind": "device|bundle|tenant", "note": "…", "onlyOn": "android" }]
//   targetKeys: 对象里哪些字段名算「目标」（正则）；embeddedKeys：多层编码的 JSON 串里按正则兜底找的字段；
//   urlKeys:    --url 的 query 里哪些参数算目标；numericOnly：目标值只认数字（租户号）。
// onlyOn：同一个包名在不同平台含义可能相反（一端是调试包、另一端是正式包），这类条目只在目标设备属于该平台时放行。
const GATE = CFG.gate || {};
const GATE_ALLOW = (GATE.allow || []).map(a => ({ ...a, value: String(a.value) }));
const ALLOWED_SIMS = GATE_ALLOW.filter(a => a.kind === 'device').map(a => a.value);
const ALLOWED_PLAIN = GATE_ALLOW.filter(a => a.kind !== 'device' && !a.onlyOn).map(a => a.value);
const isAndroidEmu = v => /^emulator-\d+$/.test(String(v));
const DEVICE_ALLOW = GATE_ALLOW.filter(a => a.kind === 'device');

// ---- 设备身份 ≠ 设备地址（skill/devices.md 第一节；docs/constraints.md 22a）----
// Android 模拟器的 adb serial 里那个端口按**启动顺序**分配：重启换个顺序，同一个号就指向另一台机器。
// 所以白名单条目、租约键、run 绑定一律认**身份**（`avd:<AVD名>`），serial 只是当次的通信地址。
// 为了不推翻存量数据，两种写法都接受：下面的 aliases 把一个引用展开成「身份 + 当前地址」，
// 白名单命中与租约查找都按这组别名来。
const _aliasCache = new Map();
function deviceAliases(ref) {
  const s = String(ref || '');
  if (_aliasCache.has(s)) return _aliasCache.get(s);
  const out = new Set([s]);
  if (platformOfUdid(s) === 'android') {
    try {
      if (/^avd:/i.test(s)) { const a = ANDROID.addressOf(s); if (a) out.add(a); }
      else { const id = ANDROID.identityOf(s); if (id) out.add(id); }
    } catch {}
  }
  const list = [...out];
  _aliasCache.set(s, list);
  return list;
}
/** 白名单里这台设备在不在（身份写法与地址写法互通） */
const isAllowedDevice = (v) => deviceAliases(v).some(x => ALLOWED_SIMS.includes(x));
/** 租约键：能解出身份就用身份（地址会漂），解不出就用原样 */
const leaseKeyOf = (ref) => { const a = deviceAliases(ref); return a.find(x => /^avd:/i.test(x)) || a[0]; };
/** 在租约表里按别名找（兼容早先以 serial 为键写下的租约） */
function findLease(leases, ref) {
  for (const k of deviceAliases(ref)) if (leases[k]) return [k, leases[k]];
  return [leaseKeyOf(ref), null];
}
const TARGET_KEYS = new RegExp(GATE.targetKeys || '^(sim|udid|device|device_id|bundle|bundle_id|bundleId|app_id|package)$', 'i');
const EMBEDDED_KEYS = GATE.embeddedKeys || String(TARGET_KEYS.source).replace(/^\^\(?|\)?\$$/g, '');
const URL_KEYS = new RegExp(`^(${GATE.urlKeys || EMBEDDED_KEYS})$`, 'i');
const NUMERIC_ONLY = !!GATE.numericOnly;
const okVal = v => NUMERIC_ONLY ? /^\d+$/.test(String(v)) : (typeof v === 'string' || typeof v === 'number');

const isAllowedTarget = (v, targets = []) => {
  const x = String(v);
  if (isAllowedDevice(x) || ALLOWED_PLAIN.includes(x)) return true;
  const cond = GATE_ALLOW.find(a => a.value === x && a.onlyOn);
  // 平台限定条目：只有当本次动作的目标设备里出现了该平台的设备才放行。没有设备信息时不放行（无法确认 ≠ 安全）。
  if (cond) return targets.some(t => platformOfUdid(t.val) === cond.onlyOn || (cond.onlyOn === 'android' && isAndroidEmu(t.val)));
  return false;
};

// 递归收集对象里所有目标类字段；字符串里内嵌的 JSON 也要拆开看
function collectTenants(v, out = [], where = '$') {
  if (v === null || v === undefined) return out;
  if (typeof v === 'string') {
    // 内嵌 JSON 串可能是**多层编码**的（字段值是 JSON 字符串，里面再嵌一层，引号变成 \"）——
    // 先尽力逐层解开，解不开再用容忍转义的正则兜底，两条路都走，避免漏检。
    const s = v.trim();
    if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
      try { collectTenants(JSON.parse(s), out, `${where}(json)`); } catch { /* 落到正则 */ }
    }
    const re = NUMERIC_ONLY ? new RegExp(`\\\\*"(${EMBEDDED_KEYS})\\\\*"\\s*:\\s*(\\d+)`, 'g')
                            : new RegExp(`\\\\*"(${EMBEDDED_KEYS})\\\\*"\\s*:\\s*\\\\*"([^"\\\\]+)`, 'g');
    for (const m of v.matchAll(re)) out.push({ key: m[1], val: m[2], where: `${where}(embedded)` });
    return out;
  }
  if (Array.isArray(v)) { v.forEach((x, i) => collectTenants(x, out, `${where}[${i}]`)); return out; }
  if (typeof v === 'object') {
    for (const [k, val] of Object.entries(v)) {
      if (TARGET_KEYS.test(k) && okVal(val)) out.push({ key: k, val: String(val), where: `${where}.${k}` });
      collectTenants(val, out, `${where}.${k}`);
    }
  }
  return out;
}

function cmdGate({ pos, opt }) {
  const action = opt.action || pos[0] || '(未描述)';
  const found = [];

  for (const t of asList(opt.sim)) found.push({ key: '--sim', val: String(t), where: 'flag' });
  for (const t of asList(opt.bundle)) found.push({ key: '--bundle', val: String(t), where: 'flag' });
  for (const t of asList(opt.tenant)) found.push({ key: '--tenant', val: String(t), where: 'flag' });

  // --json 是所有命令「返回 JSON」的开关（docs/002-protocol.md 第一节），载荷不再走它
  if (opt.json !== undefined) die(`gate 的载荷改用 --payload：--payload '<JSON>' 或 --payload <文件>`);
  // --payload 给文件路径，或直接给 JSON 字面量（避免为了过闸先落盘）。
  // 注意：这里**不能**用 asList —— 它按逗号切分，会把 JSON 切碎。
  const isLiteral = v => /^\s*[\[{]/.test(v);
  for (const v of [].concat(opt.payload ?? []).map(String).flatMap(v => isLiteral(v) ? [v] : asList(v))) {
    const literal = isLiteral(v);
    if (!literal && !existsSync(v)) die(`gate: payload 不存在: ${v}`);
    let j; try { j = JSON.parse(literal ? v : readFileSync(v, 'utf8')); } catch (e) { die(`gate: payload 不是合法 JSON: ${v.slice(0, 80)}`); }
    collectTenants(j, found, literal ? '--payload' : v);
  }
  for (const u of [].concat(opt.url ?? []).map(String)) {
    for (const m of u.matchAll(/[?&]([^=&#]+)=([^&#]*)/g)) {
      if (URL_KEYS.test(m[1]) && okVal(decodeURIComponent(m[2]))) found.push({ key: m[1], val: decodeURIComponent(m[2]), where: 'url' });
    }
  }
  console.log(`${GATE.label || '目标闸'} — 动作：${action}`);
  if (!found.length) {
    console.error(`⛔ 拒绝：没有从入参里识别出任何目标（设备 / 包 / 租户），无法确认动作打在哪里。`);
    console.error(`   缺省拒绝（无法确认 ≠ 安全）。请显式传 --sim / --bundle / --tenant / --url / --payload。`);
    process.exit(3);
  }
  const bad = found.filter(f => !isAllowedTarget(f.val, found));
  for (const f of found) console.log(`   ${isAllowedTarget(f.val, found) ? '✅' : '❌'} ${f.key}=${f.val}  @${f.where}`);
  if (bad.length) {
    console.error(`⛔ 拒绝：出现 ${bad.length} 个白名单外的目标。`);
    console.error(`   白名单（项目配置 gate.allow）：${GATE_ALLOW.map(a => `${a.kind}:${a.value}${a.onlyOn ? `(仅 ${a.onlyOn})` : ''}`).join(' ') || '空'}`);
    console.error(`   命中：${[...new Set(bad.map(b => b.val))].join(', ')}`);
    process.exit(2);
  }
  console.log(`✅ 放行：${found.length} 处目标字段全部在白名单内`);

  // 机器占用（开始验收的机器要记入占用状态，避免竞争）：
  // 白名单只回答「这台能不能动」，回答不了「这台现在是不是别人在用」。目标里的模拟器必须由本 run 占着。
  const sims = [...new Set(found.map(f => f.val).filter(v => isAllowedDevice(v)))];
  if (sims.length) {
    const leases = loadLeases();
    const touched = [];
    for (const u of sims) {
      const [key, l] = findLease(leases, u);
      const shown = key === u ? u : `${u}（身份 ${key}）`;
      if (!opt.run) { console.error(`⛔ 拒绝：动作打在 ${shown} 上，但没带 --run —— 不知道是哪次验收在用这台机器`); process.exit(4); }
      if (!l || leaseAgeH(l) > LEASE_STALE_H) {
        // 空闲回收放掉的：说清楚是被回收了，重新 acquire 会起回同一台，别当成设备出了问题
        let back = null; try { back = existsSync(resultPath(opt.run)) && (loadResult(opt.run).device_reclaims || []).findLast(x => x.device === key); } catch { /* 读不到就按普通拒绝说 */ }
        if (!l && back) { console.error(`⛔ ${shown} 在 ${back.at} 因为 ${back.idle_min} 分钟没动被空闲回收（已关机）。接着做：acceptkit device acquire --run ${opt.run}，会重新起同一台`); process.exit(4); }
        console.error(`⛔ 拒绝：${shown} 没有被 run=${opt.run} 占用${l ? `（原占用 run=${l.run} 已过期）` : ''}。\n   先 acceptkit device status 看机器状态，再 acceptkit device acquire --run ${opt.run}（或手动 device claim ${key} --run ${opt.run} --holder "<迭代/worktree>"）`);
        process.exit(4);
      }
      if (l.run !== String(opt.run)) { console.error(`⛔ 拒绝：${shown} 正被 run=${l.run}（${l.holder}，since ${l.since}）占用 —— 换一台`); process.exit(4); }
      // 一次 run 只打一台（constraints 22b）：run 里已经绑了设备，动作却打在另一台上 —— 拒绝，而不是「以实际跑的为准」。
      // 真实发生过：一轮 Android 验收的证据 4 个文件来自甲机、5 个来自乙机，两台配置还不同，没有任何闸拦下来。
      if (opt.run && existsSync(resultPath(opt.run))) {
        const bound = loadResult(opt.run).device?.key || loadResult(opt.run).device?.udid;
        if (bound && !deviceAliases(u).includes(String(bound)) && leaseKeyOf(bound) !== key) {
          console.error(`⛔ 拒绝：run=${opt.run} 绑定的设备是 ${bound}，这个动作却打在 ${shown} 上。\n   一轮验收只能打在一台机器上（证据出处必须单一）。要换机：acceptkit device release ${bound} --run ${opt.run} 后重新 pick/claim。`);
          process.exit(4);
        }
      }
      // 记下身份：--sim 给的是 serial 时，钩子 H1 按身份认设备（hooks.mjs freshGateFor），只记 serial 会认不出这条闸
      for (const f of found) if (f.val === u && key !== u) f.device = key;
      l.heartbeat = new Date().toISOString();
      touched.push(key);
    }
    saveLeases(leases);
    console.log(`🔒 机器占用核对通过：${touched.join(', ')} 由 run=${opt.run} 占着（已续期）`);
  }

  // 卸载 / 清数据：要给理由，按业务登记的理由评估（core/destructive.mjs）；装包覆盖安装不走这一段
  const kind = destructiveKind(action, opt.destructive && String(opt.destructive));
  let destructive = null;
  if (kind) {
    const c = opt.run && existsSync(resultPath(opt.run)) ? tryLoadCase(loadResult(opt.run).case) : null;
    const caseNeeds = [];
    if (c) walk(c.tree, n => (n.expect || []).forEach(e => { if (e.requires_uninstall) caseNeeds.push({ id: e.id, why: e.uninstall_why || '' }); }));
    const ev = opt.evidence ? String(opt.evidence) : '';
    if (ev && !existsSync(ev)) die(`gate: --evidence 不存在：${ev}`);
    const j = judgeDestructive(kind, { reasons: GATE.reasons || [], caseNeeds,
      opt: { reason: opt.reason && String(opt.reason), why: opt.why && String(opt.why), evidenceText: ev ? readFileSync(ev, 'utf8') : '', approvedBy: opt['approved-by'] && String(opt['approved-by']), quote: opt.quote && String(opt.quote) } });
    if (!j.ok) { console.error(`⛔ 拒绝：${DESTRUCTIVE_KINDS[kind] || kind}的理由不成立。`); for (const l of j.why) console.error(l.startsWith(' ') ? l : `   ${l}`); process.exit(5); }
    destructive = { ...j.record, ...(ev ? { evidence: ev } : {}) };
    console.log(`✅ ${DESTRUCTIVE_KINDS[kind]}的理由成立：${j.record.by === 'owner' ? `owner ${j.record.approved_by} 同意（「${j.record.quote}」）` : j.record.by === 'case' ? `用例要求全新安装（${j.record.expects.join(' ')}）` : `${j.record.reason}：${j.record.when}（为了 ${j.record.purpose}）`}`);
  }

  // 过闸留痕：记进 run 的 result.json，报告里可查
  if (opt.run) {
    const r = loadResult(opt.run);
    // at：钩子 H1 据此放行「刚过闸的那一个动作」，见 hooks.mjs guard_device；卸载 / 清数据只认带 destructive 的那条
    (r.gates ||= []).push({ action, checked: found, verdict: 'pass', at: new Date().toISOString(), ...(destructive ? { destructive } : {}) });
    saveResult(opt.run, r);
    console.log(`   已记入 run ${opt.run} 的 gates`);
  }
  // 装包 / 卸载怎么判是这个人的经验（用户层知识），不是工具规矩：过闸时原样带出来，执行者照着判
  const re = readUserConfig().prefs?.devices?.reinstall;
  if (re && /装|卸|install/i.test(action)) console.log(`   你说过装包时这样判：${re}`);
}



// ---- dispatch ----
// ---- 需求执行轮 ------------------------------------------------------------------------------
// 一个需求有代码变更时，不应该全部重跑，而是评估影响范围后继承 & reset 上次执行的用例状态；
//   每次执行信息包含 分支名称 / commit 信息 / 最新 commit 时间。数据与判法见 core/rounds.mjs。
function runsOfDemand(D) {
  const out = [];
  if (!existsSync(RUNS)) return out;
  for (const d of readdirSync(RUNS)) {
    const p = join(RUNS, d, 'result.json'); if (!existsSync(p)) continue;
    try { const r = JSON.parse(readFileSync(p, 'utf8')); const id = r.demand?.id || r.demand;
          if (id === D) out.push({ id: d, dir: join(RUNS, d), session: r.session || d.slice(0, 10) }); } catch { /* skip */ }
  }
  return out;
}
function safeResult(run) { try { return JSON.parse(readFileSync(resultPath(run), 'utf8')); } catch { return null; } }
function demandExpectKeys(D) {
  const keys = [];
  const plan = loadPlan(ROOT, D);
  const names = new Set(plan ? planCaseSet(plan) : []);
  for (const r of runsOfDemand(D)) { const res = safeResult(r.id); if (res?.case) names.add(res.case); }
  for (const n of names) { if (!existsSync(join(CASES, `${n}.case.json`))) continue; try { for (const e of allExpects(loadCase(n))) keys.push(`${n}::${e.id}`); } catch { /* 用例已删 */ } }
  return keys;
}
function ensureRounds(D) {
  let rf = loadRounds(ROOT, D);
  if (rf) return rf;
  const runs = runsOfDemand(D);
  if (!runs.length) return null;
  rf = { demand: D, repos: [], rounds: deriveHistory(runs, safeResult) };
  saveRounds(ROOT, D, rf);
  return rf;
}
// 当前代码与最新一轮登记的代码是否一致；不一致返回要给人看的话（建 run 时拒绝），一致 / 没配仓返回 null
function roundCodeDrift(D) {
  const rf = ensureRounds(D);
  if (!rf || !rf.repos?.length) return null;
  const last = rf.rounds[rf.rounds.length - 1];
  const moved = [];
  for (const repo of rf.repos) {
    const now = repoSnapshot(repo.path); const was = last?.code?.[repo.name];
    if (now.error) continue;
    if (!was || was.commit !== now.commit) moved.push(`${repo.name}: ${was ? was.commit.slice(0, 10) : '（上一轮未记）'} → ${now.commit.slice(0, 10)} ${now.subject || ''}`);
  }
  return moved.length
    ? `需求 ${D} 的代码相对当前轮 ${last?.id} 变了：\n   ${moved.join('\n   ')}\n` +
      `先评估影响开新轮：acceptkit round new ${D} --assess "<评估结论>" [--reset case::E,case::*] [--reset-why ".."] | [--inherit-all]\n` +
      `（确实要把这次 run 记到旧轮名下：--allow-stale-round）`
    : null;
}
function attachRunToRound(D, run, session) {
  const rf = ensureRounds(D); if (!rf || !rf.rounds.length) return null;
  return rf.rounds[rf.rounds.length - 1].id;   // 成员关系按记录时间算（rounds.mjs），这里只给 result 标个当前轮号便于人看
}
function cmdRound({ pos, opt }) {
  const sub = pos[0] || die('用法：acceptkit round <migrate|repos|new|show> <需求> ...');
  if (sub === 'migrate') {
    const ids = opt.all ? [...knownDemands().keys()] : [pos[1] || die('用法：acceptkit round migrate <需求> | --all [--force]')];
    for (const D of ids) {
      if (loadRounds(ROOT, D) && !opt.force) { console.log(`  ${D}: 已有轮次，跳过（--force 重建）`); continue; }
      const runs = runsOfDemand(D); if (!runs.length) { console.log(`  ${D}: 没有 run`); continue; }
      const prev = loadRounds(ROOT, D);
      // --force 只重建「存量迁移」出来的轮；人开过的轮（带影响评估）原样保留，接在后面重新编号 —— 重建不能吃掉评估。
      const rebuilt = deriveHistory(runs, safeResult);
      const kept = (prev?.rounds || []).filter(r => !r.migrated);
      for (const r of kept) { const n = rebuilt.length + 1; r.base = rebuilt.length ? `R${rebuilt.length}` : null; r.id = `R${n}`; r.seq = n; rebuilt.push(r); }
      const rf = { demand: D, repos: prev?.repos || [], rounds: rebuilt };
      if (kept.length) console.log(`  ${D}: 保留 ${kept.length} 个评估过的轮（${kept.map(r => r.id).join(',')}）`);
      saveRounds(ROOT, D, rf);
      const known = rf.rounds.filter(r => r.code_source === 'provenance').length;
      const mem = roundMembers(rf, demandRecords(runs, safeResult));
      console.log(`  ${D}: ${runs.length} 个 run → ${rf.rounds.length} 轮（${known} 轮有代码版本，${rf.rounds.length - known} 轮未记录）；每轮记录数 ${mem.map(m => m.records).join('/')}`);
    }
    return;
  }
  const D = pos[1] || die(`用法：acceptkit round ${sub} <需求> ...`);
  const rf = ensureRounds(D) || { demand: D, repos: [], rounds: [] };
  if (sub === 'repos') {
    const specs = asList(opt.repo); if (!specs.length) die('用法：acceptkit round repos <需求> --repo name=/path [--repo ...]');
    rf.repos = specs.map(s => { const [name, ...p] = String(s).split('='); return { name, path: p.join('=') }; });
    saveRounds(ROOT, D, rf);
    for (const r of rf.repos) { const s = repoSnapshot(r.path); console.log(`  ${r.name.padEnd(12)} ${s.error || `${s.branch} @ ${s.commit.slice(0, 10)}  ${s.committed_at}  ${s.subject}`}`); }
    return;
  }
  if (sub === 'new') {
    if (!rf.repos?.length) die(`需求 ${D} 还没登记被测仓：acceptkit round repos ${D} --repo host=/path --repo engine=/path`);
    const last = rf.rounds[rf.rounds.length - 1] || null;
    const code = {}; const changes = {}; const lines = [];
    for (const repo of rf.repos) {
      const s = repoSnapshot(repo.path); if (s.error) die(`${repo.name}: ${s.error}`);
      code[repo.name] = s;
      const from = last?.code?.[repo.name]?.commit || null;
      const files = changedFiles(repo.path, from, s.commit);
      changes[repo.name] = { from, to: s.commit, files: files ? files.slice(0, 2000) : null, count: files ? files.length : null };
      lines.push(`  ${repo.name.padEnd(12)} ${s.branch} @ ${s.commit.slice(0, 10)}（${s.committed_at}）${s.subject}` +
                 `\n               相对上一轮：${from ? (files ? `${files.length} 个文件` : `算不出（${from.slice(0, 10)} 不在本地历史里）`) : '上一轮未记代码版本'}${s.dirty ? `  ⚠️ 工作区 ${s.dirty} 个已跟踪文件未提交` : ''}`);
    }
    const resets = asList(opt.reset).map(String).filter(Boolean);
    if (!opt.assess) {
      console.log(`代码版本：\n${lines.join('\n')}`);
      for (const [n, ch] of Object.entries(changes)) if (ch.files?.length) console.log(`\n${n} 改动文件（前 40）：\n` + ch.files.slice(0, 40).map(f => '    ' + f).join('\n'));
      die(`开新轮必须带影响评估：--assess "<改了什么、影响哪些断言、为什么其余可以继承>"，并给 --reset <case::E,...>（要重测的）或 --inherit-all（评估后全部继承）`);
    }
    if (!resets.length && !opt['inherit-all']) die('评估结论里既没有要重测的断言（--reset），也没声明全部继承（--inherit-all）—— 二选一，不能默认');
    const id = `R${rf.rounds.length + 1}`;
    rf.rounds.push({ id, seq: rf.rounds.length + 1, opened_at: new Date().toISOString(), last_at: new Date().toISOString(),
      code, code_source: 'snapshot', base: last?.id || null, changes,
      impact: { by: String(opt.by || 'executor'), at: new Date().toISOString(), summary: String(opt.assess),
                reset: resets.map(k => ({ key: k, why: String(opt['reset-why'] || opt.assess) })),
                inherit_note: resets.length ? '除重置项外全部继承上一轮' : '评估后全部继承上一轮' } });
    saveRounds(ROOT, D, rf);
    console.log(`🆕 ${D} 第 ${rf.rounds.length} 轮（${id}）开好：\n${lines.join('\n')}\n   重置 ${resets.length} 项，其余继承 ${last?.id || '（无上一轮）'}`);
    return;
  }
  if (sub === 'show') {
    if (!rf.rounds.length) die(`需求 ${D} 还没有任何轮次`);
    const idx = opt.round ? rf.rounds.findIndex(r => r.id === String(opt.round)) : rf.rounds.length - 1;
    if (idx < 0) die(`没有轮次 ${opt.round}`);
    const rd = rf.rounds[idx];
    const recs = demandRecords(runsOfDemand(D), safeResult);
    const st = resolveState(rf, idx, recs, demandExpectKeys(D));
    const mem = roundMembers(rf, recs)[idx];
    const cnt = {}; const bySrc = {};
    for (const v of st.values()) { cnt[v.status] = (cnt[v.status] || 0) + 1; bySrc[v.source] = (bySrc[v.source] || 0) + 1; }
    console.log(`■ ${D} ${rd.id}（共 ${rf.rounds.length} 轮）开于 ${rd.opened_at}  本轮记录 ${mem.records} 条 / run ${mem.runs.length} 个`);
    for (const [n, c] of Object.entries(rd.code || {})) console.log(`   ${n.padEnd(14)} ${c.branch || '?'} @ ${(c.commit || '?').slice(0, 10)}  ${c.committed_at || ''}  ${c.subject || ''}`);
    if (!Object.keys(rd.code || {}).length) console.log('   （这一轮执行时没有记录代码版本）');
    console.log(`   影响评估：${rd.impact?.summary || '—'}`);
    console.log(`   断言 ${st.size}：${Object.entries(cnt).map(([k, v]) => `${k} ${v}`).join(' · ')}   来源：${Object.entries(bySrc).map(([k, v]) => `${({ here: '本轮测', inherited: '继承', reset: '重置待测', never: '从没测过' })[k] || k} ${v}`).join(' · ')}`);
    if (opt.todo) for (const [k, v] of st) if (v.status === 'todo') console.log(`     · ${k}  ${v.source === 'reset' ? `重置（${v.round}）：${v.reason}` : v.source === 'never' ? '从没测过' : ''}`);
    // --list <状态>：列出本轮该状态的断言和出处（汇总里看到 fail 1，要能一条命令找到是哪条）
    if (typeof opt.list === 'string') for (const [k, v] of st) if (v.status === opt.list) console.log(`     · ${k}  ${v.source}${v.run ? `  ← ${v.run}` : ''}${v.round ? `（${v.round}）` : ''}`);
    return;
  }
  die(`未知子命令 round ${sub}`);
}

const [cmd, ...rest] = process.argv.slice(2);
// 执行日志：带运行号的命令原样记进 runs/<运行>/journal.jsonl（退出码、耗时），执行缓存从这里抽（core/replay.mjs）。
// 记在进程退出时：die / 正常结束 / 抛错都记得到；回放放出来的命令带 ACCEPTKIT_REPLAY，建缓存时不算
{ const t0 = Date.now(), argv0 = process.argv.slice(2);
  process.on('exit', code => { try { RP.journalAppend(ROOT, argv0, { exit: code ?? 0, ms: Date.now() - t0, replay: process.env.ACCEPTKIT_REPLAY || null });
    // 日志写完再看要不要建缓存：最后那条命令也得进缓存
    if (!code && !process.env.ACCEPTKIT_REPLAY) for (const m of RP.afterCommand(ROOT, argv0)) process.stderr.write(m + '\n'); } catch { /* 缓存是加速，坏了不挡命令 */ } }); }
const args = { pos: rest.filter(a => !a.startsWith('--')), opt: parseArgs(rest).opt };


// ---- 操作库：用例只说【做什么】，各平台各自说【怎么做】（读写与校验在 core/ops.mjs，命令在 bin） ----
// 收益三条：同一条规格跨平台复用、操作怎么做只有一处定义、**某平台缺某操作会在建用例时显形**
// —— 而不是跑到一半才发现某平台没工具，代价是整轮 blocked。
const loadOps = () => loadOpsAt(ROOT);
const opRecipe = (opId, platform, host = null, o = {}) => opRecipeAt(ROOT, opId, platform, host, o);
// 这一步在哪个宿主上：--host → 用例的 host（run 的用例）→ 该平台只登记了一个宿主时就是它；有多个又没指定 → error
function hostFor(platform, { host, c, run } = {}) {
  if (!c && run && existsSync(resultPath(run))) { const r = loadResult(run); c = tryLoadCase(r.case_ref || r.case); }   // run 里没有用例：按宿主登记推
  return resolveHost(CFG, { host: host || hostOfCase(c, platform), platform });
}
const appOf = (platform, ctx) => { const h = hostFor(platform, ctx); return h.error ? {} : hostApp(CFG, h.id, platform); };

// ---- 机器状态与占用 ----
// 起因：白名单模拟器上可能装着别的迭代的包、app 在跑，只能靠 ps / Info.plist 时间去猜「好像有人在用」。
// 现在：开跑前 `device claim` 占机（记在 run 名下），gate 只放行本 run 占着的机器；跑完 `device release`。
// 租约正本在 SQLite（只由 CLI 写，读改写在一个事务里）。旧版 state/devices.json 由 acceptkit doctor --fix 导入。
const LEASE_STALE_H = 8;   // 这么久没续期（gate 每次放行都会续）视为过期
function loadLeases() { return dbLoadLeases(ROOT); }
function saveLeases(m) { try { dbSaveLeases(ROOT, m); } catch (e) { if (e instanceof LeaseConflict) die(e.message); throw e; } syncNames(m); }
// 占用一变就把 iOS 模拟器名对齐（窗口标题 = 设备名）：谁占着、给哪个需求跑，看窗口就知道。
// 项目扩展自己给设备快照（测试注入）时不碰真机名字
// 占用可能挂在还没落盘 result.json 的运行上（spike、刚建的运行）；loadResult 的 die 在非 --json 下直接退出、catch 接不住，先判存在
const leaseDemand = run => { if (!existsSync(resultPath(run))) return null; try { const d = loadResult(run).demand; return d ? { id: d.id || d, title: d.title || demandTitleOf(d.id || d) } : null; } catch { return null; } };
function demandTitleOf(id) { try { return loadDemands(ROOT).get(id)?.title || ''; } catch { return ''; } }
function syncNames(m) { if (PACK.listDevices || process.platform !== 'darwin' || process.env.ACCEPTKIT_NO_DEVICE_NAMES) return; try { syncIosNames(m, leaseDemand); } catch { /* 改不了名不影响占用本身 */ } }
const leaseAgeH = l => (Date.now() - Date.parse(l.heartbeat || l.since)) / 3600e3;
// 占用登记按项目各存一份，机器却是全机共用的：只看本项目，别的项目正占着的机器在这里就是「没人占」，
// 会被选给本项目、被空闲回收关机（实测：两个项目的回收轮流把对方正在用的模拟器关掉，每 10 分钟一次）。
// 选设备、占设备、回收、状态都要先问一遍别的项目。
function foreignLease(ref) {
  const roots = [...new Set(readUserConfig().projects || [])].filter(r => r !== ROOT);
  for (const r of roots) {
    let ls; try { ls = dbLoadLeases(r); } catch { continue; }
    for (const k of deviceAliases(ref)) { const l = ls[k]; if (l && leaseAgeH(l) <= LEASE_STALE_H) return { project: basename(r), key: k, ...l }; }
  }
  return null;
}
const foreignWords = f => `${f.project} 项目的运行 ${f.run}（${f.holder || '?'}）`;
// ---- 设备状态：五问必须答得出，答不出记「不确定」（skill/devices.md 第三节）----
// 此前 Android 这一支直接 `return { kind:'android' }` —— 一个只说明「它是安卓」的空壳：
// 开没开机、是哪一台、被测进程在不在，一个都读不到。于是「空闲」只能靠猜，
// 选机器无从下手、占用无从校验，最终表现为「明明有空闲的机器，却又启了一台」。
// 被测 App 按这台设备声明装的宿主取（profile.host）；没声明且该平台只有一个宿主时用它
const deviceApp = (ref, plat) => { const hs = deviceHosts(allowEntry(ref)?.profile); return appOf(plat, { host: hs.length === 1 ? hs[0] : null }); };
function deviceState(ref) {
  const plat = platformOfUdid(ref);
  if (plat === 'android') {
    if (PACK.androidDeviceState) return PACK.androidDeviceState(ref, HELPERS);
    return ANDROID.deviceState(ref, deviceApp(ref, 'android').package);
  }
  if (PACK.simState) return iosStateWords({ platform: 'ios', identity: String(ref), address: String(ref), connected: true, ...PACK.simState(ref, HELPERS) });
  const udid = String(ref);
  const line = (spawnSync('xcrun', ['simctl', 'list', 'devices'], { encoding: 'utf8' }).stdout || '').split('\n').find(l => l.includes(udid)) || '';
  const state = /\((Booted|Shutdown)\)/.exec(line)?.[1] || '不存在';
  const name = line.trim().replace(/\s*\(.*$/, '');
  let app = null;
  const bundle = deviceApp(udid, 'ios').bundle;
  if (bundle) {
    const c = spawnSync('xcrun', ['simctl', 'get_app_container', udid, bundle], { encoding: 'utf8' });
    if (c.status === 0) {
      const p = c.stdout.trim(), plist = join(p, 'Info.plist');
      const v = spawnSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist], { encoding: 'utf8' });
      const version = v.status === 0 ? v.stdout.trim() || null : null;
      try { app = { path: p, mtime: statSync(plist).mtime.toISOString(), version }; } catch { app = { path: p, version }; }
    }
  }
  const pid = bundle ? appPid(udid, bundle) : '';
  return iosStateWords({ platform: 'ios', identity: udid, address: udid, connected: state !== '不存在', name, state, app, running: pid ? `pid ${pid}` : null });
}
// simctl 的 Booted / Shutdown 换成与 Android 同一套词：选设备按「已开机」判复用、按 bootable 判可启动，
// 不换的话 iOS 模拟器永远落不进这两档
function iosStateWords(s) {
  if (s.state === 'Booted') return { ...s, state: '已开机' };
  if (s.state === 'Shutdown') return { ...s, state: '未启动', connected: false, bootable: s.bootable ?? true };
  return s;
}
const simState = deviceState;   // 旧名：项目扩展与存量调用仍可用

/** 白名单里这台设备的条目（身份写法与地址写法互通）—— 条目上的 profile 是**声明**的能力标签 */
const allowEntry = (ref) => DEVICE_ALLOW.find(a => deviceAliases(ref).includes(a.value)) || null;

const MEASURED_KEYS = ['ram_mb', 'cores', 'gpu', 'data_mb'];
const fmtProfile = (pf) => !pf ? '' : [pf.ram_mb ? `${pf.ram_mb}MB` : null, pf.cores ? `${pf.cores} 核` : null,
  pf.gpu ? `gpu ${pf.gpu}` : null, pf.data_mb ? `数据区 ${Math.round(pf.data_mb / 1024)}G` : null,
  ...Object.entries(pf).filter(([k, v]) => !MEASURED_KEYS.includes(k) && v != null).map(([k, v]) => `${k}=${v}`)].filter(Boolean).join(' · ');

/**
 * 设备状态 + 能力：**实测优先，声明补充**。
 * 实测的（内存 / 核数 / GPU / 数据区）从机器本身读 —— 声明和现实不一致时现实说话。
 * 声明的（白名单条目里的 profile：这台装的是哪个宿主、有没有登录态、是不是一次性机）读不出来，
 * 只能人写；没有这一层，「这台跑不了这条用例」就表达不出来，换机的决定也就无法复核。
 */
function stateOf(ref) {
  const s = deviceState(ref);
  const declared = allowEntry(ref)?.profile || null;
  if (declared) {
    const measured = Object.fromEntries(Object.entries(s.profile || {}).filter(([, v]) => v != null));
    s.profile = { ...declared, ...measured };
  }
  return s;
}
const fmtAge = (sec) => sec == null ? '' : sec < 3600 ? `${Math.round(sec / 60)} 分钟` : `${(sec / 3600).toFixed(1)} 小时`;

/**
 * 选设备：复用 → 启动 → 新建（skill/devices.md 第二节；docs/constraints.md 22d）
 *
 * 为什么这一步要由工具做而不是由执行者判断：凭记忆挑机器已经错过一次 —— 白名单上写着
 * 「某个 serial = 某台验收专用机」，实际那个端口早就被另一台占了。而且「为什么不用现有的那台」
 * 这个理由如果不落盘，对的决定（例如那台内存太小、GPU 关着，被测物在上面必然卡死）
 * 和错的决定（随手又开一台）在事后看起来一模一样。
 */
/**
 * run 绑定的设备 → **当次可用地址**。
 *
 * 两件事一起办：
 *  1. 身份→地址每次现解：模拟器重启后端口会变，而 run 绑的是身份，所以这一轮不会因为换了端口就断掉。
 *  2. 带 --sim 时必须与 run 的绑定一致 —— 一次 run 只打一台（docs/constraints.md 22b）。
 *     不然就会出现「一轮验收的证据一半来自甲机、一半来自乙机，而 run 里的设备字段是空的」。
 */
function runDeviceAddress(run, opt) {
  const r = loadResult(run);
  const bound = r.device?.key || r.device?.udid || null;
  if (opt.sim) {
    const s = String(opt.sim);
    if (bound && leaseKeyOf(bound) !== leaseKeyOf(s))
      die(`run=${run} 绑定的设备是 ${bound}，不能对 ${s} 操作 —— 一轮验收只能打在一台机器上。\n   要换机：acceptkit device release ${bound} --run ${run}，并把换机理由写进 run`);
    return s;
  }
  if (!bound) return null;
  const addr = r.device?.key ? liveAddress(run, r) : (platformOfUdid(bound) === 'android' ? ANDROID.addressOf(bound) : bound);
  if (!addr) die(`run=${run} 绑定的 ${bound} 现在没连上 —— 启动它（身份不变，地址会自动重新解析），或 device release 后重新 pick`);
  return addr;
}
/** 心跳：每次对这台设备的操作都续期，不只闸门续期（续期点越少，租约越容易「人还在用却看起来过期」）。 */
function touchLease(ref, run) {
  if (!ref || !run) return;
  const leases = loadLeases();
  const [, l] = findLease(leases, ref);
  if (l && l.run === String(run)) { l.heartbeat = new Date().toISOString(); saveLeases(leases); }
}
/** 收口时自动释放本 run 占着的机器（靠人记得释放 = 迟早不释放）。 */
function releaseLeasesOfRun(run) {
  const leases = loadLeases();
  const mine = Object.entries(leases).filter(([, l]) => l.run === String(run)).map(([k]) => k);
  if (!mine.length) return [];
  for (const k of mine) delete leases[k];
  saveLeases(leases);
  applyDevicePref();   // 模拟器退出时会把窗口位置写回去：放掉之后再写一遍偏好，下一次谁起都开在用户指定的屏上
  return mine;
}

// 已连接的设备（身份）：项目扩展 listDevices(platform) 优先（自家设备池、测试里注入的设备快照）；
// 否则现读 adb / simctl。只看白名单会漏掉「现实里已经有一台在跑」——那正是上次多开一台的直接原因。
function connectedRefs(platform) {
  if (PACK.listDevices) return (PACK.listDevices(platform, HELPERS) || []).map(String);
  if (platform === 'android') return ANDROID.available() ? ANDROID.listDevices().map(d => ANDROID.identityOf(d.serial)).filter(Boolean) : [];
  if (platform === 'ios') {
    // 取不到（不是 macOS、没装 Xcode）就只看白名单，照旧
    const r = spawnSync('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], { encoding: 'utf8', timeout: 15_000 });
    if (r.status !== 0) return [];
    try { return Object.values(JSON.parse(r.stdout).devices || {}).flat().filter(d => d.state === 'Booted').map(d => d.udid); } catch { return []; }
  }
  return [];
}
// 用户自己的偏好：设备窗口开在哪块显示器（acceptkit prefs set devices.display leftmost|rightmost|main|<第几块>）。
// 是用户的配置、不是项目的：只读 ~/.config/acceptkit/config.json，别人用这个项目不受影响
function devicePlace() {
  const pref = readUserConfig().prefs?.devices?.display;
  return pref ? placeOn(pickScreen(String(pref))) : null;
}
// 启动一台（第二档）：项目扩展 bootDevice 优先；否则 iOS 用 simctl、Android 用 emulator。都带超时。
// 返回 { ok, address? } 或 { ok:false, how }（how = 一句怎么手动启动）
function bootDevice(ref) {
  if (PACK.bootDevice) return PACK.bootDevice(ref, HELPERS) || { ok: false, how: '项目扩展 bootDevice 没有返回结果' };
  const plat = platformOfUdid(ref);
  if (plat === 'android') return ANDROID.boot(ref, { place: devicePlace() });
  if (plat === 'ios') {
    const b = spawnSync('xcrun', ['simctl', 'boot', String(ref)], { encoding: 'utf8', timeout: 60_000 });
    if (b.status !== 0 && !/current state: Booted/i.test(b.stderr || '')) return { ok: false, how: `simctl boot 失败：${(b.stderr || '').trim().slice(0, 200) || '没有输出'}。手动启动：xcrun simctl boot ${ref}` };
    const w = spawnSync('xcrun', ['simctl', 'bootstatus', String(ref), '-b'], { encoding: 'utf8', timeout: 180_000 });
    return w.status === 0 ? { ok: true, address: String(ref) } : { ok: false, how: `已经 simctl boot，180 秒内没开机完成：等它起来，或打开 Simulator 看看 ${ref}` };
  }
  return { ok: false, how: `认不出 ${ref} 是哪个平台的设备，没法启动` };
}

/**
 * 选设备的候选计算：复用 → 启动 → 新建（skill/devices.md 第二节）。只读状态、不打印、不写盘。
 * platform 可以是一个或一组（跨端用例还没定跑在哪端）；host：平台 → 用例要的宿主 id；
 * exclude：租约键 → 本 run 否决它的理由（device reject 记的）；only：只看这一台（run 已经绑了它）。
 * → { cands:[{ ref, key, platform, state, lease, tier, reasons, notes }], chosen, decision: reuse|boot|create }
 */
// 设备最近被谁动过（全机账本 device-ops.jsonl，钩子和 acceptkit adb 记的，跨项目）。
// 占用登记只说「现在谁占着」：一个运行做完自动放手、下一个运行还没占上的那几分钟里，登记是空的，
// 但那个会话还在这台上接着干（实测：一个需求的运行出完报告自动放掉了它的模拟器，25 分钟后那台被分给了另一个需求，而后者自己一直在用另一台）。
// 所以选设备时：本会话最近用过的排前面；别的会话 RECENT_OTHER_MIN 分钟内还动过的往后放，并在卡片上写明
const RECENT_OTHER_MIN = 45;
function recentDeviceUse() {
  const by = new Map(), me = hostSession(), since = Date.now() - 6 * 3600e3;
  let lines = [];
  try { lines = readFileSync(join(dirname(USER_CONFIG), 'device-ops.jsonl'), 'utf8').trim().split('\n').slice(-5000); } catch { return by; }
  for (const l of lines) {
    let o; try { o = JSON.parse(l); } catch { continue; }
    const t = Date.parse(o.at); if (!(t >= since) || o.denied) continue;
    for (const d of [o.device, ...(o.devices || [])].filter(Boolean)) {
      let k; try { k = leaseKeyOf(d); } catch { k = d; }
      const m = by.get(k) || {}; const who = me && o.session === me ? 'mine' : 'other';
      if (!m[who] || m[who].t < t) m[who] = { t, session: o.session, project: o.project, run: o.run };
      by.set(k, m);
    }
  }
  return by;
}
function pickDevice({ platform, need = {}, run = null, exclude = new Map(), host = {}, only = null, ours = new Set() }) {
  const leases = loadLeases();
  const used = recentDeviceUse();
  const plats = [].concat(platform).filter(Boolean);
  // 候选 = 白名单 ∪ 实际连接
  const refs = new Set();
  for (const p of plats) {
    for (const a of DEVICE_ALLOW) if (platformOfUdid(a.value) === p) refs.add(a.value);
    for (const id of connectedRefs(p)) refs.add(id);
  }
  if (only) refs.add(only);
  // 白名单写地址、现实解出身份 —— 同一台机器会以两种写法进来。按租约键收敛，优先留身份写法，
  // 否则候选表里同一台会出现两次（看起来像「有两台可用」，正是这套机制要消灭的误读）。
  const byKey = new Map();
  for (const ref of refs) {
    const k = leaseKeyOf(ref), prev = byKey.get(k);
    if (!prev || (/^avd:/i.test(ref) && !/^avd:/i.test(prev))) byKey.set(k, ref);
  }
  const cands = [...byKey.entries()].filter(([k]) => !only || k === only).map(([, ref]) => {
    const s = stateOf(ref);
    const plat = platformOfUdid(ref);
    const [lkey, lease] = findLease(leases, ref);
    const allowed = isAllowedDevice(ref);
    const held = !!(lease && leaseAgeH(lease) <= LEASE_STALE_H && (!run || lease.run !== run) && !ours.has(lease.run));
    const away = lease ? null : foreignLease(ref);
    const fit = ANDROID.profileMeets(s.profile, need);
    const reasons = [], notes = [];
    if (!allowed) reasons.push('不在白名单');
    if (exclude.has(lkey)) reasons.push(`本 run 否决过：${exclude.get(lkey)}`);
    if (held) reasons.push(`被 run=${lease.run}（${lease.holder}）占着`);
    if (away) reasons.push(`被 ${foreignWords(away)} 占着`);
    if (fit.ok === false) reasons.push(`能力不满足：${fit.unmet.join('、')}`);
    if (fit.ok === null && fit.unknown.length) reasons.push(`能力读不到：${fit.unknown.join('、')}（按不确定处理，不当作满足）`);
    // 宿主：设备声明了装哪些宿主、却没有用例要的那个 → 淘汰；没声明 → 留给执行者核对
    const want = host[plat], hs = deviceHosts(s.profile);
    if (want && hs.length && !hs.includes(want)) reasons.push(`装的宿主是 ${hs.join('/')}，用例要 ${want}`);
    else if (want && !hs.length) notes.push(`这台没声明装了哪个宿主（白名单 profile.host）：核对装的是不是 ${want}`);
    // waiting：只差「被别的 run 占着」—— 那个 run 放了就能用，等一等再选，不用问人。
    // 启动中的机器落在启动档；「不存在」「没连上」要人去建、去接，不算等
    const waiting = (held || !!away) && reasons.length === 1;
    const usable = !reasons.length;
    let tier = 'out';
    if (usable) tier = (s.connected && s.state === '已开机') ? 'reuse' : (s.bootable ? 'boot' : 'out');
    if (usable && tier === 'out') reasons.push(s.state || '不可用');
    const u = used.get(lkey) || {};
    const otherMin = u.other ? (Date.now() - u.other.t) / 60e3 : Infinity;
    const contested = usable && !lease && otherMin <= RECENT_OTHER_MIN && !(u.mine && u.mine.t > u.other.t);
    if (contested) notes.push(`没有占用登记，但会话 ${String(u.other.session || '?').slice(0, 8)}${u.other.project ? `（${u.other.project}${u.other.run ? ` · 运行 ${u.other.run}` : ''}）` : ''} ${Math.round(otherMin)} 分钟前还在动它：多半只是两轮之间放了手，能换别的就别用它`);
    return { ref, key: lkey, platform: plat, state: s, lease, tier, reasons, notes, waiting, contested, mineAt: u.mine?.t || 0 };
  });
  const order = { reuse: 0, boot: 1, out: 2 };
  // 同一档里：别的会话刚用过的排后面（宁可启动一台空的，也不抢别人两轮之间的那台）、本会话最近用过的排前面
  cands.sort((a, b) => (a.contested - b.contested) || (order[a.tier] - order[b.tier]) || (b.mineAt - a.mineAt));
  const chosen = cands.find(c => c.tier === 'reuse' || c.tier === 'boot') || null;
  const decision = chosen ? (chosen.tier === 'reuse' ? 'reuse' : 'boot') : 'create';
  return { cands, chosen, decision };
}
const fmtNeed = need => Object.entries(need).map(([k, v]) => `${k}${/^[<>=!]/.test(String(v)) ? '' : '='}${v}`).join(' ');
const parseNeed = v => {
  const need = {};
  for (const n of asList(v)) { const i = String(n).indexOf('='); if (i > 0) need[String(n).slice(0, i)] = String(n).slice(i + 1); }
  return need;
};
// 选择留痕：候选 + 淘汰原因 + 决策写进 run，对的换机和乱开机器事后才分得清
const pickRecord = (plats, need, { cands, chosen, decision }, extra = {}) => ({ at: new Date().toISOString(), platform: plats.length === 1 ? plats[0] : plats, need, decision,
  chosen: chosen?.key || null,
  candidates: cands.map(c => ({ key: c.key, address: c.state.address || null, state: c.state.state || null, tier: c.tier, profile: c.state.profile || null, why_not: c.reasons })),
  ...extra });

function cmdDevicePick({ opt }) {
  const want = opt.platform ? String(opt.platform) : die('pick 必须带 --platform ios|android');
  const need = parseNeed(opt.need);
  const run = opt.run ? String(opt.run) : null;
  const picked = pickDevice({ platform: want, need, run });
  const { cands, chosen, decision } = picked;
  console.log(`选设备 · platform=${want}${Object.keys(need).length ? ` · 要求 ${fmtNeed(need)}` : ''}`);
  for (const c of cands) {
    const s = c.state;
    const icon = c.tier === 'reuse' ? '✅ 可复用' : c.tier === 'boot' ? '▶️  可启动' : '✖️  淘汰 ';
    console.log(`  ${icon}  ${c.key}${s.address && s.address !== c.key ? `  地址 ${s.address}` : ''}  [${s.state || '?'}]${fmtProfile(s.profile) ? `  ${fmtProfile(s.profile)}` : ''}`);
    if (s.running) console.log(`             被测 app 在跑：${s.running}`);
    if (s.uptime_sec != null) console.log(`             已开机 ${fmtAge(s.uptime_sec)}`);
    if (c.reasons.length) console.log(`             ${c.reasons.join('；')}`);
  }
  if (decision === 'reuse') console.log(`\n→ 复用 ${chosen.key}：acceptkit device claim ${chosen.key} --run <R> --holder "<谁在用>"（或直接 acceptkit device acquire --run <R>，选和占一步做完）`);
  else if (decision === 'boot') console.log(`\n→ 启动 ${chosen.key}（白名单内、能力满足、当前没在跑），起来后再 claim；acceptkit device acquire --run <R> 会自己启动并占上`);
  else console.log(`\n→ 现有设备都不可用（理由见上）。要新建一台：把「为什么现有的都不行」写进 run，新机器连能力一起加进白名单，再 pick。`);

  if (run && existsSync(resultPath(run))) {
    const r = loadResult(run);
    (r.device_picks ||= []).push(pickRecord([want], need, picked));
    saveResult(run, r);
    console.log(`   已记入 run ${run}（候选 + 淘汰原因 + 决策）`);
  } else if (run) console.error(`⚠️  run=${run} 还没有 result.json，选择理由没有落盘 —— 先 acceptkit run <case> --demand <D>`);
  return decision;
}

// 关机（release --shutdown 与 stop 共用）→ 一句说明
function shutdownDevice(lkey, ref) {
  if (PACK.shutdownDevice) { const r = PACK.shutdownDevice(lkey, HELPERS) || {}; return r.ok ? '，已关机' : `，关机没成功：${r.how || '项目扩展没说原因'}`; }
  const plat = platformOfUdid(lkey);
  const addr = plat === 'android' ? ANDROID.addressOf(lkey) : String(ref);
  const r = !addr ? null : plat === 'android' ? spawnSync(ANDROID.adbBin(), ['-s', addr, 'emu', 'kill'], { encoding: 'utf8', timeout: 15_000 })
    : spawnSync('xcrun', ['simctl', 'shutdown', addr], { encoding: 'utf8', timeout: 60_000 });
  // 等它真退出再往下走：退出那一刻模拟器会写窗口位置，先写偏好会被它盖掉
  if (r?.status === 0 && plat === 'android') for (let i = 0; i < 20 && ANDROID.listDevices().some(d => d.serial === addr); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  return !addr ? '，本来就没开' : r.status === 0 ? '，已关机' : `，关机没成功：${(r.stderr || r.stdout || '').trim().slice(0, 120)}`;
}

// ---- 设备强制管控 ----
// 占用绑到宿主会话（Claude Code 的 CLAUDE_CODE_SESSION_ID 等，与钩子输入里的 session_id 同一个值）：钩子只放行占着这台的会话。
// 占用时记下这一次开机的编号（Android boot_id）；之后每次动设备都按身份实时解析地址、核对开机号 ——
// 实测：脚本写死 emulator-5554，原来那台中途停了，5554 改指另一台，读数打到了别人的机器上还一路放行。
const hostSession = () => process.env.CLAUDE_CODE_SESSION_ID || process.env.GEMINI_SESSION_ID || process.env.CODEX_SESSION_ID || process.env.ACCEPTKIT_SESSION || null;
function bootStamp(key, addr) {
  if (platformOfUdid(key) !== 'android' || PACK.listDevices) return {};
  const a = addr && /^emulator-|^[\w.:-]+$/.test(addr) ? addr : ANDROID.addressOf(key);
  const id = a ? ANDROID.bootId(a) : null;
  return id ? { boot_id: id, verified_at: new Date().toISOString() } : {};
}
/** 已占着的运行回来接着用：会话换了（接手的新会话）就把占用改到它名下；开机号没记过的补记 */
function restamp(run, ref) {
  const leases = loadLeases(); const [k, l] = findLease(leases, ref);
  if (l && hostSession() && l.session !== hostSession()) { l.session = hostSession(); saveLeases(leases); }
  const r = loadResult(run);
  if (r.device && !r.device.boot_id) { Object.assign(r.device, bootStamp(k, null)); saveResult(run, r); }
}
/** 运行占着的设备现在在哪、还是不是占用时那一次开机。→ { addr, drift?: { kind: 'gone'|'rebooted'|'moved', why } } */
function deviceCheck(r) {
  const key = r.device?.key;
  if (!key) return { addr: r.device?.udid || null };
  if (platformOfUdid(key) !== 'android' || PACK.listDevices) return { addr: platformOfUdid(key) === 'android' ? (ANDROID.addressOf(key) || r.device.udid) : key };
  const addr = ANDROID.addressOf(key);
  if (!addr) return { addr: null, drift: { kind: 'gone', why: `${key} 现在没开（停了 / 被关了；之前的地址 ${r.device.address || r.device.udid || '?'} 可能已经指向别的设备）` } };
  const boot = r.device.boot_id ? ANDROID.bootId(addr) : null;
  if (boot && boot !== r.device.boot_id) return { addr, drift: { kind: 'rebooted', why: `${key} 在占用之后重启过（开机号变了），期间谁动过它不知道` } };
  return { addr };
}
/** 动设备前调：设备停了 / 重启过就拒，并记进运行（next 出 device_changed 卡片） */
function liveAddress(run, r = loadResult(run)) {
  const d = deviceCheck(r);
  // acceptkit 自己在设备上取证（observe / shot …）也记一笔：选设备时靠它认出「这个会话正在用这台」，见 recentDeviceUse
  if (!d.drift) { if (r.device?.key) logDeviceOp({ run, device: r.device.key, address: d.addr, args: "(acceptkit 取证)", via: "acceptkit" }); return d.addr; }
  const r2 = loadResult(run);
  const last = (r2.device_events || []).at(-1);
  if (!last || last.kind !== d.drift.kind || last.verified) { (r2.device_events ||= []).push({ kind: d.drift.kind, why: d.drift.why, at: new Date().toISOString() }); saveResult(run, r2); }
  die(`${d.drift.why}。这之后在它上面取的读数不能算：先核对 acceptkit device verify --run ${run}（没开的话 acceptkit device acquire --run ${run} 会重新起同一台）`);
}
const driftOf = r => { try { return deviceCheck(r).drift || null; } catch { return null; } };
/**
 * acceptkit device verify --run R：重新核对占着的设备（身份对、占用在本运行、记下新的开机号）。
 * 设备在上次核对之后重启过：这之后记的结论作废、退回待测（读数可能打在别的机器上，或期间被人动过）。
 */
function cmdDeviceVerify({ opt }) {
  const run = opt.run ? String(opt.run) : die('用法：acceptkit device verify --run R');
  const r = loadResult(run);
  const key = r.device?.key || die(`运行 ${run} 还没有设备：acceptkit device acquire --run ${run}`);
  const [, l] = findLease(loadLeases(), key);
  if (!l || l.run !== run) die(`${key} 现在不在运行 ${run} 名下${l ? `（被 ${l.run} 占着）` : ''}：acceptkit device acquire --run ${run}`);
  const addr = platformOfUdid(key) === 'android' ? ANDROID.addressOf(key) : key;
  if (!addr) die(`${key} 没开：acceptkit device acquire --run ${run} 会重新起同一台`);
  if (platformOfUdid(key) === 'android' && ANDROID.identityOf(addr) !== key) die(`地址 ${addr} 现在是 ${ANDROID.identityOf(addr)}，不是 ${key}`);
  const since = r.device.verified_at || r.device.claimed_at;
  const up = platformOfUdid(key) === 'android' ? ANDROID.uptimeSec(addr) : null;
  const bootAt = up != null ? Date.now() - up * 1000 : null;
  const rebooted = bootAt && since && bootAt > Date.parse(since);
  const voided = [];
  if (rebooted) for (const [e, x] of Object.entries(r.results || {})) {
    if (!x || ['todo', 'na', 'skip'].includes(x.status)) continue;
    if (recordTime(runDir(run), r, e) >= bootAt) { r.results[e] = { status: 'todo', actual: '', evidence: [], voided: { was: x, why: `设备 ${key} 在 ${new Date(bootAt).toISOString()} 重启过，这条记在那之后，读数可能不在这台、或期间被动过`, at: new Date().toISOString() } }; voided.push(e); }
  }
  Object.assign(r.device, { address: addr, udid: addr, ...bootStamp(key, addr) });
  (r.device_events ||= []).push({ kind: 'verified', at: new Date().toISOString(), ...(rebooted ? { reboot_at: new Date(bootAt).toISOString() } : {}), ...(voided.length ? { voided } : {}) });
  saveResult(run, r);
  restamp(run, key);
  const ret = { kind: 'device_verified', run, device: key, address: addr, rebooted: !!rebooted, voided };
  if (!JSON_MODE) console.log(`✓ ${key} 在 ${addr}，归运行 ${run}${rebooted ? `；它在 ${new Date(bootAt).toISOString()} 重启过，${voided.length ? `之后记的 ${voided.length} 条结论退回待测：${voided.join(' ')}` : '之后没有记过结论'}` : ''}`);
  return ret;
}
/**
 * acceptkit adb --run R -- <adb 参数>：对运行占着的那台设备执行 adb。每次按身份现查地址、核对开机号和占用，
 * 脚本里就不用写死 emulator-NNNN（地址按启动顺序分配，停一台、起一台就会指到别的设备上）。
 * 装 / 卸 / 清数据还是先过 acceptkit gate；这里照样要求新鲜的闸。
 */
function cmdAdb({ pos, opt }) {
  const run = opt.run ? String(opt.run) : die('用法：acceptkit adb --run R -- <adb 参数>');
  const i = process.argv.indexOf('--');
  const args = i > 0 ? process.argv.slice(i + 1) : pos;
  if (!args.length) die('-- 后面要有 adb 参数，例：acceptkit adb --run R -- shell getprop ro.build.version.sdk');
  // 只管子命令之前的全局选项（-s / -t / -e / -d 会改打到哪台）；子命令之后的照原样传（例：logcat -s TAG 是 logcat 的过滤）
  for (const x of args) { if (!x.startsWith('-')) break; if (['-s', '-t', '-e', '-d', '-H', '-P', '-L'].includes(x)) die(`不要在子命令前给 ${x}：打到哪台由 acceptkit 按运行占着的设备现查`); }
  const r = loadResult(run);
  if (!r.device?.key || platformOfUdid(r.device.key) !== 'android') die(`运行 ${run} 没占着 Android 设备：acceptkit device acquire --run ${run}`);
  const [, l] = findLease(loadLeases(), r.device.key);
  if (!l || l.run !== run) die(`${r.device.key} 不在运行 ${run} 名下${l ? `（被 ${l.run} 占着${l.holder ? `，${l.holder}` : ''}）` : '（没人占）'}：acceptkit device acquire --run ${run}`);
  if (!l.session && hostSession()) die(`${r.device.key} 的占用还没绑会话（旧版占的）：acceptkit device acquire --run ${run} 重新占一下（同一运行原样返回，并记到本会话名下）`);
  if (l.session && hostSession() && l.session !== hostSession()) die(`${r.device.key} 被另一个会话占着（运行 ${run}）：在本会话里接手先 acceptkit device acquire --run ${run}`);
  const addr = liveAddress(run, r);
  const joined = args.join(' ');
  if (/^(install|install-multiple|uninstall)\b|\bpm\s+(clear|uninstall|install)\b/.test(joined)) {
    const fresh = (r.gates || []).filter(g => g.verdict === 'pass' && Date.now() - Date.parse(g.at) < 15 * 60e3).pop();
    if (!fresh) die(`装 / 卸 / 清数据先过闸：acceptkit gate --action "<要做什么>" --sim ${r.device.key}（卸载、清数据还要带 --reason）`);
  }
  touchLease(r.device.key, run);
  logDeviceOp({ run, device: r.device.key, address: addr, args: joined, via: 'acceptkit adb' });
  const q = spawnSync(ANDROID.adbBin(), ['-s', addr, ...args], { stdio: 'inherit' });
  process.exitCode = q.status ?? 1;
}
/**
 * acceptkit sidecar：外挂观测（运行时把探针挂进被测进程，不改安装包；目前用 frida）。
 * 只给声明了 sidecar 的用例的运行开（core/sidecar.mjs 的 Q48 / sidecarGate），设备必须是这个运行占着的。
 *   server --run R --binary <frida-server>   Android：adb root、推送并启动 frida-server（只认 userdebug / eng 设备）
 *   start  --run R --id I --script <探针> --seconds N   后台开一次会话，原始输出与元数据落进 evidence/sidecar/
 *   stop   --run R --id I [--now] [--wait S]   收尾：剥颜色码、写会话头（工具版本、pid、脚本指纹、起止、是否中途断开）
 *   status --run R                          列出这个运行的会话
 * 判定由 observe 的 sidecar-log 执行器读落盘结果做，执行者不手抄读数。
 */
function cmdSidecar({ pos, opt }) {
  const sub = pos[0] || 'status';
  const run = opt.run ? String(opt.run) : die('用法：acceptkit sidecar server|start|stop|status --run <运行> …');
  const r = loadResult(run);
  const dir = runDir(run);
  if (sub === 'status') {
    const ss = listSessions(dir);
    if (!ss.length) return console.log(`运行 ${run} 还没有外挂观测会话`);
    for (const m of ss) console.log(`· ${m.id}  ${m.state}  pid=${m.pid}  ${m.started_at} → ${m.ended_at || '（进行中）'}  ${m.state === 'done' ? `attached=${m.attached} detached=${m.detached}` : ''}  ${m.log}`);
    return;
  }
  if (sub === 'stop') {
    const id = String(opt.id || die('stop 要 --id <会话名>'));
    const x = finishSession({ runDir: dir, id, now: !!opt.now, waitMs: Number(opt.wait || 0) * 1000 });
    if (x.error) die(x.error);
    const m = x.meta;
    console.log(`${m.detached || m.script_error ? '⚠️' : '✅'} 会话 ${id} 收尾：attached=${m.attached} detached=${m.detached} exited_cleanly=${m.exited_cleanly}${m.script_error ? ` 脚本报错：${m.script_error}` : ''}\n   日志 ${m.log}（判定用 observe：exec=sidecar-log, params.session=${id}）`);
    return;
  }
  // server / start 要动设备：先核对用例声明与占用
  const c = loadCase(r.case_ref || r.case);
  const gate = sidecarGate(c, allExpects(c));
  if (gate) die(gate);
  const key = r.device?.key || die(`运行 ${run} 还没占设备：acceptkit device acquire --run ${run}`);
  const [, l] = findLease(loadLeases(), key);
  if (!l || l.run !== run) die(`${key} 不在运行 ${run} 名下：acceptkit device acquire --run ${run}`);
  if (l.session && hostSession() && l.session !== hostSession()) die(`${key} 被另一个会话占着（运行 ${run}）：在本会话里接手先 acceptkit device acquire --run ${run}`);
  const plat = platformOfUdid(key);
  const host = hostOfCase(c, plat);
  const app = hostApp(CFG, host, plat);
  const bundle = String(opt.bundle || app.bundle || app.package || die(`宿主 ${host || '?'} 没登记 ${plat} 的包名：传 --bundle`));
  const addr = plat === 'android' ? liveAddress(run, r) : key;
  // 白名单里这台设备声明了 profile.frida_remote（host:port）：frida 走这个 TCP 端点，不走 adb 设备通道
  const fridaRemote = DEVICE_ALLOW.find(a => deviceAliases(key).includes(a.value) || deviceAliases(addr).includes(a.value))?.profile?.frida_remote || null;
  const reach = () => serverReachable(addr, undefined, fridaRemote);
  touchLease(key, run);
  if (sub === 'server') {
    if (plat !== 'android') die('server 只用于 Android（iOS 模拟器直接附加本机进程，不需要 server）');
    const bin = String(opt.binary || die('server 要 --binary <frida-server 可执行文件>（版本要和本机 frida 客户端一致）'));
    if (!existsSync(bin)) die(`没有这个文件：${bin}`);
    const adb = (...a) => spawnSync(ANDROID.adbBin(), ['-s', addr, ...a], { encoding: 'utf8', timeout: 120_000 });
    const type = (adb('shell', 'getprop', 'ro.build.type').stdout || '').trim();
    if (!['userdebug', 'eng'].includes(type)) die(`${key} 的 ro.build.type=${type || '?'}：拿不到 root，起不了 frida-server（换 userdebug / eng 镜像的设备）`);
    logDeviceOp({ run, device: key, address: addr, args: 'root; push frida-server; start', via: 'acceptkit sidecar server' });
    adb('root'); spawnSync(ANDROID.adbBin(), ['-s', addr, 'wait-for-device'], { timeout: 120_000 });
    // 已经在跑、且设备上的文件就是这一份（sha256 一致）：直接复用。在跑的 server 占着文件，再推会失败（Text file busy）
    if (!reach()) {
      const local = createHash('sha256').update(readFileSync(bin)).digest('hex');
      const remote = ((adb('shell', 'sha256sum', '/data/local/tmp/frida-server').stdout || '').trim().split(/\s+/)[0] || '');
      if (remote === local) { console.log(`✅ ${key} 上 frida-server 已在跑，文件与 ${basename(bin)} 一致（sha256 ${local.slice(0, 12)}），复用`); return; }
      die(`${key} 上已有一个 frida-server 在跑，但设备上的文件和 ${basename(bin)} 不一致（${remote.slice(0, 12) || '读不到'} ≠ ${local.slice(0, 12)}）：先停掉它（adb shell pkill frida-server）再起`);
    }
    const push = adb('push', bin, '/data/local/tmp/frida-server');
    if (push.status !== 0) die(`推送失败：${(push.stderr || push.stdout).trim().slice(0, 300)}`);
    adb('shell', 'chmod', '755', '/data/local/tmp/frida-server');
    if (reach()) adb('shell', '/data/local/tmp/frida-server', '-D');
    let err = null; for (let i = 0; i < 10 && (err = reach()); i++) spawnSync('sleep', ['1']);
    if (err) die(`frida-server 起了但连不上：${err}`);
    console.log(`✅ ${key} 上 frida-server 就绪（frida-ps -D ${addr} 能列进程）`);
    return;
  }
  if (sub === 'start') {
    const id = String(opt.id || die('start 要 --id <会话名>（小写字母、数字、连字符）'));
    const script = String(opt.script || die('start 要 --script <探针脚本，相对项目目录>'));
    if (plat === 'android') { const err = reach(); if (err) die(`连不上 ${key} 上的 frida-server（${err}）：先 acceptkit sidecar server --run ${run} --binary <frida-server>`); }
    const target = resolveTarget({ platform: plat, udid: key, address: addr, bundle, adbBin: ANDROID.adbBin(), fridaRemote });
    if (target.error) die(target.error);
    logDeviceOp({ run, device: key, address: addr, args: `sidecar attach pid=${target.pid} script=${script}`, via: 'acceptkit sidecar start' });
    const x = startSession({ runDir: dir, id, script, seconds: opt.seconds || 60, target, platform: plat, device: key, bundle, projectRoot: ROOT });
    if (x.error) die(x.error);
    console.log(`▶ 会话 ${id} 已开：${bundle} pid=${target.pid}，${x.meta.planned_seconds} 秒后自动结束（frida ${x.meta.tool_version}）\n   期间做你的操作；结束后 acceptkit sidecar stop --run ${run} --id ${id}`);
    return;
  }
  die(`sidecar 没有子命令 ${sub}：server / start / stop / status`);
}
/** 动设备的命令记账（全机一本：~/.config/acceptkit/device-ops.jsonl）：没登记的装包被发现时，能查出是哪个会话、哪个运行干的 */
function logDeviceOp(x) {
  try { const f = join(dirname(USER_CONFIG), 'device-ops.jsonl'); mkdirSync(dirname(f), { recursive: true });
    appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), session: hostSession(), project: basename(ROOT), ...x }) + '\n'); } catch { /* 记账失败不挡操作 */ }
}

/** 占用登记 + 绑到 run（claim 与 acquire 共用；调用方先做完各自的检查） */
function writeClaim(ref, run, holder, s, { cur = null, note = '', takeOver = null } = {}) {
  const leases = loadLeases();
  const key = leaseKeyOf(ref);
  // 调用方查过占用之后、这里重新读之前，别的 run 可能刚占走（并行验收）：不是调用方看到的那个占用方就拒绝，不盖掉
  const live = findLease(leases, ref)[1];
  if (live && String(live.run) !== String(run) && String(live.run) !== String(cur?.run) && leaseAgeH(live) <= LEASE_STALE_H)
    die(`${key} 刚被 run=${live.run} 占走：再跑一次 acceptkit device acquire --run ${run}`);
  const away = foreignLease(ref);
  if (away) die(`${key} 正被 ${foreignWords(away)} 占着（since ${away.since}）：换一台，或等它放掉。跨项目不能抢占`);
  const now = new Date().toISOString();
  const platform = platformOfUdid(ref);
  leases[key] = { run, holder, platform, since: cur?.run === run ? cur.since : now, heartbeat: now, note, ...(hostSession() ? { session: hostSession() } : {}),
                   ...(takeOver && cur ? { took_over_from: cur, take_over_reason: takeOver } : {}) };
  for (const alias of deviceAliases(ref)) if (alias !== key && leases[alias]) delete leases[alias];   // 同一台机器不留两条键
  saveLeases(leases);
  logDeviceOp({ run, device: key, args: "(占上)", via: "acceptkit device" });
  if (existsSync(resultPath(run))) {
    const r = loadResult(run);
    r.device = { key, udid: s.address || ref, address: s.address || null, name: s.name || s.avd || null, platform, holder, claimed_at: leases[key].since, profile: s.profile || null,
                 ...bootStamp(key, s.address) };
    r.platform = r.platform || platform;
    // 用例文件不在了就不预填（loadCase 读不到会直接退出进程）；observe 时照样会按同一条规则判
    if (existsSync(casePath(r.case_ref || r.case))) prefillPlatformNa(r.results ||= {}, loadCase(r.case_ref || r.case), r.platform);
    saveResult(run, r);
  }
  return key;
}

// 同一需求的其他运行还占着的机器（没过期的租约）。一个需求同一平台只用一台：见 core/parallel.mjs
const demandIdOf = r => r?.demand?.id || r?.demand || null;
function demandLeases(r, run, plats) {
  const d = demandIdOf(r);
  if (!d) return [];
  return Object.entries(loadLeases()).flatMap(([key, l]) => {
    if (!l || l.run === run || leaseAgeH(l) > LEASE_STALE_H || !plats.includes(l.platform || platformOfUdid(key))) return [];
    let other = null; try { other = existsSync(resultPath(l.run)) ? loadResult(l.run) : null; } catch {}
    return demandIdOf(other) === d ? [{ key, run: l.run, platform: l.platform || platformOfUdid(key) }] : [];
  });
}

// 运行要的平台与宿主，从 run 和用例推出（不用执行者传）
function runDeviceNeeds(r) {
  const c = tryLoadCase(r.case_ref || r.case);   // 用例文件不在了：只按 run 里记的平台
  const decl = normalizePlatforms(c);
  // 用例写 both、run 还没定平台时，按这次为之跑的需求收窄：Android 需求的 run 不许拿 iOS 机。
  // 实例：一个 Android 需求下两条 both 用例的 run 复用了别的会话开着的 iOS 模拟器，run 被记成 ios，
  // 证据却全来自 Android 模拟器 —— 平台标错之后 observe.by.android 永远取不到，断言只能手记。
  const planPlat = (() => { const d = demandIdOf(r); const p = d ? loadPlan(ROOT, d)?.platform : null; return p === 'ios' || p === 'android' ? p : null; })();
  const fromCase = planPlat && decl.includes(planPlat) ? [planPlat] : decl;
  const plats = (r.device?.platform ? [r.device.platform] : r.platform ? [r.platform] : fromCase).filter(p => p === 'ios' || p === 'android');
  const host = {};
  for (const p of plats) { const h = hostFor(p, { c }); if (!h.error) host[p] = h.id; }
  const caseNeed = c?.device_need && typeof c.device_need === 'object' ? Object.fromEntries(Object.entries(c.device_need).map(([k, v]) => [k, String(v)])) : {};
  return { c, decl, plats, host, caseNeed };
}
function deviceCardOf(run, key, s, how, host, notes = []) {
  const app = s.app || {};
  const appId = s.app?.package || s.app?.bundle || (host ? (hostApp(CFG, host, s.platform || platformOfUdid(key)).bundle || hostApp(CFG, host, s.platform || platformOfUdid(key)).package) : '') || '';
  return cardDevice(run, { key, name: s.name || s.avd || null, address: s.address || null, platform: s.platform || platformOfUdid(key), host: host || null,
    profile: s.profile || null, app_id: appId, app, running: s.running || null, how, warnings: notes });
}

/**
 * device acquire：代码选一台并占上，执行者只核对代码看不出的东西（docs/002-protocol.md 第五节「选设备」）。
 * 复用档直接占；启动档先启动再占；都不行不占任何设备，出 attention 卡片等人加设备。
 */
function cmdDeviceAcquire({ opt }) {
  applyDevicePref();
  const refuse = die;
  const out = card => { if (!JSON_MODE) console.log(formatCards(`运行 ${card.run}`, [card]).split('\n').slice(1).join('\n')); return card; };
  const run = opt.run ? String(opt.run) : refuse('用法：acceptkit device acquire --run R [--need k=v …] [--holder H] [--json]');
  if (!existsSync(resultPath(run))) refuse(`没有运行 ${run}：先 acceptkit run <用例> --demand <D>`);
  const r = loadResult(run);
  const { decl, plats, host, caseNeed } = runDeviceNeeds(r);
  if (!plats.length) refuse(decl.includes('web') ? `运行 ${run} 是 web 用例，不占设备：直接 acceptkit shot ${run} --web` : `运行 ${run} 的用例没声明 ios / android 平台，选不了设备：给用例写 platform`);
  const need = { ...caseNeed, ...parseNeed(opt.need) };
  // --need host=<宿主>：按宿主挑机器（和用例的 host 同一道筛），不是设备能力 —— 当能力传下去只会「读不到」被忽略
  if (need.host) { const hostIds = Object.keys(CFG.hosts || {}); if (hostIds.length && !hostIds.includes(need.host)) refuse(`没有登记宿主 ${need.host}（已登记：${hostIds.join(' / ')}）`); for (const p of plats) host[p] = need.host; delete need.host; }
  const holder = opt.holder ? String(opt.holder) : (r.session || `run ${run}`);
  const exclude = new Map((r.device_rejects || []).map(x => [x.key, x.why]));

  // 已经绑了一台：一次 run 只打一台，只看它本身；还占着、开着就原样返回
  const bound = r.device?.key || r.device?.udid || null;
  if (bound) {
    const [, l] = findLease(loadLeases(), bound);
    const s = stateOf(bound);
    if (l && l.run === run && s.connected && s.state === '已开机') {
      // 已占的这台也要过这次的要求：以前直接原样返回，--need host=… 被静默忽略，执行者在不对的宿主上接着跑
      const p0 = s.platform || plats[0], want = host[p0], hs = deviceHosts(s.profile);
      const fit = ANDROID.profileMeets(s.profile, need);
      const unmet = [...(want && hs.length && !hs.includes(want) ? [`装的宿主是 ${hs.join('/')}，这次要 ${want}`] : []), ...(fit.ok === false ? [`能力不满足：${fit.unmet.join('、')}`] : [])];
      if (unmet.length) refuse(`运行 ${run} 占着的 ${leaseKeyOf(bound)} 不满足这次的要求：${unmet.join('；')}。\n   换机：acceptkit device reject ${leaseKeyOf(bound)} --run ${run} --why "<为什么不行>"（放掉它、这个运行不再选它），再 device acquire --run ${run}`);
      touchLease(bound, run); restamp(run, bound); return out(deviceCardOf(run, leaseKeyOf(bound), s, '已经占着', want));
    }
  }
  // 一个需求同一平台只用一台：同需求别的运行占着一台，就接过来用；要第二台得 --parallel 给理由，核对过才另选
  if (bound && opt.parallel) refuse(`运行 ${run} 已经绑定 ${bound}，一次 run 只打一台。要双跑：另开一个运行（acceptkit run ${r.case} --demand ${demandIdOf(r)}），在那个运行上 acquire --parallel`);
  // 绑过的运行回来接着做：它那台被同需求的下一轮接走了，照样接回来（ours 里的运行不算「别人占着」）
  const sameDemand = demandLeases(r, run, bound ? [platformOfUdid(bound)] : plats);
  const ours = new Set(sameDemand.map(m => m.run));
  const mine = bound ? [] : sameDemand;
  let parallel = null, takeOver = null;
  if (bound) { const hit = sameDemand.find(m => m.key === leaseKeyOf(bound)); if (hit) takeOver = `同一需求 ${demandIdOf(r)} 只用一台：从 run ${hit.run} 接回来`; }
  if (mine.length) {
    const cur = mine[0];
    const fit = pickDevice({ platform: [cur.platform], need, run, exclude, host, only: cur.key, ours });
    const unfit = fit.chosen ? [] : (fit.cands[0]?.reasons.length ? fit.cands[0].reasons : ['这台现在用不了']);
    if (opt.parallel) {
      const c0 = tryLoadCase(r.case_ref || r.case);
      const j = judgeParallel({ kind: String(opt.parallel), why: opt.why, approvedBy: opt['approved-by'], quote: opt.quote,
        current: { ...cur, unfit }, caseDecl: c0?.parallel_devices || null });
      if (!j.ok) refuse(j.why.join('\n'));
      parallel = j.record;
      for (const m of mine) exclude.set(m.key, `同一需求已在用（run ${m.run}），本 run 按理由 ${j.record.kind} 另选一台`);
    } else {
      if (unfit.length) refuse(`需求 ${demandIdOf(r)} 已经在 ${cur.key} 上跑（run ${cur.run}），这一轮用不了它：${unfit.join('；')}。\n`
        + `   一个需求同一平台只用一台。确实要第二台：acceptkit device acquire --run ${run} --parallel capability --why "<为什么>"（工具会核对那台确实不满足）`);
      takeOver = `同一需求 ${demandIdOf(r)} 只用一台：从 run ${cur.run} 接过来`;
    }
  }
  const picked = parallel || !mine.length
    ? pickDevice({ platform: bound ? [platformOfUdid(bound)] : plats, need, run, exclude, host, only: bound ? leaseKeyOf(bound) : null, ours })
    : pickDevice({ platform: [mine[0].platform], need, run, exclude, host, only: mine[0].key, ours });
  const { cands, chosen, decision } = picked;
  if (bound && decision === 'create')
    refuse(`运行 ${run} 绑定的 ${bound} 现在不能用（${cands[0]?.reasons.join('；') || '找不到这台'}）。一次 run 只打一台：它确实不对就 acceptkit device reject ${bound} --run ${run} --why "…"（已经在它上面留了证据的，要重开一个 run）`);
  const rec = pickRecord(plats, need, picked, { via: 'acquire', ...(parallel ? { parallel } : {}), ...(takeOver ? { took_over: takeOver } : {}) });
  const save = () => { const rr = loadResult(run); (rr.device_picks ||= []).push(rec); saveResult(run, rr); };

  if (decision === 'create') {
    const wantHost = plats.map(p => host[p]).filter(Boolean);
    const detail = cands.length ? cands.map(c => `${c.key}：${c.reasons.join('；')}`) : ['白名单里没有这个平台的设备，也没有连着的'];
    // 有一台只是在等别的 run 放手：不问人，记下等什么，next 照旧出 device_needed 让执行者过会儿再 acquire
    const wait = cands.filter(c => c.waiting);
    if (wait.length) {
      rec.how = `现在没有能用的，但 ${wait.map(c => `${c.key}（${c.reasons.join('；')}）`).join('、')} 只是暂时用不了：`
        + `等占着的 run 放出来，acceptkit wait 会替这个运行接着 acquire`;
      rec.waiting = wait.map(c => c.key);
      save();
      return out(cardDeviceWait(run, rec.waiting, rec.how));
    }
    rec.ask = `运行 ${run} 要一台 ${plats.join(' 或 ')} 设备${Object.keys(need).length ? `（要求 ${fmtNeed(need)}）` : ''}${wantHost.length ? `，装着 ${wantHost.join('/')}` : ''}，现有的都不能用${cands.length ? `（${cands.length} 台，原因见下）` : ''}。`
      + `要新建一台这样的设备并加进白名单，还是告诉我可以放行哪一台？`
      // 新增设备时用户自己那边要做的事（代理规则、证书……）因人因机器而异：只读用户自己的配置，工具不内置任何一家的做法
      + (readUserConfig().prefs?.devices?.new_device ? `（新增设备的话，你说过还要：${readUserConfig().prefs.devices.new_device}）` : '');
    rec.ask_detail = detail;
    save();
    return out(cardDeviceAttention(run, rec.ask, detail));
  }

  let s = chosen.state, how = '复用';
  if (decision === 'boot') {
    const b = bootDevice(chosen.ref);
    if (!b.ok) { rec.how = b.how; save(); return out(cardDeviceNeeded(run, b.how)); }
    _aliasCache.clear();   // 刚起来的 Android 模拟器有了新地址
    s = stateOf(chosen.ref); how = '刚启动';
    if (!(s.connected && s.state === '已开机')) { rec.how = `启动后状态是 ${s.state || '读不到'}`; save(); return out(cardDeviceNeeded(run, `${chosen.key} 启动后状态是 ${s.state || '读不到'}：等它开机完成再 acceptkit device acquire --run ${run}`)); }
  }
  // 占之前再看一眼租约：选和占之间可能被别的 run 抢了
  const [, cur] = findLease(loadLeases(), chosen.ref);
  if (cur && cur.run !== run && leaseAgeH(cur) <= LEASE_STALE_H && !ours.has(cur.run)) refuse(`${chosen.key} 刚被 run=${cur.run} 占走：再跑一次 acceptkit device acquire --run ${run}`);
  save();
  if (parallel) { const rr = loadResult(run); (rr.parallel_devices ||= []).push(parallel); saveResult(run, rr); }
  const notes = [...chosen.notes];
  if (!cur && s.running) notes.push(`没有占用登记但被测 app 在跑（${s.running}）：可能有人没登记就在用，确认后再动它`);
  if (takeOver) notes.push(`${takeOver}。那一轮要接着做时，回去 acquire 会再接回来`);
  if (parallel) notes.push(`第二台：理由 ${parallel.kind}（${parallel.why}），需求原来那台是 ${parallel.with}`);
  const key = writeClaim(chosen.ref, run, holder, s, { cur, takeOver: cur && ours.has(cur.run) ? takeOver : null });
  // 跨会话/跨运行污染提醒：如果这台设备最近被其他会话/运行动过，占上时立刻标出来，避免盲信旧环境
  const contam = deviceContamination({ run, device: { key, udid: s.address || chosen.ref, address: s.address || null, name: s.name || s.avd || null } }, { runId: run, projectName: basename(ROOT), session: hostSession() });
  if (contam.length) notes.push(`⚠️ 该设备最近被外部操作动过（${formatContamination(contam.at(-1))}）：请先 acceptkit pre ${run} --check 或核对全部基线环境`);
  return out(deviceCardOf(run, key, s, how, host[chosen.platform], notes));
}

/**
 * device reject：执行者核对后否决这台（账号不对、页面不能测……）。记进 run，释放本 run 的占用，再选下一台。
 * 已经在这台上留了证据的不许换：一轮验收的证据只能来自一台机器。
 */
function cmdDeviceReject({ pos, opt }) {
  const refuse = die;
  const ref = pos[1] || refuse('用法：acceptkit device reject <设备> --run R --why "<哪里不对>" [--json]');
  const run = opt.run ? String(opt.run) : refuse('reject 必须带 --run（否决记在哪次验收名下）');
  const why = typeof opt.why === 'string' && opt.why.trim() ? opt.why.trim() : refuse('reject 必须带 --why "<哪里不对>"：工具看不出来，下一台选不选得对就靠这句');
  if (!existsSync(resultPath(run))) refuse(`没有运行 ${run}：先 acceptkit run <用例> --demand <D>`);
  const key = leaseKeyOf(ref);
  const r = loadResult(run);
  const bound = r.device?.key || r.device?.udid || null;
  const mine = bound && leaseKeyOf(bound) === key;
  if (mine) {
    const used = [...Object.values(r.results || {}), ...Object.values(r.steps || {})].some(x => (x.evidence || []).length);
    if (used) refuse(`运行 ${run} 已经在 ${key} 上留了证据，换机会让一轮的证据来自两台：重开一个 run（acceptkit run ${r.case} --demand ${r.demand?.id || r.demand}）再 acquire`);
  }
  (r.device_rejects ||= []).push({ key, at: new Date().toISOString(), why });
  if (mine) delete r.device;
  saveResult(run, r);
  const leases = loadLeases();
  const [lkey, cur] = findLease(leases, ref);
  if (cur && cur.run === run) { delete leases[lkey]; saveLeases(leases); }
  if (!JSON_MODE) console.log(`✖️  ${key} 已从运行 ${run} 否决：${why}${cur?.run === run ? '（占用已释放）' : ''}。再选一台：`);
  return cmdDeviceAcquire({ opt });
}

// 回收空闲设备：开着却没人在用的机器吃掉内存（大配置模拟器一台 12G），用户看到一屏「不动的设备」。
// 靠执行者记得 release --shutdown 不可靠：运行停在半路（等人、会话断了）就一直占着，出完报告只放不关。
// 规则只看台账和运行记录：占着的看续期时间，没人占的看 acceptkit 最后一次碰它；都超过空闲阈值才动。
// 关机不丢数据（模拟器的登录态、装好的包都还在），下一轮 acquire 会重新起同一台。
// 不动：白名单条目写了 keep_on 的、不在白名单的（不是验收机）、acceptkit 从没用过的（可能是用户自己开的）。
const SWEEP_IDLE_MIN = 60;
function deviceLastTouch() {
  const runsDir = join(ROOT, 'runs');
  const last = new Map();
  const bump = (k, t) => { if (k && t && !(last.get(k) >= t)) last.set(k, t); };
  for (const x of existsSync(runsDir) ? readdirSync(runsDir) : []) {
    const p = resultPath(x);
    let r; try { r = JSON.parse(readFileSync(p, 'utf8')); } catch { continue; }   // 坏的 / 老的运行跳过，不挡回收
    for (const pk of r.device_picks || []) bump(pk.chosen, Date.parse(pk.at));
    if (r.device?.key) bump(r.device.key, statSync(p).mtimeMs);
  }
  return last;
}
function cmdDeviceSweep({ opt }) {
  const idleMin = Number(readUserConfig().prefs?.devices?.idle_minutes) || SWEEP_IDLE_MIN;
  const dry = !!opt['dry-run'];
  const leases = loadLeases();
  const touched = deviceLastTouch();
  const used = recentDeviceUse();
  const now = Date.now();
  const out = [];
  for (const a of DEVICE_ALLOW) {
    const s = stateOf(a.value);
    if (!(s.connected && s.state === '已开机')) continue;
    const id = s.identity || a.value;
    const [lkey, l] = findLease(leases, a.value);
    const row = { device: id, name: s.name || s.avd || null };
    if (a.keep_on) { out.push({ ...row, action: 'keep', why: '白名单写了 keep_on：常开' }); continue; }
    const away = l ? null : foreignLease(a.value);
    if (away) { out.push({ ...row, action: 'keep', why: `${foreignWords(away)} 占着` }); continue; }
    const u = used.get(leaseKeyOf(a.value)) || {};
    const lastOp = Math.max(u.mine?.t || 0, u.other?.t || 0);
    if (lastOp && (now - lastOp) / 60e3 < idleMin) { const w = (u.other?.t || 0) >= (u.mine?.t || 0) ? u.other : u.mine;
      out.push({ ...row, action: 'keep', why: `设备操作账本里会话 ${String(w.session || '?').slice(0, 8)}${w.project ? `（${w.project}）` : ''} ${Math.round((now - lastOp) / 60e3)} 分钟前还动过` }); continue; }
    if (l) {
      // 续期只在设备操作时发生，观测 / 记录这类只写运行记录的动作不续期：两者取较新的，别把正在干活的运行的机器关掉
      let wrote = 0; try { wrote = statSync(resultPath(l.run)).mtimeMs; } catch { /* 运行没了就只看续期 */ }
      const idle = (now - Math.max(Date.parse(l.heartbeat || l.since), wrote)) / 60e3;
      if (idle < idleMin) { out.push({ ...row, action: 'keep', why: `run=${l.run} 在用（${Math.round(idle)} 分钟前还动过）` }); continue; }
      const why = `run=${l.run} 占着，${Math.round(idle)} 分钟没动`;
      if (!dry) {
        const cur = loadLeases(); delete cur[lkey]; saveLeases(cur);
        if (existsSync(resultPath(l.run))) { const r = loadResult(l.run); (r.device_reclaims ||= []).push({ device: lkey, at: new Date().toISOString(), idle_min: Math.round(idle), by: 'sweep' }); saveResult(l.run, r); }
      }
      out.push({ ...row, action: 'reclaim', why, run: l.run, ...(dry ? {} : { shutdown: shutdownDevice(lkey, a.value).replace(/^，/, '') }) });
      continue;
    }
    const t = touched.get(leaseKeyOf(a.value)) ?? deviceAliases(a.value).map(k => touched.get(k)).find(Boolean);
    if (!t) { out.push({ ...row, action: 'keep', why: 'acceptkit 没用过它，可能是用户自己开的' }); continue; }
    const idle = (now - t) / 60e3;
    if (idle < idleMin) { out.push({ ...row, action: 'keep', why: `没人占，${Math.round(idle)} 分钟前刚用过` }); continue; }
    out.push({ ...row, action: 'stop', why: `没人占，${Math.round(idle)} 分钟没碰`, ...(dry ? {} : { shutdown: shutdownDevice(lkey, a.value).replace(/^，/, '') }) });
  }
  if (!dry && out.some(x => x.action !== 'keep')) applyDevicePref();
  const ret = { idle_minutes: idleMin, dry_run: dry, devices: out };
  if (JSON_MODE) return ret;   // --json 由统一出口打印
  console.log(`空闲回收（阈值 ${idleMin} 分钟${dry ? '，只看不动' : ''}）`);
  if (!out.length) console.log('  没有开着的白名单设备');
  const verb = { keep: '留着', reclaim: dry ? '会放掉并关机' : '已放掉', stop: dry ? '会关机' : '已关' };
  for (const x of out) console.log(`  ${x.action === 'keep' ? '·' : '⏹'} ${x.device}${x.name ? ' ' + x.name : ''}：${verb[x.action]} —— ${x.why}${x.shutdown ? '，' + x.shutdown : ''}`);
  return ret;
}

/**
 * 给设备起个看得懂的名字（窗口标题就是它）。iOS 开着也能改，切到 Simulator 时标题刷新；
 * Android 的标题是 AVD 名，只能关机时改，改完把所有登记项目白名单里的 avd:<旧名> 一起换掉（不然白名单指着一台不存在的机器）
 */
function cmdDeviceRename({ pos, opt }) {
  const ref = pos[1] || die('用法：acceptkit device rename <设备（UDID 或 avd:名字）> --to <新名字>');
  const to = String(opt.to || die('缺 --to <新名字>')).trim();
  if (to.includes(' ▸ ')) die('名字里不能带「 ▸ 」：那是 acceptkit 标「正被哪个需求占着」用的');
  const leases = loadLeases();
  if (platformOfUdid(ref) === 'ios') {
    const [, l] = findLease(leases, ref);
    const name = nameFor(to, l ? leaseDemand(l.run) : null);
    const r = spawnSync('xcrun', ['simctl', 'rename', ref, name], { encoding: 'utf8', timeout: 15_000 });
    if (r.status !== 0) die(`改不了：${(r.stderr || '').trim() || '没有这台模拟器'}`);
    const ret = { device: ref, name, note: '窗口标题在下次切到 Simulator 时刷新' };
    if (!JSON_MODE) console.log(`✓ ${ref} → 「${name}」（${ret.note}）`);
    return ret;
  }
  const m = /^avd:(.+)$/.exec(ref) || die('Android 用 avd:<AVD 名> 指定（真机的名字改不了）');
  const from = m[1];
  if (!AVD_NAME.test(to)) die('AVD 名只能用英文字母、数字和 . _ -（模拟器的限制）');
  if (ANDROID.available() && ANDROID.addressOf(ref)) die(`${from} 正开着：AVD 只能关机时改名。等它空闲被回收，或用完后再改`);
  const roots = [...new Set([ROOT, ...(readUserConfig().projects || [])])];
  for (const r of roots) { let ls; try { ls = dbLoadLeases(r); } catch { continue; } if (ls[ref]) die(`${ref} 还被 ${basename(r)} 项目的运行 ${ls[ref].run} 占着：先放掉再改`); }
  let res; try { res = renameAvd(from, to); } catch (e) { die(e.message); }
  const updated = [];
  for (const r of roots) {
    const f = join(r, 'acceptkit.project.json'); let cfg; try { cfg = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; }
    let hit = 0; for (const a of cfg.gate?.allow || []) if (a.value === ref) { a.value = `avd:${to}`; hit++; }
    if (hit) { writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n'); updated.push(basename(r)); }
  }
  applyDevicePref();
  const ret = { device: `avd:${to}`, from: ref, dir: res.dir, whitelists: updated };
  if (!JSON_MODE) console.log(`✓ ${ref} → avd:${to}（AVD 目录没动：${res.dir}）${updated.length ? `；已改白名单：${updated.join('、')}` : ''}。下次开机窗口标题就是新名字`);
  return ret;
}

function cmdDevice({ pos, opt }) {
  const sub = pos[0] || 'status';
  if (sub === 'sweep') return cmdDeviceSweep({ opt });
  if (sub === 'rename') return cmdDeviceRename({ pos, opt });
  if (sub === 'verify') return cmdDeviceVerify({ opt });
  if (sub === 'pick') return cmdDevicePick({ opt });
  if (sub === 'acquire') return cmdDeviceAcquire({ opt });
  if (sub === 'reject') return cmdDeviceReject({ pos, opt });
  const leases = loadLeases();
  if (sub === 'status') {
    // 白名单 ∪ 实际连接：只遍历白名单，看不见「现实里多出来的那台」；只看现实，看不见「该有却没起的那台」。
    const refs = [];
    for (const a of DEVICE_ALLOW) refs.push({ ref: a.value, allowed: true, note: a.note || '' });
    for (const d of (ANDROID.available() ? ANDROID.listDevices() : [])) {
      const id = ANDROID.identityOf(d.serial) || d.serial;
      if (!refs.some(r => deviceAliases(r.ref).includes(id) || deviceAliases(r.ref).includes(d.serial))) refs.push({ ref: id, allowed: false, note: '' });
    }
    const avds = ANDROID.available() ? ANDROID.listAvds() : [];
    console.log(`机器状态（白名单 ∪ 实际连接）—— 占用 ${LEASE_STALE_H}h 没续期视为过期`);
    for (const { ref, allowed, note } of refs) {
      const s = stateOf(ref);
      const [lkey, l] = findLease(leases, ref);
      const id = s.identity || ref;
      console.log(`\n■ ${id}${s.name ? ' ' + s.name : ''} [${s.state || s.platform}]${s.address && s.address !== id ? `  地址 ${s.address}` : ''}${allowed ? '' : '  ⚠️ 不在白名单（不可操作）'}`);
      if (note) console.log(`   白名单：${note}`);
      if (fmtProfile(s.profile)) console.log(`   能力：${fmtProfile(s.profile)}`);
      // 地址形式的白名单条目会漂（docs/constraints.md 22a）：把它当前指向谁打出来，和备注里的名字不符时喊出来。
      if (allowed && isAndroidEmu(ref)) {
        if (s.avd) console.log(`   ⚠️ 白名单写的是地址（${ref}），端口按启动顺序分配会漂 —— 建议改成身份 ${id}`);
        else console.log(`   ⚠️ 白名单写的是地址（${ref}）且这个号当前没连上 —— 连它指向哪一台都不知道，应该改成身份（avd:<AVD名>）`);
        // 备注里提到的 AVD 名取**最长匹配**：名字之间常有前缀包含关系（甲 与 甲_acc），
        // 取第一个匹配会把 甲_acc 误读成 甲，于是喊错位的时候还喊错了名字。
        const named = avds.filter(n => note.includes(n)).sort((a, b) => b.length - a.length)[0];
        if (named && s.avd && named !== s.avd) console.log(`   ⛔ 错位：备注说这台是 ${named}，而 ${ref} 当前指向 ${s.avd} —— 按这条白名单放行就会打在另一台机器上`);
      }
      if (s.app?.mtime) console.log(`   已装包：Info.plist ${s.app.mtime}（对照各构建产物时间可知是谁的构建）`);
      if (s.uptime_sec != null) console.log(`   已开机 ${fmtAge(s.uptime_sec)}`);
      if (s.running) console.log(`   被测 app 在跑：${s.running}`);
      console.log(l ? `   占用：run=${l.run} · ${l.holder} · since ${l.since}${leaseAgeH(l) > LEASE_STALE_H ? ' ⚠️ 已过期（只解除阻挡，不等于可以直接抢）' : ''}${l.note ? ' · ' + l.note : ''}${lkey !== id ? `\n   ⚠️ 这条租约的键是 ${lkey}（地址，会漂）：release 后重新 claim 可换成身份 ${id}` : ''}`
                    : (fl => fl ? `   占用：${foreignWords(fl)} · since ${fl.since}（别的项目登记的，本项目不能用）`
                      : `   占用：无登记${s.running ? '  ⚠️ 但被测 app 在跑 —— 可能有人没登记就在用，先问' : ''}`)(foreignLease(ref)));
      if (!s.connected && s.state === '未启动') console.log(`   （白名单内但没启动：需要时启动它，不要新建）`);
    }
    return;
  }
  const ref = pos[1] || die(`用法：acceptkit device ${sub} <设备身份或地址> ...`);
  if (!isAllowedDevice(ref)) die(`${ref} 不在白名单（gate.allow 里 kind=device 的条目）`);
  const key = leaseKeyOf(ref);
  if (sub === 'claim') {
    const run = opt.run ? String(opt.run) : die('claim 必须带 --run（占用记在哪次验收名下）');
    const holder = opt.holder ? String(opt.holder) : die('claim 必须带 --holder "<谁在用：迭代 / worktree>"');
    const cur = findLease(leases, ref)[1];
    if (cur && cur.run !== run && leaseAgeH(cur) <= LEASE_STALE_H && !opt['take-over'])
      die(`${key} 正被占用：run=${cur.run} · ${cur.holder} · since ${cur.since}\n   换一台（acceptkit device pick / device status），或与占用方确认后 --take-over "<理由>"`);
    const s = stateOf(ref);
    if (!cur && s.running) console.error(`⚠️  这台没有占用登记，但被测 app 在跑（${s.running}）—— 可能有人没登记就在用，确认后再动它`);
    if (s.connected === false) console.error(`⚠️  ${key} 当前没连上（${s.state}）—— 占用先记下；机器起来后 status 会把地址解析到这个身份`);
    const platform = platformOfUdid(ref);
    if (existsSync(resultPath(run))) {
      // 机器的平台必须与用例声明一致；多平台用例由这里定下本轮跑在哪端
      const rr = loadResult(run); const cc = tryLoadCase(rr.case_ref || rr.case);
      const ccPlat = normalizePlatforms(cc);
      if (ccPlat.length && !ccPlat.includes(platform))
        die(`用例 ${cc.case} 声明适用 ${ccPlat.join('/')}，而 ${key} 是 ${platform} 机器 —— 换一台，或给用例打上 ${platform} 标签`);
      // 一次 run 只绑一台（docs/constraints.md 22b）：已经绑了另一台就必须先 release，不能悄悄换机。
      const bound = rr.device?.key || rr.device?.udid;
      const other = demandLeases(rr, run, [platform]).find(m => m.key !== key);
      if (other) die(`需求 ${demandIdOf(rr)} 已经在 ${other.key} 上跑（run ${other.run}）。一个需求同一平台只用一台：`
        + `用 acceptkit device acquire --run ${run} 接过那台；确实要第二台：device acquire --run ${run} --parallel <理由类型> --why "…"`);
      if (bound && leaseKeyOf(bound) !== key)
        die(`run=${run} 已经绑定 ${bound} —— 一轮验收只能打在一台机器上（证据出处必须单一）。\n   要换机：acceptkit device release ${bound} --run ${run}，并把换机理由写进 run`);
    }
    writeClaim(ref, run, holder, s, { cur, note: opt.note ? String(opt.note) : '', takeOver: opt['take-over'] ? String(opt['take-over']) : null });
    console.log(`🔒 ${key}${s.name ? ' ' + s.name : ''}${s.address && s.address !== key ? `（地址 ${s.address}）` : ''} 已由 run=${run}（${holder}）占用`);
    return;
  }
  if (sub === 'release') {
    const [lkey, cur] = findLease(leases, ref);
    if (!cur) { console.log(`${lkey} 本来就没有占用登记`); return; }
    if (cur.run !== String(opt.run || '')) die(`${lkey} 的占用方是 run=${cur.run} —— 带 --run ${cur.run} 才能释放，不能替别人释放`);
    delete leases[lkey]; saveLeases(leases);
    // --shutdown：用完顺手关掉（宿主钩子不许执行者自己 emu kill / simctl shutdown，关机也只走这里；只有占着它的 run 能关）
    const off = opt.shutdown ? shutdownDevice(lkey, ref) : '';
    applyDevicePref();   // 模拟器关掉时会把窗口位置写回去：放掉之后重写偏好
    console.log(`🔓 ${lkey} 已释放（原占用 run=${cur.run}）${off}`);
    return;
  }
  // stop：acceptkit 自己启动、现在没人占着的机器，用完关掉（钩子不许执行者直接关机；占着的走 release --shutdown）。
  // 不是 acceptkit 启动的不关：可能是用户自己开着的
  if (sub === 'stop') {
    const [lkey, cur] = findLease(leases, ref);
    if (cur && leaseAgeH(cur) <= LEASE_STALE_H) die(`${lkey} 正被 run=${cur.run} 占着：由它 acceptkit device release ${lkey} --run ${cur.run} --shutdown`);
    const runsDir = join(ROOT, 'runs');
    const bootedBy = (existsSync(runsDir) ? readdirSync(runsDir) : []).find(x => {
      // 只读选设备记录；读不了的运行（老目录没有 result.json、坏 JSON）跳过 —— loadResult 读不到会直接退出进程，不能用
      try { return existsSync(resultPath(x)) && (JSON.parse(readFileSync(resultPath(x), 'utf8')).device_picks || []).some(p => p.decision === 'boot' && p.chosen === lkey); } catch { return false; }
    });
    // 不是 acceptkit 起的：可能是用户自己开着的，也可能是执行者的构建工具顺手起的（xcodebuild test 实测）。
    // 后者由执行者登记怎么起起来的、工具记账后关；不登记不关。以前只能请用户用「!」代跑 simctl shutdown，绕过了钩子和台账
    const why = typeof opt.why === 'string' ? opt.why.trim() : '';
    if (!bootedBy && why.length < 10) die(`${lkey} 不是 acceptkit 启动的（运行记录里没有启动它的选择）。是你的构建 / 测试工具起的：acceptkit device stop ${lkey} --why "<哪条命令起的、上面动了什么>"（记进设备账本）；是用户自己开的：不关`);
    if (cur) { delete leases[lkey]; saveLeases(leases); }
    const off = shutdownDevice(lkey, ref);
    applyDevicePref();
    if (!bootedBy) { try { const f = join(dirname(USER_CONFIG), 'device-ops.jsonl'); mkdirSync(dirname(f), { recursive: true }); appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), via: 'device stop', devices: [lkey], why }) + '\n'); } catch {} }
    console.log(`⏹  ${lkey}（${bootedBy ? `run ${bootedBy} 选设备时启动的` : `不是 acceptkit 起的：${why}`}，现在没人占着）${off}`);
    return;
  }
  die('子命令：status | sweep [--dry-run] | stop <身份> | acquire --run R [--need k=v] | reject <身份> --run R --why ".." | pick --platform P [--need k=v] [--run R] | claim <身份> --run R --holder H [--note ..] [--take-over "<理由>"] | release <身份> --run R [--shutdown]');
}


// ---- 每轮验收必须有有效的 App 操作截图 ----
// 「run 目录里有没有 png」这种存在性检查挡不住两类无效截图：文字渲染出来的卡片，以及画面被遮蔽层挡着的截图
// （登录页、系统权限弹窗、隐私协议页、Loading 蒙层）。所以 shot 由工具代劳：
// ① 截图前先查遮蔽层，挡着就拒绝并告诉你怎么关；② 截完写 sidecar 记下被测物（设备/包/pid/时刻/前台画面）；
// ③ 只有经本命令产出的图才算过程证据。
// 通用遮蔽层在这里；项目特有的遮蔽层（自家的调试弹窗、登录墙）由 pack.obscurers 追加。
const OBSCURING = [
  { name: '系统权限弹窗', any: ['允许', 'Allow', '不允许', "Don't Allow"],
    how: '点掉它，并在 note 里写清选了哪个' },
  { name: '隐私协议/同意页', any: ['同意并继续', '隐私政策', 'Agree and continue'],
    how: '按用例要求点「同意」或「暂不」，别让它停在这一页' },
  { name: '全屏 Loading 蒙层', any: ['正在加载', 'Loading…'],
    how: '等它消失再截；一直不消失就是个 finding，单独记一条' },
  // 实测：Android 的无响应对话框盖在 app 上时，聚焦窗口仍报被测包的 Activity，只有画面上的字露馅
  { name: '应用无响应 / 崩溃对话框', any: ["isn't responding", '没有响应', '无响应', 'has stopped', 'keeps stopping', '已停止运行'],
    how: '点「Wait / 等待」让它缓过来；反复出现就是 app 卡死，查 logcat 记成执行阻塞，别拿这张图当证据' },
  ...(PACK.obscurers || []),
];

// UI 层级：节点、可见性判定、文本、页面标题。项目的 pack.uiHierarchy 能解析驱动工具的完整产物（含 frame / 隐藏）；
// 没有时退到 #driver 设置的 ui-tree 动作，输出按行当文本节点 —— 看不到可见性，命中即算遮蔽（宁可多拦，不放过）。
function fetchHierarchy(port) {
  if (PACK.uiHierarchy) return PACK.uiHierarchy(port, HELPERS);
  const r = HELPERS.drive('ui-tree', { port });
  if (!r.cmdLine || r.error) return { unknown: true, reason: `拿不到 UI 层级：${r.error}` };
  const nodes = r.stdout.split('\n').map(t => t.trim()).filter(Boolean).map(text => ({ text }));
  return { nodes, visible: () => true, textOf: n => n.text, pageTitle: '', SW: null, SH: null };
}

function detectObscuring(port) {
  // 判「画面被挡住」不能只匹配文本 —— UI 层级里同时存在**隐藏的/离屏的**视图
  // （例：app 明明在首页，层级里照样搜得到登录页上的按钮文字，
  //  但它的 frame 已滑出可视区）。所以逐节点判三件事：文本命中 + 未隐藏 + frame 与屏幕有实际交叠。
  const h = fetchHierarchy(port);
  if (h.unknown) return { ok: false, unknown: true, reason: h.reason };
  const hits = [];
  for (const n of h.nodes) {
    const txt = h.textOf(n);
    if (!txt) continue;
    for (const o of OBSCURING)
      if (o.any.some(s => txt.includes(s)) && h.visible(n) && !hits.find(x => x.name === o.name))
        hits.push({ ...o, matched_text: txt.slice(0, 60), frame: n.frame || n.attributes?.Frame });
  }
  // texts：可见节点的字，给事中检测核对 shows；写 sidecar 前摘掉，只留摘录
  const texts = h.nodes.filter(n => h.visible(n)).map(n => h.textOf(n)).filter(Boolean);
  const base = { scanned_nodes: h.nodes.length, page_title: h.pageTitle, screen: { w: h.SW, h: h.SH }, texts };
  return hits.length ? { ok: false, hits, ...base } : { ok: true, ...base };
}

/**
 * Android 分支的遮蔽层检查，分两层：先读 dumpsys 的当前聚焦窗口，再读画面上的字（androidScreen，限时的 uiautomator dump）。
 *
 * 判据是硬的：**聚焦窗口必须属于被测包**。不属于 = 这张图拍的不是被测 app 的画面，
 * 无论它看起来多正常。权限弹窗/系统对话框/别的 app 都会在这里显形。
 */
function detectObscuringAndroid(adb, pkg) {
  const r = detectFocusAndroid(adb, pkg);
  if (r.unknown) return r;
  // 聚焦窗口属于被测包，只说明没被别的 app 盖住；app 自己画的登录页 / 协议页 / 弹窗还得看画面上的字。
  // 聚焦窗口已经不对时也读一次：拒绝信息要给出画面上能点的按钮和坐标，执行者才知道怎么关。
  const screen = androidScreen(adb);
  if (screen.unknown) return r.ok ? { ...r, screen_check: screen.reason } : r;
  const hits = dropSplashIfPageIsUp([...(r.hits || [])], screen.nodes, pkg);
  // dump 只给当前活动窗口；里面出现别的包（系统对话框是 package="android"）就是有东西盖在 app 上
  const foreign = [...new Set(screen.nodes.map(n => n.pkg).filter(p => p && p !== pkg && p !== 'com.android.systemui'))];
  if (foreign.length) hits.push({ name: `画面上盖着不属于被测 app 的窗口（${foreign.join(', ')}）`, how: `系统对话框就点掉或按返回键；是桌面或别的 app，就把被测 app 拉回前台：${adb} shell monkey -p ${pkg} -c android.intent.category.LAUNCHER 1` });
  for (const n of screen.nodes) for (const o of OBSCURING)
    if (o.any.some(t => n.text.includes(t)) && !hits.find(x => x.name === o.name))
      hits.push({ name: o.name, how: o.how_android || '按返回键，或点它的关闭 / 跳过按钮', matched_text: n.text.slice(0, 60), at: n.center });
  // 按钮的字常常在不可点的子节点上；一个可点的都没读到时，退而列画面上的字，至少给出坐标
  const clickables = screen.nodes.filter(n => n.clickable);
  const buttons = (clickables.length ? clickables : screen.nodes).slice(0, 8).map(n => ({ text: n.text.slice(0, 20), at: n.center }));
  const texts = screen.nodes.map(n => n.text);
  return hits.length ? { ok: false, hits, focus: r.focus, buttons, texts } : { ok: true, focus: r.focus, scanned_nodes: screen.nodes.length, texts };
}


// 画面上的文字和可点元素。uiautomator dump 在部分模拟器上会挂住，所以设备端和本机两头都限时；
// 读不到就如实返回 unknown，由 shot 提醒执行者自己看图，不当成「画面干净」。
function androidScreen(adb) {
  let xml = '';
  // 画面还在动画时常报 null root node，隔一秒再试一次。
  // 宿主机负载高时一次 dump 要 15 秒上下（实测），设备端每次给 20 秒，本机总共 50 秒。
  const f = '/sdcard/acceptkit-ui.xml';
  try { xml = execSync(`${adb} shell 'rm -f ${f}; for i in 1 2; do timeout 20 uiautomator dump ${f} >/dev/null 2>&1; [ -s ${f} ] && break; sleep 1; done; cat ${f} 2>/dev/null; rm -f ${f}'`, { encoding: 'utf8', timeout: 50000 }); }
  catch { return { unknown: true, reason: 'uiautomator dump 超时或失败' }; }
  if (!xml.includes('<node')) return { unknown: true, reason: 'uiautomator dump 没有返回画面层级' };
  return { nodes: parseUiDump(xml) };
}


function detectFocusAndroid(adb, pkg) {
  let out = '';
  // 只读 displays 段：整份 dumpsys window 开头的「LAST ANR」段里存着 ANR 那一刻的旧画面（含旧的 mCurrentFocus），
  // 设备 ANR 过一次之后取第一行就会读到早已不在前台的窗口（实测：system_server 重启后一直报「焦点是桌面」）
  try { out = execSync(`${adb} shell dumpsys window displays 2>/dev/null | grep -E "mCurrentFocus|mFocusedApp"`, { encoding: 'utf8' }); } catch {}
  if (!out.trim()) return { ok: false, unknown: true, reason: 'dumpsys window 没有 mCurrentFocus/mFocusedApp' };
  const hits = [];
  const focus = (out.match(/mCurrentFocus=\S*\s+\S+\s+([^}]+)}/) || [])[1] || out.trim();
  if (!focus.includes(pkg)) {
    hits.push({ name: `当前聚焦窗口不属于被测包（focus=${focus.trim()}）`,
                how: `把 ${pkg} 切到前台：adb shell am start -n ${pkg}/<Activity>` });
  }
  for (const [re, name, how] of [
    [/permissioncontroller|GrantPermissions/i, '权限弹窗', 'adb shell pm grant 或手动点掉'],
    // 不要教人 hide_error_dialogs：那会把卡死 / 崩溃从画面上藏掉，正是验收该看见的
    [/ANR|Application Not Responding/i, '应用无响应对话框', '点「Wait / 等待」让它缓过来；反复出现就是 app 卡死，查 logcat 记成执行阻塞'],
    [/crash|AppErrorDialog/i, '崩溃对话框', '查 logcat 的真实崩溃并记下来，再重新起 app'],
  ]) if (re.test(out)) hits.push({ name, how });
  // 启动页只证明进程在，证明不了任何验收步骤（实测：画面层级读不到字时它会被当成干净画面截下来）
  if (/Splash/i.test(focus)) hits.push({ name: '还停在启动页', splash: true, how: '等 app 进到要验的页面再截；一直卡在启动页就是没起来，记成执行阻塞' });
  return hits.length ? { ok: false, hits, focus: focus.trim() } : { ok: true, focus: focus.trim() };
}

const shotLabel = (v) => String(v || 'shot').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'shot';   // 允许中文；原来的 \w 会把中文全洗成 "--"

// 事中截图检测（core/shot-check.mjs）：截完、写 sidecar 之前查一遍，拒收的图当场删掉，不留成过程证据。
// texts = 画面层级读到的字（读不到给 null）；ocrFallback = 读不到层级时用 OCR 查遮蔽层；
// mustSee = OCR 也不可用时拒收（iOS 原来就是读不到层级就拒，Android 原来只提示看图）。
// 返回写进 sidecar 的 checks；ocr_obscured 是 OCR 命中、被 --allow-obscured 放行的遮蔽层。
function checkShot({ run, png, step, texts, ocrFallback, mustSee, allow, android }) {
  const r = loadResult(run);
  let shows = [];
  const sc = step ? tryLoadCase(r.case_ref || r.case) : null;
  if (sc) shows = allNodes(sc).find(n => n.nodeId === String(step))?.shows || [];
  const sdir = dirname(png), cur = png.split('/').pop();
  const prevFile = readdirSync(sdir).filter(f => /^app-\d+-.*\.png$/.test(f) && f !== cur)
    .sort((a, b) => parseInt(a.slice(4)) - parseInt(b.slice(4)) || a.localeCompare(b)).pop() || null;
  const load = f => { try { return decodePng(readFileSync(f)); } catch { return null; } };
  let text = texts ? texts.join('\n') : null, source = texts ? 'hierarchy' : 'none';
  if (!texts && (ocrFallback || shows.length)) { const o = ocrText(png); if (o !== null) { text = o; source = 'ocr'; } }
  const j = judgeShot({ img: load(png), prev: prevFile && load(join(sdir, prevFile)), prevFile: prevFile && `shots/${prevFile}`,
                        text, source, shows, obscuring: ocrFallback && source === 'ocr' ? OBSCURING : null });
  const refuse = (msg) => { try { unlinkSync(png); } catch {} die(msg); };
  if (j.refuse.length) refuse(`shot: 这张图拒收（已删掉），${j.refuse.join('；')}`);
  if (j.obscured.length && !allow)
    refuse(`shot: 读不到画面层级，OCR 在截图上认出遮蔽层（图已删掉），先处理再截：\n`
      + j.obscured.map(x => `   · ${x.name}：画面上有「${x.matched_text}」\n     关法：${(android && x.how_android) || x.how}`).join('\n')
      + `\n   被验的就是这个画面时才用 --allow-obscured "<理由>"，理由会进盲审。`);
  if (mustSee && source === 'none' && !allow)
    refuse(`shot: 读不到画面层级，OCR 也不可用，**无法确认画面没被遮蔽**（图已删掉）。\n`
      + `   截一张可能无效的图比不截更糟。先修通画面层级读取，或确认画面后用 --allow-obscured "<你确认了什么>" 放行（理由会进盲审）`);
  for (const h of j.hints) console.error(`   ⚠️  ${h}`);
  return { ...j.checks, screen_text_excerpt: mask(ROOT, j.checks.screen_text_excerpt),
           ...(j.obscured.length ? { ocr_obscured: j.obscured.map(x => ({ name: x.name, matched_text: mask(ROOT, x.matched_text) })) } : {}) };
}
function cmdShotAndroid({ pos, opt }, run, udid) {
  const label = shotLabel(opt.label);
  const h = opt.bundle ? null : hostFor('android', { host: opt.host, run });
  if (h?.error) die(`shot: ${h.error}`);
  const pkg = String(opt.bundle || hostApp(CFG, h.id, 'android').package || die(`shot: 宿主 ${h.id} 没登记 Android 包名 —— 传 --bundle，或 acceptkit host add ${h.id} --platform android --package <包名>`));
  const adb = `${adbPath()} -s ${udid}`;
  let pid = '';
  try { pid = execSync(`${adb} shell pidof ${pkg} 2>/dev/null`, { encoding: 'utf8' }).trim().split(/\s+/)[0] || ''; } catch {}
  if (!pid) die(`shot: 设备 ${udid} 上 ${pkg} 没在跑 —— 截图会拍到桌面，证明不了任何事。先起 app`);

  const obs = detectObscuringAndroid(adb, pkg);
  const allow = opt['allow-obscured'] ? String(opt['allow-obscured']) : '';
  if (!obs.ok && !allow) {
    if (obs.unknown) die(`shot: 拿不到当前聚焦窗口（${obs.reason}），**无法确认画面没被遮蔽**。\n` +
      `   截一张可能无效的图比不截更糟。确认画面后用 --allow-obscured "<你确认了什么>" 放行。`);
    const serial = udid;
    const tap = at => at ? `（在 ${at[0]},${at[1]}；点它：adb -s ${serial} shell input tap ${at[0]} ${at[1]}）` : '';
    die(`shot: 这个画面证明不了验收过程或结果，先处理再截：\n`
      + obs.hits.map(x => `   · ${x.name}${x.matched_text ? `：画面上有「${x.matched_text}」${tap(x.at)}` : ''}\n     关法：${x.how}`).join('\n')
      + (obs.buttons?.length ? `\n   画面上能点的：${obs.buttons.map(b => `「${b.text}」${b.at[0]},${b.at[1]}`).join(' · ')}` : '')
      + `\n   弹窗多半能按返回键关：adb -s ${serial} shell input keyevent 4\n   处理完再跑一次 shot：这类弹窗常常连着冒好几个。`
      + `\n   被验的就是这个画面时才用 --allow-obscured "<理由>"，理由会进盲审。`);
  }

  const sdir = join(runDir(run), 'shots');
  mkdirSync(sdir, { recursive: true });
  const seq = String(readdirSync(sdir).filter(f => /^app-\d+-/.test(f)).length + 1).padStart(2, '0');
  const base = `app-${seq}-${label}`;
  const png = join(sdir, base + '.png');
  try { execSync(`${adb} exec-out screencap -p > ${JSON.stringify(png)}`, { shell: '/bin/bash' }); } catch (e) { die(`shot: 截图失败: ${e.message}`); }
  if (!existsSync(png) || statSync(png).size < 1024) die('shot: 截图产物为空或过小，没截到东西');
  const { texts, ...obsRec } = obs;
  const checks = checkShot({ run, png, step: opt.step, texts: texts || null, ocrFallback: !texts, allow, android: true });
  const meta = { kind: 'process_shot', platform: 'android', run, udid, bundle: pkg, pid,
                 at: new Date().toISOString(), label, file: `shots/${base}.png`,
                 bytes: statSync(png).size, obscuring_check: obsRec, checks,
                 page_title_on_screen: obs.page_title || null,   // 从本次层级读的，不是人写的
                 ...(texts?.length ? { screen_texts: texts.filter(Boolean).map(t => String(t).slice(0, 200)).slice(0, 500) } : {}),
                 ...(allow ? { allow_obscured_reason: allow } : {}),
                 ...(opt.step ? { step: String(opt.step) } : {}), ...(opt.expect ? { expect: String(opt.expect) } : {}),
                 ...(opt.note ? { note: String(opt.note) } : {}) };
  writeFileSync(png + '.json', JSON.stringify(meta, null, 2));
  console.log(`📸 ${meta.file}（${pkg} pid=${pid}，聚焦窗口 ${obs.focus || 'n/a'}）—— 过程截图，挂步骤`);
  if (obs.screen_check && checks.screen_text_source === 'ocr') console.error(`   ⚠️  没读到画面层级（${obs.screen_check}），改用 OCR 查了遮蔽层；OCR 会漏认 —— 打开这张图看一眼，被挡住就关掉重截`);
  else if (obs.screen_check) console.error(`   ⚠️  没读到画面上的字（${obs.screen_check}），OCR 也不可用，查不了 app 内的登录页 / 弹窗 —— 打开这张图看一眼，被挡住就关掉重截`);
  else console.log(`   打开 ${join(runDir(run), meta.file)} 看一眼：是不是你要证明的那一页`);
  if (opt.step) cmdRecord({ pos: [run], opt: { step: opt.step, evidence: meta.file, note: opt.note || label } });
  return meta;
}

// Web 载体的过程截图：连项目的独立调试 Chrome，查遮蔽层（对话框 / 欢迎弹窗等，项目可用 pack.webObscuring 定制），截图 + sidecar。
// 遮蔽层确认不了时如实写 unknown，不写「干净」。
function cmdShotWeb({ pos, opt }, run) {
  const label = shotLabel(opt.label);
  const ctx = { host: opt.host, run };
  const port = webPort(opt, {}, ctx);
  if (!port) die('shot --web 缺调试端口：--port，或宿主登记的 web.port（acceptkit host add <宿主> --platform web --port N）');
  const sdir = join(runDir(run), 'shots');
  mkdirSync(sdir, { recursive: true });
  const seq = String(readdirSync(sdir).filter(f => /^app-\d+-/.test(f)).length + 1).padStart(2, '0');
  const base = `app-${seq}-${label}`;
  const png = join(sdir, base + '.png');
  const allow = opt['allow-obscured'] ? String(opt['allow-obscured']) : '';
  const args = ['shot', '--port', port, '--out', png, ...(allow ? ['--force', '1'] : [])];
  { const t = runTab(run, port); if (t.error) die(`shot: ${t.error}`); if (t.fresh) die(`shot: ${blankTabHint(run)}`); args.push('--target', t.target); }
  const r = webCli(args);
  if (!r.ok) die(`shot: web 截图失败：${r.error}`);
  const obs = r.obscuring_check || { ok: false, unknown: true, reason: '没有返回遮蔽层检查结果' };
  if (!obs.ok && !allow) {
    if (obs.unknown) die(`shot: 无法确认页面没被遮蔽（${obs.reason}）。确认画面后用 --allow-obscured "<你确认了什么>" 放行。`);
    die(`shot: 页面被遮蔽层挡着：\n` + (obs.hits || []).map(x => `   · ${x.name}${x.matched_text ? `「${x.matched_text}」` : ''} —— ${x.how}`).join('\n'));
  }
  if (!existsSync(png) || statSync(png).size < 1024) die('shot: 截图产物为空或过小，没截到东西');
  // 遮蔽层已由页面结构查过；页面文字载体没给，shows 只能靠 OCR 核对（只提示）
  const checks = checkShot({ run, png, step: opt.step, texts: null, ocrFallback: false, allow });
  const meta = { kind: 'process_shot', platform: 'web', run, port, url: r.url, page_title_on_screen: r.title || null,
                 at: new Date().toISOString(), label, file: `shots/${base}.png`, bytes: statSync(png).size, obscuring_check: obs, checks,
                 ...(allow ? { allow_obscured_reason: allow } : {}), ...(opt.step ? { step: String(opt.step) } : {}),
                 ...(opt.note ? { note: String(opt.note) } : {}) };
  writeFileSync(join(sdir, base + '.json'), JSON.stringify(meta, null, 2));
  console.log(`📸 shots/${base}.png · ${r.url} · ${obs.ok ? '无遮蔽层' : '⚠️ 遮蔽层已被 --allow-obscured 放行'}`);
  if (opt.step) cmdRecord({ pos: [run], opt: { step: opt.step, evidence: `shots/${base}.png`, note: opt.note || label } });
  return meta;
}

function cmdShot({ pos, opt }) {
  const run = pos[0] || die('shot 必须给 <run>');
  if (!existsSync(resultPath(run))) die(`shot: run 不存在: ${run}`);
  // --step 先核：编号不对时以前照样截图落盘、只是挂不上，也不报 —— 执行者以为过程证据已留（实测踩过）
  if (opt.step) {
    const r0 = loadResult(run), c0 = loadCase(r0.case_ref || r0.case);
    const ids = allNodes(c0).map(n => n.nodeId);
    if (!ids.includes(String(opt.step))) die(`shot: 操作节点 ${opt.step} 不存在，没截图。${c0.case} 的节点：${ids.join(' ')}`);
  }
  // shot 是**过程截图**——证明 app 在跑、停在哪页、没被遮蔽层挡着。它不再挂断言：
  // 断言的图必须由 acceptkit observe 产出（UI 通道读到值那一刻截的，或四段式渲成的判定卡）。
  // 所以 shot 的清单定义里没有 --expect（core/protocol.mjs），带了按未知参数拒收。
  if (opt.web || (!opt.sim && loadResult(run).platform === 'web')) return cmdShotWeb({ pos, opt }, run);
  const udid = runDeviceAddress(run, opt) || die(`shot 必须带 --sim <设备>（或先 acceptkit device acquire --run ${run}，选好占上会记进 run）`);
  touchLease(udid, run);
  // Android 与 iOS 是两套完全不同的取图与遮蔽判定；按 udid 形态分流。
  // 之前只有 iOS 分支，于是 Android 轮次永远拿不到"有效 app 截图"，闸门恒报缺口 ——
  // 一个看不见证据的闸门，训练出来的只有"学会忽略它"。
  if (platformOfUdid(udid) === 'android') {
    return cmdShotAndroid({ pos, opt }, run, udid);
  }
  const label = shotLabel(opt.label);
  const h = opt.bundle ? null : hostFor('ios', { host: opt.host, run });
  if (h?.error) die(`shot: ${h.error}`);
  const bundle = String(opt.bundle || hostApp(CFG, h.id, 'ios').bundle || '');
  if (!bundle) die(`shot: 宿主 ${h.id} 没登记 iOS bundle —— 传 --bundle，或 acceptkit host add ${h.id} --platform ios --bundle <bundle id>`);

  // app 必须在跑 —— 拍一张没有 app 的桌面图毫无意义
  const pid = appPid(udid, bundle);
  if (!pid) die(`shot: 设备 ${udid} 上没找到在跑的 app —— 截图会拍到桌面，证明不了任何事。先起 app`);

  // 端口：按 pid 归属选（同机多模拟器时端口会错位）
  let port = opt.port ? String(opt.port) : (PACK.appPortForPid ? (PACK.appPortForPid(pid, udid, HELPERS) || '') : '');
  if (port) { const bad = portNotOf(port, udid); if (bad) die(`shot: ${bad}`); }

  // ① 遮蔽层检查（有效截图规则的核心）
  let obs = { ok: false, unknown: true, reason: '没有 UI 调试端口，无法检查遮蔽层' };
  if (port) obs = detectObscuring(port);
  const allow = opt['allow-obscured'] ? String(opt['allow-obscured']) : '';
  // 拿不到 UI 层级时先截，再由 checkShot 用 OCR 补查遮蔽层；OCR 也不可用才照旧拒收
  if (!obs.ok && !obs.unknown && !allow) {
    const h = obs.hits.map(x => `   · ${x.name} —— 关掉它：${x.how}`).join('\n');
    die(`shot: 画面被遮蔽层挡着，这张图证明不了验收过程或结果：\n${h}\n` +
      `   先关掉再截（遇到遮蔽层要先关闭该层）。\n` +
      `   确有必要保留该画面（例如就是要验这个弹窗）用 --allow-obscured "<理由>"`);
  }

  // ② 截图 + sidecar
  const sdir = join(runDir(run), 'shots');
  mkdirSync(sdir, { recursive: true });
  const seq = String(readdirSync(sdir).filter(f => /^app-\d+-/.test(f)).length + 1).padStart(2, '0');
  const base = `app-${seq}-${label}`;
  const png = join(sdir, base + '.png');
  // 先落到本机临时目录再拷进 run：simctl io 可能没有外接卷的写权限，直写外接卷会报 Operation not permitted（实测）
  const tmpPng = join(process.env.TMPDIR || '/tmp', `acceptkit-shot-${process.pid}-${Date.now()}.png`);
  try {
    execSync(`xcrun simctl io ${udid} screenshot ${JSON.stringify(tmpPng)} 2>/dev/null`);
    writeFileSync(png, readFileSync(tmpPng)); unlinkSync(tmpPng);
  } catch (e) { die(`shot: 截图失败: ${e.message}`); }
  if (!existsSync(png) || statSync(png).size < 1024) die('shot: 截图产物为空或过小，没截到东西');
  const { texts, ...obsRec } = obs;
  const checks = checkShot({ run, png, step: opt.step, texts: obs.unknown ? null : texts, ocrFallback: !!obs.unknown, mustSee: true, allow });
  const meta = { kind: 'process_shot', platform: 'ios', run, udid, bundle, pid, port: port || null,
                 at: new Date().toISOString(), label, file: `shots/${base}.png`,
                 bytes: statSync(png).size, obscuring_check: obsRec, checks,
                 page_title_on_screen: obs.page_title || null,   // 从本次层级读的，不是人写的（此前 iOS 分支漏写，打印永远是「没读到」）
                 ...(allow ? { allow_obscured_reason: allow } : {}),
                 ...(opt.step ? { step: String(opt.step) } : {}), ...(opt.expect ? { expect: String(opt.expect) } : {}),
                 ...(opt.note ? { note: String(opt.note) } : {}) };
  writeFileSync(join(sdir, base + '.json'), JSON.stringify(meta, null, 2));
  const obsWord = obs.ok ? '无遮蔽层' : allow ? '⚠️ 遮蔽层已被 --allow-obscured 放行' : 'OCR 补查无遮蔽层（没读到 UI 层级，OCR 会漏认，打开图看一眼）';
  console.log(`📸 shots/${base}.png（${(meta.bytes / 1024).toFixed(0)} KB）· pid ${pid} · ${obsWord}`);
  console.log(`   画面上的页面标题：「${meta.page_title_on_screen || '(没读到)'}」 ← 对照你写的 note，不符就是拍错页了`);
  console.log(`   挂到步骤：acceptkit record ${run} --step <nN> --evidence shots/${base}.png   （过程截图不挂断言）`);
  console.log(`   打开 ${png} 看一眼：是不是你要证明的那一页`);
  if (opt.step) cmdRecord({ pos: [run], opt: { step: opt.step, evidence: `shots/${base}.png`, note: opt.note || label } });
  return meta;
}


// ════════════ 流水线：用例评审 ════════════
// 「一个需求的 N 条执行记录用例各不一样」，根因就在这一步缺失。
// 评审单 = 这个需求的**用例基线**：改动面逐条列出 → 每条指定引用哪些存量/新建哪些/不覆盖+理由。
function opsIndexForPlan() {
  const ops = loadOps(); const idx = {};
  for (const [k, v] of Object.entries(ops)) {
    const miss = ['ios', 'android'].filter(pf => !doableOn(v, pf));
    idx[k] = { id: k, title: v.title, missing: miss };
  }
  return idx;
}
function knownCaseNames() {
  const s = new Set();
  if (existsSync(CASES)) for (const f of readdirSync(CASES)) if (f.endsWith('.case.json')) s.add(f.replace(/\.case\.json$/, ''));
  return s;
}
function demandTitle(id) { return knownDemands().get(id)?.title || ''; }
// 评审单声明了平台时，它点名的每条用例都得在该平台上可执行（声明了 且 操作都有配方）
function planPlatformErrors(plan) {
  const errs = [];
  if (!plan.platform) return errs;
  const ops = loadOps();
  for (const sf of plan.surfaces || []) for (const name of [...(sf.reuse || []), ...(sf.new || [])]) {
    let c; try { c = JSON.parse(readFileSync(join(CASES, `${name}.case.json`), 'utf8')); } catch { continue; }
    const ap = applicability(c, ops, CFG)[plan.platform];
    if (!ap) continue;
    if (!ap.declared) errs.push(`${sf.id}: 用例 ${name} 声明 platform=${c.platform || '(缺)'}，不适用本评审单的平台 ${plan.platform}`);
    else if (ap.missing.length) errs.push(`${sf.id}: 用例 ${name} 用到的操作在 ${plan.platform} 侧没有配方：${ap.missing.join(' ')}`);
  }
  return errs;
}
// 评审单里每条用例的质量：不达标是硬错（不能批准）；提示与存量质量债汇总成一行
function planQuality(plan) {
  const errs = [], warns = [];
  // 这个需求做过改动研究（scope）：用例声明的覆盖范围 × 研究清单对账
  { const sc = SCOPE.loadScope(ROOT, plan.demand);
    if (!plan.code?.none && SCOPE.codeArgs(plan.code) && !sc) errs.push(`这次有代码改动，还没研究改动：acceptkit scope ${plan.demand}${SCOPE.codeArgs(plan.code)}`);
    if (sc) { const cov = SCOPE.coverageCheck(sc, [...planCases(plan)].map(name => ({ name, c: tryLoadCase(name) })).filter(x => x.c), { sources: RK.knowledgeSources(ROOT) });
      errs.push(...cov.errs.map(e => `覆盖范围：${e}`)); warns.push(...cov.warns.map(w => `覆盖范围：${w}`)); } }
  // 性质研究（2026-12-08 起新建的评审单）：原文里认出的每类性质要有断言认领，或写清不测的理由
  errs.push(...PROPS.propsErrors(plan, [...planCases(plan)].map(name => ({ name, c: tryLoadCase(name) })).filter(x => x.c)).map(e => `性质：${e}`));
  for (const name of planCases(plan)) {
    const c = tryLoadCase(name);
    if (!c) continue;
    if (c.retired) {
      errs.push(`用例 ${name} 已退役（${String(c.retired.why || '').slice(0, 80)}${c.retired.replaced_by ? `；替代用例：${c.retired.replaced_by}` : ''}），请从评审单移出（plan add-case --drop ${name}）或改用替代用例`);
      continue;
    }
    const q = caseQuality(c);
    const rules = fs => [...new Set(fs.map(f => f.rule))].join(' ');
    if (q.block.length) errs.push(`用例 ${name} 质量不达标（${rules(q.block)}）：acceptkit validate ${name}`);
    if (q.warn.length) warns.push(`用例 ${name} 质量提示 ${q.warn.length} 处（${rules(q.warn)}）`);
    // 按 owner 原话豁免的接受风险类检查：列给 owner 看，不挡事
    for (const [rule, f] of new Map(q.waived.filter(f => f.waived_quote).map(f => [f.rule, f]))) warns.push(`用例 ${name} 按 ${f.waived_by} 原话豁免 ${rule}（${f.title}）：「${String(f.waived_quote).slice(0, 60)}」—— ${String(f.waived).slice(0, 60)}`);
  }
  // 改动面级：这一面引用的用例合起来，有注入、没有一条经真实路径触发 —— 这条改动在真实路径上一次都没被触发过（Q32 的改动面版）
  const ops = loadOps();
  for (const s of plan.surfaces || []) {
    const xs = [...(s.reuse || []), ...(s.new || [])].map(tryLoadCase).filter(c => c && !['probe', 'smoke'].includes(c.kind))
      .flatMap(c => caseInputs(c, ops, loadConfigSets(ROOT)));
    if (xs.some(x => x.from === 'injected') && !xs.some(countsAsReal))
      errs.push(`${s.id}「${(s.change || '').slice(0, 24)}」的 ${xs.length} 条断言没有一条经真实路径触发：这条改动在真实路径上一次都没触发过。consult 这几条用例的注入步骤（acceptkit consult <用例>），按代码线索提建议交 owner 定`);
  }
  return { errs, warns };
}

async function cmdPlan({ pos }) {
  const sub = pos[0] || die('用法：acceptkit plan <new|show|review|check|approve|return|add-case|build|finding|decide|bounce|settle|recheck> <demand> [..]\n       build = 记被测包（--build <组件>@<版本>[#<版本线>],…），事前评价按它剔掉不适用的断言\n       review = 给人读的评审稿（这次动了什么 → 所以验什么 → 挑几条真实断言展开），--out <file> 落盘');
  const demand = pos[1] || die('缺 <demand>（例：D1）');
  const { opt } = parseArgs(process.argv.slice(4));
  let plan = loadPlan(ROOT, demand);

  if (sub === 'new') {
    if (plan && !opt.force) die(`需求 ${demand} 已有评审单（v${plan.revision}）。改它用 plan add-case / plan finding；真要重来加 --force`);
    const platform = opt.platform ? String(opt.platform) : null;
    if (platform && !RUNTIME_PLATFORMS.includes(platform)) die(`评审单的 --platform 只能是 ${RUNTIME_PLATFORMS.join('|')}（一条需求在一端验；两端都验就两张评审单）`);
    // 这次验收对应的代码改动：git 仓（含 worktree）由工具自己看当前分支相对主干改了什么，不问人；
    // 一个仓都不知道时才要说清。不看的话，一次删 1 万行的下线改动可以只在方案里手写两次冷启动，切点一个都没进清单（实测）
    const range = opt.range && opt.range !== true ? String(opt.range) : null, noCode = !!opt['no-code'];
    const repoList = asList(opt.repo).map(x => { const [name, ...q] = String(x).split('='); return { name, path: q.join('=') }; }).filter(r => r.name && r.path);
    const known = repoList.length ? repoList : (loadRounds(ROOT, demand)?.repos || []).filter(r => r.path);
    let code;
    if (noCode) { if (String(opt.why || '').trim().length < 6) die('--no-code 要带 --why 写清为什么没有代码改动（例：只改线上配置、回归存量版本）'); code = { none: true, why: String(opt.why).trim() }; }
    else if (range) { if (!/^[^.\s]+\.\.[^.\s]+$/.test(range)) die('--range 写成 <base>..<head>'); code = { range, repos: known.map(r => ({ name: r.name, path: r.path })) }; }
    else if (known.length) {
      const repos = known.map(r => { if (!existsSync(r.path)) die(`仓不在：${r.name}=${r.path}`); const d = SCOPE.detectChange(r.path) || die(`${r.path} 不是 git 仓`); return { name: r.name, path: r.path, ...d }; });
      code = repos.some(r => r.files) ? { repos, auto: true } : { none: true, auto: true, why: repos.map(r => `${r.name} 的 ${r.branch} 相对 ${r.base_ref || '主干'} 没有提交差异`).join('；'), repos };
    } else die('这次验收对应的代码改动：给被测仓 --repo <名>=<路径>（git 仓、worktree 都行，工具自己看当前分支相对主干改了什么），或 --range <base>..<head>；确实没有代码改动的 --no-code --why "<为什么>"');
    // 性质研究的入口在建单这一刻定：有代码改动的由 scope 研究兜底；没有代码改动的只剩需求原文能告诉我们该钉哪些性质。
    // 以前是执行者自觉跑 props 才对账（漏了就整套不生效，看不出来）——所以没代码改动时必须交原文，或说清为什么没有
    const reqText = opt['requirement-file'] ? (() => { const p = resolve(String(opt['requirement-file'])); if (!existsSync(p)) die(`需求原文文件不在：${p}`); return readFileSync(p, 'utf8'); })() : null;
    const noReq = opt['no-requirement'] === true ? '' : opt['no-requirement'] ? String(opt['no-requirement']).trim() : null;
    if (noReq !== null && noReq.length < 6) die('--no-requirement 后面写清为什么没有需求原文（例：「回归存量版本，没有新需求」「复现一个 bug」）');
    if (code.none && reqText === null && noReq === null) die('没有代码改动的评审单要从需求原文出发：--requirement-file <需求原文>（工具从原文认出这次该钉哪些性质，见 acceptkit props --list）；确实没有原文的 --no-requirement "<为什么>"');

    // 防分裂强闸：默认「1 worktree（按平台）= 1 需求」，同时尊重外部知识/API（pack.resolveDemand / demandIdentity）的同需求判定。
    // 只要命中任何已有需求（含历史需求），必须经 owner 强确认（--supersedes <旧D> 或 --confirm-new-demand，配 --approved-by + --quote）才允许另起新需求。
    const refsIn = asList(opt.ref);
    const wtsIn = asList(opt.worktree);
    const idMatch = await matchDemands(ROOT, {
      cwd: process.cwd(),
      repos: code?.repos || [],
      worktrees: wtsIn,
      platform,
      title: opt.title ? String(opt.title) : demandTitle(demand),
      refs: refsIn,
      excludeDemand: demand,
      useCwdWorktree: !noCode,
    }, { pack: PACK, cfg: CFG, userCfg: readUserConfig(), helpers: HELPERS });
    for (const w of idMatch.warnings) console.error(`⚠️  ${w}`);

    const supersedesId = opt.supersedes ? String(opt.supersedes).trim() : null;
    const confirmSplit = !!opt['confirm-new-demand'] || !!supersedesId;
    let splitConfirm = null;
    if (idMatch.matches.length && !opt.force) {
      const approvedBy = String(opt['approved-by'] || opt.by || '').trim();
      const quote = String(opt.quote || '').trim();
      const splitWhy = String(opt.why || '').trim();
      const validOwner = approvedBy && !SELF_DECIDER.test(approvedBy) && quote.length >= 4;
      const lines = idMatch.matches.map(m => `  · ${m.id} [${DEMAND_STATUS_LABEL[m.status] || m.status}${m.superseded_by ? ` → ${m.superseded_by}` : ''}] ${m.title}\n    匹配依据：${m.reasons.join('；')}`).join('\n');
      if (!confirmSplit || !validOwner || (!supersedesId && !noCode && splitWhy.length < 6)) {
        const firstId = idMatch.matches[0].id;
        die(`同一 worktree / 外部标识历史上已存在需求，不能静默新建 ${demand}：\n${lines}\n\n`
          + `默认规则：一个 worktree（按平台）只对应一个需求，请直接沿用 ${firstId}（acceptkit next ${firstId} / plan add-case ${firstId} --replaces …），不要另起新需求。\n`
          + `如确需新建 ${demand}，必须先经 owner 强确认并拿到原话，再二选一执行：\n`
          + `  1) 取代并关闭旧需求：acceptkit plan new ${demand} … --supersedes ${firstId} --approved-by "<owner>" --quote "<owner原话>"\n`
          + `  2) 保留旧需求并行新建：acceptkit plan new ${demand} … --confirm-new-demand --approved-by "<owner>" --quote "<owner原话>" --why "<为什么必须并行新建>"`);
      }
      splitConfirm = {
        at: new Date().toISOString(),
        by: approvedBy,
        quote,
        ...(supersedesId ? { mode: 'supersede', supersedes: supersedesId } : { mode: 'parallel', why: splitWhy }),
        matched: idMatch.matches.map(m => ({ id: m.id, status: m.status, reasons: m.reasons })),
      };
    } else if (supersedesId) {
      const approvedBy = String(opt['approved-by'] || opt.by || '').trim();
      const quote = String(opt.quote || '').trim();
      if (!approvedBy || SELF_DECIDER.test(approvedBy) || quote.length < 4) {
        die('--supersedes 需要 owner 强确认：--approved-by "<owner>" --quote "<owner原话>"');
      }
      splitConfirm = { at: new Date().toISOString(), by: approvedBy, quote, mode: 'supersede', supersedes: supersedesId };
    }
    if (supersedesId && !knownDemands().has(supersedesId) && !loadPlan(ROOT, supersedesId)) {
      die(`--supersedes 指向的旧需求 ${supersedesId} 不存在`);
    }

    registerDemand(ROOT, {
      id: demand,
      title: opt.title ? String(opt.title) : demandTitle(demand),
      desc: opt.desc ? String(opt.desc) : '',
      worktrees: idMatch.worktrees,
      refs: idMatch.refs,
      ...(supersedesId ? { supersedes: supersedesId } : {}),
      ...(splitConfirm ? { split_confirm: splitConfirm } : {}),
    });
    plan = { demand,
             code, title: opt.title ? String(opt.title) : demandTitle(demand),
             platform,   // ios | android；只对本平台报「操作缺实现」，并要求点名的用例在该平台可执行
             ...(supersedesId ? { supersedes: supersedesId } : {}),
             ...(opt.build ? { build: (() => { try { parseBuild(opt.build); } catch (e) { die(e.message); } return String(opt.build); })() } : {}),
             revision: 1, created_at: new Date().toISOString(), approved_by: null, approved_at: null,
             surfaces: [], not_covered: [], history: [] };
    if (reqText !== null) { const bad = PROPS.setRequirement(plan, reqText); if (bad) die(bad); }
    else if (noReq) plan.props = { none: { why: noReq, at: plan.created_at } };
    const f = savePlan(ROOT, plan);
    if (supersedesId) {
      const oldPlan = loadPlan(ROOT, supersedesId);
      closeDemand(ROOT, supersedesId, {
        status: 'superseded',
        by: splitConfirm?.by || null,
        why: splitConfirm?.quote || `由 ${demand} 接替`,
        supersededBy: demand,
        title: oldPlan?.title || supersedesId,
      });
      const oldCases = oldPlan ? [...planCases(oldPlan)].filter(n => !tryLoadCase(n)?.retired) : [];
      console.log(`↻ 旧需求 ${supersedesId} 已关闭为「已被 ${demand} 接替」${oldCases.length ? `（旧单有 ${oldCases.length} 条未退役用例，next 会提示逐条登记 demand handover）` : ''}`);
    }
    if (JSON_MODE) return { kind: 'plan', demand, title: plan.title, platform: plan.platform, revision: plan.revision,
      requirement: plan.props?.requirement ? { sha: plan.props.requirement.sha, chars: plan.props.requirement.text.length } : null };
    console.log(`📝 评审单骨架 → ${f}`);
    if (idMatch.worktrees.length) console.log(`   已绑定 worktree：${idMatch.worktrees.join('、')}`);
    if (idMatch.refs.length) console.log(`   已绑定外部标识：${idMatch.refs.join('、')}`);
    console.log(`   现在逐条填「改动面」。一条改动面 = 这次改了什么，它坏了端上会怎么表现。`);
    console.log(`   加一条：acceptkit plan add-case ${demand} --surface S1 --change "<改动面>" --reuse a,b --new c --ops op1,op2 --risk "<改坏了会怎样>" --uncovered "<这一面没验什么>"（risk / uncovered 不写 plan check 会报）`);
    console.log(`   要产品定的行为变更：acceptkit plan finding ${demand} --what "<一句话>" --kind <性质> --impact "<影响范围>" --why "<读懂要知道的事>" --option "<做法> => <后果>" --option .. --recommend "<推荐+理由>" --decide "<要你定什么>" --detail "<技术细节>"`);
    console.log(`   填完自检：acceptkit plan check ${demand}`);
    return;
  }
  if (!plan) die(`需求 ${demand} 还没有评审单 —— 先 acceptkit plan new ${demand}`);

  // 被测包：评审阶段的事前评价按它剔掉不适用的断言（applies）。不改用例集合，不升版本、不要重批
  if (sub === 'build') {
    const b = opt.build || pos[2] || die(`用法：acceptkit plan build ${demand} --build <组件>@<版本>[#<版本线>],…`);
    try { parseBuild(b); } catch (e) { die(e.message); }
    plan.build = String(b); savePlan(ROOT, plan);
    console.log(`✓ ${demand} 的被测包记为 ${plan.build}：plan check 的事前评价不再评不适用的断言`);
    return;
  }
  if (sub === 'add-case') {
    const sid = opt.surface ? String(opt.surface) : die('用法：acceptkit plan add-case <需求> --surface <S-id> --change "<改动面>" [--reuse a,b] [--new c] [--ops op1] --risk "<改坏了会怎样>" --uncovered "<这一面没验什么>"\n       acceptkit plan add-case <需求> --surface <S-id> --drop <用例,…> [--why "…"]   把用例从这一面移出（已批准的要 --why）');
    if (opt.build) { try { parseBuild(opt.build); } catch (e) { die(e.message); } plan.build = String(opt.build); }
    const before = approvedCases(plan);
    let s = plan.surfaces.find(x => x.id === sid);
    if (!s) { s = { id: sid, change: '', reuse: [], new: [], ops: [], note: '' }; plan.surfaces.push(s); }
    if (opt.change) s.change = String(opt.change);
    if (opt.reuse !== undefined) {
      for (const name of asList(opt.reuse)) {
        const rc = tryLoadCase(name);
        if (rc?.retired) die(`用例 ${name} 已退役（${String(rc.retired.why || '').slice(0, 80)}${rc.retired.replaced_by ? `；替代用例：${rc.retired.replaced_by}` : ''}），不能再被 --reuse 复用`);
      }
    }
    for (const [k, f] of [['reuse', 'reuse'], ['new', 'new'], ['ops', 'ops']])
      if (opt[f] !== undefined) s[k] = [...new Set([...(s[k] || []), ...asList(opt[f])])];
    if (opt.case) s.new = [...new Set([...(s.new || []), ...asList(opt.case)])];
    // --replaces：加新退旧一次完成 —— 把被替代的旧用例从整张评审单所有改动面摘掉（不只当前面，解决 S3 替代 S0 旧用例留僵尸问题），
    // 并记进 plan.replaced 供评审审批页一并展示。若某个旧改动面因此被清空，自动标 superseded_by 指向新改动面。
    if (opt.replaces !== undefined) {
      const rep = asList(opt.replaces);
      const replacements = [...asList(opt.new), ...asList(opt.case), ...asList(opt.reuse)];
      const curAll = planCases(plan);
      const missing = rep.filter(x => !curAll.has(x));
      if (missing.length) die(`--replaces 的 ${missing.join(' ')} 不在 ${demand} 的评审单里`);
      const repSet = new Set(rep);
      const at = new Date().toISOString();
      for (const sf of plan.surfaces || []) {
        const had = (sf.reuse || []).some(x => repSet.has(x)) || (sf.new || []).some(x => repSet.has(x));
        if (!had) continue;
        sf.reuse = (sf.reuse || []).filter(x => !repSet.has(x));
        sf.new = (sf.new || []).filter(x => !repSet.has(x));
        if (sf.id !== sid && !sf.reuse.length && !sf.new.length) sf.superseded_by = sid;
      }
      for (const old of rep) {
        (plan.replaced ||= []).push({ old, by: replacements, surface: sid, at, ...(opt.why ? { why: String(opt.why) } : {}) });
      }
    }
    // --drop：把用例从本改动面的 reuse/new 里摘掉（例：原来整条复用的大用例，改成只引用其中相关断言抽出来的小用例）。
    // 与加用例一样是修订：已批准的单子要带 --why、升版本、重批。
    if (opt.drop !== undefined) {
      const drop = new Set(asList(opt.drop));
      const missing = [...drop].filter(x => !(s.reuse || []).includes(x) && !(s.new || []).includes(x));
      if (missing.length) die(`--drop 的 ${missing.join(' ')} 不在 ${sid} 的引用里`);
      s.reuse = (s.reuse || []).filter(x => !drop.has(x)); s.new = (s.new || []).filter(x => !drop.has(x));
    }
    for (const [k, label] of [['change', '改动面'], ['risk', '改坏了会怎样'], ['covered', '这一面验了什么'], ['uncovered', '这一面没验什么'], ['decide', '要你定什么'], ['note', '备注'], ['why', '为什么现在才改']]) if (opt[k] !== undefined && opt[k] !== true) plainOrDie(`${label}（--${k}）`, String(opt[k]));
    if (opt.note) s.note = String(opt.note);
    // 评审人视角的字段（只给用例名，评审人没法评审）——
    // 闸需要的是「哪些用例在范围内」，评审人需要的是「坏了会怎样 / 够不够 / 漏了什么」。
    // 这两套字段不一样，只写前者做出来的表是评审不了的。
    for (const k of ['risk', 'covered', 'uncovered', 'decide', 'severity'])
      if (opt[k] !== undefined) s[k] = String(opt[k]);
    if (opt['not-covered']) die(`--not-covered 已废弃：改动了就要测，没有「不覆盖」这条路`);
    // 已批准的单子上再动用例 = 评审单修订，必须递增 revision 并说明原因（看板据此区分
    // 「需求变更」与「用例漂移」—— 这两件事必须分清）
    if (plan.approved_at) {
      if (!opt.why) die(`评审单已批准（v${plan.revision}），改它必须带 --why "<为什么现在才加>" —— 这条会进修订历史`);
      plan.revision += 1;
      plan.history.push({ revision: plan.revision, at: new Date().toISOString(), by: opt.by ? String(opt.by) : null,
                          change: `${sid}: ${opt.why}` });
      // 改过就要重批，但重批的只是这次的变化：批准时钉了指纹的用例照常跑（approvedCases）。
      // 没钉过指纹的旧单子，按改之前的用例集合补钉 —— 否则清空批准等于把整张单子停下
      if (!plan.fingerprints) plan.fingerprints = caseFingerprints(CASES, plan, before);
      plan.approved_at = null; plan.approved_by = null;
      const { added } = planDelta(plan);
      console.log(`↻ 评审单升到 v${plan.revision}，批准状态已清空：${added.length ? `新加的 ${added.join(' ')} 等 Owner 批准，` : ''}已批过的 ${approvedCases(plan).size} 条照常跑`);
    }
    savePlan(ROOT, plan);
    console.log(`✅ ${sid}：引用${(s.reuse || []).length} 新建${(s.new || []).length} 操作${(s.ops || []).length}`);
    return;
  }
  if (sub === 'pending' || sub === 'not-covered' || sub === 'set-pending' || sub === 'set-not-covered') {
    die(`子命令 ${sub} 已废弃：改动了就要测，评审单里没有「待测/不覆盖」这一栏。\n`
      + `   · 真的缺用例 → acceptkit new <case> --demand ${demand}，再 plan add-case ${demand} --surface <S> --new <case>\n`
      + `   · 只是还没跑 → 那是执行阻塞：record --status blocked --unlock "…"，再 acceptkit blockers ${demand} --raise\n`
      + `   · 产品行为变更要 owner 定 → acceptkit plan finding ${demand} --what .. --kind .. --impact .. --why .. --option .. --recommend .. --decide ..（写法 docs/finding-quality.md）`);
  }
  if (sub === 'finding') {
    // 「改动造成的行为变更」不是测试缺口，不该混在待测里让 owner 以为是「要不要测」。
    // 写入闸（看不懂的 finding 定不了）：owner 拍板前必问的四件事 ——
    // 性质（bug / 设计 / 用例自己的问题…）、影响范围、为什么（读懂要知道的那件事）、选项+后果+推荐 ——
    // 缺一样或人话区混着代码标识就不收。代码标识、断言原文放 --detail。
    // --finding Fxx = 改写已有的一条（补字段 / 被 owner 退回后重写），不另开一条 —— 另开就是更正链。
    plan.findings ||= [];
    const fields = {};
    for (const k of ['what', 'detail', 'decide', 'kind', 'impact', 'why', 'recommend']) if (opt[k] !== undefined) fields[k] = String(opt[k]);
    if (opt.option !== undefined) fields.options = [].concat(opt.option).map(parseOption);
    if (opt['owner-reason'] !== undefined) { const r = String(opt['owner-reason']); if (!OWNER_REASONS[r]) die(`--owner-reason 只能是 ${Object.keys(OWNER_REASONS).join('|')}`); fields.owner_reason = r; }
    const usage = `\n   性质 --kind ${Object.keys(FINDING_KINDS).join('|')}；写法见 docs/finding-quality.md`;
    if (opt.finding) {
      const fid = String(opt.finding);
      const f = plan.findings.find(x => x.id === fid) || die(`${demand} 里没有 ${fid}`);
      if (f.decided_by) die(`${fid} owner 已经定过（${f.decided_by}），不再改写`);
      const next = { ...f, ...fields, rewritten_at: new Date().toISOString() };
      const bad = findingProblems(next);
      if (bad.length) die(`${fid} 改写后还不合格：\n   · ${bad.join('\n   · ')}${usage}`);
      // 旧写法留底：改写是为了让 owner 读懂，不是抹掉当时记下的东西
      const was = Object.fromEntries(Object.keys(fields).filter(k => f[k] !== undefined && JSON.stringify(f[k]) !== JSON.stringify(fields[k])).map(k => [k, f[k]]));
      if (Object.keys(was).length) (f.prior ||= []).push({ at: next.rewritten_at, ...was });
      Object.assign(f, fields, { rewritten_at: next.rewritten_at });
      savePlan(ROOT, plan);
      console.log(`✎ ${fid} 已改写${f.bounced ? '（owner 退回的那句已回应）' : ''}`);
      return;
    }
    const f = { id: `F${plan.findings.length + 1}`, ...fields, at: new Date().toISOString(), decided_by: null, decision: null };
    if (!f.decide) die('缺 --decide：要 owner 定什么（一句问句）');
    { const g = AG.askCheck(ROOT, demand, `${f.what || ''} ${f.decide}`, { plan, blockers: readBlockers(ROOT, demand), notMine: opt['not-mine'] });
      if (!g.ok) die(`这件事不该问 owner：${g.msg}`); if (g.overrode) f.not_mine = String(opt['not-mine']); }
    const bad = findingProblems(f);
    if (bad.length) die(`这条 finding owner 读不懂 / 定不了，先补：\n   · ${bad.join('\n   · ')}${usage}`);
    plan.findings.push(f);
    savePlan(ROOT, plan);
    console.log(`🔻 ${f.id} 已记下 —— 等 owner 定：${f.decide}`);
    return;
  }
  // ---- plan bounce：owner 说「看不懂」，把这条退回执行者重写 ----
  // 看不懂的 finding 硬定 = 定错。退回不是拍板：不写 decided_by，只记 owner 哪里看不懂（原话）；
  // 执行者用 plan finding --finding Fxx 改写后才回到「等你定」。
  // ---- plan return：owner 看了这一版评审单说「不行」，带一句意见退回执行者改 ----
  // 退回不是批准，也不清空已批过的用例（它们照常测）；执行者照意见改了评审单（升版本）再来问。
  if (sub === 'return') {
    if (plan.approved_at) die(`${demand} 评审单 v${plan.revision} 已经批过了，没有可退回的`);
    const by = opt.by ? String(opt.by) : die('缺 --by <谁退回的>');
    if (SELF_DECIDER.test(by)) die(`--by ${by} 是执行者自己。退回是 owner 的决定：你觉得评审单该改，直接改（plan add-case …），改完请他批`);
    const quote = String(opt.quote || die('缺 --quote "<他的意见，原话>"'));
    // 未批准时改评审单不升版本，所以「改过没有」看改动面的指纹，不看版本号
    plan.returned = { by, quote, at: new Date().toISOString(), revision: plan.revision, scope: scopeFingerprint(plan) };
    (plan.history ||= []).push({ revision: plan.revision, at: plan.returned.at, by, change: `owner 退回 v${plan.revision}：${quote}` });
    savePlan(ROOT, plan);
    recordApproval(ROOT, { kind: 'plan_return', subject: demand, by, quote, detail: { revision: plan.revision } });
    console.log(`↩ ${demand} 评审单 v${plan.revision} 已退回执行者：${quote.slice(0, 80)}`);
    return;
  }
  if (sub === 'bounce') {
    const fid = String(opt.finding || die('缺 --finding <Fxx>'));
    const f = (plan.findings || []).find(x => x.id === fid) || die(`${demand} 里没有 ${fid}`);
    if (f.decided_by) die(`${fid} 已经定过（${f.decided_by}）`);
    const by = opt.by ? String(opt.by) : die('缺 --by <谁退回的>');
    if (SELF_DECIDER.test(by)) die(`--by ${by} 是执行者自己。退回是 owner 说「看不懂」；你觉得写得不清楚，直接 plan finding ${demand} --finding ${fid} 改写`);
    const quote = String(opt.quote || die('缺 --quote "<哪里看不懂，原话>"'));
    f.bounced = { by, quote, at: new Date().toISOString() };
    (f.bounce_history ||= []).push(f.bounced);
    savePlan(ROOT, plan);
    console.log(`↩ ${fid} 已退回执行者重写：${quote.slice(0, 80)}`);
    return;
  }
  // ---- plan decide：把 owner 对某条 finding 的决定写回那一条 ----
  //
  // 为什么要有：`plan finding` 只能**新建**。owner 定了之后无处可写，
  // 结果要么另开一条 finding 说「这是对 Fxx 的答复」（台账越来越长、读的人分不清哪条还没定），
  // 要么只活在聊天记录里（下次又问一遍已定的事）。
  // 决定必须写回它回答的那一条，并且**原话照抄** —— 复述会在传递中走样。
  //
  // 漏存的几种样子（一个真实需求的上百条 finding 里实测）：owner 在聊天里回了，执行者照着做了却没记；
  // 记成了执行者的 settle（原话变成复述、没有 by）；记进评审单 history；一句话回了好几条只记了一条；
  // 「按你建议来」没记下当时推荐的是哪个选项，推荐后来改写了就对不上。所以：
  // --finding 可以一次给多条（一句话回了几条）；--option 把选中的那项连同后果原样快照进来；
  // --by 不能是执行者自己；每次拍板另记一条进 SQLite 审批表（谁、哪条、原话），评审单被覆盖也查得回来。
  if (sub === 'decide') {
    const fids = String(opt.finding || die('缺 --finding <Fxx>（一句话回了几条就 --finding F1,F2）')).split(',').map(x => x.trim()).filter(Boolean);
    const fs = fids.map(id => (plan.findings || []).find(x => x.id === id) || die(`${demand} 里没有 ${id}`));
    const by = opt.by ? String(opt.by) : die('缺 --by <谁定的> —— 决定是有人拍板的');
    if (SELF_DECIDER.test(by)) die(`--by ${by} 是执行者自己。owner 没定的事不能用 decide 记：不用他定的用 plan settle ${demand} --finding <Fxx> --kind executor --note "…"`);
    const quote = String(opt.quote || die('缺 --quote "<原话>" —— 照抄，别复述'));
    const pick = opt.option === undefined ? null : String(opt.option);
    if (pick !== null && fs.length > 1) die('--option 只能配一条 finding：几条选的不一样，分开 decide');
    const at = new Date().toISOString();
    for (const f of fs) {
      let chosen = null;
      if (pick !== null) {
        const ops = f.options || [];
        if (pick === 'recommend') {
          if (!f.recommend) die(`${f.id} 没写推荐，--option recommend 对不上任何一项；给选项序号 1..${ops.length}`);
          chosen = { recommend: f.recommend };
        } else {
          const i = Number(pick);
          if (!Number.isInteger(i) || i < 1 || i > ops.length) die(`--option 是选项序号 1..${ops.length} 或 recommend（${f.id} 的选项：${ops.map((o, k) => `${k + 1}. ${o.label}`).join('；') || '无'}）`);
          chosen = { index: i, ...ops[i - 1] };
        }
      }
      Object.assign(f, { decided_by: by, decision: quote, decided_at: at, ...(chosen ? { decision_option: chosen } : {}) });
      if (fs.length > 1) f.decision_with = fids.filter(x => x !== f.id);
      if (opt.note) f.decision_note = String(opt.note);
      delete f.settled;   // owner 的回答盖过执行者此前的收口
    }
    savePlan(ROOT, plan);
    recordApproval(ROOT, { kind: 'finding', subject: demand, by, quote, detail: { findings: fids, option: pick } });
    console.log(`✅ ${fids.join('、')} 已定（${by}）：${quote.slice(0, 80)}${quote.length > 80 ? '…' : ''}`);
    const left = (plan.findings || []).filter(x => !x.decided_by && !x.settled).length;
    console.log(`   还有 ${left} 条等 owner 定`);
    return;
  }
  // ---- plan unexec：判了不可执行的用例怎么处理 —— 执行者定（用例的生成、升级、替代、退役归执行者管，12-01 用户定的）----
  // keep 保留补齐 | superseded 已被评审单里另一条替代（这条退役，后面的需求不再复用） | drop 这次验不了（报告列为没覆盖）。
  // 移出 / 替代：评审单升版本、不清批准（只减不加），写进修订历史和「AI 自动改范围」，owner 在需求页看得到、可推翻。
  // owner 在聊天里自己说了怎么办的，带 --by <他> --quote "<原话>" 记成他的决定
  if (sub === 'unexec') {
    const name = opt.case ? String(opt.case) : die('缺 --case <用例>');
    const choice = String(opt.choice || ''); if (!['drop', 'superseded', 'keep'].includes(choice)) die('--choice 只能是 keep（保留，补齐后再跑）| superseded（已被评审单里另一条替代）| drop（这次验不了）');
    const why = String(opt.why || '').trim(); if (why.length < 6) die('缺 --why "<为什么这么处理>"：会写进需求页的改动记录，owner 看得到');
    plainOrDie('处理理由（--why）', why);
    const by = opt.by ? String(opt.by) : 'executor', owner = !SELF_DECIDER.test(by);
    if (owner && !opt.quote) die(`--by ${by}：记成 owner 的决定要带 --quote "<他的原话>"；是你自己定的就别写 --by`);
    const quote = owner ? String(opt.quote) : null;
    if (!plan) die(`需求 ${demand} 没有评审单`);
    if (!planCases(plan).has(name)) die(`${name} 不在 ${demand} 的评审单里`);
    const c = tryLoadCase(name); if (!c?.unexecutable) die(`${name} 没判不可执行，不用处理（判：acceptkit clarify ${name} --unexecutable --why … --fix …）`);
    const replacedBy = opt['replaced-by'] ? String(opt['replaced-by']).trim() : null;
    if (choice === 'superseded') {
      if (!replacedBy) die('--choice superseded 要写 --replaced-by <替代它的用例>：说不出哪条替代了它，就不算替代');
      if (!tryLoadCase(replacedBy)) die(`--replaced-by ${replacedBy} 对应的用例不存在`);
      if (!planCases(plan).has(replacedBy)) die(`${replacedBy} 不在 ${demand} 的评审单里：替代它的那条要在这次验收里，先 plan add-case 加进来`);
    }
    const at = new Date().toISOString();
    (plan.unexec ||= {})[name] = { choice, ...(replacedBy ? { replaced_by: replacedBy } : {}), by, ...(quote ? { quote } : {}), why_choice: why, at, why: String(c.unexecutable.why || c.unexecutable) };
    if (choice !== 'keep') {
      for (const s of plan.surfaces || []) { s.reuse = (s.reuse || []).filter(x => x !== name); s.new = (s.new || []).filter(x => x !== name); }
      plan.revision = (plan.revision || 1) + 1;
      const change = choice === 'superseded' ? `移出 ${name}（已被 ${replacedBy} 替代，退役）：${why}` : `移出 ${name}（这次验不了，列为没覆盖）：${why}`;
      (plan.history ||= []).push({ revision: plan.revision, at, by: owner ? by : null, change });
      plan.notices = [...(plan.notices || []), { at, case: name, tier: 'scope', why, rules: ['unexec'], changes: [change], reset: [] }].slice(-200);
      if (choice === 'superseded') {
        const raw = JSON.parse(readFileSync(c._path, 'utf8'));
        (raw.clarified ||= []).push({ at, run: null, what: `退役用例（${demand}，被 ${replacedBy} 替代）`, before: raw.retired || null });
        raw.retired = { at, by, why, replaced_by: replacedBy, demand };
        writeFileSync(c._path, JSON.stringify(raw, null, 2) + '\n');
      }
    }
    savePlan(ROOT, plan);
    if (owner) recordApproval(ROOT, { kind: 'unexec', subject: demand, by, quote, detail: { case: name, choice, ...(replacedBy ? { replaced_by: replacedBy } : {}) } });
    if (JSON_MODE) return planStateCard(demand, plan);
    console.log(choice === 'superseded' ? `✅ ${name} 被 ${replacedBy} 替代，移出 ${demand} 并退役（v${plan.revision}，批准不变）`
      : choice === 'drop' ? `✅ ${name} 移出 ${demand}，报告列为没覆盖（v${plan.revision}，批准不变）`
      : `✅ ${name} 保留：补齐后 clarify ${name} --executable 再跑`);
    return;
  }
  // ---- plan follow：执行者照 owner 的答复（定了的 finding、答了的提问）做完了，记下做了什么 ----
  if (sub === 'follow') {
    const ids = String(opt.id || die('缺 --id F3,Q2（照着做完的那几件）')).split(',').map(x => x.trim()).filter(Boolean);
    const note = String(opt.note || '').trim(); if (note.length < 4) die('缺 --note "<照答复做了什么>"（什么都不用做也写一句为什么）');
    const at = new Date().toISOString();
    for (const id of ids) {
      if (/^Q\d+$/.test(id)) { try { AG.followAsk(ROOT, demand, id, note); } catch (e) { die(e.message); } continue; }
      const f = (plan?.findings || []).find(x => x.id === id) || die(`${demand} 里没有 ${id}`);
      if (!f.decided_by) die(`${id} owner 还没定，没什么可照着做的`);
      f.followed = { note, at };
    }
    if (ids.some(id => !/^Q\d+$/.test(id))) savePlan(ROOT, plan);
    if (JSON_MODE) return { kind: 'followed', demand, ids, note };
    console.log(`✓ ${ids.join('、')} 照答复做完：${note.slice(0, 80)}`);
    return;
  }
  // ---- plan settle：执行者把「其实不用 owner 定」的 finding 收口 ----
  //
  // 「等你定」里混着执行者自己的更正链（一个根因六次更正，每次都另开一条）、已被后来查实的事实回答掉的问题、
  // 以及执行者自己的活。全都摆给 owner = 他要在重复和噪音里找真正要拍板的那几条。
  // 收口不是替 owner 拍板：写的是 settled（执行者、带理由、可指向接手的那条），不碰 decided_by；
  // 看板照样列出来、标「执行者已收口（owner 可推翻）」。owner 不认可 → plan decide 直接改判，或 --undo 放回。
  if (sub === 'settle') {
    const fid = String(opt.finding || die('缺 --finding <Fxx>'));
    const f = (plan.findings || []).find(x => x.id === fid) || die(`${demand} 里没有 ${fid}`);
    if (opt.undo) { delete f.settled; savePlan(ROOT, plan); console.log(`↩ ${fid} 放回「等 owner 定」`); return; }
    if (f.decided_by) die(`${fid} owner 已经定过（${f.decided_by}），不用收口`);
    const KINDS = { superseded: '被后面的 finding 更正 / 取代', answered: '问题已被查实的事实回答', executor: '执行者自己的活，不需要 owner 选' };
    const kind = String(opt.kind || die(`缺 --kind ${Object.keys(KINDS).join('|')}`));
    if (!KINDS[kind]) die(`--kind 只能是 ${Object.keys(KINDS).join(' / ')}`);
    const ref = opt.ref ? String(opt.ref) : null;
    if (kind === 'superseded' && !ref) die('superseded 要给 --ref <接手的那条 Fxx> —— owner 要知道该去读哪条');
    if (ref) {
      // 引用提问台账（Qn）：要 owner 定的那半转成了提问
      const q = /^Q\d+$/.test(ref) ? AG.loadAsks(ROOT, demand).find(x => x.id === ref) : null;
      const r = q ? { at: q.at } : (plan.findings || []).find(x => x.id === ref) || die(`${demand} 里没有 ${ref}（finding 编号 Fn，或提问编号 Qn：acceptkit ask list ${demand}）`);
      if (ref === fid) die('--ref 不能指向自己');
      if (kind === 'superseded' && Date.parse(r.at || 0) < Date.parse(f.at || 0)) die(`${ref} 比 ${fid} 早，不能取代它`);
    }
    const note = String(opt.note || die('缺 --note "<为什么不用 owner 定>" —— owner 要能复核'));
    // answered 只给「查实的事实」用，要指得出事实在哪：一个运行，或 owner 已经 decide 过的那条。
    // owner 在聊天里的回答不是事实，是拍板：走 plan decide 记原话。以前这里收进了一批 owner 的回答，原话全丢了。
    if (kind === 'answered') {
      const ev = opt.evidence ? String(opt.evidence) : null;
      const refDecided = ref && (plan.findings || []).find(x => x.id === ref)?.decided_by;
      if (!ev && !refDecided) die(`answered 要指出事实在哪：--evidence <运行 id>，或 --ref 一条 owner 已经定过的 Fxx。\n   是 owner 回答的：acceptkit plan decide ${demand} --finding ${fid} --by <他> --quote "<原话>"`);
      if (ev && !existsSync(join(ROOT, 'runs', ev))) die(`--evidence ${ev} 不是一个运行`);
    }
    f.settled = { kind, ref, note, at: new Date().toISOString(), ...(opt.evidence ? { evidence: String(opt.evidence) } : {}) };
    savePlan(ROOT, plan);
    console.log(`☑ ${fid} 已收口（${KINDS[kind]}${ref ? ` → ${ref}` : ''}）：${note.slice(0, 80)}`);
    const left = (plan.findings || []).filter(x => !x.decided_by && !x.settled).length;
    console.log(`   还有 ${left} 条等 owner 定（owner 不认可：acceptkit plan settle ${demand} --finding ${fid} --undo）`);
    return;
  }
  // ---- plan review：给人读的评审稿 ----
  //
  // 为什么要和 `plan show` 分开（它是帮没参与执行的人理解这次需求测了什么）：
  // `show` 是**执行者的自检面** —— 它要把每个改动面点名的用例名、用到的操作、硬错警告全列出来，
  // 因为那是机器判「够不够格开跑」的依据。但那份东西给**没参与执行的人**读是失败的：
  // 一屏 37 个用例名换不来「这次到底测了什么」的理解（铁律 0.06 抓过同一个病的三个变体）。
  //
  // `review` 换成读者的顺序：先说这次动了什么（人话），再说因此补了什么（叙述式概括，**不列用例名**），
  // 然后挑几条真实断言展开，让前面的概括落地。最后才是缺口与待定。
  //
  // 🔴 highlight 一律取**断言原文**（title / observe 规格 / why），不另写一段解释：
  // 自己写的解释只能证明「我理解我自己的话」，读者要的是「这条用例实际会判什么」。
  if (sub === 'review') {
    const want = Number(opt.highlights || 6);
    const stat = name => {
      try {
        const c = loadCase(name);
        const es = allExpects(c);
        // 占位判定：标题或断言里还留着模板文字 —— 这种「点名了但没写」在列清单的视图里看不出来，
        // 叙述式一展开就露馅（实测揪出过一条模板没填的用例）。
        // 🚨 只认**生成器留下的字面模板串**，不认泛词。
        // 实测：原来把裸「占位」和裸「TODO」也算上，于是
        // 一条正常用例被误判成占位 —— 它那条断言里的「占位」说的是
        // 消息模板里的 %{} **格式占位符**，是业务术语。同形不同义。
        // 判据只能是模板自己写死的那几个串（「TODO 标题」「预期a（如：」「<填…>」）。
        const tmpl = /TODO\s*标题|XXX\s*标题|预期[a-z]（如[：:]|<填[^>]*>/i;
        const placeholder = tmpl.test(String(c.title || '')) || es.some(e => tmpl.test(String(e.assert || e.title || '')));
        return { ok: true, name, title: c.title || name, n: es.length, es, placeholder,
                 platform: c.platform, host: c.host, note: c.android_note || c.note || '' };
      } catch { return { ok: false, title: name, n: 0, es: [] }; }
    };
    const surfaces = (plan.surfaces || []).map(sf => {
      const names = [...(sf.reuse || []), ...(sf.new || [])];
      const cs = names.map(stat);
      return { sf, cs, cases: cs.length, asserts: cs.reduce((a, b) => a + b.n, 0),
               missing: cs.filter(c => !c.ok).map(c => c.title),
               placeholders: cs.filter(c => c.ok && c.placeholder).map(c => c.name) };
    });
    const totC = surfaces.reduce((a, b) => a + b.cases, 0);
    const totA = surfaces.reduce((a, b) => a + b.asserts, 0);
    // 人话那一句：优先 surface.plain（作者写的），否则取 change 的第一句（截到第一个句号/换行）
    const plain = sf => String(sf.plain || sf.change || '').split(/\n|。/)[0].trim();
    const L = [];
    L.push(`# ${plan.title}`);
    L.push(`## 用例评审稿 · ${demand} v${plan.revision}${plan.approved_at ? `（已批准 · ${plan.approved_by}）` : '（未批准）'}`);
    L.push('');
    L.push(`这次动了 ${surfaces.length} 块，为此备了 ${totC} 条用例 / ${totA} 条断言。`);
    L.push(`下面按「改了什么 → 所以验什么 → 具体长什么样」讲，不列用例名清单。`);
    L.push('');
    L.push(`## 一、这次动了什么`);
    L.push('');
    surfaces.forEach(({ sf }, i) => L.push(`${i + 1}. ${plain(sf)}`));
    L.push('');
    L.push(`## 二、所以备了哪些用例`);
    L.push('');
    for (const { sf, cases, asserts, cs, placeholders } of surfaces) {
      const kinds = [];
      if ((sf.reuse || []).length) kinds.push(`复用存量 ${sf.reuse.length} 条`);
      if ((sf.new || []).length) kinds.push(`本轮新建 ${sf.new.length} 条`);
      // 不重复第一节那整句（读者刚读过）：这里只给短标签 + 数量 + 为什么够
      L.push(`**${sf.label || sf.id}**　${kinds.join(' · ')}，合计 ${asserts} 条断言。`);
      // why 的第一句 = 为什么这些就够了
      const why = String(sf.why || '').split(/\n/)[0].trim();
      if (why) L.push(`　为什么这些够：${why}`);
      if ((placeholders || []).length) L.push(`　🚨 其中 ${placeholders.length} 条还是**模板占位**（标题/断言里留着模板文字），等于这一面实际没有判据：${placeholders.join(', ')}`);
      // 怎么触发：批的不只是验什么，还有用什么方式测。注入的只验了判定那一段，说不清的不算真实
      { const ops = loadOps(), t = { real: 0, 'mock-global': 0, injected: 0, unknown: 0 };
        cs.filter(x => x.ok).forEach(x => { try { caseInputs(loadCase(x.name), ops, loadConfigSets(ROOT)).forEach(y => t[y.from]++); } catch { /* 读不了的用例上面已列 */ } });
        const n = t.real + t['mock-global'] + t.injected + t.unknown;
        if (n) L.push(`　怎么触发：${t.real} 条走真实路径，${t['mock-global']} 条只 mock 全局信号，${t.injected} 条直接注入（只验了判定那一段），${t.unknown} 条说不清${t.injected && !t.real && !t['mock-global'] ? ' —— 🚨 这一面在真实路径上一次都没触发过' : ''}`); }
      L.push('');
    }
    L.push(`## 三、挑几条展开（让上面那些话落地）`);
    L.push('');
    L.push(`以下每条都是用例里的**原话**，不是复述 —— 读它就知道这条用例实际会判什么。`);
    L.push('');
    const picked = [], noObs = [];
    for (const { sf, cs } of surfaces) {
      const names = String(sf.highlight || '').split(',').map(x => x.trim()).filter(Boolean);
      const pool = names.length ? cs.filter(c => names.includes(c.name) || names.includes(c.title)) : cs;
      // 占位用例不配当 highlight —— 拿模板文字当「让人更懂」的例子是反效果
      const real = pool.filter(c => c.ok && !c.placeholder);
      // 自动挑：带 observe 的优先（有机判判据），再按 why 的长度取信息量最大的一条
      // 🔴 只挑**带 observe** 的断言：没有机判判据的条目摆出来，读者看到的是「人判」两个字，
      // 等于没解释任何东西（第一版挑出来的大多如此）。这一面若一条都没有，
      // 就不出 highlight，而在第四节把它点名 —— 「这一面没有机器可判的判据」本身是要让人看见的事。
      const withObs = (real.length ? real : pool.filter(c => c.ok))
        .flatMap(c => c.es.map(e => ({ c, e }))).filter(x => x.e.observe);
      const cand = withObs.sort((a, b) => String(b.e.why || '').length - String(a.e.why || '').length)[0];
      if (cand) picked.push({ sf, ...cand });
      else noObs.push(sf.label || sf.id);
    }
    for (const { sf, c, e } of picked.slice(0, want)) {
      L.push(`### ${c.title}`);
      L.push(`　（这一面：${plain(sf)}）`);
      L.push(`　**断言 ${e.id}**：${e.assert || e.title || '(无标题)'}`);
      if (e.why) L.push(`　为什么这么判：${e.why}`);
      const o = e.observe;
      if (o) {
        L.push(`　判据面：\`${o.op}\`${o.params?.module ? `（${o.params.module}）` : ''}`);
        for (const ck of (o.checks || []).slice(0, 2))
          L.push(`　　· 取 \`${ck.pick}\`，要求 ${JSON.stringify(ck.predicate)}${ck.why ? ` —— ${ck.why}` : ''}`);
        const gs = Array.isArray(o.guard) ? o.guard : (o.guard ? [o.guard] : []);
        for (const g of gs.slice(0, 1))
          L.push(`　　· 前提（不成立就记 blocked，不记 fail）：取 \`${g.pick}\`，要求 ${JSON.stringify(g.predicate)}`);
      } else {
        L.push(`　判据面：无 observe —— 人判（看这条的 why 与证据要求）`);
      }
      L.push('');
    }
    L.push(`## 四、还缺什么 / 还等什么`);
    L.push('');
    const miss = surfaces.flatMap(x => x.missing);
    if (miss.length) L.push(`- ⚠️ ${miss.length} 条点名了但文件不在：${miss.join(', ')}`);
    const ph = surfaces.flatMap(x => x.placeholders || []);
    if (ph.length) L.push(`- 🚨 ${ph.length} 条是模板占位、还没真写（点名了≠有判据）：${ph.join(', ')}`);
    // 🚨 findings 是**追加式的调查记录**，不是待决清单：里面大量条目已被后续记录推翻、
    // 作废或当场解决（实测：几十条里真正待定的只有最后几条）。
    // 第一版把全部未 decided 的都列成「等 owner 定」，读者会被淹，而且是错的 ——
    // 「没写 decided_by」不等于「还要人定」。
    // 口径改成：只列最近 --findings N 条（缺省 8，按记录顺序取尾部 = 本轮新立的），
    // 并把总数与这个取法明说，不假装那是全部待决项。
    const allF = (plan.findings || []).filter(f => !f.decided_by && !f.settled);   // 执行者已收口的（plan settle）不算待定
    const fn = Number(opt.findings || 8);
    const fs = allF.slice(-fn);
    if (allF.length) {
      L.push(`- 待定项：findings 共 ${plan.findings.length} 条（追加式调查记录，其中大半已被后续条目推翻或当场解决 —— 「没写 decided_by」不等于「还要人定」）。`);
      L.push(`　下面只列**最近 ${fs.length} 条**（本轮新立的）。全部见 \`acceptkit plan show ${demand}\`：`);
      for (const f of fs) L.push(`　- **${f.id}** ${String(f.what).split(/\n/)[0].slice(0, 100)}\n　　要定：${String(f.decide).split(/\n/)[0].slice(0, 140)}`);
    }
    if (noObs.length) L.push(`- ⚠️ ${noObs.length} 个改动面没有带机判判据（observe）的断言，只能人判：${noObs.join(', ')}`);
    if (!plan.approved_at) {
      const { added, removed } = planDelta(plan), ok = approvedCases(plan).size;
      L.push(!ok ? `- 评审单未批准，一条也开不了跑：\`acceptkit plan approve ${demand} --by <谁> --quote "<原话>"\``
        : `- 这一版相对上次批准：${[added.length && `新加 ${added.join('、')}`, removed.length && `摘掉 ${removed.join('、')}`].filter(Boolean).join('；') || '用例没变'}。`
          + `只有新加的等批准，已批过的 ${ok} 条照常在测：\`acceptkit plan approve ${demand} --by <谁> --quote "<原话>"\``);
    }
    const text = L.join('\n') + '\n';
    if (opt.out) { writeFileSync(String(opt.out), text); console.log(`📄 评审稿 → ${opt.out}（${text.split('\n').length} 行）`); }
    else console.log(text);
    return;
  }
  if (sub === 'check' || sub === 'show') {
    const { errs, warns } = checkPlan(plan, opsIndexForPlan(), knownCaseNames());
    errs.push(...planPlatformErrors(plan));
    const pq = planQuality(plan); errs.push(...pq.errs); warns.push(...pq.warns);
    // 等 owner 定、但写得 owner 读不懂 / 定不了的 finding：执行者的待办，不是 owner 的
    const unclear = (plan.findings || []).filter(f => !f.decided_by && !f.settled).map(f => [f.id, findingProblems(f)]).filter(([, b]) => b.length);
    if (unclear.length) warns.push(`${unclear.length} 条待定 finding 写得 owner 定不了（看板里排在「执行者待补写」）：`
      + unclear.slice(0, 5).map(([id, b]) => `\n       ${id}：${b[0]}${b.length > 1 ? ` 等 ${b.length} 处` : ''}`).join('') + (unclear.length > 5 ? `\n       …` : ''));
    const delta = planDelta(plan);
    console.log(`📋 ${demand} 用例评审单 v${plan.revision}${plan.approved_at ? `（已批准 · ${plan.approved_by} · ${plan.approved_at.slice(0, 16).replace('T', ' ')}）` : '（⚠️ 未批准）'}`);
    console.log(`   ${plan.title}\n`);
    if (!plan.approved_at && approvedCases(plan).size)
      console.log(`   相对上次批准：${[delta.added.length && `新加 ${delta.added.join(' ')}（等批准）`, delta.removed.length && `摘掉 ${delta.removed.join(' ')}`].filter(Boolean).join('；') || '用例没变'}；已批过的 ${approvedCases(plan).size} 条照常跑\n`);
    for (const s of plan.surfaces) {
      console.log(`  ${s.id}  ${s.change}`);
      if ((s.reuse || []).length) console.log(`       引用存量：${s.reuse.join(' ')}`);
      if ((s.new || []).length)   console.log(`       本轮新建：${s.new.join(' ')}`);
      if ((s.ops || []).length)   console.log(`       用到操作：${s.ops.join(' ')}`);
    }
    if ((plan.findings || []).length) {
      console.log(`\n  行为变更 / 产品决策（${plan.findings.length} 条）—— 不是测试项，要 owner 定：`);
      for (const f of plan.findings) console.log(`  ${f.id}  ${f.what}\n       ${f.detail}\n       要你定：${f.decide}${f.decided_by ? `\n       已定：${f.decided_by} —— ${f.decision}` : ''}`);
    }
    if (plan.history.length) { console.log(`\n  修订历史：`); for (const h of plan.history) console.log(`   v${h.revision} ${h.at.slice(0, 10)} ${h.by || ''} ${h.change}`); }
    const edits = caseEdits(ROOT, CASES, plan);
    if (edits.length) {
      console.log(`\n  ↻ ${edits.length} 条用例在批准后被改过内容 —— acceptkit plan recheck ${demand} --why ".."：`);
      for (const x of edits) console.log(`   ${{ judge: '· 判法改了（记下后旧结论作废重测）', scope: '· 验的范围变了（记下后需求页列给 owner 看）', unknown: '· 分不出（没留底稿）' }[x.tier] || '· 直接通过'}  ${x.case}${x.changes.length ? '：' + x.changes.map(c => c.what).join('；') : ''}`);
    }
    { const recent = (plan.notices || []).slice(-10);
      if (recent.length) { console.log(`\n  最近的用例改动（已记下）：`); for (const n of recent) console.log(`   ${n.at.slice(0, 16).replace('T', ' ')} ${n.case}${n.acked_by ? `（${n.acked_by} 认了）` : n.rules?.length ? `（自动批准 ${n.rules.join(' ')}）` : '（事后通知）'}：${n.changes.join('；') || '—'} —— ${n.why}`); } }
    { const unc = uncoveredState(plan);
      if (unc.all.length) {
        console.log(`\n  稳定性边界（未覆盖处置）：已兜底/已闭环 ${unc.closed.length} · 未收口盲区 ${unc.open.length}${unc.legacy.length ? ` · 待结构化旧文本 ${unc.legacy.length}` : ''}`);
        for (const u of unc.open) console.log(`   ⚠️  ${u.surface}/${u.id || '?'} [${UNCOVERED_DISPOSITIONS[u.disposition] || u.disposition}${u.ref ? ` · ${u.ref}` : ''}] ${u.what}${u.impact ? `（后果：${u.impact}）` : ''}`);
      } }
    if (warns.length) { console.log(`\n  ⚠️  ${warns.length} 处提示：`); for (const w of warns) console.log(`   · ${w}`); }
    if ((plan.surfaces || []).some(s => (s.new || []).length)) { console.log(`\n  评审时逐条问新建用例（机器判断不了）：`); for (const q of QUESTIONS) console.log(`   ? ${q}`); }
    { const ag = planAssessGate(plan, 'tool');
      console.log(`\n  事前评价（已落库；批准时按它卡）：`);
      for (const a of ag.res) console.log(`   ${GATE_MARK[a.gate]} ${a.case}　${a.total} 分　` + Object.entries(a.per).map(([d, v]) => `${AS.DIM_LABEL[d]}${v}`).join(' '));
      if (ag.refuse) errs.push(ag.refuse); }
    if (errs.length) { console.error(`\n  ❌ ${errs.length} 处硬错，评审单不合格：`); for (const e of errs) console.error(`   · ${e}`); process.exit(1); }
    else console.log(`\n  ✅ 评审单自检通过${plan.approved_at ? '' : ` —— 下一步请批准人本人确认：acceptkit plan approve ${demand} --by <谁批的> --quote "<批准人的原话>"`}`);
    return;
  }
  if (sub === 'approve') {
    const by = opt.by ? String(opt.by) : die('缺 --by <谁批的> —— 评审是有人拍板的，不能是「系统自己批的」');
    const delegated = SELF_DECIDER.test(by);
    const delegatedBy = opt['delegated-by'] ? String(opt['delegated-by']) : '';
    const delegationQuote = opt['delegation-quote'] ? String(opt['delegation-quote']) : '';
    const delegationScope = opt['delegation-scope'] ? String(opt['delegation-scope']) : '';
    if (delegated) {
      if (!delegatedBy || SELF_DECIDER.test(delegatedBy) || !delegationQuote || !delegationScope)
        die('执行者批准须同时提供 --delegated-by <用户>、--delegation-quote "<授权原话>"、--delegation-scope <适用范围>');
    } else if (delegatedBy || delegationQuote || delegationScope) {
      die('用户本人批准时不得填写代理授权字段');
    }
    const { errs } = checkPlan(plan, opsIndexForPlan(), knownCaseNames());
    errs.push(...planPlatformErrors(plan), ...planQuality(plan).errs);
    // 留着 not_covered 的旧单子在 checkPlan 里就是硬错，上面已拒；这里不再指向已废弃的 set-pending
    // 拒收的话直接列出是哪几处：只说「N 处硬错」，执行者还得另跑 plan check / validate 去找（12-08 跑分反馈）
    if (errs.length) die(`评审单还有 ${errs.length} 处硬错，不能批：\n${errs.slice(0, 8).map(e => `   · ${e}`).join('\n')}${errs.length > 8 ? `\n   …（共 ${errs.length} 处，acceptkit plan check ${demand} 看全部）` : ''}`);
    // 事前评价卡口（从库里取，现评现存）：有未处置的拦截项不批
    const ag = planAssessGate(plan, 'tool');
    if (ag.refuse) die(`评审单不能批 —— ${ag.refuse}`);
    // 批准必须带批准人的原话：Agent 不能替人批准，原话是「确实有人批了」的唯一凭据。
    const quote = opt.quote ? String([].concat(opt.quote).join(' ')) : die('缺 --quote "<批准理由或用户原话>"');
    // 审批记录写清这次批的是哪些变化（相对上次批准加了 / 摘了哪些用例）：一张单子批过好几版，
    // 每版只批它的增量，事后要能回答「这条用例是哪一次、谁、凭哪句原话批进来的」
    const { added, removed } = planDelta(plan), first = !approvedCases(plan).size;
    plan.approved_by = by; plan.approved_at = new Date().toISOString(); plan.approved_quote = quote;
    if (delegated) plan.delegation = { by: delegatedBy, quote: delegationQuote, scope: delegationScope };
    else delete plan.delegation;
    delete plan.returned;   // 批了就不再是「退回待改」
    plan.fingerprints = caseFingerprints(CASES, plan);   // 钉住用例内容，之后改了要显形；键 = 批过的用例
    saveSnapshots(ROOT, CASES, plan, Object.keys(plan.fingerprints));   // 留底稿：之后改了能分出按哪条自动批准规则记
    savePlan(ROOT, plan);
    recordApproval(ROOT, { kind: 'plan', subject: demand, by, quote, detail: { revision: plan.revision, added, removed,
      ...(delegated ? { delegation: plan.delegation } : {}),
      assessments: Object.fromEntries(ag.res.map(a => [a.case, { id: a.id, score: a.total, gate: a.gate }])) } });
    console.log(`✅ ${demand} 评审单 v${plan.revision} 已批准（${by}）—— 现在可以 acceptkit run 了`);
    console.log(first ? `   放行的用例：${[...planCases(plan)].join(' ')}`
      : `   这次放行：${added.join(' ') || '（没有新加用例）'}${removed.length ? `；摘掉：${removed.join(' ')}` : ''}`);
    return;
  }
  if (sub === 'recheck') {
    // 执行期发现用例要改（「是不是要更新用例」）—— 改完走这条重新钉指纹。
    // 🔴 **不清空批准**。用例是有唯一 id 的资产，需求 ref 的是 id，
    //    一个需求的用例只评审一次；改测试取值属于资产内容修订，不是需求范围变更。
    //    这里只做三件事：升 revision、把「谁在什么时候为什么改的」记进 history、重钉指纹。
    // 批准后的改动按自动批准标准（plan-gate AUTO_RULES）记下，不找 owner：他批的是「验什么」，批过就作数。
    // 执行者写清为什么改；判法或断言原文改了的，最新一轮里这几条的旧结论作废、按新判法重测（防判松靠重测 + 复核）
    const only = opt.case ? new Set(String(opt.case).split(',')) : null;
    const edits = caseEdits(ROOT, CASES, plan).filter(x => !only || only.has(x.case));
    if (!edits.length) { console.log(`✅ ${demand}: 用例内容与批准时一致，没有改动`); return; }
    if (!opt.why) die(`${edits.length} 条用例在批准后被改过：${edits.map(x => x.case).join(', ')}\n   记下改动必须带 --why "<为什么改>"`);
    const why = String(opt.why), now = new Date().toISOString();
    plainOrDie('修订理由（--why）', why);
    const resets = [];
    for (const x of edits) {
      if (!(x.reset || []).length) continue;
      const latest = existsSync(RUNS) ? readdirSync(RUNS).map(d => { let r = null; try { r = JSON.parse(readFileSync(join(RUNS, d, 'result.json'), 'utf8')); } catch { /* 不是运行目录 */ } return r && !r.superseded_by && r.case === x.case && (r.demand?.id || r.demand) === demand ? { d, r } : null; })
        .filter(Boolean).sort((p, q) => (q.r.run_seq || 0) - (p.r.run_seq || 0))[0] : null;
      if (!latest) continue;
      const voided = [], now0 = new Map(); walk(loadCase(x.case).tree, n => { for (const e of n.expect || []) now0.set(e.id, e); });
      // 只作废按旧判法得来的：执行者常常先改判法、按新判法测过了才来记，那些结论不该白测
      for (const id of x.reset) { const v = latest.r.results?.[id]; if (!v || v.status === 'todo' || judgedByCurrent(v, now0.get(id))) continue;
        latest.r.results[id] = { status: 'todo', actual: '', evidence: [], superseded: [...(v.superseded || []), ...(v.evidence || [])], reset: { at: now, prev: v.status, why: `批准后改了判法或断言原文（${why}）：旧结论作废，按新判法重测` } }; voided.push(`${id}（原 ${v.status}）`); }
      if (voided.length) { saveResult(latest.d, latest.r); resets.push(`${x.case} 运行 ${latest.d}：${voided.join(' ')}`); }
    }
    plan.revision += 1;
    plan.history.push({ revision: plan.revision, at: now, by: null, change: `用例内容更新（自动批准）：${edits.map(x => x.case).join(', ')} —— ${why}` });
    plan.notices = [...(plan.notices || []), ...edits.map(x => ({ at: now, case: x.case, tier: x.tier, why,
      rules: [...new Set(x.changes.map(c => c.rule).filter(Boolean))], changes: x.changes.map(c => c.what), reset: x.reset || [],
      judged: x.changes.filter(c => c.before).map(c => ({ id: c.id, before: c.before, after: c.after })) }))].slice(-200);
    // 只重钉批过的那些：指纹的键就是「批过哪些」，在这里扩进新加的用例等于替 Owner 批了它们
    const keep = Object.keys(plan.fingerprints), fp = caseFingerprints(CASES, plan, keep);
    for (const x of edits) if (keep.includes(x.case)) plan.fingerprints[x.case] = fp[x.case];
    saveSnapshots(ROOT, CASES, plan, edits.map(x => x.case).filter(n => keep.includes(n)));
    savePlan(ROOT, plan);
    const TIER_CN = { notify: '直接通过', judge: '判法改了 · 通过，旧结论作废重测', scope: '验的范围变了 · 通过，需求页列给 owner 看', unknown: '批准时没留底稿，分不出改了什么' };
    console.log(`↻ ${demand} 升到 v${plan.revision}：${edits.length} 条用例的改动按自动批准标准记下（不找 owner）`);
    for (const x of edits) console.log(`   · ${TIER_CN[x.tier] || x.tier}  ${x.case}${x.changes.length ? '：' + x.changes.map(c => c.what).join('；') : ''}`);
    if (resets.length) { console.log('   作废的旧结论（按新判法重测）：'); for (const l of resets) console.log(`     ${l}`); }
    return;
  }
  if (sub === 'uncovered') {
    const outSummary = () => {
      const unc = uncoveredState(plan);
      if (JSON_MODE) return { kind: 'uncovered', demand, open: unc.open.length, closed: unc.closed.length, legacy: unc.legacy.length, counts: unc.counts, items: unc.all };
      console.log(`🛡️ ${demand} 稳定性边界（未覆盖处置）：已兜底/已闭环 ${unc.closed.length} · 未收口盲区 ${unc.open.length}${unc.legacy.length ? ` · 待结构化旧文本 ${unc.legacy.length}` : ''}`);
      for (const u of unc.all) {
        const tag = u.legacy ? '待结构化' : `${UNCOVERED_DISPOSITIONS[u.disposition] || u.disposition}${u.ref ? ` · ${u.ref}` : ''}${u.by ? ` · ${u.by}` : ''}`;
        console.log(`   ${u.closed ? '✅' : u.legacy ? '📝' : '⚠️'} ${u.surface}${u.id ? `/${u.id}` : ''} [${tag}] ${u.what}${u.impact ? `（后果：${u.impact}）` : ''}`);
      }
      return;
    };
    if (!opt.what && !opt.accept && !opt.rm) return outSummary();
    const sid = opt.surface ? String(opt.surface) : die(`缺 --surface <S-id>（例：--surface S1）`);
    const s = (plan.surfaces || []).find(x => x.id === sid) || die(`${demand} 里没有改动面 ${sid}`);
    s.uncovered_items ||= [];
    if (opt.rm) {
      const uid = String(opt.rm);
      const before = s.uncovered_items.length;
      s.uncovered_items = s.uncovered_items.filter(x => x.id !== uid);
      if (s.uncovered_items.length === before) die(`${sid} 里没有未覆盖项 ${uid}`);
      savePlan(ROOT, plan);
      console.error(`🗑️ 已从 ${sid} 移除未覆盖项 ${uid}`);
      return outSummary();
    }
    if (opt.accept) {
      const uid = String(opt.accept);
      const item = s.uncovered_items.find(x => x.id === uid) || die(`${sid} 里没有未覆盖项 ${uid}`);
      const by = opt.by ? String(opt.by).trim() : die('签字放行须给 --by <owner>');
      if (SELF_DECIDER.test(by)) die(`--by ${by} 是执行者自己：未覆盖风险的签字放行只能由 owner 本人记录`);
      const quote = opt.quote ? String(opt.quote).trim() : die('签字放行须给 --quote "<owner 原话>"');
      Object.assign(item, { disposition: 'accepted_risk', by, quote, accepted_at: new Date().toISOString() });
      savePlan(ROOT, plan);
      recordApproval(ROOT, { kind: 'uncovered_accept', subject: demand, by, quote, detail: { surface: sid, id: uid, what: item.what } });
      console.error(`✅ ${sid}/${uid} 已由 ${by} 签字放行（accepted_risk）`);
      return outSummary();
    }
    const what = String(opt.what || '').trim() || die('缺 --what "<具体没覆盖什么>"');
    const disp = String(opt.disposition || '').trim();
    if (!UNCOVERED_DISPOSITIONS[disp]) die(`--disposition 只能是 ${Object.keys(UNCOVERED_DISPOSITIONS).join('|')}`);
    const ref = opt.ref ? String(opt.ref).trim() : null;
    if (disp === 'other_proof' && !ref) die('disposition=other_proof 必须给 --ref "<单测名 / 关联 MR / scope-audit 编号>"');
    if (disp === 'finding') {
      if (!ref) die('disposition=finding 必须给 --ref <Fxx>');
      if (!(plan.findings || []).some(f => f.id === ref)) die(`${demand} 里没有 finding ${ref}`);
    }
    let by = null, quote = null;
    if (disp === 'accepted_risk') {
      by = opt.by ? String(opt.by).trim() : die('disposition=accepted_risk 必须给 --by <owner>');
      if (SELF_DECIDER.test(by)) die(`--by ${by} 是执行者自己：未覆盖风险只能由 owner 本人签字放行`);
      quote = opt.quote ? String(opt.quote).trim() : die('disposition=accepted_risk 必须给 --quote "<owner 原话>"');
    }
    const maxN = s.uncovered_items.reduce((m, x) => Math.max(m, Number(String(x.id || '').slice(1)) || 0), 0);
    const entry = {
      id: `U${maxN + 1}`,
      what,
      disposition: disp,
      ...(ref ? { ref } : {}),
      ...(opt.impact ? { impact: String(opt.impact).trim() } : {}),
      ...(by ? { by, quote } : {}),
      at: new Date().toISOString(),
    };
    s.uncovered_items.push(entry);
    savePlan(ROOT, plan);
    if (disp === 'accepted_risk') recordApproval(ROOT, { kind: 'uncovered_accept', subject: demand, by, quote, detail: { surface: sid, id: entry.id, what } });
    console.error(`✅ 已记录 ${sid}/${entry.id} [${UNCOVERED_DISPOSITIONS[disp]}${ref ? ` · ${ref}` : ''}] ${what}`);
    return outSummary();
  }
  die(`未知子命令 ${sub}（new|show|review|check|approve|return|add-case|finding|decide|bounce|settle|recheck|uncovered）`);
}

// ════════════ 流水线：执行期阻塞当场上报 ════════════
function cmdBlockers({ pos }) {
  const demand = pos[0] || die('用法：acceptkit blockers <demand> [--raise | --ack <id> --answer ".." | --resolve <id> --by-me ".." | --backfill <run> | --set <id> --unlock ".."]');
  const { opt } = parseArgs(process.argv.slice(3));
  let all = readBlockers(ROOT, demand);

  if (opt.backfill) {
    // 闸上线之前记的 blocked 没有台账条目 —— 一次性倒灌进来，之后照常走 --raise
    const run = String(opt.backfill);
    const res = loadResult(run); const c = loadCase(res.case_ref || res.case);
    let n = 0;
    for (const [id, r] of Object.entries(res.results || {})) {
      if (r.status !== 'blocked') continue;
      const got = raiseBlocker(ROOT, { demand, run, caseName: res.case, expect: id,
        kind: r.blocked_kind || 'capability', text: r.actual || '', unlock: '' });
      if (got && got.run === run && got.expect === id) n++;
    }
    console.log(`📮 ${run} 倒灌 ${n} 条阻塞进 ${demand} 的台账 —— 逐条补解锁条件后再 --raise`);
    console.log(`   补解锁条件：acceptkit blockers ${demand} --set <Bn> --unlock "<owner 要做什么才解得开>"`);
    return;
  }
  if (opt.set) {
    // 一个问题常卡住好几条断言：--set B1,B2,… 一次写一组（问题、选项一样）
    const ids = String(opt.set).split(',').map(s => s.trim()).filter(Boolean);
    const group = ids.map(id => all.find(x => x.id === id) || die(`没有 ${id}`));
    // 要 owner 拍板的问题（finding-quality.mjs blockerAskProblems）：问句、为什么要问你、选项 + 后果、推荐
    if (opt.ask) { const g = AG.askCheck(ROOT, demand, String(opt.ask), { plan: loadPlan(ROOT, demand), blockers: all.filter(b => !ids.includes(b.id)), notMine: opt['not-mine'] });
      if (!g.ok) die(`这件事不该问 owner：${g.msg}`);
      if (g.overrode) for (const x of group) (x.ask ||= {}).not_mine = String(opt['not-mine']); }
    if (opt.ask || opt['why-you'] || opt.option || opt.recommend) for (const x of group) {
      const a = (x.ask ||= {});
      if (opt.ask) a.question = String(opt.ask);
      if (opt['why-you']) a.why = String(opt['why-you']);
      if (opt.option) a.options = [].concat(opt.option).map(parseOption);
      if (opt.recommend) a.recommend = String(opt.recommend);
    }
    if (group.length > 1) {
      for (const x of group.slice(1)) { if (opt.unlock) x.unlock = String(opt.unlock); if (opt.kind) x.kind = String(opt.kind); }
    }
    const b = group[0];
    if (opt.unlock) b.unlock = String(opt.unlock);
    if (opt['review-note']) b.review_note = String(opt['review-note']);
    // 执行期常会发现归类错了（例：记 capability，查下来其实是「这条策略本轮没下发」= dependency）。
    // 没有改口的入口，--raise 就会把「等别人下发」归进「我自己的待办」，读的人被误导。
    if (opt.kind) {
      const k = String(opt.kind);
      if (k !== 'capability' && k !== 'dependency') die('--kind 只能是 capability | dependency');
      b.kind = k;
    }
    if (opt.text) b.text = String(opt.text);
    writeBlockers(ROOT, demand, all);
    const bad = b.ask ? blockerAskProblems(b) : [];
    console.log(`✅ ${ids.join(', ')} 解锁条件：${b.unlock}${b.ask ? (bad.length ? `\n   ⚠️ 问题还不能交给 owner：\n${bad.map(x => '   · ' + x).join('\n')}` : `\n   问题：${b.ask.question}`) : ''}`);
    return;
  }
  // 🔴 「能力缺口不是范围决策」规则的收口：capability 阻塞是**我自己**去解的，解完必须有地方记「已解决」。
  //    以前只有 --ack（等 owner 答复）一条出路，于是我自己修好的缺口永远挂在「已提待答」，
  //    报告里看起来像还在等人 —— 正是这条规则要消灭的假象。
  if (opt.resolve) {
    const b = all.find(x => x.id === String(opt.resolve)) || die(`没有 ${opt.resolve}`);
    const how = String(opt['by-me'] || die('缺 --by-me "<我做了什么、证据在哪>"'));
    b.resolved = true; b.resolved_by = 'self'; b.resolved_how = how;
    b.resolved_at = new Date().toISOString();
    writeBlockers(ROOT, demand, all);
    console.log(`✅ ${b.id} 已自解（不再计入待答）：${how}`);
    return;
  }
  if (opt.ack) {
    // 一个问题常卡住一组阻塞（同一条用例十几条断言）：--ack B1,B2,… 一次答一组，owner 不用逐条答同一句话
    const ids = String(opt.ack).split(',').map(s => s.trim()).filter(Boolean);
    const group = ids.map(id => all.find(x => x.id === id) || die(`没有 ${id}`));
    const answer = String(opt.answer || die('缺 --answer "<owner 怎么说的>"'));
    // 谁答的：和批准、拍板同一套规矩 —— 必须写、不能是执行者自己，记进审批表（看板上答的由服务填这台电脑主人的身份）。
    // 不写 --by 也能记答复的话，一条没有审批记录的「owner 答复」就能解开阻塞，等于执行者替人答了。
    if (!opt.by || opt.by === true || !String(opt.by).trim()) die(`缺 --by "<答复的人>"：阻塞要用户本人答，记他的名字和原话`);
    const by = String(opt.by).trim();
    if (SELF_DECIDER.test(by)) die(`--by ${by} 是执行者自己。阻塞要用户本人答：把问题原样交给他，记他的名字和原话`);
    const at = new Date().toISOString();
    for (const b of group) { b.answer = answer; b.answered_at = at; b.answered_by = by; if (opt.source) b.answer_source = String(opt.source); }
    writeBlockers(ROOT, demand, all);
    // 回读：写进去了才算数（台账曾被并发写静默盖掉答复）
    const back = readBlockers(ROOT, demand);
    const lost = ids.filter(id => (back.find(x => x.id === id) || {}).answer !== answer);
    if (lost.length) die(`写回后读不到答复：${lost.join(', ')} —— 台账被别的进程同时改写，重试一次`);
    recordApproval(ROOT, { kind: 'blocker_answer', subject: demand, by, quote: answer, detail: { blockers: ids, ...(opt.source ? { source: String(opt.source) } : {}) } });
    console.log(`✅ ${ids.join(', ')} 已记下 owner 的答复（回读确认）：${answer}`);
    return;
  }
  if (opt.raise) {
    // 和已答过的阻塞同一个解锁条件：沿用那次答复，落盘，不再提给 owner
    { const inh = inheritAnswers(all), got = inh.filter((b, i) => b.answer_from && !all[i].answer);
      if (got.length) { all = inh; writeBlockers(ROOT, demand, all); console.log(`↪ ${got.map(b => `${b.id} 沿用 ${b.answer_from} 的答复`).join('；')}（同一个解锁条件，owner 已答过）`); } }
    const todo = all.filter(x => !x.reported && !x.resolved);
    if (!todo.length) { console.log(`✅ ${demand} 没有待提的阻塞`); return; }
    // 「不知道怎么操作」这类阻塞是要复盘的，因为它应该在用例评审里就提出来。
    // capability = 我的能力缺口，几乎都该在用例评审时就暴露；所以提之前必须先答这一句。
    // dependency = 外部依赖挡住，执行期才知道是正常的，不强制。
    const noReview = todo.filter(x => x.kind === 'capability' && !x.review_note);
    if (noReview.length) die(`${noReview.length} 条 capability 阻塞没写「评审时为什么没发现」：${noReview.map(x => x.id).join(', ')}\n`
      + `   这是要做的复盘：能力缺口本该在用例评审时暴露，执行期才撞上就是评审漏了。\n`
      + `   acceptkit blockers ${demand} --set <Bn> --review-note "<评审时漏了：… / 评审后才出现：…>"`);
        const noUnlock = todo.filter(x => !x.unlock);
    if (noUnlock.length) die(`${noUnlock.length} 条还没写解锁条件，提了 owner 也不知道要做什么：${noUnlock.map(x => x.id).join(', ')}\n`
      + `   acceptkit blockers ${demand} --set <Bn> --unlock "<解锁这条要做什么；capability 写「我」要做什么>"`);
    // 🔴 capability 是我的能力缺口，不是 owner 的决定。两类**分开列**，
    //    否则一句「每条都需要你定」会把我自己的待办伪装成等人拍板。
    // 🔴 第三格：能力缺口**通常**是我自己的活，但有一类不是 ——
    //    缺口要靠**往产品里加东西**才能补（例：本轮把定向触发注入面删了，要补得改产品代码），
    //    那超出「我的工作量」，补不补是产品决定。判据不看我怎么说，看 unlock 里**有没有引用一条 finding**：
    //    finding 是产品行为/范围的决策载体，引用了它就说明这条卡在一个别人要定的决定上。
    //    ⚠️ 这一格仍然**不许**用来放「我懒得做」——它必须同时是 capability（缺口在我这）
    //    且 unlock 指向一条已经立案的 finding。
    const refFinding = x => x.kind === 'capability' && /finding\s*\*{0,2}F\d+/i.test(x.unlock || '');
    // 要 owner 答的（外部依赖 / 卡在 finding 上的能力缺口）先写成他能拍板的问题；解锁条件是给执行者的，不是问题
    const unasked = todo.filter(x => (x.kind !== 'capability' || refFinding(x)) && blockerAskProblems(x).length);
    if (unasked.length) die(`${unasked.length} 条要 owner 答的阻塞还没写成他能拍板的问题：${unasked.map(x => x.id).join(', ')}\n`
      + `   第一条的问题：\n${blockerAskProblems(unasked[0]).map(x => '   · ' + x).join('\n')}\n`
      + `   acceptkit blockers ${demand} --set <B1,B2,…> --ask "<问句？>" --why-you "<你为什么解决不了>" --option "做法 => 后果" --option "…" --recommend "<选哪个、为什么>"`);
    const dep = todo.filter(x => x.kind !== 'capability');
    const capOwner = todo.filter(refFinding);
    const cap = todo.filter(x => x.kind === 'capability' && !refFinding(x));
    const byUnlock = list => {
      const m = {};
      for (const b of list) (m[b.ask?.question || b.unlock] ||= []).push(b);
      return Object.entries(m);
    };
    // 给 owner 的是问题 + 选项 + 推荐（blockerAskProblems 已查过）；自己的能力缺口只告知，照旧写解锁条件
    const askText = (head, list) => { const a = list[0].ask; if (!a?.question) return `· ${head}`;
      return [`· ${a.question}`, a.why && `  为什么问你：${a.why}`, ...(a.options || []).map((o, i) => `  ${i + 1}. ${o.label} => ${o.effect}`), a.recommend && `  我推荐：${a.recommend}`].filter(Boolean).join('\n'); };
    console.log(`—— 把下面这段发给 owner（发完这些条目就标记为已提）——\n`);
    console.log(`${demand} 执行中卡住 ${todo.length} 条。`);
    if (dep.length) {
      console.log(`\n【要你定 / 等外部条件】${dep.length} 条 —— 这些我自己走不通：\n`);
      for (const [unlock, list] of byUnlock(dep))
        console.log(`${askText(unlock, list)}\n  影响 ${list.length} 条：${list.map(b => `${b.id}/${b.expect}`).join(' ')}`);
    }
    if (capOwner.length) {
      console.log(`\n【能力缺口，但补它要你先定一条 finding】${capOwner.length} 条 —— `
        + `缺口在我这，可是补它得往产品里加东西，超出我的范围，所以卡在那条 finding 上：\n`);
      for (const [unlock, list] of byUnlock(capOwner))
        console.log(`${askText(unlock, list)}\n  影响 ${list.length} 条：${list.map(b => `${b.id}/${b.expect}`).join(' ')}`);
    }
    if (cap.length) {
      console.log(`\n【我自己的待办，不需要你定】${cap.length} 条 —— 纯工作量/能力缺口，贴出来只是让你知道进度：\n`);
      for (const [unlock, list] of byUnlock(cap))
        console.log(`· ${unlock}\n  影响 ${list.length} 条：${list.map(b => `${b.id}/${b.expect}`).join(' ')}`);
    }
    const now = new Date().toISOString();
    for (const b of todo) { b.reported = true; b.raised_at = now; }
    writeBlockers(ROOT, demand, all);
    console.log(`\n（已标记 ${todo.length} 条为「已提」· ${now.slice(0, 16).replace('T', ' ')}）`);
    console.log(`owner 回了之后：acceptkit blockers ${demand} --ack <Bn> --answer "<他怎么说的>"`);
    return;
  }
  if (!all.length) { console.log(`${demand} 没有阻塞台账`); return; }
  console.log(`📮 ${demand} 阻塞台账（${all.length} 条）\n`);
  const grp = { 待提: all.filter(x => !x.reported && !x.resolved),
                已提待答: all.filter(x => x.reported && !x.answer && !x.resolved),
                已答复: all.filter(x => x.answer && !x.resolved),
                我自己解掉了: all.filter(x => x.resolved && x.resolved_by !== 'tool'),
                工具关闭: all.filter(x => x.resolved && x.resolved_by === 'tool') };
  for (const [k, list] of Object.entries(grp)) {
    if (!list.length) continue;
    console.log(`  ── ${k}（${list.length}）──`);
    for (const b of list) console.log(`  ${b.id}  ${b.expect.padEnd(8)} ${b.kind.padEnd(11)} ${b.resolved ? b.resolved_how : (b.unlock || '⚠️ 没写解锁条件')}`
      + `${b.kind === 'capability' ? `\n        复盘：${b.review_note || '⚠️ 没写「评审时为什么没发现」'}` : ''}`
      + `${b.answer ? `\n        答复：${b.answer}` : ''}`);
  }
  const caps = all.filter(x => x.kind === 'capability');
  const missed = caps.filter(x => /^评审时漏了/.test(x.review_note || ''));
  if (caps.length) console.log(`\n📊 评审复盘：${caps.length} 条能力缺口中，${missed.length} 条本该在用例评审时就发现（漏网率 ${Math.round(missed.length / caps.length * 100)}%）`);
  if (grp.待提.length) console.log(`\n⚠️  ${grp.待提.length} 条还没提给 owner —— 报告出不来：acceptkit blockers ${demand} --raise`);
}

// ════════════ pre：本运行的前提与环境核对 ════════════
// 用例的 preconditions、provenance 被测物标识、项目 env.baseline、残留覆盖文件（override_files）与生效配置集（configsets），
// 逐条核过或 --evidence --all / --check 批量核过、留原始证据，才能记 pass / fail（core/pre-check.mjs）
function runAutoPreCheck(run, r, c, dir, due, cfgSets) {
  const checked = [], failed = [], skipped = [];
  const plat = r.device?.platform || r.platform || runtimePlatform(c, r);
  const host = hostFor(plat, { c });
  const app = (!host.error && plat) ? hostApp(CFG, host.id, plat) : {};
  const serial = (r.device?.key && plat === 'android') ? (() => { try { return liveAddress(run, r); } catch { return r.device?.address || r.device?.udid || ''; } })() : (r.device?.address || r.device?.udid || '');
  const vars = {
    serial: serial || '',
    device: r.device?.key || serial || '',
    package: app.package || '',
    bundle: app.bundle || '',
    run: String(run),
  };
  const blocks = [];
  const evRel = `evidence/pre-check-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
  const evAbs = join(dir, evRel);
  const ensureEv = () => {
    mkdirSync(join(dir, 'evidence'), { recursive: true });
    writeFileSync(evAbs, blocks.join('\n\n') + '\n');
  };

  for (const d of due) {
    if (d.kind === 'override') {
      if (plat !== 'android' || !serial) { skipped.push({ key: d.key, why: '仅绑定 Android 设备支持自动检查残留文件' }); continue; }
      const safePath = String(d.path).replace(/'/g, "'\\''");
      const q = spawnSync(ANDROID.adbBin(), ['-s', serial, 'shell', `ls -la '${safePath}' 2>&1 || true`], { encoding: 'utf8', timeout: 15_000 });
      const out = (q.stdout || '') + (q.stderr || '');
      blocks.push(`=== ${d.key} ===\n$ adb -s ${serial} shell ls -la '${safePath}'\n${out.trim() || '(empty)'}`);
      ensureEv();
      const absent = /No such file|not found|does not exist/i.test(out);
      if (absent) {
        const rec = recordPre(dir, r, c, { key: d.key, evidence: evRel, quote: out.trim().split('\n')[0] || `absent: ${d.path}`, cfg: CFG, cfgSets, absentOk: true });
        checked.push({ key: d.key, ok: true, quote: rec.quote });
      } else {
        const actual = `发现残留覆盖文件 ${d.path}：${out.trim().slice(0, 120)}`;
        recordPre(dir, r, c, { key: d.key, fail: true, actual, cfg: CFG, cfgSets });
        failed.push({ key: d.key, actual });
      }
      continue;
    }
    if (d.check?.cmd) {
      const cmdLine = String(d.check.cmd).replace(/\{([a-z_]+)\}/g, (_, k) => vars[k] ?? '');
      const q = spawnSync('/bin/sh', ['-c', cmdLine], { encoding: 'utf8', timeout: 30_000, cwd: dir });
      const out = (q.stdout || '') + (q.stderr || '');
      blocks.push(`=== ${d.key} ===\n$ ${cmdLine}\n(exit=${q.status})\n${out.trim() || '(empty)'}`);
      ensureEv();
      try {
        const rec = recordPre(dir, r, c, { key: d.key, evidence: evRel, cfg: CFG, cfgSets });
        checked.push({ key: d.key, ok: true, quote: rec.quote });
      } catch (e) {
        const actual = `${e.message}（输出：${out.trim().slice(0, 100)}）`;
        recordPre(dir, r, c, { key: d.key, fail: true, actual, cfg: CFG, cfgSets });
        failed.push({ key: d.key, actual });
      }
      continue;
    }
    skipped.push({ key: d.key, why: '无自动检查命令（用 --evidence <综合诊断文件> --all 或逐条核）' });
  }
  return { evidence: blocks.length ? evRel : null, checked, failed, skipped };
}

function cmdPre({ pos, opt }) {
  const run = pos[0] || die('用法：acceptkit pre <run> [--item <序号> | --pin <名> | --base <id> | --cfg <集:项> | --override <路径>] [--evidence <证据文件> [--quote "<读到的原文>"] [--all] | --check | --fail --actual "<实际是什么>"]');
  if (!existsSync(resultPath(String(run)))) die(`没有运行 ${run}`);
  const r = loadResult(String(run)), c = loadCase(r.case_ref || r.case), dir = runDir(String(run));
  const cfgSets = loadConfigSets(ROOT);
  const expectId = opt.expect ? String(opt.expect) : null;
  const dueOpts = { cfg: CFG, cfgSets, expectId };
  let key = null;
  try { key = resolvePreKey(dir, r, c, opt, { cfgSets }); } catch (e) { die(e.message); }

  let rec = null, batchRes = null, checkRes = null;
  if (opt.check) {
    const due0 = preDue(dir, r, c, dueOpts);
    checkRes = runAutoPreCheck(String(run), r, c, dir, due0, cfgSets);
    saveResult(String(run), r);
  } else if (opt.all) {
    if (!opt.evidence) die('--all 要配 --evidence <综合诊断证据文件>');
    try { batchRes = verifyPreEvidence(dir, r, c, { evidence: String(opt.evidence), cfg: CFG, cfgSets, expectId }); } catch (e) { die(e.message); }
    saveResult(String(run), r);
  } else if (key) {
    try {
      rec = recordPre(dir, r, c, {
        key,
        evidence: opt.evidence && String(opt.evidence),
        quote: opt.quote && String([].concat(opt.quote).join(' ')),
        fail: !!opt.fail,
        actual: opt.actual && String(opt.actual),
        cfg: CFG,
        cfgSets,
      });
    } catch (e) { die(e.message); }
    saveResult(String(run), r);
  }
  const due = preDue(dir, r, c, dueOpts);
  const contam = [...new Set(due.map(d => d.contaminated_by && formatContamination(d.contaminated_by)).filter(Boolean))];
  if (JSON_MODE) {
    return {
      kind: 'pre', run: String(run),
      ...(rec ? { recorded: { key, ...rec } } : {}),
      ...(batchRes ? { matched: batchRes.matched, unmatched: batchRes.unmatched, manual: batchRes.manual } : {}),
      ...(checkRes ? { checked: checkRes.checked, failed: checkRes.failed, skipped: checkRes.skipped, ...(checkRes.evidence ? { evidence: checkRes.evidence } : {}) } : {}),
      ...(contam.length ? { contamination: contam } : {}),
      due,
    };
  }
  if (rec) console.log(rec.ok ? `✓ ${key} 核过` : `✗ ${key} 不成立：${rec.actual}`);
  if (batchRes) {
    console.log(`✓ 批量核对：通过 ${batchRes.matched.length} 项${batchRes.unmatched.length ? `，不匹配 ${batchRes.unmatched.length} 项` : ''}${batchRes.manual.length ? `，需手工 --quote ${batchRes.manual.length} 项` : ''}`);
    for (const u of batchRes.unmatched) console.log(`   ✗ 不匹配 ${u.key}：预期 ${u.expected}（${u.text}）`);
  }
  if (checkRes) {
    console.log(`✓ 自动核对：通过 ${checkRes.checked.length} 项${checkRes.failed.length ? `，不成立 ${checkRes.failed.length} 项` : ''}${checkRes.evidence ? `（证据：${checkRes.evidence}）` : ''}`);
    for (const f of checkRes.failed) console.log(`   ✗ ${f.key}：${f.actual}`);
  }
  if (contam.length) console.log(`⚠️ 检测到设备跨会话/跨运行改动：\n${contam.map(x => `   · ${x}`).join('\n')}`);
  console.log(due.length ? `还要核 ${due.length} 项：\n${due.map(d => `   · ${d.key} ${d.text}（${d.how}）`).join('\n')}` : '✅ 前提与环境都核过了，可以判');
}

// ════════════ batch：按环境组织执行顺序与批执行 ════════════
async function cmdBatch({ pos, opt }) {
  let D = pos[0] ? String(pos[0]) : null;
  let locatedBy = null;
  if (!D) {
    const loc = await locateDemandForCwd(ROOT, { cwd: process.cwd(), pack: PACK, cfg: CFG, userCfg: readUserConfig(), helpers: HELPERS });
    if (loc.activeMatches.length === 1) { D = loc.activeMatches[0].id; locatedBy = loc.activeMatches[0].reasons.join('；'); }
    else if (loc.activeMatches.length > 1) die(`当前目录匹配到多条活跃需求，请显式指定：acceptkit batch <需求>\n` + loc.activeMatches.map(m => `  · ${m.id} ${m.title}`).join('\n'));
    else die('用法：acceptkit batch [<需求>] [--open <B1|all>] [--session <id>] [--all] [--json]');
  }
  const plan = loadPlan(ROOT, D) || die(`需求 ${D} 没有评审单：acceptkit plan new ${D} …`);
  const order = [...planCaseSet(plan)];
  const cfgSets = loadConfigSets(ROOT);
  const currentEnv = currentDeviceEnv(ROOT, D, cfgSets, CFG);

  // 汇总每条用例当前活跃的未完成 run 与剩余未测断言数
  const DONE = new Set(['pass', 'fail', 'na']);
  const openRunsByCase = new Map();
  const runsDir = join(ROOT, 'runs');
  if (existsSync(runsDir)) {
    for (const id of readdirSync(runsDir).sort()) {
      const rp = resultPath(id);
      if (!existsSync(rp)) continue;
      let r; try { r = JSON.parse(readFileSync(rp, 'utf8')); } catch { continue; }
      if ((r.demand?.id || r.demand) !== D) continue;
      const todos = Object.values(r.results || {}).filter(v => !DONE.has(v?.status || 'todo')).length;
      if (todos > 0) openRunsByCase.set(r.case, { run: id, todo: todos, session: r.session });
    }
  }
  // 判定哪些用例还有未测断言（--all 时全部评审单用例），与 next / rounds 口径一致
  const targetCases = [], missingCases = [];
  const rf = loadRounds(ROOT, D);
  const recs = demandRecords(runsOfDemand(D), safeResult);
  const allKeys = [];
  const loadedCases = new Map();
  for (const name of order) {
    const c = tryLoadCase(name);
    if (!c) { missingCases.push(name); continue; }
    loadedCases.set(name, c);
    for (const e of allExpects(c)) allKeys.push(`${name}::${e.id}`);
  }
  const latestByKey = rf?.rounds?.length
    ? resolveState(rf, rf.rounds.length - 1, recs, allKeys)
    : Object.fromEntries(recs.map(x => [x.key, { status: x.status }]));
  const doneCases = new Set();
  for (const [name, c] of loadedCases) {
    const exps = allExpects(c);
    const hasOpen = openRunsByCase.has(name);
    const allDone = !hasOpen && exps.length > 0 && exps.every(e => {
      const st = latestByKey[`${name}::${e.id}`];
      return st && DONE.has(st.status);
    });
    if (allDone) doneCases.add(name);
    if (opt.all || !allDone) targetCases.push(c);
  }
  const bp = planBatches(targetCases, { cfgSets, cfg: CFG, currentEnv, planOrder: order });

  let opened = null, skipped = null, sessionUsed = null;
  if (opt.open) {
    // 冒烟闸：与 next.mjs 同口径，评审单已批且配置了冒烟项但本轮未过时不允许批量开跑
    if (plan.approved_at) {
      const curRound = loadRounds(ROOT, D)?.rounds?.at(-1)?.id;
      const smokeRunsAll = existsSync(runsDir) ? readdirSync(runsDir).sort().flatMap(id => {
        try { const r = JSON.parse(readFileSync(resultPath(id), 'utf8')); return (r.demand?.id || r.demand) === D ? [{ id, r }] : []; } catch { return []; }
      }) : [];
      for (const p of normalizePlatforms(plan).filter(x => x === 'android' || x === 'ios')) {
        const spec = smokeSpec(CFG, p); if (!spec) continue;
        if (Array.isArray(spec.demands) && !spec.demands.includes(D)) continue;
        const sr = smokeRunsAll.filter(x => x.r.case === smokeCaseId(p) && (!curRound || x.r.round === curRound));
        const st = smokeState(sr, spec);
        if (st.state !== 'pass') die(`本轮 ${p} 冒烟还没过（${st.state}），不能批量开跑用例：先 acceptkit smoke ${D} --platform ${p}`);
      }
    }
    const want = String(opt.open).trim();
    const picked = want.toLowerCase() === 'all' ? bp.batches : bp.batches.filter(b => b.id.toLowerCase() === want.toLowerCase());
    if (!picked.length) die(`没有批次 ${want}（可选：${bp.batches.map(b => b.id).join(' / ') || '无'} 或 all）`);
    sessionUsed = opt.session ? String(opt.session) : `${new Date().toISOString().slice(0, 10)}-${D}-${want.toLowerCase() === 'all' ? 'batch' : picked[0].id.toLowerCase()}`;
    opened = []; skipped = [];
    const caseById = new Map(targetCases.map(c => [c.case, c]));
    for (const b of picked) {
      for (const cid of b.cases) {
        if (openRunsByCase.has(cid)) {
          skipped.push({ batch: b.id, case: cid, run: openRunsByCase.get(cid).run, why: '已有进行中的运行' });
          continue;
        }
        const c = caseById.get(cid);
        const created = createRun(c, { demand: D, session: sessionUsed });
        opened.push({ batch: b.id, case: cid, run: created.run, expects: created.expects });
      }
    }
  }

  const outBatches = bp.batches.map(b => ({
    ...b,
    open_runs: b.cases.filter(cid => openRunsByCase.has(cid)).map(cid => ({ case: cid, ...openRunsByCase.get(cid) })),
  }));
  const payload = {
    kind: 'batch', demand: D,
    ...(locatedBy ? { located_by: locatedBy } : {}),
    current_env: currentEnv ? { platform: currentEnv.platform, host: currentEnv.host || null, device: currentEnv.device, from_run: currentEnv.from_run, env_items: currentEnv.env_items, mock_items: currentEnv.mock_items } : null,
    summary: { ...bp.summary, done_cases: doneCases.size, missing_cases: missingCases.length },
    batches: outBatches,
    ...(opened ? { session: sessionUsed, opened, skipped } : {}),
  };
  if (JSON_MODE) return payload;
  if (locatedBy) console.log(`📍 自动定位需求 ${D}（${locatedBy}）`);
  console.log(`📦 环境批次计划 · 需求 ${D}（待测 ${bp.summary.case_count} 条分 ${bp.summary.batch_count} 批${doneCases.size ? `，已完成 ${doneCases.size} 条` : ''}${bp.summary.saved_pct > 0 ? `；按批执行预计减少 ${bp.summary.saved_pct}% 环境切换代价：${bp.summary.naive_cost} → ${bp.summary.batched_cost}` : ''}）`);
  if (currentEnv) console.log(`   当前设备环境（来自 ${currentEnv.from_run}${currentEnv.device ? ` · ${currentEnv.device}` : ''}）：${currentEnv.platform}${Object.keys(currentEnv.env_items).length ? ` · env(${Object.entries(currentEnv.env_items).map(([k, v]) => `${k}=${v}`).join(', ')})` : ''}${Object.keys(currentEnv.mock_items).length ? ` · mock(${Object.entries(currentEnv.mock_items).map(([k, v]) => `${k}=${v}`).join(', ')})` : ''}`);
  for (const b of outBatches) {
    const sw = b.switch_from_prev.diff.length ? `  切换(${b.switch_from_prev.cost})：${b.switch_from_prev.diff.join('、')}` : '  无需切环境';
    console.log(`\n  ${b.id}  ${b.label}（${b.size} 条）${sw}`);
    for (const cid of b.cases) {
      const open = openRunsByCase.get(cid);
      console.log(`     · ${cid}${open ? `  [进行中 ${open.run}，剩 ${open.todo} 条]` : ''}`);
    }
    if (b.arm_plan?.length) {
      console.log(`     按臂合并执行顺序（跨本批用例一次切臂跑完）：`);
      for (const a of b.arm_plan) console.log(`       ${a.arm} [${a.label}]：${a.cases.map(x => `${x.case}(${x.expects.join(',')})`).join(' · ')}`);
    }
  }
  if (opened) {
    console.log(`\n▶️  已批量开跑（session=${sessionUsed}）：新开 ${opened.length} 个运行${skipped.length ? `，复用已有 ${skipped.length} 个` : ''}`);
    for (const x of opened) console.log(`   + [${x.batch}] ${x.case} → ${x.run}（${x.expects} 条断言）`);
    for (const x of skipped) console.log(`   ↺ [${x.batch}] ${x.case} → 已有 ${x.run}（${x.why}）`);
  } else if (outBatches.length) {
    console.log(`\n批量开跑第一批：acceptkit batch ${D} --open ${outBatches[0].id}`);
  }
}

// ════════════ 循环：下一步做什么 ════════════
// 卡片是已有状态的投影，由 core/next.mjs 从磁盘算出、不存盘。评审单自检用和 plan check 同一套（含平台、用例质量）。
const nextPlanErrors = plan => [...checkPlan(plan, opsIndexForPlan(), knownCaseNames()).errs, ...planPlatformErrors(plan), ...planQuality(plan).errs];

// acceptkit export <需求> [--files] --json：一个需求此刻的全貌，给对接方一份现成的，不用各自去拼 next、运行目录和索引。
// 只读：不写任何状态。卡片和 next --json 是同一份计算；用例阶段和看板同源（caseStages）。
async function cmdExport({ pos, opt }) {
  const D = String(pos[0] || die('用法：acceptkit export <需求> [--files] --json'));
  const plan = loadPlan(ROOT, D), reg = knownDemands().get(D);
  if (!plan && !reg) die(`没有需求 ${D}`);
  let cards;
  try { cards = nextCards(ROOT, D, { planErrors: nextPlanErrors }); } catch (e) { die(e.message); }
  const stages = caseStages(ROOT, cards);
  const runs = runsOfDemand(D).map(r => ({ id: r.id, res: safeResult(r.id) })).filter(r => r.res).sort((a, b) => a.id.localeCompare(b.id));
  const assertOf = new Map();
  for (const { res } of runs) if (!assertOf.has(res.case)) { const c = tryLoadCase(res.case); if (c) for (const e of allExpects(c)) assertOf.set(`${res.case}:${e.id}`, e.assert || ''); }
  const tallyOf = res => { const t = { pass: 0, fail: 0, blocked: 0, todo: 0, skip: 0, na: 0 }; for (const v of Object.values(res.results || {})) t[t[v.status] === undefined ? 'todo' : v.status]++; return t; };
  const envOf = res => res.smoke_env ? { ok: (res.smoke_env.checks || []).every(c => c.ok === true), pkg_sha256: res.smoke_env.pkg_sha256 || null } : null;
  const files = [];
  for (const { id, res } of runs) {
    const dir = runDir(id), byPath = new Map();
    // 一份文件可能同时是几条断言的证据：都记下（expects），expect 留第一条给只认单值的老对接方
    for (const [eid, v] of Object.entries(res.results || {})) for (const p of [].concat(v.evidence || [])) (byPath.get(String(p)) || byPath.set(String(p), []).get(String(p))).push(eid);
    const walk = rel => { const full = join(dir, rel); if (!existsSync(full)) return;
      for (const n of readdirSync(full)) { const r = rel ? `${rel}/${n}` : n, st = statSync(join(dir, r));
        if (st.isDirectory()) { walk(r); continue; }
        if (/\.(png|jpe?g)\.json$/i.test(n)) continue;   // 截图旁的附带记录，不是证据本身
        const kind = r === 'run.md' ? 'report' : /^shots\//.test(r) ? 'shot' : 'evidence';
        const full2 = join(dir, r);
        const eids = byPath.get(r) || [];
        files.push({ path: relative(ROOT, full2), run: id, expect: eids[0] || null, ...(eids.length ? { expects: eids } : {}), kind,
          sha256: opt.files ? createHash('sha256').update(readFileSync(full2)).digest('hex') : null, bytes: opt.files ? st.size : null }); } };
    walk('shots'); walk('evidence'); if (existsSync(join(dir, 'run.md'))) { const st = statSync(join(dir, 'run.md'));
      files.push({ path: relative(ROOT, join(dir, 'run.md')), run: id, expect: null, kind: 'report',
        sha256: opt.files ? createHash('sha256').update(readFileSync(join(dir, 'run.md'))).digest('hex') : null, bytes: opt.files ? st.size : null }); }
  }
  return {
    demand: { id: D, title: plan?.title || reg?.title || '', platform: plan?.platform || null, status: reg ? (reg.status || 'active') : 'active' },
    plan: plan ? { revision: plan.revision, approved: !!plan.approved_at, approved_by: plan.approved_by || null, approved_at: plan.approved_at || null, requirement_sha: plan.props?.requirement?.sha || null } : null,
    cards,
    cases: plan ? [...planCases(plan)].map(name => ({ case: name, title: tryLoadCase(name)?.title || name, stage: stages.get(name)?.stage || 'done' })) : [],
    runs: runs.map(({ id, res }) => ({ run: id, case: res.case, at: res.created_at || null, verdict: res.verdict || null, tally: tallyOf(res), env: envOf(res) })),
    expects: runs.flatMap(({ id, res }) => Object.entries(res.results || {}).map(([eid, v]) => ({ run: id, id: eid, assert: assertOf.get(`${res.case}:${eid}`) || '', status: v.status || 'todo', actual: v.actual ?? null }))),
    files,
    at: new Date().toISOString(),
  };
}

// acceptkit archive export <需求> [--after <rev>] --json：数据包（评审单 + 它点名的用例，各带原文与展示层），给对接方同步。
// 版本号存本机数据库：清单与上一版相同沿用，不同加一（core/archive.mjs、store/db.mjs）。--after 只给相对那一版变了或新加的对象。
async function cmdArchive({ pos, opt }) {
  const sub = String(pos[0] || '');
  if (sub === 'import') die('archive import 还没有：从数据包恢复到本机是阶段二的事，这一版只有 archive export');
  if (sub !== 'export') die('用法：acceptkit archive export <需求> [--after <rev>] --json');
  const D = String(pos[1] || die('用法：acceptkit archive export <需求> [--after <rev>] --json'));
  const pp = planPath(ROOT, D);
  if (!existsSync(pp)) die(`需求 ${D} 没有评审单，没有可导出的数据包`);
  if (opt.after !== undefined && !/^\d+$/.test(String(opt.after))) die('--after 要一个版本号（非负整数）');
  const plan = loadPlan(ROOT, D) || die(`评审单 ${pp} 读不了`);
  let cards;
  try { cards = nextCards(ROOT, D, { planErrors: nextPlanErrors }); } catch (e) { die(e.message); }
  const stages = caseStages(ROOT, cards), names = [...planCases(plan)];
  const isNew = new Set((plan.surfaces || []).flatMap(s => s.new || []));
  const ops = loadOpsAt(ROOT), sets = loadConfigSets(ROOT);
  const objects = [{ kind: 'plan', key: 'plan', body: readFileSync(pp, 'utf8'),
    view: JSON.stringify(ARCH.planView(plan, { fingerprint: planFingerprint(plan, caseFingerprints(CASES, plan)), delta: planDelta(plan) })) }];
  for (const name of names) {
    const p = casePath(name); if (!existsSync(p)) continue;   // 评审单点名了但用例文件不在：plan check 会报，这里不造空对象
    const body = readFileSync(p, 'utf8'); let c; try { c = JSON.parse(body); } catch { continue; }
    objects.push({ kind: 'case', key: name, body,
      view: JSON.stringify(ARCH.caseView(c, { ops, sets, stage: stages.get(name)?.stage || 'done', use: isNew.has(name) ? 'new' : 'reuse' })) });
  }
  const manifest = objects.map(o => ({ kind: o.kind, key: o.key, sha256: ARCH.objectSha(o.body, o.view) }));
  const { rev } = commitArchiveManifest(ROOT, D, manifest);
  const after = opt.after !== undefined ? archiveManifest(ROOT, D, Number(opt.after)) : null;   // 没有这一版：给全部
  const out = ARCH.packArchive({ demand: D, rev, objects, after });
  if (!JSON_MODE) console.log(`数据包 ${D} v${rev}：清单 ${out.manifest.length} 个对象，这次给出 ${out.objects.length} 个${after ? `（相对 v${opt.after}）` : ''}；加 --json 取内容`);
  return out;
}

async function cmdNext() {
  const { pos } = parseArgs(process.argv.slice(3));
  let D = pos[0] ? String(pos[0]) : null;
  let locatedBy = null;
  if (!D) {
    const loc = await locateDemandForCwd(ROOT, { cwd: process.cwd(), pack: PACK, cfg: CFG, userCfg: readUserConfig(), helpers: HELPERS });
    if (loc.activeMatches.length === 1) {
      D = loc.activeMatches[0].id;
      locatedBy = loc.activeMatches[0].reasons.join('；');
    } else if (loc.activeMatches.length > 1) {
      die(`当前工作目录匹配到多条进行中的需求，请显式指定：acceptkit next <需求>\n`
        + loc.activeMatches.map(m => `  · ${m.id}  ${m.title}（${m.reasons.join('；')}）`).join('\n'));
    } else {
      const hist = loc.historicalMatches.length
        ? `\n历史绑定过已关闭需求：${loc.historicalMatches.map(m => `${m.id}（${DEMAND_STATUS_LABEL[m.status] || m.status}${m.superseded_by ? ` → ${m.superseded_by}` : ''}）`).join('、')}` : '';
      die(`用法：acceptkit next [<需求>] [--json]（省略需求时按当前 git worktree / 外部识别器自动定位，当前目录未绑定活跃需求）${hist}`);
    }
  }
  let cards;
  try { cards = nextCards(ROOT, String(D), { planErrors: nextPlanErrors }); } catch (e) { die(e.message); }
  if (JSON_MODE) return { demand: String(D), ...(locatedBy ? { located_by: locatedBy } : {}), cards };
  if (locatedBy) console.log(`📍 自动定位需求 ${D}（${locatedBy}）`);
  const dMeta = knownDemands().get(D);
  if (dMeta && !isDemandActive(dMeta)) {
    console.log(`需求 ${D} 已关闭（${DEMAND_STATUS_LABEL[dMeta.status] || dMeta.status}${dMeta.superseded_by ? ` → 请看 ${dMeta.superseded_by}` : ''}）：${dMeta.close_why || ''}`);
    return;
  }
  console.log(formatCards(String(D), cards));
}

// ════════════ wait：等 owner 在看板上答 ════════════
// 只剩等人的卡片时执行者把问题交出去就停了；owner 在看板上答完，没有人叫醒它，测试一直不开（12-01 用户：答完 pending 的问题，预期 AI 自己开始测）。
// wait 阻塞到出现执行者能做的卡片（或全做完）再返回 next 的卡片。看板的写入口会落 state/decide-log.jsonl，一变就重算；
// 另外每 20 秒兜底重算一次（owner 也可能改了别的记录）。同一需求只留一个在等：新的一次顶掉旧的，旧的返回 replaced。
async function cmdWait({ pos, opt }) {
  const D = String(pos[0] || die('用法：acceptkit wait <需求> [--timeout 秒] [--json]'));
  const limit = Math.min(Number(opt.timeout) > 0 ? Number(opt.timeout) : 1800, 6 * 3600) * 1000;
  const planErrors = plan => [...checkPlan(plan, opsIndexForPlan(), knownCaseNames()).errs, ...planPlatformErrors(plan), ...planQuality(plan).errs];
  const calc = () => { try { return nextCards(ROOT, D, { planErrors }); } catch (e) { die(e.message); } };
  const ready = cs => !cs.length || doableCards(cs).length > 0;
  // 等设备的运行：每 30 秒替它 device acquire 一次（子进程，和执行者自己跑的是同一条命令、同一套调度），占上了卡片就变成能做的
  let lastTry = 0;
  const tryDevices = cs => { if (Date.now() - lastTry < 30000) return false; lastTry = Date.now(); let got = false;
    for (const c of cs.filter(c => c.kind === 'device_wait')) {
      const r = spawnSync(process.execPath, [process.argv[1], 'device', 'acquire', '--run', c.run, '--json'], { encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: ROOT } });
      try { if (JSON.parse(r.stdout)?.kind === 'device') got = true; } catch { /* 没占上：下次再试 */ }
    }
    return got; };
  const asks = cs => cs.filter(c => c.kind === 'attention').map(c => c.title);
  const done = (woke, cs, extra = {}) => {
    if (!JSON_MODE) console.log((woke === 'timeout' ? '还没人答，要接着等就再跑一次 wait\n' : woke === 'replaced' ? '同一需求又起了一个 wait，这个退出\n' : '') + formatCards(D, cs));
    return { demand: D, woke, ...extra, cards: cs };
  };
  const first = calc();
  if (ready(first)) return done('ready', first);
  const pidf = waitPidFile(ROOT, D);
  mkdirSync(dirname(pidf), { recursive: true });
  writeFileSync(pidf, String(process.pid));
  const log = join(ROOT, 'state', 'decide-log.jsonl');
  const stamp = () => { try { const s = statSync(log); return s.mtimeMs + ':' + s.size; } catch { return '-'; } };
  const t0 = Date.now(), before = asks(first);
  let seen = stamp(), last = t0, cs = first;
  try {
    while (Date.now() - t0 < limit) {
      await new Promise(r => setTimeout(r, 2000));
      let mine = ''; try { mine = readFileSync(pidf, 'utf8').trim(); } catch { /* 被删：照样等 */ }
      if (mine && mine !== String(process.pid)) return done('replaced', cs);
      const now = stamp();
      const gotDevice = cs.some(c => c.kind === 'device_wait') && tryDevices(cs);
      if (!gotDevice && now === seen && Date.now() - last < 20000) continue;
      seen = now; last = Date.now(); cs = calc();
      // answered 只在真有等人的事答掉了时写；只是出现了执行者能做的新卡（比如核对到期）写 ready —— 执行者别以为 owner 答了
      if (ready(cs)) { const left = new Set(asks(cs)), gone = before.filter(x => !left.has(x)); return done(gone.length ? 'answered' : 'ready', cs, gone.length ? { answered: gone } : {}); }
    }
    return done('timeout', calc());
  } finally { try { if (readFileSync(pidf, 'utf8').trim() === String(process.pid)) unlinkSync(pidf); } catch { /* 已被顶掉 */ } }
}

// ════════════ context：执行到某个节点时，这一步需要的经验 ════════════
// 操作做法、shows、danger、相关知识、遮蔽层（含项目扩展追加的）、以往运行的情况、截图做法，由 core/context.mjs 算出。
function contextOf(run, nodeId, opts = {}) {
  if (!existsSync(resultPath(run))) die(`没有运行 ${run}`);
  const r = loadResult(run); const c = loadCase(r.case_ref || r.case);
  let node = null;
  walk(c.tree, (n, path, id) => { if (id === nodeId) node = n; });
  if (!node) die(`用例 ${r.case} 里没有节点 ${nodeId}（acceptkit steps ${r.case} 看编号）`);
  const playbook = RUNTIME_PLATFORMS.includes(r.platform) ? shotPlaybook(shotCtx(run, r)) : [];
  return buildContext(ROOT, { run, r, c, nodeId, node, cfg: CFG, obscuring: OBSCURING, playbook }, opts);
}
function cmdContext({ pos, opt }) {
  const run = pos[0], nodeId = opt.node;
  if (!run || !nodeId || nodeId === true) die('用法：acceptkit context <运行> --node <nN> [--json]（节点编号见 step_todo 卡片，或 acceptkit steps <用例>）');
  const card = contextOf(String(run), String(nodeId));
  if (JSON_MODE) return card;
  console.log(formatContext(card));
}

// ════════════ consult：拿不出证据时，按通识标准问清业务知识 ════════════
// 证据不全 / 验不了的断言，工具给出：判据面类别 → 常见取证入口 + 每个入口要问清的业务问题、通识问题、
// 项目里已有的相关知识，以及一条能直接交给 owner 的问题草稿（blockers --set --ask 的现成命令）。只读，不改记录。
function consultOf(run, eid) {
  if (!existsSync(resultPath(run))) die(`没有运行 ${run}`);
  const r = loadResult(run); const c = loadCase(r.case_ref || r.case);
  const e = allExpects(c).find(x => x.id === eid) || die(`用例 ${r.case} 里没有断言 ${eid}`);
  const v = r.results?.[eid] || {};
  const D = r.demand?.id || r.demand || null;
  const gaps = assertionGaps(runDir(run), r, { expects: allExpects(c), ops: loadOps(), words: claimWordsOf(CFG) })[eid] || [];
  const b = D ? readBlockers(ROOT, D).filter(x => x.run === run && x.expect === eid && !x.resolved).pop() : null;
  const situation = v.status === 'blocked' ? 'blocked' : gaps.length ? 'gap' : (v.status || 'todo');
  const k = consultFor({ assert: e.assert, via: e.via, why_not_ui: e.why_not_ui, op: e.observe?.op || e.op, situation, gaps, unlock: b?.unlock || v.unlock, text: b?.text || v.actual });
  const cut = s => clipText(s, 300);
  // 相关知识只收「真的在说这条」的：点名了这个用例 / 配方，或记在「取证」下且和断言有两个以上共同词。
  // 按通用词打分会把整份复盘笔记捞进来（实测捞回来的几条全是不相干的工具复盘）
  const words = [...new Set(String(e.assert || '').toLowerCase().match(/[a-z_][a-z0-9_]{3,}|[\u4e00-\u9fa5]{2,6}/g) || [])];
  const knowledge = allKnowledge(ROOT).map(x => {
    const body = `${x.heading}\n${x.text}`.toLowerCase();
    const named = body.includes(String(r.case).toLowerCase()) || (e.observe?.op && body.includes(String(e.observe.op).toLowerCase()));
    const shared = words.filter(w => body.includes(w)).length;
    return { x, keep: named || (/取证/.test(x.heading || '') && shared >= 2), score: (named ? 10 : 0) + shared };
  }).filter(y => y.keep).sort((a, b) => b.score - a.score).slice(0, 6)
    .map(({ x }) => ({ ref: `${basename(x.file)}:${x.line}`, ...(x.heading ? { heading: x.heading } : {}), text: cut(x.text) }));
  const qa = `--set ${b?.id || '<B>'} --ask ${JSON.stringify(k.owner_ask.question)} --why-you ${JSON.stringify(k.owner_ask.why)} `
    + k.owner_ask.options.map(o => `--option ${JSON.stringify(o)}`).join(' ') + ' --recommend "<你倾向哪个、为什么>"';
  return { kind: 'consult', run, case: r.case, expect: eid, demand: D, status: v.status || 'todo', situation, gaps,
    assert: e.assert, via: e.via || 'ui', ...(e.why_not_ui ? { why_not_ui: e.why_not_ui } : {}), ...(b ? { blocker: b.id, unlock: cut(b.unlock || '') } : {}),
    faces: k.faces, surfaces: k.surfaces, questions: k.questions, knowledge, owner_ask: k.owner_ask,
    // 输入来源：注入 / mock 的断言，先研究真实触发（研究卡同一套查法）
    input: (x => ({ from: x?.from || 'unknown', ...(x && x.from !== 'real' ? { research: RESEARCH_REAL, done: x.research || null, consult: `acceptkit consult ${c.case} --node ${x.node}` } : {}) }))(caseInputs(c, loadOps(), loadConfigSets(ROOT)).find(y => y.id === eid)),
    next: [
      '先自己答：照 surfaces 逐个查，能查到的入口登记成操作库配方（ops set <id> --platform P --how … --source …），再 observe',
      `查到的业务事实写进知识，下次 consult 会带出：${`acceptkit know add "<事实>" --heading 取证 --source "<哪查到的>"`}`,
      `自己答不了的才问 owner（写成他能拍板的问题）：acceptkit blockers ${D || '<D>'} ${qa}`,
    ] };
}
// ── scope：写用例之前的研究（core/scope.mjs）。要覆盖的代码清单 + 调用关系清单 → 用例声明 covers → 评审单对账 ──
// 拿 MR 的代码（拉分支、取 diff）是宿主 agent 的事：这里只收两个 commit（--range）或一份 patch（--patch）
function scopeRepos(D, opt) {
  const given = asList(opt.repo).map(s => { const [name, ...p] = s.split('='); return { name, path: p.join('=') }; });
  const repos = (given.length ? given : (loadRounds(ROOT, D)?.repos || [])).filter(r => r.path && existsSync(r.path));
  if (!repos.length) die(`不知道被测仓在哪：--repo <名>=<路径>（可给多个），或先 acceptkit round repos ${D} --repo <名>=<路径>`);
  return repos;
}
function cmdScope({ pos, opt }) {
  rejectUnknownFlags(opt, ['range', 'patch', 'skip', 'unskip', 'depth', 'also', 'audit', 'q', 'ok', 'risk', 'defer', 'refs-path', 'no-refs', 'new', 'timeout',
    'consult', 'var', 'chain', 'entry', 'path', 'know', 'no-know', 'evidence', 'test', 'doc', 'cmd', 'note', 'user']);
  if (pos[0] === 'know') return scopeKnow(pos.slice(1), opt);
  const D = pos[0];
  if (!D) die('用法：acceptkit scope <需求> --range <base>..<head> [--repo <名>=<路径>] [--also <名>=<路径>] | --patch <文件> --repo <名>=<路径>   研究这次改动要覆盖什么（--also：只查引用的参考仓，如宿主）\n'
    + '       acceptkit scope <需求>                         看清单和覆盖对账\n'
    + '       acceptkit scope <需求> --skip <编号> --why ".."  这一项不测（理由列给 owner 看）\n'
    + '       acceptkit scope <需求> --unskip <编号>         撤回不测（后来找到办法测了）\n'
    + '       acceptkit scope <需求> --audit <编号> --q 1,2 --ok --why ".." --evidence <文件>:<行>|<运行> | --q 3 --risk --case <用例> --expect <预期>   删段五问逐题记答案\n'
    + '       acceptkit scope <需求> --chain <编号> --entry ".." --path ".." --case <用例> [--know <知识> | --no-know ".."]   有存活调用方的删段认领运行期链路\n'
    + '       acceptkit scope <需求> --consult <知识> [--var 名=值]   读一份登记的关联知识（输出落盘）\n'
    + '       acceptkit scope know list | add --id <名> --doc <文件>|--cmd "<只读查询命令>" --note ".." [--user] | rm <名> [--user]   登记用例研究的关联知识');
  // 读一份关联知识：文档快照 / 命令输出落盘，记进研究；宿主读输出、据此出用例
  if (opt.consult) {
    const s = SCOPE.loadScope(ROOT, D) || die(`${D} 还没做过研究：先 acceptkit scope ${D} --range <base>..<head>`);
    const src = RK.knowledgeSources(ROOT).find(x => x.id === String(opt.consult)) || die(`没有登记关联知识 ${opt.consult}：acceptkit scope know list`);
    const vars = Object.fromEntries(asList(opt.var).map(x => { const i = x.indexOf('='); return i > 0 ? [x.slice(0, i), x.slice(i + 1)] : die(`--var 写成 名=值：${x}`); }));
    let rec; try { rec = RK.consultKnowledge(ROOT, D, src, vars, { timeoutMs: (Number(opt.timeout) || 120) * 1000 }); } catch (e) { die(e.message); }
    const { excerpt, ...keep } = rec; (s.consulted ||= []).push({ ...keep, by: opt.by && opt.by !== true ? String(opt.by) : 'executor' });
    writeFileSync(SCOPE.scopePath(ROOT, D), JSON.stringify(s, null, 1) + '\n');
    const card = { kind: 'scope_consult', demand: D, ...rec, note: `全文在 ${rec.file}：读它，对每个删段记下用了哪条（scope ${D} --chain <编号> … --know ${src.id}）${rec.exit ? `；命令退出码 ${rec.exit}，不算读成功，先查原因` : ''}` };
    if (JSON_MODE) return card;
    console.log(`✓ 关联知识 ${src.id}（${src.note}）读完：${rec.bytes} 字节 → ${rec.file}${rec.exit ? `（退出码 ${rec.exit}）` : ''}\n${excerpt}${rec.bytes > excerpt.length ? '\n…（只显示开头，全文见上面的文件）' : ''}`); return;
  }
  // 有存活调用方的删段：认领入口、链路和真实触发它的用例（工具不判断要不要测，只核对认领齐不齐）
  if (opt.chain) {
    const s = SCOPE.loadScope(ROOT, D) || die(`${D} 还没做过研究`);
    const ids = asList(opt.chain), entry = String(opt.entry || '').trim(), path = String(opt.path || '').trim(), cs = asList(opt.case);
    const usage = `用法：acceptkit scope ${D} --chain <编号> --entry "<真实入口：用户动作 / 系统事件>" --path "<入口 → … → 被删处>" --case <用例>[,<用例>] [--know <关联知识> | --no-know "<为什么用不上>"]`;
    if (entry.length < 4 || path.length < 4 || !cs.length) die(usage);
    for (const id of ids) { const it = s.items.find(i => i.id === id) || die(`${id} 不在研究清单里`);
      if (!SCOPE.CHAIN_CHANGES.has(it.change)) die(`${id} 不是删段，不用认领链路`); }
    for (const c of cs) tryLoadCase(c) || die(`没有用例 ${c}`);
    const srcs = RK.knowledgeSources(ROOT), know = asList(opt.know), noKnow = opt['no-know'] && opt['no-know'] !== true ? String(opt['no-know']).trim() : '';
    const read = new Set((s.consulted || []).filter(c => c.kind === 'doc' || c.exit === 0).map(c => c.id));
    for (const k of know) { if (!srcs.some(x => x.id === k)) die(`没有登记关联知识 ${k}`); if (!read.has(k)) die(`关联知识 ${k} 这次研究还没读：acceptkit scope ${D} --consult ${k}`); }
    if (srcs.length && !know.length && noKnow.length < 6) die(`登记了关联知识（${srcs.map(x => x.id).join(' ')}）：--know <用了哪条>，或 --no-know "<为什么这一项用不上>"`);
    for (const id of ids) (s.chain ||= {})[id] = { entry, path, cases: cs, know, no_know: noKnow || undefined, by: opt.by && opt.by !== true ? String(opt.by) : 'executor', at: new Date().toISOString() };
    writeFileSync(SCOPE.scopePath(ROOT, D), JSON.stringify(s, null, 1) + '\n');
    const card = { kind: 'scope_chain', demand: D, ids, entry, path, cases: cs, know, note: `用例的 covers 里要有 ${ids.join(' ')}，预期写稳定性判据：${SCOPE.STABILITY_CRITERIA.join(' / ')}；plan check 对账` };
    if (JSON_MODE) return card; console.log(`✓ ${ids.join(' ')} 链路：${entry} ⇒ ${path}，由 ${cs.join(' ')} 真实触发${know.length ? `（用了 ${know.join(' ')}）` : ''}\n  ${card.note}`); return;
  }
  // 删段五问：每个删段切点逐题记答案（留下来的调用链在这一点上稳不稳），由 plan check 核对
  if (opt.audit) {
    const s = SCOPE.loadScope(ROOT, D) || die(`${D} 还没做过研究`);
    const usage = `用法：acceptkit scope ${D} --audit <编号> --q 1,2 --ok --why "<为什么这一点不受影响>"  |  --audit <编号> --q 3 --risk --case <用例> --expect <预期>（这一点会出事，由这条预期抓）`;
    const ids = asList(opt.audit), qs = asList(opt.q).map(Number);
    if (!qs.length || qs.some(q => !(q >= 1 && q <= SCOPE.CUT_QUESTIONS.length))) die(usage);
    for (const id of ids) { const it = s.items.find(i => i.id === id) || die(`${id} 不在研究清单里`); if (it.change !== 'cut') die(`${id} 不是删段（删了一段、函数还留着），不用过五问`); }
    let ans;
    if (opt.ok && !opt.risk && !opt.defer) { const why = String(opt.why || '').trim(); if (why.length < 8) die('--ok 要带 --why 写清为什么这一点不受影响（例：删的分支只在规则命中时走，返回值由下面一行兜住）');
      // 「不受影响」要指得出来：代码里兜住它的那一行，或证明它的那次运行
      const ev = opt.evidence && opt.evidence !== true ? String(opt.evidence) : ''; const p = SCOPE.evidenceProblem(ROOT, s, ev);
      if (p) die(`--ok 要带 --evidence <文件>:<行>（兜住这一点的代码）或 <运行 id>（跑出来的证据）：${p}`); ans = { ok: true, why, evidence: ev }; }
    else if (opt.risk && !opt.ok) { const cs = String(opt.case || ''), ex = String(opt.expect || ''); if (!cs || !ex) die(usage); const c = tryLoadCase(cs) || die(`没有用例 ${cs}`);
      const has = []; walk(c.tree, n => (n.expect || []).forEach(e => has.push(e.id))); if (!has.includes(ex)) die(`用例 ${cs} 里没有预期 ${ex}`); ans = { risk: true, case: cs, expect: ex }; }
    // 读代码判不了、要 owner 定的：挂到评审单上的 finding（F 项），owner 看评审单时一起看到；不能空着挂不出去
    else if (opt.defer) { const fid = String(opt.defer), why = String(opt.why || '').trim(); let pl = null; try { pl = loadPlan(ROOT, D); } catch {}
      if (!(pl?.findings || []).some(f => f.id === fid)) die(`${D} 的评审单上没有 ${fid}：先 plan finding ${D} 记下要 owner 定的事`); if (why.length < 8) die('--defer 要带 --why：为什么读代码判不了'); ans = { defer: fid, why }; }
    else die(usage);
    for (const id of ids) for (const q of qs) ((s.audit ||= {})[id] ||= {})[q] = { ...ans, by: opt.by && opt.by !== true ? String(opt.by) : 'executor', at: new Date().toISOString() };
    writeFileSync(SCOPE.scopePath(ROOT, D), JSON.stringify(s, null, 1) + '\n');
    if (JSON_MODE) return { kind: 'scope_audit', demand: D, ids, q: qs, answer: ans };
    console.log(`✓ ${ids.join(' ')} 第 ${qs.join('、')} 问：${ans.ok ? `不受影响（${ans.why}）` : ans.defer ? `交 ${ans.defer} 等 owner 定（${ans.why}）` : `会出事，由 ${ans.case} 的 ${ans.expect} 抓`}`); return;
  }
  // 撤回不测：先 skip 后来找到了端上读法（例：补了观测操作），没有撤回只能手改研究文件
  if (opt.unskip) {
    const s = SCOPE.loadScope(ROOT, D) || die(`${D} 还没做过研究`);
    const ids = asList(opt.unskip), miss = ids.filter(id => !s.skipped?.[id]); if (miss.length) die(`${miss.join(' ')} 没有记为不测`);
    for (const id of ids) delete s.skipped[id];
    writeFileSync(SCOPE.scopePath(ROOT, D), JSON.stringify(s, null, 1) + '\n');
    if (JSON_MODE) return { kind: 'scope_unskip', demand: D, ids }; console.log(`✓ ${ids.join(' ')} 撤回不测，要有用例覆盖`); return;
  }
  if (opt.skip) {
    const s = SCOPE.loadScope(ROOT, D) || die(`${D} 还没做过研究：acceptkit scope ${D} --range <base>..<head>`);
    const ids = asList(opt.skip), why = String(opt.why || '').trim();
    if (why.length < 8) die('--why 写清为什么这一项不用测（例：只改了日志文案、只在测试代码里），owner 会看到');
    for (const id of ids) if (!s.items.some(i => i.id === id)) die(`${id} 不在研究清单里：acceptkit scope ${D}`);
    // 有存活生产调用方的删段：留下来的调用链在端上跑得到（不崩 / 回调回来 / 下游收到），只能认领用例
    const chainIds = new Set(SCOPE.chainItems(s).map(i => i.id)), live = ids.filter(id => chainIds.has(id));
    if (live.length) die(`${live.join(' ')} 是删段，还有存活的生产调用方：不能跳过。认领运行期链路和真实触发它的用例：acceptkit scope ${D} --chain <编号> --entry ".." --path ".." --case <用例>`);
    const test = opt.test && opt.test !== true ? String(opt.test) : '';
    { const p = SCOPE.skipReasonProblem(why, test); if (p) die(p); }
    if (test) { const p = SCOPE.evidenceProblem(ROOT, s, test); if (p) die(`--test ${p}`); }
    for (const id of ids) (s.skipped ||= {})[id] = { why, test: test || undefined, by: opt.by && opt.by !== true ? String(opt.by) : 'executor', at: new Date().toISOString() };
    writeFileSync(SCOPE.scopePath(ROOT, D), JSON.stringify(s, null, 1) + '\n');
    const card = { kind: 'scope_skip', demand: D, ids, why, note: 'plan check 会把不测的项和理由列给 owner 看' };
    if (JSON_MODE) return card; console.log(`✓ ${ids.join(' ')} 记为不测：${why}（plan check 列给 owner 看）`); return;
  }
  if (opt.range || opt.patch) {
    const repos = scopeRepos(D, opt);
    let list;
    if (opt.patch) {
      if (repos.length !== 1) die('--patch 只对应一个仓：配 --repo <名>=<路径>');
      const f = String(opt.patch); if (!existsSync(f)) die(`patch 文件不存在：${f}`);
      list = [{ ...repos[0], patch: readFileSync(f, 'utf8'), head: opt.range ? String(opt.range).split('..')[1] : 'HEAD' }];
    } else {
      const ranges = asList(opt.range), byRepo = Object.fromEntries(ranges.filter(x => x.includes('=')).map(x => x.split('=')));
      const common = ranges.find(x => !x.includes('='));
      list = repos.map(r => { const rg = byRepo[r.name] || common; if (!rg || !rg.includes('..')) return null; const [base, head] = rg.split('..'); return { ...r, base, head: head || 'HEAD' }; }).filter(Boolean);
      if (!list.length) die('--range 写成 <base>..<head>（所有仓同一段），或 <仓名>=<base>..<head>（可给多个）');
    }
    // 参考仓：只查引用、不算改动（被测代码的调用方常在宿主仓里）
    const also = asList(opt.also).map(x => { const [name, ...p] = x.split('='); return { name, path: p.join('=') }; });
    for (const a of also) if (!a.path || !existsSync(a.path)) die(`--also 的仓不在：${a.name}=${a.path}`);
    // 同一段改动已经有需求在研究：换个 id 再研究一遍是重复劳动（实测两个会话各编一个 id，两份研究抢同一块盘）
    const revOf = (path, ref) => (spawnSync('git', ['rev-parse', ref], { cwd: path, encoding: 'utf8' }).stdout || '').trim();
    if (!SCOPE.loadScope(ROOT, D) && !opt.new) { const dup = (existsSync(join(ROOT, 'state', 'plans')) ? readdirSync(join(ROOT, 'state', 'plans')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)) : []).filter(x => x !== D).map(x => { try { return [x, loadPlan(ROOT, x)]; } catch { return null; } }).filter(Boolean)
        .find(([, pl]) => (pl.code?.repos || []).some(cr => list.some(l => cr.base && cr.files && revOf(l.path, l.base) === cr.base && revOf(l.path, l.head) === cr.head)) || (pl.code?.range && list.some(l => `${l.base}..${l.head}` === pl.code.range)));
      if (dup) die(`已有需求 ${dup[0]} 覆盖同一段改动（${dup[1].title || ''}）：用 acceptkit scope ${dup[0]} …；确实是另一件事，加 --new`); }
    // 每个需求同时只跑一份研究：主仓一次研究可能跑很久，两份抢同一块盘谁都跑不完（实测）
    const lockF = SCOPE.scopePath(ROOT, D).replace(/\.json$/, '.lock');
    if (existsSync(lockF)) { let l = {}; try { l = JSON.parse(readFileSync(lockF, 'utf8')); } catch {}
      let alive = false; try { process.kill(l.pid, 0); alive = true; } catch {}
      if (alive) die(`${D} 的研究正在跑：pid ${l.pid}，开始于 ${l.at}（已 ${Math.round((Date.now() - Date.parse(l.at)) / 60000)} 分钟），命令 ${l.cmd}。等它跑完，或确认它卡死后 kill ${l.pid}`); }
    mkdirSync(dirname(lockF), { recursive: true }); writeFileSync(lockF, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), cmd: process.argv.slice(2).join(' ').slice(0, 300) }));
    let s; try {
      s = SCOPE.research(ROOT, D, list, { per: Number(opt.limit) || 30, by: opt.by && opt.by !== true ? String(opt.by) : null, also,
        refsPaths: asList(opt['refs-path']).map(String), noRefs: !!opt['no-refs'], timeoutMs: (Number(opt.timeout) || 600) * 1000,
        depth: opt.depth === undefined ? 3 : Math.max(0, Number(opt.depth) || 0), log: m => process.stderr.write(m + '\n') });
    } finally { try { unlinkSync(lockF); } catch {} }
    // 登记的关联知识：不带占位符的研究时直接读；带占位符的等宿主填值（卡片里点名）
    const srcs = RK.knowledgeSources(ROOT), know = [];
    for (const src of srcs) { if (src.vars.length) { know.push({ id: src.id, note: src.note, needs: src.vars.map(v => `--var ${v}=<值>`).join(' ') }); continue; }
      try { const rec = RK.consultKnowledge(ROOT, D, src, {}, { timeoutMs: 120_000 }); const { excerpt, ...keep } = rec; (s.consulted ||= []).push({ ...keep, by: 'scope' }); know.push({ id: src.id, note: src.note, file: rec.file, bytes: rec.bytes, exit: rec.exit, excerpt: excerpt.slice(0, 1500) }); }
      catch (e) { know.push({ id: src.id, note: src.note, error: e.message }); } }
    if (srcs.length) writeFileSync(SCOPE.scopePath(ROOT, D), JSON.stringify(s, null, 1) + '\n');
    const prod = s.items.filter(i => i.kind === 'prod');
    const card = { kind: 'scope', demand: D, items: s.items.length, prod: prod.length, graph: s.graph.length, stats: s.stats, notes: s.notes, file: SCOPE.scopePath(ROOT, D),
      note: `写用例前逐项过这份清单：生产代码的每一项都要有用例覆盖，或 scope ${D} --skip <编号> --why 写明不测的理由；`
        + '调用关系里生产代码的调用方是真实触发的线索（从用户动作一路走到它）；每条用例写 covers 声明它覆盖哪几项、这一项坏了哪条预期会失败（clarify <用例> --covers K1=E2+E3）；被删的代码还有线上代码在调的不能跳过，按调用链认领到真实触发它的稳定性用例（scope --chain）；只有没人再调的才能 --skip，靠单测兜底的用 --test 指出来；'
        + `写完 plan check ${D} 对账（没覆盖、编号不存在、用例没声明都会拦）`,
      ...(s.items.some(i => i.change === 'cut') ? { cut: s.items.filter(i => i.change === 'cut').map(i => i.id), cut_questions: SCOPE.CUT_QUESTIONS,
        cut_note: '标「删段」的项删了一段、函数还留着：调用方照旧在调它。逐项按五问过一遍留下来的调用链（调用方见调用关系），会出事的那一点写成预期并在 covers 的 fails 里点名；五问答「不受影响」要带 --evidence 指出兜住它的代码行' } : {}),
      ...(SCOPE.chainItems(s).length ? { chains: SCOPE.chainItems(s).map(i => ({ id: i.id, where: `${i.file.split('/').pop()}#${i.symbol}`, callers: SCOPE.liveCallers(s, i).length, up: (s.upchains?.[i.id]?.paths || []).slice(0, 4).map(p => p.join(' ← ')), truncated: s.upchains?.[i.id]?.truncated || undefined })),
        chain_note: `这些删段还有存活的生产调用方：不能 skip。每项从展开的调用链里找真实入口（用户动作 / 系统事件），写一条真实触发它的稳定性用例（预期：${SCOPE.STABILITY_CRITERIA.join(' / ')}），再 scope ${D} --chain <编号> --entry .. --path .. --case <用例>` } : {}),
      ...(know.length ? { knowledge: know, knowledge_note: `登记了关联知识：读每份全文（file），用它找入口、补用例；带占位符的先 scope ${D} --consult <知识> --var 名=值。每个删段 --chain 时 --know 记下用了哪条` } : {}) };
    if (JSON_MODE) return card;
    console.log(`🔎 ${D} 改动研究：${s.stats.files} 个文件、${s.stats.hunks} 处改动 → ${s.items.length} 项（生产代码 ${prod.length} 项），调用关系 ${s.graph.length} 条`
      + `${s.stats.cachedFiles ? `（${s.stats.cachedFiles} 个文件的切分复用了缓存）` : ''}`);
    for (const i of s.items) {
      const callers = s.graph.filter(g => g.to === i.id && g.kind === 'prod');
      console.log(`  ${i.id.padEnd(4)} ${i.kind === 'prod' ? '' : `[${i.kind}] `}${i.change === 'cut' ? '[删段] ' : ''}${i.file}#${i.symbol}  +${i.added}/-${i.removed}${callers.length ? `  ← 被 ${callers.length} 处生产代码引用：${[...new Set(callers.map(g => `${g.file.split('/').pop()}#${g.caller}`))].slice(0, 3).join('，')}` : ''}`);
    }
    for (const n of s.notes) console.log(`  ⚠ ${n}`);
    if (card.chains) { console.log(`\n  ${card.chains.length} 项是有存活调用方的删段：${card.chain_note}`); for (const c of card.chains.slice(0, 20)) { console.log(`    ${c.id} ${c.where}（${c.callers} 处存活调用方）`); for (const p of c.up) console.log(`      ↑ ${p}`); } }
    if (card.knowledge) { console.log(`\n  关联知识：${card.knowledge_note}`); for (const k of card.knowledge) console.log(`    ${k.id}（${k.note}）${k.file ? ` → ${k.file}（${k.bytes} 字节${k.exit ? `，退出码 ${k.exit}` : ''}）` : k.needs ? `：要填 ${k.needs}` : `：读失败 ${k.error}`}`); }
    if (card.cut) console.log(`\n  ${card.cut.length} 项是「删段」（${card.cut.slice(0, 12).join(' ')}${card.cut.length > 12 ? ' …' : ''}）：${card.cut_note}\n${card.cut_questions.map((q, k) => `    ${k + 1}. ${q}`).join('\n')}`);
    console.log(`\n  ${card.note}\n  清单原文：${card.file}`);
    return;
  }
  const s = SCOPE.loadScope(ROOT, D) || die(`${D} 还没做过研究：acceptkit scope ${D} --range <base>..<head> [--repo <名>=<路径>]`);
  let plan = null; try { plan = loadPlan(ROOT, D); } catch { /* 没评审单也能看清单 */ }
  const cases = plan ? [...planCases(plan)].map(name => ({ name, c: tryLoadCase(name) })).filter(x => x.c) : [];
  const cov = SCOPE.coverageCheck(s, cases, { sources: RK.knowledgeSources(ROOT) });
  if (JSON_MODE) return { kind: 'scope_coverage', demand: D, at: s.at, repos: s.repos, ...cov };
  console.log(`🔎 ${D} 改动研究（${s.at.slice(0, 16).replace('T', ' ')}，${s.repos.map(r => `${r.name} ${r.base ? `${String(r.base).slice(0, 9)}..${String(r.head).slice(0, 9)}` : 'patch'}`).join('；')}）`);
  for (const t of cov.table) console.log(`  ${t.id.padEnd(4)} ${t.by.length ? '✓' : t.skipped ? '–' : '✗'} ${t.kind === 'prod' ? '' : `[${t.kind}] `}${t.change === 'cut' ? '[删段] ' : ''}${t.item}${t.by.length ? `  ← ${t.by.join(' ')}` : t.skipped ? `  不测：${t.skipped}` : ''}`);
  for (const e of cov.errs) console.log(`  ❌ ${e}`);
  for (const w of cov.warns) console.log(`  ⚠ ${w}`);
}

// 登记用例研究的关联知识（项目 / 本机）：工具只登记、读取、核对用没用，不解读内容
function scopeKnow(pos, opt) {
  const sub = pos[0] || 'list';
  if (sub === 'list') { const all = RK.knowledgeSources(ROOT);
    if (JSON_MODE) return { kind: 'scope_knowledge', sources: all };
    if (!all.length) { console.log('还没登记用例研究的关联知识：acceptkit scope know add --id <名> --doc <文件> | --cmd "<只读查询命令，可带 {名字} 占位符>" --note "<能回答什么>" [--user]'); return; }
    for (const x of all) console.log(`  ${x.id.padEnd(16)} [${x.at === 'user' ? '本机' : '项目'}] ${x.doc ? `文档 ${x.doc}` : `命令 ${x.cmd}`} —— ${x.note}`); return; }
  if (sub === 'add') {
    const item = { id: String(opt.id || ''), ...(opt.doc ? { doc: String(opt.doc) } : {}), ...(opt.cmd ? { cmd: String(opt.cmd) } : {}), note: String(opt.note || '') };
    const p = RK.knowledgeItemProblem(item); if (p) die(`登记不了：${p}\n用法：acceptkit scope know add --id <名> --doc <文件> | --cmd "<只读查询命令>" --note "<能回答什么>" [--user]`);
    if (opt.user) RK.addUserKnowledge(item); else { try { addConfig(ROOT, 'research.knowledge', item); } catch (e) { die(e.message); } }
    if (JSON_MODE) return { kind: 'scope_knowledge_add', item, at: opt.user ? 'user' : 'project' };
    console.log(`✓ 登记关联知识 ${item.id}（${opt.user ? '本机' : '项目'}）：以后 scope 研究会读它，每个删段要记下用了哪条`); return; }
  if (sub === 'rm') { const id = String(pos[1] || ''); if (!id) die('用法：acceptkit scope know rm <名> [--user]');
    try { if (opt.user) RK.removeUserKnowledge(id); else removeConfig(ROOT, 'research.knowledge', id); } catch (e) { die(e.message); }
    if (JSON_MODE) return { kind: 'scope_knowledge_rm', id }; console.log(`✓ 撤掉关联知识 ${id}`); return; }
  die('用法：acceptkit scope know list | add … | rm <名> [--user]');
}

// 性质研究：该钉哪些性质（core/props.mjs）。--list 看目录；登记需求原文；对账；不适用的写理由跳过
function cmdProps({ pos, opt }) {
  rejectUnknownFlags(opt, ['list', 'text-file', 'text', 'skip', 'unskip', 'why']);
  if (opt.list || !pos[0]) { console.log(PROPS.formatCatalog()); if (!pos[0]) console.log('\n用法：acceptkit props <需求> [--text-file <需求原文> | --skip <性质> --why "…" | --unskip <性质>]'); return {}; }
  const D = String(pos[0]), plan = loadPlan(ROOT, D);
  if (!plan) die(`需求 ${D} 还没有评审单：先 acceptkit plan new ${D} …`);
  if (opt['text-file'] || opt.text) {
    const t = opt['text-file'] ? readFileSync(resolve(String(opt['text-file'])), 'utf8') : String(opt.text);
    const bad = PROPS.setRequirement(plan, t); if (bad) die(bad);
    savePlan(ROOT, plan);
  }
  if (opt.skip) {
    const id = String(opt.skip), why = String(opt.why || '').trim();
    if (!PROPS.patternById(id)) die(`性质 ${id} 不在目录里（acceptkit props --list）`);
    if (why.length < 6) die('--why 写清为什么这次不测（例：「这个应用没有日期输入」「需求明确允许重复提交」）');
    plan.props = { ...(plan.props || {}), skip: { ...(plan.props?.skip || {}), [id]: { why, at: new Date().toISOString() } } };
    savePlan(ROOT, plan);
  }
  if (opt.unskip) { const sk = { ...(plan.props?.skip || {}) }; delete sk[String(opt.unskip)]; plan.props = { ...(plan.props || {}), skip: sk }; savePlan(ROOT, plan); }
  const cov = PROPS.propsCoverage(plan, [...planCases(plan)].map(name => ({ name, c: tryLoadCase(name) })).filter(x => x.c));
  console.log(PROPS.formatProps(D, plan, cov));
  return { demand: D, requirement: cov.requirement, gaps: cov.gaps,
    patterns: cov.rows.map(r => ({ id: r.p.id, title: r.p.title, layer: r.p.layer, bugs: r.p.bugs, n: r.p.n, probes: r.p.probes, expect: r.p.expect, from: r.p.from, covered: r.covered, skip: r.skip?.why || null })) };
}

function cmdConsult({ pos, opt }) {
  // 用例评审时：consult <用例> [--node nX] 查触发方式（不用等开跑）；consult decide <T> 记 owner 改不改
  if (pos[0] === 'decide' || (pos[0] && !existsSync(resultPath(String(pos[0]))) && tryLoadCase(String(pos[0])))) return cmdConsultTrigger(pos, opt);
  const run = pos[0], eid = opt.expect;
  if (!run || !eid || eid === true) die('用法：acceptkit consult <运行> --expect <E> [--json]');
  const k = consultOf(String(run), String(eid));
  if (JSON_MODE) return k;
  const L = [`取证咨询 · ${k.case}/${k.expect}（${k.status}${k.gaps.length ? '，缺口：' + k.gaps.map(g => GAP_TEXT[g] || g).join('、') : ''}）`, `断言：${k.assert}`];
  if (k.unlock) L.push(`卡在：${k.unlock}`);
  L.push('', `判据面：${k.faces.map(f => f.label).join(' / ')}`, '', '常见取证入口（逐个问清）：');
  for (const s of k.surfaces) L.push(`  · ${s.where}：${s.ask}`);
  L.push('', '通识问题：'); k.questions.forEach((q, i) => L.push(`  ${i + 1}. ${q}`));
  L.push('', `项目里的相关知识（${k.knowledge.length}）：`); if (!k.knowledge.length) L.push('  没有检索到');
  for (const x of k.knowledge) L.push(`  ${x.ref} ${x.text}`);
  L.push('', `触发方式：${INPUTS[k.input.from] || '说不清怎么触发'}${k.input.consult ? ` —— 不是真实触发，查代码线索、提建议：${k.input.consult}` : ''}`);
  L.push('', '下一步：'); k.next.forEach(n => L.push(`  - ${n}`));
  console.log(mask(ROOT, L.join('\n')));
}

// ── consult 的触发方式用法（用例评审时）：acceptkit consult <用例> [--node nX] ──
// 一步不是真实触发：在被测代码里找线索 → 执行者往上追到真实入口、写测法建议（--propose）→ owner 定改不改（consult decide）
function demandsOfCase(name) {
  const dir = join(ROOT, 'state', 'plans'); let fs = []; try { fs = readdirSync(dir).filter(f => f.endsWith('.json')); } catch { return []; }
  return fs.map(f => f.replace(/\.json$/, '')).filter(D => { try { return planCases(loadPlan(ROOT, D)).has(name); } catch { return false; } });
}
function consultTrigger(caseName, opt) {
  const c = loadCase(caseName), ops = loadOps();
  const Ds = opt.demand ? [String(opt.demand)] : demandsOfCase(c.case);
  let repos = [...asList(opt.repo).map(s => { const [name, ...p] = s.split('='); return { name, path: p.join('=') }; }),
    ...Ds.flatMap(D => loadRounds(ROOT, D)?.repos || [])].filter((r, i, a) => r.path && existsSync(r.path) && a.findIndex(x => x.path === r.path) === i);
  let borrowed = null;
  if (!repos.length) {
    const plats = new Set(normalizePlatforms(c));
    const others = readdirSync(join(ROOT, 'state', 'plans')).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, ''))
      .filter(D => { try { const p = loadPlan(ROOT, D); return !p.platform || plats.has(p.platform); } catch { return false; } })
      .flatMap(D => (loadRounds(ROOT, D)?.repos || []).map(r => ({ ...r, from: D })));
    // 只借一个需求的：最近登记过被测仓、仓还在的那个（借好几个需求的会把新旧版本的代码混在一起）
    const mt = D => { try { return statSync(join(ROOT, 'state', 'rounds', `${D}.json`)).mtimeMs; } catch { return 0; } };
    const live = others.filter(r => existsSync(r.path)), pick = [...new Set(live.map(r => r.from))].sort((a, b) => mt(b) - mt(a))[0];
    repos = live.filter(r => r.from === pick); borrowed = repos.length ? repos.map(r => `${r.name}←${r.from}`) : null;
  }
  const steps = opt.node ? [TC.findStep(c, String(opt.node)) || die(`用例 ${c.case} 里没有节点 ${opt.node}（编号见 acceptkit steps ${c.case}）`)].map(x => ({ ...x, ...stepInput(x.n, ops, typeof c.input === 'string' ? { from: c.input } : c.input) }))
    : TC.nonRealSteps(c, ops);
  const props = TC.loadProposals(ROOT).filter(p => p.case === c.case);
  const items = steps.map(s => {
    const anchors = TC.anchorsOf(s.n), sources = repos.length ? TC.traceSources(repos, TC.literalValues(s.n)) : [];
    return { node: s.id, op: s.n.op, from: s.from, by: s.by, fields: s.fields, anchors,
      sources, // 追到了发出点就不再铺字段命中清单：链比清单有用，清单在大仓上也慢
      leads: repos.length && !sources.length ? TC.codeLeads(repos, anchors) : null, scripts: TC.projectScripts(ROOT, anchors), real_ops: TC.realOps(ops, anchors),
      proposals: props.filter(p => p.node === s.id) };
  });
  return { kind: 'consult_trigger', case: c.case, demands: Ds, repos: repos.map(r => r.name), ...(borrowed ? { borrowed } : {}), steps: items, research: RESEARCH_REAL,
    next: [
      ...(repos.length ? (borrowed ? [`这个需求没登记被测仓，借用了同平台其他需求登记的（${borrowed.join(' ')}）；版本不对就登记这个需求自己的：acceptkit round repos ${Ds[0] || '<需求>'} --repo <名>=<路径>`] : [])
        : [`项目里没有任何同平台的被测仓可读：acceptkit round repos ${Ds[0] || '<需求>'} --repo <名>=<路径>（或这次临时 --repo <名>=<路径>）`]),
      '这张卡要你交出东西：每个不是真实触发的步骤，写一份测法建议（--propose），或者写明追不到（input.research verdict=none）。只把线索转述给用户不算做完',
      '线索只是起点：组装点是手写字段在生产代码里算出来的地方，从它往上追调用方，追到用户动作、真实请求，或调试 / 工具代码、项目脚本里能碰到的入口',
      `追到了就写测法建议交 owner 定：acceptkit consult ${c.case} --node <节点> --propose --real "<真实情况下什么产生这个输入>" --evidence "<文件:行 这里是什么>" [--evidence …] --how "<换成怎么测>" --catches "<能多验到哪一段>" [--prep "<开测前要先补什么、多大工作量>"]${Ds[0] ? ` --demand ${Ds[0]}` : ''}`,
      '追不到任何入口、也补不出来：在这一步写 input.research = { tried, alt, verdict: "none" }，登记 finding 交 owner 定要不要接受只验判定那一段的风险',
    ] };
}
function cmdConsultTrigger(pos, opt) {
  if (pos[0] === 'decide') {
    const id = pos[1] || die('用法：acceptkit consult decide <T> --adopt --why "<为什么改得成>" | --reject --by <owner> --quote "<原话>"');
    if (!opt.adopt === !opt.reject) die('要么 --adopt 要么 --reject');
    if (opt.reject && (!opt.by || SELF_DECIDER.test(String(opt.by)))) die('不改 = 接受只验判定那一段的风险，只认 owner 本人：--by <他> --quote "<原话>"；先登记 finding 问他（改得成就自己 --adopt --why …）');
    let p; try { p = TC.decideProposal(ROOT, String(id), { adopt: !!opt.adopt, by: opt.by && !SELF_DECIDER.test(String(opt.by)) ? String(opt.by) : null, quote: opt.quote && String(opt.quote), why: opt.why && String(opt.why) }); } catch (e) { die(e.message); }
    if (JSON_MODE) return p;
    console.log(`✓ ${p.id} ${p.status === 'adopted' ? '改成真实触发' : '不改'}（${p.decided_by}：「${p.quote}」）`);
    if (p.status === 'adopted') console.log(`  接着：${p.prep ? `先${p.prep}；` : ''}把它登记成操作并标真实触发（acceptkit ops set <op> --platform P --how … --input real），用例 ${p.case} 的 ${p.node} 挂上这个 op_id，plan recheck --why 记下`);
    return;
  }
  const caseName = String(pos[0]);
  if (opt.steps) {
    // 步骤咨询（core/step-consult.mjs）：从提测内容 + 项目操作集推出明确的操作步骤；--apply 把明确的那些写回（记下来源），拿不准的列候选
    const c = loadCase(caseName), ops = loadOps(), Ds = opt.demand ? [String(opt.demand)] : demandsOfCase(c.case);
    const surface = Ds.flatMap(D => (loadPlan(ROOT, D)?.surfaces || []).filter(s => [...(s.reuse || []), ...(s.new || [])].includes(c.case)).map(s => [s.change, s.why, s.risk].filter(Boolean).join(' '))).join(' ').slice(0, 1500);
    const items = stepCandidates(c, ops, { surface });
    let applied = 0;
    if (opt.apply) {
      const raw = JSON.parse(readFileSync(c._path, 'utf8'));
      const nodes = new Map(), exps = new Map();
      (function w(ns, p) { (ns || []).forEach((n, i) => { const id = `${p}${i + 1}`; nodes.set(id, n); (n.expect || []).forEach(e => exps.set(e.id, e)); w(n.children, `${id}.`); }); })(raw.tree, 'n');
      for (const it of items.filter(x => x.pick)) {
        const cand = it.candidates.find(x => x.op === it.pick);
        if (it.type === 'step') { const n = nodes.get(it.at); if (!n || n.op_id) continue;
          (raw.clarified ||= []).push({ at: new Date().toISOString(), via: 'consult --steps', what: `node ${it.at} → 操作 ${it.pick}`, before: { op: n.op } });
          // 原文是机器的计划（JSON / 模板）：原样留进 note，这一步写成操作的人话
          if (STRUCT_IN_TEXT.test(String(n.op || '')) || emptySlots(n)) { n.note = [n.note, String(n.op)].filter(Boolean).join('\n'); n.op = ops[it.pick].title; }
          n.op_id = it.pick; applied++; }
        else { const e = exps.get(it.at); if (!e || [].concat(e.see || []).length) continue;
          (raw.clarified ||= []).push({ at: new Date().toISOString(), via: 'consult --steps', what: `expect ${it.at} ← 操作 ${it.pick} 的人看步骤`, before: { see: null } });
          e.see = cand.human; applied++; }
      }
      if (applied) writeFileSync(c._path, JSON.stringify(raw, null, 2) + '\n');
    }
    const after = caseClarity(opt.apply ? JSON.parse(readFileSync(c._path, 'utf8')) : c, ops);
    const ret = { kind: 'consult_steps', case: c.case, surface: surface.slice(0, 300), items, applied, status: after.status, left: after.steps.length + after.expects.length,
      next: ['明确的（pick）可以 --apply 写回；拿不准的照 candidates 挑一个：acceptkit clarify <用例> --node <nX> --op-id <操作> / --expect <E> --see …；都不对就照提测内容自己写，或 consult <用例> 查真实触发'] };
    if (JSON_MODE) return ret;
    console.log(`步骤咨询 · ${c.case}（提测内容：${surface ? surface.slice(0, 60) + '…' : '评审单里没找到'}）`);
    for (const it of items) console.log(`■ ${it.at} ${it.type === 'step' ? '步骤' : '预期'}：${it.msg.slice(0, 60)}\n  ${it.candidates.length ? it.candidates.map(x => `${x.op === it.pick ? '✓' : '·'} ${x.op}「${x.title}」[${x.score}]${x.input === 'injected' ? '（注入）' : ''}`).join('  ') : '没有候选：照提测内容自己写，或先给相关操作补人看步骤'}`);
    console.log(`${opt.apply ? `写回 ${applied} 处，` : ''}现在：${after.status === 'clear' ? '清晰' : `还有 ${after.steps.length + after.expects.length} 处不清晰`}`);
    return;
  }
  if (opt.propose) {
    let p; try { p = TC.addProposal(ROOT, { demand: opt.demand && String(opt.demand), caseName: loadCase(caseName).case, node: String(opt.node || die('--propose 要配 --node')), real: opt.real && String(opt.real), evidence: [].concat(opt.evidence || []).map(String), how: opt.how && String(opt.how), prep: opt.prep && String(opt.prep), catches: opt.catches && String(opt.catches) }); } catch (e) { die(e.message); }
    if (JSON_MODE) return p;
    console.log(`✓ 测法建议 ${p.id} 已记下，等 owner 定改不改（next 会出 attention 卡片）`); return;
  }
  const k = consultTrigger(caseName, opt);
  if (JSON_MODE) return k;
  const L = [`触发方式咨询 · ${k.case}${k.demands.length ? `（${k.demands.join(' ')}）` : ''} · 读的被测仓：${k.borrowed ? `${k.borrowed.join(' ')}（借用）` : k.repos.join(' ') || '没有'}`];
  if (!k.steps.length) L.push('', '每一步都已说清是真实触发或只 mock 全局信号，没有要查的');
  for (const s of k.steps) {
    L.push('', `■ ${s.node}「${clipText(s.op, 80)}」：${s.from === 'unknown' ? '说不清怎么触发' : INPUTS[s.from] || s.from}${s.by === 'literal' ? '（文字里手写了输入字段）' : ''}`);
    if (s.fields.length) L.push(`  手写字段：${s.fields.join('、')}`);
    L.push(`  锚点：${s.anchors.join('、') || '（这一步没有可搜的名字：在节点上写清喂的是什么，或挂 op_id）'}`);
    if (s.sources.length) {
      L.push('  真实代码里哪里产生同样的取值（从发出点往上追，[入口] = 界面 / 工具 / 入口类代码，真实触发多半就在这）：');
      for (const x of s.sources) L.push(`    「${x.value}」 ${x.chain.map(c => `${c.entry ? '[入口] ' : ''}${c.repo}:${c.file}:${c.line}${c.fn ? ` ${c.fn}()` : ''}`).join('  ←  ')}`);
    }
    if (s.leads) {
      L.push(`  组装点（生产代码，按命中锚点数排）：${s.leads.assembly.length ? '' : '没找到'}`);
      s.leads.assembly.forEach(f => L.push(`    ${f.repo}:${f.file} [${f.anchors.join(',')}]  ${f.lines[0] || ''}`));
      L.push(`  工具 / 调试代码里的入口：${s.leads.tools.length ? '' : '没找到'}`);
      s.leads.tools.forEach(f => L.push(`    ${f.repo}:${f.file} [${f.anchors.join(',')}]  ${f.lines[0] || ''}`));
      if (s.leads.tests) L.push(`  测试代码里命中 ${s.leads.tests} 处（不说明真实路径，没列）`);
    }
    if (s.scripts.length) L.push(`  项目脚本：${s.scripts.map(x => `${x.file}[${x.anchors.join(',')}]`).join('  ')}`);
    if (s.real_ops.some(o => o.anchors.length)) L.push(`  已登记的真实触发操作：${s.real_ops.filter(o => o.anchors.length).map(o => `${o.op}（${o.title}）`).join('；')}`);
    s.proposals.forEach(p => L.push(`  测法建议 ${p.id} [${({ proposed: '等 owner 定', adopted: '同意改', rejected: '不改' })[p.status]}]：${p.how}`));
  }
  L.push('', '查法：'); k.research.forEach((x, i) => L.push(`  ${i + 1}. ${x}`));
  L.push('', '下一步：'); k.next.forEach(n => L.push(`  - ${n}`));
  console.log(mask(ROOT, L.join('\n')));
}

// ════════════ ask：要 owner 回答的事只有这一个入口（core/ask-gate.mjs）════════════
const ASK_USAGE = '用法：acceptkit ask <需求> --question "…" --kind behavior|others|irreversible|risk --context "…" --why-you "…" --option "做法 => 后果" --option … --recommend "…" [--not-mine "…"]\n       acceptkit ask answer <需求> <Q> --by <他> --quote "<原话>" [--option <序号>] | withdraw <需求> <Q> --why "…" | list <需求>';
function cmdAsk({ pos, opt }) {
  const sub = ['answer', 'withdraw', 'list'].includes(pos[0]) ? pos[0] : 'new';
  const D = String((sub === 'new' ? pos[0] : pos[1]) || die(ASK_USAGE));
  if (sub === 'list') { const xs = AG.loadAsks(ROOT, D); if (JSON_MODE) return { demand: D, asks: xs };
    if (!xs.length) { console.log(`${D} 没有提过问`); return; }
    for (const x of xs) console.log(`${x.id} [${({ open: '待答', answered: '已答', withdrawn: '已撤回' })[x.status]}] ${x.question}${x.answer ? ` → 「${x.answer.quote}」（${x.answer.by}）` : ''}`); return; }
  if (sub === 'answer') { let x; try { x = AG.answerAsk(ROOT, D, String(pos[2] || die(ASK_USAGE)), { by: opt.by && String(opt.by), quote: opt.quote && String(opt.quote), option: opt.option }); } catch (e) { die(e.message); }
    if (SELF_DECIDER.test(String(opt.by))) die(`--by ${opt.by} 是执行者自己：答复只记 owner 本人`);
    if (JSON_MODE) return x; console.log(`✓ ${x.id} 已答：「${x.answer.quote}」`); return; }
  if (sub === 'withdraw') { let x; try { x = AG.withdrawAsk(ROOT, D, String(pos[2] || die(ASK_USAGE)), opt.why); } catch (e) { die(e.message); }
    if (JSON_MODE) return x; console.log(`✓ ${x.id} 已撤回：${x.withdrawn.why}`); return; }
  const a = { question: opt.question && String(opt.question), kind: opt.kind && String(opt.kind), context: opt.context && String(opt.context), why_you: opt['why-you'] && String(opt['why-you']),
    options: [].concat(opt.option || []).map(String), recommend: opt.recommend && String(opt.recommend) };
  const g = AG.askCheck(ROOT, D, `${a.question || ''} ${a.context || ''}`, { plan: loadPlan(ROOT, D), blockers: readBlockers(ROOT, D), notMine: opt['not-mine'] });
  if (!g.ok) { if (JSON_MODE) return { kind: 'ask_refused', why: g.why, ref: g.ref, text: g.text, message: g.msg }; die(`这件事不该问 owner：${g.msg}`); }
  const bad = AG.askShapeProblems(a);
  if (bad.length) die(`owner 拿到这个问题定不了，先补：\n   · ${bad.join('\n   · ')}`);
  const x = AG.addAsk(ROOT, D, { ...a, ...(g.overrode ? { not_mine: String(opt['not-mine']), overrode: g.overrode, ...(g.overrode_text ? { overrode_text: g.overrode_text } : {}) } : {}) });
  if (JSON_MODE) return x;
  console.log(`✓ 已记下 ${x.id}，等 owner 答。回复和状态汇报里只写「${x.id}」和待答几条，不要复述问题；next 会出一张汇总卡给他`);
}

// ════════════ clarify：跑过的用例改清晰（core/clarity.mjs）════════════
// 不靠卡片上一段话让执行者手改用例：工具从那次运行里取出每一步、每条预期的事实（这一步跑过的命令、截的图、观测打开的页和读到的值）当候选，
// 执行者照事实写成人话，用这条命令写回；工具核对写得够不够具体、有没有空值，不够就拒收并说怎么改；每次写回记下来源运行和改前的样子。
const CLARIFY_USAGE = '用法：acceptkit clarify <用例> [--run <运行>] --json            看哪里不清晰、那次执行的事实\n'
  + '       acceptkit clarify <用例> --node <nX> --op "进入「…」页，点击「…」" [--param 名=值 …] [--op-id <操作>] [--run <运行>]\n'
  + '       acceptkit clarify <用例> --expect <E> --see "进入「…」页" --see "看「…」这一行是不是 …" [--run <运行>]\n'
  + '       acceptkit clarify <用例> --unexecutable --why "<为什么做不了，至少 10 字>" --fix "<要补什么才能跑、谁来补>" [--recommend "<移出还是保留、为什么>"] [--run <运行>]\n'
  + '       acceptkit clarify <用例> --executable --why "<补了什么>"\n'
  + '       acceptkit clarify <用例> --covers K1=E2+E3,K3=E5 [--demand <需求>]  声明覆盖范围：scope 研究的编号 = 这一项坏了会失败的预期\n'
  + '       acceptkit clarify <用例> --precondition-set <序号|new> --text … --how op:<操作>|manual --why … | --precondition-rm <序号>\n'
  + '       acceptkit clarify <用例> --node <nX> --input real|mock-global|injected --why … [--mock 字段 --scope global|call-site|tool] [--real-twin <E>]\n'
  + '       acceptkit clarify <用例> --node <nX> --danger <publish|delete|…> --confirm "<谁同意的>" | --clear-params\n'
  + '       acceptkit clarify <用例> --waive <检查编号> --why … [--expect <E>] [--by <owner> --quote "<原话>"]\n'
  + '       acceptkit clarify <用例> --add-node … | --remove-node <nX> --why … | --move-under <nX> | --add-expect … | --remove-expect <E> --why …\n'
  + '       acceptkit clarify <用例> --expect <E> --because-from step --because-step <nX> --because-input … --why …   （每项的参数以 acceptkit protocol 里 clarify 的定义为准）';
function clarifyFacts(c, runId) {
  if (!runId || !existsSync(resultPath(runId))) return null;
  const r = loadResult(runId), journal = RP.journalOf(ROOT, runId);
  const act = e => e.exit === 0 && !['next', 'read', 'context', 'consult', 'steps', 'report', 'clarify', 'timing'].includes(e.argv[0]);
  const byNode = id => journal.filter(e => act(e) && e.argv.some((a, i) => (a === '--step' || a === '--node') && e.argv[i + 1] === id)).map(e => e.argv.filter(a => a !== runId).join(' '));
  return { run: runId, steps: r.steps || {}, results: r.results || {}, byNode, all: journal.filter(act).map(e => e.argv.filter(a => a !== runId).join(' ')) };
}
function cmdClarify({ pos, opt }) {
  const c = loadCase(String(pos[0] || die(CLARIFY_USAGE))), ops = loadOps();
  const runs = existsSync(RUNS) ? readdirSync(RUNS).filter(d => { try { return JSON.parse(readFileSync(join(RUNS, d, 'result.json'), 'utf8')).case === c.case; } catch { return false; } }).sort() : [];
  const runId = opt.run ? String(opt.run) : runs.at(-1) || null;
  const raw = JSON.parse(readFileSync(c._path, 'utf8'));
  const stamp = (what, before) => { (raw.clarified ||= []).push({ at: new Date().toISOString(), run: runId, what, before }); };
  const save = () => { writeFileSync(c._path, JSON.stringify(raw, null, 2) + '\n'); const k = caseClarity(raw, ops);
    return { kind: 'clarify', case: c.case, status: k.status, left: [...k.steps, ...k.expects], ...(k.status === 'unclear' ? { note: `还有 ${k.steps.length + k.expects.length} 处不清晰：acceptkit clarify ${c.case} --json 看事实` } : { note: `改完了：acceptkit plan recheck <需求> --case ${c.case} --why "跑过后改清晰"` }) }; };
  // 节点认位置编号（n1.2）也认稳定 id（nid）：位置编号挪了节点就变，评审记录和改法命令用的是 nid
  const findNode = id => { let hit = null; (function w(ns, p) { (ns || []).forEach((n, i) => { const pos = `${p}${i + 1}`; if (pos === id || n.nid === id) hit = n; w(n.children, `${pos}.`); }); })(raw.tree, 'n'); return hit; };
  const findExp = id => { let hit = null; (function w(ns) { (ns || []).forEach(n => { (n.expect || []).forEach(e => { if (e.id === id) hit = e; }); w(n.children); }); })(raw.tree); return hit; };
  // 声明覆盖范围（scope 研究的编号）：编号要在用例所属需求的研究清单里
  if (opt.covers) {
    // --covers K3=E2+E3,K5：等号后面是「这一项坏了会失败的预期」
    const parsed = asList(opt.covers).map(x => { const [id, f] = x.split('='); return f ? { id, fails: f.split('+').filter(Boolean) } : id; });
    const ids = parsed.map(x => typeof x === 'string' ? x : x.id), Ds = opt.demand ? [String(opt.demand)] : demandsOfCase(c.case);
    const known = new Set(Ds.flatMap(D => (SCOPE.loadScope(ROOT, D)?.items || []).flatMap(i => [i.id, i.key])));
    const bad = ids.filter(x => !known.has(x));
    if (!known.size) die(`用例所属需求（${Ds.join(' ') || '没有评审单引用它'}）还没做改动研究：acceptkit scope <需求> --range <base>..<head>`);
    if (bad.length) die(`这些编号不在研究清单里：${bad.join(' ')}（acceptkit scope ${Ds[0]} 看清单）`);
    const eids = new Set(allExpects(raw).map(e => e.id)), noE = parsed.flatMap(x => typeof x === 'string' ? [] : x.fails).filter(e => !eids.has(e));
    if (noE.length) die(`用例里没有这些预期：${noE.join(' ')}`);
    stamp('covers', raw.covers || null); raw.covers = parsed;
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${c.case} 覆盖 ${parsed.map(x => typeof x === 'string' ? `${x}（没写坏了哪条预期会失败）` : `${x.id}→${x.fails.join('+')}`).join(' ')}`); return;
  }
  if (opt.unexecutable) {
    const why = String(opt.why || '').trim(); if (why.length < 10) die('判不可执行要写清为什么做不了（--why，至少 10 字）：例「这一步在真实世界里没有入口，业务方确认（finding F12）」');
    // 判了不可执行要问 owner 移出还是保留：「保留」的后果就是要补什么，不写他没法比
    const fix = String(opt.fix || '').trim(); if (fix.length < 4) die('判不可执行还要写 --fix "<要补什么才能跑、谁来补>"：owner 要据此定移出这次验收还是保留等补齐');
    stamp('unexecutable', raw.unexecutable || null);
    raw.unexecutable = { why, fix, ...(opt.recommend ? { recommend: String(opt.recommend) } : {}), at: new Date().toISOString(), run: runId };
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${c.case} 判成不可执行；这是验的范围变了，plan recheck 时写理由，需求页会列给 owner`); return;
  }
  // 补齐了、能跑了：清掉不可执行（owner 定了保留的那条，清掉后照常派运行）
  if (opt.executable) {
    if (!raw.unexecutable) die(`${c.case} 没判不可执行`);
    const why = String(opt.why || '').trim(); if (why.length < 6) die('清掉不可执行要写 --why "<补了什么、现在为什么能跑>"');
    stamp(`恢复可执行：${why}`, raw.unexecutable); delete raw.unexecutable;
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${c.case} 恢复可执行，照 next 开运行`); return;
  }
  // 用例资产退役：已有新验收形态替代或机制已下线时标为 retired，防止后续需求再 --reuse 复活旧账
  if (opt.retire) {
    const why = String(opt.why || '').trim(); if (why.length < 6) die('退役用例要写 --why "<为什么退役>"（至少 6 字）');
    const replacedBy = opt['replaced-by'] ? String(opt['replaced-by']).trim() : null;
    if (replacedBy && !tryLoadCase(replacedBy)) die(`--replaced-by ${replacedBy} 对应的用例不存在`);
    stamp(`退役：${why}`, raw.retired || null);
    raw.retired = { at: new Date().toISOString(), by: opt.by ? String(opt.by) : 'owner', why, ...(replacedBy ? { replaced_by: replacedBy } : {}) };
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${c.case} 已标为退役${replacedBy ? `（替代用例：${replacedBy}）` : ''}，后续需求不再允许 --reuse`); return;
  }
  if (opt.unretire) {
    if (!raw.retired) die(`${c.case} 没有标为退役`);
    const why = String(opt.why || '').trim(); if (why.length < 6) die('恢复退役用例要写 --why "<为什么重新启用>"');
    stamp(`取消退役：${why}`, raw.retired); delete raw.retired;
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${c.case} 已取消退役，可重新复用`); return;
  }
  // 删一条断言：验的范围变了（plan recheck 时写理由、列给 owner），删前的样子留底；别的断言 input.real_twin 指向它的一并清掉
  if (opt['remove-expect']) {
    const id = String(opt['remove-expect']), why = String(opt.why || '').trim();
    if (why.length < 6) die('删断言要写 --why（为什么删）：删断言是验的范围变了，理由会列给 owner');
    let gone = null;
    (function w(ns) { (ns || []).forEach(n => { const i = (n.expect || []).findIndex(e => e.id === id); if (i >= 0) { gone = n.expect[i]; n.expect.splice(i, 1); } w(n.children); }); })(raw.tree);
    if (!gone) die(`用例 ${c.case} 里没有断言 ${id}`);
    stamp(`删断言 ${id}：${why}`, { expect: gone });
    (function w(ns) { (ns || []).forEach(n => { (n.expect || []).forEach(e => { if (e.input && typeof e.input === 'object' && e.input.real_twin === id) { stamp(`${e.id} 的 real_twin（指向已删的 ${id}）清掉`, { input: { ...e.input } }); delete e.input.real_twin; } }); w(n.children); }); })(raw.tree);
    const out = save(); if (JSON_MODE) return out; console.log(`✓ 删了 ${id}（删前的样子留在改动记录里）；plan recheck 时写理由`); return;
  }
  // 删一个节点：只删空的（它和子孙都没有预期）—— 走不到的分支、条件恒真留下的空壳；带预期的先逐条 --remove-expect，删验的范围要单独讲理由
  // 挪节点：把一支（连同下面的预期）挂到另一步下面，成为它的最后一个子节点 —— 例：分组标题和产生结果的那一步平级时，挪到那一步下面
  // 加一步：挂在某一步下面（成为它的最后一个子节点），或用 root 加在最外层；新节点分配新的 nid（避开用过和删掉的）
  if (opt['add-node']) {
    const under = String(opt['add-node']), text = String(opt.op || '').trim(); if (!text) die('--add-node 要配 --op "<这一步：在哪 + 做什么 + 输入什么>"');
    const dest = under === 'root' ? null : (findNode(under) || die(`用例 ${c.case} 里没有节点 ${under}`));
    const used = new Set([].concat(raw.retired_nids || [])); (function w(ns) { (ns || []).forEach(n => { if (n.nid) used.add(n.nid); w(n.children); }); })(raw.tree);
    let nid; for (let i = 0; ; i++) { nid = 's' + createHash('sha256').update(`${c.case}|add|${under}|${text}|${i}`).digest('hex').slice(0, 4); if (!used.has(nid)) break; }
    const node = { nid, kind: 'action', op: text, ...(opt['op-id'] ? { op_id: String(opt['op-id']) } : {}) };
    if (opt['op-id'] && !ops[String(opt['op-id'])]) die(`操作 ${opt['op-id']} 不存在`);
    if (opt.param) node.params = Object.fromEntries([].concat(opt.param).map(String).map(x => { const i = x.indexOf('='); if (i < 1) die(`--param 写成 名=值（写了 ${x}）`); return [x.slice(0, i), x.slice(i + 1)]; }));
    stamp(`加一步 ${nid}（在 ${under} 下面）`, null);
    if (dest) (dest.children ||= []).push(node); else raw.tree.push(node);
    const out = save(); if (JSON_MODE) return out; console.log(`✓ 加了一步 ${nid}（在 ${under} 下面）；下面的预期 / 子步骤用 --move-under 挪过来`); return;
  }
  // 预期挪到另一步下：because 指的那一步跟着换成新位置，不然 E1 的因果会指到旧步骤
  // 改断言的说法（不改意思）：例如「喂命中事件」改成真实操作后的说法、去掉示例 id。原句留在改动记录里，--why 说清意思没变
  // 写回的文字里有 U+FFFD（替换字符）：多半是上游拼接截断了多字节字，写进去就成了谁都读不懂的乱码 —— 拒收
  { const bad = Object.entries(opt).filter(([, v]) => [].concat(v).some(x => typeof x === 'string' && x.includes('\uFFFD'))).map(([k]) => '--' + k);
    if (bad.length) die(`${bad.join('、')} 里有乱码字符（U+FFFD）：先把原文改对再写回`); }
  if (opt.expect && opt.assert && !opt['add-expect'] && !opt['observe-op']) {
    const e = (function f(ns) { for (const n of ns || []) { const x = (n.expect || []).find(e => e.id === String(opt.expect)) || f(n.children); if (x) return x; } return null; })(raw.tree) || die(`没有预期 ${opt.expect}`);
    const why = String(opt.why || '').trim(); if (why.length < 6) die('改断言说法要写 --why：为什么意思没变');
    const text = String(opt.assert).trim(); if (!text) die('--assert 不能为空');
    stamp(`预期 ${e.id} 改说法：${why}`, { assert: e.assert });
    e.assert = text;
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${e.id} 断言改了说法（原句在改动记录里）`); return;
  }
  if (opt.expect && opt['move-under']) {
    const id = String(opt.expect), to = String(opt['move-under']);
    let parent = null; (function w(ns) { for (const n of ns || []) { if ((n.expect || []).some(e => e.id === id)) parent = n; w(n.children); } })(raw.tree);
    const dest = findNode(to); if (!parent) die(`用例 ${c.case} 里没有预期 ${id}`); if (!dest) die(`用例 ${c.case} 里没有节点 ${to}`);
    const i = parent.expect.findIndex(e => e.id === id), e = parent.expect[i];
    stamp(`预期 ${id} 挪到 ${to} 下面`, { from: parent.nid || null, to });
    parent.expect.splice(i, 1); if (!parent.expect.length) delete parent.expect;
    if (e.because?.from === 'step' && dest.nid) e.because.step = dest.nid;
    (dest.expect ||= []).push(e);
    const out = save(); if (JSON_MODE) return out; console.log(`✓ 预期 ${id} 挪到 ${to} 下面${e.because?.from === 'step' ? '（because 指向的步骤已改成新位置，理由要不要改自己看）' : ''}`); return;
  }
  if (opt.node && opt['move-under']) {
    const from = String(opt.node), to = String(opt['move-under']);
    if (to === from || to.startsWith(from + '.')) die(`不能把 ${from} 挪到它自己下面`);
    let parent = null, idx = -1;
    (function w(ns, p) { (ns || []).forEach((n, i) => { const pos = `${p}${i + 1}`; if (pos === from || n.nid === from) { parent = ns; idx = i; } w(n.children, `${pos}.`); }); })(raw.tree, 'n');
    const dest = findNode(to);
    if (!parent) die(`用例 ${c.case} 里没有节点 ${from}`); if (!dest) die(`用例 ${c.case} 里没有节点 ${to}`);
    const moved = parent[idx];
    stamp(`节点 ${from} 挪到 ${to} 下面`, { from, to });
    (dest.children ||= []).push(moved); parent.splice(idx, 1);
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${from} 挪到 ${to} 下面（节点编号会变，clarify <用例> 看新编号）`); return;
  }
  if (opt['remove-node']) {
    const id = String(opt['remove-node']), why = String(opt.why || '').trim();
    if (why.length < 6) die('删节点要写 --why（例：条件恒真，F 支走不到）');
    let parent = null, idx = -1;
    (function w(ns, p) { (ns || []).forEach((n, i) => { const pos = `${p}${i + 1}`; if (pos === id || n.nid === id) { parent = ns; idx = i; } w(n.children, `${pos}.`); }); })(raw.tree, 'n');
    if (!parent) die(`用例 ${c.case} 里没有节点 ${id}`);
    const exps = []; (function w(n) { (n.expect || []).forEach(e => exps.push(e.id)); (n.children || []).forEach(w); })(parent[idx]);
    if (exps.length) die(`${id} 下面还有预期 ${exps.join('、')}：先逐条 clarify --remove-expect（删验的范围要讲理由），再删节点`);
    stamp(`删节点 ${id}：${why}`, { node: parent[idx] });
    { const gone = []; (function w(n) { if (n.nid) gone.push(n.nid); (n.children || []).forEach(w); })(parent[idx]); if (gone.length) raw.retired_nids = [...new Set([...[].concat(raw.retired_nids || []), ...gone])]; }
    parent.splice(idx, 1);
    const out = save(); if (JSON_MODE) return out; console.log(`✓ 删了空节点 ${id}（后面的兄弟节点编号会前移；删前的样子留在改动记录里）`); return;
  }
  // 节点种类：动作 / 分组。分组只是标题（下面挂子步骤或预期），不能带操作、参数、触发声明 ——
  // 带着它们改成分组，挂在下面的预期就会从「注入」变成看上去的「真实」（触发来源跳过分组）
  if (opt.node && opt.kind) {
    const n = findNode(String(opt.node)) || die(`用例 ${c.case} 里没有节点 ${opt.node}`), k = String(opt.kind);
    if (!['action', 'group'].includes(k)) die('--kind 只能是 action / group');
    if (k === 'group' && !(n.children || []).length && !(n.expect || []).length) die(`${opt.node} 下面既没有子步骤也没有预期：不是分组标题`);
    if (k === 'group' && (n.op_id || n.params || n.input || n.data)) die(`${opt.node} 挂着操作 / 参数 / 触发声明：它是一步动作，不能改成分组（先把动作拆成单独一步）`);
    stamp(`node ${opt.node} 种类 → ${k}`, { kind: n.kind || null });
    n.kind = k;
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.node} → ${k === 'group' ? '分组标题' : '动作'}`); return;
  }
  // 手写字段说清范围（Q34）：一项一项登记 { field, scope, why }；call-site 字段还要 --real-twin 指向同用例里一条真实触发的预期
  if ((opt.node || opt.expect) && (opt.mock || opt['real-twin']) && !opt.input) {
    const host = opt.node ? (findNode(String(opt.node)) || die(`用例 ${c.case} 里没有节点 ${opt.node}`)) : (findExp(String(opt.expect)) || die(`没有断言 ${opt.expect}`));
    const inp = typeof host.input === 'string' ? { from: host.input } : { ...(host.input || {}) };
    stamp(`${opt.node ? `node ${opt.node}` : `expect ${opt.expect}`} 手写字段范围`, { input: host.input ?? null });
    const fields = asList(opt.mock);
    if (fields.length) {
      const scope = String(opt.scope || '');
      if (!['global', 'call-site', 'tool'].includes(scope)) die('--scope 只能是 global（全局信号）/ call-site（调用点上的字段）/ tool（操作自己的参数，不进被测系统的输入）');
      const why = String(opt.why || '').trim(); if (why.length < 6) die('写 --why：这个字段为什么手写、取值依据是什么');
      inp.mocks = [...[].concat(inp.mocks || []).filter(m => !fields.includes(m.field)), ...fields.map(field => ({ field, scope, why }))];
    }
    if (opt['real-twin']) { const t = String(opt['real-twin']); if (!findExp(t)) die(`real_twin 指向的 ${t} 不在这条用例里`); inp.real_twin = t; }
    host.input = inp;
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.node || opt.expect} 记下手写字段${fields.length ? ` ${fields.join('、')}（${opt.scope}）` : ''}${opt['real-twin'] ? `，真实对照 ${opt['real-twin']}` : ''}`); return;
  }
  // 豁免一条检查：写在用例上（或 --expect 那条预期上）。接受风险类（规则 waiveNeeds=owner）要 owner 原话，执行者自己的理由盖不掉
  if (opt.waive) {
    const rule = String(opt.waive), def = [...QRULES, ...(PACK.qualityRules || [])].find(r => r.id === rule) || die(`没有检查 ${rule}`);
    const why = String(opt.why || '').trim() || die('缺 --why（为什么这条用例可以例外）');
    const entry = { rule, why };
    if (def.waiveNeeds === 'owner') {
      if (!String(opt.by || '').trim() || !String(opt.quote || '').trim()) die(`${rule} 是接受风险类的检查，豁免要 owner 原话：--by <owner> --quote "<他的原话>"（没有原话就先 acceptkit ask 问他）`);
      Object.assign(entry, { by: String(opt.by), quote: String(opt.quote) });
    }
    const host = opt.expect ? (findExp(String(opt.expect)) || die(`用例 ${c.case} 里没有预期 ${opt.expect}`)) : raw;
    stamp(`${opt.expect ? `expect ${opt.expect}` : 'case'} 豁免 ${rule}`, { quality_waive: host.quality_waive || null });
    host.quality_waive = [...[].concat(host.quality_waive || []).filter(w => w.rule !== rule), entry];
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.expect || '用例'} 豁免 ${rule}${entry.quote ? `（${entry.by} 原话）` : ''}`); return;
  }
  // 危险动作标记（Q06）：外发 / 破坏性的一步写成结构化字段，执行前就知道要谁点头；只写在文字里，执行到一半才发现要停下等人
  if (opt.node && opt.danger) {
    const n = findNode(String(opt.node)) || die(`用例 ${c.case} 里没有节点 ${opt.node}`), k = String(opt.danger);
    const confirm = String(opt.confirm || '').trim() || die('缺 --confirm "执行前要谁点头、为什么能做"（例：执行者自己，只发给自己可见的内容）');
    stamp(`node ${opt.node} 危险标记`, { danger: n.danger || null });
    n.danger = { kind: k, confirm };
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.node} 标了危险动作 ${k}：${confirm}`); return;
  }
  if (opt.node && (opt.config || opt['no-config'])) {
    const n = findNode(String(opt.node)) || die(`用例 ${c.case} 里没有节点 ${opt.node}`), sets = loadConfigSets(ROOT);
    const add = asList(opt.config), drop = new Set(asList(opt['no-config']));
    const miss = add.filter(id => !sets[id]); if (miss.length) die(`没有配置集 ${miss.join(' ')}（acceptkit configset show）`);
    stamp(`node ${opt.node} 配置集`, { config: n.config || null });
    n.config = [...new Set([...[].concat(n.config || []).filter(id => !drop.has(id)), ...add])]; if (!n.config.length) delete n.config;
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.node} 的配置集：${(n.config || []).join(' ') || '（无）'}`); return;
  }
  const viaOf = () => { if (!opt.via) return null; const via = String(opt.via);
    if (!['ui', 'log', 'diag', 'debugger', 'cli', 'sidecar'].includes(via)) die('--via 只能是 ui / log / diag / debugger / cli / sidecar');
    if (via !== 'ui' && String(opt['why-not-ui'] || '').trim().length < 6) die('--via 不是 ui 要写 --why-not-ui：界面上为什么看不到（先找过 app 自带的调试页）');
    return via === 'ui' ? { via } : { via, why_not_ui: String(opt['why-not-ui']) }; };
  // 改一条预期自己声明的触发来源：步骤换成真实触发后，预期上残留的「注入」声明要跟着改，否则 Q32/Q33 仍按注入算
  // 因果：这条预期的结果从哪来。step = 链上哪一步的什么输入（input 要是那一步原文里的字）；state = 验启动 / 配置后的状态；artifact = 静态产物
  if (opt.expect && opt['because-from']) {
    const e = findExp(String(opt.expect)) || die(`没有断言 ${opt.expect}`), from = String(opt['because-from']), why = String(opt.why || '').trim();
    if (!['step', 'state', 'artifact'].includes(from)) die('--because-from 只能是 step / state / artifact');
    if (!why) die('写 --why：为什么这个输入（或这个状态）会产生这条预期要看的结果');
    let b = { from, why };
    if (from === 'step') {
      const ref = String(opt['because-step'] || die('--because-from step 要给 --because-step <nX 或 nid>：链上哪一步'));
      // 按 id 在要写回的那份树（raw）上找：c 是读进来校验用的另一份，对象不是同一个
      const x = CR.walk({ tree: raw.tree }).find(y => (y.n.expect || []).some(z => z.id === e.id)), st = [...x.chain, x].find(y => y.ref === ref || y.pos === ref);
      if (!st || CR.kindOf(st.n) !== 'action') die(`${ref} 不是 ${opt.expect} 链上的动作（链上：${[...x.chain, x].filter(y => CR.kindOf(y.n) === 'action').map(y => y.pos).join('、') || '没有动作'}）`);
      const input = String(opt['because-input'] || die('--because-from step 要给 --because-input "<那一步输入了什么，原文里的字>"'));
      { const src = [st.n.op || '', ...Object.entries(st.n.params || {}).flatMap(([k, v]) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return [s, `${k}=${s}`]; }), ...(st.n.op_id ? fillHuman(expandHuman(ops, st.n.op_id, new Set(), CR.reviewPlatform(c)), st.n.params || {}) : [])];
        const nz = s => String(s).replace(/[「」『』“”"'\s]/g, '').toLowerCase();
        if (!src.some(x => nz(x).includes(nz(input)))) die(`--because-input「${input}」不是 ${ref} 那一步（文字 / 参数 / 操作步骤）里的字：写那一步真正输入了什么`); }
      b = { from, step: st.n.nid || st.pos, input, why };
    }
    stamp(`expect ${opt.expect} because → ${from}`, { because: e.because ?? null }); e.because = b;
    if (opt.role) { if (!['claim', 'control', 'precondition'].includes(String(opt.role))) die('--role 只能是 claim / control / precondition'); e.role = String(opt.role); }
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.expect} 的结果来自：${from === 'step' ? `${b.step}「${b.input}」` : from}`); return;
  }
  if (opt.expect && opt.role && !opt['observe-op'] && !opt.see) {
    const e = findExp(String(opt.expect)) || die(`没有断言 ${opt.expect}`), role = String(opt.role);
    if (!['claim', 'control', 'precondition'].includes(role)) die('--role 只能是 claim / control / precondition');
    stamp(`expect ${opt.expect} role → ${role}`, { role: e.role ?? null }); e.role = role; if (opt['demand-ref']) e.demand_ref = String(opt['demand-ref']);
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.expect} 是${{ claim: '验需求本身', control: '对照', precondition: '前置检查' }[role]}`); return;
  }
  // 前置条件：一条一项 { text, op_id? , manual?: { why } }。要么有操作能建立，要么写明人工确认的理由（评审 C2）；改前的样子留底
  if (opt['precondition-set'] != null || opt['precondition-rm'] != null) {
    const pres = [].concat(raw.preconditions || []).map(p => typeof p === 'string' ? { text: p } : p);
    const why = String(opt.why || '').trim(); if (!why) die('写 --why：为什么这样改 / 删这条前置');
    if (opt['precondition-rm'] != null) { const i = Number(opt['precondition-rm']);
      if (!Number.isInteger(i) || !pres[i]) die(`没有第 ${opt['precondition-rm']} 条前置（共 ${pres.length} 条，从 0 数）`);
      stamp(`删前置 #${i}：${why}`, { precondition: pres[i] }); pres.splice(i, 1); }
    else { const k = String(opt['precondition-set']), i = k === 'new' ? pres.length : Number(k);
      if (k !== 'new' && (!Number.isInteger(i) || !pres[i])) die(`没有第 ${k} 条前置（共 ${pres.length} 条，从 0 数；加一条写 new）`);
      const text = String(opt.text || pres[i]?.text || '').trim(); if (!text) die('写 --text：这条前置是什么');
      const how = String(opt.how || ''), m = how.match(/^op:(.+)$/);
      if (!(m || how === 'manual')) die('--how 只能是 op:<操作 id> 或 manual');
      if (m && !ops[m[1]]) die(`操作 ${m[1]} 不存在`);
      const next = { text, ...(m ? { op_id: m[1] } : { manual: { why } }) };
      stamp(k === 'new' ? `加前置 #${i}` : `改前置 #${i}：${why}`, { precondition: pres[i] ?? null }); pres[i] = next; }
    raw.preconditions = pres;
    const out = save(); if (JSON_MODE) return out; console.log(`✓ 前置条件 ${pres.length} 条`); return;
  }
  // 撤掉沿链继承来的配置集（例：反臂「撤掉 mock 后冷启动」挂在「mock 成关」下面，要把那份 mock 去掉）
  if (opt.node && (opt['config-unset'] || opt['no-config-unset'])) {
    const n = findNode(String(opt.node)) || die(`用例 ${c.case} 里没有节点 ${opt.node}`);
    const add = [].concat(opt['config-unset'] || []).map(String), rm = [].concat(opt['no-config-unset'] || []).map(String);
    const sets = loadConfigSets(ROOT); for (const id of add) if (!sets[id]) die(`配置集 ${id} 没有登记`);
    const why = String(opt.why || '').trim(); if (add.length && !why) die('写 --why：为什么这一步要撤掉它（例：这一臂验撤掉 mock 后的行为）');
    stamp(`node ${opt.node} 撤掉继承的配置集 ${add.join(',')}${rm.length ? ` / 取消撤掉 ${rm.join(',')}` : ''}`, { config_unset: n.config_unset ?? null });
    n.config_unset = [...new Set([...[].concat(n.config_unset || []).filter(x => !rm.includes(x)), ...add])]; if (!n.config_unset.length) delete n.config_unset;
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.node} 起不再生效：${[].concat(n.config_unset || []).join('、') || '（无）'}`); return;
  }
  // 一步自己声明触发来源：没挂操作、或者注入是观测操作代做的（界面上没有能照着点的一步）—— 声明写在步骤上，评审时看得到理由
  if (opt.node && opt.input && !opt['op-id'] && !opt.op) {
    const n = findNode(String(opt.node)) || die(`用例 ${c.case} 里没有节点 ${opt.node}`), from = String(opt.input);
    if (!['real', 'mock-global', 'injected'].includes(from)) die('--input 只能是 real / mock-global / injected');
    if (CR.kindOf(n) === 'group') die(`${opt.node} 是分组标题，不是一步：触发来源写在它下面的动作上`);
    const why = String(opt.why || '').trim(); if (!why) die('写 --why：为什么是这种触发（注入的写为什么造不出真实输入）');
    stamp(`node ${opt.node} 触发来源 → ${from}`, { input: n.input ?? null }); n.input = { ...(n.input && typeof n.input === 'object' ? n.input : {}), from, why };
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.node} 触发来源：${from}`); return;
  }
  if (opt.expect && opt.input && !opt['observe-op'] && !opt.see) {
    const e = findExp(String(opt.expect)) || die(`没有断言 ${opt.expect}`), from = String(opt.input);
    if (!['real', 'mock-global', 'injected'].includes(from)) die('--input 只能是 real / mock-global / injected');
    if (from !== 'real' && String(opt.why || '').trim().length < 6) die(`--input ${from} 要写 --why：为什么不能真实触发`);
    stamp(`expect ${opt.expect} 触发来源 → ${from}`, { input: e.input ?? null });
    const prev = e.input && typeof e.input === 'object' ? e.input : {};
    e.input = from === 'real' ? { from } : { ...prev, from, why: String(opt.why) };
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.expect} 触发来源：${from}`); return;
  }
  if (opt.expect && opt.via && !opt['observe-op'] && !opt.see) {
    const e = findExp(String(opt.expect)) || die(`没有断言 ${opt.expect}`), v = viaOf();
    stamp(`expect ${opt.expect} 读取通道 → ${v.via}`, { via: e.via || null, why_not_ui: e.why_not_ui || null });
    if (v.via === 'ui') { delete e.via; delete e.why_not_ui; } else Object.assign(e, v);
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.expect} 读取通道：${v.via}`); return;
  }
  if (opt['add-expect'] || (opt.expect && opt['observe-op'])) {
    const op = String(opt['observe-op'] || die('要给 --observe-op <观测操作>')), o = ops[op] || die(`操作库里没有 ${op}`);
    const params = Object.fromEntries([].concat(opt.param ?? []).map(String).map(x => { const i = x.indexOf('='); if (i < 1) die(`--param 写成 名=值（写了 ${x}）`); return [x.slice(0, i), x.slice(i + 1)]; }));
    let checks; try { checks = opt.checks ? JSON.parse(String(opt.checks)) : null; } catch { die('--checks 要是 JSON 数组：[{"pick":"read.x","predicate":{"eq":"y"},"say":"人话"}]'); }
    if (opt['add-expect']) {
      const n = findNode(String(opt.node || die('--add-expect 要配 --node <加在哪一步下>'))) || die(`用例 ${c.case} 里没有节点 ${opt.node}`);
      const id = String(opt['add-expect']); if (findExp(id)) die(`${id} 已经有了`);
      const assert = String(opt.assert || '').trim(); if (!assert) die('--assert 写一句话：功能坏了这条会不会失败');
      if (!checks?.length) die('--checks 至少一条判据（机判才算数）');
      const e = { id, assert, ...(viaOf() || {}), ...(opt.detail ? { detail: String(opt.detail) } : {}), ...([].concat(opt.see || []).length ? { see: [].concat(opt.see).map(String) } : {}),
        observe: { op, ...(Object.keys(params).length ? { params } : {}), checks }, ...(o.input ? { input: { from: o.input, why: `观测操作 ${op} 登记的输入` } } : {}) };
      (n.expect ||= []).push(e); stamp(`node ${opt.node} 加断言 ${id}`, null);
      if (opt['twin-of']) { const t = findExp(String(opt['twin-of'])) || die(`没有断言 ${opt['twin-of']}`);
        stamp(`expect ${opt['twin-of']} 的真实对照 → ${id}`, { input: t.input || null }); t.input = { ...(typeof t.input === 'string' ? { from: t.input } : t.input || {}), real_twin: id }; }
    } else {
      const e = findExp(String(opt.expect)) || die(`没有断言 ${opt.expect}`);
      stamp(`expect ${opt.expect} 换观测 → ${op}`, { observe: e.observe });
      // 前提（guards：读空时记「阻塞」而不是「失败」）在同一个观测操作上沿用；换了观测操作就不再适用，提示重写
      const prevObs = e.observe || {}, keepGuards = prevObs.op === op ? { ...(prevObs.guards ? { guards: prevObs.guards } : {}), ...(prevObs.guard ? { guard: prevObs.guard } : {}), ...(prevObs.fallback ? { fallback: prevObs.fallback } : {}) } : {};
      if (prevObs.op && prevObs.op !== op && (prevObs.guards || prevObs.guard)) console.error(`⚠️ ${e.id} 换了观测操作（${prevObs.op} → ${op}），原来的前提 guards 不再适用、已去掉：读空时会判失败，需要的话给新观测补前提`);
      e.observe = { op, ...(Object.keys(params).length ? { params } : {}), checks: checks || e.observe?.checks || [], ...keepGuards };
      { const v = viaOf(); if (v) { if (v.via === 'ui') { delete e.via; delete e.why_not_ui; } else Object.assign(e, v); } }
      if (o.input) e.input = { ...(typeof e.input === 'string' ? {} : e.input || {}), from: o.input, why: `观测操作 ${op} 登记的输入` };
    }
    const out = save(); if (JSON_MODE) return out; console.log(`✓ 已写回（${out.status === 'clear' ? '用例清晰' : out.note}）；改了判法的旧结论 plan recheck 时作废重测`); return;
  }
  if (opt.node && opt['to-op']) {
    const n = findNode(String(opt.node)) || die(`用例 ${c.case} 里没有节点 ${opt.node}`);
    const cmd = commandOf(n.op) || die(`${opt.node} 的文字里没有命令可提（反引号里的命令或 adb / am start …）`);
    const human = [].concat(opt.human || []).map(String).filter(Boolean);
    if (!human.length || !human.every(h => CONCRETE_STEP.test(h))) die('--human 写人话：打开「…」页 / 点击「…」…（每一步都说得出具体对象）；命令会作为这个操作的机器步骤，看板上悬停看');
    const id = String(opt['to-op']), plat = String(c.platform || 'android').split(/[,/]/)[0], cur = ops[id];
    if (cur && JSON.stringify(cur).indexOf(cmd) < 0) die(`操作库里已经有 ${id}，做法和这条命令不一样：换个名字，或直接 --op-id ${id}`);
    if (!cur) O.writeOp(ROOT, id, { title: human[0], why: `从用例 ${c.case} ${opt.node} 提出来的操作`, human, platform: plat, recipe: { steps: [{ do: human.join('，'), cmd }], state: 'confirmed', source: `clarify ${c.case} ${opt.node}` } });
    stamp(`node ${opt.node} → 操作 ${id}`, { op: n.op, op_id: n.op_id }); n.op = human.join('，'); n.op_id = id;
    const out = save();
    // 同一条命令在别的用例里也写着：列出来，一条命令挂到同一个操作上
    const same = readdirSync(join(ROOT, 'cases')).filter(f => f.endsWith('.case.json') && f !== `${c.case}.case.json`).filter(f => { try { return readFileSync(join(ROOT, 'cases', f), 'utf8').includes(cmd.slice(0, 60)); } catch { return false; } }).map(f => f.replace(/\.case\.json$/, ''));
    if (JSON_MODE) return { ...out, op: id, same_command_in: same };
    console.log(`✓ ${opt.node} 挂上操作 ${id}「${human[0]}」（命令作为机器步骤，看板悬停看）${same.length ? `\n  同一条命令还写在：${same.slice(0, 10).join(' ')} —— 用 clarify <用例> --node <nX> --op-id ${id} 挂上` : ''}`); return;
  }
  if (opt.node) {
    const n = findNode(String(opt.node)) || die(`用例 ${c.case} 里没有节点 ${opt.node}（编号见 acceptkit clarify ${c.case} --json）`);
    const next = { ...n, ...(opt.op ? { op: String(opt.op) } : {}), ...(opt['op-id'] ? { op_id: String(opt['op-id']) } : {}) };
    if (opt.param) next.params = Object.fromEntries([].concat(opt.param).map(String).map(x => { const i = x.indexOf('='); if (i < 1) die(`--param 写成 名=值（写了 ${x}）`); return [x.slice(0, i), x.slice(i + 1)]; }));
    // 换了操作，旧操作的参数留着会被当成这一步手写的输入（Q34）、也误导看的人：要能整个去掉
    if (opt['clear-params']) { if (opt.param) die('--clear-params 和 --param 只能二选一'); delete next.params; }
    const k = caseClarity({ case: c.case, platform: c.platform, tree: [{ ...next, expect: [], children: [] }] }, ops);   // 带平台：只登记了某一端人看步骤的操作才认得出
    if (k.steps.length) die(`这样写还是不清晰：${k.steps[0].msg}\n   写成「动作 + 对象」：进入「…」页、点击「…」、在「…」输入 …，命令写在反引号里；常用的挂 --op-id（操作要有人看的步骤：ops set <op> --human …）`);
    stamp(`node ${opt.node}`, { op: n.op, op_id: n.op_id, params: n.params }); Object.assign(n, next); if (opt['clear-params']) delete n.params;
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.node} 已改清晰（${out.status === 'clear' ? '用例清晰了' : out.note}）`); return;
  }
  if (opt.expect) {
    const e = findExp(String(opt.expect)) || die(`用例 ${c.case} 里没有预期 ${opt.expect}`);
    const see = [].concat(opt.see || []).map(String).map(s => s.trim()).filter(Boolean);
    if (!see.length) die('--see 至少一步：进哪一页、看哪一行、怎样算对');
    // 怎么看要落到页面上的东西：至少一步说得出具体对象（引号里的页 / 行 / 按钮，或命令）
    if (!see.some(s => /[「『“"'‘][^」』”"'’]{1,40}[」』”"'’]|`[^`]{2,}`/.test(s))) die('--see 要说得出具体看哪里：页名、那一行的名字、按钮写在「」里，例：进入「启动链路」页 → 看「did assembly succeed」这一行是不是 yes');
    // --say：判据的人话，按判据顺序一句对一条（「did assembly succeed」这一行是 yes），看板上替换机器判据
    const say = [].concat(opt.say || []).map(String).filter(Boolean);
    const b = e.observe?.by ? Object.values(e.observe.by)[0] : e.observe;
    if (say.length && say.length > (b?.checks || []).length) die(`--say 给了 ${say.length} 句，这条预期只有 ${(b?.checks || []).length} 条判据：一句对一条`);
    stamp(`expect ${opt.expect}`, { see: e.see || null, say: (b?.checks || []).map(ch => ch.say || null) }); e.see = see;
    say.forEach((x, i) => { b.checks[i].say = x; });
    const out = save(); if (JSON_MODE) return out; console.log(`✓ ${opt.expect} 写清了怎么看（${out.status === 'clear' ? '用例清晰了' : out.note}）`); return;
  }
  // 只看：哪里不清晰 + 那次执行的事实（候选）
  const k = caseClarity(c, ops), f = clarifyFacts(c, runId);
  // 界面上的字要真的在：叫人点、叫人找的名字在被测代码里逐字找不到，就是写错了或者是编的（例：页面上根本没有「执行路径」这几个字）
  { const plat = String(c.platform || '').split(/[,/]/)[0] || null, Ds = demandsOfCase(c.case);
    const repos = Ds.flatMap(D => loadRounds(ROOT, D)?.repos || []).filter((r, i, a) => r.path && existsSync(r.path) && a.findIndex(x => x.path === r.path) === i);
    const lines = []; (function w(ns, p) { (ns || []).forEach((n, i) => { const id = `${p}${i + 1}`;
      // 操作的人看步骤按模板核对（不填参数）：{param.x} 填进来的是数据（策略名、单元名），不是界面上的字
      if (n.op_id) lines.push({ at: id, ls: expandHuman(ops, n.op_id, new Set(), plat) }); else lines.push({ at: id, ls: [n.op] });
      (n.expect || []).forEach(e => { const b = e.observe?.by ? Object.values(e.observe.by)[0] : e.observe;
        // 读的是文件 / 工具输出（不在界面上验，或观测配方不是界面通道）：「」里是文件里的字段名、取值，不是界面上的字，不去被测代码里找
        // （12-01 实测：「怎么看」引用计数文件里方法名那一行，被判「照页面上实际的字写」，和「行名写在「」里」两头卡住）
        if ((e.via || 'ui') !== 'ui' || nonUiRead(e, plat, ops)) return;
        lines.push({ at: e.id, ls: expandRefs(ops, [].concat(e.see || []).length ? [].concat(e.see) : expandHuman(ops, b?.op, new Set(), plat), new Set(), plat) }); });
      w(n.children, `${id}.`); }); })(c.tree, 'n');
    // 跑完的核对：这一步截图那一刻画面上的字（screen_texts）里，找不到步骤叫人点 / 找的名字 —— 代码里有、画面上没有（要先滑动、其实在别的页）
    if (f) for (const x of lines.filter(y => y.at.startsWith('n'))) {
      const shots = (f.steps[x.at]?.evidence || []).map(e => { try { return JSON.parse(readFileSync(join(runDir(f.run), e + '.json'), 'utf8')); } catch { return null; } }).filter(m => m?.screen_texts);
      if (!shots.length) continue;
      const seen = shots.flatMap(m => m.screen_texts).join('\n'), miss = TC.uiNames(x.ls).filter(nm => !seen.includes(nm));
      if (miss.length) { k.steps.push({ at: x.at, level: 'vague', msg: `跑的时候这一步的截图上没出现「${miss.join('」「')}」（${f.run}）：照当时画面上的字改，要先滑动 / 切页的把那一步写上` }); k.status = 'unclear'; }
    }
    const missAll = TC.missingNamesBatch(repos, lines.map(x => TC.uiNames(x.ls)), join(ROOT, 'state', 'cache', 'ui-names.json'));
    for (const [i, x] of lines.entries()) { const miss = missAll[i]; if (miss?.length) { (x.at.startsWith('n') ? k.steps : k.expects).push({ at: x.at, level: 'vague', msg: `说叫人点 / 找的「${miss.join('」「')}」在被测代码里逐字找不到：照页面上实际的字写（clarify 写回）` }); k.status = 'unclear'; } } }
  const items = [...k.steps.map(x => ({ ...x, type: 'step', facts: f ? { did: f.byNode(x.at), shots: (f.steps[x.at]?.evidence || []) } : null,
      fix: `acceptkit clarify ${c.case} --node ${x.at} --op "<进入「…」页，点击「…」>"` })),
    ...k.expects.map(x => { const v = f?.results[x.at] || {}; return { ...x, type: 'expect', facts: f ? { status: v.status || 'todo', read: v.actual || '', evidence: v.evidence || [], spec: (() => { let e = null; (function w(ns) { (ns || []).forEach(n => { (n.expect || []).forEach(y => { if (y.id === x.at) e = y; }); w(n.children); }); })(c.tree); return e?.observe ? { op: e.observe.op, params: e.observe.params } : null; })() } : null,
      fix: `acceptkit clarify ${c.case} --expect ${x.at} --see "进入「…」页" --see "看「…」这一行是不是 …"` }; })];
  const card = { kind: 'clarify', case: c.case, status: k.status, run: f?.run || null, items, ...(f ? { did_in_run: f.all.slice(-30) } : {}),
    note: k.status === 'unclear' ? '照 facts（那次执行实际做了什么、截了什么、读到了什么）写成人话，用每项的 fix 命令写回；做不了的整条判不可执行：acceptkit clarify ' + c.case + ' --unexecutable --why "…" --fix "<要补什么才能跑>"（之后照 unexec_due 卡片自己定补齐 / 替代 / 移出）' : '已经清晰' };
  if (JSON_MODE) return card;
  console.log(`用例 ${c.case}：${CLARITY_LABEL[k.status]}${f ? `（事实取自 ${f.run}）` : '（还没跑过，没有执行事实）'}`);
  for (const it of items) { console.log(`■ ${it.at}：${it.msg}`); if (it.facts?.did?.length) console.log(`  这一步跑过：${it.facts.did.join(' ； ')}`);
    if (it.facts?.shots?.length) console.log(`  截图：${it.facts.shots.join(' ')}`); if (it.facts?.spec) console.log(`  观测：${it.facts.spec.op} ${JSON.stringify(it.facts.spec.params || {}).slice(0, 160)}`);
    if (it.facts?.read) console.log(`  读到：${String(it.facts.read).slice(0, 160)}`); console.log(`  写回：${it.fix}`); }
}

// ════════════ configset：配置集（一组用例跑之前被测端处在什么配置下）════════════
const CFGSET_USAGE = '用法：acceptkit configset set <id> [--title "…"] --item 名=值 [--item …] --kind mock|env [--why "…"] [--apply <操作>] [--cost heavy|medium|light] [--match <正则>] [--override-file <路径>] [--replace]\n       acceptkit configset show [<id>] | diff <id> <id> | rm <id>（没有用例引用才删）';
function cmdConfigSet({ pos, opt }) {
  const sub = pos[0] || 'show', sets = loadConfigSets(ROOT);
  if (sub === 'set') {
    const id = pos[1] || die(CFGSET_USAGE);
    const kind = opt.kind ? String(opt.kind) : null;
    const items = [].concat(opt.item || []).map(String).map(x => { const i = x.indexOf('='); if (i < 1) die(`--item 要写成 名=值（写了 ${x}）`);
      return {
        key: x.slice(0, i).trim(), value: x.slice(i + 1).trim(),
        ...(kind ? { kind } : {}),
        ...(opt.why ? { why: String(opt.why) } : {}),
        ...(opt.apply ? { apply: String(opt.apply) } : {}),
        ...(opt.cost ? { cost: String(opt.cost) } : {}),
        ...(opt.match ? { match: String(opt.match) } : {}),
        ...(opt['override-file'] ? { override_file: String(opt['override-file']) } : {}),
      }; });
    let s; try { s = writeConfigSet(ROOT, id, { title: opt.title && String(opt.title), items, replace: !!opt.replace }); } catch (e) { die(e.message); }
    if (JSON_MODE) return { id, ...s };
    console.log(`✓ 配置集 ${id}「${s.title}」${s.items.length} 项；用例或节点写 config: ["${id}"] 引用`); return;
  }
  // 拆分配置集后旧的那份没人用了：没有删的命令，执行者只能留着或手改数据文件。还有用例引用的不删
  if (sub === 'rm') {
    const id = pos[1] || die(CFGSET_USAGE); if (!sets[id]) die(`没有配置集 ${id}`);
    const used = [...knownCaseNames()].filter(n => { const c = tryLoadCase(n); if (!c) return false; let hit = [].concat(c.config || []).includes(id); const w = ns => (ns || []).forEach(x => { if ([].concat(x.config || []).includes(id)) hit = true; w(x.children); }); w(c.tree); return hit; });
    if (used.length) die(`配置集 ${id} 还被 ${used.length} 条用例引用：${used.slice(0, 5).join(' ')}${used.length > 5 ? ' …' : ''}`);
    removeConfigSet(ROOT, id); if (JSON_MODE) return { removed: id };
    console.log(`✓ 删了配置集 ${id}`); return;
  }
  if (sub === 'diff') {
    const [a, b] = [pos[1], pos[2]].map(x => sets[x] ? { id: x, ...sets[x] } : die(`没有配置集 ${x}`));
    const d = configDiff(a, b);
    if (JSON_MODE) return { a: a.id, b: b.id, diff: d };
    console.log(d.length ? [`${a.id} 和 ${b.id} 不同的 ${d.length} 项：`, ...d.map(x => `  ${x.key}：${x.a ?? '（没有）'} | ${x.b ?? '（没有）'}`)].join('\n') : `${a.id} 和 ${b.id} 一样`); return;
  }
  if (sub !== 'show') die(CFGSET_USAGE);
  const ids = pos[1] ? [pos[1]] : Object.keys(sets);
  if (JSON_MODE) return Object.fromEntries(ids.map(id => [id, sets[id] || null]));
  if (!ids.length) { console.log(`还没有配置集。${CFGSET_USAGE}`); return; }
  for (const id of ids) { const s = sets[id] || die(`没有配置集 ${id}`);
    console.log(`■ ${id}「${s.title}」`); s.items.forEach(x => console.log(`  ${x.key} = ${x.value}  [${ITEM_KINDS[x.kind] || x.kind}]${x.why ? ` —— ${x.why}` : ''}${x.apply ? `（用 @${x.apply} 施加）` : ''}`)); }
}

// ════════════ read：卡片 read 指针指向的长内容，分页取 ════════════
// 卡片只给预览；要全文时按资源名分页读，执行者不必一次读完整个运行目录（docs/002-protocol.md 第一节）。
const READ_USAGE = '资源名：plan/D、finding/D/F3、blocker/D/B2、case/C、case/C#n1.2、run/R、run/R/E1、run/R/step/n1、run/R/file/<相对路径>、context/R/n1';
function cmdRead({ pos }) {
  const { opt } = parseArgs(process.argv.slice(3));
  const res = String(pos[0] || die(`用法：acceptkit read <资源> [--offset N] [--limit M] [--json]\n   ${READ_USAGE}`));
  const page = readResource(res, opt);
  if (JSON_MODE) return page;
  if (page.type === 'text') console.log(page.text);
  else for (const it of page.items) console.log(JSON.stringify(it));
  const end = page.offset + (page.type === 'text' ? page.text.length : page.items.length);
  console.error(`（第 ${page.offset}–${end} ${page.type === 'text' ? '字' : '项'}，共 ${page.total}`
    + `${page.next_offset !== null ? `；下一页：acceptkit read ${res} --offset ${page.next_offset}` : '；到头了'}）`);
}
const clipText = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
const asText = v => mask(ROOT, JSON.stringify(v, null, 2));   // #secret 的值不经 read 流出
function readResource(res, opt) {
  const [kind, ...rest] = res.split('/');
  const text = t => pageText(res, t, opt);
  if (kind === 'plan' && rest.length === 1) return text(asText(loadPlan(ROOT, rest[0]) || die(`没有需求 ${rest[0]} 的评审单：acceptkit plan new ${rest[0]} …`)));
  if (kind === 'finding' && rest.length === 2)
    return text(asText((loadPlan(ROOT, rest[0])?.findings || []).find(f => f.id === rest[1]) || die(`需求 ${rest[0]} 里没有 finding ${rest[1]}`)));
  if (kind === 'blocker' && rest.length === 2)
    return text(asText(readBlockers(ROOT, rest[0]).find(b => b.id === rest[1]) || die(`需求 ${rest[0]} 的阻塞台账里没有 ${rest[1]}`)));
  // context 卡片把长内容截到 300 字；这里给不截断的全文（已遮蔽）
  if (kind === 'context' && rest.length === 2) return text(asText(contextOf(rest[0], rest[1], { full: true })));
  if (kind === 'case' && rest.length === 1) {
    const [name, nodeId] = rest[0].split('#');
    if (!existsSync(casePath(name))) die(`没有用例 ${name}`);
    const c = loadCase(name); delete c._path;
    if (!nodeId) return text(asText(c));
    let hit = null;
    walk(c.tree, (n, path, id) => { if (id === nodeId) hit = { nodeId: id, path, ...n }; });
    return text(asText(hit || die(`用例 ${name} 里没有节点 ${nodeId}（acceptkit steps ${name} 看编号）`)));
  }
  if (kind === 'run' && rest.length) {
    const run = rest[0];
    if (!existsSync(resultPath(run))) die(`没有运行 ${run}`);
    const r = loadResult(run); const c = loadCase(r.case_ref || r.case);
    if (rest.length === 1) {
      const items = [
        ...allExpects(c).map(e => { const x = r.results?.[e.id] || {};
          return { expect: e.id, status: x.status || 'todo', assert: clipText(e.assert, 120), ...(x.actual ? { actual: clipText(x.actual, 200) } : {}), evidence: x.evidence || [] }; }),
        ...allNodes(c).map(n => ({ node: n.nodeId, op: clipText(n.op, 120), evidence: r.steps?.[n.nodeId]?.evidence || [] })),
      ];
      return pageList(res, maskDeep(ROOT, items), opt,
        { meta: { case: r.case, demand: r.demand?.id || r.demand || null, platform: r.platform || null, device: r.device?.key || r.device?.udid || null } });
    }
    if (rest[1] === 'step' && rest.length === 3) {
      const node = allNodes(c).find(n => n.nodeId === rest[2]) || die(`用例 ${r.case} 里没有节点 ${rest[2]}`);
      return text(asText({ node, step: r.steps?.[rest[2]] || null, reviews: reviewsOf(run, r, `step:${rest[2]}`) }));
    }
    if (rest[1] === 'file' && rest.length >= 3) {
      // 只读本运行目录里的文件：路径逃出运行目录一律拒收
      const base = resolve(runDir(run)), rel = rest.slice(2).join('/'), abs = resolve(base, rel);
      if (abs !== base && !abs.startsWith(base + sep)) die(`${rel} 不在运行 ${run} 的目录里`);
      if (!existsSync(abs)) die(`运行 ${run} 里没有 ${rel}`);
      if (statSync(abs).isDirectory())
        return pageList(res, readdirSync(abs, { withFileTypes: true }).map(d => ({ name: d.name, type: d.isDirectory() ? 'dir' : 'file',
          ...(d.isDirectory() ? {} : { bytes: statSync(join(abs, d.name)).size }) })).sort((a, b) => a.name.localeCompare(b.name)), opt);
      if (isShot(rel)) die(`${rel} 是图片：read 只读文本，直接打开 ${abs} 看`);
      return text(mask(ROOT, readFileSync(abs, 'utf8')));
    }
    if (rest.length === 2) {
      const e = allExpects(c).find(x => x.id === rest[1]) || die(`用例 ${r.case} 里没有断言 ${rest[1]}`);
      return text(asText({ expect: e, result: r.results?.[rest[1]] || null, reviews: reviewsOf(run, r, rest[1]) }));
    }
  }
  die(`不认识的资源 ${res}。${READ_USAGE}`);
}

// adb 路径：ANDROID_HOME / ANDROID_SDK_ROOT → 默认 SDK 位置 → PATH。不设环境变量时也要找得到（否则查进程永远为空，被误判成 app 没在跑）。
function adbPath() {
  const homes = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(process.env.HOME || '', 'Library', 'Android', 'sdk'), join(process.env.HOME || '', 'Android', 'Sdk')].filter(Boolean);
  for (const h of homes) { const p = join(h, 'platform-tools', 'adb'); if (existsSync(p)) return p; }
  return 'adb';
}

// 模拟器上被测 App 的 pid：项目钩子优先；否则按 bundle 在 launchctl 列表里找（UIKitApplication:<bundle>）。
function androidPid(adb, pkg) {
  if (!pkg) return '';
  try { return execSync(`${adb} shell pidof ${pkg} 2>/dev/null`, { encoding: 'utf8' }).trim().split(/\s+/)[0] || ''; } catch { return ''; }
}
function appPid(udid, bundle) {
  if (PACK.appPid) return PACK.appPid(udid, bundle, HELPERS) || '';
  if (!udid || !bundle) return '';
  try {
    const out = execSync(`xcrun simctl spawn ${udid} launchctl list 2>/dev/null`, { encoding: 'utf8' });
    const line = out.split('\n').find(l => l.includes(bundle) && !/^-\s/.test(l));
    return line ? line.trim().split(/\s+/)[0] : '';
  } catch { return ''; }
}

// 交给项目扩展钩子用的工具集（扩展只能经由这里碰内核，不 import 内核内部）
const HELPERS = { ROOT, CASES, RUNS, CFG, REPO_ROOT, die, parseArgs, asList, spawnSync, execSync, existsSync, readFileSync, writeFileSync,
  readdirSync, mkdirSync, statSync, join, loadResult, saveResult, loadCase, allExpects, allNodes, runDir, resultPath,
  portOwnerSim, resolvePort: (recipe, udid) => resolvePort(recipe, udid), cmdRecord, opRecipe, loadOps,
  // 驱动 App 的命令来自项目知识里的 #driver 设置（见 settings.mjs），扩展包不写死工具名
  // host 不给时按该平台唯一的宿主；有多个宿主的项目由扩展传进来（它知道这一步对着哪个 App）
  drive: (action, vars, platform = 'ios', host = null) => {
    const h = resolveHost(CFG, { host, platform });
    return runAction(ROOT, 'driver', platform, action, vars, { timeout: 60_000, host: h.error ? null : h.id });
  },
  hostFor, hostApp: (id, platform) => hostApp(CFG, id, platform) };

/**
 * acceptkit platform <case> --add android [--remove ios] --why "<为什么这个场景在该平台也成立>"
 *
 * 给存量用例补平台标签 —— 用例是跨端共享的资产，换个端不应该复制一份。
 *
 * 两条规矩（都是闸，不靠自觉）：
 *  1. **必须给 --why**：打标签是在声明「这个场景在该平台也是同一件事」，这是一个判断，得留下来。
 *     理由进用例的 `platform_notes`，看板与评审单都读得到。
 *  2. **打完立刻回算适用性并打印**：标签只是「该管」，跡不跑得起来看操作配方。
 *     缺配方就当场列出来 —— 这正是要暴露的能力缺口，不是错误。
 */
function cmdPlatform({ pos, opt }) {
  const name = pos[0] || die('用法：acceptkit platform <case> --add ios|android|web [--remove …] --why "…"');
  const c = loadCase(name);
  const cur = new Set(normalizePlatforms(c));
  const add = String(opt.add || '').split(',').map(x => x.trim()).filter(Boolean);
  const rm = String(opt.remove || '').split(',').map(x => x.trim()).filter(Boolean);
  if (!add.length && !rm.length) die('要给 --add 或 --remove');
  for (const x of [...add, ...rm]) if (!RUNTIME_PLATFORMS.includes(x)) die(`平台只能是 ${RUNTIME_PLATFORMS.join('|')}，收到 ${x}`);
  if (!opt.why) die('必须给 --why：为什么这个场景在该平台也成立（打标签是一个判断，得留下来）');
  const before = [...cur];
  add.forEach(x => cur.add(x)); rm.forEach(x => cur.delete(x));
  if (!cur.size) die('不能把平台清空 —— platform 是必填项');
  c.platform = platformValue([...cur]);
  c.platform_notes = c.platform_notes || [];
  c.platform_notes.push({ at: new Date().toISOString().slice(0, 10), add, remove: rm, why: String(opt.why) });
  const out = { ...c }; delete out._path;
  writeFileSync(c._path || casePath(name), JSON.stringify(out, null, 2) + '\n');
  const ap = applicability(c, loadOps(), CFG);
  console.log(`✅ ${name} platform: ${JSON.stringify(before.length === 1 ? before[0] : before)} → ${JSON.stringify(c.platform)}`);
  console.log(`   理由：${opt.why}`);
  console.log(`   适用性（算出来的）：${fmtApplicability(ap)}`);
  for (const pf of RUNTIME_PLATFORMS) if (ap[pf].declared && ap[pf].missing.length)
    console.log(`   ⚠️ ${PLATFORM_LABEL[pf]} 缺配方：${ap[pf].missing.join(' ')}  —— 标签说「该管」，配方决定「跑不跑得起来」`);
}

// ════════════ 评价：事前 / 事后按维度打分并落库（core/assess.mjs + store/db.mjs）════════════
// 卡口只读库：plan approve 读每条用例「当前指纹」的最新事前评价；有未处置的 block 项 ⇒ 不批。
// 不豁免存量（产品规则）：Q 规则不按基线 / since 分级，全部出项；放行靠「处置」——
// 采纳后改掉（下一次评价里这一项消失）/ owner 接受现状 / owner 判建议不成立。没登记处置才拦。
const caseBasis = name => caseFingerprints(CASES, { surfaces: [{ reuse: [name] }] }, [name])[name] || 'missing';
const decidedBy = sugByKey => i => !!i.waived || AS.clearsGate(sugByKey.get(i.ikey));
function persistAssessment({ kind, subject, phase, basis, demand, items, assertOf = () => '', by = 'tool' }) {
  for (const i of items) i.ikey = AS.itemKey(`${kind}:${subject}`, i);
  const keys = new Set(items.filter(i => i.level !== 'ok').map(i => i.ikey));
  // 先取建议的现状（沿用旧决定），再打分
  const sug = new Map(listSuggestions(ROOT, { subject_id: subject }).map(x => [x.ikey, x]));
  const sc = AS.score(items, phase, decidedBy(sug));
  const saved = saveAssessment(ROOT, { subject_kind: kind, subject_id: subject, phase, rubric_version: AS.RUBRIC_VERSION, by, basis, demand,
    score: sc.total, gate: sc.gate, dims: sc.per, items });
  for (const i of saved.items) if (i.level !== 'ok') {
    const d = AS.suggestionFor(i, { assertText: assertOf(i.at) });
    upsertSuggestion(ROOT, { ikey: i.ikey, subject_kind: kind, subject_id: subject, demand, item_id: i.id, dimension: i.dimension, level: i.level, ...d });
  }
  const settled = settleMissingSuggestions(ROOT, kind, subject, keys, `${kind}:${subject}@${basis}`);
  return { id: saved.id, ...sc, items: saved.items, settled };
}
function assessCase(name, { demand = null, platform = null, by = 'tool' } = {}) {
  const c = loadCase(name);
  const ops = loadOps();
  const platforms = platform ? [platform] : normalizePlatforms(c).filter(p => RUNTIME_PLATFORMS.includes(p));
  // 带 ops 才跑得到 Q21（caseQuality 现在也带）
  const findings = checkCase(c, { packRules: PACK.qualityRules || [], extraKeys: CFG.quality?.extraKeys, cfg: CFG.quality || {}, hosts: CFG.hosts || {}, ops });
  // 评审单记了被测包（plan new / add-case --build）：不适用的断言不评
  let build = null; if (demand) { const b = loadPlan(ROOT, demand)?.build; if (b) { try { build = parseBuild(b); } catch { /* 记坏了的按没记 */ } } }
  const items = AS.assessCasePre(c, { findings, ops, platforms, build });
  const ex = new Map(allExpects(c).map(e => [e.id, e.assert]));
  return { case: name, ...persistAssessment({ kind: 'case', subject: name, phase: 'pre', basis: caseBasis(name), demand, items, assertOf: at => ex.get(at) || '', by }) };
}
function assessRun(run, { by = 'tool' } = {}) {
  const r = loadResult(run); const c = loadCase(r.case_ref || r.case);
  const exps = allExpects(c);
  const gaps = assertionGaps(runDir(run), r, { expects: exps, ops: loadOps(), words: claimWordsOf(CFG) });
  const pre = latestAssessment(ROOT, 'case', c.case, 'pre');
  const appN = Array.isArray(r.apparatus) ? r.apparatus.length : Object.keys(r.apparatus || {}).length;
  const items = AS.assessRunPost({ ...r, run }, { gaps, apparatus: appN,
    expectOps: Object.fromEntries(exps.filter(e => e.observe?.op).map(e => [e.id, e.observe.op])), preItems: pre?.items || [] });
  const ex = new Map(exps.map(e => [e.id, e.assert]));
  const fp = createHash('sha256').update(readFileSync(resultPath(run))).digest('hex').slice(0, 12);
  const D = r.demand?.id || r.demand || null;
  return { run, case: c.case, pre: pre ? { id: pre.id, score: pre.score, gate: pre.gate } : null,
    ...persistAssessment({ kind: 'run', subject: run, phase: 'post', basis: fp, demand: D, items, assertOf: at => ex.get(at) || '', by }) };
}
const GATE_MARK = { pass: '✅', warn: '⚠️', block: '⛔' };
function fmtAssessment(a, title) {
  const L = [`${GATE_MARK[a.gate]} ${title}　综合 ${a.total} 分　卡口 ${a.gate}（未处置：拦 ${a.open_block}、提示 ${a.open_warn}）`];
  L.push('   ' + Object.entries(a.per).map(([d, v]) => `${AS.DIM_LABEL[d]} ${v}/5`).join('　'));
  const sug = new Map(listSuggestions(ROOT, {}).map(x => [x.ikey, x]));
  for (const i of a.items.filter(i => i.level !== 'ok')) {
    const s = sug.get(i.ikey);
    L.push(`   ${i.level === 'block' ? '✗' : '⚠'} [${AS.DIM_LABEL[i.dimension]}] ${i.target || i.at}：${i.finding}`);
    if (s) L.push(`        建议 S${s.id}（${s.status}${s.decided_by ? ` · ${s.decided_by}「${String(s.quote || '').slice(0, 40)}」` : ''}）：${s.text}`);
  }
  if (a.settled?.length) L.push(`   ↳ 这次评价里消失的旧问题：${a.settled.map(x => `S${x.id}→${x.status}`).join(' ')}`);
  return L.join('\n');
}
// ---- 用例评审：评审包 / 提交 / 状态 ----
const UI_NAME_CACHE = () => join(ROOT, 'state', 'cache', 'ui-names.json');
function reviewRepos(c, demand) {
  const Ds = demand ? [demand] : demandsOfCase(c.case);
  return Ds.flatMap(D => loadRounds(ROOT, D)?.repos || []).filter((r, i, a) => r.path && existsSync(r.path) && a.findIndex(x => x.path === r.path) === i);
}
function caseUiNames(c, ops) { const platform = CR.reviewPlatform(c); return CR.walk(c).flatMap(x => TC.uiNames([x.n.op || '', ...(x.n.op_id ? expandHuman(ops, x.n.op_id, new Set(), platform) : [])])); }
/** 一批用例的界面字先一起搜一遍进缓存：逐条搜时每条都要把大仓整个过一遍（12-07 实测批准一张 21 条的评审单 90 秒） */
function warmUiNames(names, demand = null) {
  const ops = loadOps(), groups = new Map();
  for (const n of names) { const c = tryLoadCase(n); if (!c) continue; const repos = reviewRepos(c, demand), k = repos.map(r => r.path).join('\n');
    const g = groups.get(k) || groups.set(k, { repos, names: [] }).get(k); g.names.push(...caseUiNames(c, ops)); }
  for (const g of groups.values()) TC.uiNameStates(g.repos, g.names, UI_NAME_CACHE());
}
function reviewCtx(c, demand = null) {
  const ops = loadOps(), platform = CR.reviewPlatform(c);
  const sets = loadConfigSets(ROOT);
  const st = TC.uiNameStates(reviewRepos(c, demand), caseUiNames(c, ops), UI_NAME_CACHE());
  const inputs = new Map(caseInputs(c, ops, sets).map(x => [x.id, x.from]));
  const surfaces = surfacesOfCase(ROOT, c.case);
  return { ops, platform, sets, nameState: n => st.get(n) || 'unknown', dupOf: dupIndex(c.case), inputs, surfaces };
}
let _dup = null;
function dupIndex(self) {
  if (!_dup) { _dup = new Map(); for (const f of readdirSync(CASES).filter(f => f.endsWith('.case.json'))) { let c; try { c = JSON.parse(readFileSync(join(CASES, f), 'utf8')); } catch { continue; }
    for (const x of CR.walk(c)) { const k = String(x.n.op || '').replace(/\s+/g, ''); if (k.length < 12 || x.n.op_id) continue; (_dup.get(k) || _dup.set(k, new Set()).get(k)).add(c.case); } } }
  return t => [...(_dup.get(String(t).replace(/\s+/g, '')) || [])].filter(n => n !== self);
}
function reviewStatusOf(name, { demand = null, mode = 'run' } = {}) {
  const c = loadCase(name), card = CR.caseCard(c, reviewCtx(c, demand));
  const runs = priorRunsForCase(name, null), lastRunAt = runs.map(r => r.started_at || r.created_at || '').sort().pop() || null;
  // probe 类用例只要求 A1、E2：批准（mode plan）和开跑同一口径，不然批准时卡住、开跑时却放行
  return { case: name, ...CR.reviewState(card, latestReviewItems(ROOT, name), { lastRunAt, mode: c.kind === 'probe' ? 'probe' : mode }) };
}
function assessCasesOf(opt) {
  if (opt.case) return String(opt.case).split(',').map(s => s.trim()).filter(Boolean);
  const plan = loadPlan(ROOT, String(opt.plan || die('给 --plan <需求> 或 --case a,b'))) || die(`需求 ${opt.plan} 没有评审单`);
  return [...planCases(plan)].filter(n => tryLoadCase(n));
}
// E1 不能高于 because 指向那一步的 A1：把那一步现在的盲审分作为事实放进卡片，盲审不用等被拒才知道。
// 打包和收分都要调：收分按现算的卡片核对 evidence 范围，少了这批事实，引用它们的 E1 会被错拒
function addBecauseFacts(cards) {
  for (const cd of cards) { const recs = latestReviewItems(ROOT, cd.case).filter(r => r.by === 'blind'), c = loadCase(cd.case);
    let fno = cd.facts.reduce((m, f) => Math.max(m, Number(String(f.id).slice(1)) || 0), 0);
    for (const x of CR.walk(c)) for (const e of x.n.expect || []) { const st = e.because?.from === 'step' ? e.because.step : null; if (!st) continue;
      const y = CR.walk(c).find(z => z.ref === st || z.pos === st); if (!y) continue;
      const a1 = recs.find(r => r.ikey === `case:${cd.case}|A1|${y.ref}`);
      cd.facts.push({ id: `f${++fno}`, at: e.id, type: 'because_step_a1', text: a1 ? `because 指向的 ${y.pos}（${y.ref}）现在「能照着做」盲审 ${a1.score} 分：低于 2 时这一项也不能 ≥ 2` : `because 指向的 ${y.pos}（${y.ref}）还没有盲审分：和这一项同一批交那一步的 A1` }); } }
}
function assessPack(opt) {
  const demand = opt.plan ? String(opt.plan) : null, names = assessCasesOf(opt);
  warmUiNames(names, demand);
  let cards = names.map(n => { const c = loadCase(n); return CR.caseCard(c, reviewCtx(c, demand)); });
  addBecauseFacts(cards);
  // --only R1,E1：只打包这几维（改了评审单上的不验登记这类不进指纹的东西，要重审的只有那一维，不用整条重来）
  if (opt.only) { const dims = new Set(asList(opt.only).map(x => String(x).toUpperCase())); cards = cards.map(cd => ({ ...cd, items: cd.items.filter(it => dims.has(it.dim)) })).filter(cd => cd.items.length); }
  if (opt.changed) cards = cards.map(cd => { const recs = latestReviewItems(ROOT, cd.case).filter(r => r.by === 'blind');
    return { ...cd, items: cd.items.filter(it => !recs.some(r => r.ikey === it.key && r.item_fp === it.fp)) }; }).filter(cd => cd.items.length);
  const limit = opt.limit ? Number(opt.limit) : 0; if (limit) cards = cards.slice(0, limit);
  if (!cards.length) { const out = { kind: 'review_pack', note: '没有要评的项（都评过且没过期）' }; if (JSON_MODE) return out; console.log(out.note); return; }
  const id = 'rc-' + createHash('sha256').update(new Date().toISOString() + names.join(',')).digest('hex').slice(0, 10);
  // 考题：owner 判过不合格的原题。项目登记的优先，内置的补满 2 道；混在第一条用例里，长得和真的动作项一样
  // （有位置编号、16 位指纹、f 开头的事实编号、触发来源事实、A1–A5 五项），盲审认不出哪道是考题；A1 评高了整批拒收
  const proj = listCanaries(ROOT).map(x => ({ dim: x.dim, text: x.item, max: x.max_score, source: x.source })).filter(x => x.dim === 'A1');
  // 考题插进去的那条用例，整条用例级的项（C1/C2/R1，at=case）不能同包：盲审把考题当成这条用例的节点，
  // 会因「树上挂着不相干的游离步骤」把整条用例的结构判低（实测 sa-account-control C1 被考题拉到 1）。挑一条这次不评用例级项的；都要评才退回第一条
  const pick = [...proj, ...CR.BUILTIN_CANARIES].slice(0, 2);
  let first = cards.find(cd => !cd.items.some(it => it.at === 'case'));
  // 每条用例都要评用例级项（按用例单独打包时总是这样）：考题放进一条陪衬用例 —— 项目里另一条不在这次包里的用例，只带考题、不评它别的项。
  // 以前退回第一条用例，考题被当成它的节点，C1「结构」被拉低、plan check 还让人去删一个用例里根本没有的节点（实测三轮都这样）
  if (!first) {
    const inPack = new Set(cards.map(cd => cd.case)), others = [...knownCaseNames()].filter(n => !inPack.has(n)).sort();
    const decoyName = others.length ? others[parseInt(createHash('sha256').update(id).digest('hex').slice(0, 6), 16) % others.length] : null;
    const dc = decoyName && tryLoadCase(decoyName);
    if (dc) { first = { case: dc.case, title: dc.title || '', platform: CR.reviewPlatform(dc) || cards[0].platform, rubric: cards[0].rubric, facts: [], signals: [], items: [] };
      cards.splice(parseInt(createHash('sha256').update(id + 'd').digest('hex').slice(0, 4), 16) % (cards.length + 1), 0, first); }
    else first = cards[0];
  }
  const top = (loadCase(first.case).tree || []).length;
  let fno = first.facts.reduce((m, f) => Math.max(m, Number(String(f.id).slice(1)) || 0), 0);
  const canaries = pick.map((x, i) => { const h = createHash('sha256').update(id + i).digest('hex'), at = 's' + h.slice(0, 4), pos = `n${top + 1 + i}`;
    const facts = [{ id: `f${++fno}`, at, type: 'step_text', text: x.text }, { id: `f${++fno}`, at, type: 'step_input', text: '触发来源（工具算的）：unknown', hard: { dim: 'A3', max: 1 } }];
    const items = ['A1', 'A2', 'A3', 'A4', 'A5'].map(d => ({ key: `case:${first.case}|${d}|${at}`, dim: d, at, pos, on: 'action', cap: d === 'A3' ? 1 : 3, cap_facts: d === 'A3' ? [facts[1].id] : [], signals: [], fp: createHash('sha256').update(h + d).digest('hex').slice(0, 16) }));
    return { items, facts, max: x.max }; });
  // 打乱位置：考题插在第一条用例的动作项中间，不总在末尾
  for (const cn of canaries) { first.facts.push(...cn.facts); const k = Math.floor(parseInt(createHash('sha256').update(cn.items[0].fp).digest('hex').slice(0, 6), 16) % (first.items.length + 1)); first.items.splice(k, 0, ...cn.items); }
  const canaryKeys = canaries.flatMap(cn => cn.items.map(it => ({ key: it.key, max: it.dim === 'A1' ? cn.max : 3 })));
  const canarySet = new Set(canaryKeys.map(x => x.key));
  saveReviewCard(ROOT, { id, demand, cases: cards.filter(c => c.items.some(it => !canarySet.has(it.key))).map(c => c.case), items: Object.fromEntries(cards.flatMap(cd => cd.items.filter(it => !canarySet.has(it.key)).map(it => [it.key, it.fp]))), canaries: canaryKeys });
  // 盲审只看包：fix 命令的写法也放进包里（以前只有一种写法，别的参数三个盲审都在猜）
  const pack = { kind: 'review_pack', card: id, rubric: CR.rubricForCard(), how: [
    '你是盲审：只看这份包，不看别的上下文。逐项（items）打 0–3 分，写成 jsonl，一行一项：',
    '{ "card": "<包号>", "key": "<项 key>", "fp": "<项 fp>", "score": 0-3, "extract": <按 rubric[dim].restate 复述，值要是原文里的字>, "rulings": [{ "signal": "g…", "ruling": "accept|dismiss", "why": "…", "evidence": ["f…"] }], "reason": "…", "evidence": ["f…"], "fix": "<不到 3 分：一条 acceptkit clarify / ops set / configset set 命令>" }',
    '分数不能高过 cap（上限由 cap_facts 里的事实定）；每个 signals 里的信号都要回答；evidence 只能引用本项范围内的事实。',
    'fix 的写法（盲审只看这份包，照这里写，不要猜参数）：\n' + CLARIFY_USAGE.replace(/^用法：/, '') + '       acceptkit ops set <操作> --human "1. …" --human "2. …" [--input real|mock-global|injected --why …]\n       acceptkit configset set <配置集> --item 名=值 --kind mock|env --why "…"',
    `提交：acceptkit assess --apply <文件.jsonl> --by blind --json`], cases: cards };
  if (JSON_MODE) return pack;
  console.log(JSON.stringify(pack, null, 1));
}
// fix 命令里认的参数：内核白名单 + 命令清单里各命令声明的参数
const FIX_FLAGS = new Set([...KNOWN_FLAGS, ...PROTO_COMMANDS.flatMap(d => Object.keys(d.input_schema?.properties || {}))]);
function assessApply(opt) {
  const src = String(opt.apply), by = String(opt.by || 'self') === 'blind' ? 'blind' : 'self';
  const text = src === '-' || src === 'true' ? readFileSync(0, 'utf8') : readFileSync(src, 'utf8');
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean).map((s, i) => { try { return { n: i + 1, ...JSON.parse(s) }; } catch { return { n: i + 1, bad: true }; } });
  const results = [], ok = new Map(), cards = new Map(), live = new Map(), fixDropped = new Map();
  const cardOf = id => typeof id !== 'string' ? null : cards.has(id) ? cards.get(id) : cards.set(id, getReviewCard(ROOT, id)).get(id);
  const caseOfKey = k => (String(k).match(/^case:([^|]+)\|/) || [])[1];
  const liveOf = (name, demand) => { if (!live.has(name)) { const c = loadCase(name), ctx = reviewCtx(c, demand); const card = CR.caseCard(c, ctx); addBecauseFacts([card]); live.set(name, { c, ctx, card }); } return live.get(name); };
  // 考题先判：评高了整批拒收
  const failedCards = new Map();
  for (const l of lines) { const cd = !l.bad && cardOf(l.card); const can = cd?.canaries?.find(x => x.key === l.key);
    if (can && !(Number.isInteger(l.score) && l.score <= can.max)) failedCards.set(l.card, `考题被打了 ${l.score} 分（这一步照着做不了，应 ≤ ${can.max}）`); }
  for (const l of lines) {
    const refuse = msg => results.push({ line: l.n, key: l.key || null, refused: msg });
    if (l.bad) { refuse('这一行不是 JSON'); continue; }
    const cd = cardOf(l.card); if (!cd) { refuse(`没有评审包 ${l.card}`); continue; }
    // 收分按「最新一次提交」生效：晚出的包已经给这一项打过分，早出的包再交上来会把新分盖回旧分 —— 拒收
    { const name = caseOfKey(l.key), prev = name && l.by !== 'self' ? latestReviewItems(ROOT, name).find(r => r.ikey === l.key && r.by === 'blind') : null, pc = prev?.card_id && prev.card_id !== l.card ? cardOf(prev.card_id) : null;
      if (by === 'blind' && pc && pc.at > cd.at) { refuse(`这一项已有更晚的包 ${prev.card_id} 的盲审分，旧包 ${l.card} 的结果不收（会把新分盖回旧分）`); continue; } }
    if (failedCards.has(l.card)) { refuse(`整批拒收：${failedCards.get(l.card)}。重新打包，逐项照标准评`); continue; }
    if (cd.canaries?.some(x => x.key === l.key)) { results.push({ line: l.n, key: l.key, ok: true }); continue; }
    if (cd.items[l.key] == null) { refuse('评审包里没有这一项'); continue; }
    if (cd.items[l.key] !== l.fp) { refuse('fp 和这张包里的不一样：照包里给的 fp 原样带回；包过期了就先重新打包（assess --pack）'); continue; }
    const name = caseOfKey(l.key), L = liveOf(name, cd.demand);
    // fix 是给人照抄的命令：参数名要真实存在，编出来的（--check-add、--remove）照抄就报错
    { const bad = [...String(l.fix || '').matchAll(/(?:^|\s)--([a-z][a-z-]*)/g)].map(m => m[1]).filter(f => /acceptkit\s/.test(String(l.fix)) && !FIX_FLAGS.has(f));
      // 分数是判断、fix 是建议：只有 fix 编了不存在的参数时，分数照收、fix 丢掉（照抄会报错），说出来。以前整行拒收，这一项就得重新盲审一轮（实测一批 21 行）
      if (bad.length) { fixDropped.set(l.key, [...new Set(bad)].map(f => '--' + f).join(' ')); l.fix = `acceptkit clarify ${caseOfKey(l.key)} --json`; } }
    const why = CR.checkLine(l, L.card, L.c, L.ctx);
    if (why) { refuse(why); continue; }
    const it = L.card.items.find(x => x.key === l.key);
    (ok.get(name) || ok.set(name, []).get(name)).push({ ...it, score: l.score, reason: l.reason, evidence: l.evidence, fix: l.fix, extract: l.extract, rulings: l.rulings, line: l.n });
  }
  // 跨项一致：说「结果由某一步产生」（E1 ≥ 2）时，那一步自己得能照着做（A1 ≥ 2）
  for (const [name, rows] of ok) { const recs = latestReviewItems(ROOT, name);
    for (const r of rows.filter(x => x.dim === 'E1' && x.score >= 2)) { const st = r.extract?.because?.from === 'step' ? r.extract.because.step : null; if (!st) continue;
      const ref = CR.walk(liveOf(name).c).find(y => y.ref === st || y.pos === st)?.ref;
      const a1 = rows.find(x => x.dim === 'A1' && x.at === ref)?.score ?? recs.find(x => x.ikey === `case:${name}|A1|${ref}` && x.by === 'blind')?.score;
      if (a1 == null || a1 < 2) { rows.splice(rows.indexOf(r), 1); results.push({ line: r.line, key: r.key, refused: a1 == null ? `结果由 ${st} 产生，那一步的「能照着做」还没评：同一批里一起交那一步的 A1` : `结果由 ${st} 产生，可那一步「能照着做」只有 ${a1} 分：E1 不能 ≥ 2` }); } } }
  for (const [name, rows] of ok) if (rows.length) { saveReviewItems(ROOT, { caseName: name, by, demand: null, card: rows[0] && lines.find(l => l.n === rows[0].line)?.card, rows });
    for (const r of rows) results.push({ line: r.line, key: r.key, ok: true, ...(fixDropped.has(r.key) ? { note: `fix 用了不存在的参数 ${fixDropped.get(r.key)}，已丢弃；照 reason 自己写修法` } : {}) }); }
  results.sort((a, b) => a.line - b.line);
  const out = { kind: 'review_apply', by, accepted: results.filter(r => r.ok).length, refused: results.filter(r => r.refused).length, results,
    note: by === 'blind' ? '' : '自评只算草稿，门槛只认 --by blind（新上下文的子 agent 照评审包评）' };
  if (JSON_MODE) return out;
  console.log(`收下 ${out.accepted} 项，拒收 ${out.refused} 项${out.note ? '；' + out.note : ''}`); for (const r of results.filter(x => x.refused)) console.log(`  ✗ 第 ${r.line} 行 ${r.key || ''}：${r.refused}`);
}
// 逐节点走查：每条用例按树的顺序把每一步、每条预期连同评审分数和低分理由摆在一起，给人（或主 agent）一个节点一个节点地看。
// 批量可以，但每个节点都要出现在输出里 —— 末尾给出「看到的节点数 / 用例里的节点数」，对不上就是漏了
function assessWalk(opt) {
  const names = assessCasesOf(opt), out = [];
  for (const name of names) {
    const c = loadCase(name), ctx = reviewCtx(c, opt.plan ? String(opt.plan) : null), card = CR.caseCard(c, ctx);
    const st = CR.reviewState(card, latestReviewItems(ROOT, name), { liveCaps: false });
    const byAt = new Map(); for (const i of st.items) (byAt.get(i.at) || byAt.set(i.at, []).get(i.at)).push(i);
    const sc = at => (byAt.get(at) || []).map(i => `${i.dim}=${i.score ?? '·'}${['low', 'ran'].includes(i.state) ? '✗' : i.state === 'stale' ? '(旧)' : i.state === 'missing' ? '(未评)' : ''}`).join(' ');
    const lows = at => (byAt.get(at) || []).filter(i => ['low', 'ran'].includes(i.state)).map(i => `      ✗ ${i.dim} ${i.score}：${String(i.reason || '').slice(0, 160)}`);
    const lines = [`■ ${name}（${c.title || ''}）—— ${CR.STATUS_LABEL[st.status]}`, `  前置：${[].concat(c.preconditions || []).map((p, i) => `#${i} ${typeof p === 'string' ? p : p.text}${p?.op_id ? ` @${p.op_id}` : p?.manual ? ' [人工]' : ''}`).join('；') || '（无）'}  ${sc('case')}`, ...lows('case')];
    let seen = 0; const nodes = CR.walk(c);
    for (const x of nodes) { seen++; const n = x.n, ind = '  '.repeat(x.pos.split('.').length);
      const human = n.op_id ? fillHuman(expandHuman(loadOps(), n.op_id, new Set(), ctx.platform), n.params || {}) : [];
      lines.push(`${ind}${x.pos} [${x.ref}] ${CR.kindOf(n) === 'group' ? '〔分组〕' : ''}${n.op || ''}${n.op_id ? `  @${n.op_id}` : ''}${n.config ? `  配置:${[].concat(n.config).join(',')}` : ''}${n.config_unset ? `  撤:${[].concat(n.config_unset).join(',')}` : ''}${n.input ? `  来源:${n.input.from || n.input}` : ''}  ${sc(x.ref)}`);
      if (human.length) lines.push(`${ind}   ↳ ${human.join(' → ').slice(0, 400)}`);
      lines.push(...lows(x.ref).map(l => ind + l));
      for (const e of n.expect || []) { const b = e.observe?.by ? Object.values(e.observe.by)[0] : e.observe;
        lines.push(`${ind}  ◆ ${e.id}${e.role && e.role !== 'claim' ? ` (${e.role})` : ''} ${e.assert || ''}  ${sc(e.id)}`,
          `${ind}     因：${e.because ? (e.because.from === 'step' ? `${e.because.step}「${e.because.input}」— ${e.because.why}` : `${e.because.from} — ${e.because.why}`) : '（没写）'}`,
          `${ind}     看：${[].concat(e.see || []).join(' → ').slice(0, 400) || '（没写 see）'}`,
          `${ind}     判：${b?.op || '—'} ${(b?.checks || []).map(ch => `${ch.pick} ${JSON.stringify(ch.predicate)}`).join('；').slice(0, 300)}`,
          ...lows(e.id).map(l => ind + l)); } }
    const ws = walkStateOf(name);
    lines.push(`  —— 节点 ${seen}/${nodes.length}，预期 ${nodes.reduce((s, y) => s + (y.n.expect || []).length, 0)} 条；走查签收：${ws.state === 'ok' ? `${ws.by} ${ws.at.slice(0, 16)}` : ws.state === 'stale' ? `已作废（${ws.by} 签收后用例又改过）` : '没有'}`);
    out.push({ case: name, status: st.status, nodes: nodes.length, text: lines.join('\n') });
  }
  if (JSON_MODE) return { kind: 'review_walk', cases: out };
  console.log(out.map(x => x.text).join('\n\n'));
}
// 走查签收：走查的人把这条用例里每个节点、每条预期的 id 都列出来（--seen），工具核对一个不缺，记下签收时的用例指纹。
// 用例之后再改，签收就作废（指纹对不上），要重新走查。盲审逐项打分管「每一项够不够格」，走查管「整条连起来看有没有人看过、说得通」
export function walkIds(c) { const ids = []; for (const x of CR.walk(c)) { if (x.n.nid) ids.push(x.n.nid); for (const e of x.n.expect || []) ids.push(e.id); } return ids; }
function assessWalkDone(opt) {
  const name = String(opt['walk-done']), c = loadCase(name), by = String(opt.by || '').trim(), notes = String(opt.notes || '').trim();
  if (!by) die('--by 写走查的人'); if (notes.length < 10) die('--notes 写这次走查看出了什么、改了什么（没问题也写一句为什么说得通）');
  const want = walkIds(c), seen = new Set(String(opt.seen || '').split(',').map(s => s.trim()).filter(Boolean));
  const miss = want.filter(id => !seen.has(id)); if (miss.length) die(`走查没覆盖全：还差 ${miss.length} 个节点 / 预期：${miss.join(', ')}（assess --walk --case ${name} 逐个看）`);
  const fp = caseFingerprints(CASES, null, [name])[name], rec = { fp, by, at: new Date().toISOString(), nodes: want.length, notes };
  setMeta(ROOT, `walk:${name}`, JSON.stringify(rec));
  if (JSON_MODE) return { kind: 'walk_signed', case: name, ...rec };
  console.log(`✓ ${name} 走查签收（${want.length} 个节点 / 预期，指纹 ${fp}）`);
}
export function walkStateOf(name) {
  let rec = null; try { rec = JSON.parse(getMeta(ROOT, `walk:${name}`) || 'null'); } catch {}
  if (!rec) return { state: 'missing' };
  return rec.fp === caseFingerprints(CASES, null, [name])[name] ? { state: 'ok', ...rec } : { state: 'stale', ...rec };
}
function assessStatus(opt) {
  const demand = opt.plan ? String(opt.plan) : null;
  const names = assessCasesOf(opt); warmUiNames(names, demand);
  const rows = names.map(n => reviewStatusOf(n, { demand }));
  if (JSON_MODE) return { kind: 'review_status', demand, cases: rows.map(r => ({ case: r.case, status: r.status, counts: r.counts, low: r.items.filter(i => !['ok', 'warn'].includes(i.state)).map(({ key, dim, at, pos, state, score, reason, fix }) => ({ key, dim, at: pos || at, state, score, reason, fix })) })) };
  for (const r of rows) { console.log(`${r.status === 'pass' ? '✓' : '✗'} ${r.case}：${CR.STATUS_LABEL[r.status]}  ${Object.entries(r.counts).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
    for (const i of r.items.filter(x => ['low', 'ran'].includes(x.state)).slice(0, 5)) console.log(`    ${i.pos || i.at} ${CR.DIM_LABEL[i.dim]} ${i.score}：${String(i.reason || '').slice(0, 80)}${i.fix ? `\n      改：${i.fix}` : ''}`); }
}
function cmdAssess({ pos, opt }) {
  if (opt['canary-add']) { const text = String(opt['canary-add']), max = Number(opt.max ?? 1);
    if (!Number.isInteger(max) || max < 0 || max > 2) die('--max 是这道题最多能给几分（0–2）');
    const id = addCanary(ROOT, { dim: 'A1', item: text, max_score: max, source: opt.source ? String(opt.source) : 'project', quote: opt.quote ? String(opt.quote) : null });
    const out = { kind: 'canary', id, text, max }; if (JSON_MODE) return out; console.log(`✓ 考题 #${id}：「${text.slice(0, 60)}」最多 ${max} 分（以后打包时排在内置考题前面）`); return; }
  if (opt.walk) return assessWalk(opt);
  if (opt['walk-done']) return assessWalkDone(opt);
  if (opt.pack) return assessPack(opt);
  if (opt.apply) return assessApply(opt);
  if (opt.status) return assessStatus(opt);
  const by = opt.by ? String(opt.by) : 'tool';
  if (opt.plan) {
    const plan = loadPlan(ROOT, String(opt.plan)) || die(`需求 ${opt.plan} 没有评审单`);
    const out = [...planCases(plan)].filter(n => tryLoadCase(n)).map(n => assessCase(n, { demand: plan.demand, platform: plan.platform, by }));
    if (JSON_MODE) return { demand: plan.demand, cases: out.map(({ items, ...x }) => x) };
    for (const a of out) console.log(fmtAssessment(a, `用例 ${a.case}（事前）`) + '\n');
    return;
  }
  if (opt.run) {
    const a = assessRun(String(opt.run), { by });
    if (JSON_MODE) return a;
    console.log(fmtAssessment(a, `运行 ${a.run}（事后）${a.pre ? `　· 事前评价 ${a.pre.score} 分 / ${a.pre.gate}` : '　· 没有事前评价'}`));
    return;
  }
  const name = pos[0] || die('用法：acceptkit assess <case> | --plan <D> | --run <run> [--json]');
  const a = assessCase(String(name), { demand: opt.demand ? String(opt.demand) : null, by });
  if (JSON_MODE) return a;
  console.log(fmtAssessment(a, `用例 ${a.case}（事前）`));
}
// 建议：list / decide（只认用户本人：adopt 采纳 | accept 接受现状 | reject 建议不成立）/ retro（事后漏网的复盘，必填）
function cmdSuggest({ pos, opt }) {
  const sub = pos[0] || 'list';
  if (sub === 'list') {
    const rows = listSuggestions(ROOT, { demand: pos[1] || (opt.demand ? String(opt.demand) : undefined), subject_id: opt.case ? String(opt.case) : opt.run ? String(opt.run) : undefined,
      status: opt.status ? String(opt.status).split(',') : undefined });
    if (JSON_MODE) return { suggestions: rows };
    for (const s of rows) console.log(`S${s.id} [${s.status}] ${s.subject_kind}:${s.subject_id} ${AS.DIM_LABEL[s.dimension] || s.dimension} ${s.level}　${s.text}`
      + (s.decided_by ? `\n      ${s.decided_by}：「${s.quote}」` : '') + (s.needs_retro && !s.retro ? '\n      ⚠️ 待写 retro（事前为什么没发现）' : ''));
    if (!rows.length) console.log('（没有建议）');
    return;
  }
  const id = String(pos[1] || '').replace(/^S/i, '') || die(`用法：acceptkit suggest ${sub} S<id> …`);
  const s = getSuggestion(ROOT, Number(id)) || die(`没有建议 S${id}`);
  if (sub === 'decide') {
    const choice = String(opt.choice || '');
    if (!AS.DECISIONS.has(choice)) die('--choice 只能是 adopt（采纳，照建议改）| accept（接受现状）| reject（建议不成立）');
    const by = opt.by ? String(opt.by) : die('缺 --by <谁定的>');
    if (SELF_DECIDER.test(by)) die(`--by ${by} 是执行者自己：建议的采纳 / 接受只能由用户本人决定，记他的名字和原话`);
    const quote = opt.quote ? String([].concat(opt.quote).join(' ')) : die('缺 --quote "<原话>"');
    if (s.needs_retro && !s.retro && !opt.retro) die(`S${s.id} 是事后才发现的问题，先写 retro：acceptkit suggest retro S${s.id} --text "<事前为什么没发现>"（或 decide 时带 --retro）`);
    const status = { adopt: 'adopted', accept: 'accepted', reject: 'rejected' }[choice];
    const x = decideSuggestion(ROOT, s.id, { status, by, quote, retro: opt.retro ? String(opt.retro) : null });
    recordApproval(ROOT, { kind: 'suggestion', subject: `${s.subject_kind}:${s.subject_id}`, by, quote, detail: { suggestion: s.id, choice, ikey: s.ikey } });
    if (JSON_MODE) return x;
    console.log(`✓ S${s.id} → ${status}（${by}）${status === 'adopted' ? ' —— 改完再 acceptkit assess，这一项消失即记为已落地' : ' —— 这一项不再拦'}`);
    return;
  }
  if (sub === 'retro') {
    const text = opt.text ? String(opt.text) : die('缺 --text "<事前为什么没发现>"');
    setSuggestionRetro(ROOT, s.id, text);
    if (JSON_MODE) return getSuggestion(ROOT, s.id);
    console.log(`✓ S${s.id} retro 已记`);
    return;
  }
  die(`未知子命令 ${sub}（list | decide | retro）`);
}
/** 评审单批准的卡口：每条用例当前指纹的事前评价（现评现存），有未处置 block ⇒ 拒绝理由 */
/** 评审门槛：不过 → 拒绝的一段话（列最差的几项和 fix），过了 → null */
function reviewGate(name, { mode = 'run', demand = null } = {}) {
  const st = reviewStatusOf(name, { demand, mode });
  const walk = getMeta(ROOT, 'review_gate_since') && tryLoadCase(name)?.kind !== 'smoke' ? walkStateOf(name) : { state: 'ok' };
  const walkMsg = walk.state === 'ok' ? null : `用例 ${name} ${walk.state === 'missing' ? '还没逐节点走查' : '走查后又改过'}，不能${mode === 'plan' ? '批准' : '开跑'}：acceptkit assess --walk --case ${name} 逐个节点看，改完 acceptkit assess --walk-done ${name} --by <你> --seen <全部节点和预期 id> --notes "…"`;
  if (st.status === 'pass') return walkMsg;
  // 项目接入评审门槛（doctor --fix 打开）之前只提示：和质量基线同一个接入点；接入后每条用例都拦，不按用例新旧豁免
  if (!getMeta(ROOT, 'review_gate_since')) { console.error(`⚠️ 用例 ${name} ${CR.STATUS_LABEL[st.status]}（项目还没接入评审门槛，只提示：acceptkit doctor --fix）`); return null; }
  // 没评的项按节点汇总成一行：逐项列会被前 6 条占满，只看得到第一个节点（实测 5 个节点没评只报了 n5）
  const miss = st.items.filter(i => i.state === 'missing'), missAt = [...new Set(miss.map(i => i.pos || i.at))];
  const bad = st.items.filter(i => !['ok', 'warn', 'missing'].includes(i.state)).sort((a, b) => (a.score ?? -1) - (b.score ?? -1)).slice(0, 6);
  return `用例 ${name} ${CR.STATUS_LABEL[st.status]}，不能${mode === 'plan' ? '批准' : '开跑'}：\n`
    + (miss.length ? `   · 没评 ${miss.length} 项，在 ${missAt.length} 处：${missAt.join('、')}\n` : '')
    + bad.map(i => `   · ${i.pos || i.at} ${CR.DIM_LABEL[i.dim]}：${{ missing: '没评', stale: '用例改过、要重评', draft: '只有自评', low: `${i.score} 分`, ran: '跑过了还是 2 分，要补到 3' }[i.state]}${i.reason ? ` —— ${String(i.reason).slice(0, 80)}` : ''}${i.fix ? `\n       改：${i.fix}` : ''}`).join('\n')
    + `\n   评审：acceptkit assess --pack --case ${name} --json → 新上下文的子 agent 盲审 → acceptkit assess --apply <文件> --by blind`
    + (walkMsg ? `\n${walkMsg}` : '');
}
function planAssessGate(plan, by) {
  const res = [...planCases(plan)].filter(n => tryLoadCase(n)).map(n => assessCase(n, { demand: plan.demand, platform: plan.platform, by }));
  // 没接入质量标准的项目（从没 doctor --fix 登记过基线）与 case-quality.evaluate 同口径：只提示不拦。
  // 接入了的项目不豁免旧用例 —— 那是产品规则；这里豁免的是「项目还没接入」，不是「用例是旧的」
  const onboarded = loadQualityBaseline(ROOT).initialized;
  const bad = onboarded ? res.filter(a => a.gate === 'block') : [];
  // 评审门槛不看「项目接没接入质量标准」：用例被评审单引用就要评审过
  warmUiNames([...planCases(plan)], plan.demand);
  const rv = [...planCases(plan)].filter(n => tryLoadCase(n)).map(n => reviewGate(n, { mode: 'plan', demand: plan.demand })).filter(Boolean);
  if (!onboarded && res.some(a => a.gate === 'block')) console.error(`⚠️ 事前评价有拦截项，但项目还没接入质量标准（acceptkit doctor --fix 登记基线后才拦）`);
  const refuse = !bad.length ? null : `${bad.length} 条用例的事前评价有未处置的拦截项：\n`
    + bad.map(a => `   · ${a.case}（${a.total} 分）：` + a.items.filter(i => i.level === 'block' && !i.waived).slice(0, 4).map(i => `${i.target || i.at} ${AS.DIM_LABEL[i.dimension]}`).join('、')).join('\n')
    + `\n   看建议：acceptkit suggest list ${plan.demand}；owner 定：acceptkit suggest decide S<id> --choice adopt|accept|reject --by <他> --quote "<原话>"`;
  const refuse2 = [refuse, ...rv].filter(Boolean).join('\n');
  return { res, refuse: refuse2 || null };
}

const coreTable = { export: cmdExport, archive: cmdArchive, scope: cmdScope, props: cmdProps, assess: cmdAssess, suggest: cmdSuggest, next: cmdNext, batch: cmdBatch, wait: cmdWait, pre: cmdPre, context: cmdContext, consult: cmdConsult, configset: cmdConfigSet, ask: cmdAsk, clarify: cmdClarify, read: cmdRead, round: cmdRound, plan: cmdPlan, blockers: cmdBlockers, shot: cmdShot, device: cmdDevice, dup: dupCheck, demands: cmdDemands, demand: cmdDemand, cases: cmdCases, new: cmdNew, validate: cmdValidate, tidy: cmdTidy, replay: cmdReplay, timing: cmdTiming, tune: cmdTune, coverage: cmdCoverage, run: cmdRun, regress: cmdRegress, record: cmdRecord, report: cmdReport, bug: cmdBug, history: cmdHistory, steps: cmdSteps, gate: cmdGate, probe: cmdProbe, review: cmdReview, reviewq: cmdReviewQ, observe: cmdObserve, platform: cmdPlatform, apparatus: cmdApparatus, refile: cmdRefile, smoke: cmdSmoke, adb: cmdAdb, sidecar: cmdSidecar };
// 领域命令（项目 pack.commands）：签名 (args, HELPERS)。不允许覆盖内核命令。
const packCommands = Object.fromEntries(Object.entries(PACK.commands || {}).filter(([k]) => !coreTable[k]).map(([k, fn]) => [k, (a) => fn(a, HELPERS)]));
const table = { ...coreTable, ...packCommands };
if (!table[cmd]) {
  console.log(`acceptkit <cmd> — 操作树用例引擎（同一用例多次运行自动挂链）
  next <demand> [--json]                  这个需求还剩什么：从记录推出卡片，按顺序做；只剩 attention 就问用户，清单为空就 link 给报告地址
  consult <run> --expect E [--json]      拿不出证据（证据不全 / 验不了）时：判据面类别、常见取证入口和要问清的业务问题、通识问题、相关知识、问 owner 的草稿
  context <run> --node nN [--json]        做这一步之前取经验：操作做法（推测的不执行）、shows、danger、相关知识、遮蔽层和关法、以往失败 / 故障 / 驳回、截图做法
  read <资源> [--offset N] [--limit M] [--json]   卡片上 read 指针指向的长内容，分页读（plan/D、finding/D/F3、run/R/E1、run/R/file/<路径>、context/R/nN…）
  （循环里用到的命令见 acceptkit protocol：参数按各自的定义查；加 --json 时 stdout 只有一份 JSON —— 被改动的那张卡片，或 {"refused":"…"} 且退出码非 0）
  plan <new|show|review|check|approve|return|add-case|finding|decide|bounce|settle|recheck> <demand>
                                          用例评审单：改动面 → 复用存量 / 新建；要产品定的写 finding（decide / bounce / settle 收口）；review 出给人读的评审稿。未批准的需求不能 run
  blockers <demand> [--raise | --ack Bn --answer .. | --resolve Bn --by-me .. | --backfill <run> | --set Bn --unlock ..]
                                          阻塞台账：record blocked 自动登记；断言后来记成 pass / fail / na 时工具自动关闭；有未上报的阻塞时 report 出不来
  demands                                 列出需求
  archive export <demand> [--after <rev>] --json   数据包：评审单 + 它点名的用例（原文 + 展示层），给对接方同步；内容变了版本才加一
  cases [--platform ios|android|web]      用例资产：被哪些评审单引用 / 平台适用性（算出来的）/ 运行次数
  dup                                     建新用例前查重（同一对象多处覆盖 / 近似标题 / 重复断言）
  new <case> --demand <D> --surface <S> --platform ios|android|both|web   用例骨架 + 加进评审单
  validate <case>                         用例校验
  replay <run>                            执行缓存：照这条用例上次跑通的动作放一遍；跟上次差别大就作废缓存、退回待测，按正常流程重跑核对
  timing [<demand>] [--json] [--limit N]  验收用时：按需求 / 用例 / 断言，跑过几次、每次多久、机判还是手记
  tune [show | build | done <包> --note ..]  定期优化包：重复跑的用例时间花在哪、自动批准标准的表现；包里自带处理它要的全部上下文
  tidy <case> [--write]                   整理给人读的那一层：修订记录挪进 history（一字不改）；列出还要改写成一句话的断言、结论树缺什么
  coverage <case>                         分类树(CTM)覆盖
  run <case> [--demand <D>] [--run id] [--build 组件@版本]   建运行（自动 run_seq + prev_run 挂链）
  regress <demand> [--session id]         回归轮：评审单点名的全部用例各建一轮
  scope <demand> --range <base>..<head> [--repo 名=路径] | --patch f   写用例前的研究：要覆盖的代码清单 + 调用关系；用例写 covers，plan check 对账
  round <new|show|repos|migrate> <demand> 需求执行轮：代码变了先开新轮（new --assess "…"）评估影响面
  steps <case>                            列出操作节点编号（过程证据挂这里）
  record <run> --step <nodeId> --evidence shots/x.png      过程证据（每走一步就记）
  record <run> --expect E --status s [--actual .. --evidence .. --quote "<原文片段>" --finding Fx]
  observe <run> [--expect E] [--todo] [--from-file f] [--dry-run]   按断言的观测规格观测 → 原文落盘 → 谓词判
  review <run> [--next | --all | --item K --verdict v --note .. --by blind]   逐份证据复核；驳回即退回 todo；图片的包带上截图时工具记下的附带记录
  reviewq [--demand D|--run R] [--pack | --apply <jsonl> | --prune]          跨运行盲审队列
  apparatus <run> [--what "<装置哪里坏了>" --fix "<怎么绕过的>"]              本轮装置故障台账（取证手段自己坏了；不计结论，报告单列）
  report <run>                            出报告（run.md + run.json）
  bug <run> --expect E                    出缺陷单（路径 + 预期 + 证据）
  history <case>                          同一用例多次运行的链
  probe <slug> [标题] --demand <D>        调查 / 复现型用例 + 运行
  ops [id]                                操作库：每个操作在各平台怎么做
  device acquire --run R [--need k=v] [--json]       选设备并占上：平台、宿主、能力要求从用例推出，复用 → 启动；都不行出 attention 卡片
  device reject <身份> --run R --why "<哪里不对>"   核对后否决这台（账号不对、页面不能测）：记进 run、释放，再选下一台
  device [status | pick --platform P [--need k=v] | claim <身份> --run R --holder H | release <身份> --run R [--shutdown] | stop <身份>]
                                                    设备：看状态 · 只看候选不占 · 手动占用 · 释放（身份 = iOS UDID / Android avd:<AVD名>）
  shot <run> (--sim UDID | --web) [--step nN] [--label L]                     过程截图（先查遮蔽层；截完查纯色画面、和上一张是否一样、节点 shows 的字）
  gate --action "<描述>" [--sim ..] [--bundle ..] [--tenant ..] [--url ..] [--payload f.json | --payload '{..}'] [--run R]
                                          目标闸：会改被测端状态的动作之前必过。识别不出目标 = 拒绝(3)，白名单外 = 拒绝(2)
${Object.keys(packCommands).length ? `\n  项目领域命令（pack.commands）：${Object.keys(packCommands).join(' ')}` : ''}`);
  process.exit(cmd ? 1 : 0);
}

// 命令清单里的命令（core/protocol.mjs）：参数按各自的定义查，不认识的拒收；
// 加 --json 时 stdout 只有一份 JSON —— 被改动的那张卡片，或 {"refused":"…"}（退出码非 0）。
// 人话照样打出来，挪到 stderr；blockers --raise 那段要交给用户的话另放进 message。
const PROTO = findDef(cmd, parseArgs(rest).pos, args.opt);
JSON_MODE = !!(PROTO && args.opt.json);
const HUMAN = [];
if (JSON_MODE) console.log = (...a) => { const s = format(...a); HUMAN.push(s); process.stderr.write(s + '\n'); };
const emitJSON = v => process.stdout.write(JSON.stringify(v, null, 1) + '\n');
try {
  if (PROTO) { const bad = unknownFlags(PROTO, args.opt); if (bad) die(bad); }
  const before = PROTO?.name === 'blockers' && args.pos[0] ? readBlockers(ROOT, String(args.pos[0])) : null;
  const ret = await table[cmd](args);
  autoReport(cmd, args);
  if (JSON_MODE) emitJSON(jsonOf(PROTO, args, ret, before));
} catch (e) {
  if (!JSON_MODE) throw e;
  if (!(e instanceof Refused)) console.error(e?.stack || e);
  emitJSON({ refused: e instanceof Refused ? e.message : `内部错误：${e?.message || e}` });
  process.exitCode = 1;
}

// 报告由工具自己出：一个运行的最后一条结论 / 复核落下、只剩出报告时，当场生成。
// 出报告不需要任何判断；以前它是执行者的一张卡片、看板上的一个阶段，执行者一忘就堆着（有个需求一度堆了几十条「只差出报告」），
// owner 还以为流程上有人在等。会改结论或复核的命令（record / observe / reviewq）跑完都过一遍这里。
function autoReport(cmd, { pos, opt }) {
  if (!['record', 'observe', 'reviewq'].includes(cmd)) return;
  let runs = cmd === 'reviewq' ? [] : [String(pos[0] || '')];
  if (cmd === 'reviewq') {
    if (!opt.apply) return;
    if (opt.run) runs = [String(opt.run)];
    else try { runs = [...new Set(readFileSync(String(opt.apply), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l).run; } catch { return null; } }).filter(Boolean))]; } catch { return; }
  }
  for (const run of runs) {
    if (!run || !existsSync(resultPath(run))) continue;
    const r = loadResult(run), D = r.demand?.id || (typeof r.demand === 'string' ? r.demand : null);
    if (!D || Object.values(r.results || {}).some(x => (x.status || 'todo') === 'todo')) continue;   // 还有没结论的：省掉一次 next
    let ready = false;
    try { ready = nextCards(ROOT, D, { planErrors: () => [] }).some(c => c.kind === 'report_due' && c.run === run); } catch { continue; }
    if (!ready) continue;
    const rr = spawnSync(process.execPath, [join(REPO_ROOT, 'bin', 'acceptkit.mjs'), 'report', run], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ACCEPTKIT_PROJECT: ROOT } });
    console.error(rr.status === 0 ? `📄 ${run} 都做完了，报告已自动生成：acceptkit link ${run}` : `⚠️ ${run} 都做完了，但自动出报告失败：${(rr.stderr || '').trim().split('\n').slice(-2).join(' ')}（手动 acceptkit report ${run}）`);
  }
}

// --json 的返回：命令自己返回的（next / device / observe / reviewq / report / read）原样给；
// 其余从磁盘现读出被改动的那张卡片
function jsonOf(def, { pos, opt }, ret, before) {
  const run = String(pos[0]);
  if (def.name === 'record') return scopeCard(run, String(opt.expect));
  if (def.name === 'record_step') return scopeCard(run, `step:${opt.step}`);
  if (def.name === 'shot') return opt.step ? { ...scopeCard(run, `step:${opt.step}`), shot: shotSummary(ret) } : shotCard(run, ret);
  if (def.name === 'plan_finding') {
    const D = String(pos[1]), fs = loadPlan(ROOT, D)?.findings || [];
    const f = opt.finding ? fs.find(x => x.id === String(opt.finding)) : fs[fs.length - 1];
    return findingStateCard(D, f, findingProblems(f));
  }
  if (def.name === 'plan_approve' || def.name === 'plan_return') return planStateCard(String(pos[1]), loadPlan(ROOT, String(pos[1])));
  if (def.name === 'plan_decide' || def.name === 'plan_settle' || def.name === 'plan_bounce') {
    const D = String(pos[1]), fs = loadPlan(ROOT, D)?.findings || [];
    const cards = String(opt.finding).split(',').map(id => fs.find(x => x.id === id.trim())).map(f => findingStateCard(D, f, findingProblems(f)));
    return cards.length === 1 ? cards[0] : { results: cards };
  }
  if (def.name === 'blockers') {
    const D = String(pos[0]), now = readBlockers(ROOT, D);
    const one = opt.ack || opt.set || opt.resolve;
    if (one) {   // --ack B1,B3 这种一次多条：逐条出卡片；找不到的不崩（写已落盘，崩了调用方会当被拒重试）
      const cards = String(one).split(',').map(s => s.trim()).filter(Boolean).map(id => now.find(b => b.id === id) || { kind: 'blocker', demand: D, blocker: id, status: 'missing', title: `${id}：没找到这条阻塞` }).map(b => b.status === 'missing' ? b : blockerStateCard(D, b));
      return cards.length === 1 ? cards[0] : { results: cards };
    }
    const was = new Map((before || []).map(b => [b.id, JSON.stringify(b)]));
    const shown = opt.raise || opt.backfill ? now.filter(b => was.get(b.id) !== JSON.stringify(b)) : now;
    return { results: shown.map(b => blockerStateCard(D, b)), message: HUMAN.join('\n') };
  }
  return ret ?? {};
}
