// 性质：说了显示什么 / 不能做什么 / 做了之后怎样的断言，判据要钉到值、写明预期从哪来（Q46），
// 约束类要真的填过该被拒的值（Q47）；需求原文里认出的每类性质要有断言认领或写清不测的理由（props）。
// 来由：12-08 跑分复盘 —— 报出来的问题 84% 是真的，真问题只找到 36%；判据多是页面脚本自己比出的 true / false，预期值从被测页面上抄
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCase } from '../core/case-quality.mjs';
import { patternsFor, layersSaid, PATTERNS } from '../core/property-catalog.mjs';
import { propsCoverage, propsErrors, setRequirement } from '../core/props.mjs';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');
const rules = (c, id) => checkCase(c).filter(f => f.rule === id);
const one = (expect, op = 'Open the cart page') => ({ case: 'c', title: 't', platform: 'web', tree: [{ op, expect: [{ id: 'E1', ...expect }] }] });
const obs = checks => ({ op: 'page-text', params: { eval: 'x' }, checks });

test('断言在说哪一层：约束 / 交互 / 内容', () => {
  assert.deepEqual(layersSaid('You cannot pick a past date'), ['constraint']);
  assert.ok(layersSaid('After clicking Save the list shows the new item').includes('interaction'));
  assert.deepEqual(layersSaid('页面显示合计 3 件'), ['content']);
  assert.deepEqual(layersSaid('打开页面'), []);
});

test('Q46：只判 true / false、没写预期出处 → 拦；钉到值 + 出处 → 过；被测页面不算出处', () => {
  const bad = one({ assert: 'The cart shows the total of all items', observe: obs([{ pick: 'ok', predicate: { eq: true } }]) });
  const msg = rules(bad, 'Q46')[0]?.msg || '';
  assert.match(msg, /没写预期出处/); assert.match(msg, /true \/ false/);
  const good = one({ assert: 'The cart shows the total of all items', observe: obs([{ pick: 'total', predicate: { eq: '$30.00' } }]),
    oracle: { from: 'derived', cite: '10 + 20 两件商品，单价是上一步填的', pattern: 'computed' } });
  assert.deepEqual(rules(good, 'Q46'), []);
  const self = one({ ...good.tree[0].expect[0], oracle: { from: 'screen', cite: '页面上读到的 $30.00' } });
  assert.match(rules(self, 'Q46')[0].msg, /不是出处之一/);
  // 没说约束 / 交互 / 内容的断言不管；人判的不管
  assert.deepEqual(rules(one({ assert: '打开页面', observe: obs([{ pick: 'ok', predicate: { eq: true } }]) }), 'Q46'), []);
});

test('Q47：说了「不能」的断言，路上要真有一步填了越界值，同一条用例里也填过刚好合法的值', () => {
  const e = { assert: 'You cannot book a date in the past', observe: obs([{ pick: 'err', predicate: { contains: 'past' } }]),
    oracle: { from: 'convention', cite: '预约只能约将来', pattern: 'date-direction', probe: '2020-01-01', valid: 'today' } };
  const withValid = (c, op = 'Fill 「Date」 with today and click 「Book」') => ({ ...c, tree: [...c.tree, { op, expect: [] }] });
  assert.match(rules(withValid(one({ ...e, oracle: { ...e.oracle, probe: undefined } })), 'Q47')[0].msg, /没写 oracle.probe/);
  assert.match(rules(withValid(one(e, 'Book a slot for tomorrow')), 'Q47')[0].msg, /没人真的填过/);
  assert.deepEqual(rules(withValid(one(e, 'Fill 「Date」 with 2020-01-01 and click 「Book」')), 'Q47'), []);
  // 合法一侧：没写 / 写了没人填 → 拦（只测越界一侧，规则写严了照样通过）
  const probed = one(e, 'Fill 「Date」 with 2020-01-01 and click 「Book」');
  assert.match(rules(one({ ...e, oracle: { ...e.oracle, valid: undefined } }, 'Fill 「Date」 with 2020-01-01'), 'Q47')[0].msg, /没写 oracle.valid/);
  assert.match(rules(probed, 'Q47')[0].msg, /合法一侧没人真的填过/);
  // 越界值填在父节点上也算；合法值在同一条用例别的分支上也算
  const nested = { case: 'c', title: 't', platform: 'web', tree: [{ op: 'Fill date', params: { date: '2020-01-01' }, children: [{ op: 'Click 「Book」', expect: [{ id: 'E1', ...e }] }] }, { op: 'Fill date', params: { date: 'today' } }] };
  assert.deepEqual(rules(nested, 'Q47'), []);
  // 越界值、合法值写在观测脚本里（一段脚本里填值、提交、读结果）也算
  const inEval = one({ ...e, observe: { ...e.observe, params: { eval: "fill('2020-01-01'); fill('today')" } } }, 'Click 「Book」');
  assert.deepEqual(rules(inEval, 'Q47'), []);
  // 标点空白不同也算同一个值
  assert.deepEqual(rules(withValid(one({ ...e, oracle: { ...e.oracle, probe: 'min 1, max 10' } }, 'Fill min 1 max 10')), 'Q47'), []);
});

