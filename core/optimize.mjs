// optimize — 内部状态自动优化器（零手动打扰，代码定边界、模型只做只读语义判断）。
//
// 职责：
//   1. 确定性快路径（0 模型调用）：同 worktree / 外部标识下，若旧需求的未退役用例已全部存在于新需求
//      或已被新用例通过 replaces 显式替换，直接静默登记 carried 并把旧需求收口为 superseded。
//   2. 语义后台路径（借用本机已装的宿主 CLI，纯只读零工具 JSON 输出）：
//      当旧需求与新需求用例 ID 不同时，代码把旧用例断言与新用例断言组装成精简比对包喂给模型，
//      由模型逐条判 carried / retired / dropped；代码侧逐条校验（carried 目标必须在 newD 评审单里），
//      落账后若无未批准的 dropped 则自动归档旧需求；若有真实 dropped 则只在 newD 抛给 owner 拍板。
//
// 安全与防烧 token 护栏：
//   · 按 (oldD, oldRev, newD, newRev, unaccounted) 计算指纹，同一状态绝不重复跑；
//   · 每个项目同一时刻最多 1 个后台优化任务，带 PID 锁与失败冷却；
//   · 严格只读：不授权任何写文件/执行命令工具，绝不允许模型越权批准或代人确认 dropped；
//   · 支持配置 optimize.enabled = false 或环境变量 ACCEPTKIT_AUTO_OPTIMIZE=0 关闭。
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { loadPlan, savePlan, planCases, readBlockers, writeBlockers, inheritAnswers } from './plan-gate.mjs';
import { blockerAskProblems } from './finding-quality.mjs';
import { allPlans, loadDemands, isDemandActive, registerDemand, closeDemand, recordHandover, markParallelPeers } from './demand-registry.mjs';
import { buildPeerIndex, worktreePeersOf } from './demand-identity.mjs';
import { readConfig, readUserConfig } from './project.mjs';

const STATE_REL = join('.acceptkit', 'optimize', 'state.json');
const LOG_REL = join('.acceptkit', 'optimize', 'optimize.log.jsonl');
const RUNNING_TTL_MS = 5 * 60_000;
const FAIL_COOLDOWN_MS = 10 * 60_000;

// 只读纯文本/JSON 判官配置（借用本机已装的编码 agent，绝不授权写操作）
const JUDGE_HOSTS = [
  {
    id: 'claude-code',
    bin: 'claude',
    args: ['-p', '--tools', '', '--no-session-persistence', '--output-format', 'json'],
    stdin: true,
    unwrap: out => {
      const j = JSON.parse(out);
      if (j.is_error) throw new Error(j.result || 'claude 返回错误');
      return typeof j.result === 'string' ? j.result : JSON.stringify(j.result ?? '');
    },
  },
  {
    id: 'cursor',
    bin: 'agent',
    args: ['-p', '--mode', 'ask', '--output-format', 'json'],
    stdin: false,
    unwrap: out => {
      try {
        const j = JSON.parse(out);
        return typeof j.result === 'string' ? j.result : (typeof j.text === 'string' ? j.text : out);
      } catch {
        return out;
      }
    },
  },
  {
    id: 'codex',
    bin: 'codex',
    args: ['exec', '-'],
    stdin: true,
    unwrap: out => out,
  },
  {
    id: 'gemini-cli',
    bin: 'gemini',
    args: ['-p', ''],
    stdin: true,
    unwrap: out => out,
  },
];

const alivePid = pid => {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 1) return false;
  try { process.kill(n, 0); return true; } catch { return false; }
};

const whichBin = bin => {
  const r = spawnSync('which', [bin], { encoding: 'utf8', timeout: 3000 });
  return r.status === 0 && Boolean((r.stdout || '').trim());
};

/** 探测本机 PATH 中第一个可用的编码 agent 宿主 */
export function detectInstalledHost(preferred = null) {
  if (preferred) {
    const spec = JUDGE_HOSTS.find(h => h.id === preferred || h.bin === preferred);
    if (spec && whichBin(spec.bin)) return { host: spec.id, bin: spec.bin };
  }
  for (const h of JUDGE_HOSTS) {
    if (whichBin(h.bin)) return { host: h.id, bin: h.bin };
  }
  return null;
}

export function optimizeConfig(root) {
  const u = readUserConfig().optimize || {};
  let p = {};
  try { p = readConfig(root).optimize || {}; } catch { /* 忽略 */ }
  return { ...u, ...p };
}

export const pairKey = (oldD, newD) => `${oldD}->${newD}`;

export function loadOptimizeState(root) {
  const p = join(root, STATE_REL);
  if (!existsSync(p)) return { pairs: {}, blockers: {} };
  try {
    const j = JSON.parse(readFileSync(p, 'utf8'));
    return {
      pairs: j?.pairs && typeof j.pairs === 'object' ? j.pairs : {},
      blockers: j?.blockers && typeof j.blockers === 'object' ? j.blockers : {},
    };
  } catch {
    return { pairs: {}, blockers: {} };
  }
}

export function saveOptimizeState(root, state) {
  const p = join(root, STATE_REL);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(state, null, 2) + '\n');
}

function appendLog(root, entry) {
  try {
    const p = join(root, LOG_REL);
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  } catch { /* 日志落盘失败不阻断 */ }
}

