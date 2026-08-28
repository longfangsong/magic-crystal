// 世界推进的唯一实现。
//
// §3.2 的关键工程约束：实时循环与离线补算调用的必须是同一个 advance。
// 因此这里没有任何闭式公式，也没有「在线」「离线」两条代码路径。

import {
  BUILDINGS,
  GRID_H,
  GRID_W,
  REFUND_RATIO,
  RESOURCES,
  STARTING_RESOURCES,
  type BuildingDef,
} from './content.ts';
import type { Building, BuildingTypeId, PlayerId, World } from './types.ts';

export type Defs = Record<BuildingTypeId, BuildingDef>;

/** 补算时的步长：按小时快跑（§3.2） */
export const CATCHUP_STEP_SECONDS = 3600;
/** 单次补算的步数上限（§3.2）。60 天。 */
export const MAX_CATCHUP_STEPS = 24 * 60;

export function createWorld(now: number): World {
  return {
    version: 1,
    tickAt: now,
    resources: { ...STARTING_RESOURCES },
    buildings: [],
  };
}

/**
 * 纯函数：不修改入参，返回推进 dt 秒之后的新世界。
 *
 * 产出速率 = 基础速率 × (1 + Σ 各助推项加成)          —— §2.2
 * 助推资源库存为 0 时该加成项为 0，产线以基础速率继续运转，永远不停产。
 */
export function advance(world: World, dt: number, defs: Defs = BUILDINGS): World {
  if (!Number.isFinite(dt) || dt <= 0) return world;

  const resources: Record<string, number> = { ...world.resources };
  // 本步内所有产线都用「步初库存」判断有无助料，
  // 这样同一步里建筑的遍历顺序不会影响结果 —— 补算的确定性依赖这一点。
  const stockAtStepStart = world.resources;

  for (const b of world.buildings) {
    const def = defs[b.type];
    if (!def) continue; // 内容表里删掉的旧建筑：忽略，但保留在世界里不丢数据

    let multiplier = 1;
    for (const boost of def.boosts) {
      if ((stockAtStepStart[boost.resource] ?? 0) <= 0) continue;
      const want = boost.drain * dt;
      if (want <= 0) continue;
      const have = resources[boost.resource] ?? 0;
      const used = Math.min(want, have);
      if (used <= 0) continue;
      resources[boost.resource] = have - used;
      // 只够半步的料只给半步的加成，否则大 dt 的补算会凭空多产
      multiplier += boost.bonus * (used / want);
    }

    for (const out of def.outputs) {
      resources[out.resource] = (resources[out.resource] ?? 0) + out.base * multiplier * dt;
    }
  }

  return { ...world, tickAt: world.tickAt + dt * 1000, resources };
}

export interface CatchUpResult {
  world: World;
  /** 实际补算的步数 */
  steps: number;
  /** 因超出步数上限而被丢弃的时长（ms）。正常情况恒为 0。 */
  forfeitedMs: number;
}

/**
 * 把世界从 world.tickAt 推进到 now，用的是同一个 advance（§3.2）。
 * 助推资源会在时间推移中耗尽、速率随之变化，所以只能一步步跑，不能用闭式解。
 */
export function catchUp(world: World, now: number, defs: Defs = BUILDINGS): CatchUpResult {
  let w = world;
  let steps = 0;

  while (w.tickAt < now && steps < MAX_CATCHUP_STEPS) {
    const dt = Math.min(CATCHUP_STEP_SECONDS, (now - w.tickAt) / 1000);
    const next = advance(w, dt, defs);
    if (next === w) break; // dt 小到无意义，停手
    w = next;
    steps += 1;
  }

  const forfeitedMs = Math.max(0, now - w.tickAt);
  if (forfeitedMs > 0) w = { ...w, tickAt: now };

  return { world: w, steps, forfeitedMs };
}

// ---------------------------------------------------------------------------
// 操作。全部是纯函数：拿旧世界返回新世界，或者返回一个拒绝理由。
// 服务端串行调用它们，所以「后到者失败」是自然结果（§3.1）。
// ---------------------------------------------------------------------------

export type OpResult<T> = ({ ok: true } & T) | { ok: false; reason: string };

export function buildingAt(world: World, x: number, y: number): Building | undefined {
  return world.buildings.find((b) => b.x === x && b.y === y);
}

export interface BuildRequest {
  id: string;
  type: BuildingTypeId;
  x: number;
  y: number;
  by: PlayerId;
  now: number;
}

export function build(
  world: World,
  req: BuildRequest,
  defs: Defs = BUILDINGS,
): OpResult<{ world: World; building: Building }> {
  const def = defs[req.type];
  if (!def) return { ok: false, reason: `未知建筑类型 ${req.type}` };

  if (!Number.isInteger(req.x) || !Number.isInteger(req.y)) {
    return { ok: false, reason: '坐标必须是整数' };
  }
  if (req.x < 0 || req.y < 0 || req.x >= GRID_W || req.y >= GRID_H) {
    return { ok: false, reason: '超出地图边界' };
  }
  if (buildingAt(world, req.x, req.y)) {
    return { ok: false, reason: '该格已被占用' };
  }

  for (const [res, amount] of Object.entries(def.cost)) {
    if ((world.resources[res] ?? 0) < amount) {
      const label = RESOURCES[res]?.name ?? res;
      return { ok: false, reason: `${label}不足（需要 ${amount}，现有 ${Math.floor(world.resources[res] ?? 0)}）` };
    }
  }

  const resources = { ...world.resources };
  for (const [res, amount] of Object.entries(def.cost)) {
    resources[res] = (resources[res] ?? 0) - amount;
  }

  const building: Building = {
    id: req.id,
    type: req.type,
    x: req.x,
    y: req.y,
    builtBy: req.by,
    builtAt: req.now,
  };

  return {
    ok: true,
    world: { ...world, resources, buildings: [...world.buildings, building] },
    building,
  };
}

export function demolish(
  world: World,
  buildingId: string,
  defs: Defs = BUILDINGS,
): OpResult<{ world: World; building: Building }> {
  const building = world.buildings.find((b) => b.id === buildingId);
  // 任何人可以拆任何东西，包括别人建的（§2.3）—— 这里刻意没有归属检查
  if (!building) return { ok: false, reason: '建筑不存在（可能已被他人拆除）' };

  const resources = { ...world.resources };
  const def = defs[building.type];
  if (def) {
    for (const [res, amount] of Object.entries(def.cost)) {
      resources[res] = (resources[res] ?? 0) + amount * REFUND_RATIO;
    }
  }

  return {
    ok: true,
    world: {
      ...world,
      resources,
      buildings: world.buildings.filter((b) => b.id !== buildingId),
    },
    building,
  };
}
