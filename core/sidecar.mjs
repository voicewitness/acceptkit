// 外挂观测（sidecar）：从被测 app 外部、在运行时把探针挂进进程（目前支持 frida），不改安装包。
//
// 只给用例明确要求的场景用。默认用例不该用它：注入本身会改变被测进程（钩子顺序、时序、反调试的反应），
// 读到的东西只在「同一次会话里阳性对照也成立」时才算数。所以：
//   1. 用例顶层要声明 sidecar：谁要求的、原话、为什么界面 / 日志 / 诊断都看不到、用哪个工具、阳性对照是哪条断言；
//   2. 断言写 via: "sidecar"，没声明的用例写了就拦（Q48）；
//   3. acceptkit sidecar start 只给声明过的用例的运行开会话，会话元数据（工具版本、pid、脚本指纹、起止时刻、
//      有没有中途断开）和原始输出一起落进运行目录，observe 的 sidecar-log 执行器只读这些文件。
//
// 踩过的坑（都在这里处理掉，不让用例作者再踩）：
//   - frida 17 的 Python API 加载的脚本没有 ObjC / Java 桥，CLI 才自带；CLI 的 -q 载入即退出 —— 用 stdin 保持 REPL；
//   - CLI 输出带 ANSI 颜色码，落盘前剥掉，不然 grep / 引用原文对不上；
//   - 稳定性类结论要单次连续会话：多段附加拼起来不算（会话元数据里记 detached，判据可以直接读）。
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, basename, isAbsolute, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { readUserConfig } from './project.mjs';

export const SIDECAR_TOOLS = ['frida'];
export const SIDECAR_DECL_KEYS = ['tool', 'requested_by', 'quote', 'why', 'positive_control'];
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const ID = /^[a-z0-9][a-z0-9-]*$/;

/** 用例层的声明检查（Q48 用）：返回 [{ at, msg }] */
// observe 读会话时给出的字段（observeSidecarLog 的 data）；判据 pick 只能落在这些上，写错会静默读成空值
export const SIDECAR_READ_FIELDS = ['session', 'tool_version', 'pid', 'started_at', 'ended_at', 'duration_s', 'attached', 'detached', 'exited_cleanly', 'script_error', 'line_count', 'count', 'matches', 'numbers', 'first', 'last', 'increase'];

export function sidecarCaseIssues(c, expectList) {
  const out = [];
  const uses = expectList.filter(e => e.via === 'sidecar');
  const d = c.sidecar;
  if (!d) {
    for (const e of uses) out.push({ at: e.id, msg: '写了 via=sidecar，但用例没有声明 sidecar（外挂观测只给明确要求的场景用：顶层写 sidecar.requested_by / quote / why / tool / positive_control）' });
    return out;
  }
  if (typeof d !== 'object' || Array.isArray(d)) return [{ at: 'sidecar', msg: 'sidecar 要是对象：{ tool, requested_by, quote, why, positive_control }' }];
  for (const k of Object.keys(d)) if (!SIDECAR_DECL_KEYS.includes(k)) out.push({ at: 'sidecar', msg: `sidecar 里不认识的字段 ${k}` });
  if (!SIDECAR_TOOLS.includes(d.tool)) out.push({ at: 'sidecar', msg: `sidecar.tool 只能是 ${SIDECAR_TOOLS.join(' / ')}` });
  if (!String(d.requested_by || '').trim()) out.push({ at: 'sidecar', msg: 'sidecar.requested_by 没写：谁明确要求用外挂观测' });
  if (!String(d.quote || '').trim()) out.push({ at: 'sidecar', msg: 'sidecar.quote 没写：要求方的原话' });
  if (!String(d.why || '').trim()) out.push({ at: 'sidecar', msg: 'sidecar.why 没写：为什么界面、日志、诊断口都看不到，非注入不可' });
  if (!uses.length) out.push({ at: 'sidecar', msg: '声明了 sidecar，却没有一条断言写 via=sidecar：不用就删掉声明' });
  for (const e of uses) for (const ch of (e.observe?.checks || [])) {
    const root = String(ch.pick || '').split('.')[0];
    if (root && !SIDECAR_READ_FIELDS.includes(root)) out.push({ at: e.id, msg: `判据 pick=${ch.pick} 在会话读数里没有：直接写字段名，可用 ${SIDECAR_READ_FIELDS.join(' / ')}（不加 read. 前缀）` });
  }
  const pc = d.positive_control && expectList.find(e => e.id === d.positive_control);
  if (!d.positive_control) out.push({ at: 'sidecar', msg: 'sidecar.positive_control 没写：哪条断言是阳性对照（一个必然会触发的调用，探针计数要随它变化）' });
  else if (!pc) out.push({ at: 'sidecar', msg: `sidecar.positive_control 指的断言 ${d.positive_control} 不在这条用例里` });
  else if (pc.via !== 'sidecar') out.push({ at: 'sidecar', msg: `阳性对照 ${pc.id} 要走同一条外挂观测通道（via=sidecar），不然证明不了探针挂上了` });
  return out;
}

