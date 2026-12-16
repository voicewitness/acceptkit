// 同一个解锁条件的阻塞是同一件事：owner 答过一次，后记的同条件阻塞沿用答复，不再排进「待提」问他第二遍；
// 看板「验不了 N」下面说清卡在哪件事、谁在推、要不要 owner 做什么。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'acceptkit.mjs'), DASH = join(ROOT, 'core', 'dashboard.mjs');
const env = dir => ({ ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir });
const ak = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: env(dir) });
const ok = (dir, ...args) => { const r = ak(dir, ...args); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`); return r; };

test('同条件阻塞沿用已有答复：不再待提；--raise 落盘沿用；看板说清 7 条卡在哪、不用 owner 做什么', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-inherit-'));
  for (const d of ['cases', 'runs', 'state/plans', 'state/blockers', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', title: '首页问候语', platform: 'web', input: 'real', classifications: { carrier: ['page'] },
    tree: [{ op: '打开「首页」', tags: { carrier: 'page' }, shows: ['你好'], expect: [{ id: 'E1', assert: '显示「你好」' }, { id: 'E2', assert: '显示头像' }] }] }));
  ok(dir, 'plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '首页问候', '--platform', 'web');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S1', '--change', '首页加了问候语', '--reuse', 'c1', '--risk', '看不到问候', '--uncovered', '其他页');
  ok(dir, 'plan', 'approve', 'D1', '--by', 'owner', '--quote', '可以');
  ok(dir, 'run', 'c1', '--demand', 'D1');
  const run = readdirSync(join(dir, 'runs'))[0], rf = join(dir, 'runs', run, 'result.json');
  const r = JSON.parse(readFileSync(rf, 'utf8'));
  r.results.E1 = { status: 'blocked', actual: '登录被限流', evidence: [] }; r.results.E2 = { status: 'blocked', actual: '登录被限流', evidence: [] };
  writeFileSync(rf, JSON.stringify(r));
  const U = '测试环境给本机豁免限流后，重新登录再跑';
  writeFileSync(join(dir, 'state', 'blockers', 'D1.jsonl'), [
    { id: 'B1', demand: 'D1', run, case: 'c1', expect: 'E1', kind: 'dependency', text: '测试账号登录被服务端限流：连试三次都提示访问太频繁', unlock: U, reported: true, answer: '你自己发起，自己搞定', answered_at: '2026-12-01T08:00:00Z' },
    { id: 'B2', demand: 'D1', run, case: 'c1', expect: 'E2', kind: 'dependency', text: '撤回刚才的 pass：前提不成立', unlock: U, reported: false },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
  const cs = JSON.parse(ok(dir, 'next', 'D1', '--json').stdout).cards;
  assert.ok(!cs.some(c => c.kind === 'blocker_unasked' || c.subject === 'blocker'), 'owner 答过同一件事：不再问');
  assert.match(ok(dir, 'blockers', 'D1', '--raise').stdout, /B2 沿用 B1 的答复/);
  const b2 = readFileSync(join(dir, 'state', 'blockers', 'D1.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse).find(b => b.id === 'B2');
  assert.equal(b2.answer, '你自己发起，自己搞定'); assert.equal(b2.answer_from, 'B1');
  // 看板
  const out = join(dir, 'board.html');
  assert.equal(spawnSync(process.execPath, [DASH, out], { cwd: dir, encoding: 'utf8', env: env(dir) }).status, 0);
  const why = (readFileSync(out, 'utf8').match(/<div class="eb-why">[\s\S]*?<\/div><\/div>/) || [''])[0].replace(/<[^>]+>/g, '');
  assert.match(why, /2 条卡在：测试账号登录被服务端限流。要等：测试环境给本机豁免限流后。执行者在推，不用你做什么/);
});