function findCaseFile(root, name) {
  for (const ext of ['.case.json', '.json']) {
    const p = join(root, 'cases', name + ext);
    if (existsSync(p)) return p;
  }
  return null;
}

function loadCaseJson(root, name) {
  const p = findCaseFile(root, name);
  if (!p) return null;
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

function collectExpects(node, out = []) {
  if (!node) return out;
  if (Array.isArray(node)) { for (const x of node) collectExpects(x, out); return out; }
  if (Array.isArray(node.expect)) {
    for (const e of node.expect) {
      if (e?.id || e?.assert) out.push({ id: e.id || '', assert: String(e.assert || '').trim() });
    }
  }
  if (Array.isArray(node.children)) collectExpects(node.children, out);
  if (Array.isArray(node.then)) collectExpects(node.then, out);
  if (Array.isArray(node.branches)) collectExpects(node.branches, out);
  return out;
}

function summarizeCase(root, name) {
  const c = loadCaseJson(root, name);
  if (!c) return { case: name, title: name, expects: [] };
  const ex = collectExpects(c.tree || []);
  return {
    case: name,
    title: String(c.title || name).slice(0, 160),
    ...(c.intro ? { intro: String(c.intro).slice(0, 220) } : {}),
    replaces: Array.isArray(c.replaces) ? c.replaces : (c.replaces ? [c.replaces] : []),
    expects: ex.slice(0, 20).map(e => `${e.id ? `${e.id}: ` : ''}${e.assert.slice(0, 180)}`),
  };
}

/** 扫描项目中所有待对账的同 worktree 活跃需求对 (oldD -> newD) */
export function discoverHandoverPairs(root, { demand = null } = {}) {
  const demandsMap = loadDemands(root);
  const plans = allPlans(root);
  const planById = new Map(plans.map(p => [p.demand, p]));
  const peerIndex = buildPeerIndex(root, { demandsMap, plans });
  const pairs = [];

  for (const oldPlan of plans) {
    const oldD = oldPlan.demand;
    const oldMeta = demandsMap.get(oldD);
    if (oldMeta && !isDemandActive(oldMeta)) continue;

    const newerPeers = worktreePeersOf(root, oldD, { demandsMap, plans, peerIndex }).filter(p => p.relation === 'newer');
    if (!newerPeers.length) continue;
    if (demand && oldD !== demand && !newerPeers.some(p => p.id === demand)) continue;
    const targetPeer = demand && newerPeers.find(p => p.id === demand) || newerPeers[0];
    const newD = targetPeer.id;
    const newPlan = planById.get(newD) || loadPlan(root, newD);
    if (!newPlan) continue;

    const oldCases = [...planCases(oldPlan)];
    const newCases = planCases(newPlan);
    const hoByCase = new Map((oldMeta?.handover || []).map(x => [x.case, x]));

    const unaccounted = [];
    const pendingDrops = [];
    for (const c of oldCases) {
      if (newCases.has(c)) continue;
      const cj = loadCaseJson(root, c);
      if (cj?.retired) continue;
      const h = hoByCase.get(c);
      if (!h) {
        unaccounted.push(c);
      } else if (h.action === 'dropped' && !h.approved_by) {
        pendingDrops.push({ case: c, why: h.why || '' });
      }
    }

    // 扫描新需求用例的 replaces 字段，识别已显式声明替换的映射
    const replacesMap = new Map();
    for (const nc of newCases) {
      const cj = loadCaseJson(root, nc);
      const reps = Array.isArray(cj?.replaces) ? cj.replaces : (cj?.replaces ? [cj.replaces] : []);
      for (const r of reps) {
        const key = String(r || '').trim();
        if (key && !replacesMap.has(key)) replacesMap.set(key, nc);
      }
    }

    const fp = createHash('sha1').update(JSON.stringify({
      oldD,
      oldRev: oldPlan.revision || 0,
      newD,
      newRev: newPlan.revision || 0,
      unaccounted: [...unaccounted].sort(),
      newCases: [...newCases].sort(),
    })).digest('hex').slice(0, 16);

    pairs.push({
      oldD,
      newD,
      oldTitle: oldPlan.title || oldMeta?.title || oldD,
      newTitle: newPlan.title || demandsMap.get(newD)?.title || newD,
      oldRev: oldPlan.revision || 0,
      newRev: newPlan.revision || 0,
      unaccounted,
      pendingDrops,
      replacesMap,
      newCases: [...newCases],
      newApproved: Boolean(newPlan.approved_at),
      newCreatedAt: String(demandsMap.get(newD)?.created_at || newPlan.created_at || ''),
      fingerprint: fp,
    });
  }
  // 优先处理已批准、更新的新需求对（避免大仓里几百年前的老草稿抢在活跃需求前面）
  pairs.sort((a, b) => (Number(b.newApproved) - Number(a.newApproved))
    || b.newCreatedAt.localeCompare(a.newCreatedAt)
    || b.newD.localeCompare(a.newD, undefined, { numeric: true }));
  return pairs;
}

function tryAutoClosePair(root, oldD, newD, by = 'acceptkit(auto)') {
  const dm = loadDemands(root);
  const latestMeta = dm.get(oldD);
  if (latestMeta && !isDemandActive(latestMeta)) return false;
  const oldPlan = loadPlan(root, oldD);
  const newPlan = loadPlan(root, newD);
  if (!oldPlan || !newPlan) return false;
  const newCases = planCases(newPlan);
  const hoByCase = new Map((latestMeta?.handover || []).map(x => [x.case, x]));
  const oldActive = [...planCases(oldPlan)].filter(n => !newCases.has(n) && !loadCaseJson(root, n)?.retired);
  const allAccounted = oldActive.every(n => {
    const h = hoByCase.get(n);
    return h && (h.action === 'carried' || h.action === 'retired' || (h.action === 'dropped' && !!h.approved_by));
  });
  if (!allAccounted) return false;
  closeDemand(root, oldD, {
    status: 'superseded',
    by,
    why: `已由 ${newD} 自动完成覆盖对账并收口（无未批准的覆盖缩水）`,
    supersededBy: newD,
    title: oldPlan.title || latestMeta?.title || oldD,
  });
  if (!newPlan.supersedes) {
    newPlan.supersedes = oldD;
    savePlan(root, newPlan);
  }
  registerDemand(root, { id: newD, title: newPlan.title || newD, supersedes: oldD });
  return true;
}

/** 阶段 1：纯代码确定性收敛（0 模型调用，毫秒级完成） */
export function optimizeDeterministic(root, { demand = null, pairs = null } = {}) {
  const targetPairs = pairs || discoverHandoverPairs(root, { demand });
  const results = [];
  for (const pair of targetPairs) {
    let carriedByReplaces = 0;
    for (const c of pair.unaccounted) {
      const repBy = pair.replacesMap.get(c);
      if (repBy) {
        recordHandover(root, pair.oldD, {
          case: c,
          action: 'carried',
          target: repBy,
          why: `新需求 ${pair.newD} 用例 ${repBy} 已通过 replaces 声明替换此旧用例`,
        });
        carriedByReplaces++;
      }
    }
    const autoClosed = tryAutoClosePair(root, pair.oldD, pair.newD, 'acceptkit(auto)');
    if (carriedByReplaces > 0 || autoClosed) {
      appendLog(root, {
        kind: 'deterministic',
        oldD: pair.oldD,
        newD: pair.newD,
        carriedByReplaces,
        autoClosed,
      });
    }
    results.push({
      oldD: pair.oldD,
      newD: pair.newD,
      carriedByReplaces,
      autoClosed,
      remainingUnaccounted: pair.unaccounted.length - carriedByReplaces,
      pendingDrops: pair.pendingDrops.length,
    });
  }
  return results;
}

function buildHandoverPrompt(root, pair) {
  // 大量用例时精简摘要体积，确保关系判定与逐条核对都在上下文内高效完成
  const compactOld = pair.unaccounted.length > 30;
  const oldSummaries = pair.unaccounted.slice(0, 60).map(c => {
    const s = summarizeCase(root, c);
    return compactOld ? { case: s.case, title: s.title, expectCount: s.expects.length } : s;
  });
  const newSummaries = pair.newCases.slice(0, 60).map(c => summarizeCase(root, c));
  return [
    '你是验收工具 acceptkit 的内部状态对账判官（纯只读语义比对，不执行任何命令）。',
    `同一 worktree 上同时存在两个活跃需求：`,
    `- 较早需求 ${pair.oldD}：${pair.oldTitle}（待对账用例 ${pair.unaccounted.length} 条）`,
    `- 较新需求 ${pair.newD}：${pair.newTitle}（共 ${pair.newCases.length} 条用例）`,
    '',
    '## 第 1 步：先判断两者的关系（最关键！）',
    '- supersedes：两者属于同一特性/同一改造主题的延续或改版（较新需求是来替代/承接较早需求的，例如从粗粒度验收升级为逐条策略验收）。',
    '- unrelated_parallel：两者只是恰好共用同一个分支/worktree 的两个独立需求（例如一个是整版本 90 条回归，另一个是单独一个遥测/小 bugfix 验收）。此时较新需求根本不是来替代较早需求的！',
    '',
    '## 第 2 步：若 relationship 为 supersedes，再逐条核对旧需求的待对账用例',
    '- carried：新需求中存在至少一条用例，其断言已经实质覆盖该旧用例的核心验证行为。必须给出 target（必须是新需求中真实存在的用例 ID）。',
    '- retired：旧用例验证的旧机制/旧路径已经废弃或被架构替换，不再适用。',
    '- dropped：新需求没有覆盖该旧用例的关键验证点（例如真机/真实触发/特定链路分支被省掉），需要交给人拍板确认是否放弃。',
    '',
    '硬规则：',
    '1. 只有两者确实属于同一功能主题的新旧替代才填 supersedes；不同功能/子特性共用分支一律填 unrelated_parallel（此时 items 返回 []）。',
    '2. 若填 supersedes：宁可判 dropped 交给人确认，也绝不能把没覆盖到的旧断言硬凑成 carried。',
    '3. target 必须是下面「新需求用例列表」里原样存在的 case ID，不能编造。',
    '4. why 用简明中文写清依据（15~80 字，说清对照了哪条新用例或少了什么验证点）。',
    '5. 只输出一个合法 JSON 对象，不要 markdown 代码块、不要多余说明：',
    '   {"relationship":"supersedes|unrelated_parallel","relationship_why":"<一句话说明两者关系>","items":[{"case":"<旧用例ID>","action":"carried|retired|dropped","target":"<仅carried时填写新用例ID>","why":"<理由>"}]}',
    '',
    `## 较早需求 ${pair.oldD} 待对账用例（展示 ${oldSummaries.length}/${pair.unaccounted.length} 条）`,
    JSON.stringify(oldSummaries, null, 2),
    '',
    `## 较新需求 ${pair.newD} 全部用例（展示 ${newSummaries.length}/${pair.newCases.length} 条）`,
    JSON.stringify(newSummaries, null, 2),
  ].join('\n');
}

function extractJsonObject(text) {
  const s = String(text || '').trim();
  if (!s) throw new Error('模型输出为空');
  // 去掉可能的 ```json ... ``` 包裹
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1].trim() : s;
  try { return JSON.parse(raw); } catch { /* 尝试提取首个花括号对象 */ }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(raw.slice(start, end + 1));
  throw new Error('模型输出中未找到合法 JSON 对象');
}

