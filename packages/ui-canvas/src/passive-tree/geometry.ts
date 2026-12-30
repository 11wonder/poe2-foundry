import type {
  AttrChoice,
  CameraState,
  JewelRadiusConfig,
  JewelRadiusKey,
  JewelRadiusSpec,
  JewelRadiusStats,
  PassiveNode,
  PassiveNodeKind,
  ViewportRect,
} from './types.js';

export const MIN_CAMERA_SCALE = 0.004;
export const MAX_CAMERA_SCALE = 0.9;
export const SPRITE_ZOOM_THRESHOLD = 0.05;
export const LABEL_ZOOM_THRESHOLD = 0.16;

export const ATTR_META: Record<
  AttrChoice,
  { zh: string; tw: string; en: string; shortZh: string; shortEn: string; color: string }
> = {
  str: { zh: '力量', tw: '力量', en: 'Strength', shortZh: '力', shortEn: 'S', color: '#C95D63' },
  dex: { zh: '敏捷', tw: '敏捷', en: 'Dexterity', shortZh: '敏', shortEn: 'D', color: '#5AB3AC' },
  int: { zh: '智慧', tw: '智慧', en: 'Intelligence', shortZh: '智', shortEn: 'I', color: '#8EA2D8' },
};

/**
 * Obsidian Forge-harmonized palette for weapon set layers & passive states.
 * Pure black (#000000) and neon outer glows are strictly avoided.
 */
export const TREE_PALETTE = {
  edgeBase: 'rgba(139, 146, 160, 0.36)',
  edgeAlloc: '#C29B61',
  edgeAsc: '#8EA2D8',
  edgeSet1: '#C95D63',
  edgeSet2: '#5AB3AC',
  edgeSet3: '#8EA2D8',
  edgeGhost1: 'rgba(201, 93, 99, 0.32)',
  edgeGhost2: 'rgba(90, 179, 172, 0.30)',
  edgeGhost3: 'rgba(142, 162, 216, 0.30)',
  edgePreviewMain: '#C97E46',
  edgePreviewInvalid: '#C95D63',
  edgeAi: '#C29B61',
  nodeSmall: '#5C6370',
  nodeNotable: '#C29B61',
  nodeKeystone: '#C97E46',
  nodeJewel: '#5AB3AC',
  nodeAsc: '#8EA2D8',
  nodeCanAlloc: '#8B92A0',
  nodeAlloc: '#ECEEF2',
  nodeSearchHit: '#5AB3AC',
  nodeAnoint: '#5AB3AC',
  labelPrimary: '#ECEEF2',
  labelSecondary: '#C29B61',
  labelStroke: 'rgba(17, 18, 20, 0.92)',
} as const;

