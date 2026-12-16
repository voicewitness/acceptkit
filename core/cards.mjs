// cards — 「下一步做什么」的卡片：每张是某个已有概念（评审单 / 运行 / 断言 / 步骤 / finding / 阻塞项 / 设备）
// 当前状态的投影，不存盘、不是新概念（docs/002-protocol.md 第三节）。
//
// 每张卡片：kind + title（一句话：是什么）+ note（怎么做：一条可照抄的命令，或一句话）+ read（长内容的指针）。
// attention 卡片另带 question：执行者原样交给用户，不改写 —— 复述会在传递中走样。
// 要等回答的 attention 卡片还带 on_reply：用户回了之后要跑的那条命令（protocol 里的名字 + 填好的 argv）。
// 用户的回答只在聊天里，工具看不到；没有这条，执行者照着做了却没记，下一轮会把定过的事再问一遍。
// 这里只构造卡片，不读文件、不判断该不该出（那是 next.mjs 的事），所以每个函数都是纯的。

import { blockerAskProblems } from './finding-quality.mjs';
import { RESEARCH_STEPS } from './claims.mjs';

const ak = s => `acceptkit ${s}`;
const reply = (command, argv) => ({ command, argv: ak(argv) });
import { RESEARCH_REAL } from './input-source.mjs';
// 看板上直接答：卡片带一份「怎么答」，看板照它画选项和输入框，服务端照它拼命令跑。
// 页面只回传答的是哪一项（key）、选了第几个、写了什么；命令从服务端重算的卡片里取，不经页面。服务端在 argv 后面补 --by --quote。
// 每项：{ key, question, argv: [命令词…], slots, options?: [{ label, effect?, args, note? }], pick?: required|optional, recommend?, context? }
// 选了某项即可提交，原话记成「点了「<选项>」」加上补充的话；选项带 note: required 的（如退回）必须写一句说明，执行者要照它改。
// slots 是要答的人填的空：by / quote 各带它在命令里的参数名（阻塞的原话是 --answer），有选项时另有 pick（选第几项，拼上那项的 args）。
// 任何代人答复的一方（看板、外部对接）都照这份填空、按参数数组起进程，不自己拼命令。
const SLOTS = [{ name: 'by', flag: '--by' }, { name: 'quote', flag: '--quote' }];
const answerItem = (key, question, argv, options = null, { pick = 'required', recommend = null, context = null, slots = SLOTS } = {}) =>
  ({ key, question, argv, slots: options?.length ? [...slots, { name: 'pick' }] : slots,
     ...(options?.length ? { options, pick } : {}), ...(recommend ? { recommend } : {}), ...(context ? { context } : {}) });
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

/** 卡片种类与顺序：next 按这个顺序排；看板 / 手册引用同一份 */
export const CARD_KINDS = {
  attention: '有事等人：原样交给用户，与它无关的卡片照常做；用户回了先跑 on_reply 记下原话',
  owner_answered: 'owner 答过的事（看板上点的、聊天里记的）：照答复做，做完 plan follow 记下做了什么',
  proposal_due: '写好的测法建议：执行者自己定改不改（改得成就改）；改不成要接受风险才登记 finding 问 owner',
  pre_due: '运行的前提与环境（用例 preconditions、被测物标识、项目基线、残留覆盖文件、生效配置集）还没在设备上核过：逐条核或 --evidence --all / --check 批量核，核完才判断言',
  unexec_due: '用例判了不可执行：执行者自己定补齐 / 替代退役 / 移出（plan unexec），写清为什么',
  unexec_fix: '定了保留的不可执行用例：补齐前置，clarify --executable 后再跑',
  handover_due: '本需求接替了旧需求，旧需求里还有未交代去向的用例：逐条记明承接 / 退役 / 放弃（demand handover）',
  plan_draft: '评审单还没写完或没过检查',
  replay_due: '这条用例有执行缓存（上次跑通的动作）：先 replay 放一遍，跟上次差别大工具会自己作废缓存、退回待测',
  case_review_due: '用例评审没过：打评审包交新上下文盲审，照 fix 改到每项 ≥ 2 分',
  case_rereview_due: '跑过之后还是 2 分的项（能照着做 / 照着看得出）：照这次执行实际做的补到 3，或判不可执行',
  case_edit_due: '批准后改了判法或验的范围、还没记下：写清为什么改（plan recheck --why），不找 owner',
  trigger_consult: '用例评审时：步骤不是真实触发（直接注入 / 说不清）—— consult 读被测代码找线索、提建议交 owner 定，不直接放行',
  finding_unclear: '待定 finding 写得 owner 定不了：执行者先补写',
  blocker_own: '自己的能力缺口：补上，或写清后告知用户（不用等回答）',
  blocker_unasked: '要用户答的阻塞还没写成他能拍板的问题：执行者先补写',
  round_stale: '被测代码变了：先评估影响开新轮',
  device_needed: '运行还没有设备',
  device_wait: '等设备空出来',
  step_todo: '操作节点还没留过程截图',
  expect_todo: '断言还没有结论',
  rejected: '盲审驳回：照理由补证据，重新判',
  review_due: '有证据还没盲审',
  report_due: '断言都有结论、证据都审过：出报告',
  observe_upgrade_due: '这几条断言本次按「暂时没写机判配方」手记通过：跑通后补成 observe 机判配方，下轮回归不再靠手记',
  shot_missing: '结论来自一张 app 截图都没有的运行：开新运行重测、截图',
  run_misfiled: '运行挂错了需求：改挂回出处需求，或请 owner 把用例加进评审单',
  evidence_gap: '记了 pass / fail 但证据不全（报告列成缺口，看板显示「证据不全」，不算通过）：缺证据不是验不了 —— 照 note 重试，补齐证据',
  device_changed: '运行占着的设备停了 / 重启过：先 device verify 核对（没开就 acquire 重新起），之前那段的读数可能不在这台',
  smoke_needed: '这一轮的包还没冒烟：先开冒烟运行，过了才派用例运行',
  smoke_env: '冒烟运行占上设备了，还没查环境（包是不是被测包、有没有残留覆盖配置和没登记的装包、宿主机负载）',
  smoke_failed: '这一轮的包冒烟没过：用例运行不开。包的问题出新包开新一轮重冒烟；环境的问题处理掉重查',
  run_needed: '有断言还没测上（没开跑过，或轮次重置了旧结论）：开新运行',
  stalled: '运行很久没动静：先查实际状态',
  // 不进 next 的清单：device acquire / reject 返回的那张
  device: '设备已占上：核对代码看不出的东西，不对就 reject',
  // 不进 next 的清单：命令加 --json 时返回被改动的那张（最新的完整状态，docs/002-protocol.md 第一节）
  expect: '一条断言现在的结论、证据和复核状态',
  step: '一个操作节点现在的过程证据',
  shot: '刚截的过程截图和事中检测结果',
  finding: '一条 finding 现在的状态',
  plan: '评审单现在的批准状态',
  blocker: '一条阻塞项现在的状态',
  report: '刚出的报告',
  review_pack: '刚出的盲审包',
  // 不进 next 的清单：context 返回的那张（core/context.mjs 构造，只读）
  context: '做这一步之前要的经验：做法、shows、danger、知识、遮蔽层、以往情况、截图做法',
};