function runJudgeProcess(root, prompt, cfg, timeoutMs = 180_000) {
  // 1. 优先使用项目/用户自定义的只读判官命令（便于集成外部网关或单元测试）
  if (cfg.command) {
    return new Promise((ok, fail) => {
      const ch = spawn('/bin/sh', ['-c', String(cfg.command)], {
        cwd: root,
        env: { ...process.env, ACCEPTKIT_PROJECT: root },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let out = '', err = '', done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try { ch.kill('SIGTERM'); } catch { /* 忽略 */ }
        fail(new Error('自动对账判官超时'));
      }, timeoutMs);
      ch.stdout.on('data', d => { out += d; });
      ch.stderr.on('data', d => { err += d; });
      ch.on('error', e => { if (!done) { done = true; clearTimeout(timer); fail(e); } });
      ch.on('close', code => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (code !== 0) return fail(new Error(err.trim() || `判官退出码 ${code}`));
        ok({ host: 'command', raw: out });
      });
      ch.stdin.end(prompt);
    });
  }

  // 2. 借用本机已装的宿主 CLI（纯只读无写工具模式）
  const preferred = cfg.host || readUserConfig().wake?.host || null;
  const hit = detectInstalledHost(preferred);
  if (!hit) return Promise.resolve({ skipped: 'no_host' });
  const spec = JUDGE_HOSTS.find(h => h.id === hit.host);
  const extra = Array.isArray(cfg.extraArgs) ? cfg.extraArgs.map(String) : [];
  const args = spec.stdin ? [...spec.args, ...extra] : [...spec.args, ...extra, prompt];

  return new Promise((ok, fail) => {
    const ch = spawn(spec.bin, args, {
      cwd: root,
      env: { ...process.env },
      stdio: [spec.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '', done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { ch.kill('SIGTERM'); } catch { /* 忽略 */ }
      fail(new Error(`宿主 ${spec.id} 只读对账超时`));
    }, timeoutMs);
    ch.stdout.on('data', d => { out += d; });
    ch.stderr.on('data', d => { err += d; });
    ch.on('error', e => { if (!done) { done = true; clearTimeout(timer); fail(e); } });
    ch.on('close', code => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (code !== 0) return fail(new Error((err || out).trim().slice(0, 240) || `${spec.bin} 退出码 ${code}`));
      try {
        ok({ host: spec.id, raw: spec.unwrap(out.trim()) });
      } catch (e) {
        fail(new Error(`解析 ${spec.id} 输出失败：${e.message}`));
      }
    });
    if (spec.stdin) ch.stdin.end(prompt);
  });
}

