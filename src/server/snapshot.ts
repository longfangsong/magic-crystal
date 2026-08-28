// §3.3 持久化。不使用数据库。整个世界写成一份 JSON 快照。
//
// 快照同时兼任三个角色：持久化、备份、以及重连时下发给客户端的世界初始状态。

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { createWorld } from '../shared/world.ts';
import type { World } from '../shared/types.ts';

export const DATA_DIR = process.env.DATA_DIR ?? path.resolve('data');
export const WORLD_FILE = path.join(DATA_DIR, 'world.json');
export const TOKENS_FILE = process.env.TOKENS_FILE ?? path.join(DATA_DIR, 'tokens.json');
export const OPS_LOG = path.join(DATA_DIR, 'ops.log');

export function ensureDataDir(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export function loadWorld(now: number): { world: World; fresh: boolean } {
  if (!fs.existsSync(WORLD_FILE)) return { world: createWorld(now), fresh: true };
  try {
    const parsed = JSON.parse(fs.readFileSync(WORLD_FILE, 'utf8')) as World;
    if (typeof parsed?.tickAt !== 'number' || !Array.isArray(parsed.buildings)) {
      throw new Error('快照结构不对');
    }
    return {
      world: {
        version: parsed.version ?? 1,
        tickAt: parsed.tickAt,
        resources: parsed.resources ?? {},
        buildings: parsed.buildings,
      },
      fresh: false,
    };
  } catch (err) {
    // 快照读不出来时绝不静默新建一个空世界覆盖掉它 —— 那会永久毁掉这个世界。
    const rescued = `${WORLD_FILE}.corrupt-${Date.now()}`;
    fs.renameSync(WORLD_FILE, rescued);
    throw new Error(
      `读取快照失败：${(err as Error).message}\n` +
        `原文件已改名保留为 ${rescued}，请人工检查后再启动。\n` +
        `若确认要从空世界重来，删掉该文件即可。`,
    );
  }
}

/** 原子写：先写临时文件再 rename，避免写到一半断电留下半个快照。 */
export function saveWorld(world: World): void {
  ensureDataDir();
  const tmp = `${WORLD_FILE}.tmp-${randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(world, null, 2));
  fs.renameSync(tmp, WORLD_FILE);
}

// ---- 身份（§3.4）：仓库外一份固定名单，每人一个长随机 token --------------

export interface Roster {
  [token: string]: { id: string; name: string };
}

const DEFAULT_MEMBERS = ['alice', 'bob', 'carol', 'dave'];

export function loadRoster(): Roster {
  ensureDataDir();
  if (fs.existsSync(TOKENS_FILE)) {
    return JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8')) as Roster;
  }
  // demo 便利：首次启动生成一份名单并打印出来。真实部署时手写这个文件。
  const roster: Roster = {};
  for (const name of DEFAULT_MEMBERS) {
    roster[randomBytes(24).toString('base64url')] = { id: name, name };
  }
  fs.writeFileSync(TOKENS_FILE, JSON.stringify(roster, null, 2));
  return roster;
}

// ---- 操作日志（§2.3）：谁、何时、在哪一格、做了什么 ----------------------

export function appendOpsLog(entry: Record<string, unknown>): void {
  fs.appendFile(OPS_LOG, `${JSON.stringify(entry)}\n`, () => {});
}
