// project — 找到「项目目录」、读项目配置、加载项目的扩展钩子（pack.mjs）。
//
// 项目 = 一个目录，里面有 acceptkit.project.json、用例、运行记录、知识。内核不认识任何具体项目：
// 领域相关的东西（白名单、被测 App 的进程特征、私有观测通道、领域命令）全部从这里进来。
//
// 找项目的顺序（先到先得）：
//   1. 命令行 --project <dir>（从 argv 里摘掉，后续命令解析看不到它）
//   2. 环境变量 ACCEPTKIT_PROJECT
//   3. 从当前目录向上找 acceptkit.project.json
//   4. ~/.config/acceptkit/config.json 的 defaultProject
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir, userInfo } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_NAME = 'acceptkit.project.json';
export const HOST_CONFIG_NAME = 'host.json';
export const USER_CONFIG = join(homedir(), '.config', 'acceptkit', 'config.json');
export const USER_DIR = dirname(USER_CONFIG);

export function takeProjectFlag(argv = process.argv) {
  const i = argv.indexOf('--project');
  if (i < 0) return null;
  const v = argv[i + 1];
  if (!v || v.startsWith('--')) throw new Error('--project 需要一个目录');
  argv.splice(i, 2);
  return resolve(v);
}

function findUp(start) {
  let d = resolve(start);
  for (;;) {
    if (existsSync(join(d, CONFIG_NAME))) return d;
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/**
 * 这台电脑主人的身份：看板（只听本机）上点「批准 / 定」的人就是他，不用再填名字。
 * 顺序：用户配置里的 owner → git 的 user.name → 系统用户名。
 */
export function ownerIdentity() {
  const fromCfg = readUserConfig().owner;
  if (fromCfg) return String(fromCfg);
  try { const n = execFileSync('git', ['config', '--global', 'user.name'], { encoding: 'utf8', timeout: 3000 }).trim(); if (n) return n; } catch { /* 没装 git 或没配 */ }
  return userInfo().username;
}
export function readUserConfig() {
  try { return JSON.parse(readFileSync(USER_CONFIG, 'utf8')); } catch { return {}; }
}

export function resolveProjectRoot({ argv = process.argv, env = process.env, cwd = process.cwd() } = {}) {
  const flag = takeProjectFlag(argv);
  if (flag) return { root: flag, via: '--project' };
  if (env.ACCEPTKIT_PROJECT) return { root: resolve(env.ACCEPTKIT_PROJECT), via: 'ACCEPTKIT_PROJECT' };
  const up = findUp(cwd);
  if (up) return { root: up, via: 'cwd' };
  const u = readUserConfig();
  if (u.defaultProject) return { root: resolve(u.defaultProject), via: 'defaultProject' };
  return { root: null, via: null };
}

// 缺省配置：什么都不放行（闸门缺省拒绝），没有私有扩展。
export const DEFAULT_CONFIG = {
  name: '',
  gate: { label: '目标闸', allow: [], targetKeys: '^(sim|udid|device|device_id|bundle|bundle_id|bundleId|app_id|package)$' },
  hosts: {},
  useHosts: [],
  newCase: null,
};

const readJsonSafe = f => { if (!existsSync(f)) return null; try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const expandHome = p => String(p).replace(/^~(?=\/|$)/, homedir());

/**
 * 解析项目引用的 L1 宿主知识包目录（acceptkit.project.json 的 useHosts）。
 * 支持写宿主名（如 "demo-app"，依次查 <data>/hosts/<id>、同级 hosts/<id>、~/.config/acceptkit/hosts/<id>）
 * 或显式路径（相对项目目录 / 绝对路径 / ~/…）。
 * → [{ id, root }]（仅返回存在的目录，去重）
 */
export function hostPackRoots(root, rawConfig = null) {
  if (!root) return [];
  const raw = rawConfig || readJsonSafe(join(root, CONFIG_NAME)) || {};
  const list = [].concat(raw.useHosts || []).map(x => String(x || '').trim()).filter(Boolean);
  if (!list.length) return [];
  const out = [], seen = new Set();
  for (const spec of list) {
    let found = null, id = spec;
    if (/^(\.|\/|~)/.test(spec)) {
      const abs = resolve(root, expandHome(spec));
      if (existsSync(abs)) { found = abs; id = readJsonSafe(join(abs, HOST_CONFIG_NAME))?.id || spec.replace(/\/+$/, '').split('/').pop(); }
    } else {
      const cands = [
        resolve(root, '..', '..', 'hosts', spec),
        resolve(root, '..', 'hosts', spec),
        join(USER_DIR, 'hosts', spec),
      ];
      found = cands.find(d => existsSync(d)) || null;
    }
    if (found && !seen.has(found)) { seen.add(found); out.push({ id, root: found }); }
  }
  return out;
}

/**
 * 供 promote 写入时解析目标宿主知识包目录（不存在时返回默认落盘路径以便自动创建）。
 * target 形如 "host:<宿主名>" 或显式路径。
 */
export function resolveHostPackTarget(root, target) {
  const s = String(target || '').trim();
  if (!s) throw new Error('缺目标：--to host:<宿主名> 或目录路径');
  if (s.startsWith('host:')) {
    const id = s.slice(5).trim();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`宿主包名只能是小写字母、数字和连字符：${id}`);
    const existing = hostPackRoots(root).find(h => h.id === id);
    if (existing) return existing;
    // 若项目位于 <data>/projects/<proj> 结构下，默认建在同级 <data>/hosts/<id>；否则建在 ~/.config/acceptkit/hosts/<id>
    const parentName = dirname(resolve(root)).split('/').pop();
    const defRoot = parentName === 'projects' ? resolve(root, '..', '..', 'hosts', id) : join(USER_DIR, 'hosts', id);
    return { id, root: defRoot };
  }
  const abs = resolve(root, expandHome(s));
  const id = readJsonSafe(join(abs, HOST_CONFIG_NAME))?.id || abs.replace(/\/+$/, '').split('/').pop();
  return { id, root: abs };
}

/** 读取某个 L1 宿主知识包的 host.json */
export function readHostPackConfig(hostRoot) {
  return readJsonSafe(join(hostRoot, HOST_CONFIG_NAME)) || {};
}

export function readConfig(root) {
  const f = join(root, CONFIG_NAME);
  if (!existsSync(f)) return { ...DEFAULT_CONFIG, _missing: true };
  let raw;
  try { raw = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { throw new Error(`${f} 不是合法 JSON：${e.message}`); }
  const packs = hostPackRoots(root, raw);
  // 合并顺序：L1 宿主知识包（按 useHosts 声明顺序）→ L2 项目自身配置覆盖
  const mergedHosts = {};
  const mergedReasons = new Map();
  const mergedMarkers = new Map();
  for (const hp of packs) {
    const hc = readHostPackConfig(hp.root);
    for (const [hid, hdef] of Object.entries(hc.hosts || {})) mergedHosts[hid] = { ...(mergedHosts[hid] || {}), ...hdef };
    for (const r of hc.gate?.reasons || []) if (r?.id) mergedReasons.set(r.id, { ...r, _from: `host:${hp.id}` });
    for (const m of hc.apparatus?.markers || []) if (m?.match) mergedMarkers.set(m.match, m);
  }
  for (const [hid, hdef] of Object.entries(raw.hosts || {})) mergedHosts[hid] = { ...(mergedHosts[hid] || {}), ...hdef };
  for (const r of raw.gate?.reasons || []) if (r?.id) mergedReasons.set(r.id, r);
  for (const m of raw.apparatus?.markers || []) if (m?.match) mergedMarkers.set(m.match, m);

  const gate = { ...DEFAULT_CONFIG.gate, ...(raw.gate || {}) };
  if (mergedReasons.size) gate.reasons = [...mergedReasons.values()];
  const apparatus = raw.apparatus || mergedMarkers.size
    ? { ...(raw.apparatus || {}), ...(mergedMarkers.size ? { markers: [...mergedMarkers.values()] } : {}) }
    : undefined;
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    gate,
    hosts: mergedHosts,
    ...(apparatus ? { apparatus } : {}),
    _hostPacks: packs,
  };
}

// pack.mjs 导出的钩子。约定见 docs/architecture.md「扩展模型」。缺哪个钩子，内核走通用路径或显式报缺。
export async function loadPack(root, config) {
  const rel = config.pack || 'pack.mjs';
  const f = join(root, rel);
  if (!existsSync(f)) return { _none: true };
  const mod = await import(pathToFileURL(f).href);
  return { ...(mod.default || {}), ...mod };
}

let cached = null;
export async function loadProject(opts = {}) {
  if (cached) return cached;
  const { root, via } = resolveProjectRoot(opts);
  if (!root) { cached = { root: null, via: null, config: { ...DEFAULT_CONFIG }, pack: { _none: true } }; return cached; }
  const config = readConfig(root);
  const pack = await loadPack(root, config);
  const cacheDir = join(root, '.acceptkit');
  cached = { root, via, config, pack, cacheDir };
  return cached;
}

export function ensureCacheDir(p) { mkdirSync(p.cacheDir, { recursive: true }); return p.cacheDir; }
