// web 适配层不许抢用户的焦点：Page.bringToFront 在 macOS 上会激活 Chrome 窗口。
// 来由：12-08 跑分时每次 observe / 截图前都切前台，4 个执行者反复抢走用户正在用的窗口。后台出帧靠 eval 期间的出帧泵
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
test('适配层和内核里没有切前台的调用', () => {
  for (const dir of ['adapters/web', 'core', 'bin']) for (const f of readdirSync(join(ROOT, dir)).filter(x => x.endsWith('.mjs'))) {
    const code = readFileSync(join(ROOT, dir, f), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
    assert.doesNotMatch(code, /['"]Page\.bringToFront['"]|Target\.activateTarget/, `${dir}/${f}`);
  }
});
