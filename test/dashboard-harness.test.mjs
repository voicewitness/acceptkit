// 看板 AI Verification Harness 关键不变量回归测试：
// 1. 同一用例在 surface.reuse / surface.new 或跨改动面重复出现时不重复计数、不重复渲染
// 2. 缺证据（gap）保留为「证据不全」，绝不降级成待测或通过
// 3. 截图证据 chip 可点开灯箱（code.ev.shot.open[data-img]），且灯箱层级高于顶栏
// 4. 用例详情页的结论树反映最新运行结果，不再恒显示「待测」
// 5. 需求页「等你处理」支持原位展开拍板与答复，同类阻塞展开全部 blocker ID 计数与提交
// 6. 顶栏更新条挂在 .top 内不遮挡 ⌘K；卡片种类中文名覆盖 CARD_KINDS
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CARD_KINDS } from '../core/cards.mjs';
import * as CR from '../core/case-review.mjs';
import { caseInputs } from '../core/input-source.mjs';
import { surfacesOfCase } from '../core/plan-gate.mjs';
import { saveReviewItems, saveLeases } from '../core/store/db.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'acceptkit.mjs');
const DASH = join(ROOT, 'core', 'dashboard.mjs');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('看板去重计数、gap 证据不全、截图芯片、用例结论树、原位拍板与同类阻塞全量提交', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-dash-harness-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 'harness-test', gate: { allow: [] } }));

  // c1：2 条断言，带结论树；E1 带截图通过，E2 记 pass 但缺证据（gap）
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({
    case: 'c1',
    title: '启动链装配与状态检查',
    platform: 'ios',
    classifications: { carrier: ['app'] },
    preconditions: ['冷启动应用'],
    claims: [
      { id: 'CL1', text: '启动链照常装配' },
      { id: 'CL2', text: '状态上报字段齐全' },
    ],
    tree: [{
      op: '打开诊断台看装配结果',
      tags: { carrier: 'app' },
      expect: [
        { id: 'E1', claim: 'CL1', assert: '新链装配快照 accepted=YES', check: '核对快照行' },
        { id: 'E2', claim: 'CL2', assert: '上报字典里包含 used_time 字段', via: 'diag', check: '核对日志输出' },
      ],
    }],
  }));

  // c2：2 条断言，全部卡住并合并为同一条阻塞问题
  writeFileSync(join(dir, 'cases', 'c2.case.json'), JSON.stringify({
    case: 'c2',
    title: '访客模式登录与 设备标识 检查',
    platform: 'ios',
    classifications: { carrier: ['app'] },
    preconditions: ['已登录访客模式账号'],
    tree: [{
      op: '切到访客模式读 设备标识',
      tags: { carrier: 'app' },
      shows: ['首页'],
      expect: [
        { id: 'K1', assert: '访客模式装配正常', check: '查诊断台' },
        { id: 'K2', assert: '访客模式读 设备标识 全零', check: '查读数' },
      ],
    }],
  }));

  const ak = (...a) => {
    const r = spawnSync(process.execPath, [BIN, ...a], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir },
    });
    assert.equal(r.status, 0, `${a.join(' ')}\n${r.stderr}`);
    return r;
  };

  ak('plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '删段稳定性验收', '--platform', 'ios');
  // 故意把 c1 同时放进 S1 的 reuse 与 S2 的 reuse，检验去重计数
  ak('plan', 'add-case', 'D1', '--surface', 'S1', '--change', '删掉老引擎启动装配段', '--reuse', 'c1', '--risk', '冷启崩溃', '--uncovered', '离线降级');
  ak('plan', 'add-case', 'D1', '--surface', 'S2', '--change', '访客模式规则表移除', '--reuse', 'c2', '--risk', '设备标识 泄露', '--uncovered', '网络改写');
  ak('plan', 'finding', 'D1', '--what', '这两处是否需要补测', '--kind', 'spec_unclear', '--impact', '只影响访客模式边界',
    '--why', '文档未说明', '--option', '先问 owner => 不补用例', '--option', '直接补测 => 多一条用例',
    '--recommend', '先问 owner：最省时', '--decide', '这两处先问 owner 还是直接补测？');
  ak('plan', 'approve', 'D1', '--by', 'owner', '--quote', '同意');

  // 人造 S1 同时在 reuse & new 里重复引用 c1（模拟真实数据里发生过的重复引用）
  const planPath = join(dir, 'state', 'plans', 'D1.json');
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));
  plan.surfaces[0].new = ['c1'];
  plan.notices = [{ at: '2026-12-01T10:00:00Z', case: 'c1', tier: 'scope', rules: ['R1'], changes: ['调整 E2 取证点'], why: '实跑后调整取证点' }];
  writeFileSync(planPath, JSON.stringify(plan, null, 2));

  // 运行 c1：E1 带 observe UI 截图机判通过；E2 记 pass 但缺证据（gap）
  const r1Dir = join(dir, 'runs', '2026-12-01-c1-r1');
  mkdirSync(join(r1Dir, 'shots'), { recursive: true });
  mkdirSync(join(r1Dir, 'evidence'), { recursive: true });
  writeFileSync(join(r1Dir, 'shots', 'obs-E1.ui.png'), TINY_PNG);
  writeFileSync(join(r1Dir, 'shots', 'obs-E1.ui.png.json'), JSON.stringify({ kind: 'ui_observe' }));
  writeFileSync(join(r1Dir, 'evidence', 'e1.txt'), 'accepted=YES\n');
  writeFileSync(join(r1Dir, 'result.json'), JSON.stringify({
    run: '2026-12-01-c1-r1',
    case: 'c1',
    run_seq: 1,
    session: 's1',
    demand: { id: 'D1' },
    platform: 'ios',
    device: { udid: 'sim-1' },
    started_at: '2026-12-01T10:00:00Z',
    results: {
      E1: {
        status: 'pass',
        actual: 'accepted=YES, 51/55 units',
        evidence: ['shots/obs-E1.ui.png', 'evidence/e1.txt'],
      },
      E2: {
        status: 'pass',
        actual: '日志还没补齐',
        evidence: [],
      },
    },
    timeline: [{ id: 'E1', how: 'observe' }],
    steps: { '0': { shots: ['shots/obs-E1.ui.png'] } },
  }, null, 2));

  // 运行 c2：K1 和 K2 同时卡在同一阻塞问题上
  const r2Dir = join(dir, 'runs', '2026-12-01-c2-r1');
  mkdirSync(r2Dir, { recursive: true });
  writeFileSync(join(r2Dir, 'result.json'), JSON.stringify({
    run: '2026-12-01-c2-r1',
    case: 'c2',
    run_seq: 1,
    session: 's1',
    demand: { id: 'D1' },
    platform: 'ios',
    device: { udid: 'sim-1' },
    started_at: '2026-12-01T10:05:00Z',
    results: {
      K1: { status: 'blocked', actual: '访客 账号登录限流 频控' },
      K2: { status: 'blocked', actual: '访客 账号登录限流 频控' },
    },
  }, null, 2));

  // 写入 state/blockers/D1.jsonl 并通过 CLI 补齐提问：B1 与 B2 有相同问题，应合并成一组但计数为 2 条断言且 data-b="B1,B2"
  mkdirSync(join(dir, 'state', 'blockers'), { recursive: true });
  writeFileSync(
    join(dir, 'state', 'blockers', 'D1.jsonl'),
    [
      JSON.stringify({ id: 'B1', run: '2026-12-01-c2-r1', case: 'c2', expect: 'K1', kind: 'dependency', unlock: '申请 访客 限流放行', reported: true, raised_at: '2026-12-01T10:06:00Z' }),
      JSON.stringify({ id: 'B2', run: '2026-12-01-c2-r1', case: 'c2', expect: 'K2', kind: 'dependency', unlock: '申请 访客 限流放行', reported: true, raised_at: '2026-12-01T10:06:00Z' }),
    ].join('\n') + '\n',
  );
  for (const id of ['B1', 'B2']) {
    ak('blockers', 'D1', '--set', id, '--ask', '访客 限流放行：你发我链接还是直接提交 DID？', '--why-you', '服务端限流 频控，需要你协助豁免', '--option', '你发我链接 => 我去申请豁免', '--option', '你直接提交 DID => 你发完我立即重测', '--recommend', '你发我链接：最快', '--not-mine', '服务端限流放行只有 owner 能操作');
  }

  const out = join(dir, 'board.html');
  const b = spawnSync(process.execPath, [DASH, out, '--evidence-base', '/p/test/evidence'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir },
  });
  assert.equal(b.status, 0, b.stderr);
  const html = readFileSync(out, 'utf8');
  assert.doesNotMatch(html, /\[object Object\]/);

  const d1Start = html.indexOf('<section class="panel" data-k="D1"');
  const d1End = html.indexOf('</section>', d1Start);
  const d1 = html.slice(d1Start, d1End);

  // 1. 去重后总计 4 条断言（c1 的 E1/E2 + c2 的 K1/K2），不是 6 条
  assert.match(d1, /<b>4<\/b><span>\/ 4 条已执行/, '重复引用的 c1 不应被重复计入总数');
  assert.equal((d1.match(/href="#run=case:c1" title="用例详情"/g) || []).length, 1, '按改动面视图里 c1 只渲染一次');

  // 2. gap 保留为「证据不全」，不伪装成通过或待测
  assert.match(d1, /证据不全<b>1<\/b>/, '执行总览应单列「证据不全 1」');
  assert.match(d1, /证据不全 1/, 'c1 用例徽标应体现证据不全');
  assert.match(d1, /证据缺口：没有任何证据/, '步骤图应直接展示缺口原因');

  // 3. 截图 chip 可直接点开灯箱，灯箱 z-index 高于顶栏
  assert.match(d1, /<code class="ev shot open" data-img="[^"]+"/, '截图证据应渲染为可点击灯箱 chip');
  assert.match(html, /#lb\{[^}]*z-index:80/, '灯箱层级应高于顶栏');

  // 4. 默认视图是「按改动面」，无 configset 时不渲染多余的「按配置」tab；改动面展示稳定性边界
  assert.match(d1, /<button class="eb-v on" data-v="tree">按改动面<\/button>/, '默认应停留在按改动面视图');
  assert.doesNotMatch(d1, /data-v="cfg"/, '无 configset 时不应出现空的按配置 tab');
  assert.match(d1, /坏了会怎样<\/b> 冷启崩溃[\s\S]*没覆盖<\/b> 离线降级/, '改动面应直接显示稳定性边界');
  assert.match(d1, /怎么判的：机判 <b>1<\/b>/, '应展示机判与手记占比');

  // 5. 原位拍板与同类阻塞全量提交
  assert.match(d1, /class="[^"]*\bdz dz-inline\b[^"]*"[^>]*data-f="F1"/, 'finding 应能在需求页原位展开拍板');
  assert.match(d1, /卡住 1 条用例、2 条断言/, '合并阻塞应按展开后的真实断言数计数');
  assert.match(d1, /class="ak"[^>]*data-b="B1,B2"/, '合并阻塞表单 data-b 应包含全部 blocker ID');
  assert.match(d1, /AI 自动改范围 1 处/, 'Harness 状态条应直显 AI 自动改范围记录');

  // 6. 用例详情页结论树反映最新运行结果（通过 1），不再恒显示「待测」
  const c1Start = html.indexOf('<section class="panel" data-k="case:c1"');
  const c1End = html.indexOf('</section>', c1Start);
  const c1Panel = html.slice(c1Start, c1End);
  assert.match(c1Panel, /启动链照常装配[\s\S]*通过 1/, '用例详情结论树应反映最新运行通过状态');

  // 7. 顶栏与暗色表格样式回归保护
  assert.match(html, /color-scheme:dark/, '暗色模式应声明 color-scheme:dark');
  assert.match(html, /topEl&&kbtn\)topEl\.insertBefore\(chip,kbtn\)/, '更新提示条应嵌入顶栏而非悬浮遮挡 ⌘K');
});

