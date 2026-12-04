// 写用例前的研究（scope）：从 diff 列出要覆盖的代码清单和调用关系，用例声明 covers，plan check 对账。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseDiff, symbolsOf, enclosing } from '../core/scope.mjs';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');

test('切分：各语言按定义行切段，改动行落到所在函数', () => {
  const objc = '@implementation Foo\n- (void)alpha {\n  x();\n}\n- (int)beta:(int)a {\n  return a;\n}\n@end\nNSSet<NSString *> *KeysAll(void) {\n  return nil;\n}\n';
  const s = symbolsOf(objc, 'objc');
  assert.deepEqual(s.filter(x => !x.isContainer).map(x => x.name), ['alpha', 'beta', 'KeysAll']);
  assert.equal(enclosing(s, 3).name, 'alpha'); assert.equal(enclosing(s, 6).container, 'Foo');
  const py = 'class A:\n    def run_it(self):\n        pass\n\ndef helper():\n    return 1\n';
  assert.equal(enclosing(symbolsOf(py, 'py'), 6).name, 'helper');
  const d = parseDiff('diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -1,0 +2,2 @@\n+a\n+b\n@@ -9 +10,0 @@\n-c\n');
  assert.equal(d[0].hunks.length, 2); assert.equal(d[0].hunks[0].added, 2); assert.equal(d[0].hunks[1].removed, 1);
});

