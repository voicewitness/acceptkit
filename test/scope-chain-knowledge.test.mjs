// scope 研究的两条正面要求：
//  · 有存活生产调用方的删段：工具按符号往上展开调用链；不许 skip，只能认领入口 / 链路 / 真实触发它的用例；
//  · 登记的「用例研究关联知识」（文档 / 只读查询命令）：研究时必须读、落盘，每个删段记下用了哪条。
// 以及理由要站得住：skip 写着没测试兜底的拒收、说靠单测兜底的要指出单测在哪。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');

test('删段往上展开调用链、不许 skip、认领链路要记用了哪条关联知识；关联知识研究时读、没读 plan check 拦', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-test-')), repo = join(dir, 'repo');
  for (const d of ['proj/cases', 'proj/runs', 'proj/state/plans', 'proj/knowledge', 'proj/ops', 'repo/src', 'repo/test']) mkdirSync(join(dir, d), { recursive: true });
  const g = (...a) => { const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  writeFileSync(join(repo, 'src/gate.js'), 'export function checkGate(req, done) {\n  const verdict = ruleEngineEval(req);\n  if (verdict.block) { done(false); return; }\n  done(true);\n}\nexport function bannerText() {\n  return "old";\n}\n');
  writeFileSync(join(repo, 'src/net.js'), "import { checkGate } from './gate.js';\nexport function sendRequest(req) {\n  checkGate(req, ok => ok && fire(req));\n}\n");
  writeFileSync(join(repo, 'src/page.js'), "import { sendRequest } from './net.js';\nexport function onRefreshTap() {\n  sendRequest({ path: '/feed' });\n}\n");
  writeFileSync(join(repo, 'test/gate.test.js'), 'checkGate({}, () => {});\nbannerText();\n');
  g('add', '.'); g('commit', '-qm', 'base'); const base = g('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'src/gate.js'), 'export function checkGate(req, done) {\n  done(true);\n}\nexport function bannerText() {\n  return "new";\n}\n');
  g('add', '.'); g('commit', '-qm', 'remove rule engine'); const head = g('rev-parse', 'HEAD');
  const proj = join(dir, 'proj'), env = { ...process.env, ACCEPTKIT_PROJECT: proj, HOME: dir };
  writeFileSync(join(proj, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(proj, 'knowledge', 'entries.md'), '# 入口清单\n刷新按钮 → sendRequest\n');
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: proj, encoding: 'utf8', env });
  const ok = (...a) => { const r = ak(...a); assert.equal(r.status, 0, a.join(' ') + '\n' + r.stderr + r.stdout); return r.stdout; };

  // 登记关联知识：一份文档、一条带占位符的只读查询命令
  assert.match(ak('scope', 'know', 'add', '--id', 'entries', '--doc', 'knowledge/entries.md').stderr, /缺 note/, '要写清能回答什么');
  ok('scope', 'know', 'add', '--id', 'entries', '--doc', 'knowledge/entries.md', '--note', '入口清单：哪个用户动作走到哪个函数');
  ok('scope', 'know', 'add', '--id', 'paths', '--cmd', 'echo chain-of-{system}', '--note', '按系统列出切点链路');
  assert.match(ok('scope', 'know', 'list'), /entries[\s\S]*paths/);

  const out = ok('scope', 'D9', '--range', `${base}..${head}`, '--repo', `app=${repo}`);
  const sc = () => JSON.parse(readFileSync(join(proj, 'state/scope/D9.json'), 'utf8'));
  const gate = sc().items.find(i => i.symbol === 'checkGate'), banner = sc().items.find(i => i.symbol === 'bannerText');
  assert.equal(gate.change, 'cut');
  // 往上展开：checkGate ← sendRequest ← onRefreshTap（入口候选）
  assert.ok(sc().upchains[gate.id].paths.some(p => p.join(' ').includes('net.js#sendRequest') && p.join(' ').includes('page.js#onRefreshTap')), JSON.stringify(sc().upchains));
  assert.match(out, /有存活调用方的删段[\s\S]*onRefreshTap/, '卡片里摆出调用链');
  // 不带占位符的文档研究时就读了、落盘；带占位符的等宿主填值
  const read = sc().consulted.find(c => c.id === 'entries');
  assert.ok(read && existsSync(join(proj, read.file)), '文档快照落盘');
  assert.match(out, /paths（按系统列出切点链路）：要填 --var system=<值>/);
  ok('plan', 'new', 'D9', '--range', `${base}..${head}`, '--repo', `app=${repo}`, '--title', 't', '--platform', 'web');
  let cards = JSON.parse(ok('next', 'D9', '--json')).cards;
  assert.ok(cards.some(c => c.kind === 'scope_knowledge_due' && /paths/.test(c.detail.join(' '))), '没读的关联知识出卡片');
  assert.ok(cards.some(c => c.kind === 'scope_chain_due' && /checkGate/.test(c.detail.join(' '))), '有存活调用方的删段出卡片');
  assert.match(ak('scope', 'D9', '--consult', 'paths', '--var', 'system=a;rm').stderr, /只能是字母数字/, '占位符的值不许带 shell 元字符');
  const c = JSON.parse(ok('scope', 'D9', '--consult', 'paths', '--var', 'system=net', '--json'));
  assert.match(readFileSync(join(proj, c.file), 'utf8'), /chain-of-net/, '命令输出落盘');

  // 有存活调用方的删段：不许 skip
  assert.match(ak('scope', 'D9', '--skip', gate.id, '--why', '端上看不出差别，读代码确认过').stderr, /不能跳过/);
  // 理由要站得住
  assert.match(ak('scope', 'D9', '--skip', banner.id, '--why', '文案改动，没有单测兜底，先不测').stderr, /没有测试兜底/);
  assert.match(ak('scope', 'D9', '--skip', banner.id, '--why', '文案改动，靠单测兜底').stderr, /--test/);
  assert.match(ak('scope', 'D9', '--skip', banner.id, '--why', '文案改动，靠单测兜底', '--test', 'test/gate.test.js:9').stderr, /只有 \d+ 行/);
  ok('scope', 'D9', '--skip', banner.id, '--why', '文案改动，靠单测兜底', '--test', 'test/gate.test.js:2');

  writeFileSync(join(proj, 'cases', 'c-refresh.case.json'), JSON.stringify({ case: 'c-refresh', title: 't', platform: 'web', classifications: { carrier: ['page'] }, covers: [{ id: gate.id, fails: ['E1'] }],
    tree: [{ op: '在首页点「刷新」（onRefreshTap → sendRequest → checkGate）', tags: { carrier: 'page' }, expect: [{ id: 'E1', assert: '列表刷新出来，请求没有挂住、页面没崩' }] }] }));
  ok('plan', 'add-case', 'D9', '--surface', 'S1', '--change', '删规则引擎', '--new', 'c-refresh', '--risk', '请求挂住', '--uncovered', '无');
  let pc = ak('plan', 'check', 'D9');
  assert.match(pc.stderr, /还没认领运行期链路/);
  // 认领链路：登记了关联知识就要记用了哪条；没读过的不能记
  const chain = ['scope', 'D9', '--chain', gate.id, '--entry', '首页点刷新', '--path', 'onRefreshTap → sendRequest → checkGate', '--case', 'c-refresh'];
  assert.match(ak(...chain).stderr, /--know <用了哪条>/);
  assert.match(ak(...chain, '--know', 'nope').stderr, /没有登记关联知识 nope/);
  ok(...chain, '--know', 'entries');
  for (let q = 1; q <= 5; q++) ok('scope', 'D9', '--audit', gate.id, '--q', String(q), '--risk', '--case', 'c-refresh', '--expect', 'E1');
  pc = ak('plan', 'check', 'D9');
  assert.doesNotMatch(pc.stderr, /覆盖范围/, pc.stderr);
  cards = JSON.parse(ok('next', 'D9', '--json')).cards;
  assert.ok(!cards.some(c => ['scope_chain_due', 'scope_knowledge_due', 'scope_audit_due'].includes(c.kind)), JSON.stringify(cards.map(c => c.kind)));
});