test('KIND_CN 覆盖所有会在队列里展示的 CARD_KINDS', () => {
  const src = readFileSync(DASH, 'utf8');
  const m = src.match(/const KIND_CN = \{([\s\S]*?)\};/);
  assert.ok(m, 'dashboard.mjs 应定义 KIND_CN');
  const defined = new Set([...m[1].matchAll(/([a-z_]+)\s*:/g)].map(x => x[1]));
  const nonQueueKinds = new Set(['device', 'expect', 'step', 'shot', 'finding', 'plan', 'blocker', 'report', 'review_pack', 'context']);
  const missing = Object.keys(CARD_KINDS).filter(k => !nonQueueKinds.has(k) && !defined.has(k));
  assert.deepEqual(missing, [], `这些 CARD_KINDS 缺少 KIND_CN 中文名: ${missing.join(', ')}`);
});

test('结构化稳定性边界：plan uncovered 校验、闭环状态流转与看板边界区块渲染', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-uncovered-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 'bound-test', gate: { allow: [] } }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({
    case: 'c1',
    title: '访客模式网络检查',
    platform: 'ios',
    classifications: { carrier: ['app'] },
    tree: [{ op: '启动并检查', tags: { carrier: 'app' }, expect: [{ id: 'E1', assert: '冷启不崩溃' }] }],
  }));

  const runAk = (...a) => spawnSync(process.execPath, [BIN, ...a], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir },
  });
  const ok = (...a) => { const r = runAk(...a); assert.equal(r.status, 0, `${a.join(' ')}\n${r.stderr}`); return r; };

  ok('plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '边界测试', '--platform', 'ios');
  ok('plan', 'add-case', 'D1', '--surface', 'S1', '--change', '删掉 访客 老规则表', '--reuse', 'c1', '--risk', '访客 管控失效');
  ok('plan', 'finding', 'D1', '--what', '切访客模式空窗期内是否接受无管控', '--kind', 'design_gap', '--impact', '切模式后数秒内无管控',
    '--why', '老链路已删且新链只接冷启', '--option', '接受空窗 => 合码不改代码', '--option', '补热切换 => 延后合码',
    '--recommend', '接受空窗：影响极短', '--decide', '切访客模式后的空窗期接受无管控还是补新链？');

  // 闸门校验：other_proof 缺 ref、finding 引用不存在、accepted_risk 由执行者自签均应拒收
  assert.notEqual(runAk('plan', 'uncovered', 'D1', '--surface', 'S1', '--what', '网络改写', '--disposition', 'other_proof').status, 0);
  assert.notEqual(runAk('plan', 'uncovered', 'D1', '--surface', 'S1', '--what', '未知挂接', '--disposition', 'finding', '--ref', 'F9').status, 0);
  assert.notEqual(runAk('plan', 'uncovered', 'D1', '--surface', 'S1', '--what', '自签风险', '--disposition', 'accepted_risk', '--by', 'executor', '--quote', '同意').status, 0);

  // 正确登记 3 条不同去向：他处兜底（已闭环）、挂 F1（未闭环）、能力缺口（未闭环）
  ok('plan', 'uncovered', 'D1', '--surface', 'S1', '--what', '访客 网络改写与丢弃', '--disposition', 'other_proof', '--ref', 'MR#idfa-migration');
  ok('plan', 'uncovered', 'D1', '--surface', 'S1', '--what', '切 访客 到重启窗口内行为', '--disposition', 'finding', '--ref', 'F1', '--impact', '窗口数秒内无管控');
  ok('plan', 'uncovered', 'D1', '--surface', 'S1', '--what', '窗口内网络出口抓包', '--disposition', 'capability_gap', '--impact', '当前缺网络出口观测配方');

  const before = JSON.parse(ok('plan', 'uncovered', 'D1', '--json').stdout);
  assert.equal(before.open, 2, '挂未决 F1 + 能力缺口应算 2 处未收口盲区');
  assert.equal(before.closed, 1, 'other_proof 应算 1 处已兜底');

  const out1 = join(dir, 'board1.html');
  assert.equal(spawnSync(process.execPath, [DASH, out1], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } }).status, 0);
  const h1 = readFileSync(out1, 'utf8');
  assert.match(h1, /未收口盲区 2 处 · 已兜底 1/, 'Harness 状态条应直显未收口盲区与已兜底计数');
  assert.match(h1, /他处兜底 · MR#idfa-migration/, '改动面下应渲染结构化他处兜底标签');
  assert.match(h1, /待拍板 · F1/, '改动面下应渲染挂接 F1 的待拍板标签');
  assert.match(h1, /id="bound-D1"[^>]*open/, '有未收口盲区时边界区块默认展开');

  // F1 拍板 + owner 签字放行 U3 → 全部闭环
  ok('plan', 'decide', 'D1', '--finding', 'F1', '--by', 'owner', '--quote', '接受窗口');
  assert.notEqual(runAk('plan', 'uncovered', 'D1', '--surface', 'S1', '--accept', 'U3', '--by', 'agent', '--quote', '跳过').status, 0);
  ok('plan', 'uncovered', 'D1', '--surface', 'S1', '--accept', 'U3', '--by', 'owner', '--quote', '本轮先接受，下周补抓包');

  const after = JSON.parse(ok('plan', 'uncovered', 'D1', '--json').stdout);
  assert.equal(after.open, 0, 'F1 拍板且 U3 签字放行后未收口盲区应清零');
  assert.equal(after.closed, 3, '全部 3 条均已闭环');

  const out2 = join(dir, 'board2.html');
  assert.equal(spawnSync(process.execPath, [DASH, out2], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } }).status, 0);
  const h2 = readFileSync(out2, 'utf8');
  assert.match(h2, /边界已闭环 3 处/, '全部闭环后状态条应转为绿色闭环提示');
  assert.match(h2, /已签放行 · owner/, '应展示 owner 签字放行标签');
});

