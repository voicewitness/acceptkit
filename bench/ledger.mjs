#!/usr/bin/env node
// 跑分台账：每次打完分记一行（哪些应用、分数、acceptkit 版本、执行模型、判官模型、这次算调参还是盲测）。
// 为什么要有：跑分最容易自欺的两件事，一是在同一批应用上「看分改工具」再报分，二是读过标准答案的应用拿来当盲测。
// 两件事都能从记录里查出来，所以由这里拒收，不靠自觉（docs/benchmark.md）：
//   · 盲测（--split holdout）的应用以前在台账里出现过（调过、测过）或标准答案被读过（gold-read），拒收；
//   · 盲测时 acceptkit 工作区有没提交的改动，拒收（结论要能对回一个提交）。
// 台账是用户自己的跑分数据，放在跑分目录里（--ledger），不进仓库。
import { readFileSync, appendFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AK = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [cmd, ...rest] = process.argv.slice(2);
const opt = {};
for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) { const k = rest[i].slice(2); opt[k] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true; }
const die = m => { console.error('ledger: ' + m); process.exit(1); };
const file = opt.ledger ? resolve(String(opt.ledger)) : die('缺 --ledger <台账文件>（放在跑分目录里，例：<跑分目录>/ledger.jsonl）');
const rows = () => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const seen = () => { const m = new Map(); for (const r of rows()) for (const id of r.kind === 'gold-read' ? r.apps : r.apps.map(a => a.id)) if (!m.has(id)) m.set(id, r.kind === 'gold-read' ? `标准答案在 ${r.at.slice(0, 10)} 被读过（${r.why}）` : `${r.at.slice(0, 10)} 的「${r.round}」跑过`); return m; };
const git = (...a) => execFileSync('git', ['-C', AK, ...a], { encoding: 'utf8' }).trim();

if (cmd === 'gold-read') {
  // 读过标准答案的应用（例：拿它们的标准清单统计性质目录）登记在这里，以后不能当盲测
  const ids = String(opt.apps || die('缺 --apps <应用编号，逗号分隔；或 @文件，一行一个>'));
  const apps = (ids.startsWith('@') ? readFileSync(ids.slice(1), 'utf8').split(/\s+/) : ids.split(',')).map(s => s.trim()).filter(Boolean);
  const why = String(opt.why || '').trim(); if (why.length < 4) die('--why 写清读它们的标准答案做什么');
  appendFileSync(file, JSON.stringify({ kind: 'gold-read', at: new Date().toISOString(), apps, why }) + '\n');
  console.log(`✓ 登记 ${apps.length} 个应用的标准答案已读过：以后不能当盲测`);
} else if (cmd === 'add') {
  const outputs = resolve(String(opt.outputs || die('缺 --outputs <打分输出目录，下面每个应用一个子目录，含 score.json>')));
  const split = String(opt.split || die('缺 --split tuning|holdout（看过分数还会改工具的 = tuning；只跑一次、不改工具的 = holdout）'));
  if (!['tuning', 'holdout'].includes(split)) die('--split 只能是 tuning 或 holdout');
  for (const k of ['round', 'executor', 'judge']) if (!opt[k] || opt[k] === true) die(`缺 --${k}`);
  const apps = readdirSync(outputs).filter(d => existsSync(join(outputs, d, 'score.json'))).sort().map(id => {
    const o = JSON.parse(readFileSync(join(outputs, id, 'score.json'), 'utf8')).overall;
    return { id, p: o.precision, r: o.recall, f1: o.f1, coverage: o.coverage, items: o.num_pred_item };
  });
  if (!apps.length) die(`${outputs} 下没有带 score.json 的应用目录：先打分`);
  const sha = git('rev-parse', '--short', 'HEAD'), dirty = !!git('status', '--porcelain', '--', '.', ':!bench');
  if (split === 'holdout') {
    const s = seen(), bad = apps.filter(a => s.has(a.id));
    if (bad.length) die(`这些应用不是没见过的，不能算盲测：\n${bad.map(a => `   · ${a.id}：${s.get(a.id)}`).join('\n')}\n  记成 --split tuning，或另抽没见过的应用`);
    if (dirty) die('acceptkit 工作区有没提交的改动：盲测的结论要能对回一个提交，先提交再跑');
  }
  const avg = k => +(apps.reduce((s, a) => s + (a[k] || 0), 0) / apps.length).toFixed(4);
  const row = { kind: 'score', at: new Date().toISOString(), round: String(opt.round), split, executor: String(opt.executor), judge: String(opt.judge),
    acceptkit: { sha, dirty }, ...(opt.note ? { note: String(opt.note) } : {}), avg: { p: avg('p'), r: avg('r'), f1: avg('f1') }, apps };
  appendFileSync(file, JSON.stringify(row) + '\n');
  console.log(`✓ 记下「${row.round}」（${split}，${apps.length} 个应用）：P ${row.avg.p}  R ${row.avg.r}  F1 ${row.avg.f1}  acceptkit ${sha}${dirty ? '+未提交' : ''}`);
} else if (cmd === 'list') {
  for (const r of rows()) {
    if (r.kind === 'gold-read') { console.log(`${r.at.slice(0, 10)}  读过标准答案  ${r.apps.length} 个应用（${r.why}）`); continue; }
    console.log(`${r.at.slice(0, 10)}  ${r.round.padEnd(10)} ${r.split.padEnd(8)} F1 ${r.avg.f1}  P ${r.avg.p}  R ${r.avg.r}  ${r.apps.length} 个  执行 ${r.executor} · 判官 ${r.judge} · acceptkit ${r.acceptkit.sha}${r.acceptkit.dirty ? '+未提交' : ''}`);
  }
  const s = seen(); if (opt.fresh) { const all = String(opt.fresh).split(',').map(x => x.trim()); console.log(`没见过的：${all.filter(x => !s.has(x)).join(' ') || '（没有）'}`); }
} else die('用法：node bench/ledger.mjs gold-read|add|list --ledger <文件> …（见 docs/benchmark.md）');
