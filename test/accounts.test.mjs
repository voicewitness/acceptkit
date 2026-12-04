// 测试账号：acceptkit account（core/accounts.mjs）—— 值只在用户目录、list 不打印值、机密字段在报告里被遮
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const BIN = join(import.meta.dirname, '..', 'bin', 'acceptkit.mjs');
test('account：登记、列出不带值、取值、导入时把值后面的说明剥掉、值在用户目录 600', () => {
  const home = mkdtempSync(join(tmpdir(), 'acceptkit-acc-home-'));
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-acc-proj-'));
  for (const d of ['cases', 'runs', 'state', 'knowledge']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 'demo' }));
  const env = { ...process.env, HOME: home, ACCEPTKIT_PROJECT: dir };
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env });
  assert.equal(ak('account', 'set', 'normal', '--kind', 'normal', '--login', 'phone_sms', '--field', 'phone=13800001111', '--field', 'sms_code=000000', '--by', '测试').status, 0);
  const list = ak('account', 'list').stdout;
  assert.match(list, /normal[\s\S]*字段：phone, sms_code/);
  assert.doesNotMatch(list, /13800001111|000000/, 'list 不打印值');
  assert.equal(ak('account', 'get', 'normal', 'phone').stdout, '13800001111');
  const f = join(home, '.config', 'acceptkit', 'accounts', 'demo.json');
  assert.equal(statSync(f).mode & 0o777, 0o600);
  const old = join(home, 'old.json');
  writeFileSync(old, JSON.stringify({ accounts: [{ id: 'kid', kind: 'restricted', exit_pin: '1357   # 某人某天给的：退出时输入' }] }));
  assert.equal(ak('account', 'import', old).status, 0);
  assert.equal(ak('account', 'get', 'kid', 'exit_pin').stdout, '1357', '值后面的说明剥掉');
  assert.match(ak('account', 'list').stdout, /kid[\s\S]*exit_pin：某人某天给的/);
  assert.notEqual(ak('account', 'get', 'nobody', 'x').status, 0);
});

test('操作配方引用的账号 / 字段必须在账号库里：写错 id 拦，字段名不对拦，对的不报', async () => {
  const { accountRefProblems } = await import('../core/ops.mjs');
  const accounts = [{ id: 'kid2', kind: 'restricted', account: 'x', password: 'y' }];
  const op = how => ({ title: 't', why: 'w', platforms: { ios: { how, state: 'guess' } } });
  assert.match(accountRefProblems('a', op('填 "$(acceptkit account get kid account)"'), accounts)[0].msg, /账号库里没有.*kid2/);
  assert.match(accountRefProblems('a', op('acceptkit account get kid2 pin'), accounts)[0].msg, /没有该字段/);
  assert.equal(accountRefProblems('a', op('acceptkit account get kid2 account → acceptkit account get kid2 password'), accounts).length, 0);
  assert.equal(accountRefProblems('a', op('account get kid x; account get kid x'), accounts).length, 1, '同一处只报一次');
});

test('账号 id 建议 <组>-<编号>：不合格式照收但给改法；get 认组名取编号最小的；rename 连配方和用例里的引用一起改', async () => {
  const home = mkdtempSync(join(tmpdir(), 'acceptkit-acc-home-'));
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-acc-proj-'));
  for (const d of ['cases', 'runs', 'state', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 'demo' }));
  const env = { ...process.env, HOME: home, ACCEPTKIT_PROJECT: dir };
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env });
  // 不合格式：照样登记，提示改成什么
  const s = ak('account', 'set', 'tester2', '--kind', 'new_user', '--field', 'account=u2', '--field', 'password=p2');
  assert.equal(s.status, 0); assert.match(s.stdout, /建议 id 写成 <组>-<编号>，如 new-user-01；改：acceptkit account rename tester2 new-user-01/);
  assert.equal(ak('account', 'set', 'new-user-02', '--kind', 'new_user', '--field', 'account=u3', '--field', 'password=p3').stdout.includes('建议'), false, '合格式不提示');
  // 配方和用例里引用旧 id；rename 一起改
  writeFileSync(join(dir, 'ops', 'registry.json'), JSON.stringify({ ops: { login: { title: '登录', platforms: { ios: { how: '填 $(acceptkit account get tester2 account)' } } } } }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', tree: [{ op: '用 acceptkit account get tester2 password 登录' }] }));
  const r = ak('account', 'rename', 'tester2', 'new-user-01');
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /引用一起改了：ops\/registry\.json、cases\/c1\.case\.json/);
  assert.match(readFileSync(join(dir, 'ops', 'registry.json'), 'utf8'), /account get new-user-01 account/);
  // 组名取编号最小的那个
  const g = ak('account', 'get', 'new-user', 'account');
  assert.equal(g.stdout, 'u2'); assert.match(g.stderr, /组 new-user 取的是 new-user-01/);
  assert.match(ak('account', 'list').stdout, /new-user-01[\s\S]*new-user-02/);
  // 配方写组名也算引用得上
  const { accountRefProblems } = await import('../core/ops.mjs');
  const op = how => ({ title: 't', why: 'w', platforms: { ios: { how, state: 'guess' } } });
  assert.equal(accountRefProblems('a', op('acceptkit account get new-user account'), [{ id: 'new-user-01', account: 'x' }]).length, 0);
});
