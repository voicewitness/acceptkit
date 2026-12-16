#!/usr/bin/env node
// Web 载体的子进程入口：引擎用同步方式调用它（spawnSync），输出一行 JSON。
//   open    --port P --profile DIR [--url U] [--pref TPL]          起/复用独立调试 Chrome，打开页面（登录用）；用户目录不放 /tmp
//   tab     --port P [--target ID] [--url U]                       验收运行自己的标签页：没有 / 不在了就新开一个，给了 --url 就在里面打开 → { target }
//   shot    --port P [--tab RE | --target ID] --out FILE [--pack PACK.mjs]       查遮蔽层后截图
//   observe --port P [--tab RE | --target ID] [--url U] [--wait MS] --eval EXPR [--out FILE] [--pack PACK.mjs]
//           截图前先把读到的值滚进视口（reveal），截图里看不到读到的值时如实报 reveal.in_view=false
//           在页面里求值读判据；同一刻截图（读值与截图来自同一个动作）
import { pathToFileURL } from 'node:url';
import { launchDebugChrome, Page, genericObscuring, openTarget, targetAlive } from './cdp.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = {};
for (let i = 1; i < argv.length; i++) if (argv[i].startsWith('--')) { opt[argv[i].slice(2)] = argv[i + 1]; i++; }
const out = (o) => { process.stdout.write(JSON.stringify(o) + '\n'); };

async function obscuring(page) {
  if (opt.pack) {
    const mod = await import(pathToFileURL(opt.pack).href);
    const hook = mod.webObscuring || mod.default?.webObscuring;
    if (hook) return hook(page);
  }
  return genericObscuring(page);
}

try {
  if (cmd === 'open') {
    const r = await launchDebugChrome({ port: Number(opt.port), profile: opt.profile, url: opt.url || 'about:blank', pref: opt.pref || null, headless: !!opt.headless });
    if (r.reused && opt.url) { const p = await new Page(Number(opt.port)).connect(); await p.nav(opt.url); p.close(); }
    out({ ok: true, ...r });
  } else if (cmd === 'tab') {
    const port = Number(opt.port);
    let target = opt.target && await targetAlive(port, opt.target) ? opt.target : null;
    const fresh = !target;
    if (!target) target = await openTarget(port, opt.url || 'about:blank');
    else if (opt.url) { const p = await new Page(port, null, target).connect(); await p.nav(opt.url); await p.wait(Number(opt.wait || 2000)); p.close(); }
    out({ ok: true, target, fresh });
  } else if (cmd === 'shot') {
    const page = await new Page(Number(opt.port), opt.tab, opt.target || null).connect();
    const url = await page.eval('location.href'); const title = await page.eval('document.title');
    const obs = await obscuring(page);
    let shot = null;
    if (obs.ok || opt.force === '1') { await page.shot(opt.out); shot = opt.out; }
    page.close();
    out({ ok: true, url, title, obscuring_check: obs, shot });
  } else if (cmd === 'observe') {
    const page = await new Page(Number(opt.port), opt.tab, opt.target || null).connect();
    // --wait-for：等到页面上出现这个再读（前端渲染的页面，导航完成时 DOM 常常还是空的：12-07 跑分实测 --wait 2500 仍读到空白）。
    // 给了它，--wait 就是等待上限；等不到照常读，读到什么判什么，等的结果写进输出
    const waitFor = opt['wait-for'];
    // 不切前台：Page.bringToFront 在 macOS 上会把 Chrome 窗口激活、抢走用户正在用的焦点（12-08 用户：「为什么你的测试要抢占焦点」）。
    // 后台标签页不出帧的问题由 eval 期间的出帧泵（cdp.mjs eval）和启动参数解决，不靠切前台
    if (opt.url) await page.nav(opt.url);
    let waited = null;
    if (waitFor) {
      const probe = waitFor.startsWith('text:') ? `document.body&&document.body.innerText.includes(${JSON.stringify(waitFor.slice(5))})` : `!!document.querySelector(${JSON.stringify(waitFor)})`;
      const limit = Number(opt.wait || 10000), t0 = Date.now();
      waited = { for: waitFor, found: false };
      while (Date.now() - t0 < limit) { if (await page.eval(probe) === true) { waited.found = true; break; } await page.wait(200); }
      waited.ms = Date.now() - t0;
    } else if (opt.url) await page.wait(Number(opt.wait || 3000));
    else if (opt.wait) await page.wait(Number(opt.wait));
    let value = opt.eval ? await page.eval(opt.eval) : null;
    // --reload-eval：读完后刷新页面、等同样的条件，再读一次，结果放在 after_reload 下。
    // 「刷新后还在」只能这样验：页面脚本里自己调 location.reload() 会把正在跑的这段脚本一起打断（12-08 跑分实测）
    if (opt['reload-eval'] && !(value && value.__err)) {
      await page.nav(await page.eval('location.href'));
      if (waitFor) { const t0 = Date.now(); while (Date.now() - t0 < Number(opt.wait || 10000) && await page.eval(waitFor.startsWith('text:') ? `document.body&&document.body.innerText.includes(${JSON.stringify(waitFor.slice(5))})` : `!!document.querySelector(${JSON.stringify(waitFor)})`) !== true) await page.wait(200); }
      else await page.wait(Number(opt.wait || 3000));
      const again = await page.eval(opt['reload-eval']);
      value = value && typeof value === 'object' && !Array.isArray(value) ? { ...value, after_reload: again } : { value, after_reload: again };
    }
    // --click：读完后用真实鼠标点一下（CDP Input 事件，带用户激活）。页面脚本里的 el.click() 不算用户手势，
    // 剪贴板写入、window.open、文件选择框都会被浏览器拒掉——拿它验这些动作会把正常功能判成坏的（实测：某看板的「复制草稿」按钮被判成坏的）
    if (opt.click && !(value && value.__err)) {
      const at = await page.eval(`(()=>{const e=document.querySelector(${JSON.stringify(opt.click)});if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
      let after;
      if (!at || at.__err) after = { __err: `找不到要点的元素 ${opt.click}` };
      else { await page.wait(200); await page.clickAt(at.x, at.y); await page.wait(Number(opt.settle || 500)); after = opt['click-eval'] ? await page.eval(opt['click-eval']) : { clicked: true }; }
      value = value && typeof value === 'object' && !Array.isArray(value) ? { ...value, after_click: after } : { value, after_click: after };
    }
    const url = await page.eval('location.href'); const title = await page.eval('document.title');
    // 结论截图要拍到读到的值：先把它滚进视口（内层滚动容器也滚）
    let reveal = null;
    if (opt.out && value && !value.__err) {
      const words = []; const leaf = v => { if (typeof v === 'string' || typeof v === 'number') words.push(String(v)); else if (v && typeof v === 'object') Object.values(v).forEach(leaf); };
      leaf(value); reveal = await page.reveal(words);
      if (reveal && reveal.__err) reveal = null;
      if (reveal?.found?.length) await page.wait(300);
    }
    const obs = await obscuring(page);
    if (opt.out) await page.shot(opt.out);
    page.close();
    out({ ok: !(value && value.__err), url, title, value, reveal, obscuring_check: obs, shot: opt.out || null, ...(waited ? { waited } : {}), ...(value && value.__err ? { error: value.__err } : {}) });
  } else {
    out({ ok: false, error: `未知子命令 ${cmd}` }); process.exit(1);
  }
} catch (e) {
  out({ ok: false, error: e.message }); process.exit(1);
}