// ---- 评审单 ----
// 改动研究：评审单说了有代码改动、还没研究 —— 写用例之前先做，否则切点进不了清单
export function scopeDueCard(D, code, args) {
  const what = (code.repos || []).filter(r => r.files).map(r => `${r.name} ${r.branch} 相对 ${r.base_ref} ${r.ahead} 个提交、${r.files} 个文件`).join('；') || code.range;
  return { kind: 'scope_due', demand: D, title: `这次有代码改动（${what}），写用例前先研究改动`,
    note: ak(`scope ${D}${args}`) + '：列出每个改动项和调用方；生产代码每一项都要有用例覆盖或写明不测的理由',
    read: `plan/${D}` };
}
// 删段五问：删了一段、函数还留着的切点，留下来的调用链逐题过（返回值、回调、nil、线程、副作用）
export function scopeAuditCard(D, items, questions) {
  return { kind: 'scope_audit_due', demand: D, title: `${items.length} 个删段切点的调用链五问还没答完`,
    detail: [...questions.map((q, k) => `第 ${k + 1} 问 ${q}`), ...items.slice(0, 12).map(i => `${i.id} ${i.where}：还差第 ${i.miss.join('、')} 问；调用方 ${i.callers || '（清单里没找到）'}`)].map(x => clip(x, 200)),
    note: '逐个切点读删掉的那段和它的调用方，每一问二选一：' + ak(`scope ${D} --audit <编号> --q <题号> --ok --why "<为什么不受影响>"`) + ' 或 ' + ak(`scope ${D} --audit <编号> --q <题号> --risk --case <用例> --expect <预期>`) + '（会出事的写成预期，并在 covers 的 fails 里点名）；答「不受影响」要带 --evidence <文件>:<行>（兜住它的代码）或 <运行 id>。'
      + '先看这一项还有没有存活的生产调用方（scope 清单里的调用关系）：有的不许 skip，要认领链路和真实触发它的用例（见 scope_chain_due）；没有的才谈得上 skip，理由说靠单测兜底的要 --test <文件>:<行>',
    read: `plan/${D}` };
}
// 有存活生产调用方的删段：留下来的调用链在端上跑得到，要认领入口、链路和真实触发它的稳定性用例
export function scopeChainCard(D, items, criteria, hasKnow) {
  return { kind: 'scope_chain_due', demand: D, title: `${items.length} 个有存活调用方的删段还没认领运行期链路`,
    detail: items.slice(0, 12).flatMap(i => [`${i.id} ${i.where}：${i.callers} 处存活的生产调用方`, ...i.up.slice(0, 2).map(p => clip(`  ↑ ${p}`, 220))]),
    note: `每项从调用链里找真实入口（用户动作 / 系统事件），写真实触发它的用例，预期写稳定性判据：${criteria.join(' / ')}；再 `
      + ak(`scope ${D} --chain <编号> --entry "<入口>" --path "<入口 → … → 被删处>" --case <用例>${hasKnow ? ' --know <关联知识>' : ''}`) + '。这类删段不能 skip',
    read: `plan/${D}` };
}
// 登记了的关联知识：研究时要读（带占位符的由宿主填值读），读了要用
export function scopeKnowledgeCard(D, srcs) {
  return { kind: 'scope_knowledge_due', demand: D, title: `${srcs.length} 份登记的用例研究关联知识还没读`,
    detail: srcs.map(x => clip(`${x.id}：${x.note}${x.vars?.length ? `（要填 ${x.vars.join('、')}）` : ''}`, 200)),
    note: ak(`scope ${D} --consult <知识> [--var 名=值]`) + '：输出落盘；读全文，用它找删段的入口和该补的用例，--chain 时 --know 记下用了哪条',
    read: `plan/${D}` };
}
export function planMissingCard(D) {
  return { kind: 'plan_draft', demand: D, title: `需求 ${D} 还没有评审单`,
    note: ak(`plan new ${D} --title "<一句话说清要验什么>" --platform ios|android|web`) + '，再逐条 plan add-case 填改动面',
    read: `plan/${D}` };
}
export function planDraftCard(D, plan, errs) {
  return { kind: 'plan_draft', demand: D, title: `评审单 v${plan.revision} 还有 ${errs.length} 处硬错`,
    detail: errs.slice(0, 5).map(e => clip(e, 200)),
    note: `照 detail 改完再 ${ak(`plan check ${D}`)}`, read: `plan/${D}` };
}
// delta / approvedN：评审单批过之后又改了（planDelta）—— 只问这次的变化，并说清已批过的照常在测，
// 否则 Owner 读到的是「整张单子等批准」，以为全部停着
export function planReturnedCard(D, plan) {
  return { kind: 'plan_draft', demand: D, title: `owner 退回了评审单 v${plan.revision}`, detail: [`他的意见：${clip(plan.returned.quote, 300)}`],
    note: `照意见改评审单（${ak(`plan add-case ${D} …`)} 等；改了会升版本），再请他批。意见里有要回答的问题，先回答他`, read: `plan/${D}` };
}
// fingerprint：评审单内容指纹（plan-gate planFingerprint）。批准前改了内容不升版本，key 里带上它，
// 旧页面上对着旧内容的答复按 key 就对不上、被拒；答复项另带一份，对接方不用拆 key 就能比
export function planApprovalCard(D, plan, delta = null, approvedN = 0, via = null, trig = null, fingerprint = '') {
  // 用例没增减时，Owner 要知道到底改了什么才批得了：取这一版的修订说明（plan add-case --why 写进 history 的那句）
  const last = (plan.history || []).at(-1);
  const why = last && last.revision === plan.revision ? String(last.change || '').replace(/^S[\w-]*:\s*/, '') : '';
  const change = delta && approvedN ? [delta.added.length && `新加 ${delta.added.length} 条用例（${delta.added.slice(0, 6).join('、')}${delta.added.length > 6 ? ' 等' : ''}）`,
    delta.removed.length && `摘掉 ${delta.removed.length} 条（${delta.removed.slice(0, 6).join('、')}）`].filter(Boolean).join('，') : '';
  return { kind: 'attention', subject: 'plan_approval', demand: D,
    title: approvedN ? `评审单 v${plan.revision} 有改动等批准（已批过的 ${approvedN} 条照常在测）` : `评审单 v${plan.revision} 自检通过，等批准`,
    ...(delta && approvedN ? { added: delta.added, removed: delta.removed } : {}),
    ...(via ? { via: { ui: via.ui, cli: via.cli.length }, detail: [`这次要批的断言：${via.ui} 条在界面上验（看读到结论那一刻的 app 截图）${via.cli.length ? `，${via.cli.length} 条用命令行验` : '，全部在界面上验'}`,
      ...via.cli.slice(0, 12).map(x => `${x.case} ${x.id} 用${({ log: '日志', diag: '诊断命令', debugger: '调试器', cli: '命令行' })[x.via] || x.via}验：${clip(x.why, 120)}`),
      ...(trig ? [`怎么触发：${trig.real} 条真实路径，${trig['mock-global']} 条只 mock 全局信号，${trig.injected} 条直接注入（只验了判定那一段），${trig.unknown} 条说不清`,
        ...trig.list.slice(0, 12).map(x => `${x.case} ${x.id} ${x.from === 'injected' ? '直接注入' : '说不清怎么触发'}${x.alt ? `；查到的真实测法：${clip(x.alt, 80)}` : ''}`)] : [])] } : {}),
    question: approvedN
      ? `需求 ${D}「${clip(plan.title, 60)}」的用例评审单改到了 v${plan.revision}：${change || (why ? `用例没变，改的是：${clip(why, 200)}` : '用例没变')}。已批过的 ${approvedN} 条照常在测，只有这次的改动等你看；同意的话回一句批准的话。`
      : `需求 ${D}「${clip(plan.title, 60)}」的用例评审单 v${plan.revision} 已经自检通过，请你看一下要测的范围，同意的话回一句批准的话。`,
    note: `把 ${ak(`plan review ${D}`)} 的评审稿交给用户；用户本人同意后先跑 on_reply 记下原话。你不能替他批`,
    on_reply: reply('plan_approve', `plan approve ${D} --by <他> --quote "<原话>" --json`),
    // 他不同意、要改：plan return 记下他的意见，执行者照着改
    on_reject: reply('plan_return', `plan return ${D} --by <他> --quote "<他的意见>" --json`),
    answer: [{ ...answerItem(`plan:${D}:v${plan.revision}:${fingerprint}`, `评审单 v${plan.revision} 同不同意？`, ['plan'], [
      { label: '批准', effect: '按这份评审单开测', args: ['approve', D] },
      { label: '退回', effect: '执行者照你写的意见改，再请你批', args: ['return', D], note: 'required' },
    ]), fingerprint }],
    read: `plan/${D}` };
}

/** 批准后改了判法 / 验的范围、还没记下的用例：执行者写清为什么改，工具按自动批准标准放行（不找 owner） */
export function caseEditDueCard(D, edits) {
  return { kind: 'case_edit_due', demand: D, cases: edits.map(x => x.case),
    title: `${edits.length} 条用例批准后改了判法或验的范围，还没记下（${edits.map(x => x.case).slice(0, 4).join('、')}）`,
    detail: edits.map(x => `${x.case}：${x.changes.filter(c => c.tier !== 'notify').map(c => c.what).join('；')}`).map(l => clip(l, 200)),
    note: `${ak(`plan recheck ${D} --case ${edits.map(x => x.case).join(',')} --why "<为什么改>"`)}：按自动批准标准记下，改了判法的断言旧结论作废、按新判法重测`,
    read: `plan/${D}` };
}

