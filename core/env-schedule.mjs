// 环境感知的执行排程与批次组织：
// 同一需求下常混合多个构建变体、不同账号/模式、不同配置集（AB/开关）、以及清数据/重装类破坏性用例。
// 按评审单静态顺序逐条跑，会在构建、账号、配置之间反复横跳，每次切换都要重装或冷启。
// 本模块把「环境画像 → 切换代价 → 分批与贪心最近邻排程 → 多臂按臂合并执行计划」收成单一真相源，
// 供 next（run_needed / 活跃 run 排序）、batch（按批查看/批量开跑）和 regress（回归轮排程）共用。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveConfig, caseConfigBranches } from './configsets.mjs';
import { preconditionsOf } from './pre-check.mjs';

export const DEFAULT_SWITCH_COSTS = {
  destructive: 1000,
  platform: 500,
  host: 400,
  device_need: 300,
  heavy: 100,
  medium: 50,
  env: 30,
  pre_op: 15,
  mock: 10,
  light: 2,
};

const DESTRUCTIVE_RE = /清数据|清除数据|清缓存|清空数据|重装|重新安装|卸载|首次安装|全新安装|冷装|pm\s+clear|uninstall|wipe|fresh\s*install|clean\s*install|reset\s*app/i;
const HEAVY_KEY_RE = /(?:^|[_.-])(build|apk|ipa|pkg|package|bundle|version|flavor|variant|binary|install|artifact|channel_build)(?:$|[_.-])/i;
const MEDIUM_KEY_RE = /(?:^|[_.-])(account|user|uid|login|tenant|region|locale|country|mode|role|kid|teen|minor|guest|profile|env)(?:$|[_.-])/i;

function costsOf(cfg) {
  return { ...DEFAULT_SWITCH_COSTS, ...(cfg?.env?.switch_cost || {}) };
}

function itemWeight(key, item, costs) {
  const perKey = costs.keys && typeof costs.keys === 'object' ? costs.keys[key] : undefined;
  if (typeof perKey === 'number' && perKey >= 0) return perKey;
  if (item?.cost && typeof costs[item.cost] === 'number') return costs[item.cost];
  if (item?.kind === 'env') {
    if (HEAVY_KEY_RE.test(key)) return costs.heavy;
    if (MEDIUM_KEY_RE.test(key)) return costs.medium;
    return costs.env;
  }
  if (HEAVY_KEY_RE.test(key)) return costs.heavy;
  if (MEDIUM_KEY_RE.test(key)) return costs.medium;
  return costs.mock;
}

function primaryPlatform(c) {
  const raw = String(c?.platform || '').toLowerCase();
  if (['android', 'ios', 'web', 'harmony'].includes(raw)) return raw;
  const m = raw.match(/\b(android|ios|web|harmony)\b/);
  return m ? m[1] : (raw || 'any');
}

function primaryHost(c, plat) {
  if (!c?.host) return '';
  if (typeof c.host === 'string') return c.host;
  if (typeof c.host === 'object') return (plat && c.host[plat]) ? String(c.host[plat]) : Object.values(c.host).filter(Boolean).sort().join(',');
  return '';
}

function isDestructiveCase(c) {
  if (!c) return false;
  if (c.destructive === true || c.tags?.destructive) return true;
  if (DESTRUCTIVE_RE.test(String(c.title || ''))) return true;
  for (const p of preconditionsOf(c)) {
    if (DESTRUCTIVE_RE.test(String(p.text || '')) || DESTRUCTIVE_RE.test(String(p.op_id || ''))) return true;
  }
  let hit = false;
  const walk = ns => {
    for (const n of ns || []) {
      if (n.danger === true || DESTRUCTIVE_RE.test(String(n.op || '')) || DESTRUCTIVE_RE.test(String(n.op_id || ''))) { hit = true; return; }
      walk(n.children);
      if (hit) return;
    }
  };
  walk(c.tree);
  return hit;
}

