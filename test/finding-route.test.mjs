import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOwnerFinding } from '../core/finding-quality.mjs';

test('finding 分流：产品 / 设计 / 需求类给 owner；用例、环境类只有标了 owner-reason 才给 owner', () => {
  assert.equal(isOwnerFinding({ kind: 'product_bug' }), true);
  assert.equal(isOwnerFinding({ kind: 'spec_unclear' }), true);
  assert.equal(isOwnerFinding({ kind: 'test_defect' }), false, '用例问题执行者自己修');
  assert.equal(isOwnerFinding({ kind: 'env' }), false);
  assert.equal(isOwnerFinding({ kind: 'test_defect', owner_reason: 'risk' }), true, '选项里有接受风险的要 owner 定');
  assert.equal(isOwnerFinding({ kind: 'test_defect', owner_reason: 'whatever' }), false, '不认识的原因不算');
  assert.equal(isOwnerFinding({}), true, '没写性质的先按要 owner 定算');
});
