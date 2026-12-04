// 前置框要和预期框一样把操作步骤逐条编号列出来（owner 两次指出过：前置糊成一段话）。
// 节点上那句长文案是生成的，不上前置框；前置挂的操作有人看步骤，就按步骤 1、2、3 画。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');
const DASH = join(dirname(BIN), '..', 'core', 'dashboard.mjs');

test('前置框按操作的人看步骤编号展开，不贴节点原文', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-test-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  const env = { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir };
  const ak = (...a) => { const r = spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env }); assert.equal(r.status, 0, a.join(' ') + '\n' + r.stderr); return r; };
  ak('ops', 'set', 'start-with-flag', '--platform', 'web', '--title', '带开关启动', '--why', '开关只在启动时读', '--kind', 'act', '--how', 'open ?flag={param.flag}',
    '--human', '关掉页面', '--human', '用地址 ?flag={param.flag} 重新打开', '--human', '等顶部出现「首页」');
  const LONG = '带开关冷启动页面（从书签打开带不上开关，要手输地址并加参数），等待顶部出现首页标题再继续';
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', title: '开关生效', platform: 'web', classifications: { carrier: ['page'] },
    tree: [{ op: LONG, op_id: 'start-with-flag', params: { flag: 'on' }, tags: { carrier: 'page' }, expect: [{ id: 'E1', assert: '页面顶部显示「新版」' }],
      children: [{ op: LONG + '（第二次）', op_id: 'start-with-flag', params: { flag: 'off' }, tags: { carrier: 'page' }, expect: [{ id: 'E2', assert: '页面顶部显示「旧版」' }] }] }] }));
  const out = join(dir, 'board.html');
  const b = spawnSync(process.execPath, [DASH, out], { cwd: dir, encoding: 'utf8', env }); assert.equal(b.status, 0, b.stderr);
  const html = readFileSync(out, 'utf8');
  const i = html.indexOf('<div class="mm-k">前置</div>'); assert.ok(i > 0, '有前置框');
  const box = html.slice(i, html.indexOf('<div class="mm-brs">', i));
  assert.match(box, /<ol class="mm-presteps"><li>关掉页面<\/li><li>用地址 \?flag=on 重新打开<\/li><li>等顶部出现「首页」<\/li><\/ol>/, '三步按序编号，参数已填');
  assert.ok(!box.includes(LONG), '节点上的长文案不上前置框');
  const j = html.indexOf('<div class="mm-k">步骤</div>', i); assert.ok(j > 0, '有步骤框');
  const step = html.slice(j, html.indexOf('<div class="mm-exps">', j));
  assert.match(step, /带开关启动[\s\S]*<ol class="mm-presteps"><li>关掉页面<\/li><li>用地址 \?flag=off 重新打开<\/li>/, '步骤框同样逐条展开');
  assert.ok(!step.includes(LONG), '步骤框也不贴节点长文案');
});

test('看板脑图上不合规的分组（Q43）就地标出', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-test-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] } }));
  const env = { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir };
  writeFileSync(join(dir, 'cases', 'g.case.json'), JSON.stringify({ case: 'g', title: 't', platform: 'web', classifications: { carrier: ['page'] },
    tree: [{ op: '打开首页', tags: { carrier: 'page' }, expect: [{ id: 'E0', assert: '首页打开' }],
      children: [{ kind: 'group', op: 'C1 两步序列的正向语义', expect: [{ id: 'E1', assert: '计数加一' }] }, { kind: 'group', op: '看计数', children: [{ op: '点「加一」', tags: { carrier: 'page' }, expect: [{ id: 'E2', assert: '计数是 1' }] }] }] }] }));
  const out = join(dir, 'board.html');
  const b = spawnSync(process.execPath, [DASH, out], { cwd: dir, encoding: 'utf8', env }); assert.equal(b.status, 0, b.stderr);
  const html = readFileSync(out, 'utf8');
  assert.match(html, /C1 两步序列的正向语义<div class="warnline">这个分组下面没有步骤[^<]*<\/div><div class="warnline">这个分组名字以编号开头/);
  assert.doesNotMatch(html, /看计数<div class="warnline">/, '装了步骤、名字正常的分组不标');
});
