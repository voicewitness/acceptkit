// 外挂观测（sidecar）：只给声明过的用例用（Q48），会话落盘后由 sidecar-log 读
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sidecarCaseIssues, sidecarGate, observeSidecarLog, finishSession } from '../core/sidecar.mjs';

const decl = { tool: 'frida', requested_by: 'owner', quote: '这个场景要用外挂观测', why: '调用点在进程内，界面和日志都看不到', positive_control: 'P1' };
const exps = [{ id: 'P1', via: 'sidecar' }, { id: 'E1', via: 'sidecar' }, { id: 'E2', via: 'ui' }];

test('没声明 sidecar 的用例写 via=sidecar 被拦', () => {
  const bad = sidecarCaseIssues({ case: 'x' }, exps);
  assert.equal(bad.length, 2);
  assert.match(bad[0].msg, /没有声明 sidecar/);
  assert.match(sidecarGate({ case: 'x' }, exps), /没有声明 sidecar/);
});

test('完整声明通过；不用外挂观测的用例不受影响', () => {
  assert.deepEqual(sidecarCaseIssues({ case: 'x', sidecar: decl }, exps), []);
  assert.equal(sidecarGate({ case: 'x', sidecar: decl }, exps), null);
  assert.deepEqual(sidecarCaseIssues({ case: 'y' }, [{ id: 'E2', via: 'ui' }]), []);
});

test('声明缺原话、阳性对照不走同一通道都被拦', () => {
  const msgs = sidecarCaseIssues({ case: 'x', sidecar: { ...decl, quote: '', positive_control: 'E2' } }, exps).map(x => x.msg).join('\n');
  assert.match(msgs, /quote/);
  assert.match(msgs, /阳性对照 E2 要走同一条外挂观测通道/);
  assert.match(sidecarCaseIssues({ case: 'x', sidecar: { ...decl, positive_control: 'NOPE' } }, exps)[0].msg, /不在这条用例里/);
  assert.match(sidecarCaseIssues({ case: 'x', sidecar: { ...decl, tool: 'xposed' } }, exps)[0].msg, /tool 只能是/);
});

test('收尾剥颜色码、写会话头，sidecar-log 读出计数与是否断开', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ak-sidecar-'));
  mkdirSync(join(dir, 'evidence', 'sidecar'), { recursive: true });
  const meta = { id: 's1', tool: 'frida', tool_version: '17.0.0', platform: 'android', device: 'avd:x', bundle: 'com.example', pid: 42, pid_how: 'pidof',
    script: 'probes/a.js', script_sha256: 'abc', planned_seconds: 10, started_at: '2026-01-01T00:00:00Z', runner_pid: 2147483646, log: 'evidence/sidecar/s1.log', state: 'running' };
  writeFileSync(join(dir, 'evidence', 'sidecar', 's1.session.json'), JSON.stringify(meta));
  writeFileSync(join(dir, 'evidence', 'sidecar', 's1.raw'),
    'Attaching...\n\x1b[0;32mT1 count → 0 (delta 0)\x1b[0m\nT2 count → 4 (delta 4)\nT3 count → 9 (delta 5)\nexit\n\nThank you for using Frida!\n');
  const done = finishSession({ runDir: dir, id: 's1' });
  assert.equal(done.meta.attached, true);
  assert.equal(done.meta.detached, false);
  assert.equal(done.meta.exited_cleanly, true);
  const r = observeSidecarLog({}, { session: 's1', pattern: 'count →', number: 'count → (\\d+)' }, dir);
  assert.equal(r.data.count, 3);
  assert.equal(r.data.increase, 9);
  assert.equal(typeof r.data.duration_s, "number");
  assert.equal(r.data.detached, false);
});

test('中途断开会被记下；没收尾的会话不给读', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ak-sidecar-'));
  mkdirSync(join(dir, 'evidence', 'sidecar'), { recursive: true });
  const base = { id: 's2', tool_version: '17', platform: 'ios', device: 'U', bundle: 'b', pid: 1, pid_how: 'x', script: 's', script_sha256: 'h', planned_seconds: 5, started_at: 'T', runner_pid: 2147483646, log: 'evidence/sidecar/s2.log' };
  writeFileSync(join(dir, 'evidence', 'sidecar', 's2.session.json'), JSON.stringify({ ...base, state: 'running' }));
  assert.match(observeSidecarLog({}, { session: 's2' }, dir).error, /还没收尾/);
  writeFileSync(join(dir, 'evidence', 'sidecar', 's2.raw'), 'Attaching...\nProcess terminated\n');
  const done = finishSession({ runDir: dir, id: 's2' });
  assert.equal(done.meta.detached, true);
  assert.equal(observeSidecarLog({}, { session: 's2' }, dir).data.detached, true);
});

