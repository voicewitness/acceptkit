// archive export：数据包给对接方同步。内容不变版本不变、内容变了加一；--after 只给差异、manifest 永远全量；
// 展示层字段齐全；评审单内容指纹随风险文字变、与待办卡 key 里的同一个值，退回判定用的 scopeFingerprint 不受影响。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { scopeFingerprint, planFingerprint } from '../core/plan-gate.mjs';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');
const ak = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } });
const ok = (dir, ...args) => { const r = ak(dir, ...args); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`); return r; };
const json = (dir, ...args) => JSON.parse(ok(dir, ...args, '--json').stdout);
const exp = (dir, ...more) => json(dir, 'archive', 'export', 'D1', ...more);

const OPS = { ops: {
  'open-page': { title: '打开页面', human: ['在地址栏输入 {param.url}', '等页面加载完'], platforms: { web: { how: 'browser open' } } },
  'fill-name': { title: '填写名字', platforms: { web: { human: ['在「名字」框里填 {param.name}', '点「保存」'] } } },
  'read-banner': { kind: 'observe', title: '读提示条', human: ['看页面顶部提示条的文字'], platforms: { web: { exec: 'json-file' } } },
} };
const CONFIGS = { configs: { 'cfg-a': { title: '新版开关打开', items: [{ key: 'feature.new', value: true, kind: 'mock', why: '只 mock 全局开关' }] } } };
const C1 = { case: 'c1', title: '保存名字', why: '名字保存是主路径', platform: 'web', input: 'real',
  preconditions: ['已登录', { text: '账号有编辑权限', manual: { why: '看设置页' } }],
  tree: [{ op: '打开设置页', op_id: 'open-page', params: { url: 'https://example.test/settings' }, config: ['cfg-a'], children: [
    { op: '填名字并保存', op_id: 'fill-name', params: { name: '小明' }, expect: [
      { id: 'E1', assert: '提示条显示「已保存」', oracle: { from: 'requirement', cite: '需求：保存成功提示已保存' },
        observe: { op: 'read-banner', params: {}, checks: [{ pick: 'text', predicate: { eq: '已保存' } }] } },
      { id: 'E2', assert: '名字框里是「小明」', see: ['看「名字」框里的字'] },
    ] },
  ] }] };
const C2 = { case: 'c2', title: '首页可达', platform: 'web', input: 'real',
  tree: [{ op: '打开首页', expect: [{ id: 'E1', assert: '首页标题是「欢迎」' }] }, { op: '打开关于页', expect: [{ id: 'E2', assert: '关于页有版本号' }] }] };
const PLAN = { demand: 'D1', title: '名字保存', platform: 'web', revision: 1, created_at: '2026-01-01T00:00:00Z',
  surfaces: [{ id: 'S1', change: '设置页可以改名字', new: ['c1'], reuse: [], ops: [], risk: '改了名字没存上', uncovered: '批量改名' },
             { id: 'S2', change: '首页不受影响', new: [], reuse: ['c2'], ops: [] }],
  not_covered: [], history: [], code: { none: true, why: '夹具' } };

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-archive-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(dir, 'ops', 'registry.json'), JSON.stringify(OPS));
  writeFileSync(join(dir, 'ops', 'configs.json'), JSON.stringify(CONFIGS));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify(C1, null, 2));
  writeFileSync(join(dir, 'cases', 'c2.case.json'), JSON.stringify(C2));
  writeFileSync(join(dir, 'state', 'plans', 'D1.json'), JSON.stringify(PLAN, null, 1));
  return dir;
}
const edit = (f, fn) => { const j = JSON.parse(readFileSync(f, 'utf8')); fn(j); writeFileSync(f, JSON.stringify(j, null, 1)); };

test('archive export：全量导出，body 是原文件原文，sha256 = sha256(body + 换行 + view)，manifest 列全部对象', () => {
  const dir = project();
  const a = exp(dir);
  assert.equal(a.format, 'acceptkit.archive'); assert.equal(a.v, 1); assert.equal(a.demand, 'D1'); assert.equal(a.rev, 1);
  assert.deepEqual(a.files, []);
  assert.deepEqual(a.objects.map(o => [o.kind, o.key]), [['plan', 'plan'], ['case', 'c1'], ['case', 'c2']]);
  assert.equal(a.objects[0].body, readFileSync(join(dir, 'state', 'plans', 'D1.json'), 'utf8'));
  assert.equal(a.objects[1].body, readFileSync(join(dir, 'cases', 'c1.case.json'), 'utf8'), '不重新序列化');
  for (const o of a.objects) assert.equal(o.sha256, createHash('sha256').update(`${o.body}\n${o.view}`).digest('hex'));
  assert.deepEqual(a.manifest, a.objects.map(({ kind, key, sha256 }) => ({ kind, key, sha256 })));
});

test('archive export：同一内容重复导出版本不变；内容变了加一；--after 只给变了的，manifest 仍是全量；没有的版本按全量', () => {
  const dir = project();
  const a1 = exp(dir), a2 = exp(dir);
  assert.equal(a2.rev, 1, '幂等'); assert.deepEqual(a2.manifest, a1.manifest);
  assert.deepEqual(exp(dir, '--after', '1').objects, [], '没变就什么都不给');
  edit(join(dir, 'cases', 'c1.case.json'), c => { c.title = '保存名字（改）'; });
  const a3 = exp(dir);
  assert.equal(a3.rev, 2);
  const d = exp(dir, '--after', '1');
  assert.equal(d.rev, 2);
  // 评审单的内容指纹带着各用例的指纹：用例改了，评审单投影也跟着变
  assert.deepEqual(d.objects.map(o => o.key), ['plan', 'c1']);
  assert.equal(d.manifest.length, 3);
  assert.equal(exp(dir, '--after', '99').objects.length, 3, '不存在的版本：全量');
  assert.equal(exp(dir, '--after', '2').objects.length, 0);
});

test('archive export：用例展示层字段齐全 —— 阶段、新写 / 复用、断言与出处、前置（起点 + 配置集 + 前置条件）、步骤展开成人看的步骤', () => {
  const dir = project();
  const a = exp(dir);
  const v1 = JSON.parse(a.objects.find(o => o.key === 'c1').view), v2 = JSON.parse(a.objects.find(o => o.key === 'c2').view);
  assert.deepEqual(Object.keys(v1).sort(), ['case', 'expects', 'mindmap', 'oversize', 'preconditions', 'stage', 'title', 'use', 'why'].sort());
  assert.equal(v1.use, 'new'); assert.equal(v2.use, 'reuse');
  assert.equal(typeof v1.stage, 'string'); assert.ok(v1.stage.length);
  assert.equal(v1.oversize, false);
  assert.deepEqual(v1.preconditions, ['已登录', '账号有编辑权限']);
  assert.deepEqual(v1.expects, [
    { id: 'E1', assert: '提示条显示「已保存」', oracle_from: 'requirement', oracle_cite: '需求：保存成功提示已保存' },
    { id: 'E2', assert: '名字框里是「小明」' }]);
  const { pre, steps } = v1.mindmap;
  assert.equal(pre.start, '打开页面');
  // 挂了登记过的操作：标出来，页面把操作名当固定操作高亮
  assert.equal(pre.start_op, true);
  assert.deepEqual(pre.start_human, ['在地址栏输入 https://example.test/settings', '等页面加载完']);
  assert.deepEqual(pre.config, [{ id: 'cfg-a', title: '新版开关打开', items: [{ key: 'feature.new', value: 'true', kind: 'mock' }] }]);
  assert.deepEqual(pre.preconditions, v1.preconditions);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].label, '填写名字');
  assert.equal(steps[0].op, true);
  assert.equal(v2.mindmap.steps[0].op, undefined);
  assert.deepEqual(steps[0].params, { name: '小明' });
  assert.deepEqual(steps[0].human, ['在「名字」框里填 小明', '点「保存」']);
  assert.deepEqual(steps[0].expects, [
    { id: 'E1', assert: '提示条显示「已保存」', human: ['看页面顶部提示条的文字'] },
    { id: 'E2', assert: '名字框里是「小明」', human: ['看「名字」框里的字'] }]);
  assert.deepEqual(steps[0].children, []);
  // 多个根：没有单一起点，每个根各是一条步骤
  assert.equal(v2.mindmap.pre.start, '');
  assert.deepEqual(v2.mindmap.steps.map(s => [s.label, s.expects.map(e => e.id)]), [['打开首页', ['E1']], ['打开关于页', ['E2']]]);
});

test('archive export：评审单展示层 —— 版本、批准、指纹、增减、退回意见、改动面（没覆盖的点是文字）', () => {
  const dir = project();
  const pv = JSON.parse(exp(dir).objects[0].view);
  assert.match(pv.fingerprint, /^[0-9a-f]{12}$/);
  assert.deepEqual({ ...pv, fingerprint: null }, { revision: 1, fingerprint: null, approved: false,
    delta: { added: ['c1', 'c2'], removed: [] }, returned: [],
    surfaces: [{ id: 'S1', change: '设置页可以改名字', new: ['c1'], reuse: [], risk: '改了名字没存上', uncovered: '批量改名' },
               { id: 'S2', change: '首页不受影响', new: [], reuse: ['c2'] }] });
  edit(join(dir, 'state', 'plans', 'D1.json'), p => { p.returned = { by: 'owner', quote: '补一条失败的', at: '2026-01-02T00:00:00Z', revision: 1, scope: 'x' }; });
  assert.deepEqual(JSON.parse(exp(dir).objects[0].view).returned, [{ by: 'owner', quote: '补一条失败的', at: '2026-01-02T00:00:00Z' }]);
});

test('评审单指纹：风险文字改了就变、用例改了也变，退回判定用的 scopeFingerprint 不变；待办卡 key 与答复项带同一个指纹', () => {
  const base = { surfaces: [{ id: 'S1', change: 'x', new: ['c1'], reuse: [], risk: '甲' }] };
  const moved = { surfaces: [{ ...base.surfaces[0], risk: '乙' }] };
  assert.notEqual(planFingerprint(base, { c1: 'aaa' }), planFingerprint(moved, { c1: 'aaa' }));
  assert.notEqual(planFingerprint(base, { c1: 'aaa' }), planFingerprint(base, { c1: 'bbb' }));
  assert.equal(planFingerprint(base, { c1: 'aaa' }), planFingerprint({ surfaces: [{ risk: '甲', reuse: [], new: ['c1'], change: 'x', id: 'S1' }] }, { c1: 'aaa' }), '与字段顺序无关');
  assert.equal(scopeFingerprint(base), scopeFingerprint(moved));

  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-archive-card-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', title: '首页问候语', platform: 'web', input: 'real',
    classifications: { carrier: ['page'] }, tree: [{ op: '打开「首页」', tags: { carrier: 'page' }, shows: ['你好'], expect: [{ id: 'E1', assert: '页面顶部显示「你好」' }] }] }));
  ok(dir, 'plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '首页问候', '--platform', 'web');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S1', '--change', '首页加了问候语', '--reuse', 'c1', '--risk', '看不到问候', '--uncovered', '其他页');
  const card = () => json(dir, 'next', 'D1').cards.find(c => c.subject === 'plan_approval');
  const before = card().answer[0], fp1 = JSON.parse(exp(dir).objects[0].view).fingerprint;
  assert.equal(before.key, `plan:D1:v1:${fp1}`);
  assert.equal(before.fingerprint, fp1);
  edit(join(dir, 'state', 'plans', 'D1.json'), p => { p.surfaces[0].risk = '问候语显示成别的字'; });
  const after = card().answer[0], fp2 = JSON.parse(exp(dir).objects[0].view).fingerprint;
  assert.notEqual(fp2, fp1);
  assert.equal(after.key, `plan:D1:v1:${fp2}`, '版本没升，key 也认得出内容变了');
});

test('archive：没有评审单拒收；import 是阶段二，明确报错；不认识的参数拒收', () => {
  const dir = project();
  assert.match(JSON.parse(ak(dir, 'archive', 'export', 'D9', '--json').stdout).refused, /没有评审单/);
  const imp = ak(dir, 'archive', 'import', 'x.json');
  assert.notEqual(imp.status, 0); assert.match(imp.stderr, /阶段二/);
  assert.match(JSON.parse(ak(dir, 'archive', 'export', 'D1', '--since', '1', '--json').stdout).refused, /不认识这些参数/);
});
