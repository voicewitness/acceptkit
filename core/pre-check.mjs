// 前提与环境核对：用例的 preconditions、被测物标识（provenance.json 的 pins）、
// 项目级基线环境不变式（acceptkit.project.json 的 env.baseline）、残留覆盖文件（env.override_files / smoke.<p>.env.override_files）、
// 以及本支生效的配置集（configsets） —— 记 pass / fail 之前都要在本运行里核过、留原始证据。
// 没核过就判 = 拿当前设备上碰巧是什么状态去判：
//   - 跨会话污染：另一会话或另一运行在这台设备上改过配置/清过基线开关（如写空墓碑），本会话直接跑用例就会拿脏状态出结论。
//   - 覆盖规则：若当前用例/分支生效的配置集显式声明了同 key（或命中基线的 overridden_by），对应基线项自动让位；
//     切回普通用例时，基线项立刻重新生效，确保不会带着上一条用例的负向/离线状态往下跑。
//
// 核对有时效：超过 PRE_TTL_MIN 分钟、换了设备、设备重新占用过（claimed_at 晚于核对），
// 或设备操作台账（~/.config/acceptkit/device-ops.jsonl）里出现其他会话/运行对该设备的变更操作，都会立刻标 stale 要求重核。
// 角色是 precondition 的断言（前置检查本身）不受这道闸。
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { ITEM_KINDS, loadConfigSets, effectiveConfig, expectConfigChain, caseConfigBranches } from './configsets.mjs';

export const PRE_TTL_MIN = 90;

export const preconditionsOf = c => [].concat(c?.preconditions || []).map(p => (typeof p === 'string' ? { text: p } : p || {}));
export function pinsOf(dir) {
  try { return JSON.parse(readFileSync(join(dir, 'evidence', 'provenance.json'), 'utf8')).pins || {}; } catch { return {}; }
}
const deviceOf = r => (r.device && typeof r.device === 'object' ? (r.device.key || r.device.udid || r.device.address || null) : r.device || null);
const deviceIdsOf = r => {
  if (!r?.device) return [];
  if (typeof r.device === 'string') return [r.device];
  return [...new Set([r.device.key, r.device.udid, r.device.address, r.device.name].filter(Boolean).map(String))];
};
const howOf = p => (p.op_id ? `用操作 ${p.op_id} 做到、再读回确认` : p.manual ? `人工确认（${String(p.manual.why || '').slice(0, 80)}）` : '读回确认');

function projectRootOfRunDir(dir) {
  return resolve(dir, '..', '..');
}
function loadProjectCfg(dir, given) {
  if (given !== undefined) return given || {};
  try { return JSON.parse(readFileSync(join(projectRootOfRunDir(dir), 'acceptkit.project.json'), 'utf8')); } catch { return {}; }
}
function loadSets(dir, given) {
  if (given !== undefined) return given || {};
  return loadConfigSets(projectRootOfRunDir(dir));
}
function runPlatformOf(c, r) {
  if (r?.device?.platform) return r.device.platform;
  if (r?.platform && r.platform !== 'both') return r.platform;
  const p = String(c?.platform || '').toLowerCase();
  if (['android', 'ios', 'web', 'harmony'].includes(p)) return p;
  return null;
}
function caseHostsOf(c, plat) {
  if (!c?.host) return [];
  if (typeof c.host === 'string') return [c.host];
  if (typeof c.host === 'object') return plat && c.host[plat] ? [c.host[plat]] : Object.values(c.host).filter(Boolean);
  return [];
}

/** 适用于本运行（平台 / 宿主匹配）的项目级基线环境不变式 */
export function baselineItemsOf(cfg, c, r) {
  if (!cfg || (c?.kind || '') === 'smoke') return [];
  const plat = runPlatformOf(c, r);
  const hosts = caseHostsOf(c, plat);
  const raw = [
    ...(Array.isArray(cfg.env?.baseline) ? cfg.env.baseline : []),
    ...(plat && Array.isArray(cfg.env?.[plat]?.baseline) ? cfg.env[plat].baseline : []),
  ];
  const seen = new Set();
  const out = [];
  for (const b of raw) {
    if (!b || !b.id || seen.has(b.id)) continue;
    if (b.platform) {
      const ps = [].concat(b.platform).map(String);
      if (plat && !ps.includes(plat)) continue;
      if (!plat && c?.platform && c.platform !== 'both' && !ps.includes(String(c.platform))) continue;
    }
    if (b.host) {
      const hs = [].concat(b.host).map(String);
      if (hosts.length && !hosts.some(h => hs.includes(h))) continue;
    }
    seen.add(b.id);
    out.push(b);
  }
  return out;
}

