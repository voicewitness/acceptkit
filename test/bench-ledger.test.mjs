// 跑分台账：盲测只收没见过的应用（没跑过、标准答案没读过），且 acceptkit 没有未提交的改动（docs/benchmark.md）。
// 来由：12-08 在同一批 8 个应用上看分改工具三轮，分数不能当盲测报；性质目录读过另外 90 个应用的标准答案
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const L = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bench', 'ledger.mjs');
const run = (...a) => spawnSync(process.execPath, [L, ...a], { encoding: 'utf8' });

test('盲测拒收见过的应用；调参照收', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ak-ledger-')), ledger = join(dir, 'ledger.jsonl'), out = join(dir, 'out');
  const score = (id, f1) => { mkdirSync(join(out, id), { recursive: true }); writeFileSync(join(out, id, 'score.json'), JSON.stringify({ overall: { precision: 1, recall: f1, f1, coverage: 1, num_pred_item: 5 } })); };
  score('A1', 0.5); score('A2', 0.7);
  const base = ['--ledger', ledger, '--outputs', out, '--round', 'r1', '--executor', 'm', '--judge', 'j'];
  assert.equal(run('gold-read', '--ledger', ledger, '--apps', 'A2', '--why', '统计目录').status, 0);
  const hold = run('add', ...base, '--split', 'holdout');
  assert.notEqual(hold.status, 0); assert.match(hold.stderr, /A2：标准答案/);
  assert.equal(run('add', ...base, '--split', 'tuning').status, 0);
  rmSync(join(out, 'A2'), { recursive: true });
  // A1 已经在调参轮跑过：也不能再当盲测
  assert.match(run('add', ...base, '--split', 'holdout').stderr, /A1：.*r1」跑过/);
  assert.match(run('list', '--ledger', ledger, '--fresh', 'A1,A2,A3').stdout, /没见过的：A3/);
  rmSync(dir, { recursive: true, force: true });
});