export const JEWEL_RADII: Record<JewelRadiusKey, JewelRadiusSpec> = {
  // 4 Standard Circular Jewels (Time-Lost / Against the Darkness)
  small: {
    key: 'small',
    r: 700,
    inner: 0,
    zh: '小',
    tw: '小',
    en: 'Small',
    sub: '700',
    group: 'circle',
    remote: false,
  },
  medium: {
    key: 'medium',
    r: 805,
    inner: 0,
    zh: '中',
    tw: '中',
    en: 'Medium',
    sub: '805',
    group: 'circle',
    remote: false,
  },
  large: {
    key: 'large',
    r: 910,
    inner: 0,
    zh: '大',
    tw: '大',
    en: 'Large',
    sub: '910',
    group: 'circle',
    remote: false,
  },
  veryLarge: {
    key: 'veryLarge',
    r: 1050,
    inner: 0,
    zh: '超大',
    tw: '超大',
    en: 'V.Large',
    sub: '1050',
    group: 'circle',
    remote: false,
  },
  // 8 Controlled Metamorphosis Annulus Rings (Remote Allocation)
  ring_tiny: {
    key: 'ring_tiny',
    r: 665,
    inner: 455,
    zh: '极小环',
    tw: '極小環',
    en: 'Tiny',
    sub: '455-665',
    group: 'ring',
    remote: true,
  },
  ring_small: {
    key: 'ring_small',
    r: 770,
    inner: 560,
    zh: '小环',
    tw: '小環',
    en: 'Small',
    sub: '560-770',
    group: 'ring',
    remote: true,
  },
  ring_medium: {
    key: 'ring_medium',
    r: 875,
    inner: 665,
    zh: '中环',
    tw: '中環',
    en: 'Medium',
    sub: '665-875',
    group: 'ring',
    remote: true,
  },
  ring_mediumLarge: {
    key: 'ring_mediumLarge',
    r: 980,
    inner: 770,
    zh: '中大环',
    tw: '中大環',
    en: 'Med-L',
    sub: '770-980',
    group: 'ring',
    remote: true,
  },
  ring_large: {
    key: 'ring_large',
    r: 1085,
    inner: 875,
    zh: '大环',
    tw: '大環',
    en: 'Large',
    sub: '875-1085',
    group: 'ring',
    remote: true,
  },
  ring_veryLarge: {
    key: 'ring_veryLarge',
    r: 1190,
    inner: 980,
    zh: '超大环',
    tw: '超大環',
    en: 'V.Large',
    sub: '980-1190',
    group: 'ring',
    remote: true,
  },
  ring_massive: {
    key: 'ring_massive',
    r: 1365,
    inner: 1155,
    zh: '巨环',
    tw: '巨環',
    en: 'Massive',
    sub: '1155-1365',
    group: 'ring',
    remote: true,
  },
  ring_huge: {
    key: 'ring_huge',
    r: 1470,
    inner: 1260,
    zh: '极巨环',
    tw: '極巨環',
    en: 'Huge',
    sub: '1260-1470',
    group: 'ring',
    remote: true,
  },
  // From Nothing Keystone Radius (700, Remote Allocation)
  fromNothing: {
    key: 'fromNothing',
    r: 700,
    inner: 0,
    zh: '从无到有',
    tw: '從無到有',
    en: 'From Nothing',
    sub: '700',
    group: 'keystone',
    remote: true,
    isFromNothing: true,
  },
};

export const JEWEL_CIRCLE_KEYS: JewelRadiusKey[] = [
  'small',
  'medium',
  'large',
  'veryLarge',
];

export const JEWEL_RING_KEYS: JewelRadiusKey[] = [
  'ring_tiny',
  'ring_small',
  'ring_medium',
  'ring_mediumLarge',
  'ring_large',
  'ring_veryLarge',
  'ring_massive',
  'ring_huge',
];

export const JEWEL_COLORS = [
  '#5AB3AC',
  '#8EA2D8',
  '#C29B61',
  '#C97E46',
  '#C95D63',
  '#8B92A0',
] as const;

export function normalizeJewelSizeKey(raw: unknown): JewelRadiusKey {
  const key = String(raw ?? '').trim();
  if (key in JEWEL_RADII) return key as JewelRadiusKey;
  const map: Record<string, JewelRadiusKey> = {
    very_large: 'veryLarge',
    verylarge: 'veryLarge',
    ringtiny: 'ring_tiny',
    ringsmall: 'ring_small',
    ringmedium: 'ring_medium',
    ringmediumlarge: 'ring_mediumLarge',
    ringlarge: 'ring_large',
    ringverylarge: 'ring_veryLarge',
    ringmassive: 'ring_massive',
    ringhuge: 'ring_huge',
    from_nothing: 'fromNothing',
    fromnothing: 'fromNothing',
    tiny: 'ring_tiny',
    mediumlarge: 'ring_mediumLarge',
    massive: 'ring_massive',
    huge: 'ring_huge',
  };
  return map[key.toLowerCase()] ?? 'medium';
}

