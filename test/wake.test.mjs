// acceptkit 跨框架内部唤醒回归测试（借用 skill-refactor/core/wake.mjs → core/host-wake.mjs）：
// 1. loop start 与 hook 自动采集原会话 { host, session, cwd }，loop stop 后仍保留定位
// 2. acceptkit wake <需求> --dry-run 按不同宿主输出正确的 resume / spawn 计划
// 3. owner 在看板 POST /decide 批复后，系统在后台自动内部唤醒已停下的会话（看板无唤醒按钮），
//    且当 acceptkit wait 还活着时自动让位给 wait 不重复拉起。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../core/server.mjs';
import { lastDemandSession, waitPidFile } from '../core/store/db.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'acceptkit.mjs');

function makeProject(wakeCfg = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-wake-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({
    name: 'wake-demo',
    gate: { allow: [] },
    ...(Object.keys(wakeCfg).length ? { wake: wakeCfg } : {}),
  }, null, 2));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({
    case: 'c1',
    title: '首页问候语',
    platform: 'web',
    input: 'real',
    classifications: { carrier: ['page'] },
    tree: [{ op: '打开「首页」', tags: { carrier: 'page' }, shows: ['你好'], expect: [{ id: 'E1', assert: '页面顶部显示「你好」' }] }],
  }));
  return dir;
}

const runAk = (dir, args, extraEnv = {}) => spawnSync(process.execPath, [BIN, ...args], {
  cwd: dir,
  encoding: 'utf8',
  env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir, CLAUDE_CODE_SESSION_ID: '', CLAUDECODE: '', CURSOR_AGENT: '', CURSOR_CONVERSATION_ID: '', CODEX_THREAD_ID: '', GEMINI_SESSION_ID: '', ...extraEnv },
});

test('loop start/stop 自动采集宿主框架与会话 ID，wake --dry-run 生成对应宿主唤醒命令', () => {
  const dir = makeProject();
  const ok = (args, env = {}) => { const r = runAk(dir, args, env); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`); return r; };

  ok(['plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '首页问候', '--platform', 'web']);
  ok(['plan', 'add-case', 'D1', '--surface', 'S1', '--change', '首页加问候', '--reuse', 'c1', '--risk', '漏展示', '--uncovered', '其他页']);

  // 在 Claude Code 环境里 loop start，再在只剩等 owner 时 loop stop
  ok(['loop', 'start', 'D1'], { CLAUDE_CODE_SESSION_ID: 'sess-demo-cc1' });
  const saved = lastDemandSession(dir, 'D1');
  assert.equal(saved.host, 'claude-code');
  assert.equal(saved.session, 'sess-demo-cc1');
  ok(['loop', 'stop'], { CLAUDE_CODE_SESSION_ID: 'sess-demo-cc1' });

  // loop 彻底结束后，wake 仍能按原会话生成 resume 计划，并支持 --mode spawn 兜底
  const dryResume = JSON.parse(ok(['wake', 'D1', '--dry-run', '--json']).stdout);
  assert.equal(dryResume.ok, true);
  assert.equal(dryResume.mode, 'resume');
  assert.equal(dryResume.host, 'claude-code');
  assert.equal(dryResume.bin, 'claude');
  assert.equal(dryResume.args[0], '--bg');
  assert.equal(dryResume.args[2], 'sess-demo-cc1');

  const drySpawn = JSON.parse(ok(['wake', 'D1', '--dry-run', '--mode', 'spawn', '--json']).stdout);
  assert.equal(drySpawn.mode, 'spawn');
  assert.match(drySpawn.prompt, /sess-demo-cc1/);
});

test('看板 /decide 批准后内部静默唤醒已停会话；若 wait 进程存活则让位不重复唤醒', async () => {
  const dir = makeProject();
  const marker = join(dir, 'woken.txt');
  // 配置自定义转发命令模拟任意框架/网关，验证真实 /decide 内部自动触发
  const cfgPath = join(dir, 'acceptkit.project.json');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  cfg.wake = { cooldownSec: 60, command: `printf "%s|%s|%s" "$WAKE_HOST" "$WAKE_SESSION" "$WAKE_PROMPT" > "${marker}"` };
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

  const ok = (args, env = {}) => { const r = runAk(dir, args, env); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`); return r; };
  ok(['plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '首页问候', '--platform', 'web']);
  ok(['plan', 'add-case', 'D1', '--surface', 'S1', '--change', '首页加问候', '--reuse', 'c1', '--risk', '漏展示', '--uncovered', '其他页']);
  ok(['loop', 'start', 'D1'], { CURSOR_AGENT: '1', CURSOR_CONVERSATION_ID: 'chat-demo-77' });
  ok(['loop', 'stop'], { CURSOR_AGENT: '1', CURSOR_CONVERSATION_ID: 'chat-demo-77' });

  // 1. 若 wait 进程仍存活（用当前进程 PID 模拟活着的 wait），wakeDemand 应自动让位跳过
  const pidf = waitPidFile(dir, 'D1');
  mkdirSync(dirname(pidf), { recursive: true });
  writeFileSync(pidf, String(process.pid));
  const skipped = JSON.parse(ok(['wake', 'D1', '--json']).stdout);
  assert.equal(skipped.skipped, 'wait_alive');
  writeFileSync(pidf, '99999999');

  // 2. 起本机看板服务，模拟 owner 在看板上点「批准」→ 内部自动唤醒已停下的会话（不暴露唤醒按钮给 owner）
  const srv = await startServer({ roots: [dir], port: 0 });
  try {
    const page = await fetch(`${srv.url}/p/wake-demo/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.doesNotMatch(html, /唤醒执行者/, '看板面向 owner，不应露出「唤醒执行者」概念按钮');
    const cookie = (page.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('ak_decide='));

    const post = await fetch(`${srv.url}/p/wake-demo/decide`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: srv.url,
        cookie,
      },
      body: JSON.stringify({ action: 'approve', demand: 'D1', button: '同意加这 1 条' }),
    });
    assert.equal(post.status, 200, await post.text());

    // 等待异步内部唤醒完成落盘
    for (let i = 0; i < 60 && !existsSync(marker); i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(existsSync(marker), true, '看板批准后应自动在内部唤醒已停下的会话');
    const got = readFileSync(marker, 'utf8');
    assert.match(got, /^cursor\|chat-demo-77\|.*D1/);
  } finally {
    srv.server.close();
  }
});