/** 阶段 2：对单对 (oldD -> newD) 执行只读语义对账并按严格规则落账 */
export async function optimizePairSemantic(root, pair, { force = false, dryRun = false, timeoutMs = 180_000 } = {}) {
  const cfg = optimizeConfig(root);
  if (!pair.unaccounted.length) {
    const closed = !dryRun && tryAutoClosePair(root, pair.oldD, pair.newD, 'acceptkit(auto)');
    return { ok: true, oldD: pair.oldD, newD: pair.newD, autoClosed: closed, applied: 0, skipped: closed ? null : 'nothing_to_do' };
  }

  const key = pairKey(pair.oldD, pair.newD);
  const state = loadOptimizeState(root);
  const prev = state.pairs[key];
  const now = Date.now();

  if (!force && prev) {
    if (prev.status === 'running' && alivePid(prev.pid) && now - Date.parse(prev.started_at || 0) < RUNNING_TTL_MS) {
      return { ok: true, oldD: pair.oldD, newD: pair.newD, skipped: 'already_running' };
    }
    if (prev.fingerprint === pair.fingerprint) {
      if (prev.status === 'done') return { ok: true, oldD: pair.oldD, newD: pair.newD, skipped: 'already_done' };
      if (prev.status === 'failed' && now - Date.parse(prev.finished_at || 0) < FAIL_COOLDOWN_MS) {
        return { ok: true, oldD: pair.oldD, newD: pair.newD, skipped: 'cooldown' };
      }
    }
  }

  if (dryRun) {
    const hit = cfg.command ? { host: 'command' } : detectInstalledHost(cfg.host || null);
    return {
      ok: true,
      dryRun: true,
      oldD: pair.oldD,
      newD: pair.newD,
      unaccounted: pair.unaccounted,
      host: hit?.host || null,
    };
  }

  state.pairs[key] = {
    status: 'running',
    oldD: pair.oldD,
    newD: pair.newD,
    fingerprint: pair.fingerprint,
    pid: process.pid,
    started_at: new Date().toISOString(),
  };
  saveOptimizeState(root, state);

  try {
    const prompt = buildHandoverPrompt(root, pair);
    const res = await runJudgeProcess(root, prompt, cfg, timeoutMs);
    if (res.skipped) {
      const s2 = loadOptimizeState(root);
      s2.pairs[key] = {
        status: 'skipped',
        oldD: pair.oldD,
        newD: pair.newD,
        fingerprint: pair.fingerprint,
        reason: res.skipped,
        finished_at: new Date().toISOString(),
      };
      saveOptimizeState(root, s2);
      return { ok: true, oldD: pair.oldD, newD: pair.newD, skipped: res.skipped };
    }

    const parsed = extractJsonObject(res.raw);
    const relationship = String(parsed?.relationship || 'supersedes').trim();
    const relationshipWhy = String(parsed?.relationship_why || '').trim();
    if (relationship === 'unrelated_parallel') {
      markParallelPeers(root, pair.oldD, pair.newD);
      const s2 = loadOptimizeState(root);
      s2.pairs[key] = {
        status: 'done',
        oldD: pair.oldD,
        newD: pair.newD,
        fingerprint: pair.fingerprint,
        host: res.host,
        relationship: 'unrelated_parallel',
        relationship_why: relationshipWhy,
        applied: 0,
        rejected: 0,
        dropped: 0,
        autoClosed: false,
        finished_at: new Date().toISOString(),
      };
      saveOptimizeState(root, s2);
      appendLog(root, { kind: 'semantic_parallel', ...s2.pairs[key] });
      return { ok: true, oldD: pair.oldD, newD: pair.newD, host: res.host, relationship: 'unrelated_parallel', relationshipWhy, applied: [], rejected: [], droppedCount: 0, autoClosed: false };
    }

    const items = Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
    const unaccountedSet = new Set(pair.unaccounted);
    const newCaseSet = new Set(pair.newCases);
    const applied = [];
    const rejected = [];

    for (const it of items) {
      const caseName = String(it?.case || '').trim();
      const action = String(it?.action || '').trim();
      const why = String(it?.why || '').trim();
      const targetRaw = it?.target ? String(it.target).trim() : null;
      const target = targetRaw && targetRaw.includes('/') ? targetRaw.split('/').pop() : targetRaw;

      if (!unaccountedSet.has(caseName)) { rejected.push({ case: caseName, reason: '不在待对账列表' }); continue; }
      if (!['carried', 'retired', 'dropped'].includes(action)) { rejected.push({ case: caseName, reason: `非法 action: ${action}` }); continue; }
      if (why.length < 4) { rejected.push({ case: caseName, reason: '缺少理由' }); continue; }
      if (action === 'carried' && (!target || !newCaseSet.has(target))) {
        rejected.push({ case: caseName, reason: `target ${target || '(空)'} 不在 ${pair.newD} 评审单里` });
        continue;
      }

      recordHandover(root, pair.oldD, {
        case: caseName,
        action,
        ...(action === 'carried' ? { target } : {}),
        why: `[自动对账] ${why}`,
      });
      if (action === 'retired') {
        const cf = findCaseFile(root, caseName);
        if (cf) {
          try {
            const cj = JSON.parse(readFileSync(cf, 'utf8'));
            cj.retired = { at: new Date().toISOString(), why: `[自动对账] ${why}`, from_demand: pair.oldD };
            writeFileSync(cf, JSON.stringify(cj, null, 2) + '\n');
          } catch { /* 忽略写回失败 */ }
        }
      }
      applied.push({ case: caseName, action, ...(action === 'carried' ? { target } : {}), why });
    }

    const autoClosed = tryAutoClosePair(root, pair.oldD, pair.newD, 'acceptkit(auto)');
    const droppedCount = applied.filter(x => x.action === 'dropped').length;

    const s2 = loadOptimizeState(root);
    s2.pairs[key] = {
      status: 'done',
      oldD: pair.oldD,
      newD: pair.newD,
      fingerprint: pair.fingerprint,
      host: res.host,
      applied: applied.length,
      rejected: rejected.length,
      dropped: droppedCount,
      autoClosed,
      finished_at: new Date().toISOString(),
    };
    saveOptimizeState(root, s2);
    appendLog(root, { kind: 'semantic', ...s2.pairs[key], items: applied, rejectedItems: rejected });

    return { ok: true, oldD: pair.oldD, newD: pair.newD, host: res.host, applied, rejected, droppedCount, autoClosed };
  } catch (e) {
    const errMsg = String(e?.message || e);
    const s2 = loadOptimizeState(root);
    s2.pairs[key] = {
      status: 'failed',
      oldD: pair.oldD,
      newD: pair.newD,
      fingerprint: pair.fingerprint,
      error: errMsg,
      finished_at: new Date().toISOString(),
    };
    saveOptimizeState(root, s2);
    appendLog(root, { kind: 'semantic_error', oldD: pair.oldD, newD: pair.newD, error: errMsg });
    return { ok: false, oldD: pair.oldD, newD: pair.newD, error: errMsg };
  }
}