test('执行精度：弱通过分层、assessRunPost 读法漂移/装置噪音浮出与 --why-manual 升级闭环', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-precision-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 'prec-test', gate: { allow: [] } }));
  writeFileSync(join(dir, 'ops', 'registry.json'), JSON.stringify({
    ops: {
      op_a: { kind: 'observe', title: '读法 A', input: 'real', platforms: { web: { exec: 'json-file', strength: 'S2' } } },
      op_b: { kind: 'observe', title: '读法 B', input: 'real', platforms: { web: { exec: 'json-file', strength: 'S2' } } },
    },
  }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({
    case: 'c1',
    title: '精度检验用例',
    platform: 'web',
    input: 'real',
    classifications: { carrier: ['web'] },
    tree: [{
      op: '触发并校验',
      input: 'real',
      tags: { carrier: 'web' },
      expect: [
        { id: 'E1', assert: '机判换了读法', via: 'diag', observe: { op: 'op_a', checks: [{ pick: 'ok', predicate: { eq: true } }] } },
        { id: 'E2', assert: '手记待升机判', via: 'diag' },
      ],
    }],
  }));

  const runAk = (...a) => spawnSync(process.execPath, [BIN, ...a], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir },
  });
  const ok = (...a) => { const r = runAk(...a); assert.equal(r.status, 0, `${a.join(' ')}\n${r.stderr}`); return r; };

  ok('plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '精度测试', '--platform', 'web');
  ok('plan', 'add-case', 'D1', '--surface', 'S1', '--change', '改动面', '--reuse', 'c1', '--risk', '逻辑回归', '--uncovered', '无');
  ok('plan', 'approve', 'D1', '--by', 'owner', '--quote', '批准');

  const rDir = join(dir, 'runs', '2026-12-01-c1-r1');
  mkdirSync(join(rDir, 'evidence'), { recursive: true });
  mkdirSync(join(rDir, 'shots'), { recursive: true });
  writeFileSync(join(rDir, 'evidence', 'a.txt'), 'ok=true\n');
  writeFileSync(join(rDir, 'evidence', 'b.txt'), 'manual-ok\n');
  writeFileSync(join(rDir, 'shots', 'app-01.png'), Buffer.alloc(512, 1));
  writeFileSync(join(rDir, 'shots', 'app-01.png.json'), JSON.stringify({ kind: 'process_shot', platform: 'web', at: '2026-12-01T10:00:00Z' }));
  writeFileSync(join(rDir, 'result.json'), JSON.stringify({
    run: '2026-12-01-c1-r1',
    case: 'c1',
    run_seq: 1,
    session: 's1',
    demand: { id: 'D1' },
    platform: 'web',
    started_at: '2026-12-01T10:00:00Z',
    apparatus: [{ at: '1' }, { at: '2' }, { at: '3' }],
    results: {
      E1: {
        status: 'pass',
        actual: 'ok=true',
        evidence: ['evidence/a.txt'],
        observed: { op: 'op_b', exec: 'diag', at: '2026-12-01T10:01:00Z' },
      },
      E2: {
        status: 'todo',
        actual: '',
        evidence: [],
      },
    },
    reviews: {
      'E1::evidence/a.txt': { state: 'ok', by: 'machine' },
    },
    timeline: [{ id: 'E1', how: 'observe' }],
  }, null, 2));

  // 通过 CLI record --why-manual no_recipe_yet 记下 E2，再人工补盲审 ok 以便出 report_due 与 observe_upgrade_due
  ok('record', '2026-12-01-c1-r1', '--expect', 'E2', '--status', 'pass', '--actual', '手工核对通过', '--evidence', 'evidence/b.txt', '--why-manual', 'no_recipe_yet');
  const resAfter = JSON.parse(readFileSync(join(rDir, 'result.json'), 'utf8'));
  assert.equal(resAfter.results.E2.why_manual, 'no_recipe_yet', 'record --why-manual 应落盘');
  // 模拟已完成盲审（且 E2 走 legacy-exempt/diag 或只看 next 卡片，此处直接验证 observe_upgrade_due 存在且不挡 report_due）
  resAfter.reviews['E2::evidence/b.txt'] = { state: 'ok', by: 'blind' };
  resAfter.demand = { id: 'D1', migrated: true };
  writeFileSync(join(rDir, 'result.json'), JSON.stringify(resAfter, null, 2));

  const nextJson = JSON.parse(ok('next', 'D1', '--json').stdout);
  const kinds = (nextJson.cards || nextJson).map(x => x.kind);
  assert.ok(kinds.includes('report_due'), `observe_upgrade_due 不应挡住 report_due（实际：${kinds.join(', ')}）`);
  assert.ok(kinds.includes('observe_upgrade_due'), `标了 no_recipe_yet 应派生 observe_upgrade_due 卡片（实际：${kinds.join(', ')}）`);

  const out = join(dir, 'board.html');
  assert.equal(spawnSync(process.execPath, [DASH, out], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } }).status, 0);
  const html = readFileSync(out, 'utf8');
  const d1Start = html.indexOf('<section class="panel" data-k="D1"');
  const d1 = html.slice(d1Start, html.indexOf('</section>', d1Start));

  assert.match(d1, /换读法 1 处/, 'Harness 状态条应浮出读法漂移');
  assert.match(d1, /装置抖动 1 条/, 'Harness 状态条应浮出装置故障 ≥3 次的噪声告警');
  assert.match(d1, /待升机判 1 条/, 'Harness 状态条应浮出待升机判断言数');
  // 互斥计数：2 条断言全为弱通过时，总览图例与用例头都应拆成「通过 0 + 弱通过 2」，不再出现「通过 2」「弱通过 2」并列造成 4 条错觉
  assert.match(d1, /<i class="d st-pass"><\/i>通过<b>0<\/b>[\s\S]*<i class="d st-soft"><\/i>弱通过<b>2<\/b>/, '总览图例中通过与弱通过应互斥计数');
  assert.doesNotMatch(d1, /<span class="tb pass">通过 2<\/span>/, '用例全是弱通过时不应同时渲染「通过 2」徽标');
  assert.match(d1, /<span class="tb blk"[^>]*>弱通过 2<\/span>/, '用例头应只展示互斥后的「弱通过 2」');
  assert.match(d1, /换了读法（op_a → op_b）/, '步骤图应明示读法漂移详情');
  assert.match(d1, /手记待升机判/, '步骤图应明示手记待升机判');
  assert.match(d1, /装置故障 3 次/, '用例行应展示装置故障次数');
  assert.match(d1, /<option value="soft">弱通过<\/option>/, '筛选下拉框应支持直接筛弱通过');

  // 评审未过 chip：同节点下多条预期共享相同原因时应合并去重并列明受影响预期 ID，AI 修复命令收进折叠区
  assert.match(d1, /<details class="rvchip">/, '未评审/低分用例应渲染 rvchip');
  const c1Obj = JSON.parse(readFileSync(join(dir, 'cases', 'c1.case.json'), 'utf8'));
  const opsObj = JSON.parse(readFileSync(join(dir, 'ops', 'registry.json'), 'utf8')).ops;
  const card = CR.caseCard(c1Obj, {
    ops: opsObj,
    sets: {},
    platform: CR.reviewPlatform(c1Obj),
    inputs: new Map(caseInputs(c1Obj, opsObj, {}).map(x => [x.id, x.from])),
    surfaces: surfacesOfCase(dir, 'c1'),
  });
  const eItems = card.items.filter(it => it.on === 'expect' && it.dim === 'E1');
  assert.equal(eItems.length, 2, 'c1 下 E1/E2 应各有 1 条结果产出评审项');
  saveReviewItems(dir, {
    caseName: 'c1',
    by: 'blind',
    demand: 'D1',
    card: 'test-card-1',
    rows: card.items.map(it => {
      const isBad = it.on === 'expect' && it.dim === 'E1';
      return {
        key: it.key,
        dim: it.dim,
        at: it.at,
        score: isBad ? 1 : 3,
        cap: 3,
        fp: it.fp,
        reason: isBad ? '没写哪一步触发的，看不到产出点' : '清晰可执行',
        fix: isBad ? `acceptkit clarify c1 --step "n1" --how "补齐步骤" --by blind` : '',
      };
    }),
  });
  const out2 = join(dir, 'board2.html');
  assert.equal(spawnSync(process.execPath, [DASH, out2], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } }).status, 0);
  const html2 = readFileSync(out2, 'utf8');
  const d1s2 = html2.indexOf('<section class="panel" data-k="D1"');
  const d1b = html2.slice(d1s2, html2.indexOf('</section>', d1s2));
  assert.match(d1b, /评审未过 2 处/, '合并展示后标题仍准确标出 2 处未过');
  assert.match(d1b, /<b>n1（E1、E2）<\/b> 结果由哪步产生 <b>1\/3<\/b>：没写哪一步触发的，看不到产出点/, '同节点同原因的多条预期应合并为一行并列出受影响预期 ID');
  assert.equal((d1b.match(/没写哪一步触发的，看不到产出点/g) || []).length, 1, '相同失败原因不应重复渲染多行');
  assert.match(d1b, /<details class="rv-fix"><summary class="dim">给 AI 的修复命令（1 条）<\/summary>/, '重复的 CLI 修复命令应去重并默认收起在折叠区');

  // 不可执行（unexecutable）用例：不再是无法点开的纯 span，而是可展开看原因与处理建议的 rvchip 卡片
  c1Obj.unexecutable = { why: '规则文件尚未编译产出，前置注入表缺失', at: '2026-12-01T10:05:00Z', run: '2026-12-01-c1-r1' };
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify(c1Obj, null, 2));
  const out3 = join(dir, 'board3.html');
  assert.equal(spawnSync(process.execPath, [DASH, out3], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } }).status, 0);
  const html3 = readFileSync(out3, 'utf8');
  const d1s3 = html3.indexOf('<section class="panel" data-k="D1"');
  const d1c = html3.slice(d1s3, html3.indexOf('</section>', d1s3));
  assert.match(d1c, /<details class="rvchip"><summary><span class="mm-st mm-bad">不可执行<\/span><\/summary><div class="rv-body"><div><b>为什么跑不了：<\/b>规则文件尚未编译产出，前置注入表缺失<\/div>/, '不可执行应渲染为可点开看原因的卡片');
  assert.match(d1c, /执行者会处理：[\s\S]*不需要你定/, '不可执行由执行者处理，标签只告诉 owner 结果去哪看（12-01 用户：这个我做不了决策）');
  assert.doesNotMatch(d1c, /原位处理|<form class="aw"/, '不给 owner 选项');
  assert.doesNotMatch(d1c, /acceptkit clarify/, 'owner 页面不出执行者命令');
  assert.doesNotMatch(d1c, /<span class="tk">范围<\/span>/, '「等你处理」里不出跑不了的用例');

  // 改为 inherently_manual 后，observe_upgrade_due 自动消失
  ok('record', '2026-12-01-c1-r1', '--expect', 'E2', '--status', 'pass', '--actual', '手工核对通过', '--why-manual', 'inherently_manual');
  const next2 = JSON.parse(ok('next', 'D1', '--json').stdout);
  assert.ok(!(next2.cards || next2).some(x => x.kind === 'observe_upgrade_due'), '标为 inherently_manual 后不应再出升级卡');
});

