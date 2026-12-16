// 性质目录：按功能的样子，列出「这类功能要钉到哪些性质、拿什么输入去碰、预期值从哪来」。
//
// 为什么要有：AI 写用例时，断言常常停在「有内容 / 能提交 / 点了有反应」，坏了也照样通过；
// 或者判据写到了值，值却是从被测页面上抄来的（页面错了，预期跟着错）。
// 这里给的是通用的测法（与业务无关）：认出需求里出现了哪类功能，就知道该去碰哪些边界、预期该向谁要。
//
// 数据从哪来：
//   一、公开评测 WebTestBench 的标准检查清单（arXiv 2603.25226，Apache-2.0）。只用了没拿来跑分的 90 个应用
//       （跑分抽的 10 个留作盲测），809 条约束 / 交互 / 内容类检查逐条归了类。下面每类的 n、bugs 就是这份数：
//       n = 这类检查有几条，bugs = 其中被测应用真的做错了几条。bugs / n 高的类，AI 生成的应用最常在这里出错，先测。
//   二、经典测试设计方法：等价类 / 边界值、判定表、状态迁移（ISTQB），以及公开的测试启发式清单。
// 预期出处（from）：
//   requirement  需求原文写了（引原文）            input   测试者自己填的值（这一步的 params）
//   derived      由输入算得出（写出算式）            other-screen  同一个对象在另一个页面 / 角色下的值
//   convention   领域常识、需求没写（写出是哪条常识） owner   需求没写、常识也定不了 —— 评审时问 owner，不猜
// 被测页面上当场读到的值不是出处：页面错了预期跟着错，这条断言就抓不出问题。

/** @typedef {{ id: string, title: string, layer: 'constraint'|'interaction'|'content', n: number, bugs: number,
 *   when: RegExp, probes: string[], expect: string, from: string[], negative?: boolean }} Pattern */

