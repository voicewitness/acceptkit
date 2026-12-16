// wait：只剩等 owner 的卡片时，执行者挂着等看板上的答复；答完出现执行者能做的卡片就返回，宿主据此叫醒会话接着测。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');
const env = dir => ({ ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir });
const ok = (dir, ...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: env(dir) }); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`); return r; };
// 后台起 wait：返回 { done: Promise<{code, json}> }
function bg(dir, ...args) {
  const p = spawn(process.execPath, [BIN, 'wait', 'D1', '--json', ...args], { cwd: dir, env: env(dir) });
  let out = ''; p.stdout.on('data', d => { out += d; });
  return new Promise(r => p.on('close', code => r({ code, json: out ? JSON.parse(out) : null })));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function waitingProject() {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-wait-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', title: '首页问候语', platform: 'web', input: 'real',
    classifications: { carrier: ['page'] },
    tree: [{ op: '打开「首页」', tags: { carrier: 'page' }, shows: ['你好'], expect: [{ id: 'E1', assert: '页面顶部显示「你好」' }] }] }));
  ok(dir, 'plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '首页问候', '--platform', 'web');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S1', '--change', '首页加了问候语', '--reuse', 'c1', '--risk', '看不到问候', '--uncovered', '其他页');
  const cs = JSON.parse(ok(dir, 'next', 'D1', '--json').stdout).cards;
  assert.deepEqual(cs.map(c => c.kind), ['attention'], '夹具：只剩等 owner 批准');
  return dir;
}

test('owner 在看板上批了：wait 自己返回，带上答掉的那件和执行者接下来的卡片', async () => {
  const dir = waitingProject();
  const w = bg(dir, '--timeout', '60');
  await sleep(1500);
  assert.ok(existsSync(join(dir, '.acceptkit', 'wait-D1.pid')), '在等');
  // 看板的写入口：跑命令记下 owner 的原话，再落一行 decide-log
  ok(dir, 'plan', 'approve', 'D1', '--by', 'owner', '--quote', '可以');
  appendFileSync(join(dir, 'state', 'decide-log.jsonl'), JSON.stringify({ action: 'approve', demand: 'D1', ok: true }) + '\n');
  const { code, json } = await w;
  assert.equal(code, 0);
  assert.equal(json.woke, 'answered');
  assert.equal(json.answered.length, 1);
  assert.ok(json.cards.some(c => c.kind !== 'attention'), '有执行者能做的卡片了');
  assert.ok(!existsSync(join(dir, '.acceptkit', 'wait-D1.pid')), '退出时收拾掉');
});

test('同一需求再起一个 wait：旧的让位返回 replaced；没人答到时限返回 timeout', async () => {
  const dir = waitingProject();
  const first = bg(dir, '--timeout', '60');
  await sleep(1500);
  const second = bg(dir, '--timeout', '3');
  const a = await first;
  assert.equal(a.json.woke, 'replaced');
  const b = await second;
  assert.equal(b.json.woke, 'timeout');
  assert.deepEqual(b.json.cards.map(c => c.kind), ['attention']);
});

test('还有执行者能做的卡片：wait 立刻返回 ready，不拿它代替 next', async () => {
  const dir = waitingProject();
  ok(dir, 'plan', 'approve', 'D1', '--by', 'owner', '--quote', '可以');
  const t0 = Date.now();
  const { json } = await bg(dir);
  assert.equal(json.woke, 'ready');
  assert.ok(Date.now() - t0 < 10000);
});
