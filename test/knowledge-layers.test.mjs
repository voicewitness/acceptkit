// 用户知识分层（L0 本机 / L1 宿主知识包 hosts/<id> / L2 项目）端到端回归测试：
// 验证不同业务项目如何通过 useHosts / host use <host> 一步复用共享宿主知识、操作、构建设置与本机共享测试账号，
// 同时保证写口只落 L2 项目（不污染 L1）、机密绝不 promote 进共享包、脱敏覆盖全层级账号。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../core/project.mjs';
import { loadOpsScoped, loadRegistry } from '../core/ops.mjs';
import { find as findKnowledge } from '../core/knowledge.mjs';
import { effectiveSetting } from '../core/settings.mjs';
import { knowledgeSources, consultKnowledge } from '../core/research-knowledge.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'acceptkit.mjs');

test('L0/L1/L2 知识分层：host use 一步接入、就近覆盖、promote 沉淀与 #secret 防泄露护栏', () => {
  const ws = mkdtempSync(join(tmpdir(), 'acceptkit-layers-'));
  const fakeHome = join(ws, 'home');
  const hostDemo = join(ws, 'hosts', 'demo-app');
  const projAlpha = join(ws, 'projects', 'team-alpha');
  const projBeta = join(ws, 'projects', 'team-beta');

  for (const d of [
    join(fakeHome, '.config', 'acceptkit', 'settings', 'ios'),
    join(hostDemo, 'knowledge'),
    join(hostDemo, 'ops'),
    join(hostDemo, 'settings', 'ios'),
    join(projAlpha, 'knowledge'),
    join(projAlpha, 'ops'),
    join(projBeta, 'knowledge'),
    join(projBeta, 'ops'),
  ]) mkdirSync(d, { recursive: true });

  // L0 本机平台默认 driver 设置
  writeFileSync(join(fakeHome, '.config', 'acceptkit', 'settings', 'ios', 'driver.md'), [
    '# iOS · 驱动 App',
    '- 状态：已验证',
    '## 命令',
    '- ui-tree: `demo-driver tree -p 20100`',
    '',
  ].join('\n'));

  // L1 宿主知识包：hosts/demo-app
  writeFileSync(join(hostDemo, 'host.json'), JSON.stringify({
    id: 'demo-app',
    hosts: {
      'demo-app': {
        title: 'Demo 主 App',
        ios: { bundle: 'com.example.demoapp.ep' },
        android: { package: 'com.example.demoapp' },
      },
    },
    gate: {
      reasons: [
        { id: 'signature-mismatch', actions: ['uninstall'], when: '签名不一致', why: '先卸再装', purpose: '装包' },
      ],
    },
    research: {
      knowledge: [
        { id: 'demo-nav-map', doc: 'knowledge/notes.md', note: '宿主通用导航入口与 tab 位置' },
      ],
    },
  }, null, 2));

  writeFileSync(join(hostDemo, 'settings', 'ios', 'build.md'), [
    '# iOS · demo-app · 构建',
    '- 状态：已验证',
    '## 命令',
    '- run: `./scripts/build-demo-ios.sh`',
    '',
  ].join('\n'));

  writeFileSync(join(hostDemo, 'knowledge', 'notes.md'), [
    '# Demo App 导航',
    '- 首页顶部 tab 包含 Home / Feed / Store #demo #nav #已验证',
    '',
  ].join('\n'));

  writeFileSync(join(hostDemo, 'ops', 'registry.json'), JSON.stringify({
    ops: {
      'demo-open-store': {
        title: '打开商店 tab',
        why: '宿主通用商店入口',
        kind: 'act',
        platforms: {
          ios: { how: '点击顶部 Store tab', state: 'verified', source: 'demo host pack' },
        },
      },
    },
  }, null, 2));

  // L2 项目 A（team-alpha）与 L2 项目 B（team-beta，共享同一宿主包的另一业务项目）
  writeFileSync(join(projAlpha, 'acceptkit.project.json'), JSON.stringify({
    name: 'team-alpha',
    useHosts: ['demo-app'],
    gate: {
      allow: [],
      reasons: [{ id: 'residual-state', actions: ['clear'], when: 'mock 残留', why: '清基线', purpose: '还原' }],
    },
    research: {
      knowledge: [{ id: 'alpha-map', cmd: 'echo ok', note: '项目 A 私有查询入口' }],
    },
  }, null, 2));
  writeFileSync(join(projAlpha, 'knowledge', 'notes.md'), [
    '# 项目 A 私有知识',
    '- 内部调试口通过本地 20100 端口访问 #alpha #已验证',
    '- 浏览内容时若出现首次弹窗先点 Agree 再继续 #demo #nav #已确认',
    '- 临时测试口令：ExampleSecretPass99 #secret',
    '',
  ].join('\n'));
  writeFileSync(join(projAlpha, 'ops', 'registry.json'), JSON.stringify({
    ops: {
      'alpha-private-probe': {
        title: '项目 A 专属探测',
        why: '项目 A 私有观测',
        kind: 'observe',
        platforms: { ios: { exec: 'diag', state: 'verified', source: 'alpha' } },
      },
      'demo-scroll-feed': {
        title: '在首页上滑浏览内容',
        why: '触发真实浏览路径',
        kind: 'act',
        platforms: { ios: { how: '向上滑动 3 条内容', state: 'verified', source: 'alpha' } },
      },
    },
  }, null, 2));

  writeFileSync(join(projBeta, 'acceptkit.project.json'), JSON.stringify({
    name: 'team-beta',
    gate: { allow: [] },
  }, null, 2));

  const runAk = (proj, ...args) => spawnSync(process.execPath, [BIN, '--project', proj, ...args], {
    cwd: proj,
    encoding: 'utf8',
    env: { ...process.env, ACCEPTKIT_PROJECT: proj, HOME: fakeHome },
  });
  const ok = (proj, ...args) => { const r = runAk(proj, ...args); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}`); return r; };

  // 1. 新业务项目 team-beta 一条命令接入 demo-app 宿主包
  const useRes = ok(projBeta, 'host', 'use', 'demo-app');
  assert.match(useRes.stdout, /已接入宿主知识包 \[demo-app\].*1 条共享操作、1 条共享知识/);

  // 2. 配置合并：team-beta 自动获得 hosts.demo-app 与 signature-mismatch，但不混入 team-alpha 私有的 residual-state
  const bCfg = readConfig(projBeta);
  assert.equal(bCfg.hosts['demo-app']?.ios?.bundle, 'com.example.demoapp.ep');
  assert.ok(bCfg.gate.reasons.some(r => r.id === 'signature-mismatch'));
  assert.ok(!bCfg.gate.reasons.some(r => r.id === 'residual-state'), '不同 L2 项目配置不应互相污染');

  // 3. team-alpha 通过 promote 把通用知识与操作沉淀到 L1，team-beta 立即可见；#secret 禁止 promote
  const secretPromote = runAk(projAlpha, 'know', 'promote', 'notes.md:4', '--to', 'host:demo-app');
  assert.notEqual(secretPromote.status, 0, '带 #secret 的条目必须拒绝沉淀到共享宿主包');
  assert.match(secretPromote.stderr, /#secret/);

  ok(projAlpha, 'know', 'promote', 'notes.md:3', '--to', 'host:demo-app', '--move');
  ok(projAlpha, 'ops', 'promote', 'demo-scroll-feed', '--to', 'host:demo-app');

  // team-beta 立即查到刚沉淀的通用知识与操作，且看不到 team-alpha 私有的 alpha-private-probe
  const betaKnow = findKnowledge(projBeta, ['#demo']);
  assert.equal(betaKnow.length, 2, 'team-beta 应读到 L1 宿主包全部 2 条 #demo 知识');
  assert.ok(betaKnow.every(e => e.scope === 'host:demo-app'));

  const betaOps = loadOpsScoped(projBeta);
  assert.ok(betaOps.ops['demo-open-store'] && betaOps.ops['demo-scroll-feed'], 'team-beta 应自动复用 L1 操作');
  assert.equal(betaOps.sources.get('demo-scroll-feed'), 'host:demo-app');
  assert.equal(betaOps.ops['alpha-private-probe'], undefined, 'team-alpha 私有操作不应泄漏给 team-beta');

  // 4. L2 覆盖 L1 且写口不把 L1 拷进 L2 文件（元信息自动从 L1 继承，无需重复 --title/--why）
  ok(projBeta, 'ops', 'set', 'demo-open-store', '--platform', 'ios', '--how', '点业务专属入口', '--verified', 'beta 实测通过', '--source', 'beta');
  assert.equal(loadOpsScoped(projBeta).ops['demo-open-store'].platforms.ios.how, '点业务专属入口', 'L2 同名操作应覆盖 L1');
  assert.equal(loadRegistry(projBeta).ops['demo-scroll-feed'], undefined, '写 L2 不应把未修改的 L1 操作拷贝进 L2 registry.json');
  assert.equal(loadOpsScoped(projAlpha).ops['demo-open-store'].platforms.ios.how, '点击顶部 Store tab', 'team-beta 的 L2 覆盖不影响 team-alpha');

  // 5. 设置分层回退：build 命中 L1（hosts/demo-app），driver 命中 L0（~/.config/acceptkit）
  const prevHome = process.env.HOME;
  process.env.HOME = fakeHome;
  try {
    const bSet = effectiveSetting(projBeta, 'build', 'ios', 'demo-app');
    assert.equal(bSet.exists, true);
    assert.equal(bSet.scope, 'host:demo-app');
    assert.equal(bSet.commands.run, './scripts/build-demo-ios.sh');

    const rSrcs = knowledgeSources(projAlpha);
    assert.deepEqual(rSrcs.map(x => [x.id, x.at]), [['alpha-map', 'project'], ['demo-nav-map', 'host:demo-app']]);
    const hostDoc = consultKnowledge(projAlpha, 'D1', rSrcs.find(x => x.id === 'demo-nav-map'));
    assert.match(hostDoc.excerpt, /Home \/ Feed \/ Store/, 'L1 宿主包声明的相对路径 doc 应从宿主包目录读取，而不是误读 L2 项目目录');
    assert.doesNotMatch(hostDoc.excerpt, /内部调试口通过本地 20100 端口访问/, 'L1 宿主包 doc 不应误读 L2 项目私有条目');
  } finally {
    process.env.HOME = prevHome;
  }
  const setOut = ok(projBeta, 'setting', 'show').stdout;
  assert.match(setOut, /settings\/ios\/driver\.md（来自本机默认）.*动作：ui-tree/, 'L0 本机平台 driver 设置应可被任意项目直接命中');
  assert.match(setOut, /settings\/ios\/build\.md（来自宿主包 demo-app）.*动作：run/, 'L1 宿主包 build 设置应带宿主包来源标注');

  // 6. L0 本机宿主共享账号：在 team-alpha 录一次 --host demo-app，team-beta 直接读且自动脱敏
  ok(projAlpha, 'account', 'set', 'demo_std', '--host', 'demo-app', '--kind', 'standard', '--platform', 'ios', '--login', 'sms', '--field', 'phone=13800138000', '--by', 'owner');
  const gotPhone = ok(projBeta, 'account', 'get', 'demo_std', 'phone');
  assert.equal(gotPhone.stdout, '13800138000', 'team-beta 应直接共享 L0 host:demo-app 测试账号');
  const listOut = ok(projBeta, 'account', 'list').stdout;
  assert.match(listOut, /\[host:demo-app\]/, 'account list 应标出宿主共享来源');
  assert.doesNotMatch(listOut, /13800138000/, 'account list 绝不打印明文机密');

  // 验证子进程脱敏也覆盖 L0 宿主共享账号
  const maskCheck = spawnSync(process.execPath, ['-e', `
    import { mask } from './core/secrets.mjs';
    process.stdout.write(mask(process.argv[1], 'phone=13800138000'));
  `, projBeta], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, HOME: fakeHome } });
  assert.equal(maskCheck.stdout, 'phone=***', 'secrets.mask 必须遮蔽 L0 宿主共享账号机密字段');
});
