// 行话：读的人得先弄懂一个概念才看得懂句子的词。凡是看板上给 owner 看的字段（用例正文、finding、阻塞问题、
// 评审单的修订理由和改动面说明），都过同一份清单：内核带通用的几条，项目自己的登记在配置 quality.jargon
// （[{ match: 正则, say: 改成怎么说 }]）。12-01 实测：项目登记了「未翻」，但它出现在断言的豁免理由、「怎么看」
// 和评审单修订历史里 —— 那几处不扫，owner 照样在看板上读到。
// 内核自己的规则文字也过这份清单（test/case-quality-wording.test.mjs）：检查者说行话，这道闸永远不会把自己标红。
export const JARGON = [
  { match: '[两多反双单正]臂|臂\\s?[A-Za-z0-9一二]|(?<![手])臂(?=[：:，,、）)])', say: '直接写这一支的条件（例：「featureX = true 时」）；要指对照就写「对照组」「改动前 / 改动后」' },
  // 「有牙 / 没牙」：owner 多次反馈听不懂（2026-11-18 起禁用）
  { match: '[有没无长带证]牙|牙齿', say: '直接说「功能坏了这条会不会失败」：会失败就写「能抓出问题」，不会就写「功能坏了也照样通过」' },
];

// 项目登记的行话：进程里一个项目一份（engine / next / 看板启动时按项目配置设好），finding / 阻塞问题这些纯函数检查也用它
let PROJECT = [];
export function setProjectJargon(list) { PROJECT = Array.isArray(list) ? list.filter(j => j && j.match) : []; }
export const ownerJargon = (extra = []) => [...JARGON, ...PROJECT, ...(extra || [])];

/** 文本里命中的行话 → [{ term, say }]（默认清单 = 内核 + 项目登记） */
export function jargonHits(text, list = ownerJargon()) {
  const out = [];
  for (const j of list) {
    let re; try { re = new RegExp(j.match, 'u'); } catch { continue; }   // 配置里写坏的正则不拦整条检查
    const m = re.exec(String(text || '')); if (m) out.push({ term: m[0], say: j.say || '换成人话' });
  }
  return out;
}
