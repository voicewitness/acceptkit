// acceptkit 结果 → WebTestBench 的 result_extracted.md（- [x] ID: 描述 = 通过；- [ ] ID: 描述 = 没通过 / 验不了）
// 用法：node export.mjs <应用运行目录，如 <跑分目录>/<轮次>/WebTestBench_0082> <输出目录（打分输出目录下以应用编号命名的子目录）>
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const [app, out] = process.argv.slice(2);
const proj = join(app, 'proj');
const cases = readdirSync(join(proj, 'cases')).filter(f => f.endsWith('.case.json')).map(f => JSON.parse(readFileSync(join(proj, 'cases', f), 'utf8')));
const runs = existsSync(join(proj, 'runs')) ? readdirSync(join(proj, 'runs')).sort() : [];
const latest = {};
for (const r of runs) { const p = join(proj, 'runs', r, 'result.json'); if (!existsSync(p)) continue; const j = JSON.parse(readFileSync(p, 'utf8')); latest[j.case] = j; }
const walk = (ns, f) => { for (const n of ns || []) { f(n); walk(n.children, f); } };
const rows = [], tally = { pass: 0, fail: 0, blocked: 0, other: 0 };
for (const c of cases) walk(c.tree, n => { for (const e of n.expect || []) {
  const st = latest[c.case]?.results?.[e.id]?.status || 'todo';
  tally[st in tally ? st : 'other']++;
  rows.push({ id: e.id, line: `- [${st === 'pass' ? 'x' : ' '}] ${e.id}: ${String(e.assert).replace(/\s+/g, ' ')}`, st });
} });
rows.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'result_extracted.md'), `# Test Result\n\n${rows.map(r => r.line).join('\n')}\n`);
writeFileSync(join(out, 'acceptkit_status.json'), JSON.stringify({ tally, items: rows.map(({ id, st }) => ({ id, st })) }, null, 1));
console.log(JSON.stringify(tally));
