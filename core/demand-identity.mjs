// demand-identity — 需求身份识别：默认「一个 worktree（按平台）= 一个需求」，并支持外部知识/API 扩展。
//
// 为什么做这一层：
//   1. 断点续接无感：用户几天后回到同一个 worktree 开新会话，不需要记住需求号，acceptkit 直接反查当前活跃需求。
//   2. 防分裂强闸：同一个 worktree（或外部系统认定的同一需求）历史上已有需求时，plan new 默认拒建，
//      必须经 owner 强确认（取代旧单或明确并行），防止静默分裂出僵尸需求。
//   3. 开放扩展口：开源内核只内置 git worktree + 显式 --ref；外部需求系统 / 知识库 / HTTP API 可通过
//      pack.resolveDemand、配置 demandIdentity.command 或 demandIdentity.webhook 接入，统一走同一道闸。

import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { loadDemands, allPlans, demandStatus, isDemandActive } from './demand-registry.mjs';
import { loadRounds } from './rounds.mjs';

const DEFAULT_TIMEOUT_MS = 5000;

// 沿 realpath 向上找最近的 .git（目录或 linked worktree/submodule 的 .git 文件），
// 与 `git -C abs rev-parse --show-toplevel` 等价但零子进程开销，避免高频调用阻塞事件循环。
function findGitWorktreeRoot(abs) {
  let real;
  try { real = realpathSync(abs); } catch { real = abs; }
  let cur = real;
  try { if (statSync(real).isFile()) cur = dirname(real); } catch { /* 退回原路径 */ }
  // 若路径本身落在 .git/ 内部，与 git rev-parse --show-toplevel 一致返回 null
  for (let p = cur; ; p = dirname(p)) {
    if (basename(p) === '.git') return null;
    const parent = dirname(p);
    if (parent === p) break;
  }
  for (let p = cur; ; p = dirname(p)) {
    if (existsSync(join(p, '.git'))) return p;
    const parent = dirname(p);
    if (parent === p) return null;
  }
}

/** 把路径归一化为稳定的 worktree 根目录（git 仓取 worktree 根 + realpath；非 git 目录取 realpath/resolve） */
export function normalizeWorktreePath(dir) {
  if (!dir) return null;
  const abs = resolve(String(dir));
  if (existsSync(abs)) {
    const top = findGitWorktreeRoot(abs);
    if (top) return top;
    try { return realpathSync(abs); } catch { return abs; }
  }
  return abs;
}

/** 仅当 dir 位于某个 git worktree 内时返回其规范根路径；否则返回 null（用于从 cwd 自动定位，避免把普通根目录误当 worktree） */
export function gitWorktreeRoot(dir) {
  if (!dir) return null;
  const abs = resolve(String(dir));
  if (!existsSync(abs)) return null;
  return findGitWorktreeRoot(abs);
}

/** 收集一条需求绑定的 worktree 集合：demands.json 显式绑定 + plan.code.repos + rounds.repos。
 *  多仓需求里若既有改动仓又有零改动基座仓，changedOnly=true 时优先返回有改动的仓（避免两个特性共用干净基座仓误撞）。 */
export function demandWorktrees(root, did, { demand = null, plan = null, rounds = undefined, changedOnly = false } = {}) {
  const explicit = (demand?.worktrees || []).map(normalizeWorktreePath).filter(Boolean);
  const planRepos = (plan?.code?.repos || []).filter(r => r?.path);
  let repoPaths = planRepos;
  if (changedOnly && planRepos.length > 1 && planRepos.some(r => Number(r.files) > 0)) {
    repoPaths = planRepos.filter(r => Number(r.files) > 0);
  }
  const fromPlan = repoPaths.map(r => normalizeWorktreePath(r.path)).filter(Boolean);
  const rf = rounds !== undefined ? rounds : loadRounds(root, did);
  let fromRounds = [];
  if (!fromPlan.length && rf) {
    const repoList = (rf.repos || []).filter(r => r?.path);
    if (repoList.length) {
      fromRounds = repoList.map(r => normalizeWorktreePath(r.path)).filter(Boolean);
    } else if (Array.isArray(rf.rounds) && rf.rounds.length) {
      // 兼容老轮次记录：rf.repos 为空时回退取最新一轮 code 里的仓路径
      const lastCode = rf.rounds[rf.rounds.length - 1]?.code || {};
      fromRounds = Object.values(lastCode).filter(r => r?.path).map(r => normalizeWorktreePath(r.path)).filter(Boolean);
    }
  }
  return [...new Set([...explicit, ...fromPlan, ...fromRounds])];
}

