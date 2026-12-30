import { describe, expect, it } from 'vitest';
import {
  JEWEL_CIRCLE_KEYS,
  JEWEL_RADII,
  JEWEL_RING_KEYS,
  buildAdjacencyMap,
  classifyNodeKind,
  computeAllocatableFrontier,
  computeOrbitalArc,
  findShortestPassivePath,
  fitBoundsCamera,
  getJewelRadiusStats,
  hitTestNode,
  isAttrNode,
  isNodeInJewelRadius,
  isRemoteAllocatable,
  normalizeJewelSizeKey,
  pruneOrphanedIds,
  screenToWorld,
  worldToScreen,
  zoomCameraAt,
  type CameraState,
  type PassiveNode,
} from './index.js';

describe('camera coordinate math', () => {
  it('round-trips worldToScreen and screenToWorld accurately', () => {
    const cam: CameraState = { scale: 0.085, ox: 420, oy: 310 };
    const cases: Array<[number, number]> = [
      [0, 0],
      [-5120, 3200],
      [1234.5, -987.25],
      [14500, 14500],
    ];
    for (const [wx, wy] of cases) {
      const [sx, sy] = worldToScreen(cam, wx, wy);
      const [rx, ry] = screenToWorld(cam, sx, sy);
      expect(rx).toBeCloseTo(wx, 6);
      expect(ry).toBeCloseTo(wy, 6);
    }
  });

  it('keeps the cursor anchor point invariant during zoomCameraAt', () => {
    const cam: CameraState = { scale: 0.05, ox: 250, oy: 190 };
    const anchorX = 340;
    const anchorY = 220;
    const [wxBefore, wyBefore] = screenToWorld(cam, anchorX, anchorY);

    const zoomed = zoomCameraAt(cam, 1.25, anchorX, anchorY);
    const [wxAfter, wyAfter] = screenToWorld(zoomed, anchorX, anchorY);

    expect(zoomed.scale).toBeCloseTo(0.0625, 6);
    expect(wxAfter).toBeCloseTo(wxBefore, 6);
    expect(wyAfter).toBeCloseTo(wyBefore, 6);
  });

  it('clamps zoomCameraAt to configured min/max scale bounds', () => {
    const cam: CameraState = { scale: 0.01, ox: 0, oy: 0 };
    expect(zoomCameraAt(cam, 0.01, 0, 0).scale).toBe(0.004);
    expect(zoomCameraAt(cam, 500, 0, 0).scale).toBe(0.9);
  });

  it('fits world bounds centered within padded viewport', () => {
    const cam = fitBoundsCamera(
      { minX: -1000, maxX: 1000, minY: -500, maxY: 500 },
      { left: 100, top: 0, width: 800, height: 400 },
      40
    );
    const [cx, cy] = worldToScreen(cam, 0, 0);
    expect(cx).toBeCloseTo(500, 4);
    expect(cy).toBeCloseTo(200, 4);
  });
});

describe('orbital arcs & node classification', () => {
  it('computes orbital arc for nodes sharing group and orbit', () => {
    const a: PassiveNode = { id: 1, x: 100, y: 0, g: 10, o: 2 };
    const b: PassiveNode = { id: 2, x: 0, y: 100, g: 10, o: 2 };
    const arc = computeOrbitalArc(a, b, { '10': [0, 0] }, { scale: 1, ox: 0, oy: 0 });
    expect(arc).not.toBeNull();
    expect(arc?.radius).toBeCloseTo(100, 5);
    expect(arc?.anticlockwise).toBe(false);

    // Different orbit returns null
    expect(computeOrbitalArc(a, { ...b, o: 3 }, { '10': [0, 0] }, { scale: 1, ox: 0, oy: 0 })).toBeNull();
  });

  it('classifies all PoE2 node kinds and detects +5 attribute nodes', () => {
    expect(classifyNodeKind({ id: 1, x: 0, y: 0, kb: 1 })).toBe('keystone');
    expect(classifyNodeKind({ id: 2, x: 0, y: 0, jb: 1 })).toBe('jewel_socket');
    expect(classifyNodeKind({ id: 3, x: 0, y: 0, nb: 1 })).toBe('notable');
    expect(classifyNodeKind({ id: 4, x: 0, y: 0, t: '职业起点' })).toBe('start');
    expect(classifyNodeKind({ id: 5, x: 0, y: 0, asc: 'Stormweaver' })).toBe('ascendancy');
    expect(classifyNodeKind({ id: 6, x: 0, y: 0 })).toBe('small');

    expect(isAttrNode({ id: 10, x: 0, y: 0, n: 'Attribute', s: ['+5 to any Attribute'] })).toBe(true);
    expect(isAttrNode({ id: 11, x: 0, y: 0, n: '力', s: ['任何能力值+5'] })).toBe(true);
    expect(isAttrNode({ id: 12, x: 0, y: 0, n: 'Stormweaver', asc: 'Stormweaver', s: ['+5 to any Attribute'] })).toBe(false);
  });
});

