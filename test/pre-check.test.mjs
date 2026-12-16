// 前提核对（core/pre-check.mjs）：用例写了前提、运行记了被测物标识时，pass / fail 要在核过的设备状态上判。
// 12-01 实测假通过：阻塞项答复后直接 observe，设备没登录、装的是删前基线包，「删段后访客模式冷启」记成 pass。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');
const ak = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } });
const ok = (dir, ...args) => { const r = ak(dir, ...args); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`); return r; };
const cards = dir => JSON.parse(ok(dir, 'next', 'D1', '--json').stdout).cards;
const kinds = dir => cards(dir).map(c => c.kind);

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-pre-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', title: '登录后首页问候语', platform: 'web', input: 'real',
    preconditions: [{ text: '已用测试账号登录', manual: { why: '登录由运行环境准备' } }],
    classifications: { carrier: ['page'] },
    tree: [{ op: '打开「首页」', tags: { carrier: 'page' }, shows: ['你好'], expect: [{ id: 'E1', assert: '页面顶部显示「你好」' }] }] }));
  ok(dir, 'plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '首页问候', '--platform', 'web');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S1', '--change', '首页加了问候语', '--reuse', 'c1', '--risk', '看不到问候', '--uncovered', '其他页');
  ok(dir, 'plan', 'approve', 'D1', '--by', 'owner', '--quote', '可以');
  ok(dir, 'run', 'c1', '--demand', 'D1');
  const run = readdirSync(join(dir, 'runs'))[0], rd = join(dir, 'runs', run);
  mkdirSync(join(rd, 'shots'), { recursive: true }); mkdirSync(join(rd, 'evidence'), { recursive: true });
  writeFileSync(join(rd, 'shots', 'app-01-home.png'), Buffer.alloc(512, 1));
  writeFileSync(join(rd, 'shots', 'app-01-home.json'), JSON.stringify({ kind: 'process_shot', platform: 'web', at: new Date().toISOString() }));
  ok(dir, 'record', run, '--step', 'n1', '--evidence', 'shots/app-01-home.png');
  writeFileSync(join(rd, 'evidence', 'page.txt'), '页面顶部：你好\n');
  return { dir, run, rd };
}
const pass = (dir, run) => ak(dir, 'record', run, '--expect', 'E1', '--status', 'pass', '--evidence', 'evidence/page.txt', '--quote', '你好');

test('前提没核：不收 pass，next 先派「核前提」、断言卡先不派；核过（证据里有原文）才收', () => {
  const { dir, run, rd } = setup();
  const r0 = pass(dir, run);
  assert.notEqual(r0.status, 0); assert.match(r0.stderr, /前提没核完[\s\S]*item:0 已用测试账号登录[\s\S]*acceptkit pre/);
  assert.ok(kinds(dir).includes('pre_due')); assert.ok(!kinds(dir).includes('expect_todo'), '断言卡等核完再派');
  // blocked 照记：前提不成立时就是记 blocked
  // 证据要在本运行目录里、原文要真在文件里
  assert.match(ak(dir, 'pre', run, '--item', '0', '--evidence', 'evidence/login.txt', '--quote', '已登录').stderr, /不在本运行目录里/);
  writeFileSync(join(rd, 'evidence', 'login.txt'), 'account=guest\n');
  assert.match(ak(dir, 'pre', run, '--item', '0', '--evidence', 'evidence/login.txt', '--quote', 'account=tester').stderr, /找不到/);
  writeFileSync(join(rd, 'evidence', 'login.txt'), 'account=tester logged_in=1\n');
  ok(dir, 'pre', run, '--item', '0', '--evidence', 'evidence/login.txt', '--quote', 'account=tester');
  assert.ok(!kinds(dir).includes('pre_due'));
  assert.equal(pass(dir, run).status, 0);
});

test('运行记了被测物标识（被测包 md5）：要回读，证据里没有那个值就不认 —— 装的是基线包时判不出 pass', () => {
  const { dir, run, rd } = setup();
  writeFileSync(join(rd, 'evidence', 'provenance.json'), JSON.stringify({ run, pins: { build_md5: 'a1b2c3d4' } }));
  writeFileSync(join(rd, 'evidence', 'login.txt'), 'account=tester\n');
  ok(dir, 'pre', run, '--item', '0', '--evidence', 'evidence/login.txt', '--quote', 'account=tester');
  assert.match(pass(dir, run).stderr, /pin:build_md5/);
  writeFileSync(join(rd, 'evidence', 'md5.txt'), 'installed md5 f9e8d7c6b5a4\n');
  assert.match(ak(dir, 'pre', run, '--pin', 'build_md5', '--evidence', 'evidence/md5.txt').stderr, /装的不是被测的那一份/);
  // 不成立就记下来，断言照记 blocked
  ok(dir, 'pre', run, '--pin', 'build_md5', '--fail', '--actual', '装的是删前基线包 f9e8…');
  assert.match(JSON.parse(ok(dir, 'pre', run, '--json').stdout).due[0].why, /failed/);
  writeFileSync(join(rd, 'evidence', 'md5.txt'), 'installed md5 a1b2c3d4\n');
  ok(dir, 'pre', run, '--pin', 'build_md5', '--evidence', 'evidence/md5.txt');
  assert.equal(pass(dir, run).status, 0);
});

test('核对会失效：设备重新占用过（别的用例可能切了账号、重装了包）就要重核', () => {
  const { dir, run, rd } = setup();
  writeFileSync(join(rd, 'evidence', 'login.txt'), 'account=tester\n');
  ok(dir, 'pre', run, '--item', '0', '--evidence', 'evidence/login.txt', '--quote', 'account=tester');
  const f = join(rd, 'result.json'), r = JSON.parse(readFileSync(f, 'utf8'));
  r.device = { key: 'dev-1', claimed_at: new Date(Date.now() + 1000).toISOString() };
  writeFileSync(f, JSON.stringify(r));
  const due = JSON.parse(ok(dir, 'pre', run, '--json').stdout).due;
  assert.deepEqual(due.map(d => [d.key, d.why]), [['item:0', 'stale']]);
  assert.notEqual(pass(dir, run).status, 0);
});

test('核成不成立、断言记了 blocked（阻塞已答复）：在等外部条件，不出卡（不让停止钩子空转）；过了时效再派一次核对', async () => {
  const { dir, run, rd } = setup();
  ok(dir, 'pre', run, '--item', '0', '--fail', '--actual', '登录被服务端风控限流，豁免工单在等审批');
  const f = join(rd, 'result.json'), r = JSON.parse(readFileSync(f, 'utf8'));
  r.results.E1 = { status: 'blocked', actual: '前提不成立：登录被限流', evidence: [] };
  writeFileSync(f, JSON.stringify(r));
  mkdirSync(join(dir, 'state', 'blockers'), { recursive: true });
  writeFileSync(join(dir, 'state', 'blockers', 'D1.jsonl'), JSON.stringify({ id: 'B1', demand: 'D1', run, case: 'c1', expect: 'E1', kind: 'dependency', text: '登录被限流', unlock: '豁免后重跑', reported: true, answer: '你自己搞定', answered_at: new Date(Date.now() - 3600e3).toISOString() }) + '\n');
  assert.ok(!kinds(dir).includes('pre_due'), '在等：不催');
  // 过了时效：再核一次，看环境好了没有
  const { preDue, PRE_TTL_MIN } = await import('../core/pre-check.mjs');
  const later = Date.now() + (PRE_TTL_MIN + 1) * 60000;
  assert.deepEqual(preDue(rd, JSON.parse(readFileSync(f, 'utf8')), JSON.parse(readFileSync(join(dir, 'cases', 'c1.case.json'), 'utf8')), later).map(d => d.why), ['stale']);
});

test('不成立的原因在等 owner 答（本运行有已提未答的阻塞）：不按 90 分钟过期；owner 答了才要重核', async () => {
  const { dir, run, rd } = setup();
  ok(dir, 'pre', run, '--item', '0', '--fail', '--actual', '访客模式要屏幕时间密码，已问 owner');
  const bf = join(dir, 'state', 'blockers', 'D1.jsonl');
  mkdirSync(join(dir, 'state', 'blockers'), { recursive: true });
  const blk = extra => writeFileSync(bf, JSON.stringify({ id: 'B1', demand: 'D1', run, case: 'c1', expect: 'E1', kind: 'dependency', text: '要屏幕时间密码', unlock: 'owner 给密码后重跑', reported: true, ...extra }) + '\n');
  blk({});
  const { preDue, PRE_TTL_MIN } = await import('../core/pre-check.mjs');
  const r = () => JSON.parse(readFileSync(join(rd, 'result.json'), 'utf8')), c = JSON.parse(readFileSync(join(dir, 'cases', 'c1.case.json'), 'utf8'));
  const later = Date.now() + (PRE_TTL_MIN + 30) * 60000;
  assert.deepEqual(preDue(rd, r(), c, later).map(d => d.why), ['failed'], '在等 owner：过了时效也不催重核');
  blk({ answer: '密码是 1234', answered_at: new Date(Date.now() + 1000).toISOString() });
  assert.deepEqual(preDue(rd, r(), c, Date.now() + 2000).map(d => d.why), ['stale'], 'owner 答了：照答复重核');
});

test('项目级基线不变式 + 覆盖让位 + 残留覆盖文件 + --evidence --all 批量核对', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-pre-env-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({
    name: 't', gate: { allow: [] },
    env: {
      baseline: [
        { id: 'engine-on', platform: 'android', key: 'engine_switch', text: '引擎总开关开启且动态规则已加载', expect: 'engineEnabled=true' },
        { id: 'const-pool', platform: 'android', text: '常量池版本非空', match: 'const_pool_ver=[1-9]\\d*' },
      ],
      override_files: { android: ['/data/local/tmp/local_override.json'] },
    },
  }));
  writeFileSync(join(dir, 'ops', 'configs.json'), JSON.stringify({
    configs: {
      'engine-off': { title: '关闭总开关（离线用例）', items: [{ key: 'engine_switch', value: 'false', kind: 'mock', why: '测总开关关闭路径' }] },
      'custom-override': { title: '使用本地覆盖文件', items: [{ key: 'local_mode', value: 'on', kind: 'mock', why: '测覆盖文件生效', override_file: '/data/local/tmp/local_override.json' }] },
    },
  }));
  const mkCase = (name, extra = {}) => writeFileSync(join(dir, 'cases', `${name}.case.json`), JSON.stringify({
    case: name, title: name, platform: 'android', classifications: { carrier: ['runtime'] },
    tree: [{ op: '触发检查', tags: { carrier: 'runtime' }, expect: [{ id: 'E1', assert: '结果正确' }] }],
    ...extra,
  }));
  mkCase('c-normal');
  mkCase('c-offline', { config: ['engine-off'] });
  mkCase('c-ov', { config: ['custom-override'] });
  ok(dir, 'plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '测', '--platform', 'android');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S1', '--change', 'a', '--reuse', 'c-normal', '--risk', 'r', '--uncovered', '无');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S2', '--change', 'b', '--reuse', 'c-offline', '--risk', 'r', '--uncovered', '无');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S3', '--change', 'c', '--reuse', 'c-ov', '--risk', 'r', '--uncovered', '无');
  ok(dir, 'plan', 'approve', 'D1', '--by', 'owner', '--quote', '可以');

  // 1. 普通用例：必须核对两条基线 + 残留覆盖文件
  ok(dir, 'run', 'c-normal', '--demand', 'D1');
  const rNorm = readdirSync(join(dir, 'runs')).find(x => x.includes('c-normal'));
  const rdNorm = join(dir, 'runs', rNorm);
  mkdirSync(join(rdNorm, 'evidence'), { recursive: true });
  mkdirSync(join(rdNorm, 'shots'), { recursive: true });
  writeFileSync(join(rdNorm, 'shots', 'app-01-home.png'), Buffer.alloc(512, 1));
  writeFileSync(join(rdNorm, 'shots', 'app-01-home.json'), JSON.stringify({ kind: 'process_shot', platform: 'android', at: new Date().toISOString() }));
  ok(dir, 'record', rNorm, '--step', 'n1', '--evidence', 'shots/app-01-home.png');
  writeFileSync(join(rdNorm, 'evidence', 'page.txt'), '页面顶部：你好\n');
  const dueNorm = JSON.parse(ok(dir, 'pre', rNorm, '--json').stdout).due.map(d => d.key);
  assert.deepEqual(dueNorm, ['base:engine-on', 'base:const-pool', 'override:/data/local/tmp/local_override.json']);
  // 未核完拒收 pass
  assert.match(pass(dir, rNorm).stderr, /base:engine-on/);

  // 模拟被另一会话清成空墓碑：engineEnabled=false → --evidence --all 检出 unmatched，不放行
  writeFileSync(join(rdNorm, 'evidence', 'diag-dirty.txt'), 'engineEnabled=false\nconst_pool_ver=0\nls: /data/local/tmp/local_override.json: No such file or directory\n');
  const dirty = JSON.parse(ok(dir, 'pre', rNorm, '--evidence', 'evidence/diag-dirty.txt', '--all', '--json').stdout);
  assert.deepEqual(dirty.matched.map(x => x.key), ['override:/data/local/tmp/local_override.json']);
  assert.deepEqual(dirty.unmatched.map(x => x.key), ['base:engine-on', 'base:const-pool']);
  assert.notEqual(pass(dir, rNorm).status, 0, '基线被污染时不放行 pass');

  // 恢复基线后一份综合诊断文件一次性核完剩余全部项
  writeFileSync(join(rdNorm, 'evidence', 'diag-ok.txt'), 'engineEnabled=true\nconst_pool_ver=42\n');
  const clean = JSON.parse(ok(dir, 'pre', rNorm, '--evidence', 'evidence/diag-ok.txt', '--all', '--json').stdout);
  assert.deepEqual(clean.matched.map(x => x.key), ['base:engine-on', 'base:const-pool']);
  assert.deepEqual(clean.due, []);
  const pOk = pass(dir, rNorm);
  assert.equal(pOk.status, 0, pOk.stderr);

  // 2. 离线用例声明了 engine_switch=false：base:engine-on 自动让位，改为核 cfg:engine-off:engine_switch；base:const-pool 照旧保留
  ok(dir, 'run', 'c-offline', '--demand', 'D1');
  const rOff = readdirSync(join(dir, 'runs')).find(x => x.includes('c-offline'));
  const dueOff = JSON.parse(ok(dir, 'pre', rOff, '--json').stdout).due.map(d => d.key);
  assert.deepEqual(dueOff, ['base:const-pool', 'override:/data/local/tmp/local_override.json', 'cfg:engine-off:engine_switch']);

  // 3. 显式声明 override_file 的用例跳过对应残留覆盖文件检查
  ok(dir, 'run', 'c-ov', '--demand', 'D1');
  const rOv = readdirSync(join(dir, 'runs')).find(x => x.includes('c-ov'));
  const dueOv = JSON.parse(ok(dir, 'pre', rOv, '--json').stdout).due.map(d => d.key);
  assert.ok(!dueOv.includes('override:/data/local/tmp/local_override.json'));
  assert.ok(dueOv.includes('cfg:custom-override:local_mode'));
});

test('多臂配置分支核对：核对臂 A 放行臂 A 断言且不卡死在互斥臂 B；切到臂 B 自动作废臂 A 互斥记录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-pre-arm-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(dir, 'ops', 'configs.json'), JSON.stringify({
    configs: {
      'sw-on': { title: '开关开', items: [{ key: 'feature_flag', value: 'true', kind: 'mock', why: '正臂' }] },
      'sw-off': { title: '开关关', items: [{ key: 'feature_flag', value: 'false', kind: 'mock', why: '反臂' }] },
    },
  }));
  writeFileSync(join(dir, 'cases', 'c-arms.case.json'), JSON.stringify({
    case: 'c-arms', title: '正反两臂', platform: 'web', classifications: { carrier: ['web'] },
    tree: [
      { op: '正臂触发', config: ['sw-on'], tags: { carrier: 'web' }, expect: [{ id: 'E1', assert: '开态生效' }] },
      { op: '反臂触发', config: ['sw-off'], tags: { carrier: 'web' }, expect: [{ id: 'E2', assert: '关态不生效' }] },
    ],
  }));
  ok(dir, 'plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '测', '--platform', 'web');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S1', '--change', 'a', '--reuse', 'c-arms', '--risk', 'r', '--uncovered', '无');
  ok(dir, 'plan', 'approve', 'D1', '--by', 'owner', '--quote', '可以');
  ok(dir, 'run', 'c-arms', '--demand', 'D1');
  const run = readdirSync(join(dir, 'runs'))[0], rd = join(dir, 'runs', run);
  mkdirSync(join(rd, 'evidence'), { recursive: true });
  mkdirSync(join(rd, 'shots'), { recursive: true });
  writeFileSync(join(rd, 'shots', 'app-01-home.png'), Buffer.alloc(512, 1));
  writeFileSync(join(rd, 'shots', 'app-01-home.json'), JSON.stringify({ kind: 'process_shot', platform: 'web', at: new Date().toISOString() }));
  ok(dir, 'record', run, '--step', 'n1', '--evidence', 'shots/app-01-home.png');
  writeFileSync(join(rd, 'evidence', 'out.txt'), '触发成功：ok\n');

  // 初始只要求第一个分支（不互斥地同时要 true 和 false）
  const due0 = JSON.parse(ok(dir, 'pre', run, '--json').stdout).due;
  assert.deepEqual(due0.map(d => d.key), ['cfg:sw-on:feature_flag']);

  // 核过 sw-on 后：next 放行 E1、暂缓 E2；E1 可 pass，E2 仍被 preGate 拦
  writeFileSync(join(rd, 'evidence', 'arm-on.txt'), '{"feature_flag": true}\n');
  ok(dir, 'pre', run, '--cfg', 'sw-on:feature_flag', '--evidence', 'evidence/arm-on.txt');
  const cs1 = cards(dir);
  assert.ok(cs1.some(c => c.kind === 'expect_todo' && c.expect === 'E1'), '臂 A 已就绪，应放行 E1');
  assert.ok(!cs1.some(c => c.kind === 'expect_todo' && c.expect === 'E2'), '臂 B 未核对，暂缓 E2');
  const rE1 = ak(dir, 'record', run, '--expect', 'E1', '--status', 'pass', '--evidence', 'evidence/out.txt', '--quote', '触发成功：ok', '--actual', '开态生效');
  assert.equal(rE1.status, 0, rE1.stderr);
  assert.notEqual(ak(dir, 'record', run, '--expect', 'E2', '--status', 'pass', '--evidence', 'evidence/out.txt', '--quote', '触发成功：ok', '--actual', '关态不生效').status, 0);

  // E1 完成后，next 自动切到要求核对臂 B（sw-off）
  const cs2 = cards(dir);
  const preCard = cs2.find(c => c.kind === 'pre_due');
  assert.ok(preCard && preCard.items.includes('cfg:sw-off:feature_flag'), JSON.stringify(cs2));

  // 核对 sw-off 后：互斥的 sw-on 自动作废，E2 放行
  writeFileSync(join(rd, 'evidence', 'arm-off.txt'), 'feature_flag=false\n');
  ok(dir, 'pre', run, '--cfg', 'sw-off:feature_flag', '--evidence', 'evidence/arm-off.txt');
  const saved = JSON.parse(readFileSync(join(rd, 'result.json'), 'utf8'));
  assert.equal(saved.pre['cfg:sw-on:feature_flag'], undefined, '互斥旧臂记录应作废');
  assert.equal(saved.pre['cfg:sw-off:feature_flag'].ok, true);
  assert.equal(ak(dir, 'record', run, '--expect', 'E2', '--status', 'pass', '--evidence', 'evidence/out.txt', '--quote', '触发成功：ok', '--actual', '关态不生效').status, 0);
});

test('跨会话设备污染检测：另一会话动过同一台设备后，早于污染时间的核对立刻标 stale 并带来源告警', async () => {
  const { dir, run, rd } = setup();
  const f = join(rd, 'result.json');
  const r = JSON.parse(readFileSync(f, 'utf8'));
  r.device = { key: 'avd:demo-emu', udid: 'emulator-5554', platform: 'android', claimed_at: new Date(Date.now() - 60_000).toISOString() };
  writeFileSync(f, JSON.stringify(r));
  writeFileSync(join(rd, 'evidence', 'login.txt'), 'account=tester\n');
  ok(dir, 'pre', run, '--item', '0', '--evidence', 'evidence/login.txt', '--quote', 'account=tester');

  // 往隔离 HOME 下的 device-ops.jsonl 写入另一会话对同设备的清理/写配置操作（时间晚于刚才的核对）
  const opsFile = join(dir, '.config', 'acceptkit', 'device-ops.jsonl');
  mkdirSync(join(dir, '.config', 'acceptkit'), { recursive: true });
  writeFileSync(opsFile, JSON.stringify({
    at: new Date(Date.now() + 2000).toISOString(),
    session: 'other-session-999',
    project: 'other-proj',
    run: '2026-12-02-offline-r1',
    device: 'avd:demo-emu',
    address: 'emulator-5554',
    args: 'shell rm -f /data/data/demo/config.blk',
  }) + '\n');

  const preJson = JSON.parse(ok(dir, 'pre', run, '--json').stdout);
  assert.equal(preJson.due.length, 1);
  assert.equal(preJson.due[0].why, 'stale');
  assert.equal(preJson.due[0].contaminated_by.run, '2026-12-02-offline-r1');
  assert.ok(preJson.contamination?.some(x => x.includes('2026-12-02-offline-r1')));
  // preGate 也会拒绝写入并点名污染来源
  assert.match(pass(dir, run).stderr, /跨会话\/跨运行改动[\s\S]*2026-12-02-offline-r1/);
});

test('pre --check：自动跑基线 check.cmd 并把原始输出落盘成证据（过与不过都如实记录）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-pre-auto-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({
    name: 't', gate: { allow: [] },
    env: {
      baseline: [
        { id: 'probe-ok', text: '基线 A 成立', expect: 'READY=1', check: { cmd: 'echo "READY=1"' } },
        { id: 'probe-bad', text: '基线 B 成立', expect: 'ENABLED=true', check: { cmd: 'echo "ENABLED=false"' } },
      ],
    },
  }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({
    case: 'c1', title: '自动核对', platform: 'web', classifications: { carrier: ['web'] },
    tree: [{ op: '读页面', tags: { carrier: 'web' }, expect: [{ id: 'E1', assert: '页面正常' }] }],
  }));
  ok(dir, 'plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '测', '--platform', 'web');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S1', '--change', 'a', '--reuse', 'c1', '--risk', 'r', '--uncovered', '无');
  ok(dir, 'plan', 'approve', 'D1', '--by', 'owner', '--quote', '可以');
  ok(dir, 'run', 'c1', '--demand', 'D1');
  const run = readdirSync(join(dir, 'runs'))[0], rd = join(dir, 'runs', run);

  const res = JSON.parse(ok(dir, 'pre', run, '--check', '--json').stdout);
  assert.deepEqual(res.checked.map(x => x.key), ['base:probe-ok']);
  assert.deepEqual(res.failed.map(x => x.key), ['base:probe-bad']);
  assert.ok(res.evidence && existsSync(join(rd, res.evidence)), '自动检查的原始输出应落盘为运行证据');
  assert.deepEqual(res.due.map(d => [d.key, d.why]), [['base:probe-bad', 'failed']]);
});

