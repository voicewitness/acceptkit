// demand-registry — 需求是一等公民，用例是跨需求复用的资产（一条用例可以服务多个需求）。
//
// 旧模型：每个用例文件里一个单值 demand，看板按它分组、regress 按它挑用例。实际数据会把它撑破：
//   评审单里的 reuse 引用大多跨需求，不少 run 的 session 需求 ≠ 用例需求。
// 新模型：
//   · 需求登记表 state/demands.json（id → {title, desc}）—— 需求本身在这里，不再从用例文件里"收集"
//   · 需求 ↔ 用例 的多对多关系只在**评审单** state/plans/<D>.json 里（surfaces[].reuse / new）
//   · 用例文件只保留 origin（第一次为哪条需求写的，纯出处，不参与任何分组与筛选）
//   · run 记 demand（这次为哪条需求跑）；session → 需求 的登记表 sessions.json 照旧
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { approvedCases } from './plan-gate.mjs';

export const registryPath = SKILL => join(SKILL, 'state', 'demands.json');
export const DEMAND_STATUSES = ['active', 'completed', 'superseded', 'cancelled'];
export const DEMAND_STATUS_LABEL = {
  active: '进行中',
  completed: '已结案',
  superseded: '已被接替',
  cancelled: '已取消',
};

const normList = xs => [...new Set((xs || []).map(x => String(x || '').trim()).filter(Boolean))];

export function demandStatus(d) {
  const s = String(d?.status || 'active').trim();
  return DEMAND_STATUSES.includes(s) ? s : 'active';
}
export function isDemandActive(d) {
  return demandStatus(d) === 'active';
}

export function loadDemands(SKILL) {
  const out = new Map();
  try {
    const j = JSON.parse(readFileSync(registryPath(SKILL), 'utf8'));
    for (const [id, d] of Object.entries(j.demands || {})) {
      out.set(id, {
        id,
        ...d,
        status: demandStatus(d),
        ...(d.worktrees?.length ? { worktrees: normList(d.worktrees) } : {}),
        ...(d.refs?.length ? { refs: normList(d.refs) } : {}),
        ...(d.parallel_peers?.length ? { parallel_peers: normList(d.parallel_peers) } : {}),
      });
    }
  } catch { /* 还没登记表 */ }
  return out;
}
export function saveDemands(SKILL, map) {
  const p = registryPath(SKILL);
  mkdirSync(dirname(p), { recursive: true });
  const demands = {};
  for (const [id, d] of [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))) {
    const st = demandStatus(d);
    const wts = normList(d.worktrees);
    const refs = normList(d.refs);
    demands[id] = {
      title: d.title || id,
      desc: d.desc || '',
      ...(d.created_at ? { created_at: d.created_at } : {}),
      ...(st !== 'active' ? { status: st } : {}),
      ...(d.closed_at ? { closed_at: d.closed_at } : {}),
      ...(d.closed_by ? { closed_by: d.closed_by } : {}),
      ...(d.close_why ? { close_why: d.close_why } : {}),
      ...(d.superseded_by ? { superseded_by: d.superseded_by } : {}),
      ...(d.supersedes ? { supersedes: d.supersedes } : {}),
      ...(d.split_confirm ? { split_confirm: d.split_confirm } : {}),
      ...(d.handover?.length ? { handover: d.handover } : {}),
      ...(d.parallel_peers?.length ? { parallel_peers: normList(d.parallel_peers) } : {}),
      ...(wts.length ? { worktrees: wts } : {}),
      ...(refs.length ? { refs } : {}),
    };
  }
  writeFileSync(p, JSON.stringify({ _doc: '需求登记表：需求本身与生命周期状态（active|completed|superseded|cancelled）、绑定 worktree 与外部标识 refs 在这里；需求↔用例的关系在 state/plans/<D>.json 的评审单里；用例文件只有 origin（出处）。', demands }, null, 1));
  return p;
}
export function registerDemand(SKILL, d) {
  const m = loadDemands(SKILL);
  const prev = m.get(d.id);
  if (!prev) {
    m.set(d.id, {
      id: d.id,
      title: d.title || d.id,
      desc: d.desc || '',
      status: 'active',
      created_at: new Date().toISOString(),
      ...(d.worktrees?.length ? { worktrees: normList(d.worktrees) } : {}),
      ...(d.refs?.length ? { refs: normList(d.refs) } : {}),
      ...(d.supersedes ? { supersedes: d.supersedes } : {}),
      ...(d.split_confirm ? { split_confirm: d.split_confirm } : {}),
    });
    saveDemands(SKILL, m);
  } else {
    let dirty = false;
    if (d.title && prev.title === prev.id) { prev.title = d.title; dirty = true; }
    if (d.worktrees?.length) {
      const next = normList([...(prev.worktrees || []), ...d.worktrees]);
      if (next.length !== (prev.worktrees || []).length) { prev.worktrees = next; dirty = true; }
    }
    if (d.refs?.length) {
      const next = normList([...(prev.refs || []), ...d.refs]);
      if (next.length !== (prev.refs || []).length) { prev.refs = next; dirty = true; }
    }
    if (d.supersedes && prev.supersedes !== d.supersedes) { prev.supersedes = d.supersedes; dirty = true; }
    if (d.split_confirm) { prev.split_confirm = d.split_confirm; dirty = true; }
    if (dirty) saveDemands(SKILL, m);
  }
  return m.get(d.id);
}

