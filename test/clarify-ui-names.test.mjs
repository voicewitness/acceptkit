// clarify 的界面字核对：叫人点 / 找的「名字」要在被测代码里逐字找得到。
// 但读的是文件 / 工具输出的断言（不在界面上验），「」里是文件里的字段名和取值，不是界面上的字 —— 不核对。
// 12-01 实测：「怎么看」引用计数文件里方法名那一行，被判「照页面上实际的字写」，和「行名写在「」里」两头卡住。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');

test('界面上验的断言照旧核对界面字；读文件的断言里「」引用的字段不核对', () => {
  const repo = mkdtempSync(join(tmpdir(), 'acceptkit-repo-'));
  writeFileSync(join(repo, 'Home.swift'), 'let title = "你好"; let tab = "首页"\n');
  spawnSync('git', ['init', '-q'], { cwd: repo }); spawnSync('git', ['add', '.'], { cwd: repo });
  spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'x'], { cwd: repo });
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-uinames-'));
  for (const d of ['cases', 'runs', 'state/plans', 'state/rounds', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  writeFileSync(join(dir, 'state', 'rounds', 'D1.json'), JSON.stringify({ demand: 'D1', repos: [{ name: 'app', path: repo }], rounds: [] }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', title: '首页', platform: 'web', input: 'real', origin: { id: 'D1' },
    tree: [{ op: '打开「首页」', tags: { carrier: 'page' }, expect: [
      { id: 'E1', assert: '首页显示问候', see: ['看「欢迎回来」这一行'] },
      { id: 'E2', assert: '命中计数记下了调用', via: 'cli', why_not_ui: '计数只在工具输出里', see: ['看计数文件里「-ResourceLoader.pathForURL:」这一行的 hits 是不是 ≥ 1'] },
    ] }] }));
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } });
  assert.equal(ak('plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '首页', '--platform', 'web').status, 0);
  assert.equal(ak('plan', 'add-case', 'D1', '--surface', 'S1', '--change', '首页加了问候语', '--reuse', 'c1', '--risk', '看不到问候', '--uncovered', '其他页').status, 0);
  const r = ak('clarify', 'c1', '--json');
  const miss = JSON.parse(r.stdout).items.filter(i => /逐字找不到/.test(i.msg));
  assert.deepEqual(miss.map(i => i.at), ['E1'], '界面断言照旧核对；读文件的 E2 不核对');
  assert.match(miss[0].msg, /欢迎回来/);
});
