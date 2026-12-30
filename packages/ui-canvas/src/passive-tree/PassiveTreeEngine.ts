import {
  ATTR_META,
  JEWEL_RADII,
  LABEL_ZOOM_THRESHOLD,
  MAX_CAMERA_SCALE,
  MIN_CAMERA_SCALE,
  SPRITE_ZOOM_THRESHOLD,
  TREE_PALETTE,
  classifyNodeKind,
  computeOrbitalArc,
  fitBoundsCamera,
  hitTestNode,
  isAttrNode,
  nodeDotRadius,
  nodeFrameRadius,
  nodeIconRadius,
  worldToScreen,
  zoomCameraAt,
} from './geometry.js';
import { edgeKey } from './graph.js';
import type {
  CameraState,
  PassiveAtlasData,
  PassiveGraphData,
  PassiveNode,
  PassiveTreeCanvasState,
  PassiveTreeController,
  PassiveTreeMountOptions,
  ViewportRect,
  WeaponSetMode,
} from './types.js';

interface EdgeBuckets {
  base: Path2D;
  alloc: Path2D;
  asc: Path2D;
  set1: Path2D;
  set2: Path2D;
  set3: Path2D;
  ghost1: Path2D;
  ghost2: Path2D;
  ghost3: Path2D;
  preview: Path2D;
  ai: Path2D;
}

const WS_KEYS: Array<'set1' | 'set2' | 'set3'> = ['set1', 'set2', 'set3'];

/**
 * Framework-agnostic HTML5 Canvas engine for rendering PoE2's 5,629-node passive tree.
 * Runs exclusively outside React using requestAnimationFrame and batched Path2D draws.
 */
export class PassiveTreeEngine implements PassiveTreeController {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private opts: PassiveTreeMountOptions = {};
  private resizeObserver: ResizeObserver | null = null;

  private graph: PassiveGraphData | null = null;
  private nodeMap: Record<string, PassiveNode> = {};
  private nodeList: PassiveNode[] = [];
  private edges: Array<[number, number]> = [];
  private groupCenters: Record<string, [number, number]> = {};

  private atlas: PassiveAtlasData | null = null;
  private imgIcons: HTMLImageElement | null = null;
  private imgFrames: HTMLImageElement | null = null;
  private iconsReady = false;

  private camera: CameraState = { scale: 0.02, ox: 0, oy: 0 };
  private cssWidth = 600;
  private cssHeight = 500;
  private dpr = 1;

  private rafId = 0;
  private dragging = false;
  private dragMoved = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private hoverId: number | null = null;

  private state: PassiveTreeCanvasState = {
    graphLoaded: false,
    allocatedIds: [],
    weaponSet1Ids: [],
    weaponSet2Ids: [],
    weaponSet3Ids: [],
    previewPathIds: [],
    searchHitIds: [],
    anointOnlyIds: [],
  };

  // Precomputed Sets for fast 60fps lookup
  private allocSet = new Set<number>();
  private ascAllocSet = new Set<number>();
  private set1 = new Set<number>();
  private set2 = new Set<number>();
  private set3 = new Set<number>();
  private canAllocSet = new Set<number>();
  private previewNodeSet = new Set<number>();
  private previewEdgeSet = new Set<string>();
  private aiNodeSet = new Set<number>();
  private aiEdgeSet = new Set<string>();
  private searchHitSet = new Set<number>();
  private anointOnlySet = new Set<number>();

  private boundWheel: ((e: WheelEvent) => void) | null = null;
  private boundMouseDown: ((e: MouseEvent) => void) | null = null;
  private boundMouseMoveWin: ((e: MouseEvent) => void) | null = null;
  private boundMouseUpWin: (() => void) | null = null;
  private boundMouseMove: ((e: MouseEvent) => void) | null = null;
  private boundMouseLeave: (() => void) | null = null;
  private boundClick: ((e: MouseEvent) => void) | null = null;
  private boundContextMenu: ((e: MouseEvent) => void) | null = null;

  mount(canvas: HTMLCanvasElement, opts: PassiveTreeMountOptions = {}): void {
    this.destroy();
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.opts = opts;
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

    if (opts.atlasImageUrl) {
      this.loadAtlasImages(opts.atlasImageUrl, opts.atlasFramesUrl);
    }

    this.requestRender();
  }

