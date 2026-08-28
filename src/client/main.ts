// 客户端入口。等回执才显示结果（§3.1：不做客户端预测）。

import { BUILDINGS, RESOURCES } from '../shared/content.ts';
import type { ClientMsg, PlayerInfo, ServerMsg } from '../shared/protocol.ts';
import { Net, type ConnState } from './net.ts';
import { Renderer } from './render.ts';

const RESOURCE = 'crystal';
const BUILDING = 'extractor';
const COST = BUILDINGS[BUILDING]!.cost[RESOURCE]!;
const BASE_RATE = BUILDINGS[BUILDING]!.outputs[0]!.base;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

// ---- token（§3.4）----------------------------------------------------------

function resolveToken(): string | null {
  const fromUrl = new URL(location.href).searchParams.get('token');
  if (fromUrl) {
    localStorage.setItem('mc.token', fromUrl);
    history.replaceState(null, '', location.pathname); // 别把 token 留在地址栏里
    return fromUrl;
  }
  return localStorage.getItem('mc.token');
}

// ---- HUD -------------------------------------------------------------------

let amount = 0;
let ratePerSec = 0;
let players: PlayerInfo[] = [];
let me: PlayerInfo | null = null;

function fmt(n: number): string {
  return n >= 10_000 ? Math.round(n).toLocaleString('en-US') : n.toFixed(1);
}

function paintHud(renderer: Renderer): void {
  $('amount').textContent = fmt(amount);
  $('resname').textContent = RESOURCES[RESOURCE]!.name;
  $('rate').textContent = ratePerSec > 0 ? `+${(ratePerSec * 60).toFixed(1)} / 分钟` : '';
  $('count').textContent = String(renderer.buildingCount);
  $('cost').textContent = `${COST} ${RESOURCES[RESOURCE]!.name}`;
  renderer.setAffordable(amount >= COST);
}

function paintPlayers(): void {
  $('playerlist').innerHTML = players
    .map((p) => {
      const cls = [p.online ? 'on' : '', p.id === me?.id ? 'me' : ''].filter(Boolean).join(' ');
      const label = p.id === me?.id ? `<b>${p.name}（我）</b>` : p.name;
      return `<li class="${cls}"><span class="dot"></span>${label}</li>`;
    })
    .join('');
}

function paintTickAt(tickAt: number): void {
  $('tickat').textContent = new Date(tickAt).toLocaleTimeString('zh-CN', { hour12: false });
}

function setStatus(state: ConnState, detail?: string): void {
  const el = $('status');
  el.className = `panel ${state === 'open' ? 'ok' : state === 'down' ? 'down' : ''}`;
  $('statustext').textContent =
    detail ?? { connecting: '连接中…', open: '已连接', down: '已断开' }[state];
}

let lastToast: { text: string; el: HTMLElement; n: number } | null = null;

function toast(text: string): void {
  // 手快连点会连收好几条同样的拒绝，叠成一条计数，别糊满屏幕
  if (lastToast?.text === text && lastToast.el.isConnected) {
    lastToast.n += 1;
    lastToast.el.textContent = `${text} ×${lastToast.n}`;
    return;
  }
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  $('toasts').appendChild(el);
  lastToast = { text, el, n: 1 };
  setTimeout(() => el.remove(), 2600);
}

// ---- 启动 -------------------------------------------------------------------

async function main(): Promise<void> {
  const renderer = new Renderer({
    onBuild(x, y) {
      // 不做客户端预测：这里只发请求，画面等服务端的 built 广播（§3.1）
      net?.send({ t: 'build', reqId: crypto.randomUUID(), x, y, type: BUILDING } satisfies ClientMsg);
    },
    onDemolish(b) {
      net?.send({ t: 'demolish', reqId: crypto.randomUUID(), buildingId: b.id } satisfies ClientMsg);
    },
  });
  await renderer.init($('stage'));

  let net: Net | null = null;

  function start(token: string): void {
    net?.dispose();
    net = new Net(token, {
      onState: setStatus,
      onMessage(msg: ServerMsg) {
        switch (msg.t) {
          case 'welcome': {
            // 重连时丢弃本地世界，以新快照重建（§4.1）
            me = msg.you;
            players = msg.players;
            amount = msg.world.resources[RESOURCE] ?? 0;
            ratePerSec = msg.world.buildings.length * BASE_RATE;
            renderer.reset(msg.world.buildings);
            paintPlayers();
            paintTickAt(msg.world.tickAt);
            paintHud(renderer);
            break;
          }
          case 'tick': {
            amount = msg.resources[RESOURCE] ?? 0;
            paintTickAt(msg.tickAt);
            paintHud(renderer);
            break;
          }
          case 'built': {
            renderer.add(msg.building);
            amount = msg.resources[RESOURCE] ?? amount;
            ratePerSec = renderer.buildingCount * BASE_RATE;
            paintHud(renderer);
            break;
          }
          case 'demolished': {
            renderer.remove(msg.buildingId);
            amount = msg.resources[RESOURCE] ?? amount;
            ratePerSec = renderer.buildingCount * BASE_RATE;
            paintHud(renderer);
            break;
          }
          case 'rejected': {
            toast(msg.reason);
            break;
          }
          case 'players': {
            players = msg.players;
            paintPlayers();
            break;
          }
          case 'fatal': {
            localStorage.removeItem('mc.token');
            $('gateerr').textContent = msg.reason;
            $('gate').classList.add('show');
            setStatus('down', msg.reason);
            break;
          }
        }
      },
    });
    net.connect();
  }

  const token = resolveToken();
  if (token) start(token);
  else $('gate').classList.add('show');

  const submit = (): void => {
    const v = ($('tokeninput') as HTMLInputElement).value.trim();
    if (!v) return;
    localStorage.setItem('mc.token', v);
    $('gateerr').textContent = '';
    $('gate').classList.remove('show');
    start(v);
  };
  $('tokenbtn').addEventListener('click', submit);
  $('tokeninput').addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') submit();
  });
}

void main();