/** 用例评审时：不是真实触发的步骤（直接注入 / 说不清）。items = [{ case, node, op, from }] */
export function triggerConsultCard(D, items) {
  const cases = [...new Set(items.map(x => x.case))];
  return { kind: 'trigger_consult', demand: D, cases,
    title: `${items.length} 个步骤不是真实触发（直接注入或说不清），评审前要查清真实情况下怎么触发（${cases.slice(0, 4).join('、')}${cases.length > 4 ? ' 等' : ''}）`,
    detail: items.slice(0, 12).map(x => clip(`${x.case} ${x.node}「${x.op}」：${x.from === 'injected' ? '直接注入' : '说不清怎么触发'}`, 160)),
    steps: RESEARCH_REAL,
    note: `逐条用例 ${ak('consult <用例>')}：工具在被测代码里找手写字段在哪算出来、调试 / 工具代码和项目脚本里哪里碰到它们；`
      + `你顺着往上追到真实入口，写成测法建议交 owner 定（${ak('consult <用例> --node <节点> --propose --real … --evidence … --how … --catches … [--prep …]')}）。`
      + `其实是真实操作、只是没写清的：节点上写 input: { from: "real" }，或挂登记过 --input real 的 op_id。`
      + `追不到任何入口、也补不出来：这一步写 input.research = { tried, alt, verdict: "none" }，再登记 finding 交 owner 定要不要接受只验判定那一段的风险`,
    read: `plan/${D}` };
}
/** 写好了测法建议：改不改由执行者定（用例和测法的升级归执行者管，12-01 用户：「用例的生成和升级都是你在管理，应该你来决策」）。
 *  改得成就改；改不成、要接受「只验判定那一段」的风险，才登记 finding 问 owner */
export function proposalDueCard(D, ps) {
  return { kind: 'proposal_due', demand: D, proposals: ps.map(p => p.id), cases: [...new Set(ps.map(p => p.case))],
    title: `${ps.length} 份测法建议等你定改不改（${ps.slice(0, 6).map(p => p.id).join('、')}${ps.length > 6 ? ' 等' : ''}）`,
    detail: ps.slice(0, 12).map(p => clip(`${p.id} ${p.case} ${p.node}：${p.how}${p.prep ? `（先：${p.prep}）` : ''}；能多验到：${p.catches}`, 200)),
    note: `逐份定，不问 owner：改得成就 ${ak('consult decide <T> --adopt --why "<为什么改得成、要补什么>"')} 然后照建议改用例；`
      + `真实入口确实补不出来：这一步写 input.research = { tried, alt, verdict: "none" }，登记 finding 交 owner 定要不要接受只验判定那一段的风险（不改只认 owner 原话：consult decide <T> --reject --by <他> --quote …）`,
    read: `plan/${D}` };
}
/** 定了改，用例里那一步还不是真实触发：执行者照建议改 */
export function triggerAdoptedCard(D, ps) {
  return { kind: 'trigger_consult', demand: D, cases: [...new Set(ps.map(p => p.case))],
    title: `定了改成真实触发的 ${ps.length} 处，用例还没改（${ps.map(p => p.id).join('、')}）`,
    detail: ps.map(p => clip(`${p.id} ${p.case} ${p.node}：${p.how}${p.prep ? `（先：${p.prep}）` : ''}`, 160)),
    note: `照建议${ps.some(p => p.prep) ? '先补好入口，再' : ''}建成操作并标真实触发（${ak('ops set <op> --platform P --how … --input real')}），把那一步挂上这个 op_id，${ak(`plan recheck ${D} --why "<照哪条测法建议改的>"`)} 记下`,
    read: `plan/${D}` };
}

/** 等 owner 答的提问：一张汇总卡，不让执行者每轮重复列 */
export function asksCard(D, xs) {
  return { kind: 'attention', subject: 'asks', demand: D, asks: xs.map(x => x.id),
    title: `待 owner 答 ${xs.length} 条（${xs.map(x => x.id).join('、')}）`,
    question: xs.map(x => [`${x.id}：${x.question}`, `  来龙去脉：${clip(x.context, 200)}`, ...x.options.map((o, i) => `  ${i + 1}. ${o}`), `  推荐：${clip(x.recommend, 120)}`,
      ...(x.not_mine ? [`  （执行者越过了「${clip(x.overrode_text || x.overrode || '', 60)}」：${clip(x.not_mine, 100)}）`] : [])].join('\n')).join('\n\n'),
    note: '把 question 原样交给用户，一次交全部，别逐轮重复列。他答了哪条就先跑 on_reply 记下原话',
    on_reply: reply('ask_answer', `ask answer ${D} <Qn> --by <他> --quote "<原话>" [--option <序号>] --json`),
    answer: xs.map(x => answerItem(`Q:${x.id}`, x.question, ['ask', 'answer', D, x.id],
      (x.options || []).map((o, i) => ({ label: String(o), args: [`--option=${i + 1}`] })), { pick: 'optional', recommend: x.recommend ? clip(x.recommend, 200) : null, context: x.context ? clip(x.context, 400) : null })),
    read: `plan/${D}` };
}

const REVIEW_STATE = { missing: '没评', stale: '用例改过要重评', draft: '只有自评', low: '低于门槛' };
/** 用例评审没过：打包交盲审（新上下文的子 agent 只看评审包），照每项的 fix 改 */
export function caseReviewCard(D, items) {
  return { kind: 'case_review_due', demand: D, cases: items.map(x => x.case),
    title: `${items.length} 条用例评审没过（不过不能批准、不能跑）：${items.map(x => x.case).slice(0, 4).join('、')}`,
    detail: items.flatMap(x => [`${x.case}：${x.items.length} 项`, ...x.items.filter(i => i.state === 'low').slice(0, 4).map(i => `  ${i.pos || i.at} ${i.dim} ${i.score} 分：${clip(i.reason || '', 100)}${i.fix ? ` → ${clip(i.fix, 120)}` : ''}`),
      `  ${Object.entries(x.items.reduce((m, i) => (m[i.state] = (m[i.state] || 0) + 1, m), {})).map(([k, v]) => `${REVIEW_STATE[k] || k} ${v}`).join(' · ')}`]),
    note: `低于门槛的先照 fix 改；然后 ${ak(`assess --pack --plan ${D} --changed --json`)} 打包，交新上下文的子 agent 只看包评，结果写成 jsonl：${ak('assess --apply <文件> --by blind --json')}`,
    read: `plan/${D}` };
}
/** 跑过之后还是 2 分的项：照这次执行实际做的补到 3。actions = 那次执行实际跑过的动作（执行日志） */
export function caseRereviewCard(D, items) {
  return { kind: 'case_rereview_due', demand: D, cases: items.map(x => x.case),
    title: `${items.length} 条用例跑过了还有 2 分的项：照实际做的补到 3，或判不可执行`,
    detail: items.flatMap(x => [`${x.case}（${x.run}）：${x.items.map(i => `${i.pos || i.at} ${i.dim}`).join('、')}`,
      ...(x.actions.length ? ['  这次执行实际做了：', ...x.actions.slice(0, 10).map(a => `    ${clip(a, 140)}`)] : [])]),
    note: `${ak('clarify <用例> --json')} 看那次执行的事实，写回后重新打包盲审（assess --pack --changed）。做不了的整条：${ak('clarify <用例> --unexecutable --why "…" --fix "<要补什么才能跑>"')}（之后照 unexec_due 卡片自己定补齐 / 替代 / 移出）`,
    read: `plan/${D}` };
}

// ---- finding ----
export function findingCard(D, f) {
  return { kind: 'attention', subject: 'finding', demand: D, finding: f.id, title: `${f.id} 要你定：${clip(f.what, 60)}`,
    question: clip(f.decide || f.what, 300),
    ...(f.options?.length ? { options: f.options.map((o, i) => `${i + 1}. ${o.label} => ${o.effect}`) } : {}),
    ...(f.recommend ? { recommend: clip(f.recommend, 200) } : {}),
    // 漏存最常见的样子：用户在聊天里回了，执行者照着做了却没记。所以 note 把「先记再做」放在最前。
    note: `把 question 和 options 原样交给用户（也可以请他在看板上直接定）。他一回复，先跑 on_reply 记下原话再做别的`
      + `（一句话回了几条就 --finding F1,F2）；他说看不懂：${ak(`plan bounce ${D} --finding ${f.id} --by <他> --quote "<哪里看不懂>" --json`)}`,
    on_reply: reply('plan_decide', `plan decide ${D} --finding ${f.id} --by <他> --quote "<原话>" [--option <序号|recommend>] --json`),
    answer: [answerItem(`finding:${D}:${f.id}`, clip(f.decide || f.what, 300), ['plan', 'decide', D, `--finding=${f.id}`],
      [...(f.options || []).map((o, i) => ({ label: String(o.label), ...(o.effect ? { effect: String(o.effect) } : {}), args: [`--option=${i + 1}`] })),
        ...(f.recommend ? [{ label: '照推荐', effect: clip(f.recommend, 200), args: ['--option=recommend'] }] : [])],
      { pick: 'optional', recommend: f.recommend ? clip(f.recommend, 200) : null })],
    read: `finding/${D}/${f.id}` };
}
export function findingUnclearCard(D, f, problems) {
  return { kind: 'finding_unclear', demand: D, finding: f.id, title: `${f.id} 写得 owner 定不了：${clip(f.what, 60)}`,
    detail: problems.slice(0, 5),
    note: `补写原条（不另开）：${ak(`plan finding ${D} --finding ${f.id} …`)}；其实不用 owner 定的：${ak(`plan settle ${D} --finding ${f.id} --kind superseded|answered|executor --note "…"`)}`,
    read: `finding/${D}/${f.id}` };
}

