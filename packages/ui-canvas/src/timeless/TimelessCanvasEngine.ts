import { computeOrbitalArc, worldToScreen } from '../passive-tree/geometry.js';
import type { CameraState, PassiveNode } from '../passive-tree/types.js';
import type {
  TimelessCanvasState,
  TimelessHitInfo,
  TimelessMountOptions,
  TimelessPickerController,
  TimelessPickerMode,
  TimelessSocket,
} from './types.js';

interface HitCircle {
  hit: TimelessHitInfo;
  r: number;
}

const DEFAULT_RADIUS = 1200;

/**
 * Dual-mode HTML5 Canvas engine for Timeless Jewels:
 * - 'mini': Single-socket 1200-radius subgraph preview with Desecrated Override, hit, excluded & Tribute states.
 * - 'picker': Full-tree 60-socket interactive picker with faded passive tree backdrop and orbital arcs.
 * Zero React, zero neon glows (Obsidian Forge palette).
 */
export class TimelessCanvasEngine implements TimelessPickerController {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private opts: TimelessMountOptions = {};
  private resizeObserver: ResizeObserver | null = null;

  private cssWidth = 480;
  private cssHeight = 360;
  private dpr = 1;
  private rafId = 0;

  private pickerCamera: CameraState = { scale: 0.02, ox: 0, oy: 0 };
  private pickerBaseScale = 0.02;
  private pickerMidX = 0;
  private pickerMidY = 0;
  private pickerSpanX = 10000;
  private pickerSpanY = 10000;
  private pickerUserMoved = false;

  private dragging = false;
  private dragMoved = false;
  private lastX = 0;
  private lastY = 0;
  private hoverId: number | null = null;
  private hitCircles: HitCircle[] = [];

  private state: TimelessCanvasState = {
    mode: 'mini',
    selectedSocketId: null,
    jewelRadius: DEFAULT_RADIUS,
    sockets: [],
    nodes: {},
    fullGraph: null,
    highlightedNodeIds: [],
    conqueredNodeIds: [],
    desecratedOverrideIds: [],
    excludedNodeIds: [],
    selectedSmallIds: [],
  };

  private boundWheel: ((e: WheelEvent) => void) | null = null;
  private boundMouseDown: ((e: MouseEvent) => void) | null = null;
  private boundMouseMoveWin: ((e: MouseEvent) => void) | null = null;
  private boundMouseUpWin: (() => void) | null = null;
  private boundMouseMove: ((e: MouseEvent) => void) | null = null;
  private boundMouseLeave: (() => void) | null = null;
  private boundClick: ((e: MouseEvent) => void) | null = null;
  private boundDblClick: (() => void) | null = null;

  mount(canvas: HTMLCanvasElement, opts: TimelessMountOptions = {}): void {
    this.destroy();
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.opts = opts;
    if (opts.mode) this.state.mode = opts.mode;
    if (opts.lang) this.state.lang = opts.lang;
    this.dpr = opts.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);

    this.resize();
    this.bindEvents();

    if (typeof ResizeObserver !== 'undefined') {
      const parent = canvas.parentElement ?? canvas;
      this.resizeObserver = new ResizeObserver(() => {
        this.resize();
        this.requestRender();
      });
      this.resizeObserver.observe(parent);
    }

