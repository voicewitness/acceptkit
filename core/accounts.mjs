// accounts — 测试账号：acceptkit account list | get <id> <字段> | set <id> … | rm <id> | import <旧文件>。
//
// 账号属于项目（这个项目用哪些测试号），值属于这台机器：清单和值都存在用户目录
// ~/.config/acceptkit/accounts/<项目名>.json（0600），不进项目目录 —— 项目目录会被共享、打包、开源扫描，机密不能在那里。
// 元数据（id / 类型 / 平台 / 登录方式 / 说明）可以看；其余字段都是机密：list 不打印，证据、报告、日志里由 secrets.mjs 统一换成 ***。
// 为什么要有：实测执行者按文件名找账号，没找到就去问用户再要一遍；账号散在各项目自己的脚本里，acceptkit 不知道也遮不住。
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync, statSync, readdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { readConfig, hostPackRoots } from './project.mjs';

// 账号 id 的建议格式：<组>-<两位编号>，例 normal-01、sms-login-02、new-user-01。
//   组：这类号拿来干什么（同组的号能互相顶替），小写字母数字，多个词用 - 连；kind 记同一个组名。
//   编号：从 01 起，同组新号接着往下编，不复用删掉的号。
//   desc：谁给的、哪天给的、有什么限制（例：要短信码、有退出口令）。
// 为什么：实测同一个项目里 id 有叫 normal 的、有带编号的、有组名缩写的，配方里写错一个字母就取到空值；
// 按组编号后，list 按组排、一眼看出每类有几个，配方写组名就能取组里的号，一个被限流换下一个不用改配方。
// 只是建议：不合格式的照样收，提示怎么改（rename 会连配方和用例里的引用一起改）。
export const ACCOUNT_ID = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)-(\d{2,})$/;
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
export const groupOf = a => ACCOUNT_ID.exec(a.id)?.[1] || slug(a.kind) || null;
export function nextAccountId(group, list) {
  const n = Math.max(0, ...list.map(a => ACCOUNT_ID.exec(a.id)).filter(m => m && m[1] === group).map(m => Number(m[2])));
  return `${group}-${String(n + 1).padStart(2, '0')}`;
}
/** 不合建议格式时给一句怎么改，合格返回 null */
export function accountIdAdvice(a, list) {
  const m = ACCOUNT_ID.exec(a.id), g = slug(a.kind);
  if (m && (!g || g === m[1])) return null;
  const group = g || (m ? m[1] : slug(a.id.replace(/\d+$/, ''))) || 'normal';
  const to = m && g && g !== m[1] ? `${g}-${m[2]}` : nextAccountId(group, list.filter(x => x !== a));
  return `${a.id}：建议 id 写成 <组>-<编号>，如 ${to}${g && m && g !== m[1] ? `（kind 是 ${a.kind}，id 前缀却是 ${m[1]}）` : ''}；改：acceptkit account rename ${a.id} ${to}`;
}
/** 按 id 找；找不到而这是个组名，取组里编号最小的那个（配方写组名，一个号被限流就把它挪走或删掉，换下一个） */
export function findAccount(list, key) {
  const exact = list.find(x => x.id === key); if (exact) return exact;
  const inGroup = list.filter(x => ACCOUNT_ID.exec(x.id)?.[1] === key).sort((p, q) => Number(ACCOUNT_ID.exec(p.id)[2]) - Number(ACCOUNT_ID.exec(q.id)[2]));
  return inGroup[0] || null;
}

const META = new Set(['id', 'kind', 'desc', 'platform', 'login', 'added', 'updated', 'by', '_scope']);
const MIN_LEN = 4;   // 与 secrets.mjs 同口径：太短的值不遮，免得把常见词整篇替换掉

const projName = root => { try { return readConfig(root).name || basename(root); } catch { return basename(root); } };
/** host 非空时返回 L0 宿主共享账号文件（同机所有接入该宿主的验收项目共用）；否则返回本项目私有账号文件 */
export const accountsFile = (root, host = null) => join(homedir(), '.config', 'acceptkit', 'accounts', host ? `host-${host}.json` : `${projName(root)}.json`);

function readAccountFile(f) {
  if (!existsSync(f)) return [];
  if (statSync(f).mode & 0o077) throw new Error(`${f} 别人也能读（权限不是 600）：chmod 600 后再用`);
  return JSON.parse(readFileSync(f, 'utf8')).accounts || [];
}

