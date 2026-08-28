// 客户端冒烟测试：用真实 Chrome 开两个页面，验证「A 点一下，B 的屏幕上出现」这条
// 走的是真实的渲染与输入路径（acceptance.mjs 只测到协议层）。
//
// 需要先在另一个终端 `npm run dev` 或 `npm start`，然后：
//   node scripts/smoke-browser.mjs
// 非 macOS 或非默认安装位置用 CHROME_PATH 指定浏览器。
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const CHROME =
  process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ORIGIN = process.env.ORIGIN ?? 'http://localhost:8080';
const DATA_DIR = process.env.DATA_DIR ?? path.resolve('data');

if (!fs.existsSync(CHROME)) {
  console.error(`找不到浏览器：${CHROME}\n用 CHROME_PATH 环境变量指定一个。`);
  process.exit(1);
}

const roster = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'tokens.json'), 'utf8'));
const tokenOf = (n) => Object.entries(roster).find(([, m]) => m.name === n)[0];

let failures = 0;
const ok = (c, m) => {
  console.log(`  ${c ? '\x1b[32m✔\x1b[0m' : '\x1b[31m✘\x1b[0m'} ${m}`);
  if (!c) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  defaultViewport: { width: 1440, height: 860 },
});

const problems = [];
async function openAs(name) {
  const p = await browser.newPage();
  p.on('pageerror', (e) => problems.push(`[${name}] ${e.message}`));
  p.on('response', (r) => {
    if (r.status() >= 400) problems.push(`[${name}] HTTP ${r.status()} ${r.url()}`);
  });
  await p.goto(`${ORIGIN}/?token=${tokenOf(name)}`, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => document.querySelector('#status')?.classList.contains('ok'), {
    timeout: 10_000,
  });
  return p;
}

const count = (p) => p.evaluate(() => Number(document.querySelector('#count').textContent));

console.log('\n\x1b[1m客户端冒烟测试\x1b[0m');
const A = await openAs('alice');
const B = await openAs('bob');
ok(true, '两个页面都连上了（状态灯 = 已连接）');
ok(await A.evaluate(() => !!document.querySelector('#stage canvas')), 'PixiJS canvas 已挂载');

const box = await A.evaluate(() => {
  const r = document.querySelector('#stage canvas').getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});
const at = (fx, fy) => [box.x + box.w * fx, box.y + box.h * fy];

const before = await count(B);
await A.mouse.click(...at(0.42, 0.4));
await sleep(500);
const after = await count(B);
ok(after === before + 1, `alice 点了一下，bob 的屏幕上建筑数 ${before} → ${after}`);

// Shift + 左键拆掉刚才那座（别人建的）
await B.keyboard.down('Shift');
await B.mouse.click(...at(0.42, 0.4));
await B.keyboard.up('Shift');
await sleep(500);
ok((await count(A)) === before, `bob 拆掉 alice 的建筑，alice 端同步回 ${before} 座`);

ok(problems.length === 0, problems.length === 0 ? '两个页面均无 JS 错误 / 请求失败' : problems.join('; '));

await browser.close();
process.exit(failures === 0 ? 0 : 1);