/** 声明是否可用（开会话前的闸）：不可用返回原因 */
export function sidecarGate(c, expectList) {
  if (!c?.sidecar) return `用例 ${c?.case || '?'} 没有声明 sidecar：外挂观测只给明确要求的用例用，默认不开`;
  const bad = sidecarCaseIssues(c, expectList);
  return bad.length ? `用例 ${c.case} 的 sidecar 声明不完整：\n${bad.map(x => `   · ${x.at}：${x.msg}`).join('\n')}` : null;
}

// frida 客户端常装在独立 venv 里、不在 PATH 上；新会话不带环境变量，只靠 PATH 会误报「本机没有 frida」。
// 顺序：ACCEPTKIT_FRIDA（临时覆盖）→ 本机偏好 tools.frida（acceptkit prefs set tools.frida <路径>）→ PATH
const expandHome = p => (p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
export function fridaSource() {
  if (process.env.ACCEPTKIT_FRIDA) return { bin: expandHome(process.env.ACCEPTKIT_FRIDA), via: '环境变量 ACCEPTKIT_FRIDA' };
  const pref = readUserConfig().prefs?.tools?.frida;
  if (pref) return { bin: expandHome(pref), via: '本机偏好 tools.frida' };
  return { bin: 'frida', via: 'PATH' };
}
export const fridaBin = () => fridaSource().bin;
const FRIDA_HINT = '装了 frida-tools 的话，登记一次：acceptkit prefs set tools.frida <那个 frida 的路径>（同目录的 python3 要带 frida 模块）';
const fridaWhere = bin => { const s = fridaSource(); return s.bin === bin ? `按${s.via}找的 ${bin}` : bin; };

export function toolVersion(bin = fridaBin()) {
  const q = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 30_000 });
  return q.status === 0 ? q.stdout.trim() : null;
}

/** 找被测进程：iOS 模拟器经 launchctl 按 bundle 找；Android 经 adb pidof。返回 { pid, deviceArgs, how } 或 { error } */
export function resolveTarget({ platform, udid, address, bundle, adbBin = 'adb', fridaRemote = null }) {
  if (platform === 'ios') {
    if (!udid || !bundle) return { error: '缺模拟器 udid 或 bundle id' };
    const q = spawnSync('xcrun', ['simctl', 'spawn', udid, 'launchctl', 'list'], { encoding: 'utf8', timeout: 60_000 });
    if (q.status !== 0) return { error: `读不了模拟器进程表：${(q.stderr || '').trim().slice(0, 200)}（这里只支持模拟器；真机要另配 frida 的设备参数）` };
    const line = q.stdout.split('\n').find(l => l.split('\t')[2]?.startsWith(`UIKitApplication:${bundle}[`));
    const pid = line && Number(line.split('\t')[0]);
    if (!pid) return { error: `${bundle} 没在模拟器 ${udid} 上跑：先启动 app` };
    return { pid, deviceArgs: [], how: `xcrun simctl spawn ${udid} launchctl list → ${line.trim()}` };
  }
  if (platform === 'android') {
    if (!address || !bundle) return { error: '缺设备地址或包名' };
    const q = spawnSync(adbBin, ['-s', address, 'shell', 'pidof', bundle], { encoding: 'utf8', timeout: 30_000 });
    const pids = (q.stdout || '').trim().split(/\s+/).filter(Boolean).map(Number);
    if (!pids.length) return { error: `${bundle} 没在 ${address} 上跑：先启动 app` };
    // 多进程 app：pidof 会给出主进程和子进程；主进程的 cmdline 恰好是包名
    let pid = pids[0];
    if (pids.length > 1) for (const p of pids) {
      const cl = spawnSync(adbBin, ['-s', address, 'shell', 'cat', `/proc/${p}/cmdline`], { encoding: 'utf8', timeout: 15_000 }).stdout || '';
      if (cl.replace(/\0/g, '').trim() === bundle) { pid = p; break; }
    }
    // fridaRemote：frida-server 经 TCP 端点可达（设备的 adb 不放行端口转发时，由项目自己的隧道映射到本机）
    return { pid, deviceArgs: fridaRemote ? ['-H', fridaRemote] : ['-D', address], how: `adb -s ${address} shell pidof ${bundle} → ${pids.join(' ')}（取主进程 ${pid}）` };
  }
  return { error: `外挂观测还不支持平台 ${platform}` };
}