function canonicalKV(obj) {
  return Object.entries(obj || {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('&');
}

/** 提取一条用例的环境画像，供批次聚类与切换代价计算 */
export function caseEnvProfile(c, cfgSets = {}, cfg = {}) {
  const platform = primaryPlatform(c);
  const host = primaryHost(c, platform);
  const destructive = isDestructiveCase(c);
  const deviceNeed = c?.device_need && typeof c.device_need === 'object'
    ? Object.fromEntries(Object.entries(c.device_need).map(([k, v]) => [k, String(v)]).sort(([a], [b]) => a.localeCompare(b)))
    : {};
  const preOps = [...new Set(preconditionsOf(c).map(p => p.op_id).filter(Boolean).map(String))].sort();

  // 按配置分支展开每条臂的 env / mock 键值
  const rawBranches = caseConfigBranches(c);
  const arms = [];
  const armBySig = new Map();
  for (const b of rawBranches) {
    const eff = effectiveConfig(cfgSets, [b.configIds]);
    const env = {}, mock = {}, itemMeta = {};
    for (const it of eff.items) {
      const val = String(it.value ?? '');
      if (it.kind === 'env') env[it.key] = val;
      else mock[it.key] = val;
      itemMeta[it.key] = it;
    }
    const sig = `env(${canonicalKV(env)})|mock(${canonicalKV(mock)})`;
    if (!armBySig.has(sig)) {
      const arm = { sig, configIds: [...b.configIds], env, mock, itemMeta, expects: [] };
      armBySig.set(sig, arm);
      arms.push(arm);
    }
    armBySig.get(sig).expects.push(...b.expects.map(e => e.id));
  }
  if (!arms.length) arms.push({ sig: 'env()|mock()', configIds: [], env: {}, mock: {}, itemMeta: {}, expects: [] });

  // 汇总跨所有臂共有的 env 项（便于展示批次标签）
  const commonEnv = {};
  for (const [k, v] of Object.entries(arms[0].env)) {
    if (arms.every(a => a.env[k] === v)) commonEnv[k] = v;
  }
  const commonMock = {};
  for (const [k, v] of Object.entries(arms[0].mock)) {
    if (arms.every(a => a.mock[k] === v)) commonMock[k] = v;
  }
  const multiArm = arms.length > 1;
  const armSigsSorted = [...new Set(arms.map(a => a.sig))].sort();
  const batchKey = [
    `p:${platform}`,
    `h:${host}`,
    `d:${destructive ? 1 : 0}`,
    `need:${canonicalKV(deviceNeed)}`,
    `pre:${preOps.join(',')}`,
    `arms:${armSigsSorted.join('||')}`,
  ].join(' | ');

  // 人类可读的批次标签
  const parts = [platform];
  if (host) parts.push(`host=${host}`);
  if (destructive) parts.push('[破坏性/重置]');
  const needStr = Object.entries(deviceNeed).map(([k, v]) => `${k}=${v}`).join(', ');
  if (needStr) parts.push(`need(${needStr})`);
  const envStr = Object.entries(commonEnv).map(([k, v]) => `${k}=${v}`).join(', ');
  if (envStr) parts.push(envStr);
  if (multiArm) {
    const armLabels = arms.map(a => {
      const ids = a.configIds.length ? a.configIds.join('+') : 'baseline';
      return ids;
    });
    parts.push(`多臂(${armLabels.join(' / ')})`);
  } else {
    const mockStr = Object.entries(commonMock).map(([k, v]) => `${k}=${v}`).join(', ');
    if (mockStr) parts.push(`mock(${mockStr})`);
    else if (!envStr && !preOps.length && !destructive) parts.push('基线环境');
  }
  if (preOps.length) parts.push(`前置@${preOps.join(',')}`);

  return {
    case: c?.case || '',
    platform,
    host,
    destructive,
    device_need: deviceNeed,
    pre_ops: preOps,
    env_items: commonEnv,
    mock_items: commonMock,
    arms,
    multi_arm: multiArm,
    batch_key: batchKey,
    label: parts.join(' · '),
    _costs: costsOf(cfg),
  };
}

/** 计算单臂 A → 单臂 B 的配置项切换代价与差异明细 */
export function armSwitchCost(armA, armB, cfg = {}) {
  const costs = costsOf(cfg);
  const envA = armA?.env || {}, envB = armB?.env || {};
  const mockA = armA?.mock || {}, mockB = armB?.mock || {};
  const metaA = armA?.itemMeta || {}, metaB = armB?.itemMeta || {};
  let cost = 0;
  const diff = [];

  for (const k of new Set([...Object.keys(envA), ...Object.keys(envB)])) {
    const a = envA[k], b = envB[k];
    if (String(a ?? '') === String(b ?? '')) continue;
    const w = itemWeight(k, metaB[k] || metaA[k] || { kind: 'env' }, costs);
    cost += w;
    diff.push(`env ${k}: ${a ?? '基线'} → ${b ?? '基线'}`);
  }
  for (const k of new Set([...Object.keys(mockA), ...Object.keys(mockB)])) {
    const a = mockA[k], b = mockB[k];
    if (String(a ?? '') === String(b ?? '')) continue;
    const w = itemWeight(k, metaB[k] || metaA[k] || { kind: 'mock' }, costs);
    cost += w;
    diff.push(`mock ${k}: ${a ?? '基线'} → ${b ?? '基线'}`);
  }
  return { cost, diff };
}

/** 计算两个环境画像（或当前设备状态 → 目标批次）的切换代价与具体差异 */
export function switchCost(profA, profB, cfg = {}) {
  const costs = costsOf(cfg);
  let cost = 0;
  const diff = [];

  if (profA?.platform && profB?.platform && profA.platform !== 'any' && profB.platform !== 'any' && profA.platform !== profB.platform) {
    cost += costs.platform;
    diff.push(`平台: ${profA.platform} → ${profB.platform}`);
  }
  if (profA?.host && profB?.host && profA.host !== profB.host) {
    cost += costs.host;
    diff.push(`宿主: ${profA.host} → ${profB.host}`);
  }
  if (Boolean(profA?.destructive) !== Boolean(profB?.destructive)) {
    cost += costs.destructive;
    diff.push(profB?.destructive ? '进入破坏性/重置批次' : '从破坏性批次恢复基线');
  }

  const needA = profA?.device_need || {}, needB = profB?.device_need || {};
  for (const k of new Set([...Object.keys(needA), ...Object.keys(needB)])) {
    if (String(needA[k] ?? '') !== String(needB[k] ?? '')) {
      cost += costs.device_need;
      diff.push(`设备要求 ${k}: ${needA[k] ?? '无'} → ${needB[k] ?? '无'}`);
    }
  }

  const opsA = new Set(profA?.pre_ops || []), opsB = new Set(profB?.pre_ops || []);
  for (const op of opsB) if (!opsA.has(op)) { cost += costs.pre_op; diff.push(`准备前置 @${op}`); }
  for (const op of opsA) if (!opsB.has(op)) { cost += Math.round(costs.pre_op * 0.5); diff.push(`撤回前置 @${op}`); }

  const armsA = profA?.arms?.length ? profA.arms : [{ env: profA?.env_items || {}, mock: profA?.mock_items || {}, itemMeta: {} }];
  const armsB = profB?.arms?.length ? profB.arms : [{ env: profB?.env_items || {}, mock: profB?.mock_items || {}, itemMeta: {} }];
  let bestArm = null;
  for (const a of armsA) {
    for (const b of armsB) {
      const r = armSwitchCost(a, b, cfg);
      if (!bestArm || r.cost < bestArm.cost) bestArm = r;
    }
  }
  if (bestArm) {
    cost += bestArm.cost;
    diff.push(...bestArm.diff);
  }
  return { cost, diff };
}

/** 从本需求最近活跃运行的 r.pre / device 推断当前设备所处环境（用于让与当前设备同环境的批次优先跑） */
export function currentDeviceEnv(root, D, cfgSets = {}, cfg = {}) {
  const runsDir = join(root, 'runs');
  if (!existsSync(runsDir)) return null;
  let best = null, bestTs = 0;
  for (const id of readdirSync(runsDir)) {
    const fp = join(runsDir, id, 'result.json');
    if (!existsSync(fp)) continue;
    let r;
    try { r = JSON.parse(readFileSync(fp, 'utf8')); } catch { continue; }
    const dem = r.demand?.id || r.demand;
    if (dem !== D) continue;
    const preEntries = Object.entries(r.pre || {}).filter(([, v]) => v?.ok);
    const preTs = Math.max(0, ...preEntries.map(([, v]) => Date.parse(v.at || '') || 0));
    const claimTs = Date.parse(r.device?.claimed_at || '') || 0;
    const ts = Math.max(preTs, claimTs);
    if (!ts) continue;
    if (ts > bestTs) { bestTs = ts; best = { id, r, preEntries }; }
  }
  if (!best) return null;

  const env = {}, mock = {}, itemMeta = {};
  for (const [k, v] of best.preEntries) {
    if (!k.startsWith('cfg:')) continue;
    const rest = k.slice(4), idx = rest.indexOf(':');
    if (idx < 1) continue;
    const setId = rest.slice(0, idx), itemKey = rest.slice(idx + 1);
    const it = cfgSets?.[setId]?.items?.find(x => x.key === itemKey);
    if (!it) continue;
    if (it.kind === 'env') env[itemKey] = String(it.value ?? '');
    else mock[itemKey] = String(it.value ?? '');
    itemMeta[itemKey] = it;
  }

  let caseObj = null;
  try { caseObj = JSON.parse(readFileSync(join(root, 'cases', `${best.r.case_ref || best.r.case}.case.json`), 'utf8')); } catch { /* ignore */ }
  const platform = best.r.device?.platform || best.r.platform || primaryPlatform(caseObj);
  const host = primaryHost(caseObj, platform);
  // 若 r.pre 里还没有 cfg:*（例如只占了设备还没核 cfg），则单臂用例回落到其环境画像，但不伪造多臂状态
  if (!Object.keys(env).length && !Object.keys(mock).length && caseObj) {
    const p = caseEnvProfile(caseObj, cfgSets, cfg);
    if (!p.multi_arm) {
      Object.assign(env, p.env_items);
      Object.assign(mock, p.mock_items);
    }
  }

  return {
    platform,
    host,
    destructive: false,
    device_need: caseObj?.device_need || {},
    pre_ops: [],
    env_items: env,
    mock_items: mock,
    arms: [{ env, mock, itemMeta }],
    from_run: best.id,
    device: best.r.device?.key || best.r.device?.udid || null,
  };
}

/** 构建多臂批次的跨用例按臂执行计划：同一臂跨全部用例一起跑完，再统一翻到下一臂 */
function buildArmPlan(batchCases, prevProfile, cfg) {
  const byArm = new Map();
  for (const item of batchCases) {
    for (const arm of item.profile.arms) {
      if (!byArm.has(arm.sig)) {
        byArm.set(arm.sig, {
          sig: arm.sig,
          config_ids: arm.configIds,
          env: arm.env,
          mock: arm.mock,
          itemMeta: arm.itemMeta,
          cases: [],
        });
      }
      byArm.get(arm.sig).cases.push({ case: item.caseId, expects: arm.expects });
    }
  }
  const arms = [...byArm.values()];
  if (arms.length <= 1) return null;

  // 按与前序环境距离贪心排臂序：先跑与当前环境最接近的臂
  const startRef = prevProfile?.arms?.at(-1) || { env: prevProfile?.env_items || {}, mock: prevProfile?.mock_items || {}, itemMeta: {} };
  const remaining = [...arms];
  const ordered = [];
  let cur = startRef;
  while (remaining.length) {
    let bestIdx = 0, bestCost = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const c = armSwitchCost(cur, remaining[i], cfg).cost;
      if (c < bestCost) { bestCost = c; bestIdx = i; }
    }
    const [picked] = remaining.splice(bestIdx, 1);
    const sw = armSwitchCost(cur, picked, cfg);
    ordered.push({
      arm: `A${ordered.length + 1}`,
      config_ids: picked.config_ids,
      label: picked.config_ids.length ? picked.config_ids.join(' + ') : '基线环境',
      env: picked.env,
      mock: picked.mock,
      switch_from_prev: sw,
      cases: picked.cases,
    });
    cur = picked;
  }
  return ordered;
}

const BASELINE_REF = { platform: 'any', host: '', destructive: false, device_need: {}, pre_ops: [], env_items: {}, mock_items: {}, arms: [{ env: {}, mock: {}, itemMeta: {} }] };

/**
 * 把一组用例按环境画像聚类成批次，并用「非破坏性优先 + 贴近当前设备环境起跑 + 贪心最近邻最小化切换代价」排序。
 * 若所有用例共享同一环境（batches.length <= 1），严格保持 planOrder 原顺序（向后兼容）。
 */
export function planBatches(cases, { cfgSets = {}, cfg = {}, currentEnv = null, planOrder = [] } = {}) {
  const rankOf = id => { const i = planOrder.indexOf(id); return i >= 0 ? i : 1e9; };
  const items = (cases || []).map((c, idx) => {
    const caseId = c?.case || String(c);
    const obj = typeof c === 'object' ? c : { case: caseId };
    return { caseId, c: obj, idx, rank: rankOf(caseId), profile: caseEnvProfile(obj, cfgSets, cfg) };
  });
  items.sort((a, b) => a.rank - b.rank || a.idx - b.idx);

  // 计算按原 planOrder 逐条执行时的原始切换代价
  let naiveCost = 0;
  let prevNaive = currentEnv || BASELINE_REF;
  for (let i = 0; i < items.length; i++) {
    const cur = items[i].profile;
    if (i > 0 || currentEnv) naiveCost += switchCost(prevNaive, cur, cfg).cost;
    prevNaive = cur;
  }

  // 按 batch_key 分组（组内保持 planOrder）
  const groupMap = new Map();
  for (const it of items) {
    const k = it.profile.batch_key;
    if (!groupMap.has(k)) groupMap.set(k, { key: k, profile: it.profile, items: [], minRank: it.rank });
    const g = groupMap.get(k);
    g.items.push(it);
    if (it.rank < g.minRank) g.minRank = it.rank;
  }
  const allGroups = [...groupMap.values()];

  const orderPool = (pool, startFrom) => {
    const rem = [...pool];
    const out = [];
    let cur = startFrom;
    while (rem.length) {
      let bestIdx = 0, bestKey = null;
      for (let i = 0; i < rem.length; i++) {
        const g = rem[i];
        const dist = cur ? switchCost(cur, g.profile, cfg).cost : switchCost(BASELINE_REF, g.profile, cfg).cost;
        // 排序键：(切换代价升序, 单臂优先于多臂, 同批用例数多的优先, 原计划顺序靠前)
        const tuple = [dist, g.profile.multi_arm ? 1 : 0, -g.items.length, g.minRank];
        if (!bestKey || compareTuple(tuple, bestKey) < 0) { bestKey = tuple; bestIdx = i; }
      }
      const [picked] = rem.splice(bestIdx, 1);
      out.push(picked);
      cur = picked.profile;
    }
    return out;
  };

  const clean = allGroups.filter(g => !g.profile.destructive);
  const destructive = allGroups.filter(g => g.profile.destructive);
  const orderedClean = orderPool(clean, currentEnv || BASELINE_REF);
  const lastCleanProf = orderedClean.at(-1)?.profile || currentEnv || BASELINE_REF;
  const orderedDestructive = orderPool(destructive, lastCleanProf);
  const orderedGroups = [...orderedClean, ...orderedDestructive];

  // 生成最终批次对象 & 统计批排程切换代价
  let batchedCost = 0;
  let prev = currentEnv || BASELINE_REF;
  const batches = orderedGroups.map((g, i) => {
    const sw = (i === 0 && !currentEnv) ? { cost: 0, diff: [] } : switchCost(prev, g.profile, cfg);
    batchedCost += sw.cost;
    const armPlan = buildArmPlan(g.items, prev, cfg);
    prev = g.profile;
    return {
      id: `B${i + 1}`,
      label: g.profile.label,
      platform: g.profile.platform,
      host: g.profile.host || null,
      destructive: g.profile.destructive,
      multi_arm: g.profile.multi_arm,
      device_need: g.profile.device_need,
      pre_ops: g.profile.pre_ops,
      env_items: g.profile.env_items,
      mock_items: g.profile.mock_items,
      cases: g.items.map(x => x.caseId),
      size: g.items.length,
      switch_from_prev: sw,
      ...(armPlan ? { arm_plan: armPlan } : {}),
    };
  });

  const orderedCases = batches.flatMap(b => b.cases);
  const batchByCase = new Map();
  for (const b of batches) b.cases.forEach((cid, idx) => batchByCase.set(cid, { batch: b, index: idx + 1 }));

  const savedCost = Math.max(0, naiveCost - batchedCost);
  const savedPct = naiveCost > 0 ? Math.round((savedCost / naiveCost) * 100) : 0;

  return {
    batches,
    orderedCases,
    batchByCase,
    summary: {
      batch_count: batches.length,
      case_count: items.length,
      naive_cost: naiveCost,
      batched_cost: batchedCost,
      saved_cost: savedCost,
      saved_pct: savedPct,
    },
  };
}

function compareTuple(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
