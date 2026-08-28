// §4 网络协议。WebSocket 长连接，JSON 消息。

import type { Building, BuildingTypeId, PlayerId, World } from './types.ts';

// ---- 客户端 → 服务端 -------------------------------------------------------

export interface HelloMsg {
  t: 'hello';
  token: string;
}
export interface BuildMsg {
  t: 'build';
  reqId: string;
  x: number;
  y: number;
  type: BuildingTypeId;
}
export interface DemolishMsg {
  t: 'demolish';
  reqId: string;
  buildingId: string;
}

export type ClientMsg = HelloMsg | BuildMsg | DemolishMsg;

// ---- 服务端 → 客户端 -------------------------------------------------------

export interface PlayerInfo {
  id: PlayerId;
  name: string;
  online: boolean;
}

/** 连接建立与每次重连时下发（§4.1）。客户端收到后丢弃本地世界，以此重建。 */
export interface WelcomeMsg {
  t: 'welcome';
  you: PlayerInfo;
  players: PlayerInfo[];
  world: World;
  serverNow: number;
}
export interface TickMsg {
  t: 'tick';
  tickAt: number;
  resources: Record<string, number>;
}
export interface BuiltMsg {
  t: 'built';
  building: Building;
  resources: Record<string, number>;
}
export interface DemolishedMsg {
  t: 'demolished';
  buildingId: string;
  by: PlayerId;
  resources: Record<string, number>;
}
export interface RejectedMsg {
  t: 'rejected';
  reqId: string;
  reason: string;
}
export interface PlayersMsg {
  t: 'players';
  players: PlayerInfo[];
}
export interface FatalMsg {
  t: 'fatal';
  reason: string;
}

export type ServerMsg =
  | WelcomeMsg
  | TickMsg
  | BuiltMsg
  | DemolishedMsg
  | RejectedMsg
  | PlayersMsg
  | FatalMsg;