/** 分层加载账号：L0 宿主共享账号（按 useHosts）+ 项目私有账号（同 id 以项目为准） */
export function loadAccounts(root, { ownOnly = false, host = null } = {}) {
  if (host) return readAccountFile(accountsFile(root, host)).map(a => ({ ...a, _scope: `host:${host}` }));
  if (ownOnly) return readAccountFile(accountsFile(root)).map(a => ({ ...a, _scope: 'project' }));
  const byId = new Map();
  for (const hp of hostPackRoots(root)) {
    for (const a of readAccountFile(accountsFile(root, hp.id))) byId.set(a.id, { ...a, _scope: `host:${hp.id}` });
  }
  for (const a of readAccountFile(accountsFile(root))) byId.set(a.id, { ...a, _scope: 'project' });
  return [...byId.values()];
}
function save(root, list, host = null) {
  const f = accountsFile(root, host);
  const clean = list.map(a => { const { _scope, ...rest } = a; return rest; });
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  writeFileSync(f, JSON.stringify({ accounts: clean }, null, 2) + '\n', { mode: 0o600 });
  chmodSync(f, 0o600);
}
const secretsOf = a => Object.entries(a).filter(([k]) => !META.has(k));

/** 给 secrets.mjs：项目 + 所引用宿主共享账号的全部机密字段值 */
export function accountSecretValues(root) {
  try { return loadAccounts(root).flatMap(a => secretsOf(a).map(([, v]) => String(v))).filter(v => v.length >= MIN_LEN); } catch { return []; }
}