/** 性质是用例 / 环境问题的 finding：不用 owner 定，执行者修掉后收口 */
export function findingOwnCard(D, f) {
  return { kind: 'finding_own', demand: D, finding: f.id, title: `${f.id} 是${f.kind === 'env' ? '环境' : '用例 / 工具'}问题，不用 owner 定：${clip(f.what, 60)}`,
    note: `修掉它（改用例、修工具、恢复环境），再收口：${ak(`plan settle ${D} --finding ${f.id} --kind executor --evidence <文件:行 或 运行> --note "怎么修的"`)}；某个选项意味着接受风险 / 改验收范围 / 动别人排期 / 改已定的决定 / 删改 owner 原话，才交给 owner：${ak(`plan finding ${D} --finding ${f.id} --owner-reason risk|scope|schedule|decided|quote`)}；其实是产品 / 设计 / 需求的问题：改性质 ${ak(`plan finding ${D} --finding ${f.id} --kind product_bug|design_gap|spec_unclear`)}`,
    read: `finding/${D}/${f.id}` };
}

// ---- 不可执行的用例 ----
/** 用例判了不可执行：怎么处理是执行者的事（用例的生成、升级、替代、退役都归执行者管），不问 owner。
 *  12-01 用户：「这个我做不了决策呀……用例的生成和升级都是你在管理，应该你来决策」。处理结果进需求页「批准与改动记录」，owner 看得到、可推翻 */
export function unexecDueCard(D, name, title, ux) {
  return { kind: 'unexec_due', demand: D, case: name, title: `用例 ${name} 跑不了，你来定怎么处理`,
    detail: [`「${clip(title, 40)}」跑不了的原因：${clip(ux.why, 200)}`, `要补：${clip(ux.fix || '（判不可执行时没写）', 160)}`],
    note: `三选一，写清为什么：补得齐 → 补齐后 ${ak(`clarify ${name} --executable --why "<补了什么>"`)}（先记下要补：${ak(`plan unexec ${D} --case ${name} --choice keep --why "…"`)}）；`
      + `已有别的用例验到同样的东西 → ${ak(`plan unexec ${D} --case ${name} --choice superseded --replaced-by <评审单里的那条> --why "…"`)}（这条退役，后面的需求不再复用）；`
      + `这次确实验不了 → ${ak(`plan unexec ${D} --case ${name} --choice drop --why "…"`)}（报告里列为没覆盖）。补得齐就补，别为了省事移出`,
    read: `plan/${D}` };
}
/** 定了保留：补齐前置，清掉不可执行再跑 */
export function unexecFixCard(D, name, ux, d) {
  return { kind: 'unexec_fix', demand: D, case: name, title: `${name} 定了保留：补齐后再跑`,
    detail: [`跑不了的原因：${clip(ux.why, 160)}`, `要补：${clip(ux.fix || '（判不可执行时没写）', 160)}`, `为什么保留：${clip(d.why_choice || d.quote || '', 120)}`],
    note: `补齐后 ${ak(`clarify ${name} --executable --why "<补了什么>"`)}，再照 run_needed 开运行；确实补不了，改判 ${ak(`plan unexec ${D} --case ${name} --choice drop|superseded --why "…"`)}`,
    read: `plan/${D}` };
}

// ---- owner 答过的事 ----
/** owner 定了 finding、答了提问：照答复做，做完记下做了什么（不记，等他答的执行者醒来看到空清单会当做完了） */
export function ownerAnsweredCard(D, items) {
  const ids = items.map(x => x.id).join(',');
  return { kind: 'owner_answered', demand: D, ids: items.map(x => x.id), title: `owner 答了 ${items.length} 件，照着做（${items.map(x => x.id).join('、')}）`,
    detail: items.map(x => clip(`${x.id}「${x.what}」→ ${x.option ? `选了「${x.option}」；` : ''}原话：${x.quote}`, 240)),
    note: `照 owner 的答复做（改用例、补测、改评审单、开运行……），做完记下做了什么：${ak(`plan follow ${D} --id ${ids} --note "<照答复做了什么>"`)}；答复的意思是什么都不用做，也照样记一句`,
    read: `plan/${D}` };
}

// ---- 阻塞项 ----
// 待提的先 --raise（缺解锁条件 / 复盘的 --raise 会拒，先 --set 补）；已提的等回答。
// 待提的不带 question：要交给用户的是 --raise 的输出（它按「要你定 / 我自己的」分好栏），两样都给会让执行者转述两遍。
// 已提的 question 是用户已经收到的那一条（--raise 每条就是「解锁条件 + 影响哪条」），好让他对上号。
export function blockerCard(D, b, ids = [b.id]) {
  const raised = !!b.reported;
  const many = ids.length > 1;
  return { kind: 'attention', subject: 'blocker', demand: D, run: b.run, expect: b.expect, blocker: b.id, blockers: ids,
    title: many ? `${b.case} 的 ${ids.length} 条阻塞（同一个问题）${raised ? '已提给用户，等答复' : '还没提给用户'}：${ids[0]}…${ids[ids.length - 1]}`
      : `${b.id} ${raised ? '已提给用户，等答复' : '卡住了，还没提给用户'}：${b.case}/${b.expect}`,
    ...(raised ? { question: clip(b.ask?.question || b.unlock || b.text || '卡住了', 300),
      ...(b.ask?.why ? { why: clip(b.ask.why, 300) } : {}),
      ...(b.ask?.not_mine ? { not_mine: clip(b.ask.not_mine, 200) } : {}),
      ...(b.ask?.options?.length ? { options: b.ask.options.map((o, i) => `${i + 1}. ${o.label} => ${o.effect}`) } : {}),
      ...(b.ask?.recommend ? { recommend: clip(b.ask.recommend, 200) } : {}) } : {}),
    note: raised
      ? '等用户答复；回了先跑 on_reply 记下原话'
      : `${ak(`blockers ${D} --raise`)}，把输出原样交给用户（没写解锁条件的先 ${ak(`blockers ${D} --set ${b.id} --unlock "…"`)}）`,
    // 还没提的先提，提了下一轮才是等回答的那张，on_reply 跟着它出
    ...(raised ? { on_reply: reply('blockers', `blockers ${D} --ack ${ids.join(',')} --answer "<原话>" --by <他> --json`),
      answer: [answerItem(`blocker:${D}:${ids.join(',')}`, clip(b.ask?.question || b.unlock || b.text || '卡住了', 300), ['blockers', D, `--ack=${ids.join(',')}`], null,
        { slots: [{ name: 'by', flag: '--by' }, { name: 'quote', flag: '--answer' }], recommend: b.ask?.recommend ? clip(b.ask.recommend, 200) : null })] } : {}),
    read: `blocker/${D}/${b.id}` };
}
// 要 owner 答的阻塞还没写成问题：执行者先补写（一组同一个解锁条件的一次写完）
export function blockerUnaskedCard(D, b, ids) {
  return { kind: 'blocker_unasked', demand: D, run: b.run, case: b.case, expect: b.expect, blocker: b.id, blockers: ids,
    title: `${b.case} 卡住了 ${ids.length} 条，还没写成 owner 能拍板的问题`, detail: [`解锁条件（给你看的）：${clip(b.unlock || b.text, 200)}`, ...blockerAskProblems(b).slice(0, 4),
      `问题写不出来、不知道该问 owner 哪块业务：${ak(`consult ${b.run} --expect ${b.expect}`)} 给出通识问题和一条现成的问题草稿`],
    note: ak(`blockers ${D} --set ${ids.join(',')} --ask "<问句？>" --why-you "<你为什么解决不了>" --option "做法 => 后果" --option "…" --recommend "<选哪个、为什么>"`),
    read: `blocker/${D}/${b.id}` };
}
export function blockerOwnCard(D, b) {
  return { kind: 'blocker_own', demand: D, run: b.run, expect: b.expect, blocker: b.id,
    title: `${b.id} 是你自己的能力缺口：${b.case}/${b.expect}`,
    note: `不知道输入从哪来、结果在哪看：先 ${ak(`consult ${b.run} --expect ${b.expect}`)}（通识问题 + 常见取证入口）。补上能力后 ${ak(`blockers ${D} --resolve ${b.id} --by-me "<做了什么、证据在哪>"`)}；补不了就 ${ak(`blockers ${D} --set ${b.id} --unlock "…" --review-note "…"`)} 后 ${ak(`blockers ${D} --raise`)}（只是告知进度，不用等回答）`,
    read: `blocker/${D}/${b.id}` };
}
// 断言后来有了结论，阻塞项却还挂着没提：报告会因它拒出，而它已经不用问人了
export function blockerStaleCard(D, b, status) {
  return { kind: 'blocker_own', demand: D, run: b.run, expect: b.expect, blocker: b.id,
    title: `${b.id} 对应的 ${b.expect} 后来记成了 ${status}，阻塞项还没关`,
    note: ak(`blockers ${D} --resolve ${b.id} --by-me "${b.expect} 后来记成 ${status}"`),
    read: `blocker/${D}/${b.id}` };
}
// 解锁条件 / 说明里已经引着 owner 的原话（「owner MM-DD：…」）却没记成答复：他已经答过了，再问就是重复问。
// 这是执行者的活：把那句原话用 --ack 记下并写清出处，别再出成「等你」
export function blockerQuotedAnswerCard(D, b, ids, quote) {
  return { kind: 'blocker_own', demand: D, run: b.run, expect: b.expect, blocker: b.id, blockers: ids,
    title: `${ids.length > 1 ? `${ids[0]}…${ids[ids.length - 1]}（${ids.length} 条）` : b.id} 的说明里已有 owner 原话，却没记成答复`,
    detail: { quoted: quote },
    note: `owner 已经答过（${quote}），别再问他：${ak(`blockers ${D} --ack ${ids.join(',')} --answer "<他的原话，逐字>" --by "<他>" --source "<哪天、在哪说的>"`)}`,
    read: `blocker/${D}/${b.id}` };
}
export function blockerBackfillCard(D, run, ids) {
  return { kind: 'blocker_own', demand: D, run, title: `运行 ${run} 有 ${ids.length} 条 blocked 没进阻塞台账：${ids.slice(0, 8).join(' ')}`,
    note: `${ak(`blockers ${D} --backfill ${run}`)}，逐条补解锁条件后 ${ak(`blockers ${D} --raise`)}`, read: `run/${run}` };
}