const head1 = s => String(s || '').split(/[，,；;。：:]/)[0].trim();

function latestRunStatusMap(root, demand) {
  const runsDir = join(root, 'runs');
  const latestByCase = new Map();
  if (!existsSync(runsDir)) return latestByCase;
  for (const dir of readdirSync(runsDir)) {
    const p = join(runsDir, dir, 'result.json');
    if (!existsSync(p)) continue;
    try {
      const res = JSON.parse(readFileSync(p, 'utf8'));
      const d = res?.demand?.id || res?.demand;
      if (d !== demand || !res?.case) continue;
      const cur = latestByCase.get(res.case);
      if (!cur || dir > cur.dir) latestByCase.set(res.case, { dir, res });
    } catch { /* 忽略损坏结果 */ }
  }
  return latestByCase;
}

/** 扫描活跃需求里仍处于 blocked 且未形成 owner 决策卡的阻塞组（捕获误标 capability 或漏 --raise 的外部依赖阻塞） */
export function discoverPendingBlockerTargets(root, { demand = null } = {}) {
  const demandsMap = loadDemands(root);
  const plans = allPlans(root);
  const targets = [];

  for (const plan of plans) {
    const did = plan.demand;
    if (demand && did !== demand) continue;
    const dMeta = demandsMap.get(did);
    if (dMeta && !isDemandActive(dMeta)) continue;

    const all = inheritAnswers(readBlockers(root, did));
    const open = all.filter(b => !b.resolved && !b.answer);
    if (!open.length) continue;

    const latestByCase = latestRunStatusMap(root, did);
    const activeUnasked = [];
    for (const b of open) {
      const lr = latestByCase.get(b.case);
      if (lr && lr.dir !== b.run) continue; // 已有更新的运行覆盖
      const st = lr?.res?.results?.[b.expect]?.status || 'blocked';
      if (st !== 'blocked') continue;
      if (b.reported && !blockerAskProblems(b).length) continue; // 已经是合格的待拍板卡片
      activeUnasked.push(b);
    }
    if (!activeUnasked.length) continue;

    // 按根因（text 第一句 + unlock 第一句）归组，避免同一问题卡住 18 条断言拆成 18 次判断
    const byGroup = new Map();
    for (const b of activeUnasked) {
      const gk = `${head1(b.text)}||${head1(b.unlock)}`;
      const g = byGroup.get(gk) || byGroup.set(gk, { key: gk, blockers: [] }).get(gk);
      g.blockers.push(b);
    }
    const groups = [...byGroup.values()].map((g, i) => ({
      group_id: `G${i + 1}`,
      blockerIds: g.blockers.map(x => x.id),
      cases: [...new Set(g.blockers.map(x => x.case))],
      count: g.blockers.length,
      kinds: [...new Set(g.blockers.map(x => x.kind || 'capability'))],
      text: g.blockers[0].text || '',
      unlock: g.blockers[0].unlock || '',
    }));

    const fp = createHash('sha1').update(JSON.stringify({
      did,
      groups: groups.map(g => ({ ids: [...g.blockerIds].sort(), text: g.text, unlock: g.unlock })),
    })).digest('hex').slice(0, 16);

    targets.push({
      demand: did,
      title: plan.title || dMeta?.title || did,
      approved: Boolean(plan.approved_at),
      createdAt: String(dMeta?.created_at || plan.created_at || ''),
      groups,
      fingerprint: fp,
    });
  }

  targets.sort((a, b) => (Number(b.approved) - Number(a.approved))
    || b.createdAt.localeCompare(a.createdAt)
    || b.demand.localeCompare(a.demand, undefined, { numeric: true }));
  return targets;
}