/** 本平台声明的残留覆盖文件路径（env.override_files 与 smoke.<plat>.env.override_files 合并去重） */
export function overrideFilesOf(cfg, plat) {
  if (!cfg || !plat || !['android', 'ios'].includes(plat)) return [];
  const list = [
    ...(Array.isArray(cfg.env?.override_files?.[plat]) ? cfg.env.override_files[plat] : []),
    ...(Array.isArray(cfg.env?.[plat]?.override_files) ? cfg.env[plat].override_files : []),
    ...(Array.isArray(cfg.smoke?.[plat]?.env?.override_files) ? cfg.smoke[plat].env.override_files : []),
  ];
  return [...new Set(list.map(s => String(s || '').trim()).filter(Boolean))];
}

// ---------------- 跨会话 / 跨运行设备污染检测 ----------------
const READONLY_ADB_RE = /^shell\s+(getprop|ls\b|cat\b|head\b|tail\b|stat\b|dumpsys\b|logcat\s+-d|pm\s+(path|list|dump)\b|pidof\b|ps\b|id\b|md5sum\b|sha256sum\b|wc\b)/;
const MUTATING_ADB_RE = /(^(install|install-multiple|uninstall|push|reboot)\b|\bpm\s+(clear|uninstall|install|disable|enable|grant|revoke)\b|\bam\s+(force-stop|kill|start|broadcast)\b|\b(rm|mv|cp|chmod|chown|mkdir|rmdir|tee|sqlite3?|settings\s+put|setprop)\b|[>]{1,2}\s*\/)/;

function isMutatingDeviceOp(op, { sameSession, sameProject, sameRun }) {
  const args = String(op?.args || '').trim();
  if (!args) return false;
  if (args === '(占上)') return !sameRun && (!sameSession || !sameProject);
  if (MUTATING_ADB_RE.test(args)) return true;
  if (READONLY_ADB_RE.test(args)) return false;
  // 其他未明确为只读的跨会话/跨运行命令，保守按可能改动设备状态处理
  return !sameSession || !sameProject;
}

/** 读取本机设备操作台账（~/.config/acceptkit/device-ops.jsonl） */
// 看板一个面板里每个运行都要查一次污染，每次整份重读台账（12-10 实测一个面板 8s）：文件没变（大小 + 修改时间）就复用上次解析的结果
const opsMemo = new Map();   // file → { sig, out }
export function readDeviceOps(file = join(homedir(), '.config', 'acceptkit', 'device-ops.jsonl')) {
  if (!existsSync(file)) return [];
  let sig = '';
  try { const st = statSync(file); sig = `${st.size}:${st.mtimeMs}`; } catch { /* 读不到就按没缓存走 */ }
  const hit = opsMemo.get(file);
  if (sig && hit?.sig === sig) return hit.out;
  const out = [];
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch { /* 跳过损坏行 */ }
    }
  } catch { /* ignore */ }
  if (sig) opsMemo.set(file, { sig, out });
  return out;
}

/**
 * 查同设备上的外部改动操作（跨会话 / 跨项目 / 其他运行的变更操作）。
 * 用于：(1) 使早于污染时间的 r.pre 核对记录立刻失效；(2) 在 pre / device acquire 上直接点名是谁什么时候动过这台设备。
 */