describe('jewel radius hit-testing (13 PoE2 radii)', () => {
  it('exposes exact 4 circular + 8 Controlled Metamorphosis rings + From Nothing 700', () => {
    expect(JEWEL_CIRCLE_KEYS).toHaveLength(4);
    expect(JEWEL_RING_KEYS).toHaveLength(8);
    expect(JEWEL_RADII.fromNothing.r).toBe(700);
    expect(JEWEL_RADII.fromNothing.remote).toBe(true);
    expect(Object.keys(JEWEL_RADII)).toHaveLength(13);
    expect(normalizeJewelSizeKey('very_large')).toBe('veryLarge');
    expect(normalizeJewelSizeKey('ringMediumLarge')).toBe('ring_mediumLarge');
    expect(normalizeJewelSizeKey('from_nothing')).toBe('fromNothing');
  });

  it('distinguishes annulus inner vs outer boundary and excludes self/asc/sp nodes', () => {
    const socket: PassiveNode = { id: 100, x: 0, y: 0, jb: 1 };
    const insideRing: PassiveNode = { id: 101, x: 700, y: 0, nb: 1 }; // ring_medium is 665-875
    const insideHole: PassiveNode = { id: 102, x: 400, y: 0, nb: 1 };
    const outsideRing: PassiveNode = { id: 103, x: 950, y: 0, nb: 1 };
    const ascNode: PassiveNode = { id: 104, x: 700, y: 0, asc: 'Witch' };
    const anointOnly: PassiveNode = { id: 105, x: 700, y: 0, sp: 1 };

    expect(isNodeInJewelRadius(socket, insideRing, 'ring_medium')).toBe(true);
    expect(isNodeInJewelRadius(socket, insideHole, 'ring_medium')).toBe(false);
    expect(isNodeInJewelRadius(socket, outsideRing, 'ring_medium')).toBe(false);
    expect(isNodeInJewelRadius(socket, socket, 'ring_medium')).toBe(false);
    expect(isNodeInJewelRadius(socket, ascNode, 'ring_medium')).toBe(false);
    expect(isNodeInJewelRadius(socket, anointOnly, 'ring_medium')).toBe(false);

    const nodes = [socket, insideRing, insideHole, outsideRing, ascNode, anointOnly];
    const map = Object.fromEntries(nodes.map((n) => [String(n.id), n]));
    const stats = getJewelRadiusStats(
      100,
      nodes,
      map,
      { size: 'ring_medium', color: '#5AB3AC', enabled: true },
      new Set([101])
    );
    expect(stats).toEqual({
      notables: 1,
      smalls: 0,
      allocIn: 1,
      outer: 875,
      inner: 665,
    });
  });

  it('hit-tests the closest visible node on screen', () => {
    const nodes: PassiveNode[] = [
      { id: 1, x: 0, y: 0 },
      { id: 2, x: 1000, y: 0 },
      { id: 3, x: 0, y: 0, asc: 'HiddenAsc' },
    ];
    const cam: CameraState = { scale: 0.1, ox: 200, oy: 200 };
    const hit = hitTestNode(nodes, cam, 202, 201, (n) => !n.asc);
    expect(hit?.id).toBe(1);
    expect(hitTestNode(nodes, cam, 50, 50, (n) => !n.asc)).toBeNull();
  });
});

describe('BFS shortest path preview & orphan pruning', () => {
  const nodes: Record<string, PassiveNode> = {
    '1': { id: 1, x: 0, y: 0, t: '职业起点' },
    '2': { id: 2, x: 100, y: 0 },
    '3': { id: 3, x: 200, y: 0 },
    '4': { id: 4, x: 300, y: 0, nb: 1 },
    '5': { id: 5, x: 100, y: 100 },
    '6': { id: 6, x: 200, y: 100 },
    '7': { id: 7, x: 2000, y: 0, jb: 1 },
    '8': { id: 8, x: 2700, y: 0, nb: 1 }, // 700 units from socket 7 -> inside ring_medium (665-875)
  };
  const adj = buildAdjacencyMap(nodes, [
    [1, 2],
    [2, 3],
    [3, 4],
    [1, 5],
    [5, 6],
    [6, 4],
  ]);

  it('finds shortest BFS path from allocated trunk to target', () => {
    const path = findShortestPassivePath({
      targetId: 4,
      baseSet: new Set([1]),
      startId: 1,
      nodes,
      adj,
      pool: 'main',
    });
    expect(path).toEqual([1, 2, 3, 4]);
  });

  it('allows single-node remote allocation inside Controlled Metamorphosis ring', () => {
    const jewelRadii = {
      '7': { size: 'ring_medium' as const, color: '#5AB3AC', enabled: true },
    };
    expect(isRemoteAllocatable(8, nodes, jewelRadii)).toBe(true);
    const path = findShortestPassivePath({
      targetId: 8,
      baseSet: new Set([1]),
      startId: 1,
      nodes,
      adj,
      pool: 'main',
      jewelRadii,
    });
    expect(path).toEqual([8]);
  });

  it('computes allocatable frontier including remote nodes', () => {
    const frontier = computeAllocatableFrontier({
      mainBase: new Set([1, 2]),
      ascBase: new Set(),
      startId: 1,
      ascStartId: null,
      ascKey: '',
      nodes,
      nodeList: Object.values(nodes),
      adj,
      jewelRadii: { '7': { size: 'ring_medium', color: '#5AB3AC', enabled: true } },
    });
    expect(frontier.has(3)).toBe(true);
    expect(frontier.has(5)).toBe(true);
    expect(frontier.has(8)).toBe(true);
    expect(frontier.has(2)).toBe(false);
  });

  it('prunes disconnected orphans while preserving remote-allocatable nodes', () => {
    const kept = pruneOrphanedIds({
      startId: 1,
      allocated: new Set([1, 3, 4, 8]), // node 2 removed -> 3,4 orphaned; 8 is remote
      nodes,
      adj,
      pool: 'main',
      jewelRadii: { '7': { size: 'ring_medium', color: '#5AB3AC', enabled: true } },
    });
    expect(kept.sort((a, b) => a - b)).toEqual([1, 8]);
  });
});