/** 绑定或追加 worktree 路径与外部需求标识（如需求单 ID / PR URL） */
export function bindDemand(SKILL, id, { worktrees = [], refs = [], title = null } = {}) {
  const m = loadDemands(SKILL);
  const cur = m.get(id) || { id, title: title || id, desc: '', status: 'active', created_at: new Date().toISOString() };
  if (worktrees.length) cur.worktrees = normList([...(cur.worktrees || []), ...worktrees]);
  if (refs.length) cur.refs = normList([...(cur.refs || []), ...refs]);
  m.set(id, cur);
  saveDemands(SKILL, m);
  return cur;
}

/** 将需求关闭为 completed | superseded | cancelled（进入终态后不再产出待办卡片） */
export function closeDemand(SKILL, id, { status, by = null, why = '', supersededBy = null, handover = null, title = null } = {}) {
  if (!['completed', 'superseded', 'cancelled'].includes(status)) {
    throw new Error(`关闭状态只能是 completed | superseded | cancelled（收到：${status}）`);
  }
  if (status === 'superseded' && !supersededBy) {
    throw new Error('关闭为 superseded 必须指定 --superseded-by <接替它的需求>');
  }
  if (supersededBy && supersededBy === id) {
    throw new Error(`需求 ${id} 不能自己接替自己`);
  }
  const m = loadDemands(SKILL);
  const cur = m.get(id) || { id, title: title || id, desc: '', created_at: new Date().toISOString() };
  cur.status = status;
  cur.closed_at = new Date().toISOString();
  if (by) cur.closed_by = String(by);
  if (why) cur.close_why = String(why).trim();
  if (status === 'superseded') cur.superseded_by = String(supersededBy);
  else delete cur.superseded_by;
  if (Array.isArray(handover)) cur.handover = handover;
  m.set(id, cur);
  saveDemands(SKILL, m);
  return cur;
}

/** 重开已关闭的需求 */
export function reopenDemand(SKILL, id, { by = null, why = '' } = {}) {
  const m = loadDemands(SKILL);
  const cur = m.get(id);
  if (!cur) throw new Error(`需求登记表里没有 ${id}`);
  cur.status = 'active';
  delete cur.closed_at;
  delete cur.closed_by;
  delete cur.close_why;
  delete cur.superseded_by;
  if (why) cur.reopened = { at: new Date().toISOString(), ...(by ? { by: String(by) } : {}), why: String(why).trim() };
  m.set(id, cur);
  saveDemands(SKILL, m);
  return cur;
}