export function deviceContamination(r, { runId = null, projectName = null, session = null, deviceOps = null, sinceMs = 0, lookbackMs = 24 * 3600e3, now = Date.now() } = {}) {
  const ids = new Set(deviceIdsOf(r));
  if (!ids.size) return [];
  const ops = Array.isArray(deviceOps) ? deviceOps : readDeviceOps();
  const curRun = runId || r?.run || null;
  const curSess = session ?? (process.env.CLAUDE_SESSION_ID || process.env.CODEX_THREAD_ID || process.env.ACCEPTKIT_SESSION || null);
  const minAt = sinceMs || Math.max(0, now - lookbackMs);
  const hits = [];
  for (const op of ops) {
    if (!op) continue;
    const at = Date.parse(op.at || '') || 0;
    if (!at || at < minAt || at > now + 60_000) continue;
    const devMatch = (op.device && ids.has(String(op.device))) || (op.address && ids.has(String(op.address)));
    if (!devMatch) continue;
    const sameRun = Boolean(curRun && op.run && String(op.run) === String(curRun));
    if (sameRun) continue;
    const sameSession = Boolean(curSess && op.session && String(op.session) === String(curSess));
    const sameProject = Boolean(projectName && op.project && String(op.project) === String(projectName));
    if (!isMutatingDeviceOp(op, { sameSession, sameProject, sameRun })) continue;
    hits.push({
      at: op.at,
      at_ms: at,
      session: op.session || null,
      project: op.project || null,
      run: op.run || null,
      args: String(op.args || '').slice(0, 140),
      cross_session: !sameSession,
      cross_project: !sameProject,
    });
  }
  return hits;
}

export function formatContamination(hit) {
  if (!hit) return '';
  const who = [
    hit.cross_project && hit.project ? `项目 ${hit.project}` : null,
    hit.run ? `运行 ${hit.run}` : null,
    hit.cross_session && hit.session ? `会话 ${String(hit.session).slice(0, 12)}` : (!hit.run ? '其他会话' : null),
  ].filter(Boolean).join(' / ') || '其他操作';
  return `${String(hit.at || '').slice(11, 19) || hit.at} ${who} 执行过 ${hit.args}`;
}

// ---------------- 分支感知的生效配置选择 ----------------
const DONE_STATUS = new Set(['pass', 'fail', 'na']);

/**
 * 解析本运行当前应核对的配置分支：
 * - 指定 expectId（record / observe 闸）：精确取该断言所在节点链的生效配置集。
 * - 未指定（next / pre）：若用例是多臂（不同节点挂了不同 config），优先挑与 r.pre 已核对项（或 currentEnv）最贴合的待测分支，
 *   避免同时要求互斥的两套配置值。
 */
export function activeConfigBranch(r, c, { cfgSets = {}, expectId = null, currentEnv = null } = {}) {
  if (expectId) {
    const configIds = expectConfigChain(c, expectId);
    const eff = effectiveConfig(cfgSets, [configIds]);
    return { configIds, items: eff.items, multiArm: caseConfigBranches(c).length > 1, branches: caseConfigBranches(c) };
  }
  const branches = caseConfigBranches(c);
  if (branches.length <= 1) {
    const configIds = branches[0]?.configIds || [...new Set([].concat(c?.config || []))];
    const eff = effectiveConfig(cfgSets, [configIds]);
    return { configIds, items: eff.items, multiArm: false, branches };
  }
  const res = r?.results || {};
  const todoBranches = branches.filter(b => b.expects.some(e => e.role !== 'precondition' && !DONE_STATUS.has(res[e.id]?.status || 'todo')));
  const pool = todoBranches.length ? todoBranches : branches;
  const got = r?.pre || {};
  const score = b => {
    const eff = effectiveConfig(cfgSets, [b.configIds]);
    let s = 0;
    for (const it of eff.items) {
      const rec = got[`cfg:${it.set}:${it.key}`];
      if (rec?.ok) s += 100;
      if (currentEnv) {
        const curVal = it.kind === 'env' ? currentEnv.env_items?.[it.key] : currentEnv.mock_items?.[it.key];
        if (curVal !== undefined && String(curVal) === String(it.value)) s += 10;
      }
    }
    return s;
  };
  let best = pool[0], bestScore = score(pool[0]);
  for (const b of pool.slice(1)) {
    const sc = score(b);
    if (sc > bestScore) { best = b; bestScore = sc; }
  }
  const eff = effectiveConfig(cfgSets, [best.configIds]);
  return { configIds: best.configIds, items: eff.items, multiArm: true, branches, activeBranch: best };
}

// ---------------- 证据匹配工具 ----------------
const escRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ABSENT_RE = /No such file|not found|does not exist|absent|不存在|无残留|0\s+files/i;