// ---- 轮次 ----
export function roundStaleCard(D, last, moved) {
  return { kind: 'round_stale', demand: D, round: last?.id || null, title: `被测代码相对 ${last?.id || '当前轮'} 变了`,
    detail: moved.slice(0, 5),
    note: `看改了哪些文件，逐条决定继承或重置：${ak(`round new ${D} --assess "<评估结论>" [--reset case::E] [--reset-why "…"] | [--inherit-all]`)}` };
}

// ---- 运行 ----
// left：还没测上的断言（next.mjs untested）；ran：这条用例跑过 —— 那些断言的旧结论被轮次重置了，要开新运行
export function runNeededCard(D, name, exists, surface, left = [], ran = false, envBatch = null) {
  const reset = left.filter(e => e.source === 'reset'), never = left.filter(e => e.source !== 'reset');
  const why = [...new Set(reset.map(e => `${e.round}：${e.why || '未写原因'}`))];
  const batchLine = envBatch
    ? `环境批次 ${envBatch.id}/${envBatch.total_batches}（${envBatch.label}，同批 ${envBatch.size} 条${envBatch.switch_diff?.length ? `；切自当前环境：${envBatch.switch_diff.slice(0, 3).join('、')}` : '；与当前环境一致'}；可用 acceptkit batch ${D} --open ${envBatch.id} 批量开跑）`
    : null;
  const detail = [
    ...(never.length ? [`从没测过：${never.map(e => e.id).join(' ')}`] : []),
    ...(reset.length ? [`轮次重置了旧结论：${reset.map(e => e.id).join(' ')}（${why.join('；')}）`] : []),
    ...(batchLine ? [batchLine] : []),
  ];
  return { kind: 'run_needed', demand: D, case: name,
    title: ran ? `用例 ${name} 有 ${left.length} 条断言没测上，要开新运行` : `用例 ${name} 还没开跑${left.length ? `（${left.length} 条断言）` : ''}`,
    ...(left.length ? { expects: left.map(e => e.id) } : {}),
    ...(detail.length ? { detail } : {}),
    ...(envBatch ? { env_batch: envBatch } : {}),
    note: exists ? ak(`run ${name} --demand ${D}`)
      : `用例文件还不存在：${ak(`new ${name} --demand ${D} --surface ${surface || '<S>'} --platform …`)}，写好后 ${ak(`run ${name} --demand ${D}`)}`,
    read: `case/${name}` };
}
// 评审单没批，这些用例开不了跑：并进批准 / 草稿卡片，问的人才知道批了能接着测什么
export function heldByPlan(card, held) {
  const n = held.reduce((s, c) => s + (c.expects?.length || 0), 0);
  const line = `批了才能接着测：${held.length} 条用例${n ? `、${n} 条断言` : ''}（${held.map(c => c.case).slice(0, 6).join('、')}${held.length > 6 ? ' 等' : ''}）`;
  return { held: held.map(c => ({ case: c.case, expects: c.expects || [], detail: c.detail || [] })),
    detail: [...(card.detail || []), line],
    ...(card.question ? { question: `${card.question}${line}。` } : {}) };
}
// 挂起类卡片：执行者现在没事可做，也不是要问人的事（等 owner 回答、等设备空出来）。停钩子放行、wait 接着等、连接器不算停滞
export const WAITING_KINDS = new Set(['attention', 'device_wait']);
export const doableCards = cards => cards.filter(c => !WAITING_KINDS.has(c.kind));
// 设备都被别的 run 占着：这个运行挂起，不问人。acceptkit wait 和连接器会接着 device acquire，占上了就继续
export function deviceWaitCard(run, waiting, how = null) {
  return { kind: 'device_wait', run, waiting, title: `运行 ${run} 在等设备空出来（${waiting.join('、')}）`,
    ...(how ? { detail: [clip(how, 300)] } : {}),
    note: `不用做别的，也不问人：起 acceptkit wait <需求> --json（放后台），设备一空它会替这个运行占上并返回，你接着测`,
    read: `run/${run}` };
}
// how：上一次 acquire 选中了可启动的机器却没能起来时，说明怎么手动启动
export function deviceNeededCard(run, how = null) {
  return { kind: 'device_needed', run, title: `运行 ${run} 还没有设备`,
    ...(how ? { detail: [clip(how, 300)] } : {}),
    note: `${ak(`device acquire --run ${run}`)}：工具按复用 → 启动的顺序选一台并占上`,
    read: `run/${run}` };
}
// device acquire 选中并占上之后的设备卡片：代码看得出的都写上，看不出的（账号、页面能不能测）留给执行者核对
export function deviceCard(run, d) {
  const app = d.app || {};
  const appLine = !d.app_id ? '被测 app：没登记宿主包名，读不到'
    : `被测 app ${d.app_id}：${d.running ? `在跑（${d.running}）` : '没在跑'}${app.version ? ` · 版本 ${app.version}` : ' · 版本读不到'}`;
  return { kind: 'device', run, device: d.key, title: `运行 ${run} 已占上 ${d.key}${d.name ? ` ${d.name}` : ''}（${d.how}）`,
    detail: [
      `身份 ${d.key} · 地址 ${d.address || '（没连上）'} · ${d.platform}${d.host ? ` · 宿主 ${d.host}` : ''}`,
      d.profile && Object.keys(d.profile).length ? `能力 ${Object.entries(d.profile).map(([k, v]) => `${k}=${v}`).join(' · ')}` : '能力：没声明也没读到',
      appLine,
      ...(d.warnings || []),
    ],
    note: `核对代码看不出的：登录的账号对不对、页面能不能测。不对：${ak(`device reject ${d.key} --run ${run} --why "<哪里不对>"`)}，工具会换下一台`,
    read: `run/${run}` };
}
// 现有设备都不能用：要人加一台（白名单只能人改），不占任何设备
export function deviceAttentionCard(run, question, detail = []) {
  return { kind: 'attention', subject: 'device', run, title: `运行 ${run} 没有能用的设备`,
    question: clip(question, 600), detail: detail.slice(0, 8).map(x => clip(x, 200)),
    note: '把 question 原样交给用户；他放行了哪台，先照 on_reply 写进白名单（note 里写谁允许的、原话），再重选',
    on_reply: reply('device_acquire', `config add gate.allow <设备> --kind device --note "<谁允许的：原话>" && acceptkit device acquire --run ${run} --json`),
    read: `run/${run}` };
}
export function stepTodoCard(run, node, web) {
  return { kind: 'step_todo', run, node: node.nodeId, title: `${node.nodeId} 还没有过程截图：${clip(node.op, 60)}`,
    note: `做这一步，再 ${ak(`shot ${run} ${web ? '--web ' : ''}--step ${node.nodeId}`)}${(node.shows || []).length ? `（画面上应该出现：${node.shows.join('、')}）` : ''}`
      + `；需要经验：${ak(`context ${run} --node ${node.nodeId}`)}`,
    read: `run/${run}/step/${node.nodeId}` };
}
export function replayDueCard(run, cache) {
  return { kind: 'replay_due', run, title: `先回放执行缓存（上次跑通的 ${cache.steps.length} 步，来自 ${cache.from_run}）`,
    note: `${ak(`replay ${run}`)}：照缓存放一遍，机判的断言工具判；跟上次差别大会自己作废缓存、把回放判出的结论退回待测，再照 next 正常做` };
}
export function expectTodoCard(run, e, answer = null) {
  return { kind: 'expect_todo', run, expect: e.id, assert: clip(e.assert || e.title, 160),
    title: `${e.id} 还没有结论${answer ? '（阻塞项用户已答复）' : ''}`,
    ...(answer ? { detail: [`用户答复：${clip(answer, 200)}`] } : {}),
    note: e.observe ? ak(`observe ${run} --expect ${e.id}`)
      : `这条没有观测规格，只能手记：${ak(`record ${run} --expect ${e.id} --status pass|fail|blocked --evidence <证据> --quote "<证据原文片段>"`)}`,
    read: `run/${run}/${e.id}` };
}
/** 前提与环境没核完：逐条在设备上读回、留证据（core/pre-check.mjs）。这几条断言等核完再判 */
export function preDueCard(run, due, held = [], contam = []) {
  const contamLines = contam.length ? [`⚠️ 检测到设备跨会话/跨运行改动：${contam.slice(0, 3).join('；')}`] : [];
  const hasAuto = due.some(d => d.kind === 'override' || d.kind === 'pin' || d.kind === 'base' || d.kind === 'cfg');
  return { kind: 'pre_due', run, items: due.map(d => d.key), title: `先核前提与环境：${due.length} 项还没在设备上确认${held.length ? `（${held.join('、')} 等核完再判）` : ''}`,
    detail: [
      ...contamLines,
      ...due.slice(0, 12).map(d => clip(`${d.key} ${d.text} —— ${d.how}${d.why === 'failed' ? `；上次核：不成立（${d.actual || ''}）` : d.why === 'stale' ? (d.contaminated_by ? '；设备被外部改动过，已失效' : '；上次核过，已失效') : ''}`, 220)),
    ],
    note: (hasAuto ? `批量核：${ak(`pre ${run} --evidence <综合诊断文件> --all`)} 或 ${ak(`pre ${run} --check`)}；` : '')
      + `逐项核：${ak(`pre ${run} --item <序号> | --pin <名> | --base <id> | --cfg <集:项> | --override <路径> --evidence <文件> [--quote "<读到的原文>"]`)}；`
      + `不成立就先把环境弄对，弄不对：${ak(`pre ${run} --item <序号> --fail --actual "<实际是什么>"`)}，断言记 blocked。用户答复了阻塞项不等于前提成立`,
    read: `run/${run}` };
}
export function rejectedCard(run, it) {
  const scope = it.scope;
  return { kind: 'rejected', run, ...(scope.startsWith('step:') ? { node: scope.slice(5) } : { expect: scope }), evidence: it.ev,
    title: `盲审驳回 ${scope} 的 ${it.ev}（${it.rv.state}）`,
    detail: [clip(it.rv.note, 300)].filter(Boolean),
    note: `照驳回理由补证据（证据内容变了会自动回到待审），再重新判；证据确实没错而是上下文变了：${ak(`reviewq --reopen "${it.key}" --run ${run} --why "…"`)}`,
    read: scope.startsWith('step:') ? `run/${run}/step/${scope.slice(5)}` : `run/${run}/${scope}` };
}
export function reviewDueCard(run, items) {
  return { kind: 'review_due', run, count: items.length, title: `${items.length} 份证据还没盲审`,
    detail: items.slice(0, 5).map(i => i.key),
    note: `${ak(`reviewq --pack --run ${run}`)}，交给新上下文的子 agent 只看包下结论，结论原样 ${ak(`reviewq --apply <verdicts.jsonl> --by blind`)}`,
    read: `run/${run}` };
}
export function runMisfiledCard(D, run, name, origin) {
  return { kind: 'run_misfiled', demand: D, run, case: name, title: `运行 ${run} 挂错了需求：用例 ${name} 不在 ${D} 的评审单里`,
    detail: [`用例出处是 ${origin || '（没写）'}；这个运行的结论、阻塞都不算 ${D} 的活，${D} 下也开不了它的新运行`,
      `改挂到出处需求（原台账上没解决的阻塞会跟过去）；真要算进 ${D}，请 owner 把用例加进 ${D} 的评审单`],
    note: ak(`refile ${run} --demand ${origin || '<出处需求>'} --why "<为什么挂错了>"`), read: `run/${run}` };
}
// ── 冒烟闸（core/smoke.mjs）──
export function deviceChangedCard(run, key, drift) {
  return { kind: 'device_changed', run, title: `运行 ${run} 占着的 ${key} ${drift.kind === 'gone' ? '停了' : '重启过'}：先核对再往下做`,
    detail: [drift.why, '核对之前，acceptkit 动这台设备的命令（observe / shot / adb）都会拒收；核对时发现重启过，那之后记的结论退回待测'],
    note: drift.kind === 'gone' ? ak(`device acquire --run ${run}`) + ` 重新起同一台，再 ${ak(`device verify --run ${run}`)}` : ak(`device verify --run ${run}`), read: `run/${run}` };
}
export function smokeNeededCard(D, p, round) {
  return { kind: 'smoke_needed', demand: D, platform: p, title: `${round ? `${round} ` : '这一轮'}的包还没冒烟（${p}）：先冒烟，过了才开跑用例`,
    detail: ['冒烟项是项目声明的几条「包能不能跑」的读数；包没跑通时跑用例，结论全是噪音，后面还要重置重跑'],
    note: ak(`smoke ${D} --platform ${p}`) };
}
export function smokeEnvCard(run, p) {
  return { kind: 'smoke_env', run, platform: p, title: `冒烟运行 ${run} 还没查环境`,
    detail: ['查：设备上的包是不是这一轮的被测包、有没有别人留下的覆盖配置、有没有没走 acceptkit 的装包、宿主机 swap 和负载。原始读数落进运行的证据'],
    note: ak(`smoke env ${run}${p === 'android' ? ' --apk <本地被测包>' : ''}`), read: `run/${run}` };
}
export function smokeFailedCard(D, p, st) {
  const env = st.env.bad.map(c => `环境：${c.title}${c.why ? ` —— ${c.why}` : ''}`);
  const items = st.failed.map(f => `${f.id} ${f.assert || ''}：${f.status}${f.actual ? ` —— ${f.actual}` : ''}`);
  return { kind: 'smoke_failed', demand: D, platform: p, run: st.run, title: `这一轮的包冒烟没过（${p}，运行 ${st.run}）：${[...st.failed.map(f => f.id), ...st.env.bad.map(c => c.id)].join(' ')}`,
    detail: [...items, ...env,
      st.failed.length ? '包的问题：记 finding 告诉 owner（附冒烟读数），修好出新包后开新一轮（被测代码一变 next 会出 round_stale），再冒烟' : '',
      env.length ? `环境的问题：处理掉后重查 ${ak(`smoke env ${st.run}`)}；查不清是谁动的设备，先问用户` : ''].filter(Boolean),
    note: st.failed.length ? ak(`plan finding ${D} --what "<冒烟哪项没过、读数>" --kind … --impact … --why …`) + ` · 新包开新一轮后 ${ak(`smoke ${D} --platform ${p}`)}` : ak(`smoke env ${st.run}`),
    read: `run/${st.run}` };
}
export function shotMissingCard(D, run, name, ids) {
  return { kind: 'shot_missing', demand: D, run, case: name, expects: ids, title: `${name} 的 ${ids.length} 条结论（${ids.join(' ')}）没有一张 app 画面佐证（运行 ${run}）`,
    detail: ['端上验收要有工具截的 app 画面，证明真在 app 上跑过、停在哪一页；这个运行一张都没有，而这几条结论现在还出自它',
      '事后补截的图证明不了当时：开新运行重测这几条，每一步 shot --step 截过程图，断言照旧 observe / record。这不是阻塞，不用登记 blocked'],
    note: ak(`run ${name} --demand ${D}`), read: `run/${run}` };
}
/** 记了结论、证据不全：与报告缺口、看板「证据不全」同一份判据（evidence-gate assertionGaps） */
export function evidenceGapCard(run, ids, gaps, nonUi = {}) {
  const of = k => ids.filter(id => gaps[id].includes(k));
  const shot = of('no_ui_shot').filter(id => !nonUi[id]), reroute = of('no_ui_shot').filter(id => nonUi[id]);
  const none = of('no_evidence'), file = of('not_tool_collected'), wide = of('claims_uncovered');
  return { kind: 'evidence_gap', run, expect: ids[0], title: `运行 ${run} 有 ${ids.length} 条记了结论、证据不全（${ids.join(' ')}）：缺证据，重试补齐`,
    detail: [
      ...(shot.length ? [`${shot.join(' ')} 是界面上的断言，缺读到结论那一刻的 app 截图：先把画面清干净（登录页、弹窗、Loading 关掉），重跑 observe，它会进到能看到结论的页面、读到判据的同一刻截图`] : []),
      ...reroute.map(id => `${id} 是界面上的断言，可它的读法 ${nonUi[id].op} 走的是 ${nonUi[id].exec} 通道，不截图 —— 重跑也补不上。给它登记一个在 app 页面上读值的配方（ops set，写清进哪一页、读画面上哪几个字；app 自带的调试页也算），把用例的 observe.op 换过去再 observe`),
      ...(file.length ? [`${file.join(' ')} 声明了命令行验证，证据却是你交来的文件：把采集命令（日志命令、调试器脚本）登记成操作库配方（ops set … --platform P --how …），由 observe 亲自去跑`] : []),
      ...(none.length ? [`${none.join(' ')} 一份证据都没有：重跑 observe`] : []),
      ...(wide.length ? [`${wide.join(' ')} 的断言说了弹窗 / 拦截 / 上报这类效果，观测只读到了更浅的一层（例：判定里的动作名），也没经盲审逐条核过：三选一 —— 收窄断言，只说观测读到的那一层（改了断言原文：plan recheck 写理由，旧结论作废重测）；或补一条读那一层的观测（ops set <op> --observes ui|network|report …，只加观测直接通过）；这个词在断言里讲的是某个部件（「上报环里的记录」）不是效果，在断言上写 claims_off: [{ word, why }]（要 owner 认）。项目里还没有读这一层的操作时，别卡着等人：${RESEARCH_STEPS.map((x, i) => `${'①②③④'[i]} ${x}`).join(' ')}。只是补盲审：${ak('reviewq --pack')}，审核人逐条写出每条主张在证据哪里`] : []),
      `不知道去哪看、找不到能看到结论的入口：${ak(`consult ${run} --expect ${ids[0]}`)} 按判据面给出常见取证入口和要问清的业务问题，先照着查，查不到再拿它的问题草稿问人`,
      '缺证据不是验不了：不要改记 blocked。截图 / 采集本身失败是取证手段的问题，记 apparatus 再重试；同一条连续 3 次还补不上，才 blockers --raise 问用户',
      ...(shot.length || reroute.length ? ['界面上确实看不到（找过 app 自带的调试页也没有）：改用例，给它写 via 和 why_not_ui，下一版评审单会让用户过目'] : [])],
    note: ak(`observe ${run} --expect ${ids[0]}`), read: `run/${run}/${ids[0]}` };
}
export function reportDueCard(run) {
  return { kind: 'report_due', run, title: `运行 ${run} 的断言都有结论、证据都审过`, note: ak(`report ${run}`), read: `run/${run}` };
}
export function observeUpgradeCard(D, run, caseName, ids) {
  return { kind: 'observe_upgrade_due', demand: D, run, case: caseName, expects: ids,
    title: `${caseName} 有 ${ids.length} 条断言本轮手记通过、待升级机判（${ids.join(' ')}）`,
    detail: [
      '这几条记 pass 时标了 --why-manual no_recipe_yet（暂时没写 observe 配方）；不阻塞出报告，但下轮回归还会重复手记',
      `按刚才走通的取证办法沉淀成配方：${ak('ops set <op> --platform <P> --how …')}，写进用例 ${caseName} 的 observe，再 ${ak(`plan recheck ${D} --case ${caseName} --why "手记升级为 observe 机判"`)}`,
      `如果确认客观无法机判：${ak(`record ${run} --expect ${ids[0]} --status pass --why-manual inherently_manual`)}`,
    ],
    note: ak(`clarify ${caseName} --json`), read: `case/${caseName}` };
}
export function stalledCard(run, hours) {
  return { kind: 'stalled', run, title: `运行 ${run} 已经 ${hours} 小时没有动静，还有没做完的`,
    note: `先查实际状态（${ak(`device status`)}、看最后一张截图），别重复已经做过的外部动作；确实放弃就 record blocked 写清原因`,
    read: `run/${run}` };
}

