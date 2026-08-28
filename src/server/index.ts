// 服务端。权威模型（§3.1）+ 有人才跑的循环（§3.2）+ 快照（§3.3）。

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';

import { BUILDINGS, GRID_H, GRID_W, RESOURCES } from '../shared/content.ts';
import type { ClientMsg, PlayerInfo, ServerMsg } from '../shared/protocol.ts';
import type { World } from '../shared/types.ts';
import { build, catchUp, demolish } from '../shared/world.ts';
import {
  appendOpsLog,
  ensureDataDir,
  loadRoster,
  loadWorld,
  saveWorld,
  TOKENS_FILE,
  WORLD_FILE,
} from './snapshot.ts';

const PORT = Number(process.env.PORT ?? 8080);
const PUBLIC_DIR = process.env.PUBLIC_DIR ?? path.resolve('public');
const TICK_MS = Number(process.env.TICK_MS ?? 1000);      // §3.2 建议每秒一次
const SNAPSHOT_MS = Number(process.env.SNAPSHOT_MS ?? 60_000);

ensureDataDir();
const roster = loadRoster();

// ---- 世界 -----------------------------------------------------------------

let world: World;
{
  const loaded = loadWorld(Date.now());
  world = loaded.world;
  console.log(
    loaded.fresh
      ? `[world] 新世界（未找到 ${WORLD_FILE}）`
      : `[world] 已载入快照 ${WORLD_FILE}：${world.buildings.length} 座建筑，` +
        `上次结算于 ${new Date(world.tickAt).toISOString()}`,
  );
}

let dirty = false;

/** 把世界推进到 now。实时循环和离线补算走的是同一个 catchUp/advance（§3.2）。 */
function settle(now = Date.now()): void {
  if (now <= world.tickAt) return;
  const gapMs = now - world.tickAt;
  const r = catchUp(world, now);
  world = r.world;
  dirty = true;
  if (gapMs > 5 * TICK_MS) {
    console.log(`[world] 补算空档 ${(gapMs / 3600_000).toFixed(2)} 小时，${r.steps} 步`);
    if (r.forfeitedMs > 0) {
      console.warn(
        `[world] 空档超出补算上限，丢弃 ${(r.forfeitedMs / 86_400_000).toFixed(1)} 天的产出`,
      );
    }
  }
}

// ---- 连接 -----------------------------------------------------------------

interface Client {
  ws: WebSocket;
  player: PlayerInfo;
}
const clients = new Set<Client>();

function send(ws: WebSocket, msg: ServerMsg): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}
function broadcast(msg: ServerMsg): void {
  const data = JSON.stringify(msg);
  for (const c of clients) if (c.ws.readyState === c.ws.OPEN) c.ws.send(data);
}
function playerList(): PlayerInfo[] {
  const online = new Set([...clients].map((c) => c.player.id));
  return Object.values(roster).map((m) => ({
    id: m.id,
    name: m.name,
    online: online.has(m.id),
  }));
}

// ---- 循环：有人才跑，无人完全停（§3.2）------------------------------------

let loop: NodeJS.Timeout | null = null;
let snapshotTimer: NodeJS.Timeout | null = null;

function startLoop(): void {
  if (loop) return;
  console.log('[loop] 启动（有人连接）');
  loop = setInterval(() => {
    settle();
    broadcast({ t: 'tick', tickAt: world.tickAt, resources: world.resources });
  }, TICK_MS);
  snapshotTimer = setInterval(() => {
    if (dirty) {
      saveWorld(world);
      dirty = false;
    }
  }, SNAPSHOT_MS);
}

function stopLoop(): void {
  if (!loop) return;
  // 停之前先结算并落盘：tickAt 停在「最后一刻」，下次有人来从这里补算。
  settle();
  saveWorld(world);
  dirty = false;
  clearInterval(loop);
  loop = null;
  if (snapshotTimer) clearInterval(snapshotTimer);
  snapshotTimer = null;
  console.log('[loop] 停止（无人连接），世界已落盘，零计算成本');
}

// ---- 静态文件 --------------------------------------------------------------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, buildings: world.buildings.length, tickAt: world.tickAt }));
    return;
  }

  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.join(PUBLIC_DIR, rel);
  // 防目录穿越
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403).end('forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  });
});

