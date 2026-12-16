import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const BIN = join(REPO, 'bin', 'acceptkit.mjs');

function makeGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  const git = args => execFileSync('git', ['-C', dir, ...args], {
    stdio: 'pipe',
    env: { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 't@example.com' },
  });
  git(['init', '-b', 'main']);
  writeFileSync(join(dir, 'README.md'), 'init\n');
  git(['add', '.']);
  git(['commit', '-m', 'init']);
  git(['checkout', '-b', 'feat/demo']);
  writeFileSync(join(dir, 'app.js'), 'export const x = 1;\n');
  git(['add', '.']);
  git(['commit', '-m', 'feat change']);
  return dir;
}

function makeProject(root, extraConfig = {}) {
  mkdirSync(join(root, 'cases'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, 'acceptkit.project.json'), JSON.stringify({
    name: 'demo-proj',
    gate: { allow: [] },
    hosts: {},
    ...extraConfig,
  }, null, 2));
}

function runCliAsync(args, { proj, cwd = proj, allowFail = false, env = {} } = {}) {
  return new Promise((ok, fail) => {
    const ch = spawn(process.execPath, [BIN, ...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ACCEPTKIT_PROJECT: proj, ...env },
    });
    let stdout = '', stderr = '';
    ch.stdout.on('data', d => { stdout += d; });
    ch.stderr.on('data', d => { stderr += d; });
    ch.on('close', code => {
      if (code !== 0 && !allowFail) return fail(new Error(`acceptkit ${args.join(' ')} failed (${code}):\n${stdout}\n${stderr}`));
      ok({ code: code ?? 1, stdout, stderr });
    });
  });
}

function runCli(args, { proj, cwd = proj, allowFail = false, env = {} } = {}) {
  try {
    const out = execFileSync(process.execPath, [BIN, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ACCEPTKIT_PROJECT: proj, ...env },
    });
    return { code: 0, stdout: out, stderr: '' };
  } catch (e) {
    if (!allowFail) throw new Error(`acceptkit ${args.join(' ')} failed (${e.status}):\n${e.stdout}\n${e.stderr}`);
    return { code: e.status ?? 1, stdout: String(e.stdout || ''), stderr: String(e.stderr || '') };
  }
}

