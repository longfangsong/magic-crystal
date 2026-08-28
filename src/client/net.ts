// 连接层。含 §4.1 的断线重连：重连后整体重新下发 welcome，本地世界丢弃重建。

import type { ClientMsg, ServerMsg } from '../shared/protocol.ts';

export type ConnState = 'connecting' | 'open' | 'down';

export interface NetHandlers {
  onMessage(msg: ServerMsg): void;
  onState(state: ConnState, detail?: string): void;
}

export class Net {
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer: number | null = null;
  private closedForGood = false;

  constructor(
    private readonly token: string,
    private readonly h: NetHandlers,
  ) {}

  connect(): void {
    if (this.closedForGood) return;
    this.h.onState(this.retry === 0 ? 'connecting' : 'down', this.retry > 0 ? '重连中…' : undefined);

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    this.ws = ws;

    ws.onopen = () => {
      this.retry = 0;
      ws.send(JSON.stringify({ t: 'hello', token: this.token } satisfies ClientMsg));
    };

    ws.onmessage = (ev) => {
      let msg: ServerMsg;
      try {
        msg = JSON.parse(ev.data as string) as ServerMsg;
      } catch {
        return;
      }
      if (msg.t === 'welcome') this.h.onState('open');
      if (msg.t === 'fatal') this.closedForGood = true;
      this.h.onMessage(msg);
    };

    ws.onclose = () => {
      this.ws = null;
      if (this.closedForGood) return;
      // 指数退避，封顶 10 秒。人在地铁里网断了会反复走这条路径（§4.1）。
      const wait = Math.min(10_000, 500 * 2 ** this.retry);
      this.retry += 1;
      this.h.onState('down', `断线，${Math.round(wait / 1000)}s 后重连`);
      this.timer = window.setTimeout(() => this.connect(), wait);
    };

    ws.onerror = () => ws.close();
  }

  send(msg: ClientMsg): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  dispose(): void {
    this.closedForGood = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
  }
}