// ---- WebSocket -------------------------------------------------------------

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  let client: Client | null = null;

  // 没在 10 秒内 hello 的连接直接断掉
  const helloTimer = setTimeout(() => {
    if (!client) {
      send(ws, { t: 'fatal', reason: '未收到 hello' });
      ws.close();
    }
  }, 10_000);

  ws.on('message', (raw) => {
    let msg: ClientMsg;
    try {
      msg = JSON.parse(String(raw)) as ClientMsg;
    } catch {
      return;
    }

    if (msg.t === 'hello') {
      if (client) return;
      const member = roster[msg.token];
      if (!member) {
        // token 丢了群里重发一个（§3.4）
        send(ws, { t: 'fatal', reason: 'token 无效' });
        ws.close();
        return;
      }
      clearTimeout(helloTimer);
      client = { ws, player: { id: member.id, name: member.name, online: true } };

      // 第一个人连上来时补算空档（§3.2）
      const first = clients.size === 0;
      clients.add(client);
      if (first) settle();
      startLoop();

      // 连接建立与每次重连都下发完整快照（§4.1）
      send(ws, {
        t: 'welcome',
        you: client.player,
        players: playerList(),
        world,
        serverNow: Date.now(),
      });
      broadcast({ t: 'players', players: playerList() });
      console.log(`[conn] ${member.name} 上线（在线 ${clients.size}）`);
      return;
    }

    if (!client) return; // hello 之前的任何消息一律忽略

    // §3.1 服务端串行处理：Node 单线程 + 同步的纯函数操作，天然串行
    if (msg.t === 'build') {
      settle();
      const r = build(world, {
        id: randomUUID(),
        type: msg.type,
        x: msg.x,
        y: msg.y,
        by: client.player.id,
        now: Date.now(),
      });
      if (!r.ok) {
        send(ws, { t: 'rejected', reqId: msg.reqId, reason: r.reason });
        return;
      }
      world = r.world;
      dirty = true;
      appendOpsLog({
        at: Date.now(), who: client.player.id, op: 'build',
        x: msg.x, y: msg.y, type: msg.type, id: r.building.id,
      });
      broadcast({ t: 'built', building: r.building, resources: world.resources });
      return;
    }

    if (msg.t === 'demolish') {
      settle();
      const r = demolish(world, msg.buildingId);
      if (!r.ok) {
        send(ws, { t: 'rejected', reqId: msg.reqId, reason: r.reason });
        return;
      }
      world = r.world;
      dirty = true;
      appendOpsLog({
        at: Date.now(), who: client.player.id, op: 'demolish',
        x: r.building.x, y: r.building.y, type: r.building.type, id: r.building.id,
      });
      broadcast({ t: 'demolished', buildingId: msg.buildingId, by: client.player.id, resources: world.resources });
      return;
    }
  });

  ws.on('close', () => {
    clearTimeout(helloTimer);
    if (!client) return;
    clients.delete(client);
    console.log(`[conn] ${client.player.name} 下线（在线 ${clients.size}）`);
    if (clients.size === 0) stopLoop();
    else broadcast({ t: 'players', players: playerList() });
  });

  ws.on('error', () => {});
});

// ---- 启动与优雅关停 --------------------------------------------------------

server.listen(PORT, () => {
  console.log(`\n  魔晶共享世界 · M0`);
  console.log(`  地图 ${GRID_W}×${GRID_H} · 资源 ${Object.keys(RESOURCES).join(', ')} · 建筑 ${Object.keys(BUILDINGS).join(', ')}`);
  console.log(`  http://localhost:${PORT}\n`);
  console.log(`  名单 ${TOKENS_FILE}：`);
  for (const [token, m] of Object.entries(roster)) {
    console.log(`    ${m.name.padEnd(8)} http://localhost:${PORT}/?token=${token}`);
  }
  console.log(`\n  （两个浏览器窗口各开一条上面的链接即可验收 M0 第 1 条）\n`);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[${signal}] 关停中…`);
  // 优雅关停时写快照（§3.3），tickAt 停在此刻，重启后从这里补算
  settle();
  saveWorld(world);
  console.log(`[world] 已落盘 ${WORLD_FILE}`);
  for (const c of clients) c.ws.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
