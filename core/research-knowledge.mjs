// 用例研究的关联知识：项目或本机登记的文档 / 只读查询命令，scope 研究时当事实读进来、落盘，宿主按它出用例。
//
// 为什么要有：代码改动的研究只看得到 diff 和调用方，业务方自己维护的知识（入口全景、测试计划、触发方式清单）
// 常常在别的地方。owner 登记了这类知识，研究就必须读它、并记下每个删段用了哪条 —— 不能读了不用、也不能不读。
// 工具不解读知识内容：只负责登记、读取（文档快照 / 命令输出）、落盘留证据、核对「每个删段记了用了哪条」。
//
// 登记（任选其一）：
//   项目：acceptkit.project.json 的 research.knowledge（acceptkit scope know add …）
//   本机：~/.config/acceptkit/config.json 的 research.knowledge（acceptkit scope know add … --user）
// 一项：{ id, doc: "<文件路径>" } 或 { id, cmd: "<只读查询命令，可带 {名字} 占位符>" }，加 note 写清它能回答什么。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve, dirname, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { readConfig, readUserConfig, USER_CONFIG, hostPackRoots, readHostPackConfig } from './project.mjs';

export const KNOW_ID = /^[A-Za-z0-9][\w.-]{1,40}$/;
const PLACEHOLDER = /\{([A-Za-z_]\w*)\}/g;
// 占位符的值会进 shell：只收不含 shell 元字符的值
const SAFE_VALUE = /^[\w.@:/+,=-]{1,200}$/;

/** 配置里一项的校验（config-edit 的 research.knowledge 和 --user 的写口共用） */
export function knowledgeItemProblem(x) {
  if (!x || typeof x !== 'object') return '要写成对象 { id, doc | cmd, note }';
  if (!KNOW_ID.test(String(x.id || ''))) return '缺 id（字母数字开头，2–41 个字符）';
  if (!!x.doc === !!x.cmd) return 'doc（文档路径）和 cmd（只读查询命令）二选一';
  if (x.doc !== undefined && typeof x.doc !== 'string') return 'doc 要写成路径';
  if (x.cmd !== undefined && typeof x.cmd !== 'string') return 'cmd 要写成命令行字符串';
  if (String(x.note || '').trim().length < 4) return '缺 note（写清这份知识能回答什么，研究时宿主据此决定怎么用）';
  return null;
}

export const placeholdersOf = cmd => [...new Set([...String(cmd || '').matchAll(PLACEHOLDER)].map(m => m[1]))];

/** 已登记的关联知识：L2 项目 > L1 宿主知识包 > L0 本机（同 id 按就近层覆盖） */
export function knowledgeSources(root) {
  let proj = [];
  try { proj = readConfig(root).research?.knowledge || []; } catch { /* 没有项目配置 */ }
  const hostLists = hostPackRoots(root).map(hp => [`host:${hp.id}`, readHostPackConfig(hp.root).research?.knowledge || [], hp.root]);
  const user = readUserConfig().research?.knowledge || [];
  const out = [], seen = new Set();
  for (const [at, list, baseRoot] of [['project', proj, root], ...hostLists, ['user', user, homedir()]]) for (const x of list) {
    if (knowledgeItemProblem(x) || seen.has(x.id)) continue;
    seen.add(x.id); out.push({ ...x, at, baseRoot, vars: x.cmd ? placeholdersOf(x.cmd) : [] });
  }
  return out;
}

/** 本机登记（--user）：改 ~/.config/acceptkit/config.json 的 research.knowledge */
export function addUserKnowledge(item) {
  const e = knowledgeItemProblem(item); if (e) throw new Error(e);
  const cfg = readUserConfig();
  const list = (cfg.research?.knowledge || []).filter(x => x.id !== item.id);
  cfg.research = { ...(cfg.research || {}), knowledge: [...list, item] };
  mkdirSync(dirname(USER_CONFIG), { recursive: true });
  writeFileSync(USER_CONFIG, JSON.stringify(cfg, null, 2) + '\n');
}
export function removeUserKnowledge(id) {
  const cfg = readUserConfig(), list = cfg.research?.knowledge || [];
  if (!list.some(x => x.id === id)) throw new Error(`本机没有登记 ${id}`);
  cfg.research.knowledge = list.filter(x => x.id !== id);
  writeFileSync(USER_CONFIG, JSON.stringify(cfg, null, 2) + '\n');
}

const expand = (root, p) => { const s = String(p).replace(/^~(?=\/|$)/, homedir()); return isAbsolute(s) ? s : resolve(root, s); };
const MAX_DOC = 2 * 1024 * 1024;

/**
 * 读一份关联知识：文档 → 快照；命令 → 填占位符、带超时跑、输出落盘。
 * 返回记录 { id, kind, at, file, bytes, sha, exit?, vars?, cmd?, doc?, excerpt }，落盘文件在 state/scope/<需求>.knowledge/ 下。
 */
export function consultKnowledge(root, D, src, vars = {}, { timeoutMs = 120_000 } = {}) {
  const dir = join(root, 'state', 'scope', `${D}.knowledge`); mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let text, rec;
  if (src.doc) {
    const f = expand(src.baseRoot || root, src.doc);
    if (!existsSync(f) || !statSync(f).isFile()) throw new Error(`关联知识 ${src.id} 的文档不在：${f}`);
    const buf = readFileSync(f); text = buf.subarray(0, MAX_DOC).toString('utf8');
    rec = { id: src.id, kind: 'doc', doc: f, truncated: buf.length > MAX_DOC || undefined };
  } else {
    const miss = (src.vars || placeholdersOf(src.cmd)).filter(v => vars[v] === undefined);
    if (miss.length) throw new Error(`关联知识 ${src.id} 的命令要填 ${miss.map(v => `--var ${v}=<值>`).join(' ')}`);
    for (const [k, v] of Object.entries(vars)) if (!SAFE_VALUE.test(String(v))) throw new Error(`--var ${k} 的值只能是字母数字和 . @ : / + , = -（会进命令行）`);
    const cmd = String(src.cmd).replace(PLACEHOLDER, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
    const r = spawnSync('/bin/sh', ['-c', cmd], { cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    if (r.error && r.error.code === 'ETIMEDOUT') throw new Error(`关联知识 ${src.id} 的命令 ${Math.round(timeoutMs / 1000)} 秒没跑完（--timeout 加长，或换窄一点的查询）`);
    text = (r.stdout || '') + (r.stderr ? `\n[stderr]\n${r.stderr}` : '');
    rec = { id: src.id, kind: 'cmd', cmd, vars: Object.keys(vars).length ? vars : undefined, exit: r.status };
  }
  const file = join(dir, `${src.id}-${stamp}.txt`);
  writeFileSync(file, text);
  return { ...rec, at: new Date().toISOString(), file: file.slice(root.length + 1), bytes: Buffer.byteLength(text), sha: createHash('sha256').update(text).digest('hex').slice(0, 16),
    excerpt: text.slice(0, 3000) };
}

/** 登记了、这个需求还没读过的（命令类按 id 算：填过任意一组占位符就算读过） */
export const unconsulted = (sources, scope) => sources.filter(s => !(scope?.consulted || []).some(c => c.id === s.id && (c.kind === 'doc' || c.exit === 0)));
