// 起模拟器前的两道判断：内存不够就排队；卡死的残留进程按开机超时判（2026-12-07）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryPlan, bootNeedMb, etimeToSec } from '../adapters/android/device.mjs';

test('可用内存不够 ⇒ 排队，够 ⇒ 放行，读不到 ⇒ 放行', () => {
  assert.equal(memoryPlan({ availMb: 6000, needMb: bootNeedMb({ ram_mb: 8192 }) }).ok, false);
  assert.equal(memoryPlan({ availMb: 16000, needMb: bootNeedMb({ ram_mb: 8192 }) }).ok, true);
  assert.equal(memoryPlan({ availMb: null, needMb: 10240 }).ok, true);
  assert.equal(bootNeedMb(null), 4096 + 2048);
});

test('ps 的 etime 三种写法都折成秒', () => {
  assert.equal(etimeToSec('47:14'), 2834);
  assert.equal(etimeToSec('01:50:11'), 6611);
  assert.equal(etimeToSec('2-01:00:00'), 176400);
});

import { rebindDevice } from '../core/replay.mjs';
test('回放把缓存里上次那台的 --sim 换成本 run 的设备', () => {
  assert.deepEqual(rebindDevice(['shot', 'R', '--sim', 'emulator-5556', '--step', 'n1'], 'avd:X'), ['shot', 'R', '--sim', 'avd:X', '--step', 'n1']);
  assert.deepEqual(rebindDevice(['shot', '--sim=emulator-5556'], 'avd:X'), ['shot', '--sim=avd:X']);
  assert.deepEqual(rebindDevice(['adb', '--run', 'R'], null), ['adb', '--run', 'R']);
});
