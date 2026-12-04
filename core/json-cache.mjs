// 按文件 mtime+size 缓存解析好的 JSON。看板给每个需求算卡片时都要扫一遍全部运行的 result.json，
// 需求多、运行多时同一个文件一次生成里被读几十遍（12-01 实测 844 个运行，看板进程冷起 70s+，其中 45s 在重复读这些文件）。
// 文件一改 mtime/size 就变，缓存自然失效；返回的是共享对象，调用方不许改它。
import { readFileSync, statSync } from 'node:fs';

const MAX = 20000;
const cache = new Map();   // path → { m, s, v }

export function readJSONCached(f) {
  let st;
  try { st = statSync(f); } catch { cache.delete(f); return null; }
  const hit = cache.get(f);
  if (hit && hit.m === st.mtimeMs && hit.s === st.size) return hit.v;
  let v = null;
  try { v = JSON.parse(readFileSync(f, 'utf8')); } catch { /* 不是 JSON / 读到一半 */ }
  if (cache.size >= MAX) cache.delete(cache.keys().next().value);
  cache.set(f, { m: st.mtimeMs, s: st.size, v });
  return v;
}