export function classifyNodeKind(node: PassiveNode): PassiveNodeKind {
  if (node.kb || node.t === '基石天赋' || node.t === '基石天賦' || node.t === 'Keystone') {
    return 'keystone';
  }
  if (node.jb || node.t === '珠宝插槽' || node.t === '珠寶插槽' || node.t === 'Jewel Socket') {
    return 'jewel_socket';
  }
  if (node.t === '职业起点' || node.t === '職業起點' || node.t === '升华起点' || node.t === '昇華起點' || node.t === 'Class Start' || node.t === 'Ascendancy Start') {
    return 'start';
  }
  if (node.nb || node.t === '核心天赋' || node.t === '核心天賦' || node.t === 'Notable') {
    return 'notable';
  }
  if (node.asc) {
    return 'ascendancy';
  }
  return 'small';
}

export function nodeIconRadius(node: PassiveNode): number {
  switch (classifyNodeKind(node)) {
    case 'keystone':
      return 69;
    case 'notable':
    case 'jewel_socket':
      return 49;
    case 'start':
      return 62;
    case 'ascendancy':
      return 38;
    default:
      return 34;
  }
}

export function nodeFrameRadius(node: PassiveNode): number {
  switch (classifyNodeKind(node)) {
    case 'keystone':
      return 109;
    case 'notable':
    case 'jewel_socket':
    case 'start':
      return 76;
    case 'ascendancy':
      return 54;
    default:
      return 51;
  }
}

export function nodeDotRadius(node: PassiveNode): number {
  switch (classifyNodeKind(node)) {
    case 'keystone':
      return 3.4;
    case 'start':
      return 3.6;
    case 'notable':
    case 'jewel_socket':
      return 2.4;
    case 'ascendancy':
      return 1.7;
    default:
      return 1.4;
  }
}

export function isAttrNode(node: PassiveNode | null | undefined): boolean {
  if (!node || node.asc) return false;
  const blob = `${node.n ?? ''} ${(node.s ?? []).join(' ')}`;
  return /^Attribute\b|\(能力\)|任何能力值\+5|\+5 to any Attribute/i.test(blob);
}

export function worldToScreen(
  camera: CameraState,
  worldX: number,
  worldY: number
): [number, number] {
  return [worldX * camera.scale + camera.ox, worldY * camera.scale + camera.oy];
}

export function screenToWorld(
  camera: CameraState,
  screenX: number,
  screenY: number
): [number, number] {
  const safeScale = camera.scale === 0 ? 1 : camera.scale;
  return [(screenX - camera.ox) / safeScale, (screenY - camera.oy) / safeScale];
}

export function zoomCameraAt(
  camera: CameraState,
  factor: number,
  anchorX: number,
  anchorY: number,
  minScale = MIN_CAMERA_SCALE,
  maxScale = MAX_CAMERA_SCALE
): CameraState {
  const nextScale = Math.max(minScale, Math.min(maxScale, camera.scale * factor));
  const [worldX, worldY] = screenToWorld(camera, anchorX, anchorY);
  return {
    scale: nextScale,
    ox: anchorX - worldX * nextScale,
    oy: anchorY - worldY * nextScale,
  };
}

export function fitBoundsCamera(
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  viewport: ViewportRect,
  pad = 44,
  minScale = MIN_CAMERA_SCALE,
  maxScale = 0.5
): CameraState {
  const usableW = Math.max(40, viewport.width - pad);
  const usableH = Math.max(40, viewport.height - pad);
  const spanX = Math.max(1, bounds.maxX - bounds.minX);
  const spanY = Math.max(1, bounds.maxY - bounds.minY);
  const scale = Math.max(
    minScale,
    Math.min(maxScale, Math.min(usableW / spanX, usableH / spanY))
  );
  const midX = (bounds.minX + bounds.maxX) / 2;
  const midY = (bounds.minY + bounds.maxY) / 2;
  return {
    scale,
    ox: viewport.left + viewport.width / 2 - midX * scale,
    oy: viewport.top + viewport.height / 2 - midY * scale,
  };
}

