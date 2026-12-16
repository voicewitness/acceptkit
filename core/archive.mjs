// archive — 一个需求的数据包：评审单与它点名的用例，各自带原文（body）和展示层投影（view）。
//
// 给对接方同步用：对方只读 view 展示，不解析 body；body 原样留着，供以后恢复。
// 每个对象的 sha256 = sha256(body + "\n" + view)，清单 = 全部对象的 { kind, key, sha256 }。
// 版本号与历次清单存在本机数据库（store/db.mjs archive_manifests）：清单变了才加一，所以同一内容重复导出版本不变。
// 这里只放纯函数（投影、指纹、差异）；读文件、算阶段、记版本在引擎的 archive 命令里。
import { createHash } from 'node:crypto';
import { expandHuman, fillHuman } from './clarity.mjs';
import { uncoveredText } from './plan-gate.mjs';

export const ARCHIVE_FORMAT = 'acceptkit.archive';
export const ARCHIVE_V = 1;

export const objectSha = (body, view) => createHash('sha256').update(`${body}\n${view}`).digest('hex');

const plain = v => typeof v === 'string' ? v : JSON.stringify(v);
const firstPlatform = c => String(c.platform || '').split(/[,/]/)[0] || null;

/** 断言摘要：操作树各节点的 expect[] 递归摘出（断言原文 + 预期值出处） */
export function caseExpects(c) {
  const out = [];
  const walk = ns => (ns || []).forEach(n => {
    for (const e of n.expect || []) out.push({ id: e.id, assert: e.assert || '',
      ...(e.oracle?.from ? { oracle_from: e.oracle.from } : {}), ...(e.oracle?.cite ? { oracle_cite: String(e.oracle.cite) } : {}) });
    walk(n.children);
  });
  walk(c.tree);
  return out;
}

/** 用例的展示层：和看板用例详情同一套画法（前置 / 步骤 / 预期），挂了操作的节点展开成人看的步骤，用到的配置集带上标题和各项 */
export function caseView(c, { ops = {}, sets = {}, stage = null, use = 'reuse' } = {}) {
  const plat = firstPlatform(c);
  const humanOfOp = (id, params) => id && ops[id] ? fillHuman(expandHuman(ops, id, new Set(), plat), params || {}) : [];
  // 节点标题：挂了操作写操作标题（节点上的长文案是生成的，看板同样只在没挂操作时显示它）
  const isOp = n => n.kind !== 'group' && Boolean(n.op_id && ops[n.op_id]);
  const label = n => (isOp(n) && ops[n.op_id].title) || String(n.op || '');
  // 预期怎么看：断言自己写了 see 用它，否则取观测操作在这条用例运行端（ios / android / web）的人看步骤；人判的写人判理由
  const expectHuman = e => {
    if (e.judge === 'human') return e.human_why ? [`人看：${e.human_why}`] : [];
    const see = [].concat(e.see || []).filter(Boolean);
    const b = e.observe?.by ? (e.observe.by[plat] || Object.values(e.observe.by)[0]) : e.observe;
    if (see.length) return fillHuman(see, b?.params || {});
    return b?.op ? humanOfOp(b.op, b.params) : [];
  };
  const cfgIds = [];
  const noteCfg = ids => { for (const id of [].concat(ids || [])) if (!cfgIds.includes(id)) cfgIds.push(id); };
  noteCfg(c.config);
  const step = n => {
    noteCfg(n.config);
    const params = Object.fromEntries(Object.entries(n.params || {}).map(([k, v]) => [k, plain(v)]));
    // op：这一步挂的是登记过的固定操作（label 是操作名，params 是这一次的差异），页面据此把操作名标出来
    return { label: label(n), ...(isOp(n) ? { op: true } : {}), ...(n.kind === 'group' ? { group: true } : {}),
      ...(Object.keys(params).length ? { params } : {}),
      ...([].concat(n.config || []).length ? { config: [].concat(n.config) } : {}),
      human: n.kind === 'group' ? [] : humanOfOp(n.op_id, n.params),
      expects: (n.expect || []).map(e => ({ id: e.id, assert: e.assert || '', human: expectHuman(e) })),
      children: (n.children || []).map(step) };
  };
  // 只有一个根、根上没挂预期：根就是起点（看板的前置框画的就是它），图从它的子节点开始；否则每个根各是一条步骤
  const roots = c.tree || [];
  const single = roots.length === 1 && !(roots[0].expect || []).length;
  const steps = single ? (noteCfg(roots[0].config), (roots[0].children || []).map(step)) : roots.map(step);
  const preconditions = [].concat(c.preconditions || []).map(p => typeof p === 'string' ? p : String(p?.text || '')).filter(Boolean);
  return {
    case: c.case, title: c.title || c.case, ...(c.why ? { why: String(c.why) } : {}), stage, use,
    preconditions,
    expects: caseExpects(c),
    mindmap: {
      pre: { start: single ? label(roots[0]) : '', ...(single && isOp(roots[0]) ? { start_op: true } : {}), ...(single ? { start_human: humanOfOp(roots[0].op_id, roots[0].params) } : {}),
        config: cfgIds.map(id => sets[id]
          ? { id, title: sets[id].title || id, items: (sets[id].items || []).map(x => ({ key: x.key, value: plain(x.value), ...(x.kind ? { kind: x.kind } : {}) })) }
          : { id, title: id, items: [], missing: true }),
        preconditions },
      steps,
    },
    oversize: false,
  };
}

/** 评审单的展示层：版本、批准、指纹、相对上次批准的增减、退回意见、各改动面（没覆盖的点统一成文字） */
export function planView(plan, { fingerprint, delta }) {
  const r = plan.returned;
  return {
    revision: plan.revision, fingerprint, approved: !!plan.approved_at,
    ...(plan.approved_by ? { approved_by: plan.approved_by } : {}), ...(plan.approved_at ? { approved_at: plan.approved_at } : {}),
    delta,
    returned: r ? [{ by: r.by || '', quote: r.quote || '', at: r.at || '' }] : [],
    surfaces: (plan.surfaces || []).map(s => ({ id: s.id, change: s.change || s.title || '', new: [...(s.new || [])], reuse: [...(s.reuse || [])],
      ...(s.risk ? { risk: String(s.risk) } : {}), ...(uncoveredText(s) ? { uncovered: uncoveredText(s) } : {}) })),
  };
}

/** 组装数据包：objects = [{ kind, key, body, view }]（view 已是字符串）；after = 对照的旧清单（null 给全部） */
export function packArchive({ demand, rev, objects, after = null }) {
  const all = objects.map(o => ({ ...o, sha256: objectSha(o.body, o.view) }));
  const manifest = all.map(({ kind, key, sha256 }) => ({ kind, key, sha256 }));
  const had = after ? new Set(after.map(x => `${x.kind}\0${x.key}\0${x.sha256}`)) : null;
  const pick = had ? all.filter(o => !had.has(`${o.kind}\0${o.key}\0${o.sha256}`)) : all;
  return { format: ARCHIVE_FORMAT, v: ARCHIVE_V, demand, rev,
    objects: pick.map(({ kind, key, sha256, body, view }) => ({ kind, key, sha256, body, view })), manifest, files: [] };
}
