export type PassiveNodeKind =
  | 'keystone'
  | 'notable'
  | 'small'
  | 'jewel_socket'
  | 'start'
  | 'ascendancy';

export type WeaponSetMode = 'main' | 'set1' | 'set2' | 'set3';

export type AttrChoice = 'str' | 'dex' | 'int';

export type JewelRadiusKey =
  | 'small'
  | 'medium'
  | 'large'
  | 'veryLarge'
  | 'ring_tiny'
  | 'ring_small'
  | 'ring_medium'
  | 'ring_mediumLarge'
  | 'ring_large'
  | 'ring_veryLarge'
  | 'ring_massive'
  | 'ring_huge'
  | 'fromNothing';

export interface JewelRadiusSpec {
  key: JewelRadiusKey;
  r: number;
  inner: number;
  zh: string;
  tw: string;
  en: string;
  sub: string;
  group: 'circle' | 'ring' | 'keystone';
  remote: boolean;
  isFromNothing?: boolean;
}

export interface JewelRadiusConfig {
  size: JewelRadiusKey;
  color: string;
  enabled: boolean;
}

export interface PassiveNode {
  id: number | string;
  x: number;
  y: number;
  n?: string;
  s?: string[];
  f?: string[];
  t?: string;
  i?: number | string;
  g?: number | string;
  o?: number;
  asc?: string;
  kb?: boolean | number;
  nb?: boolean | number;
  jb?: boolean | number;
  sp?: boolean | number;
  a?: string;
  alias?: string[];
  choices?: Array<{ name?: string; stats?: string[] }>;
}

export interface PassiveAtlasRect extends Array<number> {
  0: number;
  1: number;
  2: number;
  3: number;
}

export interface PassiveAtlasData {
  images?: {
    icons?: string;
    frames?: string;
  };
  icons?: Record<string, { n?: number[]; t?: number[]; k?: number[] }>;
  frames?: Record<string, number[]>;
}

export interface AscendancyOption {
  id?: string;
  name: string;
  start: string | number;
}

export interface ClassOption {
  key: string;
  name: string;
  start: string | number;
  ascendancies?: AscendancyOption[];
  overrides?: Record<string, Partial<PassiveNode>>;
}

export interface PassiveGraphData {
  nodes: Record<string, PassiveNode>;
  edges: Array<[number | string, number | string]>;
  group_centers?: Record<string, [number, number]>;
  class_starts?: Record<string, string | number>;
  class_groups?: Array<{
    start: string | number;
    names: string[];
    ascendancies?: AscendancyOption[];
  }>;
  class_options?: ClassOption[];
  ascendancy_starts?: Record<string, string | number>;
  points?: { total?: number; ascendancy?: number };
}

export interface CameraState {
  scale: number;
  ox: number;
  oy: number;
}

export interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface JewelRadiusStats {
  notables: number;
  smalls: number;
  allocIn: number;
  outer: number;
  inner: number;
}

export interface PassiveTreeMountOptions {
  atlasImageUrl?: string;
  atlasFramesUrl?: string;
  dpr?: number;
  lang?: 'zh' | 'tw' | 'en';
  onNodeClick?: (
    nodeId: number,
    event: { shiftKey: boolean; altKey: boolean; button: number; screenX: number; screenY: number }
  ) => void;
  onNodeContextMenu?: (
    nodeId: number,
    event: { screenX: number; screenY: number }
  ) => void;
  onNodeHover?: (nodeId: number | null, clientX: number, clientY: number) => void;
  onViewportChange?: (viewport: { x: number; y: number; zoom: number }) => void;
  onBackgroundClick?: () => void;
}

export interface PassiveTreeCanvasState {
  graphLoaded: boolean;
  graph?: PassiveGraphData | null;
  atlas?: PassiveAtlasData | null;
  lang?: 'zh' | 'tw' | 'en';
  ascKey?: string;
  startId?: number | string | null;
  ascStartId?: number | string | null;
  wsMode?: WeaponSetMode;
  allocatedIds: number[];
  ascAllocatedIds?: number[];
  weaponSet1Ids: number[];
  weaponSet2Ids: number[];
  weaponSet3Ids: number[];
  canAllocIds?: number[];
  previewPathIds: number[];
  previewOk?: boolean;
  aiPathIds?: number[];
  searchQuery?: string;
  searchHitIds: number[];
  anointOnlyIds: number[];
  anointId?: number | null;
  attrChoices?: Record<string, AttrChoice>;
  jewelRadii?: Record<string, JewelRadiusConfig>;
  selectedSocketId?: number | null;
  selectedNodeId?: number | null;
  highlightNodeId?: number | null;
  paddingLeft?: number;
  paddingRight?: number;
}

export interface PassiveTreeController {
  mount(canvas: HTMLCanvasElement, opts?: PassiveTreeMountOptions): void;
  updateState(state: Partial<PassiveTreeCanvasState>): void;
  setGraph(graph: PassiveGraphData, atlas?: PassiveAtlasData | null): void;
  focusNode(nodeId: number, zoom?: number): void;
  focusNodes(nodeIds: number[]): void;
  fitToView(filterAsc?: string | null): void;
  zoomBy(factor: number, anchorX?: number, anchorY?: number): void;
  resetView(): void;
  getViewport(): { x: number; y: number; zoom: number };
  getNodeScreenPos(nodeId: number): { x: number; y: number } | null;
  destroy(): void;
}