test('找不到 frida 时报清楚是哪个可执行文件、怎么指过去', async () => {
  const { serverReachable } = await import('../core/sidecar.mjs');
  const msg = serverReachable('emulator-0000', '/nonexistent/dir/frida');
  assert.match(msg, /没有 frida 模块|找不到/);
  assert.match(msg, /不等于本机没装/);
  assert.match(msg, /prefs set tools\.frida/);
});

test('frida 客户端按 环境变量 → 本机偏好 tools.frida → PATH 的顺序找', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const home = mkdtempSync(join(tmpdir(), 'ak-frida-'));
  const probe = env => JSON.parse(execFileSync(process.execPath, ['-e', "import('./core/sidecar.mjs').then(m => console.log(JSON.stringify(m.fridaSource())))"],
    { env: { PATH: process.env.PATH, HOME: home, ...env }, encoding: 'utf8' }));
  assert.equal(probe({}).via, 'PATH');
  mkdirSync(join(home, '.config', 'acceptkit'), { recursive: true });
  writeFileSync(join(home, '.config', 'acceptkit', 'config.json'), JSON.stringify({ prefs: { tools: { frida: '~/venv/bin/frida' } } }));
  assert.deepEqual(probe({}), { bin: join(home, 'venv/bin/frida'), via: '本机偏好 tools.frida' });
  assert.equal(probe({ ACCEPTKIT_FRIDA: '/x/frida' }).bin, '/x/frida');
});

test('外挂观测断言的判据字段写错（多了 read. 前缀）被拦下', async () => {
  const { sidecarCaseIssues, observeSidecarLog, SIDECAR_READ_FIELDS } = await import('../core/sidecar.mjs');
  const decl = { tool: 'frida', requested_by: 'owner', quote: '原话', why: '看不到', positive_control: 'S1' };
  const mk = pick => ({ sidecar: decl }, [{ id: 'S1', via: 'sidecar', observe: { checks: [{ pick, predicate: { eq: true } }] } }]);
  const bad = sidecarCaseIssues({ sidecar: decl }, [{ id: 'S1', via: 'sidecar', observe: { checks: [{ pick: 'read.attached', predicate: { eq: true } }] } }]);
  assert.ok(bad.some(x => /read\.attached.*不加 read\. 前缀/.test(x.msg)));
  const ok = sidecarCaseIssues({ sidecar: decl }, [{ id: 'S1', via: 'sidecar', observe: { checks: [{ pick: 'attached', predicate: { eq: true } }, { pick: 'increase', predicate: { gte: 1 } }] } }]);
  assert.deepEqual(ok, []);
  assert.ok(SIDECAR_READ_FIELDS.includes('exited_cleanly'));
});

test('设备声明了 frida 的 TCP 端点时走 -H，否则走 adb 设备通道 -D', async () => {
  const { resolveTarget } = await import('../core/sidecar.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'ak-fadb-'));
  const fake = join(dir, 'adb');
  writeFileSync(fake, '#!/bin/sh\necho 4242\n', { mode: 0o755 });
  const base = { platform: 'android', address: '127.0.0.1:5555', bundle: 'com.example.app', adbBin: fake };
  assert.deepEqual(resolveTarget(base).deviceArgs, ['-D', '127.0.0.1:5555']);
  const r = resolveTarget({ ...base, fridaRemote: '127.0.0.1:27100' });
  assert.equal(r.pid, 4242);
  assert.deepEqual(r.deviceArgs, ['-H', '127.0.0.1:27100']);
});

test('adb 网络设备号（host:port）认作 Android', async () => {
  const { platformOfUdid } = await import('../core/platform.mjs');
  assert.equal(platformOfUdid('127.0.0.1:5555'), 'android');
  assert.equal(platformOfUdid('192.0.2.10:5555'), 'android');
});