  setGraph(graph: PassiveGraphData, atlas?: PassiveAtlasData | null): void {
    this.graph = graph;
    this.nodeMap = graph.nodes ?? {};
    this.nodeList = Object.values(this.nodeMap);
    this.edges = (graph.edges ?? [])
      .map(([a, b]) => [Number(a), Number(b)] as [number, number])
      .filter(([a, b]) => !Number.isNaN(a) && !Number.isNaN(b));
    this.groupCenters = graph.group_centers ?? {};
    this.state = { ...this.state, graphLoaded: true, graph };

    if (atlas) {
      this.atlas = atlas;
      const icons = atlas.images?.icons ?? this.opts.atlasImageUrl;
      const frames = atlas.images?.frames ?? this.opts.atlasFramesUrl;
      if (icons) this.loadAtlasImages(icons, frames);
    }

    this.fitToView(null);
    this.requestRender();
  }

  updateState(next: Partial<PassiveTreeCanvasState>): void {
    if (next.graph && next.graph !== this.graph) {
      this.setGraph(next.graph, next.atlas ?? this.atlas);
    } else if (next.atlas && next.atlas !== this.atlas) {
      this.atlas = next.atlas;
      const icons = next.atlas.images?.icons ?? this.opts.atlasImageUrl;
      const frames = next.atlas.images?.frames ?? this.opts.atlasFramesUrl;
      if (icons) this.loadAtlasImages(icons, frames);
    }

    this.state = { ...this.state, ...next };
    this.rebuildLookupSets();
    this.requestRender();
  }

  focusNode(nodeId: number, zoom?: number): void {
    const node = this.nodeMap[String(nodeId)];
    if (!node) return;
    const fit = this.getFitViewport();
    const targetScale =
      zoom !== undefined
        ? Math.max(MIN_CAMERA_SCALE, Math.min(MAX_CAMERA_SCALE, zoom))
        : Math.max(this.camera.scale, 0.22);
    this.camera = {
      scale: targetScale,
      ox: fit.left + fit.width / 2 - node.x * targetScale,
      oy: fit.top + fit.height / 2 - node.y * targetScale,
    };
    this.emitViewport();
    this.requestRender();
  }

