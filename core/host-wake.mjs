// 从 skill-refactor 原样拷来（skill-refactor/core/wake.mjs）：跨宿主会话采集与唤醒适配器。改的话去那边改，再拷回来。
// wake — 跨 CLI / Agent 框架的会话采集与唤醒适配器（与 hooks.mjs 对称，归 skill-refactor 统一维护）。
//
// 为什么独立成可借用模块：
//   不同 CLI/Agent 宿主（Claude Code / Cursor / Codex / Gemini CLI / 自定义 API 网关）的环境变量、
//   恢复会话参数、后台执行方式各不相同。各业务工具（如 acceptkit / dockit）不该各自硬编码宿主命令，
//   而是统一记录 SessionRef { host, session, cwd }，按三层能力阶梯自动唤醒：
//     1. webhook / custom command（有 API 或网关时直接投递，不新启 CLI 进程）
//     2. resume（宿主支持按原 session_id 恢复时直接续跑原会话，保留上下文）
//     3. spawn（拿不到可恢复的 session 或显式选择时，新启轻量会话发一句 prompt 接手/转发）
//
// 各家宿主的核验事实记在 hosts/*.json 的 wake 字段；这里只放零依赖纯翻译与执行代码，便于原样拷入下游工具。
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

// 与 hosts/<id>.json 的 wake / env 一一对应（改这里先改那边的依据）
export const WAKE_HOSTS = {
  'claude-code': {
    bin: 'claude',
    envSession: ['CLAUDE_CODE_SESSION_ID'],
    envMarkers: ['CLAUDE_CODE_SESSION_ID', 'CLAUDECODE', 'CLAUDE_PROJECT_DIR'],
    // --bg 和 -p 互斥（-p 不开交互会话，后台任务就没法 attach），提示词直接当位置参数
    resume: ['--bg', '--resume', '{session}', '{prompt}'],
    spawn: ['--bg', '{prompt}'],
    backgroundNative: true,
  },
  cursor: {
    bin: 'agent',
    envSession: ['CURSOR_CONVERSATION_ID', 'CURSOR_SESSION_ID'],
    envMarkers: ['CURSOR_CONVERSATION_ID', 'CURSOR_AGENT', 'CURSOR_TRACE_ID'],
    resume: ['--resume', '{session}', '-p', '{prompt}'],
    spawn: ['-p', '{prompt}'],
    backgroundNative: false,
  },
  codex: {
    bin: 'codex',
    envSession: ['CODEX_THREAD_ID', 'CODEX_SESSION_ID'],
    envMarkers: ['CODEX_THREAD_ID', 'CODEX_CI', 'CODEX_SANDBOX'],
    // 需求目录常不是 git 仓：不带 --skip-git-repo-check 时 codex exec 一起来就退出
    resume: ['exec', 'resume', '--skip-git-repo-check', '{session}', '{prompt}'],
    spawn: ['exec', '--skip-git-repo-check', '{prompt}'],
    backgroundNative: false,
  },
  'gemini-cli': {
    bin: 'gemini',
    envSession: ['GEMINI_SESSION_ID'],
    envMarkers: ['GEMINI_SESSION_ID', 'GEMINI_PROJECT_DIR'],
    resume: ['-r', '{session}', '-p', '{prompt}'],
    spawn: ['-p', '{prompt}'],
    backgroundNative: false,
  },
};
export const WAKE_HOST_IDS = Object.keys(WAKE_HOSTS);

const isRealSession = s => {
  const v = String(s || '').trim();
  return Boolean(v) && !v.startsWith('cwd:') && !v.startsWith('told:') && !v.startsWith('waittold:');
};

/** 按环境变量探测当前运行在哪个宿主框架下 → host id | null */
export function detectHost(env = process.env) {
  if (!env || typeof env !== 'object') return null;
  if (env.SKR_WAKE_HOST && WAKE_HOSTS[env.SKR_WAKE_HOST]) return env.SKR_WAKE_HOST;
  for (const id of WAKE_HOST_IDS) {
    if (WAKE_HOSTS[id].envMarkers.some(k => Boolean(env[k]))) return id;
  }
  return null;
}

/** 从显式参数或环境变量采集当前会话身份，供后续唤醒使用 */
export function captureSession({ host = null, session = null, cwd = null, bin = null, env = process.env, extra = null } = {}) {
  const h = (host && WAKE_HOSTS[host]) ? host : (host || detectHost(env));
  const spec = h ? WAKE_HOSTS[h] : null;
  let sid = isRealSession(session) ? String(session).trim() : null;
  if (!sid && spec && env) {
    for (const k of spec.envSession) {
      if (isRealSession(env[k])) { sid = String(env[k]).trim(); break; }
    }
  }
  return {
    host: h || null,
    session: sid,
    cwd: cwd ? resolve(cwd) : resolve(process.cwd()),
    ...(bin ? { bin: String(bin) } : {}),
    ...(extra && typeof extra === 'object' ? { extra } : {}),
    recorded_at: new Date().toISOString(),
  };
}

