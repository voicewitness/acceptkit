// 英文用例和网页观测的几处误伤（12-07 用 acceptkit 跑 WebTestBench 时，八个执行者都撞上的）：
//   步骤 / 断言的写法检查只认中文；网页读页面的观测没登记读哪一层，断言里一出现 dialog / toast 就被拦；
//   claims_off 只认中文效果名；判据缺 lt / contains；<命令> --help 被当成未知参数。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONCRETE_STEP } from '../core/clarity.mjs';
import { textSize } from '../core/case-quality.mjs';
import { effectClaims, opLayers } from '../core/claims.mjs';
import { evalPredicate } from '../core/evidence-gate.mjs';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');

test('英文步骤「动作 + 括起来的界面字」算具体；只说看看的不算', () => {
  for (const t of ['On the Devices page click Room 「Bedroom」', 'Click "New Set"', 'fill in "Name" with AK Set', '点击「设置」'])
    assert.ok(CONCRETE_STEP.test(t), t);
  for (const t of ['Look at the page', 'Check that it works'])
    assert.ok(!CONCRETE_STEP.test(t), t);
});

test('长度按读的分量算：英文按词折算，不按字符', () => {
  const en = 'A new parameter set named AK Set appears in the list after Create';
  assert.ok(en.length > 60 && textSize(en) < 40, `${en.length} 字符 → ${textSize(en)}`);
  assert.equal(textSize('页面提示再买包邮'), 8);
});

test('网页观测没登记层就是 ui；dialog 主张有了同层观测，claims_off 也认原文里的英文词', () => {
  const ops = { 'page-text': { kind: 'observe', platforms: { web: { exec: 'web' } } }, other: { kind: 'observe', platforms: { web: { exec: 'cmd' } } } };
  assert.deepEqual(opLayers(ops, 'page-text', 'web'), ['ui']);
  assert.equal(opLayers(ops, 'other', 'web'), null);
  const a = 'The create dialog closes after Create';
  assert.equal(effectClaims(a)[0]?.word, '弹窗');
  assert.equal(effectClaims(a, undefined, [{ word: 'dialog', why: '讲的是表单本身' }]).length, 0);
});

test('判据：lt / lte / contains / all_match', () => {
  assert.equal(evalPredicate([3], { lt: 5 }), true);
  assert.equal(evalPredicate([5], { lt: 5 }), false);
  assert.equal(evalPredicate([5], { lte: 5 }), true);
  assert.equal(evalPredicate(['Saved draft OK'], { contains: 'draft' }), true);
  assert.equal(evalPredicate([['a.csv', 'b.xlsx']], { all_match: '\\.(csv|xlsx)$' }), true);
  assert.equal(evalPredicate([[]], { all_match: '.' }), false, '空集不算每条都匹配');
});

test('<命令> --help 打印用法、退出 0，不用在项目里', () => {
  const r = spawnSync(process.execPath, [BIN, 'record', '--help'], { encoding: 'utf8', cwd: '/' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /acceptkit record \{run\} --expect/);
});