function buildBlockerTriagePrompt(target) {
  return [
    '你是验收工具 acceptkit 的阻塞分流判官（纯只读语义判断，不执行任何命令）。',
    `需求 ${target.demand}（${target.title}）存在以下尚未升级为人决策的「验不了」阻塞组。`,
    '请对每一组严格判断它到底属于哪一类：',
    '- executor_only：AI 执行者靠自己改脚本/修定位/改观测方式/重启设备/用现成可用账号就能解开的纯工具能力缺口。不要打扰人！',
    '- needs_owner：执行者自己绝对解不开、必须由人拍板或提供外部资源的阻塞，典型包括：',
    '  1. 测试账号被服务端限流/封禁/缺验证码，需要人换新测试号、决定隔天重测、或拍板本轮接受「验不了」；',
    '  2. 需要联系外部业务团队要权限/入口/排期；',
    '  3. 涉及产品行为取舍或接受覆盖缺口结案。',
    '',
    '硬规则：',
    '1. 只有真正需要人决策或提供外部资源才判 needs_owner；只要执行者自己能改代码/脚本/操作解开，一律判 executor_only。',
    '2. 若多个阻塞组本质上卡在同一个外部根因（例如同一个测试号登录被限流导致多个页面验不了），必须合并到同一项里，在 `group_ids` 数组里一起列出，让用户只拍板一次，不要拆成好几张重复卡片！',
    '3. 若判 needs_owner，必须写出高质量、零行话（不要出现 API/mock/observe/case/expect/JSON/SDK/脚本/代码符号/英文标识）的中文决策卡：',
    '   - question：一句不超过 65 字的中文问句，以「？」结尾（写清合并后共卡住几条断言和要定什么）',
    '   - why：一句话说清为什么执行者自己解不开、需要主人拍板或提供什么',
    '   - options：2~3 个选项对象 [{"label":"简明做法","effect":"选这个的后果"}]，其中要包含「本轮接受这批验不了、报告照实列出」作为保底选项',
    '   - recommend：一句推荐和简短理由',
    '4. 只输出一个合法 JSON 对象，不要 markdown 代码块、不要多余说明：',
    '   {"groups":[{"group_ids":["G1","G2"],"disposition":"needs_owner|executor_only","reason":"<一句判断依据>","question":"...","why":"...","options":[{"label":"...","effect":"..."}],"recommend":"..."}]}',
    '',
    '## 待分流的阻塞组',
    JSON.stringify(target.groups.map(g => ({
      group_id: g.group_id,
      blocked_expects: g.count,
      affected_cases: g.cases.length,
      current_kind: g.kinds,
      text: String(g.text).slice(0, 320),
      unlock: String(g.unlock).slice(0, 320),
    })), null, 2),
  ].join('\n');
}