const fillToken = (tpl, vars) => String(tpl)
  .replace(/\{session\}/g, vars.session || '')
  .replace(/\{host\}/g, vars.host || '')
  .replace(/\{cwd\}/g, vars.cwd || '')
  .replace(/\{prompt\}/g, vars.prompt || '');

/**
 * 依据目标会话与配置生成唤醒计划（纯函数，无副作用，方便测试与 dry-run）。
 * 优先级：webhook API > 自定义 command 模板 > 宿主原生 resume > 宿主新启一句话 spawn。
 */
export function buildWakePlan(target, prompt, opts = {}) {
  const t = target || {};
  const host = opts.host || t.host || null;
  const session = isRealSession(opts.session ?? t.session) ? String(opts.session ?? t.session).trim() : null;
  const cwd = resolve(opts.cwd || t.cwd || process.cwd());
  const text = String(prompt || '').trim();
  if (!text) return { ok: false, error: '唤醒 prompt 不能为空' };

  const vars = { host: host || '', session: session || '', cwd, prompt: text };

  // 1. 直接 API 投递（无需新启 CLI 进程）
  if (opts.webhook) {
    const url = typeof opts.webhook === 'string' ? opts.webhook : opts.webhook.url;
    const headers = typeof opts.webhook === 'object' && opts.webhook.headers ? opts.webhook.headers : {};
    if (!url) return { ok: false, error: 'webhook 配置缺少 url' };
    return {
      ok: true,
      mode: 'webhook',
      host,
      session,
      cwd,
      url,
      headers,
      payload: { host, session, cwd, prompt: text, ...(opts.meta ? { meta: opts.meta } : {}) },
      prompt: text,
    };
  }

  // 2. 自定义命令行适配器（支持外部框架 / 转发器 / 网关 CLI）
  if (opts.command) {
    if (Array.isArray(opts.command) && opts.command.length) {
      const [bin, ...rest] = opts.command.map(x => fillToken(x, vars));
      return { ok: true, mode: 'command', host, session, cwd, bin, args: rest, prompt: text };
    }
    if (typeof opts.command === 'string' && opts.command.trim()) {
      return { ok: true, mode: 'command', host, session, cwd, shellCommand: opts.command.trim(), envVars: vars, prompt: text };
    }
  }

  // 3/4. 内置宿主适配：优先 resume 原会话，否则新启轻量会话（一句 prompt 带齐上下文）
  const spec = host ? WAKE_HOSTS[host] : null;
  if (!spec) {
    return {
      ok: false,
      error: host
        ? `不认识的宿主框架 ${host}（内置支持：${WAKE_HOST_IDS.join(' / ')}；其他框架请配置 wake.command 或 wake.webhook）`
        : '未识别到原会话的宿主框架（请在原会话里记录 host，或配置 wake.host / wake.command / wake.webhook）',
    };
  }

  const bin = String(opts.bin || t.bin || spec.bin);
  const extraArgs = Array.isArray(opts.extraArgs) ? opts.extraArgs.map(String) : [];
  const wantSpawn = opts.mode === 'spawn' || !session;
  const effectivePrompt = wantSpawn && session && !text.includes(session)
    ? `请接手或转发到原会话 ${session}（工作目录 ${cwd}）：${text}`
    : text;
  const tpl = wantSpawn ? spec.spawn : spec.resume;
  const args = [...extraArgs, ...tpl.map(x => fillToken(x, { ...vars, prompt: effectivePrompt }))];
  return {
    ok: true,
    mode: wantSpawn ? 'spawn' : 'resume',
    host,
    session,
    cwd,
    bin,
    args,
    backgroundNative: Boolean(spec.backgroundNative),
    prompt: effectivePrompt,
  };
}

function cooldownFile(lockDir, key) {
  const h = createHash('sha1').update(String(key)).digest('hex').slice(0, 16);
  return join(lockDir, `wake-${h}.json`);
}

function checkCooldown(lockDir, key, cooldownMs) {
  if (!lockDir || !(cooldownMs > 0)) return null;
  const f = cooldownFile(lockDir, key);
  if (!existsSync(f)) return null;
  try {
    const rec = JSON.parse(readFileSync(f, 'utf8'));
    const left = (rec.at || 0) + cooldownMs - Date.now();
    if (left > 0) return { remainingMs: left, last: rec };
  } catch { /* 锁文件损坏时忽略，允许覆盖 */ }
  return null;
}