/** 记录被接替需求中某条旧用例的交接去向（carried | retired | dropped） */
export function recordHandover(SKILL, oldId, entry) {
  const m = loadDemands(SKILL);
  const cur = m.get(oldId) || { id: oldId, title: oldId, desc: '', status: 'active', created_at: new Date().toISOString() };
  const list = [...(cur.handover || [])].filter(x => x.case !== entry.case);
  list.push({
    case: entry.case,
    action: entry.action,
    ...(entry.target ? { target: entry.target } : {}),
    why: String(entry.why || '').trim(),
    ...(entry.approved_by ? { approved_by: entry.approved_by } : {}),
    ...(entry.approved_quote ? { approved_quote: entry.approved_quote } : {}),
    ...(entry.approved_at ? { approved_at: entry.approved_at } : {}),
    at: entry.at || new Date().toISOString(),
  });
  cur.handover = list;
  m.set(oldId, cur);
  saveDemands(SKILL, m);
  return cur;
}

/** 标记同 worktree 下的两个需求为独立并行需求（非新旧替代关系），避免误触发覆盖对账 */
export function markParallelPeers(SKILL, idA, idB) {
  if (!idA || !idB || idA === idB) return;
  const m = loadDemands(SKILL);
  const ensure = id => {
    let cur = m.get(id);
    if (!cur) { cur = { id, title: id, desc: '', status: 'active', created_at: new Date().toISOString() }; m.set(id, cur); }
    return cur;
  };
  const a = ensure(idA);
  const b = ensure(idB);
  a.parallel_peers = normList([...(a.parallel_peers || []), idB]);
  b.parallel_peers = normList([...(b.parallel_peers || []), idA]);
  saveDemands(SKILL, m);
}

/** 撤回某条旧用例的交接记录（如 owner 拒绝放弃，退回执行者重新对账） */
export function removeHandover(SKILL, oldId, caseName) {
  const m = loadDemands(SKILL);
  const cur = m.get(oldId);
  if (!cur) return null;
  cur.handover = (cur.handover || []).filter(x => x.case !== caseName);
  m.set(oldId, cur);
  saveDemands(SKILL, m);
  return cur;
}

export function allPlans(SKILL) {
  const dir = join(SKILL, 'state', 'plans');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith('.json')).map(f => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { return null; } })
    .filter(Boolean).sort((a, b) => String(a.demand).localeCompare(String(b.demand), undefined, { numeric: true }));
}
export function planCaseSet(plan) {
  const out = new Set();
  for (const s of plan?.surfaces || []) for (const x of [...(s.reuse || []), ...(s.new || [])]) out.add(x);
  return out;
}
/** 哪些需求的评审单引用了这条用例 → [{demand, surface, how: 'reuse'|'new', approved}] */
export function demandsReferencing(SKILL, caseName, plans = null) {
  const out = [];
  for (const p of plans || allPlans(SKILL)) for (const s of p.surfaces || []) {
    const approved = approvedCases(p).has(caseName);   // 按用例算：评审单修订后，只有新加的那几条没批
    if ((s.reuse || []).includes(caseName)) out.push({ demand: p.demand, surface: s.id, how: 'reuse', approved });
    if ((s.new || []).includes(caseName)) out.push({ demand: p.demand, surface: s.id, how: 'new', approved });
  }
  return out;
}
/** 一次 run 属于哪条需求：run 自己记的 > session 登记表 > 用例出处（老 run 的退路）*/
export function demandOfRun(SKILL, res, c) {
  if (res?.demand?.id) return res.demand.id;
  if (typeof res?.demand === 'string') return res.demand;
  try { const reg = JSON.parse(readFileSync(join(SKILL, 'sessions.json'), 'utf8')); const d = reg[res?.session]?.demand?.id; if (d) return d; } catch {}
  return c?.origin?.id || c?.demand?.id || null;
}
