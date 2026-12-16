// 对接方用的三样：plan new --json 出确定的结果；export 给一个需求的全貌；要人答的卡片统一带答复项（answer[]），
// 看板和任何代人答复的一方都照答复项填空、按参数数组起进程。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startServer } from '../core/server.mjs';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');
const ak = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } });
const ok = (dir, ...args) => { const r = ak(dir, ...args); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`); return r; };
const json = (dir, ...args) => JSON.parse(ok(dir, ...args, '--json').stdout);

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-export-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', title: '首页问候语', platform: 'web', input: 'real',
    classifications: { carrier: ['page'] },
    tree: [{ op: '打开「首页」', tags: { carrier: 'page' }, shows: ['你好'], expect: [{ id: 'E1', assert: '页面顶部显示「你好」' }] }] }));
  return dir;
}
const drafted = () => {
  const dir = project();
  ok(dir, 'plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '首页问候', '--platform', 'web');
  ok(dir, 'plan', 'add-case', 'D1', '--surface', 'S1', '--change', '首页加了问候语', '--reuse', 'c1', '--risk', '看不到问候', '--uncovered', '其他页');
  return dir;
};

test('plan new --json：返回确定的结果，需求原文只给指纹和长度', () => {
  const dir = project();
  writeFileSync(join(dir, 'req.txt'), '首页加一句问候语，用户打开首页时顶部显示你好两个字。');
  const p = json(dir, 'plan', 'new', 'D1', '--no-code', '--why', '只改文案，没有代码改动', '--requirement-file', join(dir, 'req.txt'), '--title', '首页问候', '--platform', 'web');
  assert.deepEqual({ ...p, requirement: { ...p.requirement, sha: p.requirement.sha.length } },
    { kind: 'plan', demand: 'D1', title: '首页问候', platform: 'web', revision: 1, requirement: { sha: 12, chars: 26 } });
  const again = ak(dir, 'plan', 'new', 'D1', '--no-code', '--why', '只改文案，没有代码改动', '--no-requirement', '重复建', '--json');
  assert.notEqual(again.status, 0);
  assert.match(JSON.parse(again.stdout).refused, /已有评审单/);
  assert.match(JSON.parse(ak(dir, 'plan', 'new', 'D2', '--bogus', 'x', '--json').stdout).refused, /不认识这些参数/);
});

test('要人答的卡片带答复项：批准评审单两个选项，填空写明参数名', () => {
  const dir = drafted();
  const card = json(dir, 'export', 'D1').cards.find(c => c.subject === 'plan_approval');
  assert.ok(card, '等批准');
  const [it] = card.answer;
  assert.deepEqual(it.argv, ['plan']);
  assert.deepEqual(it.slots, [{ name: 'by', flag: '--by' }, { name: 'quote', flag: '--quote' }, { name: 'pick' }]);
  assert.deepEqual(it.options.map(o => o.args), [['approve', 'D1'], ['return', 'D1']]);
  assert.equal(it.pick, 'required');
});

test('看板照答复项批准评审单：选「批准」就批了，批准人是本机主人、原话带上点了什么', async () => {
  const dir = drafted();
  const key = json(dir, 'export', 'D1').cards.find(c => c.subject === 'plan_approval').answer[0].key;
  const { server, url } = await startServer({ roots: [dir], port: 0 });
  try {
    const id = (await (await fetch(url + '/healthz')).json()).projects[0].id;
    const cookie = ((await fetch(`${url}/p/${id}/`)).headers.get('set-cookie') || '').split(';')[0];
    const r = await fetch(`${url}/p/${id}/${'de' + 'cide'}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: url, cookie },
      body: JSON.stringify({ action: 'answer', demand: 'D1', key, choice: 0, note: '范围可以' }) });
    assert.equal(r.status, 200, JSON.stringify(await r.json()));
  } finally { server.close(); }
  const plan = JSON.parse(readFileSync(join(dir, 'state', 'plans', 'D1.json'), 'utf8'));
  assert.ok(plan.approved_at);
  const ex = json(dir, 'export', 'D1');
  assert.equal(ex.plan.approved, true);
  assert.match(ex.plan.approved_by, /\S/);
  assert.ok(!ex.cards.some(c => c.subject === 'plan_approval'));
});

