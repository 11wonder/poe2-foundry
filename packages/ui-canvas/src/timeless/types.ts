import type { PassiveGraphData } from '../passive-tree/types.js';

export type TimelessPickerMode = 'mini' | 'picker';

export interface TimelessSmallCoord {
  id: number;
  x: number;
  y: number;
  a?: number | boolean;
}

export interface TimelessSocket {
  id: number;
  x: number;
  y: number;
  slot?: number;
  radius?: number;
  label?: string;
  nearest?: string;
  zone?: string;
  clock?: number;
  maxBaseTribute?: number;
  notables?: number[];
  keystones?: number[];
  smalls?: TimelessSmallCoord[];
  edges?: Array<[number, number]>;
}

export interface TimelessNodeCoord {
  x: number;
  y: number;
  name?: string;
  stats?: string[];
}

export interface TimelessHitInfo {
  kind: 'notable' | 'keystone' | 'small' | 'socket';
  id: number;
  x: number;
  y: number;
  legionId?: string;
  isOverride?: boolean;
  excluded?: boolean;
  isAttr?: boolean;
  socket?: TimelessSocket;
}

export interface TimelessMountOptions {
  dpr?: number;
  mode?: TimelessPickerMode;
  lang?: 'zh' | 'tw' | 'en';
  onSocketSelect?: (socketId: number) => void;
  onNodeClick?: (hit: TimelessHitInfo) => void;
  onNodeHover?: (nodeId: number | null, clientX: number, clientY: number, hit?: TimelessHitInfo | null) => void;
}

export interface TimelessCanvasState {
  mode?: TimelessPickerMode;
  lang?: 'zh' | 'tw' | 'en';
  jewelType?: number;
  selectedSocketId: number | null;
  jewelRadius: number;
  sockets?: TimelessSocket[];
  nodes?: Record<string, TimelessNodeCoord>;
  fullGraph?: PassiveGraphData | null;
  highlightedNodeIds: number[];
  conqueredNodeIds: number[];
  desecratedOverrideIds: number[];
  excludedNodeIds?: number[];
  selectedSmallIds?: number[];
  nodeLegionMap?: Record<number, { legionId: string; isOverride?: boolean }>;
}

export interface TimelessPickerController {
  mount(canvas: HTMLCanvasElement, opts?: TimelessMountOptions): void;
  updateState(state: Partial<TimelessCanvasState>): void;
  focusSocket(socketId: number): void;
  resetView(): void;
  destroy(): void;
}

export interface TimelessSweepRequest {
  jewelType: string | number;
  conqueror?: string;
  socketIds: number[];
  targets: Record<string, number>;
  minTotal: number;
  override1?: string;
  override2?: string;
  excludedNodes?: Record<string, number[]>;
  lang?: 'zh' | 'tw' | 'en';
  seedMin?: number;
  seedMax?: number;
}

export interface TimelessSweepMatch {
  seed: number;
  socketId: number;
  totalHits: number;
  counts: Record<string, number>;
  equivSeeds: number[];
}

export interface TimelessSweepProgress {
  doneSockets: number;
  totalSockets: number;
  foundCount: number;
  percent: number;
}

export interface TimelessSweepResult {
  matches: TimelessSweepMatch[];
  totalMatched: number;
  elapsedMs: number;
  aborted: boolean;
  engine: 'wasm' | 'http';
}

export type TimelessSweepRunner = (
  req: TimelessSweepRequest,
  onProgress: (progress: TimelessSweepProgress) => void,
  signal: AbortSignal
) => Promise<{ matches: TimelessSweepMatch[]; totalMatched: number }>;
