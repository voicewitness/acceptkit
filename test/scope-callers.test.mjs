import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveCallers, chainItems, hookLine } from '../core/scope.mjs';

const g = (to, via, caller, file = 'App/A.m', extra = {}) => ({ to, via, caller, file, kind: 'prod', ...extra });

test('存活调用方：只认按自己名字 / 所属类 / 整文件里的类型名找到的；成员名撞名、宏、被一起删的、跨语言脚本都不算', () => {
  const scope = {
    items: [
      { id: 'K1', kind: 'prod', change: 'cut', symbol: 'Svc.doWork', name: 'doWork', file: 'App/Svc.m' },
      { id: 'K2', kind: 'prod', change: 'gone', symbol: '（整个文件删除）', name: null, file: 'App/Rules.m' },
      { id: 'K3', kind: 'prod', change: 'gone', symbol: 'Old.helper', name: 'helper', file: 'App/Old.m' },
    ],
    graph: [
      g('K1', 'doWork', 'Feed.load'),
      g('K1', 'contextInfo', 'Wiki.contextInfo'),                 // 改动行里顺带的成员名撞上的
      g('K1', 'doWork', 'Plugin.NS_ENUM'),                        // 宏不是函数
      g('K1', 'doWork', '_append_unique', 'build/strip_load.py'), // 构建脚本不在运行时调
      g('K2', 'KidsRules', 'Boot.setup', 'App/Boot.m', { rev: 'base', alive: true }),
      g('K2', 'rules', 'X.rules', 'App/X.m', { rev: 'base', alive: true }),
      g('K2', 'KidsRules', 'Old.helper', 'App/Old.m', { rev: 'base', alive: true }), // 调用方自己也被整段删了
    ],
  };
  assert.deepEqual(liveCallers(scope, scope.items[0]).map(x => x.caller), ['Feed.load']);
  assert.deepEqual(liveCallers(scope, scope.items[1]).map(x => x.caller), ['Boot.setup']);
});

test('运行时 hook 挂上去的删段函数：没有直接调用方也要认领链路', () => {
  const t = '+ (void)load {\n  [self ts_swizzleInstanceMethod:@selector(getPath:) with:@selector(ats_getPath:)];\n}';
  assert.match(hookLine(t, 'ats_getPath'), /@selector\(ats_getPath:\)/);
  assert.equal(hookLine('// @selector(ats_getPath:)', 'ats_getPath'), null);
  assert.equal(hookLine('[self ats_getPath:x]', 'ats_getPath'), null);
  const scope = { items: [{ id: 'K9', kind: 'prod', change: 'cut', symbol: 'Svc.ats_getPath', name: 'ats_getPath', file: 'App/Svc.m', hook: 'x' }], graph: [] };
  assert.deepEqual(chainItems(scope).map(i => i.id), ['K9']);
});

test('不测理由：要的是「靠单测兜底」这层意思，理由里提到单测流水线不算；CI 脚本归构建', async () => {
  const { skipReasonProblem, pathKind } = await import('../core/scope.mjs');
  assert.equal(skipReasonProblem('老 pod 自己的 CI 单测流水线环境脚本（设 X-Unit-Tests scheme），不进 app 产物', null), null);
  for (const w of ['有单测覆盖', '单测已覆盖', '靠 UT 守住', '这块由单元测试兜底', 'unit tests cover it']) assert.match(skipReasonProblem(w, null), /--test/, w);
  assert.match(skipReasonProblem('没有单测兜底', null), /不能跳过/);
  assert.equal(pathKind('Vendors/Engine/.ci-env/prepare.sh'), 'build');
  assert.equal(pathKind('App/Foo.m'), 'prod');
});