test('过期用例退役闭环：plan add-case --replaces 加新退旧、plan unexec --choice superseded --retire 与防误复用闸', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-retire-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 'retire-test', gate: { allow: [] } }));
  const mkCase = (name, title) => writeFileSync(join(dir, 'cases', `${name}.case.json`), JSON.stringify({
    case: name,
    title,
    platform: 'ios',
    classifications: { carrier: ['app'] },
    tree: [{ op: '冷启并验证', tags: { carrier: 'app' }, expect: [{ id: 'E1', assert: `${title} 断言通过` }] }],
  }));
  mkCase('old-dryrun', '旧自建 dryrun 用例');
  mkCase('old-zombie', '旧不可执行用例');
  mkCase('new-real', '新真实触发用例');

  const runAk = (...a) => spawnSync(process.execPath, [BIN, ...a], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir },
  });
  const ok = (...a) => { const r = runAk(...a); assert.equal(r.status, 0, `${a.join(' ')}\n${r.stderr}`); return r; };

  ok('plan', 'new', 'D10', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：验收形态升级', '--title', '示例需求验收', '--platform', 'ios');
  ok('plan', 'add-case', 'D10', '--surface', 'S0', '--change', '旧迁移面', '--reuse', 'old-dryrun,old-zombie', '--risk', '旧链路回归', '--uncovered', '无');

  // 1. 加新退旧：S3 新增 new-real，同时用 --replaces 把 S0 里的 old-dryrun 摘掉
  ok('plan', 'add-case', 'D10', '--surface', 'S3', '--change', '新真实触发面', '--new', 'new-real', '--replaces', 'old-dryrun', '--risk', '真实触发回归', '--uncovered', '无', '--why', 'S3 替代 S0 的自建 dryrun');
  const p1 = JSON.parse(readFileSync(join(dir, 'state', 'plans', 'D10.json'), 'utf8'));
  const s0 = p1.surfaces.find(x => x.id === 'S0');
  assert.deepEqual(s0.reuse, ['old-zombie'], 'S0 里的 old-dryrun 应被 --replaces 摘除');
  assert.equal(p1.replaced.length, 1);
  assert.equal(p1.replaced[0].old, 'old-dryrun');
  assert.deepEqual(p1.replaced[0].by, ['new-real']);

  // 2. old-zombie 标为不可执行 → 执行者定 superseded（点名替代它的 new-real）→ 移出评审单且用例资产退役
  ok('clarify', 'old-zombie', '--unexecutable', '--why', '旧注入文件已废弃不再产出，前置缺失', '--fix', '补编旧注入文件');
  ok('plan', 'unexec', 'D10', '--case', 'old-zombie', '--choice', 'superseded', '--replaced-by', 'new-real', '--why', 'new-real 验了同样的东西，旧注入文件已废弃');
  const p2 = JSON.parse(readFileSync(join(dir, 'state', 'plans', 'D10.json'), 'utf8'));
  assert.deepEqual(p2.surfaces.find(x => x.id === 'S0').reuse, [], 'superseded 应把 old-zombie 从 S0 移出');
  assert.equal(p2.unexec['old-zombie'].choice, 'superseded');
  assert.equal(p2.unexec['old-zombie'].replaced_by, 'new-real');
  const retiredCase = JSON.parse(readFileSync(join(dir, 'cases', 'old-zombie.case.json'), 'utf8'));
  assert.equal(retiredCase.retired.replaced_by, 'new-real', '用例资产应持久化 retired.replaced_by');

  // 3. 防误复用闸：后续新需求不能再 --reuse 已退役的 old-zombie
  ok('plan', 'new', 'D11', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：下个需求', '--title', '下个需求', '--platform', 'ios');
  const reuseRetired = runAk('plan', 'add-case', 'D11', '--surface', 'S1', '--change', '复用旧用例', '--reuse', 'old-zombie', '--risk', '风险', '--uncovered', '无');
  assert.notEqual(reuseRetired.status, 0, '已退役用例不应允许被后续需求 --reuse');
  assert.match(reuseRetired.stderr, /已退役.*new-real/);

  // 4. clarify --unretire 可在需要时恢复，之后又能复用
  ok('clarify', 'old-zombie', '--unretire', '--why', '临时需要重新启用做回退对照');
  ok('plan', 'add-case', 'D11', '--surface', 'S1', '--change', '复用旧用例', '--reuse', 'old-zombie', '--risk', '风险', '--uncovered', '无');
});

