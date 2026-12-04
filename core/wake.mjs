// wake — acceptkit 的薄接入层：借用 core/host-wake.mjs（源自 skill-refactor/core/wake.mjs），
// 在内部消化「loop 结束后唤醒原会话续跑」这件事，owner 在看板上点完答复即可，无需理解唤醒概念。
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig, readUserConfig } from './project.mjs';
import { lastDemandSession, lastLoopStop, listLoopBindings, waitAlive } from './store/db.mjs';
import { wakeSession } from './host-wake.mjs';
import { detectInstalledHost } from './optimize.mjs';
import { demandWorktrees } from './demand-identity.mjs';

function wakeConfig(root) {
  const u = readUserConfig().wake || {};
  let p = {};
  try { p = readConfig(root).wake || {}; } catch { /* 读不到项目配置时用用户级配置 */ }
  return { ...u, ...p };
}

/** 拼出该需求最近一次执行者的会话定位信息（优先 last_session，回退 loop_bindings / loop_stop） */
export function resolveDemandSession(root, demand) {
  const saved = lastDemandSession(root, demand);
  if (saved && (saved.host || saved.session || saved.cwd)) return saved;
  const active = listLoopBindings(root).find(b => b.demand === demand && !b.key.startsWith('told:') && !b.key.startsWith('waittold:'));
  if (active) {
    return {
      host: null,
      session: active.key.startsWith('cwd:') ? null : active.key,
      cwd: active.cwd || root,
    };
  }
  const stopped = lastLoopStop(root, demand);
  if (stopped) {
    return {
      host: stopped.host || null,
      session: stopped.session && !String(stopped.session).startsWith('cwd:') ? String(stopped.session) : null,
      cwd: stopped.cwd || root,
    };
  }
  return null;
}

/**
 * 唤醒推进某需求的执行者会话（默认静默用于看板 /decide 内部消化，也可经 acceptkit wake 调试预览）。
 * 若 wait 进程还活着，交给 wait 叫醒，避免重复拉起。
 */
export async function wakeDemand(root, demand, { reason = '', dryRun = false, force = false, mode = null, host = null, session = null, prompt = null } = {}) {
  const cfg = wakeConfig(root);
  if (cfg.enabled === false && !force && !dryRun) {
    return { ok: true, skipped: 'disabled', demand };
  }
  if (!force && !dryRun && waitAlive(root, demand)) {
    return { ok: true, skipped: 'wait_alive', demand };
  }

  const ref = resolveDemandSession(root, demand) || { host: null, session: null, cwd: root };
  const target = {
    ...ref,
    ...(host ? { host } : {}),
    ...(session ? { session } : {}),
  };
  // 历史需求没有登记过原会话时，若本机装了编码 agent 且未显式禁用 autoSpawn，自动按需求 worktree 退回 spawn 续跑
  let fallbackHost = null;
  let fallbackMode = null;
  if (!target.host && !cfg.host && !cfg.webhook && !cfg.command) {
    const canSpawn = cfg.autoSpawn !== false && process.env.ACCEPTKIT_AUTO_SPAWN !== '0';
    const hit = canSpawn ? detectInstalledHost() : null;
    if (!hit) return { ok: true, skipped: 'no_session', demand };
    fallbackHost = hit.host;
    fallbackMode = 'spawn';
    const wts = demandWorktrees(root, demand, { changedOnly: true });
    if (wts.length) target.cwd = wts[0];
  }

  const text = String(prompt || '').trim()
    || `看板上刚收到对需求 ${demand} 的新进展${reason ? `（${reason}）` : ''}，请运行 acceptkit loop start ${demand} 和 acceptkit next ${demand} --json 继续验收。`;

  const wakeDir = join(root, '.acceptkit', 'wake');
  const res = await wakeSession(target, text, {
    host: host || cfg.host || fallbackHost || undefined,
    bin: cfg.bin || undefined,
    mode: mode || cfg.mode || fallbackMode || undefined,
    extraArgs: cfg.extraArgs || undefined,
    command: cfg.command || undefined,
    webhook: cfg.webhook || undefined,
    cooldownMs: cfg.cooldownSec !== undefined ? Number(cfg.cooldownSec) * 1000 : 60_000,
    lockDir: wakeDir,
    logDir: wakeDir,
    dedupeKey: `demand:${demand}`,
    meta: { demand, project: root, reason },
    dryRun,
    force,
  });

  if (!dryRun) {
    try {
      mkdirSync(wakeDir, { recursive: true });
      appendFileSync(join(wakeDir, 'wake.log.jsonl'), JSON.stringify({
        at: new Date().toISOString(),
        demand,
        reason,
        ok: res.ok,
        skipped: res.skipped || null,
        mode: res.mode || null,
        host: res.host || null,
        session: res.session || null,
        pid: res.pid || null,
        error: res.error || null,
      }) + '\n');
    } catch { /* 日志落盘失败不影响主流程 */ }
  }
  return { ...res, demand };
}