/** 在诊断输出里匹配 key=value / "key": value / "key": "value" / key: value */
export function matchesKeyValue(text, key, value) {
  const s = String(text || ''), k = String(key || '').trim(), v = String(value ?? '').trim();
  if (!k) return false;
  if (!v) return s.includes(k);
  const ke = escRe(k), ve = escRe(v);
  const patterns = [
    new RegExp(`["']?${ke}["']?\\s*[:=]\\s*["']?${ve}["']?(?![\\w-])`),
    new RegExp(`${ke}\\s*=\\s*${ve}(?![\\w-])`),
  ];
  return patterns.some(re => re.test(s));
}

function matchItemInText(text, dueItem) {
  const s = String(text || '');
  if (dueItem.match) {
    try {
      const m = new RegExp(dueItem.match).exec(s);
      return m ? { ok: true, quote: m[0].slice(0, 300) } : { ok: false };
    } catch { return { ok: false }; }
  }
  if (dueItem.expect) {
    return s.includes(dueItem.expect) ? { ok: true, quote: dueItem.expect.slice(0, 300) } : { ok: false };
  }
  if (dueItem.kind === 'pin') {
    const v = String(dueItem.value || '');
    return v && s.includes(v) ? { ok: true, quote: v.slice(0, 300) } : { ok: false };
  }
  if (dueItem.kind === 'cfg') {
    if (matchesKeyValue(s, dueItem.config_key, dueItem.value)) {
      const ke = escRe(dueItem.config_key), ve = escRe(dueItem.value);
      const m = new RegExp(`["']?${ke}["']?\\s*[:=]\\s*["']?${ve}["']?`).exec(s);
      return { ok: true, quote: (m ? m[0] : `${dueItem.config_key}=${dueItem.value}`).slice(0, 300) };
    }
    return { ok: false };
  }
  if (dueItem.kind === 'override') {
    const p = String(dueItem.path || ''), base = basename(p);
    // 同行同时出现路径（或文件名）和不存在提示；或全文有路径且有不存在提示
    const lines = s.split('\n');
    const hitLine = lines.find(l => (l.includes(p) || (base && l.includes(base))) && ABSENT_RE.test(l));
    if (hitLine) return { ok: true, quote: hitLine.trim().slice(0, 300) };
    return { ok: false };
  }
  return null; // 无机判规格，留待手工 --quote
}