    this.requestRender();
  }

  updateState(next: Partial<TimelessCanvasState>): void {
    const socketsChanged = next.sockets !== undefined && next.sockets !== this.state.sockets;
    this.state = { ...this.state, ...next };
    if (socketsChanged) {
      this.pickerUserMoved = false;
    }
    this.requestRender();
  }

  focusSocket(socketId: number): void {
    this.state = { ...this.state, selectedSocketId: socketId };
    if (this.getMode() === 'picker') {
      const sk = this.findSocket(socketId);
      if (sk) {
        this.computePickerFit();
        const scale = Math.max(this.pickerBaseScale * 2.1, this.pickerCamera.scale);
        this.pickerCamera = {
          scale,
          ox: this.cssWidth / 2 - sk.x * scale,
          oy: this.cssHeight / 2 - sk.y * scale,
        };
        this.pickerUserMoved = true;
      }
    }
    this.requestRender();
  }

  resetView(): void {
    this.pickerUserMoved = false;
    this.computePickerFit();
    this.requestRender();
  }

  destroy(): void {
    if (this.rafId && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.canvas) {
      if (this.boundWheel) this.canvas.removeEventListener('wheel', this.boundWheel);
      if (this.boundMouseDown) this.canvas.removeEventListener('mousedown', this.boundMouseDown);
      if (this.boundMouseMove) this.canvas.removeEventListener('mousemove', this.boundMouseMove);
      if (this.boundMouseLeave) this.canvas.removeEventListener('mouseleave', this.boundMouseLeave);
      if (this.boundClick) this.canvas.removeEventListener('click', this.boundClick);
      if (this.boundDblClick) this.canvas.removeEventListener('dblclick', this.boundDblClick);
    }
    if (typeof window !== 'undefined') {
      if (this.boundMouseMoveWin) window.removeEventListener('mousemove', this.boundMouseMoveWin);
      if (this.boundMouseUpWin) window.removeEventListener('mouseup', this.boundMouseUpWin);
    }
    this.canvas = null;
    this.ctx = null;
    this.dragging = false;
  }

  private getMode(): TimelessPickerMode {
    return this.state.mode ?? this.opts.mode ?? 'mini';
  }

  private findSocket(id: number | null): TimelessSocket | null {
    if (id === null) return null;
    return (this.state.sockets ?? []).find((s) => s.id === id) ?? null;
  }

  private resize(): void {
    if (!this.canvas) return;
    const parent = this.canvas.parentElement;
    const w = parent?.clientWidth || this.canvas.clientWidth || 480;
    const h = parent?.clientHeight || this.canvas.clientHeight || 360;
    this.cssWidth = w;
    this.cssHeight = h;
    this.dpr = this.opts.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const bw = Math.max(1, Math.round(w * this.dpr));
    const bh = Math.max(1, Math.round(h * this.dpr));
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
    if (this.getMode() === 'picker' && !this.pickerUserMoved) {
      this.computePickerFit();
    }
  }

  private computePickerFit(): void {
    const sockets = this.state.sockets ?? [];
    if (!sockets.length) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of sockets) {
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.y > maxY) maxY = s.y;
    }
    if (!Number.isFinite(minX)) return;
    const spanX = Math.max(1000, maxX - minX);
    const spanY = Math.max(1000, maxY - minY);
    const padX = Math.max(54, this.cssWidth * 0.11);
    const padY = Math.max(40, this.cssHeight * 0.1);
    const baseScale = Math.max(
      0.002,
      Math.min(
        (this.cssWidth - padX * 2) / (spanX + 1600),
        (this.cssHeight - padY * 2) / (spanY + 1600)
      )
    );
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    this.pickerBaseScale = baseScale;
    this.pickerMidX = midX;
    this.pickerMidY = midY;
    this.pickerSpanX = spanX;
    this.pickerSpanY = spanY;
    this.pickerCamera = {
      scale: baseScale,
      ox: this.cssWidth / 2 - midX * baseScale,
      oy: this.cssHeight / 2 - midY * baseScale,
    };
  }

  private findHit(mx: number, my: number): TimelessHitInfo | null {
    let best: TimelessHitInfo | null = null;
    let bestD = Infinity;
    for (const entry of this.hitCircles) {
      const d = Math.hypot(mx - entry.hit.x, my - entry.hit.y);
      if (d <= entry.r && d < bestD) {
        best = entry.hit;
        bestD = d;
      }
    }
    return best;
  }

  private bindEvents(): void {
    const cv = this.canvas;
    if (!cv || typeof window === 'undefined') return;

    this.boundWheel = (e: WheelEvent) => {
      if (this.getMode() !== 'picker') return;
      e.preventDefault();
      const rect = cv.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const nextScale = Math.max(
        this.pickerBaseScale * 0.8,
        Math.min(this.pickerBaseScale * 4.5, this.pickerCamera.scale * factor)
      );
      const ratio = nextScale / this.pickerCamera.scale;
      this.pickerCamera = {
        scale: nextScale,
        ox: mx - (mx - this.pickerCamera.ox) * ratio,
        oy: my - (my - this.pickerCamera.oy) * ratio,
      };
      this.pickerUserMoved = true;
      this.requestRender();
    };

    this.boundMouseDown = (e: MouseEvent) => {
      if (this.getMode() !== 'picker' || e.button !== 0) return;
      this.dragging = true;
      this.dragMoved = false;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      cv.style.cursor = 'grabbing';
    };

    this.boundMouseMoveWin = (e: MouseEvent) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      if (Math.hypot(dx, dy) > 4) this.dragMoved = true;
      this.pickerCamera = {
        ...this.pickerCamera,
        ox: this.pickerCamera.ox + dx,
        oy: this.pickerCamera.oy + dy,
      };
      this.pickerUserMoved = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.requestRender();
    };

    this.boundMouseUpWin = () => {
      this.dragging = false;
      if (cv && this.getMode() === 'picker') cv.style.cursor = 'grab';
    };

    this.boundMouseMove = (e: MouseEvent) => {
      if (this.dragging) return;
      const rect = cv.getBoundingClientRect();
      const hit = this.findHit(e.clientX - rect.left, e.clientY - rect.top);
      const nextId = hit ? hit.id : null;
      cv.style.cursor = hit ? 'pointer' : this.getMode() === 'picker' ? 'grab' : 'crosshair';
      if (nextId !== this.hoverId) {
        this.hoverId = nextId;
        this.opts.onNodeHover?.(nextId, e.clientX, e.clientY, hit);
        if (this.getMode() === 'picker') this.requestRender();
      } else if (hit) {
        this.opts.onNodeHover?.(nextId, e.clientX, e.clientY, hit);
      }
    };

    this.boundMouseLeave = () => {
      if (this.hoverId !== null) {
        this.hoverId = null;
        this.opts.onNodeHover?.(null, 0, 0, null);
        if (this.getMode() === 'picker') this.requestRender();
      }
    };

    this.boundClick = (e: MouseEvent) => {
      if (this.dragMoved) {
        this.dragMoved = false;
        return;
      }
      const rect = cv.getBoundingClientRect();
      const hit = this.findHit(e.clientX - rect.left, e.clientY - rect.top);
      if (!hit) return;
      if (hit.kind === 'socket') {
        this.opts.onSocketSelect?.(hit.id);
      } else {
        this.opts.onNodeClick?.(hit);
      }
    };

    this.boundDblClick = () => {
      if (this.getMode() === 'picker') this.resetView();
    };

    cv.addEventListener('wheel', this.boundWheel, { passive: false });
    cv.addEventListener('mousedown', this.boundMouseDown);
    cv.addEventListener('mousemove', this.boundMouseMove);
    cv.addEventListener('mouseleave', this.boundMouseLeave);
    cv.addEventListener('click', this.boundClick);
    cv.addEventListener('dblclick', this.boundDblClick);
    window.addEventListener('mousemove', this.boundMouseMoveWin);
    window.addEventListener('mouseup', this.boundMouseUpWin);
  }

  private requestRender(): void {
    if (this.rafId || typeof requestAnimationFrame === 'undefined') return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.render();
    });
  }

  private render(): void {
    const ctx = this.ctx;
    if (!ctx || this.cssWidth < 2 || this.cssHeight < 2) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
    ctx.fillStyle = '#111214';
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);

    if (this.getMode() === 'picker') {
      this.renderPicker(ctx);
    } else {
      this.renderMini(ctx);
    }
  }

  private renderMini(ctx: CanvasRenderingContext2D): void {
    const w = this.cssWidth;
    const h = this.cssHeight;
    const sk = this.findSocket(this.state.selectedSocketId) ?? this.state.sockets?.[0];
    if (!sk) {
      this.hitCircles = [];
      return;
    }

    const radius = this.state.jewelRadius || sk.radius || DEFAULT_RADIUS;
    const pad = Math.min(28, Math.max(14, Math.min(w, h) * 0.08));
    const scale = Math.max(
      1e-6,
      Math.min((w - pad * 2) / (radius * 2.18), (h - pad * 2) / (radius * 2.18))
    );
    const cx = w / 2;
    const cy = h / 2;
    const toScreen = (x: number, y: number): [number, number] => [
      cx + (x - sk.x) * scale,
      cy + (y - sk.y) * scale,
    ];

    // Radius circle
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius * scale, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(194, 155, 97, 0.055)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(194, 155, 97, 0.45)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    const nodesMap = this.state.nodes ?? {};
    const coords = new Map<number, [number, number]>();
    coords.set(sk.id, [sk.x, sk.y]);
    for (const nid of sk.notables ?? []) {
      const nd = nodesMap[String(nid)];
      if (nd) coords.set(nid, [nd.x, nd.y]);
    }
    for (const kid of sk.keystones ?? []) {
      const nd = nodesMap[String(kid)];
      if (nd) coords.set(kid, [nd.x, nd.y]);
    }
    for (const sm of sk.smalls ?? []) {
      coords.set(sm.id, [sm.x, sm.y]);
    }

    // Subgraph edges
    ctx.save();
    ctx.strokeStyle = 'rgba(139, 146, 160, 0.30)';
    ctx.lineWidth = 1.1;
    for (const [a, b] of sk.edges ?? []) {
      const pa = coords.get(a);
      const pb = coords.get(b);
      if (!pa || !pb) continue;
      const [x1, y1] = toScreen(pa[0], pa[1]);
      const [x2, y2] = toScreen(pb[0], pb[1]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.restore();

    const hitSet = new Set(this.state.highlightedNodeIds);
    const overrideSet = new Set(this.state.desecratedOverrideIds);
    const conqueredSet = new Set(this.state.conqueredNodeIds);
    const excludedSet = new Set(this.state.excludedNodeIds ?? []);
    const smallSet = new Set(this.state.selectedSmallIds ?? []);
    const isUndying = (this.state.jewelType ?? 7) === 7;
    const hits: HitCircle[] = [];

    // Small nodes (Tribute simulation)
    for (const sm of sk.smalls ?? []) {
      const [sx, sy] = toScreen(sm.x, sm.y);
      const picked = smallSet.has(sm.id);
      const r = picked ? 6.5 : 4.2;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = picked ? '#C29B61' : sm.a ? '#3F4656' : '#272B33';
      ctx.fill();
      ctx.strokeStyle = picked ? '#ECEEF2' : 'rgba(236, 238, 242, 0.22)';
      ctx.lineWidth = 1;
      ctx.stroke();
      if (picked && isUndying) {
        ctx.fillStyle = '#111214';
        ctx.font = '600 8px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(sm.a ? '+3' : '+5', sx, sy + 0.5);
      }
      hits.push({
        hit: { kind: 'small', id: sm.id, x: sx, y: sy, isAttr: Boolean(sm.a) },
        r: 9,
      });
    }

    // Notables
    for (const nid of sk.notables ?? []) {
      const nd = nodesMap[String(nid)];
      if (!nd) continue;
      const [nx, ny] = toScreen(nd.x, nd.y);
      const legionInfo = this.state.nodeLegionMap?.[nid];
      const isOv = overrideSet.has(nid) || Boolean(legionInfo?.isOverride);
      const isHit = hitSet.has(nid);
      const isConq = conqueredSet.has(nid);
      const isEx = excludedSet.has(nid);
      const r = isOv || isHit ? 9.5 : 7.5;

      if (isOv || isHit) {
        ctx.beginPath();
        ctx.arc(nx, ny, r + 4, 0, Math.PI * 2);
        ctx.fillStyle = isOv ? 'rgba(142, 162, 216, 0.20)' : 'rgba(90, 179, 172, 0.20)';
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(nx, ny, r, 0, Math.PI * 2);
      ctx.fillStyle = isEx ? '#16181C' : isOv ? '#2C3449' : isHit ? '#1A3B38' : isConq ? '#2D261C' : '#1D2026';
      ctx.fill();
      ctx.strokeStyle = isEx ? '#5C6370' : isOv ? '#8EA2D8' : isHit ? '#5AB3AC' : '#C29B61';
      ctx.lineWidth = isOv || isHit ? 2.1 : 1.4;
      ctx.stroke();

      if (isEx) {
        ctx.beginPath();
        ctx.moveTo(nx - 3.5, ny - 3.5);
        ctx.lineTo(nx + 3.5, ny + 3.5);
        ctx.moveTo(nx + 3.5, ny - 3.5);
        ctx.lineTo(nx - 3.5, ny + 3.5);
        ctx.strokeStyle = '#8B92A0';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      hits.push({
        hit: {
          kind: 'notable',
          id: nid,
          x: nx,
          y: ny,
          legionId: legionInfo?.legionId,
          isOverride: isOv,
          excluded: isEx,
        },
        r: r + 4,
      });
    }

    // Keystones
    for (const kid of sk.keystones ?? []) {
      const nd = nodesMap[String(kid)];
      if (!nd) continue;
      const [kx, ky] = toScreen(nd.x, nd.y);
      const r = 11.5;
      ctx.beginPath();
      ctx.arc(kx, ky, r + 3.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(201, 126, 70, 0.16)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(kx, ky, r, 0, Math.PI * 2);
      ctx.fillStyle = '#2B2017';
      ctx.fill();
      ctx.strokeStyle = '#C97E46';
      ctx.lineWidth = 2.0;
      ctx.stroke();
      hits.push({
        hit: { kind: 'keystone', id: kid, x: kx, y: ky },
        r: r + 4,
      });
    }

    // Center socket
    ctx.beginPath();
    ctx.arc(cx, cy, 10.5, 0, Math.PI * 2);
    ctx.fillStyle = '#1D2026';
    ctx.fill();
    ctx.strokeStyle = '#C29B61';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = '#ECEEF2';
    ctx.fill();

    this.hitCircles = hits;
  }

  private renderPicker(ctx: CanvasRenderingContext2D): void {
    const sockets = this.state.sockets ?? [];
    if (!sockets.length) {
      this.hitCircles = [];
      return;
    }
    if (!this.pickerUserMoved && this.pickerBaseScale === 0.02) {
      this.computePickerFit();
    }

    const w = this.cssWidth;
    const h = this.cssHeight;
    const cam = this.pickerCamera;
    const lang = this.state.lang ?? this.opts.lang ?? 'zh';
    const socketIdSet = new Set(sockets.map((s) => String(s.id)));

    // 1. Directional clock labels
    const [treeCx, treeCy] = worldToScreen(cam, this.pickerMidX, this.pickerMidY);
    const outerRx = this.pickerSpanX * 0.56 * cam.scale;
    const outerRy = this.pickerSpanY * 0.56 * cam.scale;
    const labels: Array<[number, number, string]> =
      lang === 'en'
        ? [
            [0, -1, '12h INT'],
            [0.92, -0.52, '2h INT/DEX'],
            [0.92, 0.52, '4h DEX'],
            [0, 1, '6h STR/DEX'],
            [-0.92, 0.52, '8h STR'],
            [-0.92, -0.52, '10h STR/INT'],
          ]
        : [
            [0, -1, lang === 'tw' ? '12點 智慧' : '12点 智慧'],
            [0.92, -0.52, lang === 'tw' ? '2點 智敏' : '2点 智敏'],
            [0.92, 0.52, lang === 'tw' ? '4點 敏捷' : '4点 敏捷'],
            [0, 1, lang === 'tw' ? '6點 力敏' : '6点 力敏'],
            [-0.92, 0.52, lang === 'tw' ? '8點 力量' : '8点 力量'],
            [-0.92, -0.52, lang === 'tw' ? '10點 力智' : '10点 力智'],
          ];

    ctx.save();
    ctx.fillStyle = 'rgba(194, 155, 97, 0.62)';
    ctx.font = '500 11px "Outfit", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const [dx, dy, txt] of labels) {
      const lx = Math.max(40, Math.min(w - 40, treeCx + dx * outerRx));
      const ly = Math.max(14, Math.min(h - 14, treeCy + dy * outerRy));
      ctx.fillText(txt, lx, ly);
    }
    ctx.restore();

    // 2. Full passive tree faded backdrop
    const fg = this.state.fullGraph;
    if (fg) {
      ctx.save();
      const edgePath = new Path2D();
      const gc = fg.group_centers;
      for (const [aId, bId] of fg.edges ?? []) {
        const a = fg.nodes[String(aId)] as PassiveNode | undefined;
        const b = fg.nodes[String(bId)] as PassiveNode | undefined;
        if (!a || !b || a.asc || b.asc) continue;
        const arc = computeOrbitalArc(a, b, gc, cam);
        const [x1, y1] = worldToScreen(cam, a.x, a.y);
        if (arc) {
          edgePath.moveTo(x1, y1);
          edgePath.arc(arc.cx, arc.cy, arc.radius, arc.startAngle, arc.endAngle, arc.anticlockwise);
        } else {
          const [x2, y2] = worldToScreen(cam, b.x, b.y);
          edgePath.moveTo(x1, y1);
          edgePath.lineTo(x2, y2);
        }
      }
      ctx.strokeStyle = 'rgba(139, 146, 160, 0.14)';
      ctx.lineWidth = Math.max(0.65, Math.min(1.3, 22 * cam.scale));
      ctx.stroke(edgePath);

      const smallPath = new Path2D();
      const rSmall = Math.max(1, Math.min(2.4, 34 * cam.scale));
      for (const n of Object.values(fg.nodes)) {
        if (n.asc || socketIdSet.has(String(n.id))) continue;
        const [nx, ny] = worldToScreen(cam, n.x, n.y);
        if (nx < -10 || nx > w + 10 || ny < -10 || ny > h + 10) continue;
        smallPath.moveTo(nx + rSmall, ny);
        smallPath.arc(nx, ny, rSmall, 0, Math.PI * 2);
      }
      ctx.fillStyle = 'rgba(139, 146, 160, 0.22)';
      ctx.fill(smallPath);
      ctx.restore();
    } else if (this.state.nodes) {
      ctx.save();
      ctx.fillStyle = 'rgba(139, 146, 160, 0.18)';
      for (const nd of Object.values(this.state.nodes)) {
        const [nx, ny] = worldToScreen(cam, nd.x, nd.y);
        ctx.fillRect(nx - 1, ny - 1, 2, 2);
      }
      ctx.restore();
    }

    // 3. 1200-radius rings for active & hovered sockets
    const radiusPx = (this.state.jewelRadius || DEFAULT_RADIUS) * cam.scale;
    const activeSk = this.findSocket(this.state.selectedSocketId);
    const hoverSk = this.hoverId !== null ? this.findSocket(this.hoverId) : null;

    const drawRing = (skObj: TimelessSocket | null, fill: string, stroke: string, dashed: boolean) => {
      if (!skObj) return;
      const [rx, ry] = worldToScreen(cam, skObj.x, skObj.y);
      ctx.save();
      ctx.beginPath();
      ctx.arc(rx, ry, radiusPx, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      if (dashed) ctx.setLineDash([4, 4]);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.restore();
    };

    drawRing(activeSk, 'rgba(90, 179, 172, 0.06)', 'rgba(90, 179, 172, 0.48)', true);
    if (hoverSk && hoverSk.id !== activeSk?.id) {
      drawRing(hoverSk, 'rgba(194, 155, 97, 0.08)', 'rgba(194, 155, 97, 0.72)', false);
    }

    // 4. All 60 sockets
    const ordered = [...sockets].sort((a, b) => {
      const score = (s: TimelessSocket) =>
        s.id === this.hoverId
          ? 3
          : s.id === this.state.selectedSocketId
            ? 2
            : (s.notables?.length ?? 0) >= 14 || (s.maxBaseTribute ?? 0) >= 180
              ? 1
              : 0;
      return score(a) - score(b);
    });

    const zoomBoost = Math.max(
      0.82,
      Math.min(1.4, Math.sqrt(cam.scale / Math.max(0.001, this.pickerBaseScale)))
    );
    const hits: HitCircle[] = [];

    for (const s of ordered) {
      const [sx, sy] = worldToScreen(cam, s.x, s.y);
      const isAct = s.id === this.state.selectedSocketId;
      const isHov = s.id === this.hoverId;
      const notableCount = s.notables?.length ?? 0;
      const isHigh = notableCount >= 14 || (s.maxBaseTribute ?? 0) >= 180;
      const baseR = isAct ? 10 : isHigh ? 8.2 : 7;
      const r = (baseR + (isHov ? 1.5 : 0)) * zoomBoost;

      ctx.beginPath();
      ctx.arc(sx, sy, r + 2.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(17, 18, 20, 0.9)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = isAct ? '#1B4946' : isHigh ? '#3B2F1D' : '#1D2026';
      ctx.fill();
      ctx.strokeStyle = isAct ? '#5AB3AC' : isHov ? '#ECEEF2' : isHigh ? '#C29B61' : '#8EA2D8';
      ctx.lineWidth = isAct || isHov ? 2.2 : isHigh ? 1.8 : 1.4;
      ctx.stroke();

      if (notableCount > 0) {
        ctx.fillStyle = isAct ? '#ECEEF2' : isHigh ? '#ECEEF2' : '#8B92A0';
        ctx.font = `600 ${Math.round((isAct ? 9.5 : 8.5) * zoomBoost)}px "JetBrains Mono", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(notableCount), sx, sy + 0.5);
      }

      hits.push({
        hit: { kind: 'socket', id: s.id, x: sx, y: sy, socket: s },
        r: Math.max(11, r + 4),
      });
    }

    this.hitCircles = hits;
  }
}