test('看板去歧义：用例盲审通过静默不抢实测「通过」风头、亮色不串暗绿底，需求页直显当前绑定设备', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-clarity-device-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 'ui-clarity', gate: { allow: [] } }));
  const cObj = {
    case: 'boot-std',
    title: '标准态冷启装配检查',
    platform: 'ios',
    input: 'real',
    classifications: { carrier: ['app'] },
    tree: [{ op: '冷启动应用并读取装配快照', input: 'real', tags: { carrier: 'app' }, expect: [{ id: 'E1', via: 'diag', assert: '新链照常装配' }] }],
  };
  writeFileSync(join(dir, 'cases', 'boot-std.case.json'), JSON.stringify(cObj));
  const ak = (...a) => {
    const r = spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } });
    assert.equal(r.status, 0, `${a.join(' ')}\n${r.stderr}`);
    return r;
  };
  ak('plan', 'new', 'D9', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '冷启稳定性', '--platform', 'ios');
  ak('plan', 'add-case', 'D9', '--surface', 'S1', '--change', '启动装配', '--reuse', 'boot-std', '--risk', '冷启崩溃', '--uncovered', '无');
  ak('plan', 'approve', 'D9', '--by', 'owner', '--quote', '批');

  // 给 boot-std 全部项记 3/3 盲审通过
  const card = CR.caseCard(cObj, { ops: {}, sets: {}, platform: 'ios', inputs: new Map(caseInputs(cObj, {}, {}).map(x => [x.id, x.from])), surfaces: surfacesOfCase(dir, 'boot-std') });
  saveReviewItems(dir, {
    caseName: 'boot-std',
    by: 'blind',
    demand: 'D9',
    card: 'card-pass',
    rows: card.items.map(it => ({ key: it.key, dim: it.dim, at: it.at, score: 3, cap: 3, fp: it.fp, reason: '清晰可执行', fix: '' })),
  });

  // 写入一条属于 D9 的运行 + 活跃设备租约
  const rDir = join(dir, 'runs', '2026-12-01-boot-std-r1');
  mkdirSync(join(rDir, 'evidence'), { recursive: true });
  writeFileSync(join(rDir, 'evidence', 'ok.txt'), 'accepted=YES\n');
  const now = new Date().toISOString();
  writeFileSync(join(rDir, 'result.json'), JSON.stringify({
    run: '2026-12-01-boot-std-r1',
    case: 'boot-std',
    demand: { id: 'D9' },
    platform: 'ios',
    device: { key: 'sim-demo-01', name: 'DemoPhone Pro ▸ D9' },
    results: { E1: { status: 'pass', actual: 'accepted=YES', evidence: ['evidence/ok.txt'], observed: { op: 'diag', exec: 'diag', at: now } } },
    reviews: { 'E1::evidence/ok.txt': { state: 'ok', by: 'machine' } },
  }));
  saveLeases(dir, {
    'sim-demo-01': {
      run: '2026-12-01-boot-std-r1',
      holder: '2026-12-01-D9',
      platform: 'ios',
      since: now,
      heartbeat: now,
      note: '',
    },
  });

  const out = join(dir, 'board.html');
  assert.equal(spawnSync(process.execPath, [DASH, out], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } }).status, 0);
  const html = readFileSync(out, 'utf8');
  const d9Start = html.indexOf('<section class="panel" data-k="D9"');
  const d9 = html.slice(d9Start, html.indexOf('</section>', d9Start));
  const cStart = html.indexOf('<section class="panel" data-k="case:boot-std"');
  const cPanel = html.slice(cStart, html.indexOf('</section>', cStart));

  // 1. 需求页列表行不挂「评审通过」/「用例已过审」抢「通过 1」风头；用例详情页保留「用例已过审」
  assert.doesNotMatch(d9, /评审通过|用例已过审/, '需求页用例列表行中，盲审通过应静默隐藏，不和实测「通过 1」混在一起');
  assert.match(d9, /<span class="tb pass"[^>]*>通过 1<\/span>/, '实测通过徽标清晰显示');
  assert.match(cPanel, /用例已过审/, '用例详情页应显示明确主语的「用例已过审」');
  assert.doesNotMatch(html, /:root:not\(\[data-theme=light\]\) \.mm-st\.mm-ok/, '亮色页面不应残留暗色 #12361f 覆盖规则');

  // 2. 需求页顶部状态条直接展示正在绑定的设备，且执行会话状态与设备状态明确区分
  assert.match(d9, /绑定设备：DemoPhone Pro <code>sim-demo-01<\/code>（iOS · 刚刚活跃）/, '有活跃租约时需求页顶部直显绑定设备名称、ID 与平台（ID 申请限流放行、对账要用）');
  assert.doesNotMatch(d9, /未绑定执行者/, '应替换为更清晰的「无 AI 会话在跑」，不再和绑定设备混淆');
});
