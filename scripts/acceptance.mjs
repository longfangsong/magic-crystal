// M0 验收（§8）。自己起服务、自己造空档、自己换卷，跑完自己清理。
//   npm run build && node scripts/acceptance.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';

const PORT = Number(process.env.ACCEPT_PORT ?? 8099);
const VOL_A = path.resolve('.acceptance/vol-a'); // 「第一台机器」的卷
const VOL_B = path.resolve('.acceptance/vol-b'); // 「另一台机器」的卷
const URL = `ws://localhost:${PORT}/ws`;

let failures = 0;
const ok = (cond, msg) => {
  console.log(`  ${cond ? '\x1b[32m✔\x1b[0m' : '\x1b[31m✘\x1b[0m'} ${msg}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 进程管理 --------------------------------------------------------------

function startServer(dataDir) {
  const proc = spawn('node', ['dist/server.js'], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  proc.stdout.on('data', (d) => { out += d; });
  return new Promise((res) => {
    const iv = setInterval(() => {
      if (out.includes('localhost')) { clearInterval(iv); res({ proc, out }); }
    }, 50);
  });
}

async function stopServer(proc) {
  proc.kill('SIGTERM'); // 走优雅关停路径，落盘（§3.3）
  await new Promise((r) => proc.once('exit', r));
}

function tokenOf(dataDir, name) {
  const roster = JSON.parse(fs.readFileSync(path.join(dataDir, 'tokens.json'), 'utf8'));
  return Object.entries(roster).find(([, m]) => m.name === name)[0];
}

function connect(token, label) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(URL);
    const inbox = [];
    ws.on('message', (d) => inbox.push(JSON.parse(String(d))));
    ws.on('error', rej);
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token })));
    const wait = (t, ms = 4000) =>
      new Promise((good, bad) => {
        const iv = setInterval(() => {
          const i = inbox.findIndex((m) => m.t === t);
          if (i >= 0) { clearInterval(iv); clearTimeout(to); good(inbox.splice(i, 1)[0]); }
        }, 10);
        const to = setTimeout(() => { clearInterval(iv); bad(new Error(`${label} 等不到 ${t}`)); }, ms);
      });
    wait('welcome').then((w) => res({ ws, wait, welcome: w, send: (m) => ws.send(JSON.stringify(m)) }));
  });
}

// ---- 开跑 ------------------------------------------------------------------

fs.rmSync(path.resolve('.acceptance'), { recursive: true, force: true });
fs.mkdirSync(VOL_A, { recursive: true });

console.log('\n\x1b[1m【验收 1】两人同时打开页面，A 放下一个建筑，B 的屏幕上立刻出现\x1b[0m');
let { proc } = await startServer(VOL_A);
const A = await connect(tokenOf(VOL_A, 'alice'), 'alice');
const B = await connect(tokenOf(VOL_A, 'bob'), 'bob');

ok(A.welcome.world.buildings.length === 0 && A.welcome.world.resources.crystal === 50,
  `双方各自收到完整世界快照（0 座建筑，${A.welcome.world.resources.crystal} 魔晶）`);
ok(B.welcome.players.filter((p) => p.online).length === 2, 'B 的成员列表里显示 2 人在线');

const t0 = Date.now();
A.send({ t: 'build', reqId: 'r1', x: 10, y: 8, type: 'extractor' });
const seen = await B.wait('built');
await A.wait('built');
ok(seen.building.x === 10 && seen.building.y === 8 && seen.building.builtBy === 'alice',
  `B 在 ${Date.now() - t0}ms 内收到 built 广播：alice 建于 (10,8)`);
ok(seen.resources.crystal === 25, `共享资源池同步扣款：50 → ${seen.resources.crystal}`);

console.log('\n\x1b[1m【§3.1】并发写同一格：服务端串行处理，后到者失败\x1b[0m');
B.send({ t: 'build', reqId: 'r2', x: 10, y: 8, type: 'extractor' });
const rej = await B.wait('rejected');
ok(rej.reqId === 'r2', `后到者收到 rejected（reqId=${rej.reqId}）：${rej.reason}`);

console.log('\n\x1b[1m【§2.3】任何人可以拆任何东西，包括别人建的\x1b[0m');
B.send({ t: 'demolish', reqId: 'r3', buildingId: seen.building.id });
const dem = await A.wait('demolished');
ok(dem.by === 'bob', `bob 拆掉了 alice 的建筑，A 收到广播（返还后 ${dem.resources.crystal} 魔晶）`);

console.log('\n\x1b[1m【§4.1】断线重连：整体重新下发 welcome，客户端以新快照重建\x1b[0m');
A.send({ t: 'build', reqId: 'r4', x: 3, y: 3, type: 'extractor' });
await A.wait('built');
B.ws.close();
await sleep(150);
const B2 = await connect(tokenOf(VOL_A, 'bob'), 'bob');
ok(B2.welcome.world.buildings.length === 1,
  `重连拿到的是完整快照而不是增量（${B2.welcome.world.buildings.length} 座建筑）`);

console.log('\n\x1b[1m【§3.2】有人时实时推进\x1b[0m');
const k1 = await A.wait('tick');
const k2 = await A.wait('tick');
ok(k2.resources.crystal > k1.resources.crystal,
  `资源在 1 秒循环里增长：${k1.resources.crystal.toFixed(3)} → ${k2.resources.crystal.toFixed(3)}`);

A.ws.close(); B2.ws.close();
await sleep(300); // 让「无人 → 停循环 + 落盘」发生
await stopServer(proc);

const snap = JSON.parse(fs.readFileSync(path.join(VOL_A, 'world.json'), 'utf8'));
ok(snap.buildings.length === 1, `关停时已把整个世界写成快照（${snap.buildings.length} 座建筑，人类可读的 JSON）`);

console.log('\n\x1b[1m【验收 2】关掉浏览器，第二天回来，资源数字涨了\x1b[0m');
const before = snap.resources.crystal;
// 把上次结算时刻往前拨 8 小时，等价于「所有人都下线，过了一夜」
const HOURS = 8;
snap.tickAt -= HOURS * 3600_000;
fs.writeFileSync(path.join(VOL_A, 'world.json'), JSON.stringify(snap, null, 2));

({ proc } = await startServer(VOL_A));
const C = await connect(tokenOf(VOL_A, 'alice'), 'alice');
const gained = C.welcome.world.resources.crystal - before;
const expected = snap.buildings.length * 0.05 * HOURS * 3600; // 基础速率 × 时长
ok(Math.abs(gained - expected) < 1,
  `无人在线的 ${HOURS} 小时被补算：${before.toFixed(1)} → ${C.welcome.world.resources.crystal.toFixed(1)}（+${gained.toFixed(1)}，理论值 ${expected}）`);
ok(C.welcome.world.tickAt <= Date.now() && C.welcome.world.tickAt > Date.now() - 5000,
  'tickAt 已推进到当下，空档不会被重复结算');

C.ws.close();
await sleep(300);
await stopServer(proc);

console.log('\n\x1b[1m【验收 3】停掉容器，换一台机器，挂上同一个卷启动，世界还在\x1b[0m');
// 「换一台机器」= 换一个全新的运行目录，只把卷带过去
fs.cpSync(VOL_A, VOL_B, { recursive: true });
const carried = JSON.parse(fs.readFileSync(path.join(VOL_B, 'world.json'), 'utf8'));

({ proc } = await startServer(VOL_B));
const D = await connect(tokenOf(VOL_B, 'alice'), 'alice');
ok(D.welcome.world.buildings.length === carried.buildings.length &&
   D.welcome.world.buildings[0].id === carried.buildings[0].id,
  `新进程从同一个卷读回了同一个世界（建筑 id ${carried.buildings[0].id.slice(0, 8)}… 一致）`);
ok(D.welcome.world.resources.crystal >= carried.resources.crystal,
  `资源池延续，未被重置（${D.welcome.world.resources.crystal.toFixed(1)} 魔晶）`);
D.ws.close();
await sleep(300);
await stopServer(proc);

fs.rmSync(path.resolve('.acceptance'), { recursive: true, force: true });

console.log(
  failures === 0
    ? '\n\x1b[32m\x1b[1mM0 三条验收标准全部通过。骨架成立。\x1b[0m\n'
    : `\n\x1b[31m\x1b[1m${failures} 项未通过\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);
