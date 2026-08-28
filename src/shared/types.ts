// §3.3 世界状态形状。整个世界就是这个对象，可序列化，常驻内存。

export type ResourceId = string;
export type BuildingTypeId = string;
export type PlayerId = string;

export interface Building {
  id: string;
  type: BuildingTypeId;
  x: number;
  y: number;
  builtBy: PlayerId; // 仅用于展示与日志，不构成权限（§2.3）
  builtAt: number;
}

export interface World {
  /** 快照格式版本，供以后迁移用 */
  version: number;
  /** 上次结算的时刻（ms epoch） */
  tickAt: number;
  /** 共享资源池（§2.1：一个世界，一份资源） */
  resources: Record<ResourceId, number>;
  buildings: Building[];
}
