// L4 一份计算：「等不等你、等你几件」只由 next 定（卡片的 who，core/next.mjs whoOf），看板只照着画。
// 两次事故都是看板自己另算了一遍、和 next 对不上：
//   11-21：next 有执行者的活，看板写「没有等你的事」；
//   12-10：评审单改了已有用例（没新加）在等批准，需求页顶上写「现在没有要你做的事」，
//          同一页的用例板又把执行者自己的能力缺口写成「需要你拍板」。
// 这里不逐条测文案，测的是不变量：看板上说要你做的，和 next 给 owner 的卡片是同一批。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { whoOf } from '../core/next.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'acceptkit.mjs');
const DASH = join(ROOT, 'core', 'dashboard.mjs');

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-owner-todo-'));
  for (const d of ['cases', 'runs', 'state/plans', 'state/blockers', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 'owner-todo', gate: { allow: [] } }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({
    case: 'c1', title: '启动检查', platform: 'ios', classifications: { carrier: ['app'] },
    tree: [{ op: '启动', tags: { carrier: 'app' }, expect: [{ id: 'E1', assert: '冷启不崩溃' }, { id: 'E2', assert: '首页出现' }] }],
  }));
  const env = { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir };
  const ak = (...a) => { const r = spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env }); assert.equal(r.status, 0, `${a.join(' ')}\n${r.stderr}`); return r.stdout; };
  return { dir, env, ak };
}

test('评审单改了已有用例（没新加）等批准、执行者自己的能力缺口：看板说法与 next 的 who 一致', () => {
  const { dir, env, ak } = fixture();
  ak('plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '启动验收', '--platform', 'ios');
  ak('plan', 'add-case', 'D1', '--surface', 'S1', '--change', '改启动', '--reuse', 'c1', '--risk', '崩溃');
  ak('plan', 'approve', 'D1', '--by', 'owner', '--quote', '同意');
  // 批过之后再改：只多一个改动面、用例没增减 —— 仍然要 owner 重新批
  ak('plan', 'add-case', 'D1', '--surface', 'S2', '--change', '改首页', '--reuse', 'c1', '--risk', '白屏', '--why', '补一个改动面');

  // 一次运行里两条都卡住：E1 是执行者自己的能力缺口（已上报，但不归 owner 定）；E2 依赖外部、已写成问题问 owner
  const run = '2026-12-10-c1-r1';
  mkdirSync(join(dir, 'runs', run), { recursive: true });
  writeFileSync(join(dir, 'runs', run, 'result.json'), JSON.stringify({
    run, case: 'c1', run_seq: 1, session: 's1', demand: { id: 'D1' }, platform: 'ios', device: { udid: 'sim-1' }, started_at: '2026-12-10T10:00:00Z',
    results: { E1: { status: 'blocked', actual: '读不到启动日志' }, E2: { status: 'blocked', actual: '账号被限流' } },
  }));
  writeFileSync(join(dir, 'state', 'blockers', 'D1.jsonl'), [
    { id: 'B1', demand: 'D1', run, case: 'c1', expect: 'E1', kind: 'capability', unlock: '补一个读启动日志的观测', text: '读不到启动日志', reported: true, raised_at: '2026-12-10T10:01:00Z' },
    { id: 'B2', demand: 'D1', run, case: 'c1', expect: 'E2', kind: 'dependency', unlock: '申请限流放行', text: '账号被限流', reported: true, raised_at: '2026-12-10T10:01:00Z' },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
  ak('blockers', 'D1', '--set', 'B2', '--ask', '限流放行：你发我链接还是直接提交账号？', '--why-you', '服务端限流需要你协助豁免',
    '--option', '你发我链接 => 我去申请', '--option', '你直接提交 => 你提完我重测', '--recommend', '你发我链接：最快', '--not-mine', '限流放行只有 owner 能操作');

  // next：每张卡片都有 who，且就是 whoOf 的结果；owner 的正是「评审单等批」和「B2 的问题」
  const cards = JSON.parse(ak('next', 'D1', '--json')).cards;
  for (const c of cards) assert.equal(c.who, whoOf(c), `${c.kind}/${c.subject || ''} 的 who 不是 whoOf 算的`);
  const owner = cards.filter(c => c.who === 'owner');
  assert.deepEqual(owner.map(c => c.subject).sort(), ['blocker', 'plan_approval'], JSON.stringify(cards.map(c => [c.who, c.kind, c.subject])));
  assert.ok(owner.find(c => c.subject === 'blocker').blockers.includes('B2'));
  assert.ok(cards.some(c => c.who === 'exec' && c.blocker === 'B1'), 'B1 是执行者的卡片');

  const out = join(dir, 'board.html');
  const r = spawnSync(process.execPath, [DASH, out], { cwd: dir, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(out, 'utf8');
  const s = html.indexOf('<section class="panel" data-k="D1"'), d1 = html.slice(s, html.indexOf('</section>', s));
  const text = d1.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  // 需求页顶上：件数 = owner 卡片（同一个问题的阻塞合成一件），评审单这一件不因「没新加用例」漏掉
  assert.doesNotMatch(text, /现在没有要你做的事/);
  assert.match(text, new RegExp(`等你处理 ${owner.length} 件`));
  assert.match(text, /同不同意评审单 v2 的改动/);
  // 用例板：B2 写成等你拍板；B1（执行者自己的）不写成等你拍板
  const rows = [...d1.matchAll(/<div><b>\d+ 条<\/b>卡在：(.*?)<\/div>/g)].map(m => m[1].replace(/<[^>]+>/g, ''));
  assert.ok(rows.some(x => /账号被限流|限流/.test(x) && /需要你拍板/.test(x)), rows.join('\n'));
  assert.ok(rows.some(x => /启动日志/.test(x) && /不用你做什么/.test(x) && !/需要你拍板/.test(x)), rows.join('\n'));
});

test('whoOf：等人回答的只有带问题的 attention；还没写成问题的 attention 和其余卡片都是执行者的', () => {
  assert.equal(whoOf({ kind: 'attention', subject: 'plan_approval', question: '同意吗？' }), 'owner');
  assert.equal(whoOf({ kind: 'attention', subject: 'blocker' }), 'exec', '还没提给用户的阻塞：执行者先 --raise');
  for (const kind of ['blocker_own', 'blocker_unasked', 'run_needed', 'review_due', 'plan_draft', 'finding_unclear'])
    assert.equal(whoOf({ kind, question: '误带的问题' }), 'exec', kind);
});