// ---- 命令返回的状态卡片：note 说下一步，核对它是不是你预期的状态 ----
// reviews：{证据: {state, note}}，只放这条（或这个节点）的证据
const reviewDetail = reviews => Object.entries(reviews).filter(([, v]) => v.state !== 'ok' && v.state !== 'pending')
  .map(([ev, v]) => clip(`${ev} 被驳回（${v.state}）：${v.note || ''}`, 300));
const reviewNote = (run, reviews) => {
  const states = Object.values(reviews).map(v => v.state);
  if (states.some(s => s !== 'ok' && s !== 'pending')) return '盲审驳回了：照 detail 的理由补证据，再重新判';
  if (states.includes('pending')) return `${states.filter(s => s === 'pending').length} 份证据待盲审：${ak(`reviewq --pack --run ${run}`)}`;
  return null;
};
export function expectCard(run, e, res = {}, reviews = {}, D = null) {
  const status = res.status || 'todo';
  const back = D ? `回到 ${ak(`next ${D} --json`)}` : '回到 next';
  const note = status === 'todo' ? expectTodoCard(run, e).note
    : reviewNote(run, reviews) || (status === 'blocked' ? `阻塞已登记：${D ? ak(`blockers ${D} --raise`) : 'blockers --raise'}，把输出原样交给用户` : `这条有结论了：${back}`);
  return { kind: 'expect', run, expect: e.id, status, assert: clip(e.assert || e.title, 160),
    title: `${e.id} = ${status}`,
    ...(res.actual ? { actual: clip(res.actual, 300) } : {}),
    evidence: res.evidence || [], reviews: Object.fromEntries(Object.entries(reviews).map(([k, v]) => [k, v.state])),
    ...(res.blocked_kind ? { blocked_kind: res.blocked_kind } : {}), ...(res.finding ? { finding: res.finding } : {}),
    ...(reviewDetail(reviews).length ? { detail: reviewDetail(reviews) } : {}),
    note, read: `run/${run}/${e.id}` };
}
export function stepCard(run, node, step = {}, reviews = {}, shot = null) {
  const ev = step.evidence || [];
  return { kind: 'step', run, node: node.nodeId, title: `${node.nodeId} 过程证据×${ev.length}：${clip(node.op, 60)}`,
    evidence: ev, reviews: Object.fromEntries(Object.entries(reviews).map(([k, v]) => [k, v.state])),
    ...(step.note ? { step_note: clip(step.note, 200) } : {}),
    ...(shot ? { shot } : {}),
    ...(reviewDetail(reviews).length ? { detail: reviewDetail(reviews) } : {}),
    note: !ev.length ? `还没有证据：做这一步，再 ${ak(`shot ${run} --step ${node.nodeId}`)}`
      : reviewNote(run, reviews) || '这一步有证据了：做下一步',
    read: `run/${run}/step/${node.nodeId}` };
}
// 截图的事中检测（blank / similar_to / shows_missing）只提示时也写进卡片：执行者要看图核对
export function shotSummary(meta) {
  const ch = meta.checks || {};
  return { file: meta.file, at: meta.at, page_title: meta.page_title_on_screen || null, checks: ch,
    ...(meta.allow_obscured_reason ? { allow_obscured: meta.allow_obscured_reason } : {}) };
}
export function shotCard(run, meta) {
  return { kind: 'shot', run, title: `截了 ${meta.file}`, shot: shotSummary(meta),
    note: `打开图看一眼是不是要证明的那一页；挂到步骤：${ak(`record ${run} --step <nN> --evidence ${meta.file}`)}`,
    read: `run/${run}/file/${meta.file}.json` };
}
export function findingStateCard(D, f, problems = []) {
  const status = f.decided_by ? 'decided' : f.settled ? 'settled' : problems.length ? 'unclear' : 'pending';
  const note = {
    decided: `Owner 已定（${f.decided_by}）：照决定做，回到 ${ak(`next ${D} --json`)}`,
    settled: `执行者已收口（${f.settled?.kind || ''}）：Owner 可推翻`,
    unclear: `照 detail 补写原条：${ak(`plan finding ${D} --finding ${f.id} …`)}`,
    pending: `等 Owner 拍板：next 会出 attention 卡片，把 question 原样交给用户`,
  }[status];
  return { kind: 'finding', demand: D, finding: f.id, status, nature: f.kind || null,
    title: `${f.id}（${status}）：${clip(f.what, 60)}`,
    ...(f.decide ? { question: clip(f.decide, 300) } : {}),
    ...(f.decision ? { decision: clip(f.decision, 300) } : {}),
    ...(f.decision_option ? { chosen: f.decision_option.label ? `${f.decision_option.index}. ${f.decision_option.label} => ${f.decision_option.effect}` : `推荐：${clip(f.decision_option.recommend, 200)}` } : {}),
    ...(problems.length ? { detail: problems.slice(0, 5) } : {}),
    note, read: `finding/${D}/${f.id}` };
}
export function planStateCard(D, plan) {
  return { kind: 'plan', demand: D, revision: plan.revision, approved: !!plan.approved_at,
    title: `评审单 v${plan.revision}${plan.approved_at ? `已批准（${plan.approved_by}）` : '未批准'}`,
    ...(plan.approved_quote ? { quote: clip(plan.approved_quote, 300) } : {}),
    note: plan.approved_at ? `回到 ${ak(`next ${D} --json`)}` : '等用户本人批准', read: `plan/${D}` };
}
export function blockerStateCard(D, b) {
  const status = b.resolved ? 'resolved' : b.answer ? 'answered' : b.reported ? 'raised' : 'unraised';
  const note = {
    resolved: `已解掉（${clip(b.resolved_how, 80)}）`,
    answered: `用户答复了：照答复处理 ${b.expect}，回到 ${ak(`next ${D} --json`)}`,
    raised: `等用户答复；回了之后 ${ak(`blockers ${D} --ack ${b.id} --answer "<他怎么说的>" --by "<他>"`)}`,
    unraised: b.unlock ? `${ak(`blockers ${D} --raise`)}，把 message 原样交给用户` : `先写解锁条件：${ak(`blockers ${D} --set ${b.id} --unlock "…"`)}`,
  }[status];
  return { kind: 'blocker', demand: D, blocker: b.id, status, run: b.run, case: b.case, expect: b.expect, blocked_kind: b.kind,
    title: `${b.id}（${status}）：${b.case}/${b.expect}`,
    ...(b.unlock ? { unlock: clip(b.unlock, 300) } : {}), ...(b.answer ? { answer: clip(b.answer, 300) } : {}),
    note, read: `blocker/${D}/${b.id}` };
}
export function reportCard(run, rep) {
  return { kind: 'report', run, verdict: rep.verdict, tally: rep.tally, title: `运行 ${run} 的报告：${rep.verdict}`,
    files: { md: rep.md, json: rep.json }, url: rep.url || null,
    ...(rep.gaps ? { detail: [`证据缺口 ${rep.gaps} 处：见报告`] } : {}),
    note: rep.url ? `把报告地址交给用户：${rep.url}` : `报告地址没取到：${ak(`link ${run}`)}`,
    read: `run/${run}/file/run.md` };
}
export function reviewPackCard(p) {
  return { kind: 'review_pack', count: p.packets.length, title: `盲审包 ${p.packets.length} 份（新写 ${p.made} · 命中缓存 ${p.cached}）`,
    index: p.index, packets: p.packets.slice(0, 20), ...(p.packets.length > 20 ? { more: p.packets.length - 20 } : {}),
    note: `把包交给新上下文的子 agent，只看包下结论；结论每行 {"run","key","verdict","note"} 写进 jsonl，原样 ${ak('reviewq --apply <文件> --by blind')}` };
}

