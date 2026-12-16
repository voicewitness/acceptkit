// 提问闸：要 owner 回答的事只有一个入口；项目知识里写过不问的、答过的、执行者自己的活都拒收；放行的要能拍板；待答的汇总成一张卡；聊天里直接问会被停钩子打回
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { askCheck, WAIT_OWNER, HAS_ASK_ID } from '../core/ask-gate.mjs';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');
function proj() {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-test-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(dir, 'knowledge', 'notes.md'), '## 账号\n\n- 测试账号登录（normal / km2 等 account 里登记的号）由执行者自己做：account get 取值直接喂给设备，不问 owner\n');
  writeFileSync(join(dir, 'state', 'plans', 'D1.json'), JSON.stringify({ demand: 'D1', title: '测', platform: 'android', revision: 1, surfaces: [], history: [],
    findings: [{ id: 'F1', what: '线下审计工具会拆掉在跑的引擎', decide: '这次修还是记为已知限制', decision: '记为已知限制', decided_by: 'owner' }] }));
  return dir;
}

test('该不该问：项目知识写过的、答过的、执行者自己的活拒收；要新账号、改行为放行', () => {
  const dir = proj(), plan = JSON.parse(spawnSync('cat', [join(dir, 'state/plans/D1.json')], { encoding: 'utf8' }).stdout);
  const r1 = askCheck(dir, 'D1', '能不能在共享模拟器上登录 km2 测试账号？', { plan });
  assert.equal(r1.why, 'project_rule'); assert.match(r1.msg, /knowledge\/notes\.md:3/);
  assert.equal(askCheck(dir, 'D1', '线下审计工具会拆掉在跑的引擎，这次修还是记为已知限制？', { plan }).why, 'answered');
  assert.equal(askCheck(dir, 'D1', '要不要重跑一遍这条用例？', { plan }).why, 'executor_owns');
  assert.equal(askCheck(dir, 'D1', '要不要重跑一遍这条用例？', { plan, notMine: '重跑要占用 QA 共享设备一整天，排期是 QA 的' }).ok, true);
  assert.equal(askCheck(dir, 'D1', '测试账号是你给一个，还是这条先不测？', { plan }).ok, true);
  assert.equal(askCheck(dir, 'D1', '内置策略在老链上不生效，是改产品还是缩验收范围？', { plan }).ok, true);
  // 规则管的是「登录」：问的是要不要找业务方要账号类策略的真实入口，不是一件事
  assert.equal(askCheck(dir, 'D1', '这 7 条账号类策略用 km2 测试账号也触发不了，要不要去找业务方要真实触发入口？', { plan }).ok, true);
  // 命中了项目规则、执行者确认不是：写理由放行，记下越过的是哪条
  const o = askCheck(dir, 'D1', '能不能在共享模拟器上登录 km2 测试账号？', { plan, notMine: '这台是 QA 共享机，登录会顶掉 QA 正在用的号' });
  assert.equal(o.ok, true); assert.match(o.overrode, /notes\.md:3/);
});

test('ask 命令：放行的要能拍板；拿到编号；待答汇总成一张卡；答复只认本人', () => {
  const dir = proj();
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } });
  assert.match(ak('ask', 'D1', '--question', '能不能登录 km2 测试账号？', '--kind', 'risk', '--context', 'x').stderr, /不该问 owner.*不问 owner/);
  assert.match(ak('ask', 'D1', '--question', '内置策略在老链上不生效，改产品还是缩范围？', '--kind', 'behavior').stderr, /--context[\s\S]*--option/);
  const ok = ak('ask', 'D1', '--question', '内置策略在老链上不生效，改产品还是缩范围？', '--kind', 'behavior', '--context', '调度关时老链不执行内置策略，三轮复现',
    '--why-you', '要不要修是产品范围', '--option', '修 => 本版本延期两天', '--option', '缩范围 => 报告写明老链不覆盖', '--recommend', '修：老链是降级兜底');
  assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /Q1/);
  const cards = JSON.parse(ak('next', 'D1', '--json').stdout).cards.filter(c => c.subject === 'asks');
  assert.equal(cards.length, 1); assert.match(cards[0].title, /待 owner 答 1 条（Q1）/); assert.match(cards[0].question, /1\. 修 => 本版本延期两天/);
  assert.notEqual(ak('ask', 'answer', 'D1', 'Q1', '--quote', '修').status, 0);
  assert.equal(ak('ask', 'answer', 'D1', 'Q1', '--by', 'owner', '--quote', '修吧').status, 0);
  assert.ok(!JSON.parse(ak('next', 'D1', '--json').stdout).cards.some(c => c.subject === 'asks'));
  // 同一件事答过：再问拒收
  assert.match(ak('ask', 'D1', '--question', '内置策略在老链上不生效，改产品还是缩范围？', '--kind', 'behavior', '--context', '调度关时老链不执行内置策略',
    '--why-you', 'x', '--option', 'a => b', '--option', 'c => d', '--recommend', '修吧').stderr, /Q1 已经答过/);
});

