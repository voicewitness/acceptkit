// 环境感知的执行排程与批执行（core/env-schedule.mjs、next、batch、regress）：
// 按构建/账号/配置/破坏性将用例分批、贴近当前设备环境起跑、贪心最小化切换代价，并支持多臂按臂合并与批量开跑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planBatches, caseEnvProfile, switchCost } from '../core/env-schedule.mjs';

const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'acceptkit.mjs');
const ak = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } });
const ok = (dir, ...args) => { const r = ak(dir, ...args); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stdout}\n${r.stderr}`); return r; };

const SETS = {
  'bld-a': { title: 'A 构建', items: [{ key: 'build_variant', value: 'v1', kind: 'env' }] },
  'bld-b': { title: 'B 构建', items: [{ key: 'build_variant', value: 'v2', kind: 'env' }] },
  'acct-teen': { title: '受限账号', items: [{ key: 'account_mode', value: 'restricted', kind: 'env' }] },
  'sw-on': { title: '特性开', items: [{ key: 'feature_x', value: 'true', kind: 'mock', why: '测开启' }] },
  'sw-off': { title: '特性关', items: [{ key: 'feature_x', value: 'false', kind: 'mock', why: '测关闭' }] },
};

const mk = (id, extra = {}) => ({
  case: id, title: id, platform: 'android', classifications: { carrier: ['runtime'] },
  tree: [{ op: '触发动作', tags: { carrier: 'runtime' }, expect: [{ id: 'E1', assert: '结果符合预期' }] }],
  ...extra,
});

test('planBatches：交错构建/账号/mock/破坏性用例按环境聚批，破坏性排末尾并显著降低切换代价', () => {
  // 模拟真实评审单里交错排列的用例顺序（含中段穿插的破坏性用例）
  const cases = [
    mk('c-b1', { config: ['bld-b', 'sw-on'] }),
    mk('c-a1', { config: ['bld-a', 'sw-on'] }),
    mk('c-wipe', { title: '清数据首次安装冷启', config: ['bld-a'] }),
    mk('c-b-teen', { config: ['bld-b', 'acct-teen'] }),
    mk('c-a2', { config: ['bld-a', 'sw-off'] }),
    mk('c-b2', { config: ['bld-b', 'sw-on'] }),
    mk('c-a3', { config: ['bld-a', 'sw-on'] }),
  ];
  const bp = planBatches(cases, { cfgSets: SETS, planOrder: cases.map(c => c.case) });
  // 1. 破坏性用例 c-wipe 必须排在最后一批
  assert.equal(bp.batches.at(-1).destructive, true);
  assert.deepEqual(bp.batches.at(-1).cases, ['c-wipe']);
  // 2. 同环境用例聚在一起（c-b1 与 c-b2 同批，c-a1 与 c-a3 同批）
  const bOnB = bp.batches.find(b => b.cases.includes('c-b1'));
  assert.deepEqual(bOnB.cases, ['c-b1', 'c-b2']);
  const bOnA = bp.batches.find(b => b.cases.includes('c-a1'));
  assert.deepEqual(bOnA.cases, ['c-a1', 'c-a3']);
  // 3. 同一构建 v1 或 v2 的非破坏性批次连续排列，不反复换包
  const cleanBatches = bp.batches.filter(b => !b.destructive);
  const buildSeq = cleanBatches.map(b => b.env_items.build_variant);
  let buildTransitions = 0;
  for (let i = 1; i < buildSeq.length; i++) if (buildSeq[i] !== buildSeq[i - 1]) buildTransitions++;
  assert.equal(buildTransitions, 1, `构建之间最多只应切换一次，实际序列：${buildSeq.join(' -> ')}`);
  // 4. 切换代价显著下降
  assert.ok(bp.summary.batched_cost < bp.summary.naive_cost, JSON.stringify(bp.summary));
  assert.ok(bp.summary.saved_pct >= 30, JSON.stringify(bp.summary));
});

test('planBatches：贴合当前设备环境起跑（零切换优先），无环境差异时严格保留原顺序', () => {
  const cases = [
    mk('c-a1', { config: ['bld-a', 'sw-on'] }),
    mk('c-b1', { config: ['bld-b', 'sw-off'] }),
    mk('c-b2', { config: ['bld-b', 'sw-off'] }),
  ];
  const currentEnv = {
    platform: 'android', host: '', destructive: false, device_need: {}, pre_ops: [],
    env_items: { build_variant: 'v2' }, mock_items: { feature_x: 'false' },
    arms: [{ env: { build_variant: 'v2' }, mock: { feature_x: 'false' }, itemMeta: {} }],
  };
  const bp = planBatches(cases, { cfgSets: SETS, currentEnv, planOrder: ['c-a1', 'c-b1', 'c-b2'] });
  assert.deepEqual(bp.batches[0].cases, ['c-b1', 'c-b2'], '设备已在 v2+false 上，B1 应先跑它们（0 切换）');
  assert.equal(bp.batches[0].switch_from_prev.cost, 0);

  // 同环境用例：严格保持原计划顺序
  const uniform = [mk('c-3'), mk('c-1'), mk('c-2')];
  const bpU = planBatches(uniform, { cfgSets: {}, planOrder: ['c-3', 'c-1', 'c-2'] });
  assert.equal(bpU.batches.length, 1);
  assert.deepEqual(bpU.orderedCases, ['c-3', 'c-1', 'c-2']);
});

test('多臂批次输出跨用例按臂合并执行计划（arm_plan），先跑与前序环境一致的臂', () => {
  const mkMulti = id => ({
    case: id, title: id, platform: 'android', classifications: { carrier: ['runtime'] },
    config: ['bld-a'],
    tree: [
      { op: '开态', config: ['sw-on'], tags: { carrier: 'runtime' }, expect: [{ id: 'E1', assert: '开态行为' }] },
      { op: '关态', config: ['sw-off'], tags: { carrier: 'runtime' }, expect: [{ id: 'E2', assert: '关态行为' }] },
    ],
  });
  const cases = [mkMulti('m1'), mkMulti('m2')];
  const currentEnv = {
    platform: 'android', host: '', destructive: false, device_need: {}, pre_ops: [],
    env_items: { build_variant: 'v1' }, mock_items: { feature_x: 'false' },
    arms: [{ env: { build_variant: 'v1' }, mock: { feature_x: 'false' }, itemMeta: {} }],
  };
  const bp = planBatches(cases, { cfgSets: SETS, currentEnv, planOrder: ['m1', 'm2'] });
  assert.equal(bp.batches.length, 1);
  assert.equal(bp.batches[0].arm_plan.length, 2);
  // 设备当前在 feature_x=false，第一臂应先把 m1 和 m2 的 E2 一起跑完，再切一次到 feature_x=true 跑 E1
  assert.deepEqual(bp.batches[0].arm_plan[0].config_ids, ['bld-a', 'sw-off']);
  assert.deepEqual(bp.batches[0].arm_plan[0].cases, [{ case: 'm1', expects: ['E2'] }, { case: 'm2', expects: ['E2'] }]);
  assert.deepEqual(bp.batches[0].arm_plan[1].config_ids, ['bld-a', 'sw-on']);
  assert.deepEqual(bp.batches[0].arm_plan[1].cases, [{ case: 'm1', expects: ['E1'] }, { case: 'm2', expects: ['E1'] }]);
});

test('CLI 端到端：next 按环境批次排序并带 env_batch，batch --open 按批建轮且复用已有运行，受冒烟闸约束', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-batch-cli-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(dir, 'ops', 'configs.json'), JSON.stringify({ configs: SETS }));
  const writeCase = (c) => writeFileSync(join(dir, 'cases', `${c.case}.case.json`), JSON.stringify(c));
  writeCase(mk('c-wipe', { title: '清数据后冷启验证', config: ['bld-a'] }));
  writeCase(mk('c-b1', { config: ['bld-b', 'sw-on'] }));
  writeCase(mk('c-a1', { config: ['bld-a', 'sw-on'] }));
  writeCase(mk('c-b2', { config: ['bld-b', 'sw-on'] }));

  ok(dir, 'plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '批量排程测', '--platform', 'android');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S1', '--change', 'w', '--reuse', 'c-wipe', '--risk', 'r', '--uncovered', '无');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S2', '--change', 'b1', '--reuse', 'c-b1', '--risk', 'r', '--uncovered', '无');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S3', '--change', 'a1', '--reuse', 'c-a1', '--risk', 'r', '--uncovered', '无');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S4', '--change', 'b2', '--reuse', 'c-b2', '--risk', 'r', '--uncovered', '无');
  ok(dir, 'plan', 'approve', 'D1', '--by', 'owner', '--quote', '可以');

  // 1. next 返回的 run_needed 按批次排好：c-b1 与 c-b2 排在一起，破坏性 c-wipe 排最后，且带 env_batch 元数据
  const nextCards = JSON.parse(ok(dir, 'next', 'D1', '--json').stdout).cards;
  const rn = nextCards.filter(c => c.kind === 'run_needed');
  assert.equal(rn.length, 4);
  assert.equal(rn.at(-1).case, 'c-wipe', '破坏性用例排最后');
  assert.ok(rn[0].env_batch && rn[0].env_batch.total_batches === 3);
  const b1Idx = rn.findIndex(c => c.case === 'c-b1'), b2Idx = rn.findIndex(c => c.case === 'c-b2');
  assert.equal(Math.abs(b1Idx - b2Idx), 1, '同环境用例在 next 里相邻');

  // 2. batch 查看计划
  const planView = JSON.parse(ok(dir, 'batch', 'D1', '--json').stdout);
  assert.equal(planView.kind, 'batch');
  assert.equal(planView.summary.batch_count, 3);
  assert.ok(planView.summary.saved_cost > 0);
  const firstBatch = planView.batches[0];

  // 3. batch --open B1：为 B1 内全部用例开跑，共享同一 session
  const opened = JSON.parse(ok(dir, 'batch', 'D1', '--open', firstBatch.id, '--json').stdout);
  assert.equal(opened.opened.length, firstBatch.cases.length);
  assert.equal(opened.skipped.length, 0);
  const sessions = new Set(opened.opened.map(x => JSON.parse(readFileSync(join(dir, 'runs', x.run, 'result.json'), 'utf8')).session));
  assert.equal(sessions.size, 1, '同批开跑共享一个 session');

  // 4. 重复 --open B1 幂等：已有进行中的运行跳过不重复建
  const again = JSON.parse(ok(dir, 'batch', 'D1', '--open', firstBatch.id, '--json').stdout);
  assert.equal(again.opened.length, 0);
  assert.equal(again.skipped.length, firstBatch.cases.length);

  // 5. 冒烟闸生效：声明 smoke 且未过时，batch --open 被拒
  const cfgPath = join(dir, 'acceptkit.project.json');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  cfg.smoke = { android: { items: [{ id: 'S1', assert: '冒烟通过', observe: { op: 'diag', checks: [{ pick: 'ok', predicate: { eq: true } }] } }] } };
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const blocked = ak(dir, 'batch', 'D1', '--open', 'B2', '--json');
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stdout, /冒烟还没过/);
});