function stampCooldown(lockDir, key, rec) {
  if (!lockDir) return;
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(cooldownFile(lockDir, key), JSON.stringify({ ...rec, at: Date.now() }) + '\n');
}

/**
 * 执行唤醒：支持 dryRun 预览、冷却防抖、webhook POST 与 detached 子进程拉起。
 * 绝不抛出未捕获异常导致调用方（如看板 HTTP 接口）崩掉；所有错误通过 { ok: false, error } 返回。
 */
export async function wakeSession(target, prompt, opts = {}) {
  const plan = buildWakePlan(target, prompt, opts);
  if (!plan.ok) return plan;

  const lockDir = opts.lockDir || join(tmpdir(), 'skr-wake');
  const cooldownMs = opts.cooldownMs === undefined ? 60_000 : Number(opts.cooldownMs);
  const dedupeKey = opts.dedupeKey || `${plan.host || 'custom'}|${plan.session || plan.cwd}`;

  if (!opts.dryRun && !opts.force) {
    const hit = checkCooldown(lockDir, dedupeKey, cooldownMs);
    if (hit) {
      return {
        ok: true,
        skipped: 'cooldown',
        remainingMs: hit.remainingMs,
        mode: plan.mode,
        host: plan.host,
        session: plan.session,
        plan,
      };
    }
  }

  if (opts.dryRun) {
    return { ok: true, dryRun: true, ...plan };
  }

  if (plan.mode === 'webhook') {
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 10_000;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    timer.unref?.();
    try {
      const res = await fetch(plan.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(plan.headers || {}) },
        body: JSON.stringify(plan.payload),
        signal: ctrl.signal,
      });
      if (!res.ok) return { ok: false, mode: 'webhook', status: res.status, error: `webhook 返回 HTTP ${res.status}` };
      stampCooldown(lockDir, dedupeKey, { mode: 'webhook', url: plan.url, session: plan.session });
      return { ok: true, mode: 'webhook', status: res.status, host: plan.host, session: plan.session, url: plan.url };
    } catch (e) {
      return { ok: false, mode: 'webhook', error: String(e?.message || e) };
    } finally {
      clearTimeout(timer);
    }
  }

  const logDir = opts.logDir || lockDir;
  mkdirSync(logDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logFile = join(logDir, `wake-${stamp}.log`);

  let bin = plan.bin;
  let args = plan.args || [];
  // 通过环境变量传值给 shellCommand，避免 prompt 里的引号 / $ / 反引号注入 shell
  const env = {
    ...process.env,
    ...(opts.env || {}),
    WAKE_HOST: plan.host || '',
    WAKE_SESSION: plan.session || '',
    WAKE_CWD: plan.cwd || '',
    WAKE_PROMPT: plan.prompt || '',
  };
  if (plan.shellCommand) {
    bin = '/bin/sh';
    args = ['-c', plan.shellCommand];
  }

  let fd = null;
  try {
    fd = openSync(logFile, 'a');
    const child = spawn(bin, args, {
      cwd: existsSync(plan.cwd) ? plan.cwd : process.cwd(),
      detached: true,
      stdio: ['ignore', fd, fd],
      env,
    });
    const started = await new Promise(done => {
      let settled = false;
      child.once('error', err => { if (!settled) { settled = true; done({ ok: false, error: err.message }); } });
      child.once('spawn', () => { if (!settled) { settled = true; done({ ok: true, pid: child.pid }); } });
    });
    if (!started.ok) return { ok: false, mode: plan.mode, host: plan.host, session: plan.session, bin, args, logFile, error: started.error };
    // 起得来不等于活着：几秒内带错退出（参数不认、目录不受信任…）算唤醒失败，否则调用方会以为有人在干活
    const early = await new Promise(done => {
      const t = setTimeout(() => done(null), opts.settleMs ?? 4000);
      child.once('exit', code => { clearTimeout(t); done(code); });
    });
    if (early !== null && early !== 0) {
      let tail = ''; try { tail = readFileSync(logFile, 'utf8').trim().split('\n').slice(-3).join(' ').slice(0, 300); } catch { /* 日志读不到就只报退出码 */ }
      return { ok: false, mode: plan.mode, host: plan.host, session: plan.session, bin, args, logFile, error: `拉起后立即退出（退出码 ${early}）${tail ? '：' + tail : ''}` };
    }
    child.unref();
    stampCooldown(lockDir, dedupeKey, { mode: plan.mode, host: plan.host, session: plan.session, pid: started.pid, logFile });
    return { ok: true, mode: plan.mode, host: plan.host, session: plan.session, cwd: plan.cwd, bin, args, pid: started.pid, logFile };
  } catch (e) {
    return { ok: false, mode: plan.mode, host: plan.host, session: plan.session, bin, args, logFile, error: String(e?.message || e) };
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* 忽略关闭失败 */ }
  }
}