/** 阻塞自动分流：将真正需要人拍板的「验不了」升级为看板「等你处理」里的一张合并决策卡 */
export async function optimizeDemandBlockersSemantic(root, target, { force = false, dryRun = false, timeoutMs = 180_000 } = {}) {
  const cfg = optimizeConfig(root);
  const key = target.demand;
  const state = loadOptimizeState(root);
  const prev = state.blockers[key];
  const now = Date.now();

  if (!force && prev) {
    if (prev.status === 'running' && alivePid(prev.pid) && now - Date.parse(prev.started_at || 0) < RUNNING_TTL_MS) {
      return { ok: true, demand: key, skipped: 'already_running' };
    }
    if (prev.fingerprint === target.fingerprint) {
      if (prev.status === 'done' || prev.status === 'skipped') return { ok: true, demand: key, skipped: 'already_done' };
      if (prev.status === 'failed' && now - Date.parse(prev.finished_at || 0) < FAIL_COOLDOWN_MS) {
        return { ok: true, demand: key, skipped: 'cooldown' };
      }
    }
  }

  if (dryRun) {
    const hit = cfg.command ? { host: 'command' } : detectInstalledHost(cfg.host || null);
    return { ok: true, dryRun: true, demand: key, groups: target.groups.length, host: hit?.host || null };
  }

  state.blockers[key] = {
    status: 'running',
    demand: key,
    fingerprint: target.fingerprint,
    pid: process.pid,
    started_at: new Date().toISOString(),
  };
  saveOptimizeState(root, state);

  try {
    const prompt = buildBlockerTriagePrompt(target);
    const res = await runJudgeProcess(root, prompt, cfg, timeoutMs);
    if (res.skipped) {
      const s2 = loadOptimizeState(root);
      s2.blockers[key] = { status: 'skipped', demand: key, fingerprint: target.fingerprint, reason: res.skipped, finished_at: new Date().toISOString() };
      saveOptimizeState(root, s2);
      return { ok: true, demand: key, skipped: res.skipped };
    }

    const parsed = extractJsonObject(res.raw);
    const outGroups = Array.isArray(parsed?.groups) ? parsed.groups : [];
    const groupById = new Map(target.groups.map(g => [g.group_id, g]));
    const rows = readBlockers(root, key);
    const byId = new Map(rows.map(r => [r.id, r]));
    const escalated = [];
    const rejected = [];
    const nowIso = new Date().toISOString();

    for (const gOut of outGroups) {
      const gids = Array.isArray(gOut?.group_ids) ? gOut.group_ids.map(x => String(x || '').trim()).filter(Boolean)
        : gOut?.group_id ? [String(gOut.group_id).trim()] : [];
      const matched = gids.map(id => groupById.get(id)).filter(Boolean);
      if (!matched.length) continue;
      if (String(gOut?.disposition || '').trim() !== 'needs_owner') continue;
      const ask = {
        question: String(gOut.question || '').trim(),
        why: String(gOut.why || '').trim(),
        options: Array.isArray(gOut.options)
          ? gOut.options.map(o => ({ label: String(o?.label || '').trim(), effect: String(o?.effect || '').trim() })).filter(o => o.label)
          : [],
        recommend: String(gOut.recommend || '').trim(),
      };
      const probs = blockerAskProblems({ ask });
      if (probs.length) {
        rejected.push({ group_ids: gids, problems: probs });
        continue;
      }
      const allIds = [...new Set(matched.flatMap(g => g.blockerIds))];
      for (const bid of allIds) {
        const row = byId.get(bid);
        if (!row || row.resolved || row.answer) continue;
        row.kind = 'dependency';
        row.reported = true;
        row.raised_at = row.raised_at || nowIso;
        row.ask = ask;
        row.auto_escalated_at = nowIso;
      }
      escalated.push({ group_ids: gids, blockerIds: allIds, question: ask.question });
    }

    if (escalated.length) writeBlockers(root, key, rows);

    const s2 = loadOptimizeState(root);
    s2.blockers[key] = {
      status: 'done',
      demand: key,
      fingerprint: target.fingerprint,
      host: res.host,
      escalated: escalated.length,
      rejected: rejected.length,
      finished_at: new Date().toISOString(),
    };
    saveOptimizeState(root, s2);
    appendLog(root, { kind: 'blocker_triage', ...s2.blockers[key], escalated, rejected });
    return { ok: true, demand: key, host: res.host, escalated, rejected };
  } catch (e) {
    const errMsg = String(e?.message || e);
    const s2 = loadOptimizeState(root);
    s2.blockers[key] = { status: 'failed', demand: key, fingerprint: target.fingerprint, error: errMsg, finished_at: new Date().toISOString() };
    saveOptimizeState(root, s2);
    appendLog(root, { kind: 'blocker_triage_error', demand: key, error: errMsg });
    return { ok: false, demand: key, error: errMsg };
  }
}