/** @type {Pattern[]} */
export const PATTERNS = [
  // ── 约束：这些输入应该被拒。测法 = 真的填一个该被拒的值，看它被拒、数据没进去；再填一个刚好合法的值，看它被收 ──
  { id: 'date-direction', title: '日期不能选在过去 / 将来', layer: 'constraint', n: 18, bugs: 14, negative: true,
    when: /(过去|将来|未来|以前|之后|今天|当天|日期|日程|预约|预订|截止|活动时间)|\b(date|deadline|schedule|event|booking|reservation|appointment|due)\b/i,
    probes: ['选昨天（该选将来时）', '选明天（该选过去时，如记账、出生日期）', '选今天（边界）'],
    expect: '被拒：提示写明哪个日期不行；列表 / 记录数不变', from: ['requirement', 'convention'] },
  { id: 'range-order', title: '起止要有先后、时段不能冲突', layer: 'constraint', n: 12, bugs: 8, negative: true,
    when: /(开始|结束|起止|时段|区间|范围|冲突|重叠|入住|离店)|\b(start|end|from|to|range|period|slot|overlap|check-?in|check-?out)\b/i,
    probes: ['结束 = 开始 - 1 天', '结束 = 开始（边界）', '与已有时段重叠一段'],
    expect: '被拒或给出冲突提示；已有记录不被覆盖', from: ['convention', 'requirement'] },
  { id: 'unique', title: '不能重复（同名、同一次提交两遍、一单只评一次）', layer: 'constraint', n: 36, bugs: 19, negative: true,
    when: /(重复|唯一|同名|已存在|只能一次|评价|评论|报名|申请|收藏|点赞|注册)|\b(duplicate|unique|already|once|review|rating|apply|application|register|like|favorite|vote)\b/i,
    probes: ['同样的内容再提交一遍', '快速点两次提交', '只改大小写 / 首尾空格再提交'],
    expect: '第二次被拒或合并；记录数只 +1', from: ['convention', 'requirement'] },
  { id: 'number', title: '数字的取值范围', layer: 'constraint', n: 24, bugs: 10, negative: true,
    when: /(数量|金额|价格|预算|人数|库存|评分|年龄|次数|时长|上限|下限)|\b(amount|price|budget|quantity|qty|count|guests?|stock|rating|score|age|duration|limit|min|max)\b/i,
    probes: ['-1', '0', '上限 + 1（需求写了上限时）', '小数（该是整数时）', '非数字字符'],
    expect: '被拒或被纠正到合法值；已保存的值不变', from: ['requirement', 'convention'] },
  { id: 'format', title: '格式不对的输入（邮箱、电话、网址、日期）', layer: 'constraint', n: 23, bugs: 11, negative: true,
    when: /(邮箱|电话|手机|网址|链接|格式|密码)|\b(e-?mail|phone|url|link|website|format|password|zip|postal)\b/i,
    probes: ['少了 @ 的邮箱', '字母混进电话号', '不带协议头的网址', '不存在的日期（2 月 30 日）'],
    expect: '被拒：提示指向那个字段', from: ['convention'] },
  { id: 'required', title: '必填项留空', layer: 'constraint', n: 86, bugs: 15, negative: true,
    when: /(必填|填写|表单|提交|创建|新建|添加)|\b(required|form|submit|create|add|new)\b/i,
    probes: ['每个必填项轮流留空', '只填空格'],
    expect: '被拒：提示点名缺的那一项；不产生记录', from: ['requirement', 'convention'] },
  { id: 'length', title: '文字长度', layer: 'constraint', n: 4, bugs: 2, negative: true,
    when: /(字数|长度|标题|名称|简介|备注)|\b(length|characters|title|name|bio|description)\b/i,
    probes: ['1 个字', '上限 + 1 个字（需求写了上限时）', '超长一段（显示不撑破页面）'],
    expect: '超限被拒或截断并提示；显示不溢出', from: ['requirement', 'owner'] },
  { id: 'permission', title: '角色 / 登录决定能不能做', layer: 'constraint', n: 28, bugs: 5, negative: true,
    when: /(角色|权限|管理员|只有|仅|登录|游客|作者|本人)|\b(role|admin|owner|only|login|log in|sign in|guest|visitor|author|permission)\b/i,
    probes: ['换成没权限的角色看按钮在不在', '没权限时直接打开那个操作的页面', '退出登录再做'],
    expect: '没权限的看不到入口，直接访问也被拒', from: ['requirement'] },
  { id: 'state-rule', title: '只在某个状态下能做', layer: 'constraint', n: 54, bugs: 17, negative: true,
    when: /(状态|已关闭|已完成|已支付|已确认|取消|关闭|锁定|进行中)|\b(status|closed|completed|paid|confirmed|cancel|locked|archived|ongoing)\b/i,
    probes: ['在已关闭 / 已完成的对象上再做一次', '对已确认的再确认一次'],
    expect: '被拒或按钮不可用；状态不变', from: ['requirement'] },

  // ── 交互：做了一个动作之后。测法 = 动作前后各读一次，判差值 ──
  { id: 'confirm', title: '删除 / 取消前要确认，点取消数据还在', layer: 'interaction', n: 9, bugs: 6,
    when: /(删除|移除|取消|清空)|\b(delete|remove|cancel|clear)\b/i,
    probes: ['点删除，在确认框点取消', '点删除，确认'],
    expect: '取消后条数不变；确认后少 1，刷新后也没了', from: ['requirement', 'convention'] },
  { id: 'persist', title: '刷新 / 重新进入后数据还在', layer: 'interaction', n: 14, bugs: 6,
    when: /(保存|记录|草稿|设置|收藏|历史)|\b(save|saved|persist|draft|settings|history|bookmark)\b/i,
    probes: ['新建或改一条，刷新页面（web：observe 参数 reload_eval，结果在 after_reload 下）', '退出再登录'],
    expect: '刷新后读到的字段值 = 刚填的值', from: ['input'] },
  { id: 'feedback', title: '做完有成功 / 失败的提示', layer: 'interaction', n: 61, bugs: 14,
    when: /(提示|反馈|通知|成功|失败)|\b(feedback|notify|notification|message|success|error|toast)\b/i,
    probes: ['走一次成功的', '走一次该失败的（接约束类的输入）'],
    expect: '成功和失败的提示文字不同，且说清是哪件事', from: ['requirement', 'convention'] },
  { id: 'live-update', title: '做完列表 / 计数马上变', layer: 'interaction', n: 55, bugs: 12,
    when: /(实时|立即|马上|同步|更新|列表|计数)|\b(real-?time|immediately|instantly|update|sync|list|counter|badge)\b/i,
    probes: ['动作前读计数，动作后不刷新再读'],
    expect: '计数 = 动作前 + 1（或 - 1）；新的那条在列表里，字段值 = 刚填的', from: ['derived', 'input'] },
  { id: 'navigation', title: '点了去对的页面，返回时状态还在', layer: 'interaction', n: 23, bugs: 7,
    when: /(跳转|详情|链接|返回|进入)|\b(redirect|navigate|detail|link|back|open|view)\b/i,
    probes: ['点某一条的入口', '进详情后按返回'],
    expect: '落地页的标题 / 主键 = 点的那一条；返回后筛选和滚动位置还在', from: ['input', 'other-screen'] },
  { id: 'filter-sort-search', title: '筛选 / 排序 / 搜索的结果对', layer: 'interaction', n: 71, bugs: 11,
    when: /(筛选|过滤|排序|搜索|查找|分类)|\b(filter|sort|search|query|category|tag)\b/i,
    probes: ['筛一个只命中一部分的条件', '搜一个一定没有结果的词', '改大小写 / 只输一部分', '排序后读前三条'],
    expect: '每一条结果都满足条件；没命中的有空状态提示；排序后相邻两条的大小关系对', from: ['input', 'derived'] },
  { id: 'control', title: '控件本身（滑块、日期选择、多步表单、拖拽、播放器）', layer: 'interaction', n: 49, bugs: 17,
    when: /(滑块|选择器|分步|步骤|拖|播放|上传|日历)|\b(slider|picker|step|wizard|drag|player|upload|calendar)\b/i,
    probes: ['拉到两端', '走取消 / 上一步', '上传一个不支持的文件类型'],
    expect: '控件显示的值 = 实际提交的值；取消后不留半截数据', from: ['input', 'requirement'] },

  // ── 内容：页面上显示的东西。测法 = 自己造一条已知的数据，再去读它 ──
  { id: 'computed', title: '算出来的数（合计、计数、平均、进度、余额）', layer: 'content', n: 41, bugs: 10,
    when: /(合计|总计|总数|数量|平均|进度|余额|统计|小计|折扣|运费|百分比)|\b(total|sum|count|average|progress|balance|stat|subtotal|discount|percent)\b/i,
    probes: ['填几条已知数值的数据，手算预期', '改其中一条再读'],
    expect: '显示的数 = 由输入算出的值（写出算式）', from: ['derived'] },
  { id: 'fields', title: '列表 / 详情显示了要求的每一项，值是填进去的那个', layer: 'content', n: 108, bugs: 17,
    when: /(显示|展示|详情|包括|包含|信息|字段)|\b(show|display|detail|include|contain|info|information|field)\b/i,
    probes: ['填满每一项建一条，到列表和详情逐项读'],
    expect: '每一项读到的值 = 刚填的值（不只是「有值」）', from: ['input', 'requirement'] },
  { id: 'consistency', title: '同一个对象在不同页面 / 角色下一样', layer: 'content', n: 37, bugs: 10,
    when: /(首页|仪表盘|概览|个人中心|卡片|列表)|\b(dashboard|overview|home|profile|card|summary)\b/i,
    probes: ['同一条在列表、详情、汇总页各读一次'],
    expect: '几处读到的值相同', from: ['other-screen'] },
  { id: 'display-format', title: '金额 / 日期 / 小数 / 超长内容的显示', layer: 'content', n: 21, bugs: 5,
    when: /(金额|价格|日期|时间|货币)|\b(price|currency|date|time|decimal)\b/i,
    probes: ['填很大和很小的数', '填超长文字'],
    expect: '按约定格式显示（币种、小数位、日期格式），不溢出', from: ['convention', 'requirement'] },
  { id: 'media', title: '图片 / 音视频能加载、对得上', layer: 'content', n: 9, bugs: 4,
    when: /(图片|照片|头像|封面|视频|音频)|\b(image|photo|picture|avatar|cover|video|audio|gallery)\b/i,
    probes: ['逐个读图片的加载结果'],
    expect: '没有加载失败的；每张图属于它所在的那一条', from: ['convention', 'requirement'] },
];

