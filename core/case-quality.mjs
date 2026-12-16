// 用例质量标准：新增 / 修改用例时按这套规则检查。规则来自真实用例库里反复出现的坏写法，
// 每条写明「教训」—— 违反它在历史上导致过什么（假通过、平凡成立、执行到一半才发现不能做……）。
//
// 两档：block = 新增或改过的用例不达标就不能进评审单批准、不能开跑；warn = 列出来，作者确认。
// 存量用例按基线登记（doctor --fix），基线里已有的问题记为质量债，只提示不拦；改过的用例只拦新增的问题。
// 晚于基线加进来的规则写 since（日期）：对基线里的存量用例只提示，对新用例照常拦 —— 加一条规则不该把存量一夜卡死。
// 个别断言确实要例外：在断言或节点上写 quality_waive: [{ rule: "Q04", why: "…" }]，理由进报告。
// 标了 waiveNeeds: 'owner' 的规则（接受风险类），豁免还要 by + quote（owner 原话），没有就不算豁免。
//
// 机器判断不了的写成 QUESTIONS：新建用例和评审时列出来，由作者 / 评审人逐条回答。
// 项目特有的规则（某个已淘汰的观测面、某类用例必须带的守卫）由 pack.qualityRules 追加，格式同 RULES。
import { guardsOf, nonUiRead, bindingOf, walkClaims, claimExpectIds } from './evidence-gate.mjs';
import { claimWordsOf, effectClaims, uncoveredClaims, opLayers, fmtMissing, LAYERS, observePointsOf, projectHasLayer, RESEARCH_STEPS } from './claims.mjs';
import { recipeFor, readsHostFile, writesFiles } from './ops.mjs';
import { normalizePlatforms } from './platform.mjs';
import { loadQualityBaseline } from './store/db.mjs';
import { hostOfCase } from './hosts.mjs';
import { caseClarity } from './clarity.mjs';
import { layersSaid, ORACLE_FROM, ORACLE_SAY, patternById, nearestPattern } from './property-catalog.mjs';
import { caseInputs, walkSteps, inputShapeProblems, countsAsReal, INPUTS } from './input-source.mjs';
// 冒烟 / 探针读的是运行时装配值，不是在验功能，不套输入来源的规则
const NO_INPUT_KIND = new Set(['probe', 'smoke']);
// 越界值 / 合法值有没有出现在步骤里：原样包含，或去掉标点空白、不分大小写后包含（「min 1, max 10」对上「min 1 max 10」）。
// 全是空白的值（越界值就是「只填空格」）只认原样包含
const squash = t => String(t).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
const mentions = (text, v) => text.includes(v) || (!!squash(v) && squash(text).includes(squash(v)));
const allNodes = ns => (ns || []).flatMap(n => [n, ...allNodes(n.children)]);
// 一步：一个动作。连接词 / 分号 / 箭头连着几个动作就算几步（只认形状）
const STEP_MAX = 40;
// 长度按读的分量算：一个汉字算 1，一个英文词算 1.5（同样一句话英文的字符数是中文的三四倍，按字符算英文用例句句超长：12-07 跑分实测）
export const textSize = t => { const s = String(t || ''); const zh = (s.match(/[\u3400-\u9fff]/g) || []).length;
  // 超过 30 个字符、中间没空格的一串不是能读的词（哈希、长路径、乱码），按字符算
  const words = s.replace(/[\u3400-\u9fff]/g, ' ').match(/[A-Za-z0-9][\w'.-]*/g) || [];
  return zh + Math.ceil(words.reduce((n, w) => n + (w.length > 30 ? w.length : 1.5), 0)); };
const MULTI_ACTION = /[；;]|→|->|，(然后|再|并|接着|之后)|(然后|接着)[^，。]{2,}|,?\s+(and )?then\s/i;
// 配置赋值：代码名 / 开关样的名字 = 取值（true / false / 数字 / 短标识）。只按形状认
const configAssignments = t => [...t.matchAll(/([A-Za-z_][A-Za-z0-9_.]{3,})\s*[=＝]\s*(true|false|on|off|\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_]{0,24})(?![A-Za-z0-9_])/gi)]
  .filter(m => !/^(https?|url|host|path)$/i.test(m[1])).map(m => `${m[1]}=${m[2]}`);
const RANK_OF = x => ['real', 'mock-global', 'unknown', 'injected'].indexOf(x);

const NEG_PRED = new Set(['empty', 'none_eq', 'none_match']);
// 阴性 = 判「没有」：空、都不等于、都不匹配，或计数类取值等于 0。布尔状态 eq false 是在判一个状态，不算阴性
const isNegCheck = ch => {
  const [k, x] = Object.entries(ch.predicate || {})[0] || [];
  return NEG_PRED.has(k) || (k === 'eq' && String(x) === '0' && /(count|num|total|len|size|hits?|次数|条数|个数)/i.test(String(ch.pick || '')));
};
// 判「有」的谓词：只要有值 / 大于 0。开关两档下都可能成立，分不出对照（区分力）
const isPresenceCheck = ch => {
  const [k, x] = Object.entries(ch.predicate || {})[0] || [];
  return k === 'nonempty' || (['gt', 'count_gt'].includes(k) && Number(x) === 0) || (k === 'gte' && Number(x) <= 1)
    || (k === 'eq' && String(x) === '0');   // 「等于 0」不管读的叫什么，都只是在判有没有
};
// 读法里的 {param.x}：这个读数绑在哪个实体上（某个 unit、某个 trigger）
const paramsOf = pattern => new Set([...String(pattern || '').matchAll(/\{param\.(\w+)\}/g)].map(m => m[1]));
const readPattern = (recipe, pick) => (recipe?.read || []).find(r => pick === `read.${r.key}` || pick === r.key)?.pattern;
const PLACEHOLDER = /TODO|^预期[a-z]($|（)|^操作[A-Z]（/;
const VAGUE_ONLY = /^(正常|无异常|没有异常|符合预期|成功|生效|正确|可以|OK|ok|通过)[。.！!]?$/;
const SUBMIT_OK = /(提示|toast|Toast|弹出)?.{0,6}(保存|提交|发布|创建|更新)(成功|完成)|返回成功|接口成功|code\s*[=:]\s*0/;
const READBACK = /(重新打开|重开|刷新后|再次进入|回读|读回|查询|落库|生效|下发|载荷|详情页|列表里|执行记录)/;
// 通用的破坏性 / 外发动作。项目特有的（例如配置后台的「触发流程」）写在配置 quality.dangerOps（正则）里追加。
const DANGER_OP = '发布|删除|清空|卸载(?=.{0,4}(App|app|应用|包|重装))|卸载重装|下线|回滚|清除数据|重置|publish|delete|purge|uninstall';
// 只读描述（「读发布面」「核实删除结果」）不算危险动作：动作词前面出现这些词就跳过
const READ_ONLY_BEFORE = /(读|查看|查询|核实|核对|确认|回读|观察|检查|看)/;
// 对照分支：两个兄弟节点的操作文字只差一个开关词 —— 开关两档 / 有无改动
const TOGGLE = /\b(true|false|on|off|enabled|disabled|yes|no)\b|开启|关闭|打开|开|关|有|无|启用|停用/gi;
const FRESH_INSTALL = /(全新安装|全新装包|首次安装|卸载重装|fresh install)/i;
const EXEC_STATE_KEYS = ['status', 'result', 'blocked_on', 'root_cause', 'evidence'];
const EXEC_STATE_TEXT = /(待测|待真机核对|当前必红|已验证通过|本轮通过|暂时跳过)/;
const NODE_KEYS = new Set(['op', 'tags', 'expect', 'children', 'conclusion', 'given', 'op_id', 'data', 'id', 'note', 'notes', 'applies', 'danger', 'shows', 'quality_waive', 'input', 'config', 'config_unset', 'params', 'kind', 'nid']);
const EXPECT_KEYS = new Set(['id', 'assert', 'machine', 'observe', 'applies', 'platform', 'platforms', 'expect_data', 'desc', 'revisions', 'revision', 'assert_orig', 'assert_changelog',
  'note', 'notes', 'scope_note', 'requires_uninstall', 'uninstall_why', 'tags', 'origin', 'source', 'judge', 'human_why', 'quality_waive', 'via', 'why_not_ui', 'why_not_ui_checked', 'seen_at', 'claims_off', 'why_presence_only', 'detail', 'history', 'input', 'see', 'because', 'role', 'demand_ref', 'oracle']);
const clauses = s => String(s).split(/[；;]|，且|并且|同时|以及/).map(x => x.trim()).filter(x => x.length >= 4);
const norm = s => String(s).replace(/\s+/g, '').replace(/[0-9]+/g, '#');
// 代码名：读的人得认识代码才看得懂的词 —— 下划线 / 点 / 冒号 / 斜杠连起来的标识符、小写开头的驼峰、JSON 片段、文件:行号。
// 只按形状认，不认具体词：哪个项目的代码名都一样拦。连字符词（产品名、域名片段）和大写开头的专名不算
const CODE_TOKEN = /\b[A-Za-z][A-Za-z0-9]*(?:[_.:\/][A-Za-z0-9]+)+|\b[a-z]+[A-Z][A-Za-z0-9]*|[{\[]\s*["'{]/g;
export const codeTokens = s => [...new Set(String(s || '').match(CODE_TOKEN) || [])];
const ASSERT_MAX = 80, CLAIM_MAX = 40, CLAIM_FANOUT = 7;
// 行话清单在 core/jargon.mjs（看板上给 owner 看的字段共用一份）
export { JARGON, jargonHits } from './jargon.mjs';
import { JARGON, jargonHits } from './jargon.mjs';
import { sidecarCaseIssues } from './sidecar.mjs';

/** 遍历：每个节点给出 { n, path, parent, siblings } */
function walkNodes(tree, fn, path = [], parent = null) {
  (tree || []).forEach((n, i) => {
    const p = [...path, i + 1];
    fn({ n, path: p.join('.'), parent, siblings: tree });
    walkNodes(n.children, fn, p, n);
  });
}
const subtreeExpects = n => [...(n.expect || []), ...(n.children || []).flatMap(subtreeExpects)];
const subtreeOps = n => [n.op || '', ...(n.children || []).flatMap(subtreeOps)];

const VIAS = ['ui', 'log', 'diag', 'debugger', 'cli', 'sidecar'];
// 一条判据是不是钉到了值：拿一个写在用例里的具体值去比（eq "Saved" / contains "@" / lt 5 / 匹配某个格式）。
// 只看有没有、只判 true / false 的不算 —— true / false 多半是页面脚本自己比完了，比的是什么读的人看不到（12-08 跑分复盘）
const pinnedCheck = ch => {
  const [k, x] = Object.entries(ch.predicate || {})[0] || [];
  if (!k || NEG_PRED.has(k) || k === 'empty' || k === 'nonempty') return false;
  // eq 0 在这里算钉到了值：「增加了 0 条」「不匹配的有 0 个」是约束类最直接的判法（12-08 跑分：被当成只判有没有）
  if (k === 'eq' && String(x) === '0') return true;
  if (isPresenceCheck(ch)) return false;
  return typeof x !== 'boolean' && x !== 'true' && x !== 'false';
};
const bindingsOf = o => o?.by ? Object.values(o.by) : [o];
// 从根到这条断言所在节点的每一步：断言说「不能填负数」，路上得真有一步填了负数
function pathTo(tree, target) {
  let found = null;
  (function w(ns, up) { for (const n of ns || []) { if (found) return; const p = [...up, n]; if (n === target) { found = p; return; } w(n.children, p); } })(tree, []);
  return found || [];
}
const stepText = n => [n.op, JSON.stringify(n.params || {}), JSON.stringify(n.data || {})].join(' ');
export const RULES = [
  // ── 性质（2026-12-08）：AI 写的断言常停在「有内容 / 能提交」，或者预期值是从被测页面上抄的 ——
  // 跑分实测：报出来的问题 84% 是真的，但真问题只找到 36%：内容类判了「有字」没判「字对不对」，约束类没真的去填该被拒的值。
  // 标准与数据见 docs/property-oracle.md，性质目录 core/property-catalog.mjs，研究入口 acceptkit props
  { id: 'Q46', level: 'block', since: '2026-12-08', title: '说了显示什么 / 不能做什么 / 做了之后怎样：判据钉到值，写明预期从哪来',
    why: '判据只看「有没有」、或者只判页面脚本算出来的 true / false，功能做错了也照样通过，读的人也看不到比的是什么；预期值从被测页面上当场抄来，页面错了预期跟着错，这条就抓不出问题',
    fix: '判据写成拿具体值去比（eq "…" / contains "…" / 数值比较 / 匹配格式）；断言上写 oracle: { from, cite }：from 是 ' + ORACLE_FROM.map(k => `${k}（${ORACLE_SAY[k]}）`).join(' / ')
      + '，cite 写出处本身（需求原句、填的是哪一步的哪个值、算式、对照的是哪一页、哪条常识）；需求没写、常识也定不了的写 from: owner，评审时问 owner。该钉哪些性质：acceptkit props <需求>。确实只测有没有的写 why_presence_only',
    check: ({ c }) => {
      if (c.kind === 'probe' || c.kind === 'smoke') return [];
      const out = [];
      for (const { e } of expects(c)) {
        if (!e.observe || e.judge === 'human' || !layersSaid(e.assert).length) continue;
        const o = e.oracle, why = [];
        if (!o || typeof o !== 'object') why.push('没写预期出处（oracle: { from, cite }）');
        else {
          if (!ORACLE_FROM.includes(o.from)) why.push(`oracle.from「${o.from ?? ''}」不是出处之一（${ORACLE_FROM.join(' / ')}）；被测页面上当场读到的值不算出处`);
          if (String(o.cite || '').trim().length < 4) why.push('oracle.cite 没写出处本身');
          if (o.pattern && !patternById(o.pattern)) why.push(`oracle.pattern「${o.pattern}」不在性质目录里${nearestPattern(o.pattern) ? `，是不是「${nearestPattern(o.pattern)}」` : ''}（acceptkit props --list）`);
        }
        if (!e.why_presence_only && !bindingsOf(e.observe).some(b => (b?.checks || []).some(pinnedCheck)))
          why.push('判据都只看有没有、或只判 true / false：把要比的值写进判据');
        if (why.length) out.push({ at: e.id, msg: why.join('；') });
      }
      return out;
    } },
  { id: 'Q47', level: 'block', since: '2026-12-08', title: '说了「不能 / 必须 / 只能」的断言：路上要真有一步填了该被拒的值，同一条用例里也要填过刚好合法的值',
    why: '约束类断言最常见的写法是只走合法的路，「不能选过去的日期」从头到尾没人选过过去的日期，功能没做也照样通过（跑分训练集里约束类 28% 的检查项应用做错了，日期方向、起止先后、重复提交错得最多）',
    fix: 'oracle.probe 写这条用的越界值（例：「昨天」「-1」「同一封邮件再报一次」），并在通往这条断言的某一步真的填它（op 或 params 里看得到）；判据写被拒的样子：提示文字、记录数不变。oracle.valid 写紧挨着边界、该被收下的值（例：「今天」「0」「另一封邮件」），同一条用例里某一步也要真的填它 —— 只测越界一侧，规则写严了（合法的也拒）照样通过',
    check: ({ c }) => {
      if (c.kind === 'probe' || c.kind === 'smoke') return [];
      const out = [];
      for (const { e, n } of expects(c)) {
        if (!e.observe || e.judge === 'human' || !layersSaid(e.assert).includes('constraint')) continue;
        // 不 trim：越界值可以就是「只有空格」
        const probe = String(e.oracle?.probe ?? '');
        if (!probe.length) { out.push({ at: e.id, msg: '没写 oracle.probe（用哪个该被拒的值去碰）' }); continue; }
        // 越界值可能写在步骤里，也可能直接写在这条断言的观测脚本里（一段脚本里填值、提交、读结果）
        if (!pathTo(c.tree, n).some(x => mentions(stepText(x), probe)) && !mentions(JSON.stringify(e.observe), probe))
          out.push({ at: e.id, msg: `oracle.probe「${probe.slice(0, 30)}」没出现在通往这条断言的任何一步里：这个值没人真的填过` });
        const valid = String(e.oracle?.valid ?? '');
        if (!valid.length) out.push({ at: e.id, msg: '没写 oracle.valid（紧挨着边界、该被收下的值；只测越界一侧，写严了的规则查不出来）' });
        else if (!allNodes(c.tree).some(x => mentions(stepText(x), valid) || (x.expect || []).some(y => mentions(JSON.stringify(y.observe || {}), valid))))
          out.push({ at: e.id, msg: `oracle.valid「${valid.slice(0, 30)}」没出现在这条用例的任何一步里：合法一侧没人真的填过` });
      }
      return out;
    } },
  { id: 'Q20', level: 'block', title: '不在界面上验的断言要写清为什么',
    why: '像 QA 一样，断言默认在界面上验：读到结论那一刻的 app 截图人一眼能看懂、也难伪造。日志 / 诊断命令 / 调试器只在界面上确实看不到时才用，评审时要让 owner 看到理由',
    fix: 'via 写 log / diag / debugger / cli 之一，why_not_ui 写界面上为什么看不到（先找过 app 自带的调试页）；能在界面上验的就别写 via',
    check: ({ c }) => expects(c).flatMap(({ e }) => !e.via ? []
      : !VIAS.includes(e.via) ? [{ at: e.id, msg: `via 只能是 ${VIAS.join(' / ')}` }]
      : e.via !== 'ui' && !String(e.why_not_ui || '').trim() ? [{ at: e.id, msg: `写了 via=${e.via}，没写 why_not_ui（为什么界面上看不到）` }] : []) },

  { id: 'Q48', level: 'block', since: '2026-12-10', title: '外挂观测（运行时注入探针）只给明确要求的用例用',
    why: '外挂观测把探针挂进被测进程：不改安装包，但会改变进程本身（钩子顺序、时序、反调试的反应）。默认用例不基于它写；确实只有它能看到时，要有人明确要求，并带一条走同一通道的阳性对照，结论只在同一次会话里成立',
    fix: '先找界面 / 日志 / 诊断口的读法；确实看不到、且有人明确要求时，用例顶层写 sidecar: { tool, requested_by, quote（要求方原话）, why（为什么别的通道看不到）, positive_control（阳性对照断言 id，via 也是 sidecar）}，断言写 via: sidecar',
    check: ({ c }) => sidecarCaseIssues(c, expects(c).map(({ e }) => e)) },

  { id: 'Q21', level: 'block', since: '2026-11-06', title: '界面上验的断言要用界面通道读',
    why: '只有界面通道（exec=ui / web 的配方）会在读到值的那一刻截图；用诊断 / 日志配方读，observe 重跑多少次都补不上那张图，结论一直是「证据不全」',
    fix: 'observe.op 换成在 app 页面上读值的配方（ops set 时写清进到哪一页、读画面上哪几个字；app 自带的调试页也算界面）；界面上确实看不到，才写 via + why_not_ui',
    // 冒烟项读的多是装配结果、决策计数这类运行时值，本来就不在界面上，不套这条
    // 前置检查（role=precondition）读的是装配就绪这类运行时值，和冒烟项同理：它只决定这条用例能不能往下跑，不是界面上验的结论
    check: ({ c, ops }) => !ops || c.kind === 'probe' || c.kind === 'smoke' ? [] : expects(c).filter(({ e }) => e.role !== 'precondition').flatMap(({ e }) => normalizePlatforms(c).flatMap(p => {
      const x = nonUiRead(e, p, ops, hostOfCase(c, p));
      return x ? [{ at: e.id, msg: `${p} 上用 ${x.op} 读（exec=${x.exec}），不是界面通道，截不到读到值那一刻的图` }] : [];
    })) },

  { id: 'Q22', level: 'block', since: '2026-11-18', title: '断言里说的效果要在那一层看到',
    why: '断言写「拦截 + 弹窗」，观测只读了判定记录里的动作名，工具机判通过、盲审也放行 —— 弹窗弹没弹、请求拦没拦、上报发没发，从头到尾没人看过。判定里有这个动作名 ≠ 执行了 ≠ 用户看到了 ≠ 上报发出去了',
    fix: '三选一：收窄说法，只说观测真正读到的那一层（例：「判定产出 fuse、alert 两个动作」）；或者补一条读那一层的观测（弹窗读被测 app 的画面、拦截读网络出口、上报读发出的载荷）；'
      + '或者这个词在这条断言里本来就不是效果（讲的是某个部件里的记录），在断言上写 claims_off: [{ word, why }] 说清楚。观测用的操作要登记它读的是哪一层：acceptkit ops set <op> --observes <层>。'
      + '项目里还没有这一层的观测口时，用例自己补：' + RESEARCH_STEPS.map((x, i) => `${'①②③④'[i]} ${x}`).join(' '),
    check: ({ c, ops, cfg = {} }) => {
      if (!ops) return [];
      const words = claimWordsOf({ quality: cfg }), points = observePointsOf({ quality: cfg }), out = [];
      for (const { e } of expects(c)) {
        // claims_off 要说清为什么、要点得出是哪个词：不然它就成了一句「别查我」
        for (const x of [].concat(e.claims_off || [])) {
          const w = typeof x === 'string' ? x : x?.word;
          if (!w || typeof x === 'string' || !String(x.why || '').trim()) out.push({ at: e.id, msg: `claims_off 的「${w || '?'}」没写 why（这个词在这条断言里为什么不是效果）` });
          else if (!effectClaims(e.assert, words).some(m => m.word === w || String(m.at).toLowerCase() === w.toLowerCase())) out.push({ at: e.id, msg: `claims_off 的「${w}」在断言原文里没被认成效果，这一项多余，删掉` });
        }
        if (e.judge === 'human' || !e.observe) continue;
        const msgs = new Set();
        for (const p of normalizePlatforms(c)) {
          const host = hostOfCase(c, p);
          const u = uncoveredClaims(e, { ops, platform: p, host, words });
          if (!u.op || !u.missing.length) continue;   // 这一端没写读法（双端用例只译了一端）：交给别的检查
          // 项目在这一端根本没有读这一层的操作：不是这条用例写错了，是项目还不知道这个效果该去哪看 —— 先补观测口
          // 观测用的操作自己没登记层时先报它：登了也许就盖住了
          const none = !u.layers ? [] : u.missing.flatMap(m => m.covers.some(l => projectHasLayer(ops, l, p, host)) ? [] : [m]);
          if (none.length) msgs.add(`${p} 上项目里还没有任何操作读${none.map(m => `「${m.word}」`).join('')}那一层（${none.map(m => fmtMissing(m, points)).join('；')}）—— 先回被测系统里查清楚它的出口，沉淀成操作（见 fix 的 ①–④）`);
          const rest = u.missing.filter(m => !none.includes(m));
          if (rest.length) msgs.add(!u.layers ? `说了${rest.map(m => `「${m.word}」`).join('')}，观测用的 ${u.op} 没登记读的是哪一层（ops set ${u.op} --observes …）`
            : `${p} 上用 ${u.op} 读的是${u.layers.map(l => LAYERS[l] || l).join('、')}；${rest.map(m => fmtMissing(m, points)).join('；')}`);
        }
        for (const msg of msgs) out.push({ at: e.id, msg });
      }
      // 用例级主张：证明它的那几条断言读到的层，要盖得住主张里说的效果
      const byId = new Map(expects(c).map(({ e }) => [e.id, e]));
      (c.claims || []).forEach((cl, i) => {
        const fx = effectClaims(cl.text, words); if (!fx.length) return;
        const seen = new Set();
        for (const id of cl.proved_by || []) { const e = byId.get(id); if (!e?.observe) continue;
          for (const p of normalizePlatforms(c)) { const b = bindingOf(e.observe, p); (b?.op ? opLayers(ops, b.op, p, hostOfCase(c, p)) || [] : []).forEach(l => seen.add(l)); } }
        const miss = fx.filter(f => !f.covers.some(l => seen.has(l)));
        if (miss.length) out.push({ at: `主张 ${i + 1}`, msg: `「${String(cl.text).slice(0, 30)}」：${miss.map(m => fmtMissing(m, points)).join('；')}，proved_by 里没有读这一层的断言` });
      });
      return out;
    } },

  { id: 'Q23', level: 'block', since: '2026-11-18', title: '判「没有」要先证明被判的那个对象在',
    why: '读某个 unit 的动作、判「没有动作」：这个 unit 根本没执行时，读数同样是空，判定照样通过。整页非空（「这次决策评估了 10 项」）证明不了被判的那一项在里面',
    fix: '加一条前提（guard），读同一个对象、判它在（例：评估清单里有这个 unit），再判它「没有」',
    check: ({ c, ops }) => {
      if (!ops) return [];
      const out = [];
      for (const { e } of expects(c)) {
        if (!e.observe) continue;
        const msgs = new Set();
        for (const p of normalizePlatforms(c)) {
          const b = bindingOf(e.observe, p); if (!b?.op) continue;
          const recipe = recipeFor(ops[b.op], p, hostOfCase(c, p))?.recipe; if (!recipe?.read) continue;
          const anchors = [...guardsOf(b), ...(b.checks || []).filter(ch => !isNegCheck(ch))].filter(x => !isNegCheck(x));
          for (const ch of (b.checks || []).filter(isNegCheck)) {
            const need = paramsOf(readPattern(recipe, ch.pick)); if (!need.size) continue;
            const bound = anchors.some(a => { const have = paramsOf(readPattern(recipe, a.pick)); return [...need].every(x => have.has(x)); });
            if (!bound) msgs.add(`${ch.pick} 判「没有」，读的是 ${[...need].map(x => `{param.${x}}`).join(' ')} 那一个对象；没有一条前提或判据先证明这个对象在`);
          }
        }
        for (const msg of msgs) out.push({ at: e.id, msg });
      }
      return out;
    } },

  { id: 'Q24', level: 'warn', since: '2026-11-18', title: '开关类用例的判据要分得出对照',
    why: '判据只是「有值 / 大于 0 / 等于 0」时，开关开和关两种情况下可能都成立：开关关了这条也照样通过，测不出开关',
    fix: 'observe 写 flips_in：在哪个对照节点下这条判据会不成立（再在那个节点上放一条反向断言，或附一次反向运行）；或者换成只在这一档才有的读数',
    check: ({ c }) => {
      let lever = false; walkNodes(c.tree, ({ n }) => { if (n.tags?.lever) lever = true; });
      if (!lever || c.kind === 'probe') return [];
      // 各端一份读法（observe.by）的逐端看；flips_in 写在 observe 上或那一端的读法上都算
      const presenceOnly = o => { const cs = o?.checks || []; return cs.length && !o.flips_in && cs.every(ch => isPresenceCheck(ch) || isNegCheck(ch)); };
      return expects(c).filter(({ e }) => e.observe && !e.observe.flips_in && (e.observe.by ? Object.values(e.observe.by).some(presenceOnly) : presenceOnly(e.observe)))
        .map(({ e }) => ({ at: e.id, msg: '判据只看「有没有 / 是不是 0」，没写 flips_in（在哪个对照节点下它会不成立）' }));
    } },

  { id: 'Q26', level: 'block', since: '2026-11-19', title: '说了上报 / 拦截 / 生效的用例，至少要有一条判内容',
    why: '同样的输入就该得到同样的输出：只判「有上报」，上报里三个字段全是空值也照样通过（实测：一条统计上报的三个版本字段全是占位值，判据只看了有没有，靠盲审碰巧才发现）',
    fix: '挑一条最关键的，判据写到字段和取值（例：read.payload.store_region 匹配 ^[A-Z]{2}$）；不知道该带哪些字段，用例自己补：' + RESEARCH_STEPS.slice(0, 3).map((x, i) => `${'①②③'[i]} ${x}`).join(' ')
      + '。业务上确实只测有没有的，在断言上写 why_presence_only 说明',
    check: ({ c, ops, cfg = {} }) => {
      if (c.kind === 'probe' || c.kind === 'smoke') return [];
      const words = claimWordsOf({ quality: cfg }), content = ['report', 'network', 'state'];
      const hit = expects(c).filter(({ e }) => e.observe && e.judge !== 'human'
        && effectClaims(e.assert, words, e.claims_off).some(m => m.covers.some(l => content.includes(l))));
      if (!hit.length || hit.some(({ e }) => e.why_presence_only)) return [];
      const presenceOnly = o => (o?.checks || []).every(ch => isPresenceCheck(ch) || isNegCheck(ch));
      const all = hit.every(({ e }) => e.observe.by ? Object.values(e.observe.by).every(presenceOnly) : presenceOnly(e.observe));
      return all ? [{ at: hit.map(({ e }) => e.id).join('、'), msg: '这几条说了上报 / 拦截 / 生效，判据全都只看「有没有」，一条判内容（字段、取值）的都没有' }] : [];
    } },

  { id: 'Q27', level: 'warn', since: '2026-11-19', title: '说了上报 / 拦截 / 生效，最好判到内容',
    why: '「有上报」通过了，上报里带的是不是对的值还不知道；用例里别的断言判了内容，这一条只判有没有，就在这一条上漏',
    fix: '判据加到字段和取值；确实只测有没有的写 why_presence_only',
    check: ({ c, cfg = {} }) => {
      if (c.kind === 'probe' || c.kind === 'smoke') return [];
      const words = claimWordsOf({ quality: cfg }), content = ['report', 'network', 'state'];
      const presenceOnly = o => (o?.checks || []).every(ch => isPresenceCheck(ch) || isNegCheck(ch));
      return expects(c).filter(({ e }) => e.observe && e.judge !== 'human' && !e.why_presence_only
        && effectClaims(e.assert, words, e.claims_off).some(m => m.covers.some(l => content.includes(l)))
        && (e.observe.by ? Object.values(e.observe.by).some(presenceOnly) : presenceOnly(e.observe)))
        .map(({ e }) => ({ at: e.id, msg: '只判了有没有，没判带的内容' }));
    } },

  { id: 'Q01', level: 'block', title: '断言要有判定方式',
    why: '没有机器判据的断言大多落成「待测」或「阻塞」，跑不出结论；判据只在执行时临场想，同一条断言两次执行判法不同',
    fix: '写 observe（op + checks）；确实只能人判的，写 judge: "human" 并在 human_why 里说明为什么机器判不了',
    check: ({ c }) => c.kind === 'probe' ? [] : expects(c).filter(({ e }) => !e.observe && !(e.judge === 'human' && e.human_why))
      .map(({ e }) => ({ at: e.id, msg: e.machine ? `只有文字判据「${String(e.machine).slice(0, 40)}」，没有 observe` : '没有 observe，也没声明人工判定' })) },

  { id: 'Q02', level: 'block', title: '断言必须可判定',
    why: '「启动正常」「有相关输出」这类断言，执行人按自己的理解判，通过了也说明不了什么',
    fix: '写成「看到什么值 / 什么现象算对」，把对象、取值、范围写出来',
    check: ({ c }) => c.kind === 'probe' ? [] : expects(c).flatMap(({ e }) => {
      const a = String(e.assert || '').trim();
      if (PLACEHOLDER.test(a)) return [{ at: e.id, msg: `还是模板占位「${a.slice(0, 30)}」` }];
      if (VAGUE_ONLY.test(a)) return [{ at: e.id, msg: `只有「${a}」，没有判据` }];
      return [];
    }) },

  { id: 'Q03', level: 'warn', title: '一条断言只判一件事',
    why: '一条断言里塞三件事，证据往往只证明了其中一件，复核按「证据不足 / 夸大」驳回',
    fix: '拆成多条断言，每条一个判据；或者让 observe.checks 的条数与子句一一对应',
    check: ({ c }) => expects(c).flatMap(({ e }) => {
      const k = clauses(e.assert).length, n = (e.observe?.checks || []).length;
      return k >= 3 && n < k ? [{ at: e.id, msg: `断言有 ${k} 个子句，判据只有 ${n} 条` }] : [];
    }) },

  { id: 'Q04', level: 'block', title: '阴性判定要有前提',
    why: '「没出现 / 数量为 0」在功能根本没跑、开关没生效、数据被淘汰时同样成立 —— 不带前提的阴性判定会平凡通过',
    fix: '加 guard：先证明输入真的到达、观测通道真的在采（阳性对照），再判「没有」',
    check: ({ c }) => expects(c).filter(({ e }) => e.observe?.checks?.length && e.observe.checks.every(isNegCheck) && !guardsOf(e.observe).length)
      .map(({ e }) => ({ at: e.id, msg: '判据全是阴性（empty / none_* / 计数为 0），没有 guard' })) },

  { id: 'Q05', level: 'block', title: '提交成功不等于生效，要回读',
    why: '页面提示「已保存」、接口返回成功，重新打开后值没变 —— 只看提交结果的断言出过假通过',
    fix: '在同一节点或后续节点加回读断言：重新打开、查详情、读下游真正消费的产物',
    check: ({ c }) => {
      // 回读可以写在同一节点、子节点或后续节点里：按文档顺序找这条断言之后有没有回读
      const all = expects(c).map(x => x.e);
      return all.flatMap((e, i) => {
        if (!SUBMIT_OK.test(e.assert || '') || READBACK.test(String(e.assert).replace(SUBMIT_OK, ''))) return [];
        return all.slice(i + 1).some(x => READBACK.test(x.assert || '')) ? [] : [{ at: e.id, msg: `只断言了「${String(e.assert).match(SUBMIT_OK)[0]}」，之后没有回读` }];
      }); } },

  { id: 'Q06', level: 'block', title: '危险写操作要结构化标记',
    why: '发布、删除、清空、触发这类外发或破坏性动作，只写在操作文字里时，执行到一半才发现要人确认，整段记阻塞',
    fix: '节点上写 danger: { kind: "publish|delete|…", confirm: "执行前要谁点头" }；卸载类在断言上写 requires_uninstall + uninstall_why',
    check: ({ c, cfg }) => { const out = [];
      // 英文词按整词匹配（is_delete 这类字段名不算）；动作词后面是名词（删除动作、发布记录、publish 埋点）不算
      const words = `${DANGER_OP}${cfg.dangerOps ? `|${cfg.dangerOps}` : ''}`.split('|').map(w => /^[a-z]+$/i.test(w) ? `(?<![\\w])${w}(?![\\w])` : w).join('|');
      const re = new RegExp(`(${words})(?!\\s?(?:动作|记录|状态|结果|链路|逻辑|面|腿|单号|埋点|事件))`, 'gi');
      // 否定说法（不发布、没有 publish、不该去平台发布）不是要做的动作：逐个命中看，前面几个字里是否定词就跳过
      const NEG = /(不|没有|没|别|勿|无需|不要|不该|不能)\s?\S{0,6}$/;
      walkNodes(c.tree, ({ n, path }) => {
        let op = String(n.op || ''); for (let k = 0; k < 5 && /\{[^{}]*\}/.test(op); k++) op = op.replace(/\{[^{}]*\}/g, '…');
        const m = [...op.matchAll(re)].find(x => !NEG.test(op.slice(Math.max(0, x.index - 10), x.index)));
        if (!m || READ_ONLY_BEFORE.test(op.slice(0, m.index)) || n.danger || (n.expect || []).some(e => e.requires_uninstall)) return;
        out.push({ at: `节点 ${path}`, msg: `「${op.slice(0, 30)}」含危险动作「${m[0]}」，没有 danger 标记` });
      });
      return out; } },

  { id: 'Q07', level: 'warn', title: '全新安装类断言要标卸载',
    why: '卸载会清掉登录态和人工准备的状态，必须单独审批；没标的用例执行时会被临场卸载',
    fix: '真需要全新安装：断言上写 requires_uninstall: true 与 uninstall_why；只是「首启 / 未同意」：改状态后冷启动，不卸载',
    check: ({ c }) => { const out = [];
      walkNodes(c.tree, ({ n }) => (n.expect || []).forEach(e => { if (FRESH_INSTALL.test(`${n.op} ${e.assert}`) && !e.requires_uninstall) out.push({ at: e.id, msg: '提到全新安装，没标 requires_uninstall' }); }));
      return out; } },

  { id: 'Q08', level: 'warn', title: '依赖的前置状态要写明',
    why: '断言要求「默认关闭 / 从未设置」，上一轮执行改过状态又没复位，下一轮直接阻塞或误判',
    fix: '把前置写进 preconditions 或 guard（执行时读回确认）；改了共享状态的用例加复位节点',
    check: ({ c }) => expects(c).filter(({ e }) => /(默认|初始|从未|未设置|未设过|仍为)/.test(e.assert || '') && !(e.observe && guardsOf(e.observe).length) && !c.preconditions)
      .map(({ e }) => ({ at: e.id, msg: '断言依赖前置状态，用例没写 preconditions，断言也没有 guard' })) },

  { id: 'Q09', level: 'block', title: '用例里不写执行状态',
    why: '用例是资产，执行状态属于某一次运行；写进用例的「待测 / 当前必红」会被下一轮当成规格',
    fix: '执行状态记在运行里（record --status / blockers）；用例只写操作、断言、判定方式',
    check: ({ c }) => { const out = [];
      for (const k of EXEC_STATE_KEYS) if (c[k] !== undefined) out.push({ at: '用例', msg: `有执行状态字段 ${k}` });
      expects(c).forEach(({ e }) => {
        for (const k of EXEC_STATE_KEYS) if (e[k] !== undefined) out.push({ at: e.id, msg: `有执行状态字段 ${k}` });
        if (EXEC_STATE_TEXT.test(`${e.assert} ${e.note || ''}`)) out.push({ at: e.id, msg: `文字里写了执行状态「${`${e.assert} ${e.note || ''}`.match(EXEC_STATE_TEXT)[0]}」` });
      });
      return c.kind === 'probe' ? [] : out; } },

  { id: 'Q10', level: 'warn', title: '不用自造字段',
    why: '自造的字段工具不认：切面写成 classify / classification 时覆盖统计看不见，写错的字段静默失效',
    fix: '切面写 tags；说明写 note；需要新字段先在内核登记',
    check: ({ c, extraKeys }) => { const out = [];
      walkNodes(c.tree, ({ n, path }) => {
        for (const k of Object.keys(n)) if (!NODE_KEYS.has(k) && !extraKeys.node.has(k)) out.push({ at: `节点 ${path}`, msg: `字段 ${k} 不认识` });
        for (const e of n.expect || []) for (const k of Object.keys(e)) if (!EXPECT_KEYS.has(k) && !extraKeys.expect.has(k) && !EXEC_STATE_KEYS.includes(k)) out.push({ at: e.id, msg: `字段 ${k} 不认识` });
      });
      return out; } },

  { id: 'Q39', level: 'block', title: '节点和预期的形状对',
    why: '分组只是标题：带着操作 / 参数 / 触发声明的「分组」会让挂在下面的预期看起来是真实触发；because 是结构（哪一步、什么输入），写成一句话就回到猜字面；旧的 group 键运行时不认',
    fix: '旧形状跑 acceptkit doctor --fix；分组改动作 clarify --node <nX> --kind action；because 用 clarify --expect <E> --because-from …',
    check: ({ c }) => { const out = [], nids = new Map();
      walkNodes(c.tree, ({ n, path }) => {
        if ('group' in n) out.push({ at: `节点 ${path}`, msg: '还是旧的 group 键：acceptkit doctor --fix 改成 kind' });
        if (n.kind != null && !['action', 'group'].includes(n.kind)) out.push({ at: `节点 ${path}`, msg: `kind 只能是 action / group（写了 ${n.kind}）` });
        if (n.kind === 'group' && (n.op_id || n.params || n.input || n.data)) out.push({ at: `节点 ${path}`, msg: '分组挂着操作 / 参数 / 触发声明：它其实是一步动作' });
        if (n.nid != null) { if (nids.has(n.nid)) out.push({ at: `节点 ${path}`, msg: `nid ${n.nid} 和 ${nids.get(n.nid)} 重复` }); else nids.set(n.nid, path); }
        for (const e of n.expect || []) {
          if (e.because != null && (typeof e.because !== 'object' || !['step', 'state', 'artifact'].includes(e.because.from))) out.push({ at: e.id, msg: 'because 要写成 { from: step|state|artifact, step?, input?, why }' });
          if (e.role != null && !['claim', 'control', 'precondition'].includes(e.role)) out.push({ at: e.id, msg: `role 只能是 claim / control / precondition（写了 ${e.role}）` });
        }
      });
      return out; } },

  { id: 'Q11', level: 'block', title: '对照分支的预期不能一样',
    why: '开关开和关、改动前和改动后两个分支写着同样的断言，测不出开关有没有起作用 —— 两个分支都通过说明不了任何事',
    fix: '对照的那个分支写出不同的预期；两个分支的预期确实一样，说明不需要分成两支',
    check: ({ c }) => { const out = [];
      const lists = [c.tree || []]; walkNodes(c.tree, ({ n }) => lists.push(n.children || []));
      lists.forEach(kids => {
        if (kids.length < 2) return;
        const sig = k => subtreeExpects(k).map(e => norm(e.assert)).sort().join('|');
        const arm = k => String(k.op || '').replace(TOGGLE, '◇');
        for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
          const a = kids[i], b = kids[j];
          if (a.op === b.op || arm(a) !== arm(b) || !sig(a) || sig(a) !== sig(b)) continue;
          out.push({ at: `节点「${String(a.op).slice(0, 24)}」/「${String(b.op).slice(0, 24)}」`, msg: '开关两档的分支，断言完全一样' });
        }
      });
      return out; } },

  { id: 'Q12', level: 'warn', title: '主张要逐条有断言支撑',
    why: '一条主张的 proved_by 列了全部断言，等于没说哪条断言证明了它，复核无从下手',
    fix: 'proved_by 只列真正证明它的那几条',
    check: ({ c }) => { const n = expects(c).length, out = [];
      if (n > 3) walkClaims(c.claims, ({ cl }) => { if ((cl.proved_by || []).length === n) out.push({ at: '主张', msg: `「${String(cl.text).slice(0, 30)}」的 proved_by 是全部 ${n} 条断言` }); });
      return out; } },

  { id: 'Q13', level: 'warn', title: '页面判定不读整页文本',
    why: '整页文本里同时有背景页、隐藏层的旧内容，读到了不代表当前可见的那一层是这个值',
    fix: '按选择器读当前可见元素，或者读接口回读的结构化数据',
    check: ({ c }) => expects(c).filter(({ e }) => /document\.body\.innerText|body\.textContent/.test(JSON.stringify(e.observe?.params || {})))
      .map(({ e }) => ({ at: e.id, msg: 'observe 读的是整页文本' })) },

  { id: 'Q14', level: 'warn', title: '硬预期值要有出处',
    why: '设计期写下的数，执行时实际是另一个数；没有出处就分不清是被测错了还是预期写错了',
    fix: '在断言上写 source：契约、基线读回、还是谁拍板的',
    check: ({ c }) => expects(c).filter(({ e }) => /(=|为|是|共|有)\s*\d{2,}/.test(e.assert || '') && !e.source && !e.oracle?.cite && !e.observe?.why)
      .map(({ e }) => ({ at: e.id, msg: `断言里有硬数值「${String(e.assert).match(/(=|为|是|共|有)\s*\d{2,}/)[0]}」，没有出处` })) },
  { id: 'Q15', level: 'block', since: '2026-10-29', title: '同平台有多个被测 App 时要写在哪个 App 上跑',
    why: '不写 host，只在某个 App 上成立的做法、它的包名和构建都取不到，只能用与 App 无关的通用做法；「这个 App 上没有」的结论也分不清是被测物的行为还是这个 App 的特性',
    fix: '用例写 host（登记过的被测 App）；两端不是同一个 App 时写成 {"ios":"…","android":"…"}',
    check: ({ c, hosts = {} }) => [].concat(c.platform || []).flatMap(p => (p === 'both' ? ['ios', 'android'] : [p])).filter(p => !hostOfCase(c, p) && Object.values(hosts).filter(h => h[p]).length > 1)
      .map(p => ({ at: '用例', msg: `${p} 上登记了 ${Object.entries(hosts).filter(([, h]) => h[p]).map(([k]) => k).join(' / ')}，用例没写 host` })) },
  { id: 'Q16', level: 'block', since: '2026-10-29', title: '用例正文说人话，不用行话',
    why: '用例正文是要念给人听的，验收结论尤其如此；条件本身（「featureX = true 时」）已经是人话，前面再加一个内部代号，只会让读的人以为有个概念要先弄懂',
    fix: '删掉行话，直接写它指的东西（条件、取值、对照组）；项目自己的行话登记在配置 quality.jargon',
    check: ({ c, cfg = {} }) => {
      const list = [...JARGON, ...(cfg.jargon || [])], out = [];
      const scan = (at, field, text) => { const h = jargonHits(text, list); if (h.length) out.push({ at, msg: `${field}里有「${h.map(x => x.term).join('」「')}」—— ${h[0].say}` }); };
      // 看板上给 owner 看的字段都扫：不只标题 / 操作 / 断言，还有前提、怎么看、豁免理由、为什么不在界面上验、因果说明、守卫理由
      const why = x => (x && typeof x === 'object' ? x.why : null);
      scan('用例', '标题', c.title); scan('用例', '为什么', c.why);
      [].concat(c.preconditions || []).forEach((p, i) => { scan(`前提 #${i}`, '前提', typeof p === 'string' ? p : p?.text); scan(`前提 #${i}`, '前提的说明', p?.manual?.why); });
      if (c.unexecutable && typeof c.unexecutable === 'object') { scan('用例', '跑不了的原因', c.unexecutable.why); scan('用例', '要补什么', c.unexecutable.fix); }
      walkNodes(c.tree, ({ n, path }) => {
        scan(`节点 ${path}`, '操作', n.op);
        scan(`节点 ${path}`, '输入来源的说明', why(n.input));
        for (const w of [].concat(n.quality_waive || [])) scan(`节点 ${path}`, '豁免理由', why(w));
        for (const e of n.expect || []) {
          scan(e.id, '断言', e.assert);
          for (const s of [].concat(e.see || [])) scan(e.id, '怎么看', typeof s === 'string' ? s : s?.text || s?.do);
          scan(e.id, '为什么不在界面上验', e.why_not_ui);
          scan(e.id, '因果说明', why(e.because));
          scan(e.id, '输入来源的说明', why(e.input));
          for (const w of [].concat(e.quality_waive || [])) scan(e.id, '豁免理由', why(w));
          for (const g of e.observe ? guardsOf(e.observe) : []) scan(e.id, '守卫的理由', why(g));
        }
      });
      walkClaims(c.claims, ({ cl, path }) => scan(`主张 ${path}`, '结论树', cl.text));
      return out;
    } },

  // 下面三条管「给人读的那一层」：断言一句话、结论树盖住全部断言、结论树每层是结论不是做法。
  // 只按形状判（长度、代码名、条数），不认任何业务词 —— 结论树每层叫什么由写用例的人定。
  // 试行期只提示：一上来就拦，正在走评审的新用例会整单变成不合格（实测一张等批准的单子一下多了 18 处硬错）；
  // owner 看过试改结果、定了铺开再改成 block
  { id: 'Q28', level: 'warn', since: '2026-11-24', title: '断言只写一句话：功能坏了这条会不会失败',
    why: '断言原文里同时堆着给 owner 看的预期、给执行者看的读数位置、给复核人看的源码依据和几轮修订，实测一条上千字、夹七八个代码名，owner 读不懂就批不了',
    fix: `assert 只留一句人话（${ASSERT_MAX} 字内、最多点一个被测对象的名字、不换行）；读数位置和依据写进 detail，修订记录写进 history（[{ at, text }]），观测规格照旧写 observe`,
    check: ({ c }) => expects(c).flatMap(({ e }) => {
      const a = String(e.assert || ''), why = [];
      if (textSize(a) > ASSERT_MAX) why.push(`${textSize(a)} 字`);
      if (/\n/.test(a.trim())) why.push('分了好几段');
      const ct = codeTokens(a); if (ct.length > 1) why.push(`有 ${ct.length} 个代码名（${ct.slice(0, 3).join('、')}${ct.length > 3 ? '…' : ''}）`);
      return why.length ? [{ at: e.id, msg: `断言不是一句话：${why.join('，')}` }] : [];
    }).concat((() => { const by = new Map(); expects(c).forEach(({ e }) => { const k = String(e.assert || '').replace(/[*\s]/g, ''); if (k) by.set(k, [...(by.get(k) || []), e.id]); });
      // 几条断言一字不差：读的人分不出每条在验什么。差别（哪个入口、哪个分支）要写进这一句
      return [...by.values()].filter(ids => ids.length > 1).map(ids => ({ at: ids.join('、'), msg: `${ids.length} 条断言一字不差，读的人分不出各自验什么：把这一条和别的不同之处（分支、入口、取值）写进这句话` })); })()) },
  { id: 'Q29', level: 'warn', since: '2026-11-24', title: '断言多的用例要有结论树，每条断言都挂在树上',
    why: '操作树是按执行顺序组织的，几十条断言平铺在操作步骤下面，读的人看不出它们合起来要证明什么、分哪几方面；没挂到结论上的断言，没人说得清它为什么存在',
    fix: '写 claims：根是这条用例要证明的结论，children 拆成几方面，叶子的 proved_by 列证实它的断言；每条断言至少挂在一个叶子上',
    check: ({ c }) => {
      const all = expects(c).map(({ e }) => e.id).filter(Boolean);
      if (all.length < 4) return [];
      if (!(c.claims || []).length) return [{ at: '用例', msg: `${all.length} 条断言，没有结论树（claims）` }];
      const hung = new Set((c.claims || []).flatMap(claimExpectIds));
      const loose = all.filter(id => !hung.has(id));
      return loose.length ? [{ at: '结论树', msg: `${loose.length} 条断言没挂到任何结论上：${loose.slice(0, 8).join(' ')}${loose.length > 8 ? ' …' : ''}` }] : [];
    } },
  { id: 'Q30', level: 'warn', since: '2026-11-24', title: '结论树每层写结论，不写做法；一层别挂太多',
    why: '结论树是给人一眼看懂「要证明什么、分哪几方面」的；节点上写成操作步骤、贴配置原文，或者一层挂十几条，就又退回成看不懂的清单',
    fix: `每个主张一句话（${CLAIM_MAX} 字内、最多点一个被测对象的名字、不写步骤）；一层超过 ${CLAIM_FANOUT} 条就再分一层 children`,
    check: ({ c }) => {
      const out = [];
      if ((c.claims || []).length > CLAIM_FANOUT && !(c.claims || []).some(cl => (cl.children || []).length))
        out.push({ at: '结论树', msg: `顶层平铺了 ${c.claims.length} 条主张，没有分层` });
      walkClaims(c.claims, ({ cl, path }) => {
        const t = String(cl.text || ''), why = [];
        if (textSize(t) > CLAIM_MAX) why.push(`${textSize(t)} 字`);
        // 和断言同一口径：点一个被测对象的名字可以，多了就是在讲实现
        if (codeTokens(t).length > 1) why.push(`有 ${codeTokens(t).length} 个代码名（${codeTokens(t).slice(0, 2).join('、')}）`);
        if (/[①②③]|^\s*\d+[.、)]/.test(t)) why.push('写成了步骤');
        if (why.length) out.push({ at: `主张 ${path}`, msg: `「${t.slice(0, 20)}…」${why.join('，')}` });
        if ((cl.proved_by || []).length > CLAIM_FANOUT) out.push({ at: `主张 ${path}`, msg: `直接挂了 ${cl.proved_by.length} 条断言，再分一层` });
        if ((cl.children || []).length > CLAIM_FANOUT) out.push({ at: `主张 ${path}`, msg: `下一层有 ${cl.children.length} 条，再分一层` });
      });
      return out;
    } },
  // ── 步骤结构（2026-11-25，试行只提示）：读的人要一眼看清「在什么配置下、做了哪几步、每步看到什么」 ──
  // 实测：一个项目两千多个步骤里，三成多一段话塞了好几个动作，近一半把开关 / AB / mock 值写在步骤文字里，步骤中位数 74 字、最长的一成超过 500 字
  { id: 'Q35', level: 'warn', since: '2026-11-25', title: '一步只写一件事',
    why: '一段话里塞好几个动作，读的人分不清哪一步做了什么、截图该对哪一步，执行的人也只能整段照念；解释、依据混在步骤里，步骤本身就看不见了',
    fix: `op 只写这一步做什么（${STEP_MAX} 字内，一个动作）；几个动作拆成几个节点；要填的值写进 params（{ 名: 值 }）；为什么这么做写进 note；常用的一串步骤登记成操作（ops set … --steps …），节点挂 op_id`,
    check: ({ c }) => { const out = []; walkSteps(c.tree, ({ id, n }) => {
      const t = String(n.op || ''), why = [];
      if (textSize(t) > STEP_MAX) why.push(`${textSize(t)} 字`);
      if (MULTI_ACTION.test(t)) why.push('连着写了几个动作');
      if (why.length) out.push({ at: id, msg: `「${t.slice(0, 24)}…」${why.join('，')}` });
    }); return out; } },
  // owner 指出（2026-11-30）：一步写着「把某一组输入交给某个入口」，挂的操作却一次跑完全部输入、全部入口，节点上的参数没传进去 ——
  // 步骤说的和实际跑的不是一回事，预期也对不上是哪一次输入的结果。存量也拦。只查带命令模板的操作：内置执行器按参数名直接取值，不在此列
  { id: 'Q41', level: 'block', title: '步骤上写的参数要真的交给操作',
    why: '节点上写了这一步的输入（参数），挂的操作却不用它：执行时跑的是操作里写死的一整批输入，这一步到底验了哪一次输入、预期对的是哪次结果，都说不清',
    fix: '把操作改成按参数只跑这一次输入（命令里用 {param.名}），一次输入、一个入口一步；要一眼看全几次输入的结果，用分组节点把这几步收在一起',
    check: ({ c, ops }) => { if (!ops) return []; const out = [];
      walkSteps(c.tree, ({ id, n }) => {
        const o = n.op_id && ops[n.op_id]; if (!o || !n.params || n.kind === 'group') return;
        const recs = Object.entries(o.platforms || {}).filter(([k, r]) => k.split('@')[0] === c.platform && !r.absent).map(([, r]) => r);
        if (!recs.some(r => (r.steps || []).some(x => x && typeof x.cmd === 'string'))) return;
        const txt = JSON.stringify(o), unused = Object.keys(n.params).filter(k => !txt.includes(`{param.${k}}`) && !txt.includes(`{param.${k}.`));
        if (unused.length) out.push({ at: id, msg: `参数 ${unused.join('、')} 没交给操作 ${n.op_id}（它的命令里没有 {param.${unused[0]}}）` });
      }); return out; } },
  // owner 指出（2026-11-30）：一步发出一整批输入，下面几个分组（「C1 两步序列的正向语义」「C2 反向与边界」）只是给预期分类的标签，
  // 分组里一步操作都没有 —— 读的人分不清每条预期对的是哪一次输入，分组名也只是代号加概念词。存量也拦
  { id: 'Q43', level: 'block', title: '分组要装步骤，不能只挂预期；分组名写这组在做什么',
    why: '分组下没有步骤、预期直接挂在分组上：预期对的是前面那一大步里哪一次输入，看板上看不出来；分组名前面的编号（C1、D3）读的人不认识',
    fix: '一次输入一步：把那一大步拆开，每次输入是分组下的一步，预期挂在产生它的那一步上；分组名直接写这组在做什么（例：「先进拍摄页再发布」），不加编号',
    check: ({ c }) => { const out = [];
      walkSteps(c.tree, ({ id, n }) => {
        if (n.kind !== 'group') return;
        if ((n.expect || []).length && !(n.children || []).some(k => k.kind !== 'group'))
          out.push({ at: id, msg: `分组「${String(n.op || '').slice(0, 20)}」下没有步骤，挂了 ${n.expect.length} 条预期` });
        const code = /^[A-Z]{1,2}\d+[A-Z]?\s/.exec(String(n.op || ''));
        if (code) out.push({ at: id, msg: `分组名以编号「${code[0].trim()}」开头` });
      }); return out; } },
  { id: 'Q45', level: 'block', title: '预期从被测端读，不读别的步骤在本机写下的结果文件',
    why: '注入 / 脚本把被测端当场的回执写进运行目录，再拿一个观测去读这份文件：读到的是工具的转述，没有从被测端（决策记录、诊断页、界面）独立读一遍；文件每跑一次被覆盖一次，结论对不上；评审单上它还被列成要人执行的操作步骤',
    fix: '换成从被测端读的观测操作（决策记录、诊断页、界面读法）；被测端确实读不到，把这条预期改成人判或记成执行阻塞，别拿回执当证据',
    check: ({ c, ops, cfgSets }) => { if (!ops) return []; const out = [];
      // 只算「注入那一步自己写下的回执」：抓日志、抓调用记录这类从设备采下来的文件，读它就是从被测端读
      const injected = new Set(); walkSteps(c.tree, ({ n }) => { const o = n.op_id && ops[n.op_id];
        const from = n.input?.from || (typeof o?.input === 'string' ? o.input : o?.input?.from);
        if (o && from === 'injected') for (const p of normalizePlatforms(c)) writesFiles(o, p, hostOfCase(c, p)).forEach(f => injected.add(f)); });
      if (!injected.size) return out;
      for (const { e } of expects(c)) { if (!e.observe) continue;
        for (const p of normalizePlatforms(c)) { const b = bindingOf(e.observe, p);
          const fs = b?.op && ops[b.op] ? readsHostFile(ops[b.op], p, hostOfCase(c, p), b.params || {}) : null;
          const hit = (fs || []).map(f => f.split('/').pop()).find(f => injected.has(f));
          if (hit) { out.push({ at: e.id, msg: `观测 ${b.op} 读的是注入那一步自己写下的回执 ${hit}，不是从被测端读的` }); break; } } }
      return out; } },
  // 实测（第二次）：一步写 6 个 mock 值只挂 1 条「6 个都换了」的预期；其中一个 key 坏了，读结果的人对不上是哪一个
  { id: 'Q44', level: 'block', title: '一步写进多个输入值，每个值都要有自己的预期',
    why: '几个输入挤在一步、用一条预期笼统地说「都变了」：其中一个坏了，结果对不上是哪一个；预期也没法和「哪一次输入」对应',
    fix: '拆成每个值一步，各挂一条预期，预期里写明是哪个值；几个值必须一起才生效的（开关 + 取值），在预期里逐个写出 key',
    check: ({ c, cfgSets }) => { if (!cfgSets) return []; const out = [], uses = {};
      walkSteps(c.tree, ({ n }) => [].concat(n.config || []).forEach(k => { uses[k] = (uses[k] || 0) + 1; }));
      [].concat(c.config || []).forEach(k => { uses[k] = 99; });
      walkSteps(c.tree, ({ id, n }) => {
        // 用例里多处共用的配置集是这组用例的环境开关，不算这一步的输入；只有这一步自己的配置集才是「这一次输入」
        const items = [].concat(n.config || []).filter(k => uses[k] === 1).flatMap(k => (cfgSets[k]?.items || []).filter(i => (i.kind || 'mock') === 'mock'));
        // 配置集挂在一步上，对它下面整棵子树都生效：子步骤上的预期也算这次输入的预期
        const sub = []; (function w(x) { sub.push(...(x.expect || [])); (x.children || []).forEach(w); })(n);
        if (items.length < 2 || sub.length >= items.length) return;
        const txt = sub.map(e => [e.assert, e.see, e.rule, e.detail, JSON.stringify(e.observe || {})].flat().filter(Boolean).join(' ')).join('\n');
        const miss = items.filter(i => !txt.includes(i.key)).map(i => i.key);
        if (miss.length) out.push({ at: id, msg: `这一步写了 ${items.length} 个输入值，${miss.length} 个没在这一步的预期里出现：${miss.slice(0, 4).join('、')}${miss.length > 4 ? ' …' : ''}` });
      }); return out; } },
  { id: 'Q37', level: 'block', since: '2026-11-25', title: '每一步、每条预期都要有操作步骤（先写大致的也行）',
    why: '第一次写用例时也大致知道进哪一页、看什么，只是不一定准（例：某个按钮要滑动才看得到）；一条预期连操作步骤都没有、一步是没填的模板，读的人和执行的人都无从下手',
    fix: '预期写 see：进哪一页、看哪一行、怎样算对（acceptkit clarify <用例> --expect <E> --see …）；步骤写成「动作 + 对象」，或挂带人看步骤的操作。跑过以后照实际做的改准',
    check: ({ c, ops }) => { if (!ops || c.kind === 'probe' || c.kind === 'smoke') return []; const k = caseClarity(c, ops); return [...k.steps, ...k.expects].filter(x => x.level === 'missing'); } },
  { id: 'Q38', level: 'warn', since: '2026-11-25', title: '操作步骤要准：在哪一页点什么、看哪一行',
    why: '大致的步骤（「看上报」「发一条 trigger」）换个人照着做不出来；跑过一次就知道页面长什么样了，跑过还不准的用例不能再开跑',
    fix: '照实际做的改准：acceptkit clarify <用例> --json 给出那次执行的事实和写回命令；命令放进操作集（--to-op），步骤只写人话',
    check: ({ c, ops }) => { if (!ops || c.kind === 'probe' || c.kind === 'smoke') return []; const k = caseClarity(c, ops); return [...k.steps, ...k.expects].filter(x => x.level === 'vague'); } },
  { id: 'Q36', level: 'warn', since: '2026-11-25', title: '配置写进配置集，不写在步骤里',
    why: '开关、AB、mock 值写在步骤文字里：读的人分不出哪些是配置、哪些是操作，两组用例的配置差在哪只能逐字对，换一份配置要改每一条用例',
    fix: '把这些值登记成配置集（acceptkit configset set <id> --title … --item 名=值 --kind mock|env --why …），用例或这一支节点写 config: [<id>]',
    check: ({ c, cfgSets }) => { const out = []; const known = cfgSets || {};
      for (const id of [].concat(c.config || [])) if (cfgSets && !known[id]) out.push({ at: '用例', msg: `config 引用的配置集 ${id} 不存在（acceptkit configset show）` });
      walkSteps(c.tree, ({ id, n }) => {
        for (const k of [].concat(n.config || [])) if (cfgSets && !known[k]) out.push({ at: id, msg: `config 引用的配置集 ${k} 不存在` });
        const hit = configAssignments(String(n.op || ''));
        if (hit.length) out.push({ at: id, msg: `步骤里写着配置值：${hit.slice(0, 3).join('、')}${hit.length > 3 ? ' …' : ''}` });
      }); return out; } },

  // ── 触发方式（2026-11-25）：操作树上每一步怎么触发被测系统。注入构造好的输入只验了判定那一段，真实组装那一段没人验过 ──
  // 实测：一条链路用例往判定入口注入的事件里直接写好了一个调用点字段，三轮全过；真实流量里这个字段算不出来，整条链路不生效，是 QA 抓包才发现的。
  // 不知道就不算真实：说不清怎么触发的步骤，下面的断言不能拿来证明真实路径（见 core/input-source.mjs）
  { id: 'Q31', level: 'block', since: '2026-11-25', title: '每一步都要说清怎么触发：真实路径 / 只 mock 全局信号 / 直接注入',
    why: '同一句断言，经真实路径触发和把构造好的输入直接交给判定入口，证明的是两回事；操作只写一句话、没挂操作库里登记过的操作，评审时谁也看不出这一步是不是在注入',
    fix: '节点挂 op_id 并给操作登记 ops set <op> --input real|mock-global|injected，或在节点上写 input: { from, why }；不知道怎么真实触发：acceptkit consult <用例> --node <节点>（读被测代码给线索，提建议交 owner 定）',
    check: ({ c, ops, cfgSets }) => {
      if (!ops || NO_INPUT_KIND.has(c.kind)) return [];
      const ids = new Set(expects(c).map(x => x.e.id)), out = [];
      walkSteps(c.tree, ({ id, n }) => inputShapeProblems(n, ids, `${id} 的 input`).forEach(msg => out.push({ at: id, msg })));
      for (const x of caseInputs(c, ops, cfgSets)) {
        inputShapeProblems(x.e, ids).forEach(msg => out.push({ at: x.id, msg }));
        if (x.declared && RANK_OF(x.declared) < RANK_OF(x.from)) out.push({ at: x.id, msg: `断言写 input=${x.declared}，链上的步骤 / 观测操作是 ${x.from}：按更假的算` });
      }
      const unk = new Map();
      for (const x of caseInputs(c, ops, cfgSets)) for (const s of x.steps) if (s.from === 'unknown' && !(x.declared && INPUTS[x.declared])) unk.set(s.id, s.op);
      for (const [id, op] of unk) out.push({ at: id, msg: `「${op}」没说怎么触发（没挂登记了 --input 的操作，节点上也没写 input）` });
      return out;
    } },
  // 豁免它等于接受「这段只验了判定、没走真实组装」的风险：只认 owner 原话（by + quote），执行者一句 why 盖不掉
  { id: 'Q32', level: 'block', waiveNeeds: 'owner', title: '一条用例至少要有一条断言经真实路径触发',
    why: '断言全是直接注入：这条用例和单测没有区别，真实路径上组装输入的那一段一次都没走过',
    fix: '至少有一条断言整条链都是真实路径（或只 mock 了全局信号）；不知道怎么真实触发：acceptkit consult <用例> --node <节点>',
    check: ({ c, ops, cfgSets }) => {
      if (!ops || NO_INPUT_KIND.has(c.kind)) return [];
      const xs = caseInputs(c, ops, cfgSets).filter(x => x.e.observe || x.e.input || x.e.judge === 'human');
      // 只拦「有注入、没真实」的：全是说不清的由 Q31 拦（存量只提示），这里不替它判
      return xs.some(x => x.from === 'injected') && !xs.some(countsAsReal)
        ? [{ at: '用例', msg: `${xs.length} 条断言没有一条经真实路径触发（直接注入的：${xs.filter(x => x.from === 'injected').map(x => x.id).join(' ')}）` }] : [];
    } },
  // owner 指出（2026-11-30）：一条用例要证明的几件事全靠直接往判定入口喂事件，只因为冷启动那几条环境检查是真实的，Q32 就放过了。
  // 存量用例也拦（同 Q32）：owner 指出的正是存量用例，只拦新用例等于这次没修。
  // 按结论数：结论树的每个叶子，证实它的断言里至少有一条经真实路径；环境 / 观测工具自检不能替结论顶这个数
  { id: 'Q42', level: 'block', waiveNeeds: 'owner', title: '每条结论至少要有一条断言经真实路径触发',
    why: '结论全靠注入证实，等于这件事在真实交互下一次都没发生过；用例里别的断言（冷启动、工具自检）是真实的，替不了它',
    fix: '给这条结论补一条真实交互触发的断言（真实界面操作、真实请求、宿主自己的发送口）；确实只能注入的，带 owner 原话豁免（clarify <用例> --waive Q42 --by … --quote …）',
    check: ({ c, ops, cfgSets }) => {
      if (!ops || NO_INPUT_KIND.has(c.kind) || !(c.claims || []).length) return [];
      const xs = new Map(caseInputs(c, ops, cfgSets).map(x => [x.id, x])), out = [];
      const leaf = (cl, path) => (cl.children || []).length ? cl.children.forEach((k, i) => leaf(k, `${path}.${i + 1}`)) : (() => {
        const ids = [].concat(cl.proved_by || []).filter(id => xs.has(id));
        if (ids.length && ids.some(id => xs.get(id).from === 'injected') && !ids.some(id => countsAsReal(xs.get(id))))
          out.push({ at: `主张 ${path}`, msg: `「${String(cl.text || '').slice(0, 30)}」靠的 ${ids.join(' ')} 没有一条经真实路径触发` });
      })();
      c.claims.forEach((cl, i) => leaf(cl, String(i + 1)));
      return out;
    } },
  { id: 'Q33', level: 'warn', since: '2026-11-25', title: '直接注入的断言只算低分证据',
    why: '注入时手写的字段，正是真实世界里要由系统自己算出来的；注入通过只说明「输入对了判定就对」，说明不了「真实输入会是对的」',
    fix: '用例评审时 acceptkit consult <用例> --node <节点>：顺着代码线索追到真实情况下产生这个输入的入口，写成测法建议交 owner 定；他同意就改成真实触发。追不到也补不出入口，在这一步写 input.research 并登记 finding',
    check: ({ c, ops, cfgSets }) => !ops || NO_INPUT_KIND.has(c.kind) ? [] : caseInputs(c, ops, cfgSets).filter(x => x.from === 'injected')
      .map(x => ({ at: x.id, msg: x.research?.alt ? `直接注入；研究过的替代测法：${String(x.research.alt).slice(0, 40)}` : '直接注入，还没研究过不用注入怎么触发' })) },
  { id: 'Q34', level: 'block', waiveNeeds: 'owner', title: '手写的输入字段要说清是全局信号还是调用点字段；调用点字段不能只靠 mock',
    why: '在步骤里手写调用点字段（本该由系统按这一次调用算出来的值），等于替系统把最容易出错的那一步做了；全局信号（全局特征、AB / 配置值）mock 不改变输入怎么组装，但也要让评审人知道为什么不用真值',
    fix: '节点或断言的 input.mocks 逐项写 { field, scope: global|call-site|tool, why }（tool = 操作自己的参数，如打到哪个入口，不进被测系统的输入）；mock-global 写 input.why；call-site 字段真要手写，写 why 并用 input.real_twin 指向一条证明同一结论的真实对照（real，或只 mock 了全局信号的 mock-global）',
    check: ({ c, ops, cfgSets }) => {
      if (!ops || NO_INPUT_KIND.has(c.kind)) return [];
      const all = caseInputs(c, ops, cfgSets), byId = new Map(all.map(x => [x.id, x])), out = [];
      for (const x of all) {
        const said = new Set(x.mocks.map(m => m.field)), un = x.fields.filter(f => !said.has(f));
        if (un.length) out.push({ at: x.id, msg: `手写了 ${un.slice(0, 6).join('、')}${un.length > 6 ? ' …' : ''}，没在 input.mocks 里说清是全局信号还是调用点字段` });
        // 节点上自己声明「真实」、文字里又写着字段：要说清这是真实请求自带的内容 —— 不然一句声明就把手写字段全放过了
        for (const s of x.realLiteral) out.push({ at: s.id, msg: `声明是真实触发，文字里却写着 ${s.fields.slice(0, 4).join('、')}：在 input.why 里说清这是真实请求 / 操作自带的内容，不是替系统填的字段` });
        if (x.from === 'mock-global' && !x.why && !x.mocks.some(m => m.why)) out.push({ at: x.id, msg: '只 mock 全局信号，没写为什么不用真值（input.why）' });
        for (const m of x.mocks) {
          if (m.scope === 'global' && !String(m.why || '').trim()) out.push({ at: x.id, msg: `mock 了全局信号「${m.field}」，没写 why` });
          if (m.scope === 'tool' && !String(m.why || '').trim()) out.push({ at: x.id, msg: `「${m.field}」标成操作自己的参数，没写 why（为什么它不进被测系统的输入）` });
          if (m.scope !== 'call-site') continue;
          const tw = x.twin && byId.get(x.twin), ok = countsAsReal(tw);
          if (!String(m.why || '').trim() || !ok)
            out.push({ at: x.id, msg: `手写了调用点字段「${m.field}」${!String(m.why || '').trim() ? '，没写 why' : ''}${!x.twin ? '，也没有 real_twin 指向证明同一结论的真实对照' : !ok ? `，real_twin ${x.twin} 本身不是真实触发（要 real，或只 mock 了全局信号的 mock-global）` : ''}` });
        }
      }
      // 同一处问题在一条链下的每条断言上都会报一遍：按（位置、话）去重
      return [...new Map(out.map(f => [`${f.at}|${f.msg}`, f])).values()];
    } },
];

/** 机器判断不了、要作者 / 评审人回答的问题。 */
export const QUESTIONS = [
  '被测改动不存在时，这条断言还会成立吗？成立就是平凡断言，测不出改动',
  '前提（guard）证明的是「输入真的生效了」，还是只证明了「页面开着 / 环境就绪」？',
  '断言读的是下游真正消费的产物，还是记录面、页面回显？',
  '开关、配置的取值是运行时读回的真值，还是代码里的默认值？',
  '预期出自契约、基线读回，还是谁的裁定？基线版本上同样读回是多少？',
  '这一步在产品里有页面 / App 入口吗？有就要走入口，不能用接口代测',
  '判据面在这个环境里观测得到吗？操作库里有对应的观测操作吗？没有就在评审时提出，不要执行时拿别的面顶替',
];

const expects = c => { const out = []; walkNodes(c.tree, ({ n }) => (n.expect || []).forEach(e => out.push({ e, n }))); return out; };

function waivedBy(c, f, rule = {}) {
  const lists = [];
  walkNodes(c.tree, ({ n }) => { if (n.quality_waive) lists.push(n.quality_waive); (n.expect || []).forEach(e => { if (e.id === f.at && e.quality_waive) lists.push(e.quality_waive); }); });
  if (c.quality_waive) lists.push(c.quality_waive);
  const ownerOk = w => rule.waiveNeeds !== 'owner' || (String(w.by || '').trim() && String(w.quote || '').trim());
  return lists.flat().find(w => w.rule === f.rule && w.why && ownerOk(w));
}

/** 检查一条用例 → [{ rule, level, title, at, msg, why, fix, waived? }] */
export function checkCase(c, { packRules = [], extraKeys = {}, cfg = {}, hosts = {}, ops = null, cfgSets = null } = {}) {
  const ek = { node: new Set(extraKeys.node || []), expect: new Set(extraKeys.expect || []) };
  const out = [];
  for (const r of [...RULES, ...packRules]) {
    let fs = [];
    try { fs = r.check({ c, extraKeys: ek, cfg, hosts, ops, cfgSets }) || []; } catch (e) { fs = [{ at: '用例', msg: `规则执行出错：${e.message}` }]; }
    for (const f of fs) {
      const x = { rule: r.id, level: r.level, since: r.since, title: r.title, why: r.why, fix: r.fix, ...f };
      const w = waivedBy(c, x, r);
      out.push(w ? { ...x, waived: w.why, ...(w.quote ? { waived_by: w.by, waived_quote: w.quote } : {}) } : x);
    }
  }
  return out;
}

export const findingKey = f => `${f.rule}@${f.at}`;

/** 结合基线分出：拦截（新问题）/ 提示 / 质量债（基线里已有）/ 豁免 */
export function classify(findings, baseline, baselineAt = null) {
  const old = new Set(baseline?.keys || []);
  const r = { block: [], warn: [], debt: [], waived: [] };
  // 存量用例（基线里有它）遇到晚于基线的规则：只提示
  const lateRule = f => baseline && baselineAt && f.since && f.since > baselineAt.slice(0, 10);
  for (const f of findings) {
    if (f.waived) r.waived.push(f);
    else if (old.has(findingKey(f))) r.debt.push(f);
    else (f.level === 'block' && !lateRule(f) ? r.block : r.warn).push(f);
  }
  return r;
}

export function formatFindings(name, cls, { verbose = false } = {}) {
  const lines = [];
  const show = (f, mark) => {
    lines.push(`   ${mark} ${f.rule} ${f.title} · ${f.at}：${f.msg}`);
    if (verbose || mark === '✗') lines.push(`        教训：${f.why}\n        修法：${f.fix}`);
  };
  cls.block.forEach(f => show(f, '✗'));
  cls.warn.forEach(f => show(f, '⚠'));
  if (cls.debt.length) lines.push(`   · 存量质量债 ${cls.debt.length} 处（基线里已有，不拦）：${[...new Set(cls.debt.map(f => f.rule))].join(' ')}`);
  cls.waived.forEach(f => lines.push(`   ⊘ ${f.rule} · ${f.at} 已豁免：${f.waived}`));
  return lines.length ? [`用例质量 · ${name}`, ...lines].join('\n') : `用例质量 · ${name}：达标`;
}

/** 按项目基线评估一条用例（validate / 评审单 / run 共用）。 */
export function evaluate(root, c, opts) {
  const base = loadQualityBaseline(root);
  const cls = classify(checkCase(c, opts), base.map[c.case], base.at);
  if (!base.initialized) { cls.warn.unshift(...cls.block); cls.block = []; cls.uninitialized = true; }
  return cls;
}

/** 新建用例时给作者看的标准摘要。 */
export function standardSummary(packRules = []) {
  const rs = [...RULES, ...packRules];
  return ['用例质量标准（validate / 评审单 / 开跑时检查；✗ 不达标不能批准、不能开跑）',
    ...rs.map(r => `   ${r.level === 'block' ? '✗' : '⚠'} ${r.id} ${r.title} —— ${r.fix}`),
    '   写完后自问（机器判断不了，评审时也会问）：', ...QUESTIONS.map(q => `     · ${q}`)].join('\n');
}

// ── 机械整理：把断言原文里堆着的修订记录挪进 history，一个字不改 ──
// 只搬「带日期的修订段落及其后面的续段」，正文原样留在 assert。正文拆成一句话不做机械处理：
// 按句号截出来的第一句常常只是个标签（「开关：xxx。」），形状上像一句话、其实什么也没断言 ——
// 那一句要写用例的人照「功能坏了这条会不会失败」改写，旧正文整段挪进 detail；改写是改意思，批准后改要写理由、旧结论作废重测。
const REVISION_PARA = /\d{4}-\d{2}-\d{2}[^\n]{0,40}(修订|更正|撤回|作废|补记|改判)|(修订|更正|撤回|作废)[^\n]{0,20}\d{4}-\d{2}-\d{2}/;
export function splitAssert(e) {
  const paras = String(e?.assert || '').split(/\n+/).map(p => p.trim()).filter(Boolean);
  // 第一段永远是正文；从第一个带日期的修订段起，后面都算修订记录（续段没有日期，但接着上一段说）
  const cut = paras.findIndex((p, i) => i > 0 && REVISION_PARA.test(p));
  const body = cut < 0 ? paras : paras.slice(0, cut);
  const h = cut < 0 ? [] : paras.slice(cut).map(t => ({ at: (t.match(/\d{4}-\d{2}-\d{2}/) || [''])[0], text: t }));
  // 正文第一段是断言；后面的段落（依据、预期产出、判据面 …）是给复核的人看的，原样挪进 detail
  const extra = body.slice(1);
  if (!h.length && !extra.length) return null;
  return { ...e, assert: body[0], ...(extra.length ? { detail: [e.detail, ...extra].filter(Boolean).join('\n') } : {}), ...(h.length ? { history: [...[].concat(e.history || []), ...h] } : {}) };
}