/** 统一入口：先跑确定性收敛，再按需跑只读语义对账与阻塞自动分流 */
export async function optimizeProject(root, { demand = null, force = false, dryRun = false, semantic = true, blockers = true, timeoutMs = 180_000 } = {}) {
  const det = dryRun ? [] : optimizeDeterministic(root, { demand });
  if (!semantic) return { deterministic: det, semantic: [], blockers: [] };
  const remaining = discoverHandoverPairs(root, { demand }).filter(p => p.unaccounted.length > 0);
  const sem = [];
  for (const pair of remaining) {
    sem.push(await optimizePairSemantic(root, pair, { force, dryRun, timeoutMs }));
  }
  const blkRes = [];
  if (blockers) {
    const targets = discoverPendingBlockerTargets(root, { demand });
    for (const t of targets) {
      blkRes.push(await optimizeDemandBlockersSemantic(root, t, { force, dryRun, timeoutMs }));
    }
  }
  return { deterministic: det, semantic: sem, blockers: blkRes };
}

// 每个项目同进程最多一个后台优化协程（防止 /version 轮询并发拉起多个子进程）
const IN_FLIGHT = new Set();

/**
 * 供看板服务端按需静默触发内部状态优化（绝不阻塞 HTTP 响应）。
 * 若环境变量 ACCEPTKIT_AUTO_OPTIMIZE=0 或项目配置 optimize.enabled=false，则仅做跳过。
 */
export function scheduleAutoOptimize(root, { onDone = null } = {}) {
  if (process.env.ACCEPTKIT_AUTO_OPTIMIZE === '0') return false;
  const cfg = optimizeConfig(root);
  if (cfg.enabled === false) return false;
  if (IN_FLIGHT.has(root)) return false;

  // 先快速跑同步确定性收敛；只扫描一次 handover pairs，仅在确定性阶段改动了状态时才重扫
  let detChanged = false;
  let scannedPairs = [];
  try {
    scannedPairs = discoverHandoverPairs(root);
    const det = optimizeDeterministic(root, { pairs: scannedPairs });
    detChanged = det.some(x => x.carriedByReplaces > 0 || x.autoClosed);
    if (detChanged && typeof onDone === 'function') onDone({ phase: 'deterministic', det });
  } catch { /* 忽略确定性扫描异常 */ }

  // 再检查是否还有需要只读语义对账的 pair 或待分流的阻塞组
  let todoPairs = [];
  let todoBlockers = [];
  try {
    const state = loadOptimizeState(root);
    const now = Date.now();
    const needRun = (prev, fp) => {
      if (!prev) return true;
      if (prev.status === 'running' && alivePid(prev.pid) && now - Date.parse(prev.started_at || 0) < RUNNING_TTL_MS) return false;
      if (prev.fingerprint === fp) {
        if (prev.status === 'done' || prev.status === 'skipped') return false;
        if (prev.status === 'failed' && now - Date.parse(prev.finished_at || 0) < FAIL_COOLDOWN_MS) return false;
      }
      return true;
    };
    const latestPairs = detChanged ? discoverHandoverPairs(root) : scannedPairs;
    todoPairs = latestPairs.filter(pair => pair.unaccounted.length > 0 && needRun(state.pairs[pairKey(pair.oldD, pair.newD)], pair.fingerprint));
    if (cfg.blockers !== false) {
      todoBlockers = discoverPendingBlockerTargets(root).filter(t => needRun(state.blockers[t.demand], t.fingerprint));
    }
  } catch {
    return detChanged;
  }

  if (!todoPairs.length && !todoBlockers.length) return detChanged;
  const maxPerRun = Math.max(1, Number(cfg.maxPairsPerRun || 6));
  const pairBatch = todoPairs.slice(0, maxPerRun);
  const blockerBatch = todoBlockers.slice(0, maxPerRun);
  IN_FLIGHT.add(root);
  (async () => {
    try {
      let changed = false;
      for (const pair of pairBatch) {
        const r = await optimizePairSemantic(root, pair);
        if (r?.applied?.length || r?.autoClosed || r?.relationship === 'unrelated_parallel') changed = true;
      }
      for (const t of blockerBatch) {
        const r = await optimizeDemandBlockersSemantic(root, t);
        if (r?.escalated?.length) changed = true;
      }
      if (changed && typeof onDone === 'function') onDone({ phase: 'semantic' });
    } catch { /* 后台优化失败仅记日志 */ } finally {
      IN_FLIGHT.delete(root);
    }
  })();
  return true;
}
