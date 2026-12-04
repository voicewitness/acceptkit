import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readJSONCached } from '../core/json-cache.mjs';

test('readJSONCached: 文件改了就读新内容，删了返回 null', () => {
  const d = mkdtempSync(join(tmpdir(), 'ak-jc-')), f = join(d, 'result.json');
  writeFileSync(f, '{"status":"todo"}');
  assert.equal(readJSONCached(f).status, 'todo');
  writeFileSync(f, '{"status":"pass!"}');
  utimesSync(f, new Date(), new Date(Date.now() + 5000));
  assert.equal(readJSONCached(f).status, 'pass!');
  rmSync(f);
  assert.equal(readJSONCached(f), null);
  rmSync(d, { recursive: true });
});