export function handoverDueCard(D, oldD, cases, { autoPeer = false } = {}) {
  const zeroHint = !cases.length
    ? `${ak(`demand handover ${oldD} --for ${D} --finish --why "旧需求无剩余未承接用例，自动收口归档"`)}`
    : `${ak(`demand handover ${oldD} --for ${D} --case ${cases[0]} --action carried|retired|dropped [--target <新用例>] --why "<理由>"`)}`;
  return {
    kind: 'handover_due',
    demand: D,
    from: oldD,
    cases,
    title: autoPeer
      ? (cases.length
        ? `同 worktree 还有未收口的旧需求 ${oldD}（${cases.length} 条用例待对账：${cases.slice(0, 4).join('、')}${cases.length > 4 ? ' 等' : ''}）`
        : `同 worktree 的旧需求 ${oldD} 已无未承接用例，收口归档`)
      : `接替 ${oldD} 还有 ${cases.length} 条旧用例未交代去向（${cases.slice(0, 4).join('、')}${cases.length > 4 ? ' 等' : ''}）`,
    detail: cases.length
      ? [
          ...cases.map(c => `${c} → 选一项：carried（已被 ${D} 哪条用例承接）/ retired（过时退役）/ dropped（明确不再验，仅此项需问 owner）`),
          '全部落账且无未批准的 dropped 时，工具会自动把旧需求收口为「已由本需求接替」，全程无需打扰 owner',
        ]
      : ['执行完成即可自动把旧需求归档为 superseded，无需打扰 owner'],
    note: zeroHint,
    read: `plan/${oldD}`,
  };
}