/** 归一化外部解析器返回的结果 → { matches: [{ id, why, confidence }], refs: string[] } */
function normalizeExternalResult(raw, sourceLabel) {
  const out = { matches: [], refs: [] };
  if (!raw || typeof raw !== 'object') return out;
  if (Array.isArray(raw.refs)) {
    for (const r of raw.refs) if (typeof r === 'string' && r.trim()) out.refs.push(r.trim());
  } else if (typeof raw.ref === 'string' && raw.ref.trim()) {
    out.refs.push(raw.ref.trim());
  }
  const pushMatch = m => {
    if (!m) return;
    if (typeof m === 'string' && m.trim()) {
      out.matches.push({ id: m.trim(), why: `${sourceLabel} 判定为同一需求`, confidence: 'high' });
      return;
    }
    if (typeof m === 'object' && typeof (m.id || m.demand || m.sameAs) === 'string') {
      const id = String(m.id || m.demand || m.sameAs).trim();
      if (!id) return;
      out.matches.push({
        id,
        why: String(m.why || m.reason || raw.why || `${sourceLabel} 判定为同一需求`).trim(),
        confidence: String(m.confidence || raw.confidence || 'high'),
      });
    }
  };
  if (raw.sameAs) pushMatch({ id: raw.sameAs, why: raw.why, confidence: raw.confidence });
  if (Array.isArray(raw.matches)) for (const m of raw.matches) pushMatch(m);
  return out;
}

