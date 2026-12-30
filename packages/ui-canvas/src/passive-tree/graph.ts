import { JEWEL_RADII, isNodeInJewelRadius } from './geometry.js';
import type { JewelRadiusConfig, PassiveNode } from './types.js';

export function edgeKey(a: number | string, b: number | string): string {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? `${sa}|${sb}` : `${sb}|${sa}`;
}

export function buildAdjacencyMap(
  nodes: Record<string, PassiveNode>,
  edges: Array<[number | string, number | string]>
): Map<number, number[]> {
  const adj = new Map<number, number[]>();
  for (const key of Object.keys(nodes)) {
    const id = Number(nodes[key].id ?? key);
    if (!Number.isNaN(id)) adj.set(id, []);
  }
  for (const [rawA, rawB] of edges) {
    const a = Number(rawA);
    const b = Number(rawB);
    const listA = adj.get(a);
    const listB = adj.get(b);
    if (listA && listB) {
      listA.push(b);
      listB.push(a);
    }
  }
  return adj;
}

export function isStartNode(node: PassiveNode | null | undefined): boolean {
  if (!node) return false;
  return (
    node.t === '职业起点' ||
    node.t === '職業起點' ||
    node.t === '升华起点' ||
    node.t === '昇華起點' ||
    node.t === 'Class Start' ||
    node.t === 'Ascendancy Start'
  );
}

export function canEnterNode(
  node: PassiveNode | null | undefined,
  pool: 'main' | 'asc',
  ascKey = ''
): boolean {
  if (!node) return false;
  if (isStartNode(node)) return false;
  if (pool === 'main') return !node.asc;
  return Boolean(ascKey) && node.asc === ascKey;
}

export function isSamePool(
  node: PassiveNode | null | undefined,
  pool: 'main' | 'asc',
  ascKey = ''
): boolean {
  if (!node) return false;
  return pool === 'asc' ? Boolean(ascKey) && node.asc === ascKey : !node.asc;
}

export function isRemoteAllocatable(
  targetId: number,
  nodes: Record<string, PassiveNode>,
  jewelRadii: Record<string, JewelRadiusConfig> | undefined
): boolean {
  if (!jewelRadii) return false;
  const target = nodes[String(targetId)];
  if (!target || target.asc || target.sp || isStartNode(target)) return false;
  for (const [jid, cfg] of Object.entries(jewelRadii)) {
    if (!cfg || !cfg.enabled || Number(jid) === targetId) continue;
    const spec = JEWEL_RADII[cfg.size];
    if (!spec || !spec.remote) continue;
    const centerNode = nodes[String(jid)];
    if (!centerNode) continue;
    if (isNodeInJewelRadius(centerNode, target, spec.key)) return true;
  }
  return false;
}

export function computeConnectedSet(
  startId: number | null,
  baseSet: Set<number>,
  nodes: Record<string, PassiveNode>,
  adj: Map<number, number[]>,
  pool: 'main' | 'asc' = 'main',
  ascKey = ''
): Set<number> {
  const reach = new Set<number>();
  if (startId === null || !baseSet.has(startId)) return reach;
  reach.add(startId);
  const stack = [startId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const neighbors = adj.get(cur);
    if (!neighbors) continue;
    for (const nb of neighbors) {
      if (!baseSet.has(nb) || reach.has(nb)) continue;
      if (!isSamePool(nodes[String(nb)], pool, ascKey)) continue;
      reach.add(nb);
      stack.push(nb);
    }
  }
  return reach;
}

export function findShortestPassivePath(options: {
  targetId: number;
  baseSet: Set<number>;
  startId: number | null;
  nodes: Record<string, PassiveNode>;
  adj: Map<number, number[]>;
  pool: 'main' | 'asc';
  ascKey?: string;
  jewelRadii?: Record<string, JewelRadiusConfig>;
}): number[] | null {
  const { targetId, baseSet, startId, nodes, adj, pool, ascKey = '', jewelRadii } = options;
  if (baseSet.has(targetId)) return [targetId];
  const target = nodes[String(targetId)];
  if (!target || !canEnterNode(target, pool, ascKey)) return null;

  if (pool === 'main' && isRemoteAllocatable(targetId, nodes, jewelRadii)) {
    return [targetId];
  }

  const seeds =
    pool === 'main'
      ? computeConnectedSet(startId, baseSet, nodes, adj, 'main')
      : baseSet;

  const prev = new Map<number, number | null>();
  const queue: number[] = [];
  for (const id of seeds) {
    if (!isSamePool(nodes[String(id)], pool, ascKey)) continue;
    prev.set(id, null);
    queue.push(id);
  }

  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const neighbors = adj.get(cur);
    if (!neighbors) continue;
    for (const nb of neighbors) {
      if (prev.has(nb)) continue;
      const node = nodes[String(nb)];
      if (!canEnterNode(node, pool, ascKey)) continue;
      prev.set(nb, cur);
      if (nb === targetId) {
        const path: number[] = [];
        let step: number | null | undefined = nb;
        while (step !== null && step !== undefined) {
          path.push(step);
          step = prev.get(step);
        }
        return path.reverse();
      }
      queue.push(nb);
    }
  }
  return null;
}

export function computeAllocatableFrontier(options: {
  mainBase: Set<number>;
  ascBase: Set<number>;
  startId: number | null;
  ascStartId: number | null;
  ascKey: string;
  nodes: Record<string, PassiveNode>;
  nodeList: PassiveNode[];
  adj: Map<number, number[]>;
  jewelRadii?: Record<string, JewelRadiusConfig>;
}): Set<number> {
  const { mainBase, ascBase, startId, ascStartId, ascKey, nodes, nodeList, adj, jewelRadii } = options;
  const result = new Set<number>();

  const mainSeeds = computeConnectedSet(startId, mainBase, nodes, adj, 'main');
  for (const id of mainSeeds) {
    for (const nb of adj.get(id) ?? []) {
      if (mainBase.has(nb)) continue;
      if (canEnterNode(nodes[String(nb)], 'main')) result.add(nb);
    }
  }

  if (ascKey) {
    const ascSeeds = ascStartId !== null
      ? computeConnectedSet(ascStartId, ascBase, nodes, adj, 'asc', ascKey)
      : ascBase;
    for (const id of ascSeeds) {
      for (const nb of adj.get(id) ?? []) {
        if (ascBase.has(nb)) continue;
        if (canEnterNode(nodes[String(nb)], 'asc', ascKey)) result.add(nb);
      }
    }
  }

  if (jewelRadii && Object.keys(jewelRadii).length > 0) {
    for (const node of nodeList) {
      const id = Number(node.id);
      if (!mainBase.has(id) && isRemoteAllocatable(id, nodes, jewelRadii)) {
        result.add(id);
      }
    }
  }

  return result;
}

export function pruneOrphanedIds(options: {
  startId: number | null;
  allocated: Set<number>;
  nodes: Record<string, PassiveNode>;
  adj: Map<number, number[]>;
  pool: 'main' | 'asc';
  ascKey?: string;
  jewelRadii?: Record<string, JewelRadiusConfig>;
}): number[] {
  const { startId, allocated, nodes, adj, pool, ascKey = '', jewelRadii } = options;
  if (startId === null || !nodes[String(startId)]) return [];
  const reachable = computeConnectedSet(startId, allocated, nodes, adj, pool, ascKey);
  const kept: number[] = [];
  for (const id of allocated) {
    if (
      id === startId ||
      reachable.has(id) ||
      (pool === 'main' && isRemoteAllocatable(id, nodes, jewelRadii))
    ) {
      kept.push(id);
    }
  }
  return kept;
}
