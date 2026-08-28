// node --test src/shared/*.test.ts
import assert from 'node:assert/strict';
import test from 'node:test';

import type { BuildingDef } from './content.ts';
import type { World } from './types.ts';
import { advance, build, catchUp, demolish, MAX_CATCHUP_STEPS } from './world.ts';

// 一张假的内容表，用来测 §2.2 的软牵制公式。
// 线上内容表 M0 只有一种资源（见 content.ts 里的说明），但引擎必须先能跑通助推。
const DEFS: Record<string, BuildingDef> = {
  // 无助推：恒定 1/s
  plain: {
    id: 'plain', name: 'plain', color: '#fff', cost: {},
    outputs: [{ resource: 'a', base: 1 }],
    boosts: [],
  },
  // 有助推：吃 b，满料时 2 倍速
  boosted: {
    id: 'boosted', name: 'boosted', color: '#fff', cost: { a: 10 },
    outputs: [{ resource: 'a', base: 1 }],
    boosts: [{ resource: 'b', drain: 1, bonus: 1 }],
  },
};

function worldWith(resources: Record<string, number>, types: string[]): World {
  return {
    version: 1,
    tickAt: 0,
    resources,
    buildings: types.map((type, i) => ({
      id: `b${i}`, type, x: i, y: 0, builtBy: 'test', builtAt: 0,
    })),
  };
}

test('advance 不修改入参', () => {
  const w = worldWith({ a: 0 }, ['plain']);
  const before = JSON.stringify(w);
  advance(w, 10, DEFS);
  assert.equal(JSON.stringify(w), before);
});

test('无助料时以基础速率继续运转，不停产（§2.2）', () => {
  const w = advance(worldWith({ a: 0, b: 0 }, ['boosted']), 10, DEFS);
  assert.equal(w.resources.a, 10); // 基础速率，不是 0
});

test('有助料时按公式加速，并扣减助料', () => {
  const w = advance(worldWith({ a: 0, b: 100 }, ['boosted']), 10, DEFS);
  assert.equal(w.resources.a, 20);  // 1 × (1 + 1) × 10
  assert.equal(w.resources.b, 90);  // drain 1/s × 10s
});

test('助料只够半程时只给半程的加成（大 dt 补算不会凭空多产）', () => {
  const w = advance(worldWith({ a: 0, b: 5 }, ['boosted']), 10, DEFS);
  assert.equal(w.resources.b, 0);
  assert.equal(w.resources.a, 15); // 1 × (1 + 1×0.5) × 10
});

test('同一步内建筑顺序不影响结果', () => {
  const fwd = advance(worldWith({ a: 0, b: 3 }, ['boosted', 'plain']), 10, DEFS);
  const rev = advance(worldWith({ a: 0, b: 3 }, ['plain', 'boosted']), 10, DEFS);
  assert.deepEqual(fwd.resources, rev.resources);
});

test('补算与实时循环得到同样的结果（无助推产线）', () => {
  // 实时：3600 次 1 秒
  let live = worldWith({ a: 0 }, ['plain']);
  for (let i = 0; i < 3600; i++) live = advance(live, 1, DEFS);
  // 离线：catchUp 跑同样的一小时
  const off = catchUp(worldWith({ a: 0 }, ['plain']), 3600 * 1000, DEFS);

  assert.equal(off.steps, 1);
  assert.ok(Math.abs(live.resources.a! - off.world.resources.a!) < 1e-6);
  assert.equal(off.world.tickAt, live.tickAt);
});

test('catchUp 按小时切步，并推进 tickAt 到 now', () => {
  const start = 1_000_000;
  const w = { ...worldWith({ a: 0 }, ['plain']), tickAt: start };
  const now = start + 3.5 * 3600 * 1000;
  const r = catchUp(w, now, DEFS);
  assert.equal(r.steps, 4);          // 3 个整小时 + 半小时
  assert.equal(r.world.tickAt, now);
  assert.equal(r.forfeitedMs, 0);
  assert.ok(Math.abs(r.world.resources.a! - 3.5 * 3600) < 1e-6);
});

test('超长空档会撞上步数上限并如实报告丢弃的时长', () => {
  const w = worldWith({ a: 0 }, ['plain']);
  const now = (MAX_CATCHUP_STEPS + 10) * 3600 * 1000;
  const r = catchUp(w, now, DEFS);
  assert.equal(r.steps, MAX_CATCHUP_STEPS);
  assert.equal(r.world.tickAt, now);
  assert.equal(r.forfeitedMs, 10 * 3600 * 1000);
});

test('无人时不推进：tickAt 不动则 catchUp 是恒等变换', () => {
  const w = { ...worldWith({ a: 5 }, ['plain']), tickAt: 12345 };
  const r = catchUp(w, 12345, DEFS);
  assert.equal(r.steps, 0);
  assert.deepEqual(r.world.resources, { a: 5 });
});

test('同一格重复建造：后到者失败（§3.1）', () => {
  const w0 = worldWith({ a: 100 }, []);
  const first = build(w0, { id: '1', type: 'boosted', x: 3, y: 4, by: 'alice', now: 0 }, DEFS);
  assert.ok(first.ok);
  const second = build(first.world, { id: '2', type: 'boosted', x: 3, y: 4, by: 'bob', now: 0 }, DEFS);
  assert.ok(!second.ok);
  assert.match(second.reason, /占用/);
});

test('资源不足时拒绝，且世界不变', () => {
  const w = worldWith({ a: 3 }, []);
  const r = build(w, { id: '1', type: 'boosted', x: 0, y: 0, by: 'alice', now: 0 }, DEFS);
  assert.ok(!r.ok);
  assert.equal(w.buildings.length, 0);
});

test('越界坐标被拒绝', () => {
  const w = worldWith({ a: 999 }, []);
  for (const [x, y] of [[-1, 0], [0, -1], [9999, 0], [0, 9999], [1.5, 0]]) {
    const r = build(w, { id: '1', type: 'boosted', x: x!, y: y!, by: 'a', now: 0 }, DEFS);
    assert.ok(!r.ok, `${x},${y} 应当被拒绝`);
  }
});

test('任何人可以拆任何人的建筑（§2.3），并按比例返还', () => {
  const w0 = worldWith({ a: 100 }, []);
  const built = build(w0, { id: '1', type: 'boosted', x: 1, y: 1, by: 'alice', now: 0 }, DEFS);
  assert.ok(built.ok);
  assert.equal(built.world.resources.a, 90);
  const gone = demolish(built.world, '1', DEFS);
  assert.ok(gone.ok);
  assert.equal(gone.world.buildings.length, 0);
  assert.equal(gone.world.resources.a, 95); // 返还 50%
});

test('拆一个已经不存在的建筑：拒绝而不是崩溃', () => {
  const r = demolish(worldWith({}, []), 'nope', DEFS);
  assert.ok(!r.ok);
});

test('内容表里被删掉的建筑类型不会让 advance 崩溃', () => {
  const w = worldWith({ a: 0 }, ['ghost']);
  const next = advance(w, 10, DEFS);
  assert.equal(next.buildings.length, 1); // 保留，不丢数据
  assert.equal(next.resources.a, 0);
});
