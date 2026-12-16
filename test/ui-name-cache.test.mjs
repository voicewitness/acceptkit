// 界面字缓存按提交记、只对没改过的文件作数：被测仓有未提交改动时不整仓重搜，改动里加的 / 删的字照样认得对。
// 12-07 实测：大仓常年有一两处没提交的改动，原来一有改动就整仓重搜，看板上批准评审单两分钟没反应。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const git = (dir, ...a) => assert.equal(spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).status, 0);
// 每一步换一个新进程：进程里会记住仓的状态，真实场景是每次点击一个新进程
const states = (repo, cache, names) => {
  const code = `import { uiNameStates } from ${JSON.stringify(new URL('../core/trigger-consult.mjs', import.meta.url).href)};
    console.log(JSON.stringify(Object.fromEntries(uiNameStates([{ path: ${JSON.stringify(repo)} }], ${JSON.stringify(names)}, ${JSON.stringify(cache)}))));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout);
};

test('有未提交改动也用缓存；改动里加的字认得到，改动里删掉的字不再算找到', () => {
  const repo = mkdtempSync(join(tmpdir(), 'acceptkit-uiname-')), cache = join(repo, '..', `${repo.split('/').pop()}-cache.json`);
  git(repo, 'init', '-q'); git(repo, 'config', 'user.email', 't@example.com'); git(repo, 'config', 'user.name', 't');
  writeFileSync(join(repo, 'a.json'), '{"t":"首页问候"}'); writeFileSync(join(repo, 'b.json'), '{"t":"设置入口"}'); writeFileSync(join(repo, 'c.json'), '{}');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'x');
  writeFileSync(join(repo, 'c.json'), '{"t":"新加的按钮"}');               // 未提交：加了一个字
  assert.deepEqual(states(repo, cache, ['首页问候', '设置入口', '新加的按钮', '没有的字']), { 首页问候: 'found', 设置入口: 'found', 新加的按钮: 'found', 没有的字: 'missing' });
  const c = JSON.parse(readFileSync(cache, 'utf8'))[repo];
  assert.deepEqual(c.dirty, ['c.json']); assert.deepEqual(c.found['首页问候'], ['a.json']); assert.ok(c.absent.includes('新加的按钮'), '只在改过的文件里出现的字不记成提交里有');
  writeFileSync(join(repo, 'b.json'), '{}');                               // 未提交：删掉一个字
  assert.deepEqual(states(repo, cache, ['首页问候', '设置入口', '新加的按钮']), { 首页问候: 'found', 设置入口: 'missing', 新加的按钮: 'found' });
  git(repo, 'checkout', '--', 'c.json', 'b.json');                          // 改动撤回：回到提交的样子
  assert.deepEqual(states(repo, cache, ['设置入口', '新加的按钮']), { 设置入口: 'found', 新加的按钮: 'missing' });
});

test('仓查不了 → unknown，不写缓存', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acceptkit-uiname-nogit-')), cache = join(dir, 'cache.json');
  assert.deepEqual(states(dir, cache, ['首页']), { 首页: 'unknown' });
  assert.throws(() => readFileSync(cache));
});