/** Android：frida-server 是否在跑（frida-ps 能连上） */
export function serverReachable(address, bin = fridaBin(), fridaRemote = null) {
  // 用 frida 的 Python 模块列进程，不用 frida-ps：frida-ps 没有终端时（被 node 拉起、输出走管道）
  // 报 ValueError: file descriptor cannot be a negative integer，连得上也判成连不上（2026-12-10 实测）
  const dir = dirname(bin);
  const py = dir !== '.' && existsSync(join(dir, 'python3')) ? join(dir, 'python3') : 'python3';
  const pick = fridaRemote ? 'd=frida.get_device_manager().add_remote_device(sys.argv[1])' : 'd=frida.get_device(sys.argv[1], timeout=10)';
  const q = spawnSync(py, ['-I', '-c', `import sys,frida; ${pick}; print(len(d.enumerate_processes()))`, fridaRemote || address],
    { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (q.error?.code === 'ENOENT') return `找不到 ${py}（${fridaWhere(bin)}）：${FRIDA_HINT}`;
  if (q.error?.code === 'ETIMEDOUT' || q.signal) return `列 ${address} 上的进程 60 秒没返回（设备忙或 server 卡住）`;
  if (q.status === 0 && Number(q.stdout.trim()) > 0) return null;
  if (/No module named .?frida/.test(q.stderr || '')) return `${py} 里没有 frida 模块（${fridaWhere(bin)}；不等于本机没装 frida）：${FRIDA_HINT}`;
  return (q.stderr || q.stdout || '').trim().split('\n').pop() || `退出码 ${q.status}`;
}

const sessDir = runDir => join(runDir, 'evidence', 'sidecar');
const sessFile = (runDir, id) => join(sessDir(runDir), `${id}.session.json`);
export const sessionLog = id => `evidence/sidecar/${id}.log`;

export function listSessions(runDir) {
  const d = sessDir(runDir);
  if (!existsSync(d)) return [];
  return readdirSync(d).filter(f => f.endsWith('.session.json')).map(f => JSON.parse(readFileSync(join(d, f), 'utf8')));
}

/**
 * 开一次会话：后台起 frida CLI（stdin 保持 seconds 秒后发 exit），原始输出写 <id>.raw，元数据写 <id>.session.json。
 * 会话一开就脱离当前命令，期间由执行者去做操作；结束后 sidecar stop 收尾。
 */
export function startSession({ runDir, id, script, seconds, target, platform, device, bundle, projectRoot, bin = fridaBin() }) {
  if (!ID.test(id)) return { error: `会话名只能用小写字母、数字、连字符：${id}` };
  if (existsSync(sessFile(runDir, id))) return { error: `会话 ${id} 已经有了：换个名字，或看 acceptkit sidecar status` };
  const sp = isAbsolute(script) ? script : resolve(projectRoot, script);
  if (!existsSync(sp)) return { error: `探针脚本不在：${script}（相对项目目录）` };
  const secs = Number(seconds);
  if (!(secs >= 5 && secs <= 3600)) return { error: '--seconds 要在 5–3600 之间' };
  const version = toolVersion(bin);
  if (!version) return { error: `找不到 frida（${fridaWhere(bin)}；不等于本机没装，可能装在不在 PATH 上的 venv 里）：${FRIDA_HINT}` };
  mkdirSync(sessDir(runDir), { recursive: true });
  const raw = join(sessDir(runDir), `${id}.raw`);
  const fd = openSync(raw, 'w');
  const cmd = `(sleep ${secs}; echo exit) | ${JSON.stringify(bin)} ${target.deviceArgs.map(a => JSON.stringify(a)).join(' ')} -p ${target.pid} -l ${JSON.stringify(sp)}`;
  const child = spawn('bash', ['-c', cmd], { detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  const meta = {
    id, tool: 'frida', tool_version: version, platform, device, bundle, pid: target.pid, pid_how: target.how,
    script: script, script_sha256: createHash('sha256').update(readFileSync(sp)).digest('hex'),
    planned_seconds: secs, started_at: new Date().toISOString(), runner_pid: child.pid, cmd,
    log: sessionLog(id), state: 'running',
  };
  writeFileSync(sessFile(runDir, id), JSON.stringify(meta, null, 2));
  return { meta };
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** 收尾：等会话自己结束（或 --now 立刻结束），剥颜色码、加会话头写成 <id>.log，判有没有中途断开 */
export function finishSession({ runDir, id, now = false, waitMs = 0 }) {
  const f = sessFile(runDir, id);
  if (!existsSync(f)) return { error: `没有会话 ${id}` };
  const meta = JSON.parse(readFileSync(f, 'utf8'));
  if (meta.state === 'done') return { meta };
  const deadline = Date.now() + waitMs;
  while (alive(meta.runner_pid) && !now && Date.now() < deadline) spawnSync('sleep', ['1']);
  if (alive(meta.runner_pid)) {
    if (!now) return { error: `会话 ${id} 还在跑（计划 ${meta.planned_seconds} 秒，${meta.started_at} 开始）：到点再收，或 --now 提前结束`, running: true };
    try { process.kill(-meta.runner_pid, 'SIGTERM'); } catch { try { process.kill(meta.runner_pid, 'SIGTERM'); } catch { /* 已结束 */ } }
    meta.stopped_early = true;
  }
  const raw = join(sessDir(runDir), `${id}.raw`);
  const text = existsSync(raw) ? readFileSync(raw, 'utf8').replace(ANSI, '').replace(/\r/g, '') : '';
  const lines = text.split('\n');
  const detachedLine = lines.find(l => /Process terminated|Process crashed|Target process terminated|detached|Failed to attach|unable to (attach|connect)/i.test(l));
  const scriptError = lines.find(l => /^\s*(Error|ReferenceError|TypeError|SyntaxError)\b/.test(l));
  meta.ended_at = new Date().toISOString();
  meta.state = 'done';
  meta.attached = /Attaching\.\.\./.test(text) && !/Failed to attach/i.test(text);
  meta.detached = !!detachedLine;
  if (detachedLine) meta.detached_line = detachedLine.trim().slice(0, 300);
  meta.script_error = scriptError ? scriptError.trim().slice(0, 300) : null;
  meta.exited_cleanly = /Thank you for using Frida!/.test(text) && !detachedLine;
  const head = [
    `# sidecar session ${id}`,
    `# tool: frida ${meta.tool_version}`,
    `# target: ${meta.platform} ${meta.device} ${meta.bundle} pid=${meta.pid}`,
    `# pid from: ${meta.pid_how}`,
    `# script: ${meta.script} sha256=${meta.script_sha256}`,
    `# started_at: ${meta.started_at}  ended_at: ${meta.ended_at}  planned_seconds: ${meta.planned_seconds}${meta.stopped_early ? '  (stopped early)' : ''}`,
    `# single continuous session: attached=${meta.attached} detached=${meta.detached} exited_cleanly=${meta.exited_cleanly} script_error=${meta.script_error ?? 'none'}`,
    '',
  ];
  writeFileSync(join(runDir, meta.log), head.join('\n') + text);
  writeFileSync(f, JSON.stringify(meta, null, 2));
  return { meta };
}

/** observe 执行器 sidecar-log：读一次会话的落盘结果。params: session（必填）、pattern（可选正则，数匹配行）、last（可选正则，取最后一行匹配里的数字） */
export function observeSidecarLog(recipe, params, dir) {
  const id = params.session;
  if (!id) return { error: 'sidecar-log 要 params.session（会话名）' };
  const f = sessFile(dir, id);
  if (!existsSync(f)) return { error: `运行目录里没有会话 ${id}：先 acceptkit sidecar start` };
  const meta = JSON.parse(readFileSync(f, 'utf8'));
  if (meta.state !== 'done') return { error: `会话 ${id} 还没收尾：acceptkit sidecar stop --run <运行> --id ${id}` };
  const lines = readFileSync(join(dir, meta.log), 'utf8').split('\n');
  const data = { session: id, tool_version: meta.tool_version, pid: meta.pid, started_at: meta.started_at, ended_at: meta.ended_at,
    duration_s: meta.started_at && meta.ended_at ? Math.round((Date.parse(meta.ended_at) - Date.parse(meta.started_at)) / 1000) : null,
    attached: meta.attached, detached: meta.detached, exited_cleanly: meta.exited_cleanly, script_error: meta.script_error, line_count: lines.length };
  if (params.pattern) {
    const re = new RegExp(params.pattern);
    const m = lines.map((t, i) => ({ n: i + 1, text: t.slice(0, 400) })).filter(x => re.test(x.text));
    data.count = m.length; data.matches = m.slice(0, 200);
    if (params.number) {
      const nums = m.map(x => Number((new RegExp(params.number).exec(x.text) || [])[1])).filter(Number.isFinite);
      data.numbers = nums; data.first = nums[0] ?? null; data.last = nums[nums.length - 1] ?? null;
      data.increase = nums.length ? nums[nums.length - 1] - nums[0] : null;
    }
  }
  return { data, cmdLine: `读运行目录 ${meta.log}（会话元数据 evidence/sidecar/${basename(f)}）${params.pattern ? `，按 /${params.pattern}/ 数行` : ''}` };
}