test('1 worktree = 1 需求：同 worktree 历史已有需求时强拦截，owner 强确认后接替/并行并支持交接退役', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ak-dl-wt-'));
  try {
    const proj = join(tmp, 'proj');
    const wt1 = makeGitRepo(join(tmp, 'wt1'));
    makeProject(proj);

    // 1. 首次在该 worktree 建 iOS 需求 D1 成功并绑定 worktree
    const r1 = runCli(['plan', 'new', 'D1', '--title', '登录页改造验收', '--platform', 'ios', '--repo', `app=${wt1}`], { proj });
    assert.match(r1.stdout, /已绑定 worktree/);

    // 加一条旧用例到 D1，便于后续测交接退役
    writeFileSync(join(proj, 'cases', 'old-login.case.json'), JSON.stringify({
      case: 'old-login', title: '旧登录流', platform: 'ios',
      tree: [{ op: '打开登录页', expect: [{ id: 'E1', assert: '显示登录按钮' }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D1', '--surface', 'S1', '--change', '登录页', '--new', 'old-login', '--risk', '无法登录', '--uncovered', '无'], { proj });

    // 2. 同 worktree + 同平台试图另起 D2（无强确认）→ 硬拦截
    const r2 = runCli(['plan', 'new', 'D2', '--title', '登录页二次验收', '--platform', 'ios', '--repo', `app=${wt1}`], { proj, allowFail: true });
    assert.notEqual(r2.code, 0, '同 worktree 不允许静默新建第二个需求');
    assert.match(r2.stderr, /历史上已存在需求/);
    assert.match(r2.stderr, /D1/);

    // 3. 自签（--approved-by agent）→ 照样拒绝
    const rSelf = runCli(['plan', 'new', 'D2', '--title', '登录页二次验收', '--platform', 'ios', '--repo', `app=${wt1}`, '--supersedes', 'D1', '--approved-by', 'agent', '--quote', '我自己批的'], { proj, allowFail: true });
    assert.notEqual(rSelf.code, 0, '执行者不能自签分叉确认');

    // 4. 同 worktree + 不同平台（android）→ 放行（一端一单不误拦）
    const rAnd = runCli(['plan', 'new', 'D1-android', '--title', '登录页改造 Android', '--platform', 'android', '--repo', `app=${wt1}`], { proj });
    assert.equal(rAnd.code, 0);

    // 5. owner 强确认接替（--supersedes D1）→ D2 建出且 D1 自动关闭为 superseded
    const rSup = runCli(['plan', 'new', 'D2', '--title', '登录页新版验收', '--platform', 'ios', '--repo', `app=${wt1}`, '--supersedes', 'D1', '--approved-by', 'alice', '--quote', '用 D2 接替 D1，旧方案弃用'], { proj });
    assert.match(rSup.stdout, /D1 已关闭为「已被 D2 接替」/);

    // D1 进入终态，next 返回空卡片
    const nx1 = JSON.parse(runCli(['next', 'D1', '--json'], { proj }).stdout);
    assert.deepEqual(nx1.cards, [], '已接替需求不应再吐待办卡片');

    // D2 的 next 应出现 handover_due 卡片，要求交代 old-login 去向
    const nx2 = JSON.parse(runCli(['next', 'D2', '--json'], { proj }).stdout);
    const hoCard = nx2.cards.find(c => c.kind === 'handover_due');
    assert.ok(hoCard, '接替旧需求后应产出 handover_due 卡片');
    assert.deepEqual(hoCard.cases, ['old-login']);

    // 执行者登记 old-login 为 retired → 旧用例资产自动退役 + handover_due 消失
    runCli(['demand', 'handover', 'D1', '--case', 'old-login', '--action', 'retired', '--why', '旧交互已删，无需保留'], { proj });
    const oldCase = JSON.parse(readFileSync(join(proj, 'cases', 'old-login.case.json'), 'utf8'));
    assert.ok(oldCase.retired, 'handover retired 应同步退役旧用例资产');
    const nx2After = JSON.parse(runCli(['next', 'D2', '--json'], { proj }).stdout);
    assert.equal(nx2After.cards.some(c => c.kind === 'handover_due'), false, '全部旧用例落账后 handover_due 应清除');

    // 6. 关闭 D2 为 completed 后，同 worktree 历史仍有需求 → 再建 D3 仍需强确认
    runCli(['demand', 'close', 'D2', '--status', 'completed', '--by', 'alice', '--why', '本轮验收完成'], { proj });
    const rHist = runCli(['plan', 'new', 'D3', '--title', '同目录再开一单', '--platform', 'ios', '--repo', `app=${wt1}`], { proj, allowFail: true });
    assert.notEqual(rHist.code, 0, '同 worktree 即使历史需求已关闭，新建仍需 owner 强确认');
    assert.match(rHist.stderr, /D2/);

    // owner 强确认并行/再开（--confirm-new-demand）→ 放行
    const rPar = runCli(['plan', 'new', 'D3', '--title', '同目录再开一单', '--platform', 'ios', '--repo', `app=${wt1}`, '--confirm-new-demand', '--approved-by', 'alice', '--quote', '复用这个目录做二期改造', '--why', '一期已结案，二期复用同一目录'], { proj });
    assert.equal(rPar.code, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('断点无感续接：在 worktree 内不传需求号即可 acceptkit next / loop start 自动定位唯一活跃需求', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ak-dl-auto-'));
  try {
    const proj = join(tmp, 'proj');
    const wt1 = makeGitRepo(join(tmp, 'wt1'));
    makeProject(proj);

    runCli(['plan', 'new', 'D10', '--title', '支付流改造', '--platform', 'ios', '--repo', `app=${wt1}`], { proj });

    // 在 wt1 内直接跑 acceptkit next --json（不传 D10）
    const nx = JSON.parse(runCli(['next', '--json'], { proj, cwd: wt1 }).stdout);
    assert.equal(nx.demand, 'D10');
    assert.match(nx.located_by, /同 worktree/);
    assert.ok(Array.isArray(nx.cards));

    // 在 wt1 内直接跑 acceptkit loop start（不传 D10）
    const lp = JSON.parse(runCli(['loop', 'start'], { proj, cwd: wt1 }).stdout);
    assert.equal(lp.demand, 'D10');
    assert.match(lp.located_by, /同 worktree/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('外部知识 / API 需求识别：--ref、pack.resolveDemand、demandIdentity.command 与 webhook 统一过强确认闸', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ak-dl-ext-'));
  let srv = null;
  try {
    const proj = join(tmp, 'proj');
    const wtA = makeGitRepo(join(tmp, 'wtA'));
    const wtB = makeGitRepo(join(tmp, 'wtB'));
    const wtC = makeGitRepo(join(tmp, 'wtC'));
    makeProject(proj);

    // 1. 内置 --ref 匹配：不同 worktree 但同外部需求单号 → 强拦截
    runCli(['plan', 'new', 'D1', '--title', '需求一', '--repo', `app=${wtA}`, '--ref', 'ticket:1001'], { proj });
    const rRef = runCli(['plan', 'new', 'D2', '--title', '不同目录同需求单', '--repo', `app=${wtB}`, '--ref', 'ticket:1001'], { proj, allowFail: true });
    assert.notEqual(rRef.code, 0);
    assert.match(rRef.stderr, /同外部标识：ticket:1001/);

    // 2. pack.mjs 的 resolveDemand 钩子识别
    writeFileSync(join(proj, 'pack.mjs'), `
export async function resolveDemand(ctx) {
  if (ctx.title && ctx.title.includes('跨仓别名')) {
    return { sameAs: 'D1', refs: ['kb:alias-1'], why: '项目知识库判定与 D1 为同一需求' };
  }
  return null;
}
`);
    const rPack = runCli(['plan', 'new', 'D3', '--title', '跨仓别名验收', '--repo', `app=${wtB}`], { proj, allowFail: true });
    assert.notEqual(rPack.code, 0);
    assert.match(rPack.stderr, /项目知识库判定与 D1 为同一需求/);

    // demand locate 同样能通过 pack.resolveDemand 找到 D1
    const locPack = JSON.parse(runCli(['demand', 'locate', '--cwd', wtB, '--title', '跨仓别名验收', '--json'], { proj }).stdout);
    assert.equal(locPack.activeMatches[0]?.id, 'D1');

    // 清掉 pack.mjs，改测 demandIdentity.command
    rmSync(join(proj, 'pack.mjs'));
    const resolverScript = join(tmp, 'resolve.mjs');
    writeFileSync(resolverScript, `
let raw = '';
for await (const c of process.stdin) raw += c;
const ctx = JSON.parse(raw);
if (ctx.worktrees.some(w => w.endsWith('wtB'))) {
  process.stdout.write(JSON.stringify({ sameAs: 'D1', why: '外部脚本查到 wtB 属于 D1' }));
} else {
  process.stdout.write('{}');
}
`);
    makeProject(proj, { demandIdentity: { command: `${JSON.stringify(process.execPath)} ${JSON.stringify(resolverScript)}` } });
    const rCmd = runCli(['plan', 'new', 'D4', '--title', '脚本拦截', '--repo', `app=${wtB}`], { proj, allowFail: true });
    assert.notEqual(rCmd.code, 0);
    assert.match(rCmd.stderr, /外部脚本查到 wtB 属于 D1/);

    // 3. demandIdentity.webhook（真实本地 HTTP API）
    srv = createServer((req, res) => {
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => {
        const ctx = JSON.parse(body || '{}');
        res.writeHead(200, { 'content-type': 'application/json' });
        if (ctx.worktrees?.some(w => w.endsWith('wtC'))) {
          res.end(JSON.stringify({ sameAs: 'D1', refs: ['api:999'], why: '外部需求 API 判定 wtC 关联 D1' }));
        } else {
          res.end('{}');
        }
      });
    });
    await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
    const port = srv.address().port;
    makeProject(proj, { demandIdentity: { webhook: `http://127.0.0.1:${port}/resolve` } });

    const rHook = await runCliAsync(['plan', 'new', 'D5', '--title', '接口拦截', '--repo', `app=${wtC}`], { proj, allowFail: true });
    assert.notEqual(rHook.code, 0);
    assert.match(rHook.stderr, /外部需求 API 判定 wtC 关联 D1/);

    // 4. 外部解析器故障时降级放行（不锁死），仍走内置规则
    makeProject(proj, { demandIdentity: { command: 'exit 2' } });
    const rFailSafe = runCli(['plan', 'new', 'D6', '--title', '独立新需求', '--repo', `app=${wtC}`], { proj });
    assert.equal(rFailSafe.code, 0, '外部解析器失败不应把独立新需求锁死');
  } finally {
    if (srv) srv.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('同 worktree 历史双活跃需求：零人工点击自动对账收口 + 仅实质缩范围(dropped)问 owner + 看板零误导呈现', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ak-dl-dash-'));
  let srv = null;
  try {
    const proj = join(tmp, 'proj');
    const wt1 = makeGitRepo(join(tmp, 'wt1'));
    makeProject(proj);

    // 建两个共用同 worktree 的活跃需求（模拟历史遗留的 D14 + D63 场景）
    runCli(['plan', 'new', 'D1', '--title', '旧版需求', '--platform', 'ios', '--repo', `app=${wt1}`], { proj });
    writeFileSync(join(proj, 'cases', 'old-a.case.json'), JSON.stringify({
      case: 'old-a', title: '旧用例A', platform: 'ios',
      tree: [{ op: '步骤A', expect: [{ id: 'E1', assert: '结果A' }] }],
    }, null, 2));
    writeFileSync(join(proj, 'cases', 'old-b.case.json'), JSON.stringify({
      case: 'old-b', title: '旧用例B', platform: 'ios',
      tree: [{ op: '步骤B', expect: [{ id: 'E1', assert: '结果B' }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D1', '--surface', 'S1', '--change', '改动面', '--new', 'old-a,old-b', '--risk', '风险', '--uncovered', '无'], { proj });
    runCli(['plan', 'new', 'D2', '--title', '新版需求', '--platform', 'ios', '--repo', `app=${wt1}`, '--confirm-new-demand', '--approved-by', 'alice', '--quote', '先并行保留旧单再定', '--why', '测试同目录双活跃需求'], { proj });

    // 1. 仅较新需求 D2 收到 handover_due，旧需求 D1 不会反向收到（绝不互锁）
    const nxD2 = JSON.parse(runCli(['next', 'D2', '--json'], { proj }).stdout);
    const hoCard = nxD2.cards.find(c => c.kind === 'handover_due' && c.from === 'D1');
    assert.ok(hoCard, '较新需求 D2 应自动收到同 worktree 旧需求 D1 的对账卡');
    assert.deepEqual(hoCard.cases.sort(), ['old-a', 'old-b']);
    const nxD1 = JSON.parse(runCli(['next', 'D1', '--json'], { proj }).stdout);
    assert.equal(nxD1.cards.some(c => c.kind === 'handover_due'), false, '旧需求不应反向对账新需求');

    // 2. D1 看板页面直接告知「内部状态待自动整理收口，无需手动归档」，不显示虚假「执行者还在补评审单」也不逼用户点接替按钮
    const outHtml = join(proj, 'dashboard.html');
    execFileSync(process.execPath, [join(REPO, 'core', 'dashboard.mjs'), outHtml], {
      cwd: proj,
      env: { ...process.env, ACCEPTKIT_PROJECT: proj },
      stdio: 'pipe',
    });
    const html1 = readFileSync(outHtml, 'utf8');
    assert.match(html1, /内部状态待自动整理收口/);
    assert.match(html1, /前往 D2 →/);
    assert.doesNotMatch(html1, /执行者还在补评审单，补好会出现在上面让你批/, '无 AI 运行时绝不能误导说执行者还在补评审单');
    assert.doesNotMatch(html1, /标记为已由 D2 接替并归档/, '不应把理旧账的接替按钮甩给 owner');

    // 3. 执行者对账：old-a 标为 retired，old-b 标为 dropped（实质缩范围）→ D1 暂不自动关，D2 出现只问 old-b 差异的 attention 卡片
    runCli(['demand', 'handover', 'D1', '--for', 'D2', '--case', 'old-a', '--action', 'retired', '--why', '旧方案已删'], { proj });
    runCli(['demand', 'handover', 'D1', '--for', 'D2', '--case', 'old-b', '--action', 'dropped', '--why', '新版改为接口验证，不再做手势路径'], { proj });
    const nxD2Drop = JSON.parse(runCli(['next', 'D2', '--json'], { proj }).stdout);
    const dropCard = nxD2Drop.cards.find(c => c.kind === 'attention' && c.subject === 'handover_drop');
    assert.ok(dropCard, '存在 dropped 旧用例时应仅把该差异抛给 owner 确认');
    assert.deepEqual(dropCard.cases, ['old-b']);

    // 4. owner 在看板（通过 /decide action=answer）点同意放弃 old-b → 工具自动把 D1 收口归档为由 D2 接替！
    const prevAutoOpt = process.env.ACCEPTKIT_AUTO_OPTIMIZE;
    const prevAutoSpawn = process.env.ACCEPTKIT_AUTO_SPAWN;
    process.env.ACCEPTKIT_AUTO_OPTIMIZE = '0';
    process.env.ACCEPTKIT_AUTO_SPAWN = '0';
    try {
      const { startServer } = await import(join(REPO, 'core', 'server.mjs'));
      srv = await startServer({ roots: [proj], host: '127.0.0.1', port: 0 });
      const pid = srv.projects[0].id;
      const pageRes = await fetch(`${srv.url}/p/${pid}/`);
      const cookie = (pageRes.headers.get('set-cookie') || '').split(';')[0];
      assert.ok(cookie.includes('ak_decide='));

      const ansRes = await fetch(`${srv.url}/p/${pid}/decide`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: srv.url, cookie },
        body: JSON.stringify({ action: 'answer', demand: 'D2', key: 'handover_drop:D1:old-b', choice: 0, note: '同意放弃手势路径' }),
      });
      const ansJson = await ansRes.json();
      assert.equal(ansRes.status, 200, `owner 确认放弃应成功：${JSON.stringify(ansJson)}`);
    } finally {
      if (prevAutoOpt === undefined) delete process.env.ACCEPTKIT_AUTO_OPTIMIZE;
      else process.env.ACCEPTKIT_AUTO_OPTIMIZE = prevAutoOpt;
      if (prevAutoSpawn === undefined) delete process.env.ACCEPTKIT_AUTO_SPAWN;
      else process.env.ACCEPTKIT_AUTO_SPAWN = prevAutoSpawn;
    }

    // D1 已自动关闭为 superseded → D2，next 返回空，看板自动移进「已归档」
    const nxD1Closed = JSON.parse(runCli(['next', 'D1', '--json'], { proj }).stdout);
    assert.deepEqual(nxD1Closed.cards, [], '全部落账确认后 D1 应已自动归档');

    execFileSync(process.execPath, [join(REPO, 'core', 'dashboard.mjs'), outHtml], {
      cwd: proj,
      env: { ...process.env, ACCEPTKIT_PROJECT: proj },
      stdio: 'pipe',
    });
    const html2 = readFileSync(outHtml, 'utf8');
    assert.match(html2, /已归档（1）/);
    assert.match(html2, /此需求已由 <b>D2<\/b>/);
    assert.ok(existsSync(join(proj, 'state', 'demands.json')));
  } finally {
    if (srv?.server) srv.server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('零缩水自动归档：同 worktree 旧需求所有旧用例均为 retired/carried 时，工具自动归档旧单，全程零打扰 owner', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ak-dl-zero-'));
  try {
    const proj = join(tmp, 'proj');
    const wt1 = makeGitRepo(join(tmp, 'wt1'));
    makeProject(proj);

    runCli(['plan', 'new', 'D1', '--title', '旧版', '--platform', 'ios', '--repo', `app=${wt1}`], { proj });
    writeFileSync(join(proj, 'cases', 'old-only.case.json'), JSON.stringify({
      case: 'old-only', title: '旧用例', platform: 'ios',
      tree: [{ op: '步骤', expect: [{ id: 'E1', assert: '结果' }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D1', '--surface', 'S1', '--change', '旧面', '--new', 'old-only', '--risk', '风险', '--uncovered', '无'], { proj });
    runCli(['plan', 'new', 'D2', '--title', '新版', '--platform', 'ios', '--repo', `app=${wt1}`, '--confirm-new-demand', '--approved-by', 'alice', '--quote', '先建新单', '--why', '测试零缩水自动收口'], { proj });

    const r = JSON.parse(runCli(['demand', 'handover', 'D1', '--for', 'D2', '--case', 'old-only', '--action', 'retired', '--why', '已被新版覆盖，旧用例过时', '--json'], { proj }).stdout);
    assert.equal(r.auto_closed, true, '零缩水完成对账后应自动关闭旧需求');
    assert.equal(r.superseded_by, 'D2');

    const nx1 = JSON.parse(runCli(['next', 'D1', '--json'], { proj }).stdout);
    assert.deepEqual(nx1.cards, []);
    const nx2 = JSON.parse(runCli(['next', 'D2', '--json'], { proj }).stdout);
    assert.equal(nx2.cards.some(c => c.kind === 'handover_due' || c.subject === 'handover_drop'), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('内部状态自动优化（阶段 1 确定性收敛）：replaces 声明替换时 0 模型调用自动归档旧需求', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ak-opt-det-'));
  try {
    const proj = join(tmp, 'proj');
    const wt1 = makeGitRepo(join(tmp, 'wt1'));
    makeProject(proj);

    runCli(['plan', 'new', 'D1', '--title', '旧版', '--platform', 'ios', '--repo', `app=${wt1}`], { proj });
    writeFileSync(join(proj, 'cases', 'old-c1.case.json'), JSON.stringify({
      case: 'old-c1', title: '旧链路', platform: 'ios',
      tree: [{ op: '打开页面', expect: [{ id: 'E1', assert: '展示结果' }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D1', '--surface', 'S1', '--change', '旧面', '--new', 'old-c1', '--risk', '风险', '--uncovered', '无'], { proj });

    runCli(['plan', 'new', 'D2', '--title', '新版', '--platform', 'ios', '--repo', `app=${wt1}`, '--confirm-new-demand', '--approved-by', 'alice', '--quote', '先建新单', '--why', '测试确定性自动优化'], { proj });
    writeFileSync(join(proj, 'cases', 'new-c1.case.json'), JSON.stringify({
      case: 'new-c1', title: '新链路', platform: 'ios', replaces: ['old-c1'],
      tree: [{ op: '打开页面', expect: [{ id: 'E1', assert: '展示结果' }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D2', '--surface', 'S1', '--change', '新面', '--new', 'new-c1', '--risk', '风险', '--uncovered', '无'], { proj });

    const out = JSON.parse(runCli(['demand', 'optimize', '--no-semantic', '--json'], { proj }).stdout);
    assert.equal(out.deterministic.length, 1);
    assert.equal(out.deterministic[0].carriedByReplaces, 1);
    assert.equal(out.deterministic[0].autoClosed, true);

    const dm = JSON.parse(readFileSync(join(proj, 'state', 'demands.json'), 'utf8')).demands;
    assert.equal(dm.D1.status, 'superseded');
    assert.equal(dm.D1.superseded_by, 'D2');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('内部状态自动优化（阶段 2 后台语义对账）：无活跃 AI 时看板服务端自动整理，零缩水静默归档、有缩水只抛差异给 owner', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ak-opt-sem-'));
  let srv1 = null;
  let srv2 = null;
  try {
    const { startServer } = await import(join(REPO, 'core', 'server.mjs'));

    // 场景 A：零缩水（全部 carried，且用例使用嵌套 children 节点）→ 服务端后台自动收口 D1 → D2，零人工点击
    const projA = join(tmp, 'proj-a');
    const wtA = makeGitRepo(join(tmp, 'wt-a'));
    const judgeA = join(tmp, 'judge-a.mjs');
    writeFileSync(judgeA, `
      let input = '';
      process.stdin.on('data', d => { input += d; });
      process.stdin.on('end', () => {
        if (!input.includes('嵌套子步骤产出动作')) {
          console.error('missing nested children expect');
          process.exit(2);
        }
        console.log(JSON.stringify({
          relationship: 'supersedes',
          relationship_why: '同一功能的升级替代验收',
          items: [{ case: 'legacy-x', action: 'carried', target: 'modern-x', why: 'modern-x 已完整覆盖 legacy-x 的核心断言' }]
        }));
      });
    `);
    makeProject(projA, { optimize: { command: `${JSON.stringify(process.execPath)} ${JSON.stringify(judgeA)}` } });

    runCli(['plan', 'new', 'D1', '--title', '旧版A', '--platform', 'ios', '--repo', `app=${wtA}`], { proj: projA });
    writeFileSync(join(projA, 'cases', 'legacy-x.case.json'), JSON.stringify({
      case: 'legacy-x', title: '旧链路A', platform: 'ios',
      tree: [{ op: '冷启动', children: [{ op: '触发', expect: [{ id: 'E1', assert: '嵌套子步骤产出动作' }] }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D1', '--surface', 'S1', '--change', '旧面', '--new', 'legacy-x', '--risk', '风险', '--uncovered', '无'], { proj: projA });

    runCli(['plan', 'new', 'D2', '--title', '新版A', '--platform', 'ios', '--repo', `app=${wtA}`, '--confirm-new-demand', '--approved-by', 'alice', '--quote', '先建新单并行', '--why', '测试后台自动归档'], { proj: projA });
    writeFileSync(join(projA, 'cases', 'modern-x.case.json'), JSON.stringify({
      case: 'modern-x', title: '新链路A', platform: 'ios',
      tree: [{ op: '冷启动', children: [{ op: '触发', expect: [{ id: 'E1', assert: '嵌套子步骤产出动作' }] }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D2', '--surface', 'S1', '--change', '新面', '--new', 'modern-x', '--risk', '风险', '--uncovered', '无'], { proj: projA });

    srv1 = await startServer({ roots: [projA], host: '127.0.0.1', port: 0 });
    for (let i = 0; i < 60; i++) {
      const dm = JSON.parse(readFileSync(join(projA, 'state', 'demands.json'), 'utf8')).demands;
      if (dm.D1?.status === 'superseded') break;
      await new Promise(r => setTimeout(r, 100));
    }
    const dmA = JSON.parse(readFileSync(join(projA, 'state', 'demands.json'), 'utf8')).demands;
    assert.equal(dmA.D1.status, 'superseded', '后台自动优化应在零缩水时静默归档 D1');
    assert.equal(dmA.D1.superseded_by, 'D2');

    // 场景 B：存在真实 dropped → 不私自归档 D1，自动把 dropped 差异转成 D2 待 owner 确认项
    const projB = join(tmp, 'proj-b');
    const wtB = makeGitRepo(join(tmp, 'wt-b'));
    const judgeB = join(tmp, 'judge-b.mjs');
    writeFileSync(judgeB, `
      process.stdin.resume();
      process.stdin.on('end', () => {
        console.log(JSON.stringify({
          items: [{ case: 'legacy-y', action: 'dropped', why: '新版未覆盖真实手势触发路径，需 owner 确认是否放弃' }]
        }));
      });
    `);
    makeProject(projB, { optimize: { command: `${JSON.stringify(process.execPath)} ${JSON.stringify(judgeB)}` } });

    runCli(['plan', 'new', 'D1', '--title', '旧版B', '--platform', 'ios', '--repo', `app=${wtB}`], { proj: projB });
    writeFileSync(join(projB, 'cases', 'legacy-y.case.json'), JSON.stringify({
      case: 'legacy-y', title: '真实手势路径', platform: 'ios',
      tree: [{ op: '真实点击', expect: [{ id: 'E1', assert: '触发手势链路' }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D1', '--surface', 'S1', '--change', '旧面', '--new', 'legacy-y', '--risk', '风险', '--uncovered', '无'], { proj: projB });

    runCli(['plan', 'new', 'D2', '--title', '新版B', '--platform', 'ios', '--repo', `app=${wtB}`, '--confirm-new-demand', '--approved-by', 'alice', '--quote', '先建新单并行', '--why', '测试有缩水时抛给 owner'], { proj: projB });
    writeFileSync(join(projB, 'cases', 'modern-y.case.json'), JSON.stringify({
      case: 'modern-y', title: '接口模拟路径', platform: 'ios',
      tree: [{ op: '模拟注入', expect: [{ id: 'E1', assert: '接口命中' }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D2', '--surface', 'S1', '--change', '新面', '--new', 'modern-y', '--risk', '风险', '--uncovered', '无'], { proj: projB });

    srv2 = await startServer({ roots: [projB], host: '127.0.0.1', port: 0 });
    for (let i = 0; i < 60; i++) {
      const dm = JSON.parse(readFileSync(join(projB, 'state', 'demands.json'), 'utf8')).demands;
      if ((dm.D1?.handover || []).length > 0) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const dmB = JSON.parse(readFileSync(join(projB, 'state', 'demands.json'), 'utf8')).demands;
    assert.notEqual(dmB.D1.status, 'superseded', '存在未确认 dropped 时绝不能私自关闭旧需求');
    assert.equal(dmB.D1.handover[0].action, 'dropped');

    const nxD2 = JSON.parse(runCli(['next', 'D2', '--json'], { proj: projB }).stdout);
    assert.ok(nxD2.cards.some(c => c.kind === 'attention' && c.subject === 'handover_drop'), 'D2 应立即收到待 owner 确认的 dropped 差异卡');

    // 场景 C：同分支的两个独立特性需求（unrelated_parallel）→ 自动标记 parallel_peers，绝不互相误报 handover_due 或 dropped
    const projC = join(tmp, 'proj-c');
    const wtC = makeGitRepo(join(tmp, 'wt-c'));
    const judgeC = join(tmp, 'judge-c.mjs');
    writeFileSync(judgeC, `
      process.stdin.resume();
      process.stdin.on('end', () => {
        console.log(JSON.stringify({
          relationship: 'unrelated_parallel',
          relationship_why: '两个完全不同的功能模块共用同一分支',
          items: []
        }));
      });
    `);
    makeProject(projC, { optimize: { command: `${JSON.stringify(process.execPath)} ${JSON.stringify(judgeC)}` } });

    runCli(['plan', 'new', 'D1', '--title', '整版本回归', '--platform', 'ios', '--repo', `app=${wtC}`], { proj: projC });
    writeFileSync(join(projC, 'cases', 'reg-1.case.json'), JSON.stringify({
      case: 'reg-1', title: '回归主链路', platform: 'ios',
      tree: [{ op: '启动', expect: [{ id: 'E1', assert: '回归正常' }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D1', '--surface', 'S1', '--change', '回归', '--new', 'reg-1', '--risk', '风险', '--uncovered', '无'], { proj: projC });

    runCli(['plan', 'new', 'D2', '--title', '遥测缓存补回', '--platform', 'ios', '--repo', `app=${wtC}`, '--confirm-new-demand', '--approved-by', 'alice', '--quote', '独立小需求共用分支', '--why', '测试独立并行需求不误报'], { proj: projC });
    writeFileSync(join(projC, 'cases', 'tel-1.case.json'), JSON.stringify({
      case: 'tel-1', title: '遥测缓存', platform: 'ios',
      tree: [{ op: '切后台', expect: [{ id: 'E1', assert: '回传遥测' }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D2', '--surface', 'S1', '--change', '遥测', '--new', 'tel-1', '--risk', '风险', '--uncovered', '无'], { proj: projC });

    const optC = JSON.parse(runCli(['demand', 'optimize', '--json'], { proj: projC }).stdout);
    assert.equal(optC.semantic[0].relationship, 'unrelated_parallel');
    const dmC = JSON.parse(readFileSync(join(projC, 'state', 'demands.json'), 'utf8')).demands;
    assert.deepEqual(dmC.D1.parallel_peers, ['D2']);
    assert.deepEqual(dmC.D2.parallel_peers, ['D1']);
    assert.equal(dmC.D1.handover, undefined, '独立并行需求不应写入任何 handover/dropped');
    const nxC2 = JSON.parse(runCli(['next', 'D2', '--json'], { proj: projC }).stdout);
    assert.equal(nxC2.cards.some(c => c.kind === 'handover_due' || c.subject === 'handover_drop'), false);

    // 场景 D：老轮次只在 rounds[last].code 记了仓路径（rf.repos 为空）→ demandWorktrees 仍能识别并自动确定性收敛
    const projD = join(tmp, 'proj-d');
    const wtD = makeGitRepo(join(tmp, 'wt-d'));
    makeProject(projD);
    runCli(['plan', 'new', 'D1', '--title', '老轮次旧单', '--platform', 'android', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：仅靠 rounds.code 绑定'], { proj: projD });
    writeFileSync(join(projD, 'cases', 'shared-a.case.json'), JSON.stringify({
      case: 'shared-a', title: '共享用例', platform: 'android',
      tree: [{ op: '启动', expect: [{ id: 'E1', assert: '正常' }] }],
    }, null, 2));
    runCli(['plan', 'add-case', 'D1', '--surface', 'S1', '--change', '面1', '--new', 'shared-a', '--risk', '风险', '--uncovered', '无'], { proj: projD });
    runCli(['plan', 'new', 'D2', '--title', '老轮次新单', '--platform', 'android', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '夹具：仅靠 rounds.code 绑定'], { proj: projD });
    runCli(['plan', 'add-case', 'D2', '--surface', 'S1', '--change', '面1', '--reuse', 'shared-a', '--risk', '风险', '--uncovered', '无'], { proj: projD });
    mkdirSync(join(projD, 'state', 'rounds'), { recursive: true });
    for (const id of ['D1', 'D2']) {
      writeFileSync(join(projD, 'state', 'rounds', `${id}.json`), JSON.stringify({
        demand: id, repos: [],
        rounds: [{ id: 'R1', seq: 1, code: { app: { path: wtD, branch: 'feat/test' } } }],
      }, null, 2));
    }
    const optD = JSON.parse(runCli(['demand', 'optimize', '--no-semantic', '--json'], { proj: projD }).stdout);
    assert.equal(optD.deterministic.some(x => x.oldD === 'D1' && x.newD === 'D2' && x.autoClosed), true, 'rounds[last].code 共享同 worktree 且用例已全复用时应自动确定性归档 D1');
  } finally {
    if (srv1?.server) srv1.server.close();
    if (srv2?.server) srv2.server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('blocker 自动分流：外部账号限流误标 capability → 自动合并升级为 owner 决策卡；无 AI 时看板不撒谎', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'acceptkit-blk-opt-'));
  let srv;
  try {
    const proj = join(tmp, 'proj');
    makeProject(proj);

    // 假判官：外部限流判 needs_owner，纯工具定位问题判 executor_only
    const judgeScript = join(tmp, 'fake-blk-judge.mjs');
    writeFileSync(judgeScript, `
      import { readFileSync } from 'node:fs';
      const prompt = readFileSync(0, 'utf8');
      const m = prompt.match(/## 待分流的阻塞组\\n([\\s\\S]+)$/);
      const groups = JSON.parse(m[1]);
      const out = groups.map(g => {
        if (String(g.text).includes('访问太频繁')) {
          return {
            group_id: g.group_id,
            disposition: 'needs_owner',
            reason: '测试号被服务端登录限流，执行者无法自行解限或凭空拿新号',
            question: '测试号登录限流卡住 2 条验收，怎么处理？',
            why: '测试账号持续触发登录频率限制，执行者没有别的可用测试号，需要你决定换号、等限流解除或本轮接受缺口',
            options: [
              { label: '提供一个新的可用测试号继续重测', effect: '执行者立刻用新账号补完这 2 条验收' },
              { label: '等限流解除后再重测', effect: '先保留阻塞，明天再补测' },
              { label: '本轮接受这 2 条验不了，报告照实列出', effect: '不再重测这 2 条，直接按现状推进后续收尾' },
            ],
            recommend: '若手里有备用测试号建议换号补测；没有则选本轮接受验不了，避免空等',
          };
        }
        return {
          group_id: g.group_id,
          disposition: 'executor_only',
          reason: '按钮坐标需要执行者自行微调',
        };
      });
      process.stdout.write(JSON.stringify({ groups: out }));
    `);
    writeFileSync(join(proj, 'acceptkit.project.json'), JSON.stringify({
      name: 'demo',
      gate: { allow: ['demo'] },
      optimize: { command: `node ${JSON.stringify(judgeScript)}` },
    }, null, 2));

    runCli(['plan', 'new', 'D1', '--title', '登录页迁移验证', '--platform', 'ios', '--no-code', '--no-requirement', '夹具：没有需求原文', '--why', '测试阻塞分流'], { proj });
    for (const c of ['case-a', 'case-b', 'case-c']) {
      writeFileSync(join(proj, 'cases', `${c}.case.json`), JSON.stringify({
        case: c, title: `用例 ${c}`, platform: 'ios',
        tree: [{ op: '进入页面', expect: [{ id: 'E1', assert: '看到正常结果' }] }],
      }, null, 2));
    }
    runCli(['plan', 'add-case', 'D1', '--surface', 'S1', '--change', '登录态', '--new', 'case-a', '--new', 'case-b', '--new', 'case-c', '--risk', '风险', '--uncovered', '无'], { proj });
    runCli(['plan', 'approve', 'D1', '--by', 'alice', '--quote', '同意按此范围开测'], { proj });

    // 用真实 acceptkit run 生成 3 个运行记录并标成 blocked，再写入 3 条误标 capability 的阻塞
    const runIdOf = c => {
      const before = new Set(existsSync(join(proj, 'runs')) ? readdirSync(join(proj, 'runs')) : []);
      runCli(['run', c, '--demand', 'D1'], { proj });
      const dir = readdirSync(join(proj, 'runs')).find(d => !before.has(d));
      const rf = join(proj, 'runs', dir, 'result.json');
      const r = JSON.parse(readFileSync(rf, 'utf8'));
      r.results.E1 = { status: 'blocked', actual: '卡住', evidence: [] };
      writeFileSync(rf, JSON.stringify(r, null, 2));
      return dir;
    };
    const rA = runIdOf('case-a'), rB = runIdOf('case-b'), rC = runIdOf('case-c');
    mkdirSync(join(proj, 'state', 'blockers'), { recursive: true });
    writeFileSync(join(proj, 'state', 'blockers', 'D1.jsonl'), [
      { id: 'B1', demand: 'D1', case: 'case-a', expect: 'E1', run: rA, kind: 'capability', reported: false, text: '测试号登录返回访问太频繁，设备未登录', unlock: '限流解除或换备用测试号后重测' },
      { id: 'B2', demand: 'D1', case: 'case-b', expect: 'E1', run: rB, kind: 'capability', reported: false, text: '测试号登录返回访问太频繁，设备未登录', unlock: '限流解除或换备用测试号后重测' },
      { id: 'B3', demand: 'D1', case: 'case-c', expect: 'E1', run: rC, kind: 'capability', reported: false, text: '底部按钮坐标偏移点不中', unlock: '调整元素定位后重测' },
    ].map(x => JSON.stringify(x)).join('\n') + '\n');

    // 优化前看板（先关闭自动优化）：无 AI 在跑时绝不能撒谎说「执行者在处理，不用你做什么」
    const prevEnv = process.env.ACCEPTKIT_AUTO_OPTIMIZE;
    process.env.ACCEPTKIT_AUTO_OPTIMIZE = '0';
    let pid;
    try {
      const { startServer } = await import(join(REPO, 'core', 'server.mjs'));
      srv = await startServer({ roots: [proj], host: '127.0.0.1', port: 0 });
      pid = srv.projects[0].id;
      const boardBefore = await (await fetch(`${srv.url}/p/${pid}/panel?k=board:D1`)).text();
      assert.equal(boardBefore.includes('执行者正在处理，<b>不用你做什么</b>'), false, '无 AI 运行时不能撒谎说执行者在处理');
      assert.equal(boardBefore.includes('当前无 AI 在跑'), true, '无 AI 运行时应诚实说明当前无 AI 在跑');
    } finally {
      if (prevEnv === undefined) delete process.env.ACCEPTKIT_AUTO_OPTIMIZE;
      else process.env.ACCEPTKIT_AUTO_OPTIMIZE = prevEnv;
    }

    // 跑 demand optimize：外部限流 B1+B2 自动升级并合并成 1 张 owner 决策卡；B3 保持 capability 不打扰人
    const opt = JSON.parse(runCli(['demand', 'optimize', 'D1', '--json'], { proj }).stdout);
    assert.equal(opt.blockers.length, 1);
    assert.equal(opt.blockers[0].escalated.length, 1);
    assert.deepEqual(opt.blockers[0].escalated[0].blockerIds.sort(), ['B1', 'B2']);

    const rowsAfter = readFileSync(join(proj, 'state', 'blockers', 'D1.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    const b1 = rowsAfter.find(x => x.id === 'B1');
    const b2 = rowsAfter.find(x => x.id === 'B2');
    const b3 = rowsAfter.find(x => x.id === 'B3');
    assert.equal(b1.kind, 'dependency');
    assert.equal(b1.reported, true);
    assert.equal(b1.ask.question, '测试号登录限流卡住 2 条验收，怎么处理？');
    assert.equal(b2.kind, 'dependency');
    assert.equal(b2.reported, true);
    assert.equal(b2.ask.question, b1.ask.question);
    assert.equal(b3.kind, 'capability', '工具能力缺口不应误升级打扰人');
    assert.equal(b3.reported, false);

    // 看板 D1 的「等你处理」出现 1 张合并卡片，且 board 摘要行指出需要你拍板（server 采用 stale-while-revalidate，稍等子进程刷新完成）
    let htmlD1 = '', boardAfter = '';
    for (let i = 0; i < 40; i++) {
      htmlD1 = await (await fetch(`${srv.url}/p/${pid}/panel?k=D1`)).text();
      boardAfter = await (await fetch(`${srv.url}/p/${pid}/panel?k=board:D1`)).text();
      if (htmlD1.includes('测试号登录限流卡住 2 条验收，怎么处理？') && boardAfter.includes('需要你拍板')) break;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(htmlD1.includes('测试号登录限流卡住 2 条验收，怎么处理？'), true, 'D1 面板应直接展示升级后的决策卡');
    assert.equal(htmlD1.includes('提供一个新的可用测试号继续重测'), true, '应展示具体选项供一键拍板');
    assert.equal(boardAfter.includes('需要你拍板'), true, 'board 摘要行应指出已上升到上面等你处理');

    // 幂等：再跑一次 optimize 命中指纹跳过，不重复调用判官
    const opt2 = JSON.parse(runCli(['demand', 'optimize', 'D1', '--json'], { proj }).stdout);
    assert.equal(opt2.blockers[0].skipped, 'already_done');
  } finally {
    if (srv?.server) srv.server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