/** acceptkit account …（需要项目；加 --host <宿主> 读写本机 L0 宿主共享账号） */
export function accountCmd({ pos, opt }, P, by) {
  const [sub = 'list', id, field] = pos;
  const host = typeof opt.host === 'string' && opt.host.trim() ? opt.host.trim() : null;
  if (sub === 'list') {
    const list = host ? loadAccounts(P.root, { host }) : loadAccounts(P.root);
    if (!list.length) return { text: `${host ? `宿主 ${host}` : `项目 ${projName(P.root)}`} 还没有登记测试账号。用户给了账号：acceptkit account set <id>${host ? ` --host ${host}` : ''} --kind … --login … --field 手机号=… --by <他>` };
    // 逐个给建议：前面建议过的 id 算占用，同组的往下编（不然同组几个号都被建议成 -01）
    const taken = [...list], advice = [];
    for (const a of [...list].sort((p, q) => p.id.localeCompare(q.id, undefined, { numeric: true }))) { const s = accountIdAdvice(a, taken); if (!s) continue; advice.push(s); taken.push({ id: s.split(' ').pop() }); }
    list.sort((p, q) => String(groupOf(p)).localeCompare(String(groupOf(q))) || p.id.localeCompare(q.id));
    return { text: list.map(a => `${a.id.padEnd(12)} ${String(a.kind || '').padEnd(10)} ${String(a.platform || '?').padEnd(7)} ${String(a.login || '?').padEnd(12)} ${a._scope && a._scope !== 'project' ? `[${a._scope}] ` : ''}字段：${secretsOf(a).map(([k]) => k).join(', ')}  — ${a.desc || ''}`).join('\n')
      + `\n（值不打印。脚本取值：acceptkit account get <id 或组名> <字段>，直接喂给设备，不要 echo、不要写进运行目录）`
      + (advice.length ? `\n\n命名建议（id 写成 <组>-<编号>，同组的号能互相顶替，配方写组名就行）：\n  ${advice.join('\n  ')}` : '') };
  }
  if (sub === 'get') {
    const list = host ? loadAccounts(P.root, { host }) : loadAccounts(P.root);
    const a = findAccount(list, id) || (() => { throw new Error(`没有账号 ${id}：acceptkit account list 看有哪些`); })();
    if (a.id !== id) process.stderr.write(`（组 ${id} 取的是 ${a.id}）\n`);
    if (!(field in a)) throw new Error(`账号 ${id} 没有字段 ${field}（有：${Object.keys(a).filter(k => k !== '_scope').join(', ')}）`);
    return { raw: String(a[field]) };
  }
  if (sub === 'set') {
    if (!id) throw new Error('用法：acceptkit account set <id> [--host <宿主>] [--kind ..] [--platform ..] [--login ..] [--desc ..] --field 名=值 … [--by <谁给的>]');
    const targetList = host ? loadAccounts(P.root, { host }) : loadAccounts(P.root, { ownOnly: true });
    const now = new Date().toISOString().slice(0, 10);
    const cur = targetList.find(x => x.id === id);
    const a = cur || { id, added: now };
    for (const k of ['kind', 'platform', 'login', 'desc']) if (typeof opt[k] === 'string') a[k] = opt[k];
    for (const kv of [opt.field].flat().filter(x => typeof x === 'string')) {
      const i = kv.indexOf('='); if (i < 1) throw new Error(`--field 要写成 名=值：${kv.split('=')[0]}`);
      a[kv.slice(0, i)] = kv.slice(i + 1);
    }
    a.by = typeof opt.by === 'string' ? opt.by : (a.by || by);
    if (cur) a.updated = now; else targetList.push(a);
    save(P.root, targetList, host);
    const adv = accountIdAdvice(a, targetList);
    return { text: (adv ? `💡 ${adv}\n` : '') + `✓ 账号 ${id} 已${cur ? '更新' : '登记'}（${accountsFile(P.root, host)}，${host ? `本机 L0 宿主 ${host} 共享` : '只在这台机器上'}）；机密字段 ${secretsOf(a).map(([k]) => k).join(', ') || '无'} 在证据和报告里会被遮成 ***` };
  }
  // 改 id：连带改项目里操作配方和用例中 `account get <旧 id>` 的引用，不然一改名配方就取不到值
  if (sub === 'rename') {
    const to = field;
    if (!id || !to) throw new Error('用法：acceptkit account rename <旧 id> <新 id> [--host <宿主>]');
    const targetList = host ? loadAccounts(P.root, { host }) : loadAccounts(P.root, { ownOnly: true });
    const cur = targetList.find(x => x.id === id) || (() => { throw new Error(`没有账号 ${id}（${host ? `宿主 ${host}` : '本项目'}）：acceptkit account list 看有哪些`); })();
    if (targetList.some(x => x.id === to)) throw new Error(`已经有账号 ${to}`);
    cur.id = to; cur.updated = new Date().toISOString().slice(0, 10);
    save(P.root, targetList, host);
    const re = new RegExp(`(account\\s+get\\s+)${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'g'), touched = [];
    const files = [join(P.root, 'ops', 'registry.json')];
    try { for (const x of readdirSync(join(P.root, 'cases'), { recursive: true })) if (String(x).endsWith('.json')) files.push(join(P.root, 'cases', String(x))); } catch { /* 没有用例目录 */ }
    for (const fp of files) { if (!existsSync(fp)) continue; const s = readFileSync(fp, 'utf8'), n = s.replace(re, (_, p) => p + to); if (n !== s) { writeFileSync(fp, n); touched.push(fp.slice(P.root.length + 1)); } }
    const adv = accountIdAdvice(cur, targetList);
    return { text: `✓ 账号 ${id} 改名为 ${to}${touched.length ? `；引用一起改了：${touched.join('、')}` : '；项目里没有引用它的配方和用例'}${adv ? `\n💡 ${adv}` : ''}` };
  }
  if (sub === 'rm' || sub === 'remove') {
    if (!id) throw new Error('用法：acceptkit account rm <id> [--host <宿主>] [--why "<为什么删>"]');
    const targetList = host ? loadAccounts(P.root, { host }) : loadAccounts(P.root, { ownOnly: true });
    const cur = targetList.find(x => x.id === id) || (() => { throw new Error(`没有账号 ${id}：acceptkit account list 看有哪些`); })();
    save(P.root, targetList.filter(x => x !== cur), host);
    return { text: `✓ 账号 ${id} 已删除（${accountsFile(P.root, host)}）${typeof opt.why === 'string' ? `；理由：${opt.why}` : ''}。还剩：${targetList.filter(x => x !== cur).map(a => a.id).join('、') || '无'}` };
  }
  if (sub === 'import') {
    const src = id || (() => { throw new Error('用法：acceptkit account import <旧账号文件.json> [--host <宿主>]（{ accounts: [{ id, … }] }）'); })();
    const targetList = host ? loadAccounts(P.root, { host }) : loadAccounts(P.root, { ownOnly: true });
    const incoming = JSON.parse(readFileSync(src, 'utf8')).accounts || [];
    for (const a of incoming) for (const [k, v] of secretsOf(a)) if (typeof v === 'string' && /\s#/.test(v)) {
      const i = v.search(/\s#/); a[k] = v.slice(0, i).trim(); a.desc = `${a.desc || ''}；${k}：${v.slice(i).replace(/^\s*#\s*/, '')}`;
    }
    const merged = [...targetList.filter(a => !incoming.some(b => b.id === a.id)), ...incoming];
    save(P.root, merged, host);
    return { text: `✓ 从 ${src} 导入 ${incoming.length} 个账号（${incoming.map(a => a.id).join('、')}）→ ${accountsFile(P.root, host)}。旧文件没动，确认无误后由用户决定删不删` };
  }
  throw new Error('用法：acceptkit account list | get <id 或组名> <字段> | set <id> [--host <宿主>] … | rename <旧 id> <新 id> | rm <id> | import <旧文件>（id 建议写成 <组>-<编号>，如 normal-01）');
}