test('plan new：没有代码改动的评审单要交需求原文，或说清为什么没有', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ak-req-'));
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } });
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  const base = ['plan', 'new', 'D1', '--no-code', '--why', '黑盒验整个应用', '--title', 't', '--platform', 'web'];
  assert.match(ak(...base).stderr, /--requirement-file/);
  assert.match(ak(...base, '--no-requirement', '短').stderr, /为什么没有需求原文/);
  writeFileSync(join(dir, 'req.txt'), 'Users create bookings with a start and end date and can delete them later.');
  assert.equal(ak(...base, '--requirement-file', join(dir, 'req.txt')).status, 0);
  const out = JSON.parse(ak('props', 'D1', '--json').stdout);
  assert.equal(out.requirement, true);
  assert.ok(out.gaps.includes('date-direction'));
  rmSync(dir, { recursive: true, force: true });
});

test('性质目录：按做错的比例排序；原文里认出功能的样子', () => {
  const ps = patternsFor('Users create bookings with a start and end date, can delete them, and see the total price');
  const ids = ps.map(p => p.id);
  for (const id of ['date-direction', 'range-order', 'confirm', 'computed']) assert.ok(ids.includes(id), id);
  for (let i = 1; i < ps.length; i++) assert.ok(ps[i - 1].bugs / ps[i - 1].n >= ps[i].bugs / ps[i].n);
  assert.ok(PATTERNS.every(p => p.n >= p.bugs && p.probes.length && p.from.length));
});

test('props：登记了需求原文的评审单，认出的性质没认领也没理由 → 批不了；认领或写理由后放行', () => {
  const plan = { demand: 'D1' };
  assert.equal(propsErrors(plan, []).length, 0, '没登记原文的（从代码改动出发、修 bug）不对账');
  assert.equal(setRequirement(plan, 'short'), '需求原文太短（不到 20 个字）：贴完整的需求描述，性质是从原文里认出来的');
  assert.equal(setRequirement(plan, 'Visitors can delete a saved booking from the list after confirming.'), null);
  const cov = propsCoverage(plan, []);
  assert.ok(cov.gaps.includes('confirm'));
  assert.match(propsErrors(plan, []).join('\n'), /性质「删除 \/ 取消前要确认/);
  const c = { tree: [{ op: 'x', expect: [{ id: 'E2', oracle: { pattern: 'confirm', from: 'requirement', cite: 'after confirming' } }] }] };
  plan.props.skip = Object.fromEntries(cov.gaps.filter(g => g !== 'confirm').map(g => [g, { why: '这个应用没有这类功能' }]));
  assert.deepEqual(propsErrors(plan, [{ name: 'c1', c }]), []);
  assert.deepEqual(propsCoverage(plan, [{ name: 'c1', c }]).rows.find(r => r.p.id === 'confirm').covered, ['c1:E2']);
});

test('props --list 不用在项目里也能看目录', () => {
  const r = spawnSync(process.execPath, [BIN, 'props', '--help'], { encoding: 'utf8', cwd: '/' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /acceptkit props \{demand\}/);
});