test('研究 → 用例声明 covers → plan check 对账：没声明、编号不存在、生产改动没覆盖都拦；跳过的列出来', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-test-')), repo = join(dir, 'repo');
  for (const d of ['proj/cases', 'proj/runs', 'proj/state/plans', 'proj/knowledge', 'proj/ops', 'repo/src', 'repo/test']) mkdirSync(join(dir, d), { recursive: true });
  const g = (...a) => { const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  writeFileSync(join(repo, 'src/cart.js'), 'export function applyCoupon(total, code) {\n  return total;\n}\nexport function shipFee(total) {\n  return 10;\n}\n');
  writeFileSync(join(repo, 'src/checkout.js'), "import { applyCoupon } from './cart.js';\nexport function payNow(t) {\n  return applyCoupon(t, 'X');\n}\n");
  g('add', '.'); g('commit', '-qm', 'base'); const base = g('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'src/cart.js'), 'export function applyCoupon(total, code) {\n  if (code === "HALF") return total / 2;\n  return total;\n}\nexport function shipFee(total) {\n  return total > 99 ? 0 : 10;\n}\n');
  writeFileSync(join(repo, 'test/cart.test.js'), 'applyCoupon(1, "HALF");\n');
  g('add', '.'); g('commit', '-qm', 'coupon'); const head = g('rev-parse', 'HEAD');
  const proj = join(dir, 'proj'), env = { ...process.env, ACCEPTKIT_PROJECT: proj, HOME: dir };
  writeFileSync(join(proj, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: proj, encoding: 'utf8', env });
  const ok = (...a) => { const r = ak(...a); assert.equal(r.status, 0, a.join(' ') + '\n' + r.stderr + r.stdout); return r.stdout; };

  const out = ok('scope', 'D1', '--range', `${base}..${head}`, '--repo', `shop=${repo}`);
  assert.match(out, /K\d+\s+src\/cart\.js#applyCoupon[^\n]*被 \d+ 处生产代码引用：[^\n]*checkout\.js#payNow/, '改了的函数 + 谁在调它');
  assert.match(out, /src\/cart\.js#shipFee/); assert.match(out, /\[test\] test\/cart\.test\.js/, '测试代码单独标出');
  const sc = JSON.parse(readFileSync(join(proj, 'state/scope/D1.json'), 'utf8'));
  const id = sym => sc.items.find(i => i.symbol === sym).id;
  // 同一版本再研究一遍：切分走缓存、编号不变
  const again = ok('scope', 'D1', '--range', `${base}..${head}`, '--repo', `shop=${repo}`);
  assert.match(again, /复用了缓存/); assert.equal(JSON.parse(readFileSync(join(proj, 'state/scope/D1.json'), 'utf8')).items.find(i => i.symbol === 'applyCoupon').id, id('applyCoupon'));

  const mk = (name, covers, op) => writeFileSync(join(proj, 'cases', `${name}.case.json`), JSON.stringify({ case: name, title: name, platform: 'web', classifications: { carrier: ['page'] }, ...(covers ? { covers } : {}),
    tree: [{ op, tags: { carrier: 'page' }, expect: [{ id: 'E1', assert: '结算页显示「¥50」' }] }] }));
  mk('c-coupon', [{ id: id('applyCoupon'), fails: ['E9'] }], '在结算页输入优惠码「HALF」（applyCoupon）');
  mk('c-none', null, '打开「首页」');
  ok('plan', 'new', 'D1', '--range', `${base}..${head}`, '--repo', `shop=${repo}`, '--title', '优惠码', '--platform', 'web');
  ok('plan', 'add-case', 'D1', '--surface', 'S1', '--change', '加优惠码', '--new', 'c-coupon,c-none', '--risk', '折扣算错', '--uncovered', '无');
  let r = ak('plan', 'check', 'D1');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /用例 c-none 没声明覆盖范围/);
  assert.match(r.stderr, /c-coupon 说 K\d+ 坏了 E9 会失败，用例里没有这几条预期/, '说坏了会失败的预期要存在');
  mk('c-coupon', [{ id: id('applyCoupon'), fails: ['E1'] }], '在结算页输入优惠码「HALF」（applyCoupon）');
  assert.match(r.stderr, new RegExp(`${id('shipFee')} cart\\.js#shipFee`), '生产代码改动没覆盖要拦');
  ok('scope', 'D1', '--skip', id('shipFee'), '--why', '运费只改了阈值常量，下个需求单独验');
  mk('c-none', ['K99'], '打开「首页」');
  r = ak('plan', 'check', 'D1');
  assert.match(r.stderr, /c-none 声明覆盖 K99，这次研究里没有这一项/);
  mk('c-none', [id('applyCoupon')], '打开「首页」');
  r = ak('plan', 'check', 'D1');
  assert.doesNotMatch(r.stderr || '', /覆盖范围/, '都对上了就不拦覆盖');
  assert.match(r.stdout, /覆盖范围：用例 c-none 声明覆盖 K\d+（applyCoupon），但用例里找不到它的锚点/, '随手认领的提示出来');
  assert.match(r.stdout, /不测：运费只改了阈值常量/, '跳过的项和理由列给 owner');
  assert.match(r.stdout, /c-none 认领了 K\d+（applyCoupon），没写它坏了哪条预期会失败/, '只认领不写会失败的预期，提示');
  assert.doesNotMatch(r.stdout, /c-coupon 认领了/, '写了 fails 的不提示');
  ok('scope', 'D1', '--unskip', id('shipFee'));
  r = ak('plan', 'check', 'D1');
  assert.match(r.stderr, new RegExp(`${id('shipFee')} cart\\.js#shipFee`), '撤回不测后没覆盖又拦');
});

test('删段：删了一段、函数还留着的项标出来，给五问；认领它不写 fails 要拦', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-test-')), repo = join(dir, 'repo');
  for (const d of ['proj/cases', 'proj/runs', 'proj/state/plans', 'proj/knowledge', 'proj/ops', 'repo/src']) mkdirSync(join(dir, d), { recursive: true });
  const g = (...a) => { const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  writeFileSync(join(repo, 'src/gate.js'), 'export function checkGate(req, done) {\n  const verdict = ruleEngineEval(req);\n  if (verdict.block) { done(false); return; }\n  logRuleResult(verdict);\n  done(true);\n}\n');
  writeFileSync(join(repo, 'src/net.js'), "import { checkGate } from './gate.js';\nexport function sendRequest(req) {\n  checkGate(req, ok => ok && fire(req));\n}\n");
  g('add', '.'); g('commit', '-qm', 'base'); const base = g('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'src/gate.js'), 'export function checkGate(req, done) {\n  done(true);\n}\n');
  g('add', '.'); g('commit', '-qm', 'remove rule engine'); const head = g('rev-parse', 'HEAD');
  const proj = join(dir, 'proj'), env = { ...process.env, ACCEPTKIT_PROJECT: proj, HOME: dir };
  writeFileSync(join(proj, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: proj, encoding: 'utf8', env });
  const out = ak('scope', 'D2', '--range', `${base}..${head}`, '--repo', `app=${repo}`).stdout;
  assert.match(out, /K\d+\s+\[删段\] src\/gate\.js#checkGate[^\n]*net\.js#sendRequest/, '删段标出来，调用方列出来');
  assert.match(out, /异步回调：每条路径的 completion 都还会回调吗/, '给五问');
  const id = JSON.parse(readFileSync(join(proj, 'state/scope/D2.json'), 'utf8')).items[0].id;
  writeFileSync(join(proj, 'cases', 'c-gate.case.json'), JSON.stringify({ case: 'c-gate', title: 't', platform: 'web', classifications: { carrier: ['page'] }, covers: [id],
    tree: [{ op: '在首页点「刷新」（触发 sendRequest / checkGate）', tags: { carrier: 'page' }, expect: [{ id: 'E1', assert: '列表刷新出来' }] }] }));
  assert.equal(ak('plan', 'new', 'D2', '--range', `${base}..${head}`, '--repo', `app=${repo}`, '--title', 't', '--platform', 'web').status, 0);
  assert.equal(ak('plan', 'add-case', 'D2', '--surface', 'S1', '--change', '删规则引擎', '--new', 'c-gate', '--risk', '请求挂住', '--uncovered', '无').status, 0);
  const r = ak('plan', 'check', 'D2');
  assert.match(r.stderr, /删了一段、函数还留着，调用方照旧在调它，要写清删后哪条预期会失败/);
});

test('建评审单时 git 仓（worktree 也行）自己看出有没有代码改动；有改动 next 先派研究改动、删段派五问，五问答完才对上账', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-test-')), repo = join(dir, 'repo'), wt = join(dir, 'wt');
  for (const d of ['proj/cases', 'proj/runs', 'proj/state/plans', 'proj/knowledge', 'proj/ops', 'repo/src']) mkdirSync(join(dir, d), { recursive: true });
  const g = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  g(repo, 'init', '-q', '-b', 'develop'); g(repo, 'config', 'user.email', 't@t'); g(repo, 'config', 'user.name', 't');
  writeFileSync(join(repo, 'src/gate.js'), 'export function checkGate(req, done) {\n  const verdict = ruleEngineEval(req);\n  if (verdict.block) { done(false); return; }\n  logRuleResult(verdict);\n  done(true);\n}\n');
  writeFileSync(join(repo, 'src/net.js'), "import { checkGate } from './gate.js';\nexport function sendRequest(req) {\n  checkGate(req, ok => ok && fire(req));\n}\n");
  g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'base');
  g(repo, 'worktree', 'add', '-q', '-b', 'feat/remove', wt);
  writeFileSync(join(wt, 'src/gate.js'), 'export function checkGate(req, done) {\n  done(true);\n}\n');
  g(wt, 'commit', '-qam', 'remove rule engine');
  const proj = join(dir, 'proj'), env = { ...process.env, ACCEPTKIT_PROJECT: proj, HOME: dir };
  writeFileSync(join(proj, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: proj, encoding: 'utf8', env });
  const ok = (...a) => { const r = ak(...a); assert.equal(r.status, 0, a.join(' ') + '\n' + r.stderr + r.stdout); return r.stdout; };
  assert.match(ak('plan', 'new', 'D3', '--title', 't', '--platform', 'web').stderr, /给被测仓 --repo/, '一个仓都不知道才问');
  ok('plan', 'new', 'D3', '--repo', `app=${wt}`, '--title', 't', '--platform', 'web');
  const plan = JSON.parse(readFileSync(join(proj, 'state/plans/D3.json'), 'utf8'));
  assert.equal(plan.code.repos[0].branch, 'feat/remove'); assert.equal(plan.code.repos[0].base_ref, 'develop'); assert.equal(plan.code.repos[0].files, 1);
  let cards = JSON.parse(ok('next', 'D3', '--json')).cards;
  assert.ok(cards.some(c => c.kind === 'scope_due' && /scope D3 --range app=\w+\.\.\w+ --repo app=/.test(c.note)), 'next 先派研究改动');
  const card = cards.find(c => c.kind === 'scope_due'); ok(...card.note.match(/acceptkit (scope .*?)：/)[1].split(' '));
  cards = JSON.parse(ok('next', 'D3', '--json')).cards;
  const audit = cards.find(c => c.kind === 'scope_audit_due'); assert.ok(audit, '删段派五问');
  assert.match(audit.detail.join('\n'), /K\d+ gate\.js#checkGate：还差第 1、2、3、4、5 问；调用方 net\.js#sendRequest/);
  const id = JSON.parse(readFileSync(join(proj, 'state/scope/D3.json'), 'utf8')).items[0].id;
  writeFileSync(join(proj, 'cases', 'c-gate.case.json'), JSON.stringify({ case: 'c-gate', title: 't', platform: 'web', classifications: { carrier: ['page'] }, covers: [{ id, fails: ['E1'] }],
    tree: [{ op: '在首页点「刷新」（触发 sendRequest / checkGate）', tags: { carrier: 'page' }, expect: [{ id: 'E1', assert: '列表刷新出来，请求没有挂住' }] }] }));
  ok('plan', 'add-case', 'D3', '--surface', 'S1', '--change', '删规则引擎', '--new', 'c-gate', '--risk', '请求挂住', '--uncovered', '无');
  assert.match(ak('plan', 'check', 'D3').stderr, /是删段，留下来的调用链还有第 1、2、3、4、5 问没答/);
  assert.match(ak('scope', 'D3', '--audit', id, '--q', '1', '--ok', '--why', '删掉的只是规则求值分支，返回值由 done(true) 承担').stderr, /--evidence/, '答不受影响要带证据');
  assert.match(ak('scope', 'D3', '--audit', id, '--q', '1', '--ok', '--why', '删掉的只是规则求值分支，返回值由 done(true) 承担', '--evidence', 'src/gate.js:99').stderr, /只有 \d+ 行/, '证据行号要真的存在');
  ok('scope', 'D3', '--audit', id, '--q', '1,3,4', '--ok', '--why', '删掉的只是规则求值分支，返回值和线程都由 done(true) 一行承担', '--evidence', 'src/gate.js:2');
  assert.match(ak('scope', 'D3', '--audit', id, '--q', '5', '--defer', 'F1', '--why', '日志上报停没停读代码判不了').stderr, /没有 F1/, '交 F 项要先有这条 finding');
  ok('plan', 'finding', 'D3', '--what', '规则日志上报会不会停', '--kind', 'spec_unclear', '--impact', '看板上的规则命中统计', '--why', '删掉规则后这条日志不再发', '--option', '接受 => 统计归零', '--option', '补发 => 要改代码', '--recommend', '接受', '--decide', '规则日志停发能不能接受？');
  ok('scope', 'D3', '--audit', id, '--q', '5', '--defer', 'F1', '--why', '日志上报停没停读代码判不了');
  ok('scope', 'D3', '--audit', id, '--q', '2', '--risk', '--case', 'c-gate', '--expect', 'E1');
  assert.match(ak('plan', 'check', 'D3').stderr, /有存活调用方的删段，还没认领运行期链路/, '有存活调用方的删段要认领链路');
  assert.match(ak('scope', 'D3', '--skip', id, '--why', '端上看不出差别，读代码确认过').stderr, /不能跳过/, '有存活调用方的删段不许跳过');
  ok('scope', 'D3', '--chain', id, '--entry', '首页点刷新', '--path', '刷新 → sendRequest → checkGate', '--case', 'c-gate');
  const pc = ak('plan', 'check', 'D3');
  assert.doesNotMatch(pc.stderr, /删段/, '五问答完、会出事的那条在 fails 里，对上账');
  assert.match(pc.stdout, /第 5 问交 F1 等 owner 定/, '交 F 项的列给 owner');
  assert.ok(!JSON.parse(ok('next', 'D3', '--json')).cards.some(c => c.kind === 'scope_audit_due'));
});

test('整文件删除：只取被删代码定义的符号，去改动文件的旧版本里找谁在调；还活着的调用函数按删段过五问', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-test-')), repo = join(dir, 'repo');
  for (const d of ['proj/cases', 'proj/runs', 'proj/state/plans', 'proj/knowledge', 'proj/ops', 'repo/src']) mkdirSync(join(dir, d), { recursive: true });
  const g = (...a) => { const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  writeFileSync(join(repo, 'src/rules.js'), 'export function evaluateRules(req) {\n  return NSStringLikeHelper(req);\n}\n');
  writeFileSync(join(repo, 'src/net.js'), "import { evaluateRules } from './rules.js';\nexport function sendRequest(req) {\n  if (evaluateRules(req).block) return false;\n  return fire(req);\n}\nexport function untouched() {\n  return 1;\n}\n");
  g('add', '.'); g('commit', '-qm', 'base'); const base = g('rev-parse', 'HEAD');
  g('rm', '-q', 'src/rules.js');
  writeFileSync(join(repo, 'src/net.js'), "export function sendRequest(req) {\n  return fire(req);\n}\nexport function untouched() {\n  return 1;\n}\n");
  g('add', '.'); g('commit', '-qm', 'remove rules'); const head = g('rev-parse', 'HEAD');
  const proj = join(dir, 'proj'), env = { ...process.env, ACCEPTKIT_PROJECT: proj, HOME: dir };
  writeFileSync(join(proj, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  const r = spawnSync(process.execPath, [BIN, 'scope', 'D4', '--range', `${base}..${head}`, '--repo', `app=${repo}`], { cwd: proj, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const sc = JSON.parse(readFileSync(join(proj, 'state/scope/D4.json'), 'utf8'));
  const gone = sc.items.find(i => i.change === 'gone');
  assert.deepEqual(gone.defs, ['evaluateRules'], '只取被删代码定义的符号，不取它提到的名字');
  assert.ok(sc.graph.some(x => x.rev === 'base' && x.alive && x.caller === 'sendRequest'), '旧版本里谁在调被删的定义');
  assert.equal(sc.items.find(i => i.symbol === 'sendRequest').change, 'cut', '还活着的调用函数按删段过五问');
  assert.match(r.stdout, /\[删段\] src\/net\.js#sendRequest/);
});

test('被删文件里的类挪到别处还定义着：字符串引用不算「运行时取不到类」', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-test-')), repo = join(dir, 'repo');
  for (const d of ['proj/cases', 'proj/runs', 'proj/state/plans', 'proj/knowledge', 'proj/ops', 'repo/Old', 'repo/New', 'repo/App']) mkdirSync(join(dir, d), { recursive: true });
  const g = (...a) => { const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  writeFileSync(join(repo, 'Old/Sub.m'), '@implementation PolicySubscriber\n- (void)onDecision {\n  run();\n}\n@end\n');
  writeFileSync(join(repo, 'Old/Kill.m'), '@implementation KilledThing\n- (void)killIt {\n  run();\n}\n@end\n');
  writeFileSync(join(repo, 'App/Reg.m'), '@implementation Reg\n- (void)setup {\n  [PolicySubscriber new];\n  [KilledThing new];\n}\n@end\n');
  g('add', '.'); g('commit', '-qm', 'base'); const base = g('rev-parse', 'HEAD');
  g('rm', '-q', 'Old/Sub.m', 'Old/Kill.m');
  writeFileSync(join(repo, 'New/Sub.m'), '// moved\n@implementation PolicySubscriber\n- (void)onDecision {\n  runNew();\n}\n@end\n');
  writeFileSync(join(repo, 'App/Reg.m'), '@implementation Reg\n- (void)setup {\n  Class a = NSClassFromString(@"PolicySubscriber");\n  Class b = NSClassFromString(@"KilledThing");\n}\n@end\n');
  g('add', '.'); g('commit', '-qm', 'move + remove'); const head = g('rev-parse', 'HEAD');
  const proj = join(dir, 'proj'), env = { ...process.env, ACCEPTKIT_PROJECT: proj, HOME: dir };
  writeFileSync(join(proj, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  const r = spawnSync(process.execPath, [BIN, 'scope', 'D5', '--range', `${base}..${head}`, '--repo', `app=${repo}`], { cwd: proj, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const sc = JSON.parse(readFileSync(join(proj, 'state/scope/D5.json'), 'utf8'));
  const dyn = sc.graph.filter(x => x.rev === 'head-dynamic').map(x => x.via);
  assert.deepEqual(dyn, ['KilledThing'], '真删的类留下，挪走的类不报');
  assert.match(r.stdout + JSON.stringify(sc.notes || ''), /PolicySubscriber/);
});
