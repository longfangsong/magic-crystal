// 内容表。M0 只有一种资源、一种建筑（§8）。
//
// 这里是 §2.2「软牵制」唯一需要落地的地方：给建筑加 boosts 项即可，
// 引擎（world.ts 的 advance）已经实现了那条公式，不需要改。
// §11 未决之前，本表刻意保持只有一种资源 —— 单资源下软/硬牵制之争不产生任何分歧，
// 所以 M0 无论群里最后怎么定都不用重写。

import type { BuildingTypeId, ResourceId } from './types.ts';

/** 地图为固定有限尺寸（§2.1，实现细节） */
export const GRID_W = 48;
export const GRID_H = 32;

export interface ResourceDef {
  id: ResourceId;
  name: string;
  color: string;
}

/** 助推项：库存 > 0 时按 drain 扣减并把 bonus 计入加成；库存为 0 时该项为 0，产线继续跑。 */
export interface BoostDef {
  resource: ResourceId;
  /** 每秒消耗量 */
  drain: number;
  /** 满额供料时提供的加成 */
  bonus: number;
}

export interface BuildingDef {
  id: BuildingTypeId;
  name: string;
  color: string;
  /** 建造成本，从共享池扣 */
  cost: Record<ResourceId, number>;
  /** 基础产出（每秒），无任何外部输入时也能拿到（§2.2） */
  outputs: { resource: ResourceId; base: number }[];
  boosts: BoostDef[];
}

export const RESOURCES: Record<ResourceId, ResourceDef> = {
  crystal: { id: 'crystal', name: '魔晶', color: '#7dd3fc' },
};

export const BUILDINGS: Record<BuildingTypeId, BuildingDef> = {
  extractor: {
    id: 'extractor',
    name: '采晶塔',
    color: '#38bdf8',
    cost: { crystal: 25 },
    outputs: [{ resource: 'crystal', base: 0.05 }], // 3/分钟 · 180/小时
    boosts: [],
  },
};

/** 拆除返还比例（实现细节） */
export const REFUND_RATIO = 0.5;

/** 新世界的启动资源：刚好够放下两座塔 */
export const STARTING_RESOURCES: Record<ResourceId, number> = { crystal: 50 };
