// drive 带端口时必须声明设备，端口不在那台上就不点（同机两台模拟器时端口会落到别人那台）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const BIN = join(import.meta.dirname, '..', 'bin', 'acceptkit.mjs');
test('drive：iOS 带端口、没人在听的端口直接拒，不执行驱动命令', () => {
  const home = mkdtempSync(join(tmpdir(), 'acceptkit-drive-home-'));
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-drive-proj-'));
  for (const d of ['cases', 'runs', 'state', 'knowledge/settings/ios']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'acceptkit.project.json'), JSON.stringify({ name: 'demo', hosts: { app: { ios: { bundle: 'com.example.app' } } } }));
  const env = { ...process.env, HOME: home, ACCEPTKIT_PROJECT: dir };
  const ak = (...a) => spawnSync(process.execPath, [BIN, ...a], { cwd: dir, encoding: 'utf8', env });
  const r = ak('drive', 'tap', '--platform', 'ios', '--port', '1', '--text', 'x', '--device', 'X');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /端口 1 没有 app 在听/);
});
