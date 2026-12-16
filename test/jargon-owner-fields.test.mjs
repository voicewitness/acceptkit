// 看板上给 owner 看的字段都过同一份行话清单（core/jargon.mjs）：内核的 + 项目在 quality.jargon 登记的。
// 12-01 实测：项目登记了「未翻」，它却出现在断言的豁免理由、「怎么看」和评审单修订历史里 —— 那几处原来不扫。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RULES } from '../core/case-quality.mjs';
import { findingProblems, blockerAskProblems } from '../core/finding-quality.mjs';
import { setProjectJargon } from '../core/jargon.mjs';

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'acceptkit.mjs');
const J = [{ match: '未翻|没翻', say: '直接写开关的值（例：重启前开关还是关的）' }];

test('Q16 扫前提、怎么看、豁免理由、为什么不在界面上验、因果说明、守卫理由', () => {
  const q16 = RULES.find(r => r.id === 'Q16');
  const c = { case: 'x', title: '冷启装配', preconditions: [{ text: '开关未翻' }],
    tree: [{ op: '冷启动', expect: [{ id: 'E1', assert: '装配一致', see: ['看重启前可能未翻的那一行'], why_not_ui: '没翻时界面不显示',
      quality_waive: [{ rule: 'Q04', why: '重启前没翻' }], because: { why: '未翻就不走新链' }, observe: { op: 'o', guards: [{ why: '防止没翻' }] } }] }] };
  const at = q16.check({ c, cfg: { jargon: J } }).map(x => x.msg.split('里有')[0]);
  assert.deepEqual(at.sort(), ['为什么不在界面上验', '前提', '因果说明', '守卫的理由', '怎么看', '豁免理由'].sort());
});

test('finding 和阻塞问题也认项目登记的行话', () => {
  setProjectJargon(J);
  const f = { what: '重启前开关未翻', kind: 'design_gap', impact: '冷启用户', why: '没翻时走老链', options: [{ label: '修', effect: '多一次发版' }, { label: '不修', effect: '老链兜底' }], recommend: '修', decide: '修不修？' };
  assert.ok(findingProblems(f).some(x => /未翻/.test(x)));
  const b = { ask: { question: '重启前没翻要不要先跳过？', why: '要权限', options: [{ label: '跳过', effect: '少验一段' }, { label: '等', effect: '晚一天' }], recommend: '等' } };
  assert.ok(blockerAskProblems(b).some(x => /没翻/.test(x)));
  setProjectJargon([]);
});

test('评审单写入口（plan recheck --why、add-case 的说明）过同一份清单', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-jargon-'));
  for (const d of ['cases', 'runs', 'state/plans', 'knowledge', 'ops']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 't', gate: { allow: [] }, quality: { jargon: J } }));
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', title: '首页问候语', platform: 'web', input: 'real', classifications: { carrier: ['page'] },
    tree: [{ op: '打开「首页」', tags: { carrier: 'page' }, shows: ['你好'], expect: [{ id: 'E1', assert: '显示「你好」' }] }] }));
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, ACCEPTKIT_PROJECT: dir, HOME: dir } });
  assert.equal(ak('plan', 'new', 'D1', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：没有代码改动', '--title', '首页问候', '--platform', 'web').status, 0);
  const bad = ak('plan', 'add-case', 'D1', '--surface', 'S1', '--change', '首页加了问候语', '--reuse', 'c1', '--risk', '开关未翻时看不到问候', '--uncovered', '其他页');
  assert.notEqual(bad.status, 0); assert.match(bad.stderr, /改坏了会怎样[\s\S]*未翻[\s\S]*直接写开关的值/);
  assert.equal(ak('plan', 'add-case', 'D1', '--surface', 'S1', '--change', '首页加了问候语', '--reuse', 'c1', '--risk', '看不到问候', '--uncovered', '其他页').status, 0);
  assert.equal(ak('plan', 'approve', 'D1', '--by', 'owner', '--quote', '可以').status, 0);
  writeFileSync(join(dir, 'cases', 'c1.case.json'), JSON.stringify({ case: 'c1', title: '首页问候语', platform: 'web', input: 'real', classifications: { carrier: ['page'] },
    tree: [{ op: '打开「首页」', tags: { carrier: 'page' }, shows: ['你好'], expect: [{ id: 'E1', assert: '显示「你好」二字' }] }] }));
  assert.match(ak('plan', 'recheck', 'D1', '--why', '重启前可能未翻').stderr, /修订理由[\s\S]*未翻/);
});