test('拍板卡片的答复项：选项按序号、照推荐各一项，也可以不选只写话', () => {
  const dir = drafted();
  ok(dir, 'plan', 'finding', 'D1', '--what', '问候语要不要随语言切换', '--kind', 'spec_unclear', '--impact', '所有语言的首页', '--why', '产品没说清多语言怎么显示',
    '--option', '跟随系统语言 => 要补多语言文案', '--option', '只显示中文 => 外语用户看到中文', '--recommend', '跟随系统语言，外语用户更自然', '--decide', '问候语随不随语言切换', '--detail', '文案在首页组件里写死');
  const card = json(dir, 'export', 'D1').cards.find(c => c.subject === 'finding');
  assert.ok(card, JSON.stringify(json(dir, 'export', 'D1').cards.map(c => c.kind)));
  const [it] = card.answer;
  assert.deepEqual(it.argv.slice(0, 3), ['plan', 'decide', 'D1']);
  assert.equal(it.pick, 'optional');
  assert.deepEqual(it.options.map(o => o.args[0]), ['--option=1', '--option=2', '--option=recommend']);
});

test('export：用例阶段、运行计数、断言原文、证据文件按断言挂好，--files 带哈希；冒烟比对通过的包哈希进 env', () => {
  const dir = drafted();
  ok(dir, 'plan', 'approve', 'D1', '--by', 'owner', '--quote', '可以');
  ok(dir, 'run', 'c1', '--demand', 'D1');
  const run = readdirSync(join(dir, 'runs'))[0], rdir = join(dir, 'runs', run);
  mkdirSync(join(rdir, 'shots'), { recursive: true });
  writeFileSync(join(rdir, 'shots', 'obs-E1-1.png'), 'png');
  writeFileSync(join(rdir, 'shots', 'obs-E1-1.png.json'), '{}');
  writeFileSync(join(rdir, 'shots', 'step-n1.png'), 'step');
  const res = JSON.parse(readFileSync(join(rdir, 'result.json'), 'utf8'));
  res.results.E1 = { ...res.results.E1, status: 'pass', actual: '顶部显示你好', evidence: ['shots/obs-E1-1.png'] };
  res.smoke_env = { at: 'x', checks: [{ id: 'pkg_sha', ok: true }], pkg_sha256: 'a'.repeat(64) };
  writeFileSync(join(rdir, 'result.json'), JSON.stringify(res));

  const ex = json(dir, 'export', 'D1', '--files');
  assert.deepEqual(ex.demand, { id: 'D1', title: '首页问候', platform: 'web', status: 'active' });
  assert.deepEqual(ex.cases.map(c => c.case), ['c1']);
  assert.deepEqual(ex.runs.map(r => ({ ...r, at: !!r.at })), [{ run, case: 'c1', at: true, verdict: null,
    tally: { pass: 1, fail: 0, blocked: 0, todo: 0, skip: 0, na: 0 }, env: { ok: true, pkg_sha256: 'a'.repeat(64) } }]);
  assert.deepEqual(ex.expects, [{ run, id: 'E1', assert: '页面顶部显示「你好」', status: 'pass', actual: '顶部显示你好' }]);
  const shot = ex.files.find(f => f.path.endsWith('obs-E1-1.png'));
  assert.deepEqual(shot, { path: `runs/${run}/shots/obs-E1-1.png`, run, expect: 'E1', expects: ['E1'], kind: 'shot', sha256: createHash('sha256').update('png').digest('hex'), bytes: 3 });
  assert.equal(ex.files.find(f => f.path.endsWith('step-n1.png')).expect, null, '过程截图不挂断言');
  assert.ok(!ex.files.some(f => f.path.endsWith('.png.json')), '截图旁的附带记录不算证据');
  assert.equal(json(dir, 'export', 'D1').files[0].sha256, null, '不带 --files 不读文件');
  // 同一份文件是两条断言的证据：两条都挂上，不是后记的那条把前一条盖掉
  res.results.E9 = { status: 'pass', actual: '同一张图', evidence: ['shots/obs-E1-1.png'] };
  writeFileSync(join(rdir, 'result.json'), JSON.stringify(res));
  assert.deepEqual(json(dir, 'export', 'D1').files.find(f => f.path.endsWith('obs-E1-1.png')).expects, ['E1', 'E9']);
  assert.deepEqual(json(dir, 'next', 'D1').cards, json(dir, 'export', 'D1').cards, '和 next 是同一份计算');
});

test('export 只读：跑完不改任何文件；没有的需求拒收', () => {
  const dir = drafted();
  const snap = () => readdirSync(join(dir, 'state'), { recursive: true }).sort().map(f => { try { return f + readFileSync(join(dir, 'state', f), 'utf8'); } catch { return f; } }).join('\n');
  const before = snap();
  json(dir, 'export', 'D1', '--files');
  assert.equal(snap(), before);
  assert.match(JSON.parse(ak(dir, 'export', 'D9', '--json').stdout).refused, /没有需求 D9/);
});