export interface OrbitalArcGeometry {
  cx: number;
  cy: number;
  radius: number;
  startAngle: number;
  endAngle: number;
  anticlockwise: boolean;
}

export function computeOrbitalArc(
  a: PassiveNode,
  b: PassiveNode,
  groupCenters: Record<string, [number, number]> | undefined,
  camera: CameraState
): OrbitalArcGeometry | null {
  if (!groupCenters || a.g === undefined || a.g === null || a.g === '' || a.g !== b.g || a.o !== b.o) {
    return null;
  }
  const center = groupCenters[String(a.g)];
  if (!center) return null;
  const [x1, y1] = worldToScreen(camera, a.x, a.y);
  const [x2, y2] = worldToScreen(camera, b.x, b.y);
  const [cx, cy] = worldToScreen(camera, center[0], center[1]);
  const radius = Math.hypot(x1 - cx, y1 - cy);
  if (radius <= 2) return null;
  const startAngle = Math.atan2(y1 - cy, x1 - cx);
  const a2 = Math.atan2(y2 - cy, x2 - cx);
  let delta = a2 - startAngle;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return {
    cx,
    cy,
    radius,
    startAngle,
    endAngle: startAngle + delta,
    anticlockwise: delta < 0,
  };
}

export function isPointInJewelRadius(
  centerX: number,
  centerY: number,
  nodeX: number,
  nodeY: number,
  spec: JewelRadiusSpec
): boolean {
  const dist = Math.hypot(nodeX - centerX, nodeY - centerY);
  return dist >= spec.inner && dist <= spec.r;
}

export function isNodeInJewelRadius(
  socket: PassiveNode,
  target: PassiveNode,
  sizeKey: JewelRadiusKey
): boolean {
  if (String(socket.id) === String(target.id)) return false;
  if (target.asc || target.sp) return false;
  const spec = JEWEL_RADII[sizeKey];
  if (!spec) return false;
  return isPointInJewelRadius(socket.x, socket.y, target.x, target.y, spec);
}

export function getJewelRadiusStats(
  socketId: number | string,
  nodes: PassiveNode[],
  nodeMap: Record<string, PassiveNode>,
  jewelCfg: JewelRadiusConfig | null | undefined,
  allocatedSet: Set<number>
): JewelRadiusStats | null {
  if (!jewelCfg || !jewelCfg.enabled) return null;
  const socket = nodeMap[String(socketId)];
  if (!socket) return null;
  const spec = JEWEL_RADII[jewelCfg.size] ?? JEWEL_RADII.medium;
  let notables = 0;
  let smalls = 0;
  let allocIn = 0;
  for (const node of nodes) {
    if (!isNodeInJewelRadius(socket, node, spec.key)) continue;
    const kind = classifyNodeKind(node);
    if (kind === 'notable') notables++;
    else if (kind === 'small') smalls++;
    if (allocatedSet.has(Number(node.id))) allocIn++;
  }
  return { notables, smalls, allocIn, outer: spec.r, inner: spec.inner };
}

export function hitTestNode(
  nodes: PassiveNode[],
  camera: CameraState,
  screenX: number,
  screenY: number,
  isVisible: (node: PassiveNode) => boolean = () => true,
  minHitRadius = 7
): PassiveNode | null {
  let best: PassiveNode | null = null;
  let bestDist = Infinity;
  for (const node of nodes) {
    if (!isVisible(node)) continue;
    const [sx, sy] = worldToScreen(camera, node.x, node.y);
    const hitR = Math.max(minHitRadius, nodeFrameRadius(node) * camera.scale);
    const dx = sx - screenX;
    const dy = sy - screenY;
    if (Math.abs(dx) > hitR || Math.abs(dy) > hitR) continue;
    const dist = Math.hypot(dx, dy);
    if (dist <= hitR && dist < bestDist) {
      bestDist = dist;
      best = node;
    }
  }
  return best;
}
