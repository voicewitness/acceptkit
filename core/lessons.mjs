// lessons — 反思的记录（reflect.md 第四节）：每次出错修 skill 记一条，选了哪种修法、为什么。
//
// 为什么要落盘：反思标准的第 7 问是「第几次了」。不记下来就数不出第二次，「同一件事第二次不许只补提示」也就无从执行，
// 标准自己就成了一句只靠提示的规则。所以这条由工具查：--same 指向的那件事以前只补过提示，这次再报 prompt 拒收。
// 存储：产品目录下的 lessons.jsonl，只追加、一行一条（人要读、跟着 skill 走、进版本库能 diff；不改写旧行）。
// 拷自 skill-refactor core/lessons.mjs（reflect@1）：acceptkit 不是 skr cli init 生成的，手工接入；改标准去改 skill-refactor 再拷回来。
// acceptkit 的记录不放仓库：现场里有项目的事，放用户自己的目录（~/.config/acceptkit/lessons.jsonl）。
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const ROUTES = {
  prompt: '只补提示（reflect.md 第二节四条都满足）',
  state: '补持久化的状态，由命令读写',
  check: '补检查：在必经的命令里拒收或报出来',
  gate: '补闸门：人点头或登记的理由，由工具核对',
  hook: '补宿主钩子：拦下或续跑',
  knowledge: '写进项目知识或用户自己的配置（归属层）',
};

export function loadLessons(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
// 一件事的根：顺着 same 往上找到第一条
const rootOf = (all, id) => { const seen = new Set(); for (let cur = id; ;) { const x = all.find(l => l.id === cur); if (!x?.same || seen.has(cur)) return cur; seen.add(cur); cur = x.same; } };

/** 记一条。返回卡片；不成立就 throw（调用方包成 Refused） */
export function addLesson(file, { what, route, why, fix, same, by }, { bases = [] } = {}) {
  const all = loadLessons(file);
  const fail = m => { const e = new Error(m); e.refused = true; throw e; };
  if (!ROUTES[route]) fail(`--route 只能是：${Object.entries(ROUTES).map(([k, v]) => `${k}（${v}）`).join('；')}`);
  if (String(what || '').trim().length < 8) fail('--what 写清出了什么事（现场：哪一步、看到了什么、后果）');
  if (String(why || '').trim().length < 8) fail('--why 写清按 reflect.md 七问里哪几条、为什么选这个修法');
  const f = String(fix || '').trim().replace(/:\d+(-\d+)?$/, '');
  if (!f) fail('--fix 写改了哪个文件（只补提示也要指出补在哪）');
  if (![process.cwd(), ...bases].some(b => existsSync(resolve(b, f)))) fail(`--fix 指的文件不存在：${f}`);
  let repeat = 0;
  if (same) {
    if (!all.some(l => l.id === same)) fail(`--same ${same} 不存在：lesson list 看有哪些`);
    const root = rootOf(all, same);
    const chain = all.filter(l => l.id === root || rootOf(all, l.id) === root);
    repeat = chain.length;
    if (route === 'prompt' && chain.some(l => l.route === 'prompt'))
      fail(`同一件事（${root}）以前只补过提示，这是第 ${repeat + 1} 次了：只补提示不行。按 reflect.md 七问升级成 state / check / gate / hook，提示改成一句指向命令`);
  }
  const rec = { id: `L${all.length + 1}`, at: new Date().toISOString(), what: String(what).trim(), route, why: String(why).trim(), fix: String(fix).trim(),
    ...(same ? { same } : {}), ...(by ? { by: String(by) } : {}) };
  appendFileSync(file, JSON.stringify(rec) + '\n');
  return { kind: 'lesson', ...rec, occurrence: repeat + 1,
    note: route === 'prompt' ? '只补了提示：同一件事再出现时会被要求升级（记得带 --same）' : '记下了。修法要有一个测试复现这次的事故（reflect.md 第三节）' };
}

/** 列出来：每件事一组，出现几次、用过哪些修法；只补过提示又重复的排前面 */
export function listLessons(file) {
  const all = loadLessons(file);
  const groups = new Map();
  for (const l of all) { const r = rootOf(all, l.id); (groups.get(r) || groups.set(r, []).get(r)).push(l); }
  const items = [...groups.entries()].map(([root, ls]) => ({ root, times: ls.length, routes: [...new Set(ls.map(l => l.route))], what: ls[0].what, last: ls.at(-1).at, ids: ls.map(l => l.id) }));
  items.sort((a, b) => (b.times > 1 && b.routes.includes('prompt')) - (a.times > 1 && a.routes.includes('prompt')) || b.last.localeCompare(a.last));
  return { kind: 'lessons', file, count: all.length, items };
}

export const lessonsFileOf = libDir => resolve(libDir, '..', 'lessons.jsonl');