// 本运行的阻塞项（台账在项目 state/blockers/<需求>.jsonl；运行目录 = <项目>/runs/<运行>）
function runBlockers(dir, r) {
  const D = r.demand?.id || r.demand, run = r.run || dir.split(sep).pop();
  if (!D) return [];
  try { return readFileSync(join(dir, '..', '..', 'state', 'blockers', `${D}.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(b => b && b.run === run); } catch { return []; }
}

/**
 * 本运行还没核过（或已失效）的全部前提与环境项：
 *   item:<idx>      用例 preconditions
 *   pin:<name>      provenance.json 的 pins
 *   base:<id>       项目 env.baseline（被当前分支生效配置集同 key 或 overridden_by 覆盖的自动跳过）
 *   override:<path> 平台声明的残留覆盖文件（当前配置集显式声明 override_file 的跳过）
 *   cfg:<set>:<key> 当前分支生效的配置集项
 * 兼容旧签名：第四个参数传数字时视作 now。
 */
export function preDue(dir, r, c, opts = {}) {
  const o = typeof opts === 'number' ? { now: opts } : (opts || {});
  const now = o.now ?? Date.now();
  const cfg = loadProjectCfg(dir, o.cfg);
  const cfgSets = loadSets(dir, o.cfgSets);
  const got = r.pre || {}, dev = deviceOf(r), claimed = Date.parse(r.device?.claimed_at || '') || 0;
  const runId = r.run || dir.split(sep).pop();
  const projectName = basename(projectRootOfRunDir(dir));

  // 设备操作台账里的外部变更（跨会话/跨运行）：用于把早于污染点的核对记录标 stale
  const contam = o.includeContamination === false ? [] : deviceContamination(r, {
    runId, projectName, session: o.session, deviceOps: o.deviceOps, now,
  });
  const latestContamAfter = atMs => {
    let hit = null;
    for (const h of contam) if (h.at_ms > atMs && (!hit || h.at_ms > hit.at_ms)) hit = h;
    return hit;
  };
  const recentForeign = contam.filter(h => h.cross_session || h.cross_project || (claimed && h.at_ms > claimed)).slice(-3);

  // 本运行上已提给 owner、还没答的阻塞：前提不成立的原因多半就在这里等他。
  // 这时「不成立」不按 90 分钟过期；改成 owner 答了这个运行上的阻塞、设备重新占用、或设备发生外部变更时才过期。
  const blk = runBlockers(dir, r), waitingOwner = blk.some(b => b.reported && !b.answer && !b.resolved);
  const lastAnswer = Math.max(0, ...blk.map(b => Date.parse(b.answered_at || '') || 0));
  const evalState = x => {
    if (!x) return { why: 'never', contaminated_by: recentForeign.at(-1) || null };
    const at = Date.parse(x.at) || 0;
    const hit = latestContamAfter(at);
    if (hit) return { why: 'stale', contaminated_by: hit };
    if ((dev && x.device && x.device !== dev) || (claimed && at < claimed)) return { why: 'stale', contaminated_by: null };
    if (!x.ok && lastAnswer > at) return { why: 'stale', contaminated_by: null };
    if (!x.ok && waitingOwner) return { why: 'failed', contaminated_by: null };
    if (now - at > PRE_TTL_MIN * 60000) return { why: 'stale', contaminated_by: null };
    return x.ok ? null : { why: 'failed', contaminated_by: null };
  };

  const out = [];
  const pushItem = (entry) => {
    const st = evalState(got[entry.key]);
    if (!st) return;
    out.push({
      ...entry,
      why: st.why,
      actual: got[entry.key]?.actual,
      ...(st.contaminated_by ? { contaminated_by: st.contaminated_by } : {}),
    });
  };

  // 1. 用例 preconditions
  preconditionsOf(c).forEach((p, i) => {
    pushItem({
      key: `item:${i}`, kind: 'item',
      text: String(p.text || ''), how: howOf(p),
      ...(p.expect ? { expect: String(p.expect) } : {}),
      ...(p.match ? { match: String(p.match) } : {}),
      ...(p.check ? { check: p.check } : {}),
    });
  });

  // 2. 被测物标识 provenance.json pins
  for (const [k, v] of Object.entries(pinsOf(dir))) {
    pushItem({
      key: `pin:${k}`, kind: 'pin',
      text: `设备上实际是被测的那一份：${k} = ${v}`,
      how: `读回设备上的 ${k}，证据里要出现 ${v}`,
      value: String(v),
    });
  }

  // 解析当前分支生效的配置集（用于基线覆盖判断 + cfg:* 检查）
  const branch = activeConfigBranch(r, c, { cfgSets, expectId: o.expectId || null, currentEnv: o.currentEnv || null });
  const activeCfgKeys = new Set(branch.items.map(it => it.key));
  const activeCfgIds = new Set(branch.configIds);
  const declaredOverrideFiles = new Set(branch.items.map(it => it.override_file).filter(Boolean));

  // 3. 项目级基线环境不变式（env.baseline）：被生效配置集覆盖同 key 或 overridden_by 的自动让位
  for (const b of baselineItemsOf(cfg, c, r)) {
    if (b.key && activeCfgKeys.has(b.key)) continue;
    const ovBy = [].concat(b.overridden_by || []).filter(Boolean);
    if (ovBy.some(id => activeCfgIds.has(id))) continue;
    pushItem({
      key: `base:${b.id}`, kind: 'base',
      text: `基线环境 [${b.id}]：${b.text}`,
      how: b.op_id ? `用操作 ${b.op_id} 读回确认` : b.expect ? `读回确认，证据里要出现 ${b.expect}` : b.match ? `读回确认，证据需匹配 /${b.match}/` : '读回确认基线环境完整',
      ...(b.key ? { config_key: b.key } : {}),
      ...(b.expect ? { expect: String(b.expect) } : {}),
      ...(b.match ? { match: String(b.match) } : {}),
      ...(b.check ? { check: b.check } : {}),
    });
  }

  // 4. 平台残留覆盖文件（env.override_files / smoke.<p>.env.override_files）
  const plat = runPlatformOf(c, r);
  if ((c?.kind || '') !== 'smoke') {
    for (const p of overrideFilesOf(cfg, plat)) {
      if (declaredOverrideFiles.has(p)) continue;
      pushItem({
        key: `override:${p}`, kind: 'override', path: p,
        text: `设备上无残留覆盖文件：${p}`,
        how: `确认 ${p} 不存在（可用 acceptkit pre ${runId} --check 自动检查）；有残留先清理再测`,
      });
    }
  }

  // 5. 当前分支生效的配置集项（cfg:<setId>:<key>）
  for (const it of branch.items) {
    pushItem({
      key: `cfg:${it.set}:${it.key}`, kind: 'cfg',
      set: it.set, config_key: it.key, value: String(it.value ?? ''),
      item_kind: it.kind,
      text: `生效配置 [${it.set}] ${it.key} = ${it.value}（${ITEM_KINDS[it.kind] || it.kind}）`,
      how: `${it.apply ? `用操作 ${it.apply} 施加并` : ''}读回确认 ${it.key} = ${it.value}`,
      ...(it.match ? { match: String(it.match) } : {}),
      ...(it.check ? { check: it.check } : {}),
    });
  }

  return out;
}

/** 解析命令行参数到规范 key（支持 --item / --pin / --base / --cfg / --override） */
export function resolvePreKey(dir, r, c, opt, extra = {}) {
  if (opt.item !== undefined) return `item:${opt.item}`;
  if (opt.pin !== undefined) return `pin:${opt.pin}`;
  if (opt.base !== undefined) return `base:${opt.base}`;
  if (opt.override !== undefined) return `override:${opt.override}`;
  if (opt.cfg !== undefined) {
    const raw = String(opt.cfg).trim();
    if (raw.includes(':')) return `cfg:${raw}`;
    // 允许简写 --cfg <key>（若在用例生效配置集里唯一）
    const cfgSets = loadSets(dir, extra.cfgSets);
    const matches = [];
    for (const b of caseConfigBranches(c)) {
      for (const it of effectiveConfig(cfgSets, [b.configIds]).items) {
        if (it.key === raw && !matches.some(x => x.set === it.set && x.key === it.key)) matches.push(it);
      }
    }
    if (matches.length === 1) return `cfg:${matches[0].set}:${matches[0].key}`;
    if (matches.length > 1) throw new Error(`配置项 ${raw} 出现在多个配置集里（${matches.map(x => `${x.set}:${x.key}`).join(' / ')}），请写完整 --cfg <配置集>:<项名>`);
    throw new Error(`用例生效的配置集里没有项 ${raw}`);
  }
  return null;
}

/** 核对通过一个配置/基线项时，作废 r.pre 里同 config_key 的互斥旧记录（例如从 arm A 切到 arm B） */
function invalidateConflicting(r, recordedKey, configKey) {
  if (!configKey || !r?.pre) return;
  for (const [k, v] of Object.entries(r.pre)) {
    if (k === recordedKey || !v?.ok) continue;
    if (v.config_key && v.config_key === configKey) delete r.pre[k];
    else if (k.startsWith('cfg:') && k.split(':').slice(2).join(':') === configKey) delete r.pre[k];
  }
}

/** 记一条核对结果。ok：证据文件在本运行目录里、原文片段确实在文件里（标识 / 配置 / 基线按各自规则核）。返回写进 r.pre 的那条 */
export function recordPre(dir, r, c, { key, evidence, quote, fail, actual, cfg, cfgSets, absentOk = false }) {
  const pres = preconditionsOf(c), pins = pinsOf(dir);
  const projectCfg = loadProjectCfg(dir, cfg);
  const sets = loadSets(dir, cfgSets);
  const m = /^(item|pin|base|override|cfg):(.+)$/.exec(String(key || ''));
  if (!m) throw new Error('写 --item <序号>、--pin <标识名>、--base <基线id>、--cfg <配置集:项名> 或 --override <路径>');

  let spec = null, configKey = null;
  if (m[1] === 'item') {
    const p = pres[Number(m[2])];
    if (!p) throw new Error(`用例没有第 ${m[2]} 条前提（共 ${pres.length} 条，从 0 数）`);
    spec = { kind: 'item', expect: p.expect, match: p.match };
  } else if (m[1] === 'pin') {
    if (pins[m[2]] === undefined) throw new Error(`运行的 provenance 里没有标识 ${m[2]}（有：${Object.keys(pins).join(' ') || '无'}）`);
    spec = { kind: 'pin', value: String(pins[m[2]]) };
  } else if (m[1] === 'base') {
    const b = baselineItemsOf(projectCfg, c, r).find(x => x.id === m[2]);
    if (!b) throw new Error(`项目配置里没有适用本运行的基线项 ${m[2]}`);
    spec = { kind: 'base', expect: b.expect, match: b.match };
    configKey = b.key || null;
  } else if (m[1] === 'override') {
    const plat = runPlatformOf(c, r);
    const list = overrideFilesOf(projectCfg, plat);
    if (list.length && !list.includes(m[2])) throw new Error(`项目配置里没有声明残留覆盖文件 ${m[2]}（已声明：${list.join(' / ')}）`);
    spec = { kind: 'override', path: m[2] };
  } else if (m[1] === 'cfg') {
    const idx = m[2].indexOf(':');
    if (idx < 1) throw new Error('cfg 键格式为 cfg:<配置集>:<项名>');
    const setId = m[2].slice(0, idx), itemKey = m[2].slice(idx + 1);
    const s = sets[setId];
    const it = s?.items?.find(x => x.key === itemKey);
    if (!it) throw new Error(`配置集 ${setId} 里没有项 ${itemKey}`);
    spec = { kind: 'cfg', set: setId, config_key: itemKey, value: String(it.value ?? ''), match: it.match };
    configKey = itemKey;
  }

  const at = new Date().toISOString(), device = deviceOf(r);
  if (fail) {
    if (String(actual || '').trim().length < 4) throw new Error('前提不成立要写 --actual "<设备上实际是什么>"');
    return ((r.pre ||= {})[key] = { ok: false, actual: String(actual), at, device, ...(configKey ? { config_key: configKey } : {}) });
  }
  const ev = String(evidence || '');
  if (!ev) throw new Error('核对要带 --evidence <本运行目录里的证据文件>（读回设备状态的原始输出）');
  const f = resolve(dir, ev);
  if (!f.startsWith(resolve(dir) + sep) || !existsSync(f) || !statSync(f).isFile()) throw new Error(`证据 ${ev} 不在本运行目录里`);
  const text = readFileSync(f, 'utf8');

  let matchedQuote = String(quote || '').trim();
  if (m[1] === 'pin') {
    const need = String(pins[m[2]]);
    if (!text.includes(need)) throw new Error(`证据 ${ev} 里没有 ${m[2]} = ${need}：设备上装的不是被测的那一份？先装对再核`);
    matchedQuote = need;
  } else if (m[1] === 'cfg') {
    if (matchedQuote) {
      if (!text.includes(matchedQuote)) throw new Error(`证据 ${ev} 里找不到「${matchedQuote.slice(0, 60)}」`);
    } else {
      const hit = matchItemInText(text, spec);
      if (!hit?.ok) throw new Error(`证据 ${ev} 里没有匹配配置 ${spec.config_key} = ${spec.value}（可补 --quote "<读到的原文>" 或先施加配置）`);
      matchedQuote = hit.quote;
    }
  } else if (m[1] === 'base') {
    if (matchedQuote) {
      if (!text.includes(matchedQuote)) throw new Error(`证据 ${ev} 里找不到「${matchedQuote.slice(0, 60)}」`);
    } else if (spec.expect || spec.match) {
      const hit = matchItemInText(text, spec);
      if (!hit?.ok) throw new Error(`证据 ${ev} 里不满足基线 ${m[2]} 的预期（${spec.expect || `/${spec.match}/`}）：基线环境可能被污染，先恢复再核`);
      matchedQuote = hit.quote;
    } else {
      throw new Error('核对基线要带 --quote "<证据里读到的原文片段>"：证明设备上确实满足基线');
    }
  } else if (m[1] === 'override') {
    if (matchedQuote) {
      if (!text.includes(matchedQuote)) throw new Error(`证据 ${ev} 里找不到「${matchedQuote.slice(0, 60)}」`);
    } else {
      const hit = matchItemInText(text, spec);
      if (!hit?.ok && !absentOk) throw new Error(`证据 ${ev} 里没看到 ${m[2]} 不存在的回执（No such file / not found）：若文件存在请先清理`);
      matchedQuote = hit?.quote || `absent: ${m[2]}`;
    }
  } else {
    if (!matchedQuote) {
      if (spec.expect || spec.match) {
        const hit = matchItemInText(text, spec);
        if (!hit?.ok) throw new Error(`证据 ${ev} 里不满足前提预期（${spec.expect || `/${spec.match}/`}）`);
        matchedQuote = hit.quote;
      } else {
        throw new Error('核对前提要带 --quote "<证据里读到的原文片段>"：证明设备上确实是这个状态');
      }
    } else if (!text.includes(matchedQuote)) {
      throw new Error(`证据 ${ev} 里找不到「${matchedQuote.slice(0, 60)}」`);
    }
  }

  invalidateConflicting(r, key, configKey);
  return ((r.pre ||= {})[key] = {
    ok: true, evidence: ev, quote: matchedQuote.slice(0, 300), at, device,
    ...(configKey ? { config_key: configKey } : {}),
  });
}

/**
 * 批量核对：用一份综合诊断证据文件一次性核完所有无机判缺口（pin / base / cfg / override / 带 expect|match 的 item）的待核项。
 * 不匹配的项不标通过，列进 unmatched 让执行者立刻看到哪里脏了/没生效。
 */
export function verifyPreEvidence(dir, r, c, { evidence, cfg, cfgSets, expectId = null, deviceOps, now = Date.now() }) {
  const ev = String(evidence || '');
  if (!ev) throw new Error('批量核对要带 --evidence <本运行目录里的证据文件>');
  const f = resolve(dir, ev);
  if (!f.startsWith(resolve(dir) + sep) || !existsSync(f) || !statSync(f).isFile()) throw new Error(`证据 ${ev} 不在本运行目录里`);
  const text = readFileSync(f, 'utf8');
  const due0 = preDue(dir, r, c, { now, cfg, cfgSets, expectId, deviceOps });
  const matched = [], unmatched = [], manual = [];
  for (const d of due0) {
    const res = matchItemInText(text, d);
    if (res === null) { manual.push({ key: d.key, text: d.text, how: d.how }); continue; }
    if (!res.ok) { unmatched.push({ key: d.key, text: d.text, expected: d.expect || (d.match ? `/${d.match}/` : d.value ? `${d.config_key || d.key}=${d.value}` : '不存在') }); continue; }
    const rec = recordPre(dir, r, c, { key: d.key, evidence: ev, quote: res.quote, cfg, cfgSets });
    matched.push({ key: d.key, quote: rec.quote });
  }
  const due = preDue(dir, r, c, { now, cfg, cfgSets, expectId, deviceOps });
  return { matched, unmatched, manual, due };
}

/** 记 pass / fail 前的闸：没核完返回一句能照着做的话，核完了返回 null */
export function preGate(dir, r, c, run, expectRole, opts = {}) {
  if (expectRole === 'precondition') return null;
  const due = preDue(dir, r, c, opts);
  if (!due.length) return null;
  const contamLines = [];
  const seenContam = new Set();
  for (const d of due) {
    if (!d.contaminated_by) continue;
    const line = formatContamination(d.contaminated_by);
    if (line && !seenContam.has(line)) { seenContam.add(line); contamLines.push(line); }
  }
  const whyText = d => d.why === 'never' ? '没核过'
    : d.why === 'failed' ? `核过、不成立：${String(d.actual || '').slice(0, 60)}`
    : d.contaminated_by ? `设备被外部操作改动过（${formatContamination(d.contaminated_by)}）`
    : `核过但已失效（超过 ${PRE_TTL_MIN} 分钟或设备换过）`;
  return `前提没核完（含环境与配置），判出来的是设备当时碰巧的状态，不记（${due.length} 项）：\n`
    + (contamLines.length ? `   ⚠️ 检测到设备跨会话/跨运行改动：${contamLines.join('；')}\n` : '')
    + due.map(d => `   · ${d.key} ${d.text.slice(0, 90)}（${whyText(d)}）—— ${d.how}`).join('\n')
    + `\n   逐条核：acceptkit pre ${run} --item <序号> | --pin <名> | --base <id> | --cfg <集:项> | --override <路径> --evidence <证据文件> [--quote "<读到的原文>"]`
    + `\n   或批量核：acceptkit pre ${run} --evidence <综合诊断文件> --all  或  acceptkit pre ${run} --check`
    + `\n   不成立：--fail --actual "<实际是什么>"，环境弄好前这条记 blocked`;
}