// 一条断言在说哪一层：说「不能 / 必须 / 只有」的是约束，说「点了 / 之后」的是交互，说「显示 / 展示」的是内容。
// 只用来决定要不要钉到性质（Q46 / Q47），不判对错
const SAYS = {
  // 只认「不让做 / 被拒」的说法：至少、至多、只有、must 在内容断言里也常见（12-08 跑分实测：内容断言写 at most 被当成约束）
  constraint: /(不能|不可|不允许|禁止|只能|不得|拒绝|被拒|拦下)|\b(cannot|can't|can not|must not|not allowed|is refused|are refused|refuse[sd]?|reject(s|ed)?|prevents?|blocked from|disallow(s|ed)?|invalid)\b/i,
  interaction: /(点击|点了|之后|以后|提交后|保存后|刷新后|返回后|立即|马上|实时)|\b(after|click|clicking|once|when .{0,30} (submit|save|click)|immediately|instantly|real-?time|reload|refresh)\b/i,
  content: /(显示|展示|列出|包含|包括|写着|读到|合计|总数|计数|格式)|\b(shows?|displays?|lists?|includes?|contains?|reads?|totals?|counts?|format(ted)?)\b/i,
};
export const ORACLE_FROM = ['requirement', 'input', 'derived', 'other-screen', 'convention', 'baseline', 'owner'];
export const ORACLE_SAY = { requirement: '需求原文', input: '测试者填的值', derived: '由输入算出', 'other-screen': '另一个页面 / 角色下的值',
  convention: '领域常识', baseline: 'owner 认过的基线读数', owner: '要 owner 定' };

/** 断言说的是哪几层（可能多层） */
export function layersSaid(text) {
  const s = String(text || '');
  return Object.keys(SAYS).filter(k => SAYS[k].test(s));
}

/** 需求原文里出现了哪几类功能 → 按 bugs / n（坏得多的先测）排好的性质清单 */
// 功能的样子 → 它带出来的性质。需求原文很少写「提交后要有提示」「刷新后还在」「不能重复」，
// 但只要应用让人录入数据，这几条就是隐含要求（按关键字直接认，只认得出一半：12-08 在训练集上量过，见 docs/property-oracle.md）
export const SHAPES = [
  { id: 'entry', say: '让人录入 / 保存数据', when: /(创建|新建|添加|提交|保存|记录|发布|预约|预订|报名|申请|上传|编辑|填写|登记|写)|\b(create|add|submit|save|record|log|post|book|register|apply|upload|edit|write|track|schedule|plan|manage|enter|input|form|organi[sz]e|customi[sz]e|rate|review|comment)\w*/i,
    implies: ['required', 'feedback', 'live-update', 'persist', 'fields', 'unique', 'consistency'] },
  { id: 'remove', say: '能删除 / 取消', when: /(删除|移除|取消|清空|归档)|\b(delete|remove|cancel|archive|clear|discard)\w*/i, implies: ['confirm', 'live-update'] },
  { id: 'time', say: '有日期 / 时间', when: /(日期|时间|日程|日历|截止|预约|预订|活动|提醒|每天|每周)|\b(date|time|schedul|calendar|deadline|event|booking|appointment|reminder|daily|weekly|monthly|availability|itinerar)\w*/i,
    implies: ['date-direction', 'range-order', 'display-format'] },
  { id: 'amount', say: '有金额 / 数量 / 分数', when: /(价格|金额|预算|数量|合计|总|分数|评分|积分|时长|进度|统计|费用|收入|支出)|\b(price|cost|budget|amount|quantit|total|score|rating|point|hour|duration|calori|weight|distance|count|progress|stat|expense|income|salary|fee|balance|inventory|stock)\w*|\$/i,
    implies: ['number', 'computed', 'display-format'] },
  { id: 'roles', say: '有角色 / 状态', when: /(管理员|角色|登录|会员|状态|审核|批准|完成|关闭)|\b(admin|role|login|log in|sign in|account|member|status|approv|pending|complet|closed|owner|organi[sz]er|host|moderat)\w*/i,
    implies: ['permission', 'state-rule'] },
  { id: 'browse', say: '有列表 / 浏览 / 搜索', when: /(列表|浏览|搜索|筛选|排序|分类|标签|目录)|\b(list|brows|search|filter|sort|categor|tag|catalog|director|feed|dashboard|overview|view)\w*/i,
    implies: ['filter-sort-search', 'consistency', 'navigation'] },
  { id: 'widget', say: '有专门的控件', when: /(滑块|拖|日历|计时|播放|上传|分步|图表|地图|开关)|\b(slider|drag|drop|calendar|timer|player|play|upload|wizard|step|chart|graph|map|toggle|tab|modal|kanban|board|editor|picker)\w*/i,
    implies: ['control'] },
  { id: 'media', say: '有图片 / 音视频', when: /(图片|照片|头像|封面|视频|音频)|\b(image|photo|picture|avatar|cover|video|audio|gallery|thumbnail)\w*/i, implies: ['media'] },
  { id: 'contact', say: '有联系方式 / 链接 / 账号', when: /(邮箱|电话|网址|链接|地址|密码)|\b(e-?mail|phone|url|link|website|address|password|contact)\w*/i, implies: ['format'] },
];
/** 需求原文里出现了哪几类功能 → 按 bugs / n（坏得多的先测）排好的性质清单。直接点到名的 + 功能样子带出来的 */
export function patternsFor(text) {
  const s = String(text || '');
  const ids = new Set(PATTERNS.filter(p => p.when.test(s)).map(p => p.id));
  for (const sh of SHAPES) if (sh.when.test(s)) sh.implies.forEach(id => ids.add(id));
  return PATTERNS.filter(p => ids.has(p.id)).sort((a, b) => b.bugs / b.n - a.bugs / a.n || b.bugs - a.bugs);
}
/** 原文里认出的功能样子（研究清单上说明「为什么列这一类」） */
export const shapesOf = text => SHAPES.filter(sh => sh.when.test(String(text || '')));
export const patternById = id => PATTERNS.find(p => p.id === id) || null;
/** 写错的性质名 → 最像的那个（共同前缀最长；再看包含关系） */
export function nearestPattern(id) {
  const s = String(id || '').toLowerCase();
  // 写法多了一截（shown-fields）：某一段就是目录里的名字
  const part = PATTERNS.find(p => s.split(/[-_\s]+/).includes(p.id) || s.split(/[-_\s]+/).some(x => x.length >= 4 && p.id.startsWith(x)));
  if (part) return part.id;
  const pre = p => { let i = 0; while (i < s.length && s[i] === p.id[i]) i++; return i; };
  const best = [...PATTERNS].sort((a, b) => pre(b) - pre(a) || (b.id.includes(s.slice(0, 4)) - a.id.includes(s.slice(0, 4))))[0];
  return best && (pre(best) >= 3 || best.id.includes(s.slice(0, 4))) ? best.id : null;
}
