// 看板上直接答：卡片自带「怎么答」（core/cards.mjs answerItem），看板照它画、服务端照它跑命令；
// 判了不可执行的用例由 owner 定移出还是保留；owner 答过的事执行者要照着做、记下做了什么。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../core/server.mjs';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');
const ak = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } });
const ok = (dir, ...args) => { const r = ak(dir, ...args); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`); return r; };
const cards = dir => JSON.parse(ok(dir, 'next', 'D1', '--json').stdout).cards;
const plan = dir => JSON.parse(readFileSync(join(dir, 'state', 'plans', 'D1.json'), 'utf8'));

function approved() {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-answer-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', title: '首页问候语', platform: 'web', input: 'real',
    classifications: { carrier: ['page'] },
    tree: [{ op: '打开「首页」', tags: { carrier: 'page' }, shows: ['你好'], expect: [{ id: 'E1', assert: '页面顶部显示「你好」' }] }] }));
  ok(dir, 'plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '首页问候', '--platform', 'web');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S1', '--change', '首页加了问候语', '--reuse', 'c1', '--risk', '看不到问候', '--uncovered', '其他页');
  ok(dir, 'plan', 'approve', 'D1', '--by', 'owner', '--quote', '可以');
  return dir;
}
// 看板页面发的答复：先打开页面拿凭据，再往写入口 POST
async function board(dir, fn) {
  const { server, url } = await startServer({ roots: [dir], port: 0 });
  try {
    const id = (await (await fetch(url + '/healthz')).json()).projects[0].id;
    const cookie = ((await fetch(`${url}/p/${id}/`)).headers.get('set-cookie') || '').split(';')[0];
    const endpoint = `${url}/p/${id}/${'de' + 'cide'}`;
    const answer = async body => { const r = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', origin: url, cookie }, body: JSON.stringify({ action: 'answer', demand: 'D1', ...body }) }); return { status: r.status, j: await r.json() }; };
    await fn(answer);
  } finally { server.close(); }
}

test('判了不可执行：要写补什么；不问 owner，执行者自己定保留 → 补齐、清掉后照常派运行', () => {
  const dir = approved();
  assert.match(ak(dir, 'clarify', 'c1', '--unexecutable', '--why', '规则文件还没产出，拿不到注入表').stderr, /--fix/);
  ok(dir, 'clarify', 'c1', '--unexecutable', '--why', '规则文件还没产出，拿不到注入表', '--fix', '重编规则文件');
  let cs = cards(dir);
  assert.ok(!cs.some(c => c.kind === 'attention'), '用例归执行者管：不出等 owner 的卡片（12-01 用户：这个我做不了决策）');
  const u = cs.find(c => c.kind === 'unexec_due');
  assert.ok(u, '执行者的待办'); assert.match(u.note, /--choice keep[\s\S]*superseded[\s\S]*drop/);
  assert.ok(!cs.some(c => c.kind === 'run_needed'), '跑不了的用例先不派运行（派了 wait 会被叫醒空转）');
  assert.match(ak(dir, 'plan', 'unexec', 'D1', '--case', 'c1', '--choice', 'keep').stderr, /--why/);
  assert.match(ak(dir, 'plan', 'unexec', 'D1', '--case', 'c1', '--choice', 'keep', '--why', '重编规则文件半小时就好', '--by', 'owner').stderr, /--quote/, '记成 owner 的决定要有原话');
  ok(dir, 'plan', 'unexec', 'D1', '--case', 'c1', '--choice', 'keep', '--why', '重编规则文件半小时就好');
  assert.equal(plan(dir).unexec.c1.by, 'executor');
  assert.deepEqual(cards(dir).map(c => c.kind), ['unexec_fix']);
  ok(dir, 'clarify', 'c1', '--executable', '--why', '规则文件已重编');
  assert.deepEqual(cards(dir).map(c => c.kind), ['run_needed']);
});

test('已被替代：要点名评审单里的那条，移出并退役；这次验不了：移出列为没覆盖。都升版本、不清批准，owner 在改动记录里看得到', () => {
  const dir = approved();
  writeFileSync(join(dir, 'cases', 'c2.case.json'), JSON.stringify({ case: 'c2', title: '首页问候语（新）', platform: 'web', input: 'real', classifications: { carrier: ['page'] },
    tree: [{ op: '打开「首页」', tags: { carrier: 'page' }, shows: ['你好'], expect: [{ id: 'E1', assert: '页面顶部显示「你好」' }] }] }));
  ok(dir, 'clarify', 'c1', '--unexecutable', '--why', '这一步在真实世界里没有入口', '--fix', '等产品补入口');
  assert.match(ak(dir, 'plan', 'unexec', 'D1', '--case', 'c1', '--choice', 'superseded', '--why', '新用例验了同样的东西').stderr, /--replaced-by/);
  assert.match(ak(dir, 'plan', 'unexec', 'D1', '--case', 'c1', '--choice', 'superseded', '--replaced-by', 'c2', '--why', '新用例验了同样的东西').stderr, /不在 D1 的评审单里/);
  const v = plan(dir).revision;
  ok(dir, 'plan', 'unexec', 'D1', '--case', 'c1', '--choice', 'drop', '--why', '入口要等产品补，这次验不了');
  const p = plan(dir);
  assert.ok(!JSON.stringify(p.surfaces).includes('"c1"'));
  assert.equal(p.revision, v + 1); assert.ok(p.approved_at, '只减不加：不再问批准');
  assert.match(p.history.at(-1).change, /移出 c1/);
  assert.deepEqual(p.notices.at(-1).rules, ['unexec'], '进需求页「AI 自动改范围」');
  assert.ok(!cards(dir).some(c => c.case === 'c1'));
});

test('提问能在看板上答（测法建议是执行者的活，不上看板）；答了的提问出「照着做」卡片，plan follow 记下后收掉', async () => {
  const dir = approved();
  mkdirSync(join(dir, 'state', 'asks'), { recursive: true });
  writeFileSync(join(dir, 'state', 'asks', 'D1.json'), JSON.stringify([{ id: 'Q1', status: 'open', question: '问候语要不要跟系统语言走？', context: '现在写死中文', options: ['跟系统语言', '写死中文'], recommend: '跟系统语言' }]));
  writeFileSync(join(dir, 'state', 'trigger-proposals.json'), JSON.stringify([{ id: 'T1', demand: 'D1', case: 'c1', node: 'n1', status: 'proposed', real: '真实用户冷启动进首页', evidence: ['home.js:12'], how: '冷启动后进首页', catches: '首页入口改坏' }]));
  const cs = cards(dir);
  assert.deepEqual(cs.filter(c => c.kind === 'attention').flatMap(c => c.answer.map(x => x.key)).sort(), ['Q:Q1']);
  assert.ok(cs.some(c => c.kind === 'proposal_due'), '测法建议改不改由执行者定');
  await board(dir, async answer => {
    assert.equal((await answer({ key: 'Q:Q1', choice: 0, note: '英文环境也要对' })).status, 200);
    assert.equal((await answer({ key: 'T:T1', choice: 0 })).status, 409, '测法建议不在看板上答');
    assert.equal((await answer({ key: 'Q:Q9', choice: 0 })).status, 409);
  });
  const q = JSON.parse(readFileSync(join(dir, 'state', 'asks', 'D1.json'), 'utf8'))[0];
  assert.equal(q.status, 'answered'); assert.equal(q.answer.option, '1'); assert.match(q.answer.quote, /看板上选了「跟系统语言」：英文环境也要对/);
  const fa = cards(dir).find(c => c.kind === 'owner_answered');
  assert.deepEqual(fa.ids, ['Q1']); assert.match(fa.detail[0], /选了「跟系统语言」/);
  ok(dir, 'plan', 'follow', 'D1', '--id', 'Q1', '--note', '问候语改成跟系统语言');
  assert.ok(!cards(dir).some(c => c.kind === 'owner_answered'));
});