  focusNodes(nodeIds: number[]): void {
    const pts = nodeIds.map((id) => this.nodeMap[String(id)]).filter(Boolean);
    if (!pts.length) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of pts) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    const fit = this.getFitViewport();
    this.camera = fitBoundsCamera(
      { minX: minX - 600, maxX: maxX + 600, minY: minY - 600, maxY: maxY + 600 },
      fit,
      44,
      0.02,
      0.24
    );
    this.emitViewport();
    this.requestRender();
  }

  fitToView(filterAsc: string | null = null): void {
    if (!this.nodeList.length) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of this.nodeList) {
      if (filterAsc === null ? Boolean(n.asc) : n.asc !== filterAsc) continue;
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    if (!Number.isFinite(minX)) return;
    const fit = this.getFitViewport();
    const pad = filterAsc ? 100 : 44;
    const maxScale = filterAsc ? 0.4 : 0.5;
    this.camera = fitBoundsCamera({ minX, maxX, minY, maxY }, fit, pad, MIN_CAMERA_SCALE, maxScale);
    this.emitViewport();
    this.requestRender();
  }

  zoomBy(factor: number, anchorX?: number, anchorY?: number): void {
    const ax = anchorX ?? this.cssWidth / 2;
    const ay = anchorY ?? this.cssHeight / 2;
    this.camera = zoomCameraAt(this.camera, factor, ax, ay);
    this.emitViewport();
    this.requestRender();
  }

  resetView(): void {
    this.fitToView(null);
  }

  getViewport(): { x: number; y: number; zoom: number } {
    return { x: this.camera.ox, y: this.camera.oy, zoom: this.camera.scale };
  }

  getNodeScreenPos(nodeId: number): { x: number; y: number } | null {
    const node = this.nodeMap[String(nodeId)];
    if (!node) return null;
    const [x, y] = worldToScreen(this.camera, node.x, node.y);
    return { x, y };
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
      if (this.boundContextMenu) this.canvas.removeEventListener('contextmenu', this.boundContextMenu);
    }
    if (typeof window !== 'undefined') {
      if (this.boundMouseMoveWin) window.removeEventListener('mousemove', this.boundMouseMoveWin);
      if (this.boundMouseUpWin) window.removeEventListener('mouseup', this.boundMouseUpWin);
    }
    this.canvas = null;
    this.ctx = null;
    this.dragging = false;
  }

  private getFitViewport(): ViewportRect {
    const padL = this.state.paddingLeft ?? 0;
    const padR = this.state.paddingRight ?? 0;
    return {
      left: padL,
      top: 0,
      width: Math.max(180, this.cssWidth - padL - padR),
      height: Math.max(160, this.cssHeight),
    };
  }

  private emitViewport(): void {
    this.opts.onViewportChange?.(this.getViewport());
  }

  private rebuildLookupSets(): void {
    this.allocSet = new Set(this.state.allocatedIds);
    this.ascAllocSet = new Set(this.state.ascAllocatedIds ?? []);
    this.set1 = new Set(this.state.weaponSet1Ids);
    this.set2 = new Set(this.state.weaponSet2Ids);
    this.set3 = new Set(this.state.weaponSet3Ids);
    this.canAllocSet = new Set(this.state.canAllocIds ?? []);
    this.searchHitSet = new Set(this.state.searchHitIds);
    this.anointOnlySet = new Set(this.state.anointOnlyIds);

    this.previewNodeSet = new Set(this.state.previewPathIds);
    this.previewEdgeSet = new Set();
    for (let i = 1; i < this.state.previewPathIds.length; i++) {
      this.previewEdgeSet.add(
        edgeKey(this.state.previewPathIds[i - 1], this.state.previewPathIds[i])
      );
    }

    const aiIds = this.state.aiPathIds ?? [];
    this.aiNodeSet = new Set(aiIds);
    this.aiEdgeSet = new Set();
    for (let i = 1; i < aiIds.length; i++) {
      this.aiEdgeSet.add(edgeKey(aiIds[i - 1], aiIds[i]));
    }
  }

  private loadAtlasImages(iconsUrl: string, framesUrl?: string): void {
    if (typeof Image === 'undefined' || !iconsUrl) return;
    let remaining = framesUrl ? 2 : 1;
    this.iconsReady = false;
    const done = () => {
      remaining -= 1;
      if (remaining <= 0) {
        this.iconsReady = true;
        this.requestRender();
      }
    };
    const iconsImg = new Image();
    iconsImg.onload = done;
    iconsImg.onerror = done;
    iconsImg.src = iconsUrl;
    if (iconsImg.complete && iconsImg.naturalWidth > 0) done();
    this.imgIcons = iconsImg;

    if (framesUrl) {
      const framesImg = new Image();
      framesImg.onload = done;
      framesImg.onerror = done;
      framesImg.src = framesUrl;
      if (framesImg.complete && framesImg.naturalWidth > 0) done();
      this.imgFrames = framesImg;
    }
  }

  private resize(): void {
    if (!this.canvas) return;
    const parent = this.canvas.parentElement;
    const w = parent?.clientWidth || this.canvas.clientWidth || 600;
    const h = parent?.clientHeight || this.canvas.clientHeight || 500;
    this.cssWidth = w;
    this.cssHeight = h;
    this.dpr = this.opts.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const bw = Math.max(1, Math.round(w * this.dpr));
    const bh = Math.max(1, Math.round(h * this.dpr));
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
  }

  private isNodeVisible = (node: PassiveNode): boolean => {
    const ascKey = this.state.ascKey ?? '';
    return !node.asc || node.asc === ascKey;
  };

  private bindEvents(): void {
    const cv = this.canvas;
    if (!cv || typeof window === 'undefined') return;

    this.boundWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = cv.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.16 : 0.86;
      this.zoomBy(factor, e.clientX - rect.left, e.clientY - rect.top);
    };

    this.boundMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this.dragMoved = false;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
    };

    this.boundMouseMoveWin = (e: MouseEvent) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      if (Math.abs(dx) + Math.abs(dy) > 3) {
        this.dragMoved = true;
      }
      this.camera = {
        ...this.camera,
        ox: this.camera.ox + dx,
        oy: this.camera.oy + dy,
      };
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.emitViewport();
      this.requestRender();
    };

    this.boundMouseUpWin = () => {
      this.dragging = false;
    };

    this.boundMouseMove = (e: MouseEvent) => {
      if (this.dragging) return;
      const rect = cv.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const hit = hitTestNode(this.nodeList, this.camera, mx, my, this.isNodeVisible);
      const nextId = hit ? Number(hit.id) : null;
      if (nextId !== this.hoverId) {
        this.hoverId = nextId;
        cv.style.cursor = hit ? 'pointer' : 'grab';
        this.opts.onNodeHover?.(nextId, e.clientX, e.clientY);
        this.requestRender();
      } else if (hit) {
        this.opts.onNodeHover?.(nextId, e.clientX, e.clientY);
      }
    };

    this.boundMouseLeave = () => {
      if (this.hoverId !== null) {
        this.hoverId = null;
        this.opts.onNodeHover?.(null, 0, 0);
        this.requestRender();
      }
    };

    this.boundClick = (e: MouseEvent) => {
      if (this.dragMoved) {
        this.dragMoved = false;
        return;
      }
      const rect = cv.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const hit = hitTestNode(this.nodeList, this.camera, mx, my, this.isNodeVisible);
      if (!hit) {
        this.opts.onBackgroundClick?.();
        return;
      }
      this.opts.onNodeClick?.(Number(hit.id), {
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        button: e.button,
        screenX: mx,
        screenY: my,
      });
    };

    this.boundContextMenu = (e: MouseEvent) => {
      const rect = cv.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const hit = hitTestNode(this.nodeList, this.camera, mx, my, this.isNodeVisible);
      if (!hit) return;
      e.preventDefault();
      this.opts.onNodeContextMenu?.(Number(hit.id), { screenX: mx, screenY: my });
    };

    cv.addEventListener('wheel', this.boundWheel, { passive: false });
    cv.addEventListener('mousedown', this.boundMouseDown);
    cv.addEventListener('mousemove', this.boundMouseMove);
    cv.addEventListener('mouseleave', this.boundMouseLeave);
    cv.addEventListener('click', this.boundClick);
    cv.addEventListener('contextmenu', this.boundContextMenu);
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

  private addEdgeSegment(path: Path2D, a: PassiveNode, b: PassiveNode): void {
    const arc = computeOrbitalArc(a, b, this.groupCenters, this.camera);
    const [x1, y1] = worldToScreen(this.camera, a.x, a.y);
    if (arc) {
      path.moveTo(x1, y1);
      path.arc(arc.cx, arc.cy, arc.radius, arc.startAngle, arc.endAngle, arc.anticlockwise);
      return;
    }
    const [x2, y2] = worldToScreen(this.camera, b.x, b.y);
    path.moveTo(x1, y1);
    path.lineTo(x2, y2);
  }

  private getWsSet(ws: 'set1' | 'set2' | 'set3'): Set<number> {
    if (ws === 'set1') return this.set1;
    if (ws === 'set2') return this.set2;
    return this.set3;
  }

  private getWsColor(ws: 'set1' | 'set2' | 'set3'): string {
    if (ws === 'set1') return TREE_PALETTE.edgeSet1;
    if (ws === 'set2') return TREE_PALETTE.edgeSet2;
    return TREE_PALETTE.edgeSet3;
  }

  private getIconRect(node: PassiveNode): number[] | null {
    const icons = this.atlas?.icons;
    if (!icons || node.i === undefined || node.i === null) return null;
    const entry = icons[String(node.i)];
    if (!entry) return null;
    const kind = classifyNodeKind(node);
    if (kind === 'keystone') return entry.k ?? entry.t ?? entry.n ?? null;
    if (kind === 'notable') return entry.t ?? entry.n ?? null;
    return entry.n ?? entry.t ?? entry.k ?? null;
  }

  private getFrameRect(node: PassiveNode, allocated: boolean, canAlloc: boolean): number[] | null {
    const frames = this.atlas?.frames;
    if (!frames) return null;
    const key = allocated ? 'Allocated' : canAlloc ? 'CanAllocate' : 'Unallocated';
    const kind = classifyNodeKind(node);
    let name: string;
    switch (kind) {
      case 'start':
        name = node.t === '升华起点' || node.t === '昇華起點' ? 'AscendancyStartNode' : 'PSSkillFrameActive';
        break;
      case 'keystone':
        name = `KeystoneFrame${key}`;
        break;
      case 'notable':
        name = `${node.asc ? 'AscendancyFrameNotable' : 'NotableFrame'}${key}`;
        break;
      case 'jewel_socket':
        name = `JewelFrame${key}`;
        break;
      default:
        name = node.asc
          ? `AscendancyFrameNormal${key}`
          : allocated
            ? 'PSSkillFrameActive'
            : canAlloc
              ? 'PSSkillFrameHighlighted'
              : 'PSSkillFrame';
    }
    return frames[name] ?? null;
  }

  private render(): void {
    const ctx = this.ctx;
    const cv = this.canvas;
    if (!ctx || !cv || !this.nodeList.length) return;

    const w = this.cssWidth;
    const h = this.cssHeight;
    const scale = this.camera.scale;
    const margin = 48;
    const inView = (x: number, y: number) =>
      x > -margin && x < w + margin && y > -margin && y < h + margin;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Subtle Obsidian Forge drafting surface backdrop
    ctx.fillStyle = '#111214';
    ctx.fillRect(0, 0, w, h);

    const wsMode: WeaponSetMode = this.state.wsMode ?? 'main';
    const searching = Boolean(this.state.searchQuery?.trim()) || this.searchHitSet.size > 0;
    const spriteAll = this.iconsReady && scale >= SPRITE_ZOOM_THRESHOLD;
    const lang = this.state.lang ?? this.opts.lang ?? 'zh';

    // 0. Jewel radius overlays (4 circular + 8 annulus rings + From Nothing 700)
    const jewelRadii = this.state.jewelRadii ?? {};
    for (const [jid, jcfg] of Object.entries(jewelRadii)) {
      if (!jcfg || !jcfg.enabled) continue;
      const jn = this.nodeMap[jid];
      if (!jn || !this.isNodeVisible(jn)) continue;
      const spec = JEWEL_RADII[jcfg.size] ?? JEWEL_RADII.medium;
      const [jx, jy] = worldToScreen(this.camera, jn.x, jn.y);
      const outerR = spec.r * scale;
      const innerR = spec.inner * scale;
      if (jx + outerR < -margin || jx - outerR > w + margin || jy + outerR < -margin || jy - outerR > h + margin) {
        continue;
      }
      const col = jcfg.color || (spec.isFromNothing ? '#C29B61' : '#5AB3AC');
      ctx.save();
      ctx.fillStyle = col;
      ctx.globalAlpha = innerR > 0 ? 0.12 : 0.085;
      if (innerR > 0) {
        ctx.beginPath();
        ctx.arc(jx, jy, outerR, 0, Math.PI * 2, false);
        ctx.arc(jx, jy, innerR, 0, Math.PI * 2, true);
        ctx.fill('evenodd');
      } else {
        ctx.beginPath();
        ctx.arc(jx, jy, outerR, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 0.85;
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(1.25, Math.min(2.6, 50 * scale));
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.arc(jx, jy, outerR, 0, Math.PI * 2);
      ctx.stroke();
      if (innerR > 0) {
        ctx.globalAlpha = 0.68;
        ctx.beginPath();
        ctx.arc(jx, jy, innerR, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 1. Batched edges (including orbital arcs)
    const buckets: EdgeBuckets = {
      base: new Path2D(),
      alloc: new Path2D(),
      asc: new Path2D(),
      set1: new Path2D(),
      set2: new Path2D(),
      set3: new Path2D(),
      ghost1: new Path2D(),
      ghost2: new Path2D(),
      ghost3: new Path2D(),
      preview: new Path2D(),
      ai: new Path2D(),
    };

    for (const [aId, bId] of this.edges) {
      const a = this.nodeMap[String(aId)];
      const b = this.nodeMap[String(bId)];
      if (!a || !b || !this.isNodeVisible(a) || !this.isNodeVisible(b)) continue;
      const [ax, ay] = worldToScreen(this.camera, a.x, a.y);
      const [bx, by] = worldToScreen(this.camera, b.x, b.y);
      if (!inView(ax, ay) && !inView(bx, by)) continue;

      const ek = edgeKey(aId, bId);
      if (this.aiEdgeSet.has(ek)) {
        this.addEdgeSegment(buckets.ai, a, b);
        continue;
      }
      if (this.previewEdgeSet.has(ek)) {
        this.addEdgeSegment(buckets.preview, a, b);
        continue;
      }
      if (this.ascAllocSet.has(aId) && this.ascAllocSet.has(bId)) {
        this.addEdgeSegment(buckets.asc, a, b);
        continue;
      }
      if (this.allocSet.has(aId) && this.allocSet.has(bId)) {
        this.addEdgeSegment(buckets.alloc, a, b);
        continue;
      }

      let matchedWs = false;
      for (const wk of WS_KEYS) {
        const wset = this.getWsSet(wk);
        if (wset.size === 0) continue;
        const aIn = wset.has(aId);
        const bIn = wset.has(bId);
        if ((aIn || bIn) && (aIn || this.allocSet.has(aId)) && (bIn || this.allocSet.has(bId))) {
          const active = wsMode === 'main' || wsMode === wk;
          const targetBucket = active
            ? buckets[wk]
            : wk === 'set1'
              ? buckets.ghost1
              : wk === 'set2'
                ? buckets.ghost2
                : buckets.ghost3;
          this.addEdgeSegment(targetBucket, a, b);
          matchedWs = true;
        }
      }
      if (!matchedWs) this.addEdgeSegment(buckets.base, a, b);
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.lineWidth = Math.max(0.8, Math.min(1.8, 85 * scale));
    ctx.strokeStyle = TREE_PALETTE.edgeBase;
    ctx.stroke(buckets.base);

    // Inactive weapon set dashed ghost paths
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = Math.max(1.1, Math.min(2.6, 115 * scale));
    ctx.strokeStyle = TREE_PALETTE.edgeGhost1;
    ctx.stroke(buckets.ghost1);
    ctx.strokeStyle = TREE_PALETTE.edgeGhost2;
    ctx.stroke(buckets.ghost2);
    ctx.strokeStyle = TREE_PALETTE.edgeGhost3;
    ctx.stroke(buckets.ghost3);
    ctx.restore();

    // Shared trunk & ascendancy paths
    ctx.lineWidth = Math.max(1.4, Math.min(3.8, 145 * scale));
    ctx.strokeStyle = TREE_PALETTE.edgeAlloc;
    ctx.stroke(buckets.alloc);
    ctx.strokeStyle = TREE_PALETTE.edgeAsc;
    ctx.stroke(buckets.asc);

    // Active Weapon Set paths
    ctx.lineWidth = Math.max(1.8, Math.min(4.4, 165 * scale));
    ctx.strokeStyle = TREE_PALETTE.edgeSet1;
    ctx.stroke(buckets.set1);
    ctx.strokeStyle = TREE_PALETTE.edgeSet2;
    ctx.stroke(buckets.set2);
    ctx.strokeStyle = TREE_PALETTE.edgeSet3;
    ctx.stroke(buckets.set3);

    // Hover BFS preview path & AI proposed path (crisp, zero neon blur)
    const previewColor =
      this.state.previewOk === false
        ? TREE_PALETTE.edgePreviewInvalid
        : wsMode === 'main'
          ? TREE_PALETTE.edgePreviewMain
          : this.getWsColor(wsMode);
    ctx.lineWidth = Math.max(2.0, Math.min(4.8, 185 * scale));
    ctx.strokeStyle = previewColor;
    ctx.stroke(buckets.preview);

    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = Math.max(2.2, Math.min(5.0, 195 * scale));
    ctx.strokeStyle = TREE_PALETTE.edgeAi;
    ctx.stroke(buckets.ai);
    ctx.restore();

    // 2. Nodes
    const startIdNum = this.state.startId !== null && this.state.startId !== undefined ? Number(this.state.startId) : null;
    const ascStartNum = this.state.ascStartId !== null && this.state.ascStartId !== undefined ? Number(this.state.ascStartId) : null;
    const labels: Array<{ node: PassiveNode; sx: number; sy: number; r: number; priority: number; anointed: boolean }> = [];

    for (const node of this.nodeList) {
      if (!this.isNodeVisible(node)) continue;
      const [sx, sy] = worldToScreen(this.camera, node.x, node.y);
      if (!inView(sx, sy)) continue;

      const id = Number(node.id);
      const wsList: Array<'set1' | 'set2' | 'set3'> = [];
      if (this.set1.has(id)) wsList.push('set1');
      if (this.set2.has(id)) wsList.push('set2');
      if (this.set3.has(id)) wsList.push('set3');

      const inShared = this.allocSet.has(id) || this.ascAllocSet.has(id);
      const allocated =
        inShared || (wsMode === 'main' ? wsList.length > 0 : wsList.includes(wsMode));
      const onlyOtherWs = !inShared && wsList.length > 0 && wsMode !== 'main' && !wsList.includes(wsMode);
      const canAlloc = !allocated && this.canAllocSet.has(id);
      const isStart = id === startIdNum || id === ascStartNum;
      const isHover = this.hoverId === id;
      const isSelected =
        this.state.selectedNodeId === id ||
        this.state.selectedSocketId === id ||
        this.state.highlightNodeId === id;
      const onPreview = this.previewNodeSet.has(id);
      const onAi = this.aiNodeSet.has(id) && !allocated;
      const isSearchHit = searching && this.searchHitSet.has(id);
      const anointed = this.state.anointId === id;
      const isAnointOnly = Boolean(node.sp) || this.anointOnlySet.has(id);

      let alpha = 1;
      if (onlyOtherWs && !isHover && !isSelected) alpha = 0.36;
      if (searching && !isSearchHit) alpha = Math.min(alpha, 0.22);
      ctx.globalAlpha = alpha;

      const kind = classifyNodeKind(node);
      const spriteOn = spriteAll || (this.iconsReady && kind !== 'small' && kind !== 'ascendancy');

      if (spriteOn) {
        const iconRect = this.getIconRect(node);
        const frameRect = this.getFrameRect(node, allocated || onlyOtherWs, canAlloc);
        const iconR = Math.max(2.2, nodeIconRadius(node) * scale);
        if (iconRect && this.imgIcons) {
          if (iconR > 6) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(sx, sy, iconR * 0.96, 0, Math.PI * 2);
            ctx.clip();
            ctx.drawImage(
              this.imgIcons,
              iconRect[0],
              iconRect[1],
              iconRect[2],
              iconRect[3],
              sx - iconR,
              sy - iconR,
              iconR * 2,
              iconR * 2
            );
            ctx.restore();
          } else {
            ctx.drawImage(
              this.imgIcons,
              iconRect[0],
              iconRect[1],
              iconRect[2],
              iconRect[3],
              sx - iconR,
              sy - iconR,
              iconR * 2,
              iconR * 2
            );
          }
        }
        if (frameRect && this.imgFrames) {
          const fh = Math.max(4, nodeFrameRadius(node) * scale * 2);
          const fw = fh * (frameRect[2] / Math.max(1, frameRect[3]));
          ctx.drawImage(
            this.imgFrames,
            frameRect[0],
            frameRect[1],
            frameRect[2],
            frameRect[3],
            sx - fw / 2,
            sy - fh / 2,
            fw,
            fh
          );
        }
      } else {
        let fill: string = TREE_PALETTE.nodeSmall;
        if (kind === 'keystone') fill = TREE_PALETTE.nodeKeystone;
        else if (kind === 'notable') fill = TREE_PALETTE.nodeNotable;
        else if (kind === 'jewel_socket') fill = TREE_PALETTE.nodeJewel;
        else if (kind === 'ascendancy') fill = TREE_PALETTE.nodeAsc;
        if (isAnointOnly) fill = TREE_PALETTE.nodeAnoint;
        if (inShared) fill = node.asc ? TREE_PALETTE.nodeAsc : TREE_PALETTE.edgeAlloc;
        else if (wsList.length) {
          const lead = wsMode !== 'main' && wsList.includes(wsMode) ? wsMode : wsList[0];
          fill = this.getWsColor(lead);
        } else if (canAlloc) fill = TREE_PALETTE.nodeCanAlloc;
        if (onPreview) fill = previewColor;
        if (onAi) fill = TREE_PALETTE.edgeAi;
        if (isSearchHit) fill = TREE_PALETTE.nodeSearchHit;
        if (anointed) fill = TREE_PALETTE.nodeAnoint;

        const r = nodeDotRadius(node) * (isStart ? 1.25 : 1) * Math.max(1, Math.min(2.2, scale * 12));
        ctx.beginPath();
        if (kind === 'keystone' || kind === 'jewel_socket') {
          const d = r * 1.32;
          ctx.moveTo(sx, sy - d);
          ctx.lineTo(sx + d, sy);
          ctx.lineTo(sx, sy + d);
          ctx.lineTo(sx - d, sy);
          ctx.closePath();
        } else if (kind === 'notable') {
          ctx.arc(sx, sy, r * 1.15, 0, Math.PI * 2);
        } else {
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
        }
        ctx.fillStyle = fill;
        ctx.fill();
        if (kind === 'keystone' || kind === 'jewel_socket' || kind === 'notable') {
          ctx.strokeStyle = allocated ? '#ECEEF2' : '#272B33';
          ctx.lineWidth = allocated ? 1.4 : 0.9;
          ctx.stroke();
        }
      }

      const ringR = spriteOn
        ? Math.max(4, nodeFrameRadius(node) * scale * 1.08)
        : nodeDotRadius(node) * Math.max(1, Math.min(2.2, scale * 12)) + 2.4;

      // Weapon set segmented outer ring
      if (wsList.length > 0 && !inShared) {
        const segs = wsMode !== 'main' && wsList.includes(wsMode) ? [wsMode] : wsList;
        const step = (Math.PI * 2) / segs.length;
        for (let si = 0; si < segs.length; si++) {
          ctx.beginPath();
          ctx.arc(sx, sy, ringR + 0.8, -Math.PI / 2 + si * step, -Math.PI / 2 + (si + 1) * step);
          ctx.strokeStyle = this.getWsColor(segs[si]);
          ctx.lineWidth = spriteOn ? 2.0 : 1.6;
          ctx.stroke();
        }
      }

      // Interactive / state outlines
      if (isSelected || isHover || onPreview || onAi || isSearchHit || (canAlloc && !spriteOn)) {
        ctx.beginPath();
        ctx.arc(sx, sy, ringR + (wsList.length && !inShared ? 2.4 : 0), 0, Math.PI * 2);
        if (isSelected) {
          ctx.strokeStyle = '#ECEEF2';
          ctx.lineWidth = 2.0;
        } else if (isHover) {
          ctx.strokeStyle = 'rgba(236, 238, 242, 0.88)';
          ctx.lineWidth = 1.6;
        } else if (onPreview) {
          ctx.strokeStyle = previewColor;
          ctx.lineWidth = 1.6;
        } else if (onAi) {
          ctx.strokeStyle = TREE_PALETTE.edgeAi;
          ctx.lineWidth = 1.5;
        } else if (isSearchHit) {
          ctx.strokeStyle = TREE_PALETTE.nodeSearchHit;
          ctx.lineWidth = 1.4;
        } else {
          ctx.strokeStyle = 'rgba(139, 146, 160, 0.45)';
          ctx.lineWidth = 1;
        }
        ctx.stroke();
      }

      // Class start halo
      if (isStart) {
        ctx.beginPath();
        ctx.arc(sx, sy, ringR + 3, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(194, 155, 97, 0.6)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      // Anoint highlight ring (dashed verdigris)
      if (anointed) {
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(sx, sy, ringR + 4, 0, Math.PI * 2);
        ctx.strokeStyle = TREE_PALETTE.nodeAnoint;
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.restore();
      } else if (isAnointOnly) {
        ctx.save();
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.arc(sx, sy, ringR + 2, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(90, 179, 172, 0.55)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }

      // +5 Attribute choice badge (STR / DEX / INT)
      const attrChoice = allocated && isAttrNode(node) ? this.state.attrChoices?.[String(id)] : undefined;
      if (attrChoice && ATTR_META[attrChoice]) {
        const am = ATTR_META[attrChoice];
        ctx.save();
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max(3.2, ringR * 0.78), 0, Math.PI * 2);
        ctx.strokeStyle = am.color;
        ctx.lineWidth = 1.8;
        ctx.stroke();
        if (scale >= 0.085) {
          const ch = lang === 'en' ? am.shortEn : am.shortZh;
          ctx.font = `600 ${Math.max(8, Math.min(12, Math.round(ringR * 1.05)))}px "Outfit", "PingFang SC", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.strokeStyle = TREE_PALETTE.labelStroke;
          ctx.lineWidth = 2.4;
          ctx.strokeText(ch, sx, sy);
          ctx.fillStyle = am.color;
          ctx.fillText(ch, sx, sy);
        }
        ctx.restore();
      }

      const wantLabel =
        anointed ||
        ((isSelected || isHover) && kind !== 'small') ||
        (scale >= LABEL_ZOOM_THRESHOLD && kind !== 'small' && kind !== 'ascendancy') ||
        (scale >= 0.3 && isSearchHit);

      if (wantLabel && (node.n || isStart)) {
        labels.push({
          node,
          sx,
          sy,
          r: ringR,
          priority: isSelected || isHover ? 2 : 1,
          anointed,
        });
      }
    }

    ctx.globalAlpha = 1;

    // 3. Labels pass
    for (const item of labels) {
      let text = item.node.n ?? '';
      if (!text) continue;
      if (item.anointed) text = `${lang === 'en' ? 'Anoint' : '涂油'}·${text}`;
      ctx.font = `600 ${item.priority === 2 ? 12 : 11}px "Outfit", "PingFang SC", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const y = item.sy - item.r - 4;
      ctx.lineWidth = 3;
      ctx.strokeStyle = TREE_PALETTE.labelStroke;
      ctx.strokeText(text, item.sx, y);
      ctx.fillStyle = item.priority === 2 ? TREE_PALETTE.labelPrimary : TREE_PALETTE.labelSecondary;
      ctx.fillText(text, item.sx, y);
    }
  }
}