test('回复里在等 owner、没带编号：认得出', () => {
  assert.ok(WAIT_OWNER.test('访客 账号要不要我登录？等你确认'));
  assert.ok(!HAS_ASK_ID.test('等你确认'));
  assert.ok(HAS_ASK_ID.test('待答 1 条（Q1）'));
  assert.ok(!WAIT_OWNER.test('已完成 3 条，继续跑下一条'));
});

test('L1 宿主知识包的 #executor-owns 规则与 record blocked 自解闸门生效', () => {
  const base = mkdtempSync(join(tmpdir(), 'acceptkit-host-ask-'));
  const hostDir = join(base, 'hosts', 'demo-host');
  const dir = join(base, 'projects', 'p1');
  for (const d of ['knowledge']) mkdirSync(join(hostDir, d), { recursive: true });
  for (const d of ['cases', 'runs/r1', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(hostDir, 'host.json'), JSON.stringify({ id: 'demo-host', title: 'Demo Host' }));
  writeFileSync(join(hostDir, 'knowledge', 'notes.md'), '# 登录\n\n- 登录遇到频控限流（访问太频繁）由执行者自己按限流放行操作处理，不问 owner #executor-owns\n');
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 'p1', useHosts: [hostDir], gate: { allow: [] } }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', title: '登录测试', platform: 'ios', tree: [{ op: '登录', expect: [{ id: 'A1', assert: '登录成功' }] }] }));
  writeFileSync(join(dir, 'runs', 'r1', 'result.json'), JSON.stringify({ case: 'c1', run: 'r1', platform: 'ios', demand: { id: 'D1' }, case_ref: 'cases/c1.case.json', results: {} }));

  // L1 宿主规则能被 askCheck 命中
  const rHost = askCheck(dir, 'D1', '测试号登录触发频控限流，提示访问太频繁，要不要等明天重试？');
  assert.equal(rHost.ok, false);
  assert.equal(rHost.why, 'project_rule');
  assert.match(rHost.ref, /\[host:demo-host\] knowledge\/notes\.md:3/);

  // record --status blocked --blocked-kind dependency 命中宿主自解规则时拒收；带 --not-mine 放行
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } });
  const denied = ak('record', 'r1', '--expect', 'A1', '--status', 'blocked', '--blocked-kind', 'dependency',
    '--actual', '测试号登录触发频控限流，提示访问太频繁，设备未登录', '--unlock', '等服务端解除限流');
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /命中已有自解规则/);
  assert.match(denied.stderr, /\[host:demo-host\] knowledge\/notes\.md:3/);

  const allowed = ak('record', 'r1', '--expect', 'A1', '--status', 'blocked', '--blocked-kind', 'dependency',
    '--actual', '测试号登录触发频控限流，提示访问太频繁，设备未登录', '--unlock', '等待外部审批单完成',
    '--not-mine', '已按宿主限流放行操作提交工单，当前卡在外部管理员审批');
  assert.equal(allowed.status, 0, allowed.stderr);

  // 不相关外部依赖（无自解规则）正常放行
  const unrelated = ak('record', 'r1', '--expect', 'A1', '--status', 'blocked', '--blocked-kind', 'dependency',
    '--actual', '后端策略配置尚未下发到灰度环境', '--unlock', '等后端下发配置');
  assert.equal(unrelated.status, 0, unrelated.stderr);
});

test('设备调度不问需求方：挑哪台、等被占的、挪用专用机、新建设备一律拒收，--not-mine 也越不过', () => {
  const dir = proj(), plan = JSON.parse(spawnSync('cat', [join(dir, 'state/plans/D1.json')], { encoding: 'utf8' }).stdout);
  const q = '7 条用例要一台装调试包的 Android 模拟器，现在能用的都被占着或起不来，用哪台？';
  const r = askCheck(dir, 'D1', q, { plan, notMine: '专用机和新增设备是 owner 在白名单里定的，不是本 run 能定的' });
  assert.equal(r.ok, false); assert.equal(r.why, 'device_schedule'); assert.match(r.msg, /device acquire/);
  assert.equal(askCheck(dir, 'D1', '要不要新建一台 AVD 专跑本需求？', { plan }).why, 'device_schedule');
  // 说到设备但不是调度：不归这一条，照旧走别的判法
  assert.notEqual(askCheck(dir, 'D1', '真机上才有的指纹弹窗这次不测了，验收范围缩掉这一项行不行？', { plan }).why, 'device_schedule');
});