/** 调用外部需求识别器（pack.resolveDemand / 配置 command / 配置 webhook），任一故障只记 warning 不锁死流程 */
export async function resolveExternalIdentity(ctx, { pack = null, cfg = null, userCfg = null, helpers = null } = {}) {
  const matches = [];
  const refs = [];
  const warnings = [];
  const idCfg = { ...(userCfg?.demandIdentity || {}), ...(cfg?.demandIdentity || {}) };
  const timeoutMs = Number(idCfg.timeoutMs) > 0 ? Number(idCfg.timeoutMs) : DEFAULT_TIMEOUT_MS;

  // 1. 项目扩展钩子：pack.mjs 的 resolveDemand(ctx, helpers)
  if (typeof pack?.resolveDemand === 'function') {
    try {
      const res = await pack.resolveDemand(ctx, helpers || {});
      const norm = normalizeExternalResult(res, 'pack.resolveDemand');
      matches.push(...norm.matches);
      refs.push(...norm.refs);
    } catch (e) {
      warnings.push(`pack.resolveDemand 失败（已回退内置规则）：${e?.message || e}`);
    }
  }

  // 2. 外部命令：stdin 传入 ctx JSON，stdout 返回识别 JSON
  if (idCfg.command) {
    try {
      const cmdStr = String(idCfg.command).trim();
      const r = spawnSync(cmdStr, {
        shell: true,
        input: JSON.stringify(ctx),
        encoding: 'utf8',
        timeout: timeoutMs,
      });
      if (r.error) throw r.error;
      if (r.status !== 0) throw new Error(`退出码 ${r.status}${(r.stderr || '').trim() ? `：${r.stderr.trim().slice(0, 120)}` : ''}`);
      const text = (r.stdout || '').trim();
      if (text) {
        const parsed = JSON.parse(text);
        const norm = normalizeExternalResult(parsed, '外部命令');
        matches.push(...norm.matches);
        refs.push(...norm.refs);
      }
    } catch (e) {
      warnings.push(`demandIdentity.command 失败（已回退内置规则）：${e?.message || e}`);
    }
  }

  // 3. 外部 HTTP API：POST JSON ctx，返回识别 JSON
  if (idCfg.webhook) {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const headers = { 'content-type': 'application/json', ...(idCfg.headers || {}) };
        const res = await fetch(String(idCfg.webhook), {
          method: 'POST',
          headers,
          body: JSON.stringify(ctx),
          signal: ac.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = (await res.text()).trim();
        if (text) {
          const parsed = JSON.parse(text);
          const norm = normalizeExternalResult(parsed, '外部 API');
          matches.push(...norm.matches);
          refs.push(...norm.refs);
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      warnings.push(`demandIdentity.webhook 失败（已回退内置规则）：${e?.message || e}`);
    }
  }

  return { matches, refs: [...new Set(refs)], warnings };
}

/**
 * 综合内置规则（worktree + refs）与外部识别器，返回匹配到的已有需求清单。
 *
 * @param {string} root 项目目录
 * @param {object} input { cwd?, repos?: [{name, path, files?, branch?}], worktrees?: string[], platform?, title?, refs?: string[], excludeDemand? }
 * @param {object} opts { pack?, cfg?, userCfg?, helpers?, useExternal?: boolean }
 */
export async function matchDemands(root, input = {}, opts = {}) {
  const demandsMap = loadDemands(root);
  const plans = allPlans(root);
  const planById = new Map(plans.map(p => [p.demand, p]));
  const allIds = [...new Set([...demandsMap.keys(), ...planById.keys()])];

  // 构造本次输入的候选 worktree 列表
  const inputRepos = (input.repos || []).filter(r => r?.path);
  let effectiveRepos = inputRepos;
  if (inputRepos.length > 1 && inputRepos.some(r => Number(r.files) > 0)) {
    effectiveRepos = inputRepos.filter(r => Number(r.files) > 0);
  }
  const inputWorktrees = [...new Set([
    ...(input.worktrees || []).map(normalizeWorktreePath).filter(Boolean),
    ...effectiveRepos.map(r => normalizeWorktreePath(r.path)).filter(Boolean),
    ...(input.useCwdWorktree !== false && !inputRepos.length && !(input.worktrees || []).length && input.cwd
      ? [gitWorktreeRoot(input.cwd)].filter(Boolean) : []),
  ])];
  const allInputWorktrees = [...new Set([
    ...inputWorktrees,
    ...inputRepos.map(r => normalizeWorktreePath(r.path)).filter(Boolean),
  ])];

  const inputRefs = new Set((input.refs || []).map(x => String(x || '').trim()).filter(Boolean));
  const inputPlatform = input.platform ? String(input.platform).trim() : null;

  // 先建立已有需求的画像（供本地规则匹配，也原样传给外部识别器）
  const existing = [];
  const existingById = new Map();
  for (const id of allIds) {
    if (input.excludeDemand && id === input.excludeDemand) continue;
    const d = demandsMap.get(id) || { id, title: planById.get(id)?.title || id, status: 'active' };
    const p = planById.get(id) || null;
    const wts = demandWorktrees(root, id, { demand: d, plan: p, changedOnly: true });
    const allWts = demandWorktrees(root, id, { demand: d, plan: p, changedOnly: false });
    const item = {
      id,
      title: d.title || p?.title || id,
      status: demandStatus(d),
      active: isDemandActive(d),
      platform: p?.platform || null,
      worktrees: allWts,
      changedWorktrees: wts,
      refs: [...(d.refs || [])],
      superseded_by: d.superseded_by || null,
      created_at: d.created_at || p?.created_at || null,
    };
    existing.push(item);
    existingById.set(id, item);
  }

  // 外部知识/API 解析
  const ext = opts.useExternal === false
    ? { matches: [], refs: [], warnings: [] }
    : await resolveExternalIdentity({
        root,
        cwd: input.cwd || process.cwd(),
        repos: inputRepos.map(r => ({
          name: r.name || null,
          path: r.path,
          realpath: normalizeWorktreePath(r.path),
          branch: r.branch || null,
        })),
        worktrees: allInputWorktrees,
        platform: inputPlatform,
        title: input.title || '',
        refs: [...inputRefs],
        existing: existing.map(({ changedWorktrees: _, ...rest }) => rest),
      }, opts);

  for (const r of ext.refs) inputRefs.add(r);

  // 汇总命中（按 demand id 去重合并命中理由）
  const hitMap = new Map();
  const addHit = (item, via, why) => {
    if (!item) return;
    let cur = hitMap.get(item.id);
    if (!cur) {
      cur = {
        id: item.id,
        title: item.title,
        status: item.status,
        active: item.active,
        platform: item.platform,
        superseded_by: item.superseded_by,
        created_at: item.created_at,
        vias: [],
        reasons: [],
      };
      hitMap.set(item.id, cur);
    }
    if (!cur.vias.includes(via)) cur.vias.push(via);
    if (why && !cur.reasons.includes(why)) cur.reasons.push(why);
  };

  // 规则 1：内置 worktree 匹配（同平台或未指定平台）
  if (inputWorktrees.length || allInputWorktrees.length) {
    const wtSet = new Set(inputWorktrees);
    const fullKey = allInputWorktrees.length ? [...allInputWorktrees].sort().join('|') : '';
    for (const item of existing) {
      if (inputPlatform && item.platform && inputPlatform !== item.platform) continue;
      const overlap = item.changedWorktrees.filter(w => wtSet.has(w));
      const exactSetMatch = fullKey && item.worktrees.length && [...item.worktrees].sort().join('|') === fullKey;
      if (overlap.length) {
        addHit(item, 'worktree', `同 worktree：${overlap.join('、')}`);
      } else if (exactSetMatch) {
        addHit(item, 'worktree', `同 worktree 集合：${item.worktrees.join('、')}`);
      }
    }
  }

  // 规则 2：外部标识 refs 精确匹配（包含命令行 --ref 与外部 API 返回的 refs）
  if (inputRefs.size) {
    for (const item of existing) {
      if (inputPlatform && item.platform && inputPlatform !== item.platform) continue;
      const common = item.refs.filter(r => inputRefs.has(r));
      if (common.length) addHit(item, 'ref', `同外部标识：${common.join('、')}`);
    }
  }

  // 规则 3：外部知识/API 显式判定 sameAs / matches
  for (const m of ext.matches) {
    const item = existingById.get(m.id);
    if (item) addHit(item, 'external', m.why);
  }

  // 排序：active 优先，其次创建时间从新到旧
  const matches = [...hitMap.values()].sort((a, b) =>
    Number(b.active) - Number(a.active)
    || String(b.created_at || '').localeCompare(String(a.created_at || ''))
    || a.id.localeCompare(b.id, undefined, { numeric: true }));

  return {
    worktrees: allInputWorktrees,
    refs: [...inputRefs],
    matches,
    activeMatches: matches.filter(m => m.active),
    historicalMatches: matches.filter(m => !m.active),
    warnings: ext.warnings,
  };
}

/** 断点无感定位：不传需求号时，从当前工作目录（git worktree）+ 外部解析器定位唯一活跃需求 */
export async function locateDemandForCwd(root, opts = {}) {
  return matchDemands(root, {
    cwd: opts.cwd || process.cwd(),
    repos: opts.repos || [],
    worktrees: opts.worktrees || [],
    refs: opts.refs || [],
    platform: opts.platform || null,
    title: opts.title || '',
  }, opts);
}

/** 比较同一 worktree/外部标识下两条活跃需求的新旧（严格全序，保证恰好一条是接替者、一条是被接替者，绝不互相对账死循环） */
export function comparePeerRank(a, b) {
  if (Boolean(a.approved) !== Boolean(b.approved)) return Number(Boolean(a.approved)) - Number(Boolean(b.approved));
  const ta = String(a.created_at || ''), tb = String(b.created_at || '');
  if (ta !== tb) return ta.localeCompare(tb);
  return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
}

/** 预计算活跃需求的 worktree / ref 索引，将批量 worktreePeersOf 查询从 O(N²) 降到 O(N) 磁盘读 */
export function buildPeerIndex(root, { demandsMap = null, plans = null } = {}) {
  const dm = demandsMap || loadDemands(root);
  const ps = plans || allPlans(root);
  const pById = new Map(ps.map(p => [p.demand, p]));
  const byId = new Map();
  const activeEntries = [];
  for (const id of new Set([...dm.keys(), ...pById.keys()])) {
    const d = dm.get(id) || { id, title: pById.get(id)?.title || id, status: 'active' };
    const p = pById.get(id) || null;
    const active = isDemandActive(d);
    const rf = loadRounds(root, id);
    const wts = demandWorktrees(root, id, { demand: d, plan: p, rounds: rf, changedOnly: true });
    const fullKey = demandWorktrees(root, id, { demand: d, plan: p, rounds: rf, changedOnly: false }).sort().join('|');
    const entry = {
      id,
      d,
      p,
      active,
      parallel: new Set(d.parallel_peers || []),
      rank: { id, approved: !!p?.approved_at, created_at: d.created_at || p?.created_at || '' },
      wts,
      wtSet: new Set(wts),
      fullKey,
      refs: d.refs || [],
      refSet: new Set(d.refs || []),
    };
    byId.set(id, entry);
    if (active) activeEntries.push(entry);
  }
  return { byId, activeEntries };
}

/** 同步检查：找出与某条需求共享同一 worktree 或外部 ref 的其他活跃需求（供 next 自动对账与看板引路，不阻塞渲染） */
export function worktreePeersOf(root, did, { demandsMap = null, plans = null, peerIndex = null } = {}) {
  const idx = peerIndex || buildPeerIndex(root, { demandsMap, plans });
  const self = idx.byId.get(did);
  if (!self || (!self.wtSet.size && !self.refSet.size)) return [];

  const peers = [];
  for (const other of idx.activeEntries) {
    if (other.id === did) continue;
    if (self.parallel.has(other.id) || other.parallel.has(did)) continue;
    if (self.p?.platform && other.p?.platform && self.p.platform !== other.p.platform) continue;
    const wtHit = other.wts.filter(w => self.wtSet.has(w));
    const refHit = other.refs.filter(r => self.refSet.has(r));
    if (wtHit.length || (self.fullKey && other.fullKey === self.fullKey) || refHit.length) {
      peers.push({
        id: other.id,
        title: other.d.title || other.p?.title || other.id,
        approved: !!other.p?.approved_at,
        created_at: other.d.created_at || other.p?.created_at || null,
        relation: comparePeerRank(other.rank, self.rank) > 0 ? 'newer' : 'older',
        reasons: [
          ...(wtHit.length ? [`同 worktree`] : self.fullKey && other.fullKey === self.fullKey ? ['同 worktree 集合'] : []),
          ...(refHit.length ? [`同外部标识 ${refHit.join('、')}`] : []),
        ],
      });
    }
  }
  return peers.sort((a, b) => comparePeerRank(b, a));
}