export function handoverDropAttentionCard(D, oldD, drops) {
  const names = drops.map(d => d.case);
  const answer = drops.map(d => answerItem(
    `handover_drop:${oldD}:${d.case}`,
    `旧需求 ${oldD} 的用例「${d.case}」在 ${D} 中未承接，是否同意放弃？`,
    ['demand', 'handover', oldD, '--for', D, '--case', d.case],
    [
      { label: '同意放弃（缩范围并归档旧用例）', effect: '确认不再测这条旧用例；所有旧用例确认完后自动归档旧需求', args: ['--confirm-drop'] },
      { label: '不能放弃（退回执行者补进当前需求）', effect: '撤回放弃，执行者把对应验证补进当前需求或重新对账', args: ['--reject-drop'] },
    ],
    { pick: 'required', context: `来自同 worktree 旧需求 ${oldD} 的覆盖对账。差异依据：${d.why || '未填理由'}` },
  ));
  return {
    kind: 'attention',
    subject: 'handover_drop',
    demand: D,
    from: oldD,
    cases: names,
    title: `旧需求 ${oldD} 有 ${drops.length} 条用例在本需求未承接（${names.slice(0, 3).join('、')}${names.length > 3 ? ' 等' : ''}），请确认是否放弃`,
    question: drops.map(d => `· ${oldD}/${d.case}：执行者建议放弃（${d.why}）—— 同意放弃，还是补进 ${D}？`).join('\n'),
    note: `把差异交给 owner 拍板；同意后工具自动收口 ${oldD}`,
    on_reply: reply('demand_handover', `demand handover ${oldD} --for ${D} --case ${drops[0].case} --confirm-drop --by "<owner>" --quote "<原话>"`),
    answer,
  };
}

/** 文本模式：编号清单。空清单的那句话是循环的停止条件（docs/002-protocol.md 第二节）。 */
export function formatCards(D, cards) {
  if (!cards.length) return `需求 ${D}：这个需求没有剩下的事，报告都出完了：acceptkit link ${D} 把报告地址给用户`;
  const onlyAsk = cards.every(c => WAITING_KINDS.has(c.kind));
  const L = [`需求 ${D} 还剩 ${cards.length} 件事（从上往下做；attention 要原样问用户${onlyAsk ? '，现在只剩这些：问完停下等回答' : '，与它无关的照常做'}）：`];
  cards.forEach((c, i) => {
    L.push(`${String(i + 1).padStart(3)}. [${c.kind}] ${c.title}`);
    if (c.question) L.push(`       问用户：${c.question}`);
    if (c.assert) L.push(`       断言：${c.assert}`);
    for (const d of c.detail || []) L.push(`       · ${d}`);
    L.push(`       → ${c.note}`);
    if (c.on_reply) L.push(`       用户回了：${c.on_reply.argv}`);
  });
  return L.join('\n');
}
