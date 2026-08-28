// 渲染层。§5：只负责渲染 + 采集输入 + 显示服务端下发的状态，不含任何游戏规则。

import { Application, Container, Graphics } from 'pixi.js';

import { BUILDINGS, GRID_H, GRID_W } from '../shared/content.ts';
import type { Building } from '../shared/types.ts';

const TILE = 24;

export interface RenderCallbacks {
  onBuild(x: number, y: number): void;
  onDemolish(building: Building): void;
}

export class Renderer {
  private app!: Application;
  private camera = new Container();
  private gridLayer = new Graphics();
  private buildingLayer = new Container();
  private hoverLayer = new Graphics();
  private sprites = new Map<string, Graphics>();
  /** 本地世界镜像 —— 只是服务端状态的一份显示副本 */
  private buildings = new Map<string, Building>();
  private occupied = new Map<string, string>(); // "x,y" -> buildingId
  private hover: { x: number; y: number } | null = null;
  private affordable = false;

  constructor(private readonly cb: RenderCallbacks) {}

  async init(host: HTMLElement): Promise<void> {
    this.app = new Application();
    await this.app.init({
      background: '#070b16',
      antialias: true,
      resizeTo: window,
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
    });
    host.appendChild(this.app.canvas);

    this.camera.addChild(this.gridLayer, this.buildingLayer, this.hoverLayer);
    this.app.stage.addChild(this.camera);

    this.drawGrid();
    this.centerCamera();
    this.attachInput();
    window.addEventListener('resize', () => this.clampCamera());
  }

  // -- 相机 ------------------------------------------------------------------

  private centerCamera(): void {
    const s = Math.min(
      1.6,
      Math.max(0.4, Math.min(window.innerWidth / (GRID_W * TILE + 80), window.innerHeight / (GRID_H * TILE + 120))),
    );
    this.camera.scale.set(s);
    this.camera.position.set(
      (window.innerWidth - GRID_W * TILE * s) / 2,
      (window.innerHeight - GRID_H * TILE * s) / 2,
    );
  }

  private clampCamera(): void {
    const s = this.camera.scale.x;
    const w = GRID_W * TILE * s;
    const h = GRID_H * TILE * s;
    const margin = 120;
    this.camera.x = Math.min(window.innerWidth - margin, Math.max(margin - w, this.camera.x));
    this.camera.y = Math.min(window.innerHeight - margin, Math.max(margin - h, this.camera.y));
  }

  private screenToCell(sx: number, sy: number): { x: number; y: number } {
    const r = this.app.canvas.getBoundingClientRect();
    const wx = (sx - r.left - this.camera.x) / this.camera.scale.x;
    const wy = (sy - r.top - this.camera.y) / this.camera.scale.y;
    return { x: Math.floor(wx / TILE), y: Math.floor(wy / TILE) };
  }

  // -- 输入 ------------------------------------------------------------------

  private attachInput(): void {
    const c = this.app.canvas;
    let dragging = false;
    let moved = 0;
    let last = { x: 0, y: 0 };

    c.addEventListener('pointerdown', (e) => {
      dragging = true;
      moved = 0;
      last = { x: e.clientX, y: e.clientY };
      c.setPointerCapture(e.pointerId);
    });

    c.addEventListener('pointermove', (e) => {
      if (dragging) {
        const dx = e.clientX - last.x;
        const dy = e.clientY - last.y;
        moved += Math.abs(dx) + Math.abs(dy);
        if (moved > 4) {
          this.camera.x += dx;
          this.camera.y += dy;
          this.clampCamera();
        }
        last = { x: e.clientX, y: e.clientY };
      }
      const cell = this.screenToCell(e.clientX, e.clientY);
      const inside = cell.x >= 0 && cell.y >= 0 && cell.x < GRID_W && cell.y < GRID_H;
      this.hover = inside ? cell : null;
      this.drawHover();
    });

    const end = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      c.releasePointerCapture?.(e.pointerId);
      if (moved > 4) return; // 拖拽过就不是点击

      const cell = this.screenToCell(e.clientX, e.clientY);
      if (cell.x < 0 || cell.y < 0 || cell.x >= GRID_W || cell.y >= GRID_H) return;

      const existing = this.occupied.get(`${cell.x},${cell.y}`);
      if (e.shiftKey) {
        // 任何人可以拆任何东西，包括别人建的（§2.3）
        if (existing) this.cb.onDemolish(this.buildings.get(existing)!);
      } else if (!existing) {
        this.cb.onBuild(cell.x, cell.y);
      }
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', () => { dragging = false; });

    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const old = this.camera.scale.x;
        const next = Math.min(3, Math.max(0.3, old * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
        if (next === old) return;
        // 以光标为锚点缩放
        const r = c.getBoundingClientRect();
        const px = e.clientX - r.left;
        const py = e.clientY - r.top;
        this.camera.x = px - ((px - this.camera.x) / old) * next;
        this.camera.y = py - ((py - this.camera.y) / old) * next;
        this.camera.scale.set(next);
        this.clampCamera();
      },
      { passive: false },
    );

    c.addEventListener('pointerleave', () => {
      this.hover = null;
      this.drawHover();
    });
  }

