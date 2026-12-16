// 性质研究：从需求原文认出这次要钉哪些性质，对账评审单里的用例有没有覆盖。
//
// 为什么要有：AI 写用例时只会沿着需求原文的正向路径走，「不能选过去的日期」「同一单只能评一次」这类约束，
// 需求里常常一句带过或干脆没写（隐含要求），用例里就没有；写了的，判据也多半停在「有内容」。
// 这里只做算得出来的事：按性质目录（core/property-catalog.mjs）在原文里认出功能的样子、列出该碰的输入和预期出处，
// 再看用例里哪条断言认领了它（断言上 oracle.pattern）。没认领的要么补用例，要么写清不测的理由 —— 不能悄悄漏掉。
// 认出来的只是线索：原文里出现「日期」不等于一定有日期方向的约束，不适用的写理由跳过即可。
import { createHash } from 'node:crypto';
import { PATTERNS, patternsFor, patternById, ORACLE_SAY } from './property-catalog.mjs';

// 登记了需求原文的评审单才对账：从代码改动出发的（scope 研究覆盖）、修一个 bug 的，不强求这一步。
// 照需求写用例的，skill 里规定先登记原文（props <D> --text-file）；登记了就不能有悄悄漏掉的性质
export const propsApply = plan => !!plan?.props?.requirement;

export function setRequirement(plan, text) {
  const t = String(text || '').trim();
  if (t.length < 20) return '需求原文太短（不到 20 个字）：贴完整的需求描述，性质是从原文里认出来的';
  plan.props = { ...(plan.props || {}), requirement: { text: t, sha: createHash('sha256').update(t).digest('hex').slice(0, 12), at: new Date().toISOString() } };
  return null;
}

/** 用例里认领了某个性质的断言：[{ pattern, ref: '用例:E3', from }] */
function claimsIn(cases) {
  const out = [];
  for (const { name, c } of cases) {
    (function w(ns) { for (const n of ns || []) { for (const e of n.expect || []) if (e.oracle?.pattern) out.push({ pattern: e.oracle.pattern, ref: `${name}:${e.id}`, from: e.oracle.from }); w(n.children); } })(c?.tree);
  }
  return out;
}

/** → { requirement, rows: [{ p, covered, skip }], gaps: [pattern id] } */
export function propsCoverage(plan, cases) {
  const req = plan?.props?.requirement?.text || '';
  const skip = plan?.props?.skip || {}, claims = claimsIn(cases);
  const matched = patternsFor(req), ids = new Set(matched.map(p => p.id));
  // 用例认领了、原文里没认出来的也列上（执行者看出来的隐含要求）
  const extra = PATTERNS.filter(p => !ids.has(p.id) && claims.some(x => x.pattern === p.id));
  const rows = [...matched, ...extra].map(p => ({ p, covered: claims.filter(x => x.pattern === p.id).map(x => x.ref), skip: skip[p.id] || null }));
  return { requirement: !!req, rows, gaps: rows.filter(r => !r.covered.length && !r.skip).map(r => r.p.id) };
}

/** 评审单批准前的硬错（engine planQuality 调） */
export function propsErrors(plan, cases) {
  if (!propsApply(plan)) return [];
  const D = plan.demand;
  const { rows, gaps } = propsCoverage(plan, cases);
  return gaps.map(id => { const r = rows.find(x => x.p.id === id);
    return `性质「${r.p.title}」没有断言认领（断言上写 oracle.pattern: "${id}"），也没写不测的理由（acceptkit props ${D} --skip ${id} --why "…"）`; });
}

const rate = p => `${p.bugs}/${p.n}`;
/** 人读的研究清单 */
export function formatProps(D, plan, cov) {
  const lines = [`性质研究 · ${D}${plan?.props?.requirement ? `（需求原文 ${plan.props.requirement.sha}）` : ''}`];
  if (!cov.requirement) { lines.push(`   还没登记需求原文：acceptkit props ${D} --text-file <文件>`); return lines.join('\n'); }
  if (!(plan?.surfaces || []).some(x => (x.new || []).length || (x.reuse || []).length)) lines.push(`   评审单里还没挂用例：认领是按评审单里的用例算的，写好用例后 acceptkit plan add-case ${D} … 再看`);
  lines.push('   按「这类功能被做错的比例」排序（数据：公开评测 WebTestBench 90 个 AI 生成应用的标准检查清单，做错条数 / 总条数）');
  lines.push('   每一项：真的去填「去碰」的值；判据写成和「预期」里的具体值比；断言上写 oracle: { pattern, from, cite[, probe] }');
  for (const { p, covered, skip } of cov.rows) {
    const mark = covered.length ? '✅' : skip ? '➖' : '❌';
    lines.push(`\n${mark} ${p.id}  ${p.title}   做错 ${rate(p)}`);
    lines.push(`   去碰：${p.probes.join('；')}`);
    lines.push(`   预期：${p.expect}   出处：${p.from.map(k => ORACLE_SAY[k]).join(' / ')}`);
    if (covered.length) lines.push(`   认领：${covered.join('、')}`);
    else if (skip) lines.push(`   不测：${skip.why}`);
    else lines.push(`   没认领：补一条断言（oracle.pattern: "${p.id}"），或不适用就 acceptkit props ${D} --skip ${p.id} --why "…"`);
  }
  return lines.join('\n');
}

export function formatCatalog() {
  const out = ['性质目录（与业务无关的测法；数据：WebTestBench 90 个应用，做错条数 / 总条数）', '预期出处：' + Object.entries(ORACLE_SAY).map(([k, v]) => `${k}=${v}`).join('，')];
  for (const layer of ['constraint', 'interaction', 'content']) {
    out.push(`\n── ${{ constraint: '约束（这些输入该被拒）', interaction: '交互（做了之后）', content: '内容（显示的东西）' }[layer]}`);
    for (const p of PATTERNS.filter(x => x.layer === layer)) out.push(`  ${p.id.padEnd(18)} ${p.title}   做错 ${rate(p)}\n     去碰：${p.probes.join('；')}\n     预期：${p.expect}`);
  }
  return out.join('\n');
}
export { patternById };
