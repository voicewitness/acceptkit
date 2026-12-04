// 端口 → 监听它的 app 进程属于哪台模拟器。多台模拟器同时跑被测 App 时各占一个端口，
// 连错端口读到的、点到的是别人那台，而且看起来和正常结果一模一样。
// 一个端口可能有好几个进程在听（IPv4 / IPv6、端口复用），只看第一行会放过「别人那台也在听」。全部列出来，
// 只有一个、且是这台，才算这台的端口。不在模拟器里的进程记成 pid:<n>。
import { spawnSync } from 'node:child_process';

export function portOwnerSims(port) {
  if (!/^\d+$/.test(String(port))) return [];
  const l = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout || '';
  const pids = [...new Set(l.split('\n').slice(1).map(x => x.trim().split(/\s+/)[1]).filter(Boolean))];
  return [...new Set(pids.map(pid => {
    const cmd = spawnSync('ps', ['-o', 'command=', '-p', pid], { encoding: 'utf8' }).stdout || '';
    return /Devices\/([0-9A-F-]{36})\//.exec(cmd)?.[1] || `pid:${pid}`;
  }))];
}
export function portOwnerSim(port) { const o = portOwnerSims(port); return o.length === 1 && !o[0].startsWith('pid:') ? o[0] : null; }
/** 端口不是（只是）这台模拟器的 → 说明；是 → null */
export function portNotOf(port, udid) {
  const o = portOwnerSims(port);
  if (!o.length) return `端口 ${port || '(空)'} 没有 app 在监听，不是本 run 占用的 ${udid}`;
  if (o.length === 1 && o[0] === udid) return null;
  return `端口 ${port} 在 ${o.join(' / ')} 上监听，不是（只是）本 run 占用的 ${udid}：连上去读到的可能是别人那台的画面`;
}