  // -- 绘制 ------------------------------------------------------------------

  private drawGrid(): void {
    const g = this.gridLayer;
    g.clear();
    g.rect(0, 0, GRID_W * TILE, GRID_H * TILE).fill({ color: 0x0d1424 });
    for (let x = 0; x <= GRID_W; x++) {
      g.moveTo(x * TILE, 0).lineTo(x * TILE, GRID_H * TILE);
    }
    for (let y = 0; y <= GRID_H; y++) {
      g.moveTo(0, y * TILE).lineTo(GRID_W * TILE, y * TILE);
    }
    g.stroke({ width: 1, color: 0x7dd3fc, alpha: 0.07 });
    g.rect(0, 0, GRID_W * TILE, GRID_H * TILE).stroke({ width: 2, color: 0x7dd3fc, alpha: 0.25 });
  }

  private drawHover(): void {
    const g = this.hoverLayer;
    g.clear();
    if (!this.hover) return;
    const { x, y } = this.hover;
    const busy = this.occupied.has(`${x},${y}`);
    const color = busy ? 0xf87171 : this.affordable ? 0x4ade80 : 0xfbbf24;
    g.rect(x * TILE + 1, y * TILE + 1, TILE - 2, TILE - 2)
      .fill({ color, alpha: 0.14 })
      .stroke({ width: 1.5, color, alpha: 0.85 });
  }

  private makeSprite(b: Building): Graphics {
    const def = BUILDINGS[b.type];
    const color = def ? Number.parseInt(def.color.slice(1), 16) : 0x94a3b8;
    const g = new Graphics();
    const p = 3;
    g.roundRect(p, p, TILE - p * 2, TILE - p * 2, 4).fill({ color, alpha: 0.28 });
    g.roundRect(p, p, TILE - p * 2, TILE - p * 2, 4).stroke({ width: 1.5, color, alpha: 0.95 });
    // 中心的晶体
    g.moveTo(TILE / 2, TILE * 0.3)
      .lineTo(TILE * 0.7, TILE / 2)
      .lineTo(TILE / 2, TILE * 0.7)
      .lineTo(TILE * 0.3, TILE / 2)
      .closePath()
      .fill({ color, alpha: 0.95 });
    g.position.set(b.x * TILE, b.y * TILE);
    return g;
  }

  // -- 由服务端状态驱动 --------------------------------------------------------

  /** 重连时整体重建（§4.1）：丢弃本地世界，以新快照重画 */
  reset(buildings: Building[]): void {
    for (const s of this.sprites.values()) s.destroy();
    this.sprites.clear();
    this.buildings.clear();
    this.occupied.clear();
    this.buildingLayer.removeChildren();
    for (const b of buildings) this.add(b);
    this.drawHover();
  }

  add(b: Building): void {
    if (this.sprites.has(b.id)) return;
    const s = this.makeSprite(b);
    this.sprites.set(b.id, s);
    this.buildings.set(b.id, b);
    this.occupied.set(`${b.x},${b.y}`, b.id);
    this.buildingLayer.addChild(s);
    this.drawHover();
  }

  remove(id: string): void {
    const b = this.buildings.get(id);
    if (b) {
      this.occupied.delete(`${b.x},${b.y}`);
      this.buildings.delete(id);
    }
    this.sprites.get(id)?.destroy();
    this.sprites.delete(id);
    this.drawHover();
  }

  setAffordable(v: boolean): void {
    if (this.affordable === v) return;
    this.affordable = v;
    this.drawHover();
  }

  get buildingCount(): number {
    return this.buildings.size;
  }
}
