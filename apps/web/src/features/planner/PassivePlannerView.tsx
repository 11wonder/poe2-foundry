import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CardSummary, TreePlan } from '@p2f/types';
import {
  ATTR_META,
  JEWEL_CIRCLE_KEYS,
  JEWEL_COLORS,
  JEWEL_RADII,
  JEWEL_RING_KEYS,
  PassiveTreeEngine,
  buildAdjacencyMap,
  classifyNodeKind,
  computeAllocatableFrontier,
  findShortestPassivePath,
  getJewelRadiusStats,
  isAttrNode,
  pruneOrphanedIds,
  type AttrChoice,
  type ClassOption,
  type JewelRadiusConfig,
  type JewelRadiusKey,
  type PassiveAtlasData,
  type PassiveGraphData,
  type PassiveNode,
  type WeaponSetMode,
} from '@p2f/ui-canvas';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { usePlannerStore } from '../../stores/plannerStore.js';
import { PlannerPlansDrawer, PlannerSidebar } from './PlannerSidebar.js';
import {
  aggregatePassiveStats,
  buildShareUrl,
  buildTreePlanRecord,
  decodeAnyTreeCode,
  encodePoe210Code,
  extractJewelRadii,
} from './shareCodec.js';
import './planner.css';

export interface AiTreeProposalBar {
  label: string;
  proposedIds: number[];
  diffSummary?: string;
  onConfirm: () => void;
  onUndo?: () => void;
  onDismiss: () => void;
}

export interface PassivePlannerViewProps {
  /** Optional externally-driven AI proposed path overlay & confirm bar */
  aiProposal?: AiTreeProposalBar | null;
  /** Optional external attach-to-chat toggle state */
  attachedToChat?: boolean;
  onAttachToChatChange?: (attached: boolean, plan: TreePlan) => void;
  /** Optional node ID to auto-focus on mount (e.g. from Timeless "Locate in Tree") */
  focusNodeId?: number | null;
}

const WS_DOT_COLOR: Record<WeaponSetMode, string> = {
  main: '#C29B61',
  set1: '#C95D63',
  set2: '#5AB3AC',
  set3: '#8EA2D8',
};

export function PassivePlannerView({
  aiProposal = null,
  attachedToChat: attachedProp,
  onAttachToChatChange,
  focusNodeId = null,
}: PassivePlannerViewProps) {
  const { lang } = useI18n();
  const { transport, storage } = usePlatform();
  const isEn = lang === 'en';
  const isTw = lang === 'tw';

  const setStorePlans = usePlannerStore((s) => s.setPlans);
  const setStoreActivePlanId = usePlannerStore((s) => s.setActivePlanId);
  const setStoreAllocatedIds = usePlannerStore((s) => s.setAllocatedIds);
  const setStoreWeaponSet = usePlannerStore((s) => s.setWeaponSet);
  const setStoreSearchQuery = usePlannerStore((s) => s.setSearchQuery);
  const setStorePreviewPathIds = usePlannerStore((s) => s.setPreviewPathIds);
  const storePlans = usePlannerStore((s) => s.plans);
  const storeActivePlanId = usePlannerStore((s) => s.activePlanId);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<PassiveTreeEngine | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const undoStackRef = useRef<TreePlan[]>([]);
  const toastTimerRef = useRef<number | null>(null);

  const [graph, setGraph] = useState<PassiveGraphData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [classKey, setClassKey] = useState('');
  const [startId, setStartId] = useState<number | null>(null);
  const [ascName, setAscName] = useState('');
  const [ascStartId, setAscStartId] = useState<number | null>(null);
  const [wsMode, setWsMode] = useState<WeaponSetMode>('main');

  const [allocatedIds, setAllocatedIds] = useState<number[]>([]);
  const [ascAllocatedIds, setAscAllocatedIds] = useState<number[]>([]);
  const [weaponSet1, setWeaponSet1] = useState<number[]>([]);
  const [weaponSet2, setWeaponSet2] = useState<number[]>([]);
  const [weaponSet3, setWeaponSet3] = useState<number[]>([]);
  const [attrChoices, setAttrChoices] = useState<Record<string, AttrChoice>>({});
  const [jewelRadii, setJewelRadii] = useState<Record<string, JewelRadiusConfig>>({});
  const [anointId, setAnointId] = useState<number | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [previewPathIds, setPreviewPathIds] = useState<number[]>([]);
  const [previewOk, setPreviewOk] = useState(true);
  const [selectedNodeId, setSelectedNodeId] = useState<number | null>(null);
  const [jewelPopId, setJewelPopId] = useState<number | null>(null);
  const [pendingJewelColor, setPendingJewelColor] = useState<string>(JEWEL_COLORS[0]);
  const [hoverInfo, setHoverInfo] = useState<{ id: number; x: number; y: number } | null>(null);

  const [plansOpen, setPlansOpen] = useState(false);
  const [sideOpen, setSideOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [planName, setPlanName] = useState('New Plan 1');
  const [codeText, setCodeText] = useState('');
  const [cards, setCards] = useState<CardSummary[]>([]);
  const [cardPickerOpen, setCardPickerOpen] = useState(false);
  const [attachedLocal, setAttachedLocal] = useState(false);
  const [toast, setToast] = useState<{ msg: string; warn?: boolean } | null>(null);
  const [canUndo, setCanUndo] = useState(false);

  const attachedToChat = attachedProp ?? attachedLocal;

  const showToast = useCallback((msg: string, warn = false) => {
    setToast({ msg, warn });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const nodeMap = useMemo<Record<string, PassiveNode>>(() => graph?.nodes ?? {}, [graph]);
  const nodeList = useMemo<PassiveNode[]>(() => Object.values(nodeMap), [nodeMap]);
  const adj = useMemo(() => buildAdjacencyMap(nodeMap, graph?.edges ?? []), [nodeMap, graph]);
  const classOptions = useMemo<ClassOption[]>(() => {
    if (!graph) return [];
    if (graph.class_options?.length) return graph.class_options;
    return (graph.class_groups ?? []).map((g) => ({
      key: String(g.start),
      name: g.names.filter(Boolean).join(' / ') || `Start ${g.start}`,
      start: g.start,
      ascendancies: g.ascendancies,
    }));
  }, [graph]);

  const maxTotalPts = graph?.points?.total ?? 123;
  const maxAscPts = graph?.points?.ascendancy ?? 8;

  const isMasterAtArms = useMemo(
    () => /master at arms|万兵之主|武器大师|萬兵之主/i.test(ascName),
    [ascName]
  );
  const supportsSet3 = isMasterAtArms || weaponSet3.length > 0;

  const activeOpt = useMemo(
    () => classOptions.find((o) => o.key === classKey) ?? null,
    [classOptions, classKey]
  );

  const sharedSpent = useMemo(
    () => Math.max(0, allocatedIds.length - (startId !== null && allocatedIds.includes(startId) ? 1 : 0)),
    [allocatedIds, startId]
  );
  const ascSpent = useMemo(
    () => Math.max(0, ascAllocatedIds.length - (ascStartId !== null && ascAllocatedIds.includes(ascStartId) ? 1 : 0)),
    [ascAllocatedIds, ascStartId]
  );
  const totalSpent = useMemo(
    () => sharedSpent + Math.max(weaponSet1.length, weaponSet2.length, weaponSet3.length),
    [sharedSpent, weaponSet1, weaponSet2, weaponSet3]
  );

  const anointOnlyIds = useMemo(
    () => nodeList.filter((n) => Boolean(n.sp)).map((n) => Number(n.id)),
    [nodeList]
  );

  const canAllocIds = useMemo(() => {
    if (!nodeList.length) return [];
    const mainBase = new Set(allocatedIds);
    if (wsMode === 'set1') weaponSet1.forEach((id) => mainBase.add(id));
    if (wsMode === 'set2') weaponSet2.forEach((id) => mainBase.add(id));
    if (wsMode === 'set3') weaponSet3.forEach((id) => mainBase.add(id));
    const frontier = computeAllocatableFrontier({
      mainBase,
      ascBase: new Set(ascAllocatedIds),
      startId,
      ascStartId,
      ascKey: ascName,
      nodes: nodeMap,
      nodeList,
      adj,
      jewelRadii,
    });
    return Array.from(frontier);
  }, [
    nodeList,
    allocatedIds,
    weaponSet1,
    weaponSet2,
    weaponSet3,
    ascAllocatedIds,
    wsMode,
    startId,
    ascStartId,
    ascName,
    nodeMap,
    adj,
    jewelRadii,
  ]);

  const searchHitNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const kws = q.split(/\s+/).filter(Boolean);
    return nodeList.filter((n) => {
      if (n.asc && n.asc !== ascName) return false;
      const blob = `${n.id} ${n.n ?? ''} ${n.t ?? ''} ${n.asc ?? ''} ${(n.s ?? []).join(' ')}`.toLowerCase();
      return kws.every((k) => blob.includes(k));
    });
  }, [nodeList, searchQuery, ascName]);

  const searchHitIds = useMemo(
    () => searchHitNodes.map((n) => Number(n.id)),
    [searchHitNodes]
  );

  const aggregatedStats = useMemo(() => {
    const ids = new Set<number>([...allocatedIds, ...ascAllocatedIds]);
    if (wsMode === 'set1') weaponSet1.forEach((id) => ids.add(id));
    if (wsMode === 'set2') weaponSet2.forEach((id) => ids.add(id));
    if (wsMode === 'set3') weaponSet3.forEach((id) => ids.add(id));
    if (anointId !== null) ids.add(anointId);
    return aggregatePassiveStats({
      activeNodeIds: Array.from(ids),
      nodeMap,
      attrChoices,
      lang,
    });
  }, [allocatedIds, ascAllocatedIds, weaponSet1, weaponSet2, weaponSet3, wsMode, anointId, nodeMap, attrChoices, lang]);

  // Helper to snapshot current plan
  const currentPlanSnapshot = useCallback(
    (overrideId?: string): TreePlan =>
      buildTreePlanRecord({
        id: overrideId ?? storeActivePlanId ?? `plan_${Date.now()}`,
        name: planName,
        classKey,
        ascName,
        allocatedIds,
        ascAllocatedIds,
        weaponSet1,
        weaponSet2,
        weaponSet3,
        attrChoices,
        jewelRadii,
        anointId,
      }),
    [
      storeActivePlanId,
      planName,
      classKey,
      ascName,
      allocatedIds,
      ascAllocatedIds,
      weaponSet1,
      weaponSet2,
      weaponSet3,
      attrChoices,
      jewelRadii,
      anointId,
    ]
  );

  const pushUndo = useCallback(() => {
    undoStackRef.current = [...undoStackRef.current.slice(-19), currentPlanSnapshot()];
    setCanUndo(true);
  }, [currentPlanSnapshot]);

  const applyTreeState = useCallback(
    (data: {
      name?: string;
      classKey: string;
      ascendancyName: string;
      allocated: number[];
      ascAllocated: number[];
      weaponSet1: number[];
      weaponSet2: number[];
      weaponSet3: number[];
      attrChoices: Record<string, AttrChoice>;
      jewelRadii: Record<string, JewelRadiusConfig>;
      anointedId: number | null;
    }) => {
      const opt =
        classOptions.find((o) => o.key === data.classKey) ??
        classOptions.find((o) => o.name === data.classKey) ??
        classOptions[0];
      const nextStart = opt ? Number(opt.start) : null;
      const ascObj = (opt?.ascendancies ?? []).find((a) => a.name === data.ascendancyName);
      const nextAscStart = ascObj ? Number(ascObj.start) : null;

      setClassKey(opt?.key ?? data.classKey);
      setStartId(nextStart);
      setAscName(ascObj ? ascObj.name : data.ascendancyName);
      setAscStartId(nextAscStart);
      const mainSet = new Set(data.allocated);
      if (nextStart !== null) mainSet.add(nextStart);
      setAllocatedIds(Array.from(mainSet));
      const ascSet = new Set(data.ascAllocated);
      if (nextAscStart !== null) ascSet.add(nextAscStart);
      setAscAllocatedIds(Array.from(ascSet));
      setWeaponSet1(data.weaponSet1);
      setWeaponSet2(data.weaponSet2);
      setWeaponSet3(data.weaponSet3);
      setAttrChoices(data.attrChoices);
      setJewelRadii(data.jewelRadii);
      setAnointId(data.anointedId);
      if (data.name) setPlanName(data.name);
      setWsMode('main');
    },
    [classOptions]
  );

  // Load graph + atlas + saved plans
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void Promise.all([
      transport.getPassiveGraph(lang),
      transport.getPassiveAtlas().catch(() => null),
      storage.listTrees().catch(() => []),
    ])
      .then(([rawGraph, rawAtlas, savedPlans]) => {
        if (cancelled) return;
        const g = rawGraph as unknown as PassiveGraphData;
        setGraph(g);
        setStorePlans(savedPlans);

        const opts = g.class_options ?? [];
        const preferred =
          opts.find((o) => o.key === 'Sorceress' || o.name.includes('魔巫')) ?? opts[0];
        if (preferred) {
          setClassKey(preferred.key);
          const sId = Number(preferred.start);
          setStartId(sId);
          setAllocatedIds([sId]);
        } else if (g.class_groups?.[0]) {
          const sId = Number(g.class_groups[0].start);
          setClassKey(String(sId));
          setStartId(sId);
          setAllocatedIds([sId]);
        }

        if (rawAtlas && engineRef.current) {
          const atlas = rawAtlas as PassiveAtlasData;
          const localizedAtlas: PassiveAtlasData = atlas.images
            ? {
                ...atlas,
                images: {
                  ...atlas.images,
                  icons: atlas.images.icons
                    ? transport.assetUrl(atlas.images.icons)
                    : atlas.images.icons,
                  frames: atlas.images.frames
                    ? transport.assetUrl(atlas.images.frames)
                    : atlas.images.frames,
                },
              }
            : atlas;
          engineRef.current.setGraph(g, localizedAtlas);
        }
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [lang, transport, storage, setStorePlans]);

  // Sync key state into plannerStore
  useEffect(() => {
    setStoreAllocatedIds([...allocatedIds, ...ascAllocatedIds]);
  }, [allocatedIds, ascAllocatedIds, setStoreAllocatedIds]);

  useEffect(() => {
    const num = wsMode === 'set1' ? 1 : wsMode === 'set2' ? 2 : wsMode === 'set3' ? 3 : 0;
    setStoreWeaponSet(num);
  }, [wsMode, setStoreWeaponSet]);

  useEffect(() => {
    setStoreSearchQuery(searchQuery);
  }, [searchQuery, setStoreSearchQuery]);

  useEffect(() => {
    setStorePreviewPathIds(previewPathIds);
  }, [previewPathIds, setStorePreviewPathIds]);

  const handleNodeClickRef = useRef<(id: number) => void>(() => {});
  const handleNodeContextRef = useRef<(id: number) => void>(() => {});
  const handleNodeHoverRef = useRef<(id: number | null, cx: number, cy: number) => void>(() => {});

  // Allocation logic
  const handleAllocateOrRefund = useCallback(
    (id: number, forceAllocAction = false) => {
      const node = nodeMap[String(id)];
      if (!node) return;
      setSelectedNodeId(id);
      const kind = classifyNodeKind(node);

      if (!forceAllocAction && (kind === 'jewel_socket' || (kind === 'keystone' && !node.asc && !node.sp))) {
        setJewelPopId(id);
        setHoverInfo(null);
        return;
      }
      setJewelPopId(null);

      if (node.sp) {
        if (node.a) {
          setAnointId((prev) => (prev === id ? null : id));
          showToast(isEn ? 'Toggled anoint-only node (0 pts)' : '已切换涂油专属节点（0 点）');
        } else {
          showToast(isEn ? 'Special node cannot be allocated directly' : '特殊机制节点无法直接加点', true);
        }
        return;
      }

      if (id === startId || id === ascStartId) {
        showToast(isEn ? 'Class start node is free' : '职业起点为免费节点');
        return;
      }

      const pool: 'main' | 'asc' = node.asc ? 'asc' : 'main';
      if (pool === 'asc') {
        if (!ascName || node.asc !== ascName) {
          showToast(isEn ? 'Select the matching Ascendancy first' : '请先选择对应升华职业', true);
          return;
        }
        const curSet = new Set(ascAllocatedIds);
        if (curSet.has(id)) {
          pushUndo();
          curSet.delete(id);
          const kept = pruneOrphanedIds({
            startId: ascStartId,
            allocated: curSet,
            nodes: nodeMap,
            adj,
            pool: 'asc',
            ascKey: ascName,
          });
          setAscAllocatedIds(kept);
          return;
        }
        const path = findShortestPassivePath({
          targetId: id,
          baseSet: curSet,
          startId: ascStartId,
          nodes: nodeMap,
          adj,
          pool: 'asc',
          ascKey: ascName,
        });
        if (!path) {
          showToast(isEn ? 'Not connected to Ascendancy start' : '与当前升华加点不连通', true);
          return;
        }
        const added = path.filter((nid) => !curSet.has(nid));
        if (ascSpent + added.length > maxAscPts) {
          showToast(
            isEn ? `Need ${added.length} asc pts (${maxAscPts - ascSpent} left)` : `升华点数不足：需要 ${added.length} 点`,
            true
          );
          return;
        }
        pushUndo();
        added.forEach((nid) => curSet.add(nid));
        setAscAllocatedIds(Array.from(curSet));
        return;
      }

      // Main tree allocation (Shared trunk vs Weapon Set I-III)
      const sharedSet = new Set(allocatedIds);
      if (wsMode === 'main') {
        if (sharedSet.has(id)) {
          pushUndo();
          sharedSet.delete(id);
          const kept = pruneOrphanedIds({
            startId,
            allocated: sharedSet,
            nodes: nodeMap,
            adj,
            pool: 'main',
            jewelRadii,
          });
          setAllocatedIds(kept);
          return;
        }
        const path = findShortestPassivePath({
          targetId: id,
          baseSet: sharedSet,
          startId,
          nodes: nodeMap,
          adj,
          pool: 'main',
          jewelRadii,
        });
        if (!path) {
          showToast(isEn ? 'Not connected to main trunk' : '与当前主干不连通', true);
          return;
        }
        const added = path.filter((nid) => !sharedSet.has(nid));
        const addedSet = new Set(added);
        const nextMaxWs = Math.max(
          weaponSet1.filter((x) => !addedSet.has(x)).length,
          weaponSet2.filter((x) => !addedSet.has(x)).length,
          weaponSet3.filter((x) => !addedSet.has(x)).length
        );
        if (sharedSpent + added.length + nextMaxWs > maxTotalPts) {
          showToast(
            isEn ? `Not enough points (need ${added.length})` : `天赋点数不足（需要 ${added.length} 点）`,
            true
          );
          return;
        }
        pushUndo();
        added.forEach((nid) => sharedSet.add(nid));
        setAllocatedIds(Array.from(sharedSet));
        setWeaponSet1((prev) => prev.filter((x) => !addedSet.has(x)));
        setWeaponSet2((prev) => prev.filter((x) => !addedSet.has(x)));
        setWeaponSet3((prev) => prev.filter((x) => !addedSet.has(x)));
        return;
      }

      if (sharedSet.has(id)) {
        showToast(isEn ? 'Switch to Main to refund shared trunk nodes' : '请切回主干模式退回共用节点', true);
        return;
      }

      const activeWs = wsMode === 'set1' ? weaponSet1 : wsMode === 'set2' ? weaponSet2 : weaponSet3;
      const setWs = wsMode === 'set1' ? setWeaponSet1 : wsMode === 'set2' ? setWeaponSet2 : setWeaponSet3;
      const wsSet = new Set(activeWs);

      if (wsSet.has(id)) {
        pushUndo();
        wsSet.delete(id);
        const union = new Set([...sharedSet, ...wsSet]);
        const keptUnion = new Set(
          pruneOrphanedIds({
            startId,
            allocated: union,
            nodes: nodeMap,
            adj,
            pool: 'main',
            jewelRadii,
          })
        );
        setWs(Array.from(wsSet).filter((nid) => keptUnion.has(nid)));
        return;
      }

      const baseUnion = new Set([...sharedSet, ...wsSet]);
      const path = findShortestPassivePath({
        targetId: id,
        baseSet: baseUnion,
        startId,
        nodes: nodeMap,
        adj,
        pool: 'main',
        jewelRadii,
      });
      if (!path) {
        showToast(isEn ? 'Not connected to Main / Weapon Set' : '与主干或当前武器套不连通', true);
        return;
      }
      const added = path.filter((nid) => !baseUnion.has(nid));
      if (sharedSpent + wsSet.size + added.length > maxTotalPts) {
        showToast(isEn ? 'Weapon set point budget exceeded' : '武器套天赋点数不足', true);
        return;
      }
      pushUndo();
      added.forEach((nid) => wsSet.add(nid));
      setWs(Array.from(wsSet));
    },
    [
      nodeMap,
      startId,
      ascStartId,
      ascName,
      ascAllocatedIds,
      allocatedIds,
      weaponSet1,
      weaponSet2,
      weaponSet3,
      wsMode,
      adj,
      jewelRadii,
      sharedSpent,
      ascSpent,
      maxTotalPts,
      maxAscPts,
      isEn,
      pushUndo,
      showToast,
    ]
  );

  const handleRightClickAttr = useCallback(
    (id: number) => {
      const node = nodeMap[String(id)];
      if (!node || !isAttrNode(node)) return;
      const isAllocated =
        allocatedIds.includes(id) ||
        weaponSet1.includes(id) ||
        weaponSet2.includes(id) ||
        weaponSet3.includes(id);
      if (!isAllocated) return;
      const order: AttrChoice[] = ['str', 'dex', 'int'];
      const cur = attrChoices[String(id)];
      const next = order[(order.indexOf(cur) + 1) % order.length];
      setAttrChoices((prev) => ({ ...prev, [String(id)]: next }));
      showToast(
        isEn ? `Set to +5 ${ATTR_META[next].en}` : `属性节点已设为 +5 ${ATTR_META[next].zh}`
      );
    },
    [nodeMap, allocatedIds, weaponSet1, weaponSet2, weaponSet3, attrChoices, isEn, showToast]
  );

  const handleHoverNode = useCallback(
    (id: number | null, clientX: number, clientY: number) => {
      if (id === null) {
        setHoverInfo(null);
        setPreviewPathIds([]);
        setPreviewOk(true);
        return;
      }
      const rect = stageRef.current?.getBoundingClientRect();
      const x = rect ? clientX - rect.left : clientX;
      const y = rect ? clientY - rect.top : clientY;
      setHoverInfo({ id, x, y });

      const node = nodeMap[String(id)];
      if (!node) return;
      const pool: 'main' | 'asc' = node.asc ? 'asc' : 'main';
      if (pool === 'asc' && !ascName) {
        setPreviewPathIds([]);
        setPreviewOk(false);
        return;
      }
      const baseSet =
        pool === 'asc'
          ? new Set(ascAllocatedIds)
          : new Set([
              ...allocatedIds,
              ...(wsMode === 'set1' ? weaponSet1 : wsMode === 'set2' ? weaponSet2 : wsMode === 'set3' ? weaponSet3 : []),
            ]);
      if (baseSet.has(id)) {
        setPreviewPathIds([]);
        setPreviewOk(true);
        return;
      }
      const path = findShortestPassivePath({
        targetId: id,
        baseSet,
        startId: pool === 'asc' ? ascStartId : startId,
        nodes: nodeMap,
        adj,
        pool,
        ascKey: ascName,
        jewelRadii,
      });
      if (!path) {
        setPreviewPathIds([]);
        setPreviewOk(false);
      } else {
        setPreviewPathIds(path);
        setPreviewOk(true);
      }
    },
    [
      nodeMap,
      ascName,
      ascAllocatedIds,
      allocatedIds,
      wsMode,
      weaponSet1,
      weaponSet2,
      weaponSet3,
      ascStartId,
      startId,
      adj,
      jewelRadii,
    ]
  );

  handleNodeClickRef.current = handleAllocateOrRefund;
  handleNodeContextRef.current = handleRightClickAttr;
  handleNodeHoverRef.current = handleHoverNode;

  // Mount framework-agnostic PassiveTreeEngine once canvas is ready
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const engine = new PassiveTreeEngine();
    engine.mount(cv, {
      lang,
      onNodeClick: (id) => handleNodeClickRef.current(id),
      onNodeContextMenu: (id) => handleNodeContextRef.current(id),
      onNodeHover: (id, cx, cy) => handleNodeHoverRef.current(id, cx, cy),
      onBackgroundClick: () => {
        setJewelPopId(null);
        setSelectedNodeId(null);
      },
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, [loading]); // mount when loading finishes & canvas appears

  // Sync graph into engine
  useEffect(() => {
    if (graph && engineRef.current) {
      engineRef.current.setGraph(graph);
      if (focusNodeId !== null) {
        engineRef.current.focusNode(focusNodeId, 0.25);
      }
    }
  }, [graph, focusNodeId]);

  // Sync reactive state into engine (zero React inside rAF loop)
  useEffect(() => {
    engineRef.current?.updateState({
      graphLoaded: Boolean(graph),
      lang,
      ascKey: ascName,
      startId,
      ascStartId,
      wsMode,
      allocatedIds,
      ascAllocatedIds,
      weaponSet1Ids: weaponSet1,
      weaponSet2Ids: weaponSet2,
      weaponSet3Ids: weaponSet3,
      canAllocIds,
      previewPathIds,
      previewOk,
      aiPathIds: aiProposal?.proposedIds ?? [],
      searchQuery,
      searchHitIds,
      anointOnlyIds,
      anointId,
      attrChoices,
      jewelRadii,
      selectedNodeId,
      selectedSocketId: jewelPopId,
      paddingLeft: plansOpen ? 280 : 0,
      paddingRight: sideOpen ? 296 : 0,
    });
  }, [
    graph,
    lang,
    ascName,
    startId,
    ascStartId,
    wsMode,
    allocatedIds,
    ascAllocatedIds,
    weaponSet1,
    weaponSet2,
    weaponSet3,
    canAllocIds,
    previewPathIds,
    previewOk,
    aiProposal,
    searchQuery,
    searchHitIds,
    anointOnlyIds,
    anointId,
    attrChoices,
    jewelRadii,
    selectedNodeId,
    jewelPopId,
    plansOpen,
    sideOpen,
  ]);

  // Class & ascendancy handlers
  const handleClassChange = (newKey: string) => {
    const opt = classOptions.find((o) => o.key === newKey);
    if (!opt) return;
    pushUndo();
    const sId = Number(opt.start);
    setClassKey(opt.key);
    setStartId(sId);
    setAscName('');
    setAscStartId(null);
    setAllocatedIds([sId]);
    setAscAllocatedIds([]);
    setWeaponSet1([]);
    setWeaponSet2([]);
    setWeaponSet3([]);
    setAttrChoices({});
    setJewelRadii({});
    setAnointId(null);
    setWsMode('main');
    engineRef.current?.focusNode(sId, 0.2);
  };

  const handleAscChange = (newAsc: string) => {
    const opt = activeOpt;
    const found = (opt?.ascendancies ?? []).find((a) => a.name === newAsc);
    setAscName(found ? found.name : '');
    const aId = found ? Number(found.start) : null;
    setAscStartId(aId);
    setAscAllocatedIds(aId !== null ? [aId] : []);
    if (aId !== null) engineRef.current?.focusNode(aId, 0.22);
    if (wsMode === 'set3' && !/master at arms|万兵之主|武器大师/i.test(newAsc) && weaponSet3.length === 0) {
      setWsMode('main');
    }
  };

  // Jewel popup controls
  const toggleJewelSize = (socketId: number, size: JewelRadiusKey) => {
    const key = String(socketId);
    setJewelRadii((prev) => {
      const cur = prev[key];
      if (cur && cur.enabled && cur.size === size) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return {
        ...prev,
        [key]: {
          size,
          color: JEWEL_RADII[size].isFromNothing ? '#C29B61' : cur?.color ?? pendingJewelColor,
          enabled: true,
        },
      };
    });
  };

  // Plan persistence (40+ saved plans via storage adapter)
  const handleSavePlan = async () => {
    const name = planName.trim() || `Plan ${storePlans.length + 1}`;
    const existing = storePlans.find((p) => p.id === storeActivePlanId);
    const id = existing ? existing.id : `plan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const record = currentPlanSnapshot(id);
    record.name = name;
    await storage.saveTree(record);
    const refreshed = await storage.listTrees();
    setStorePlans(refreshed);
    setStoreActivePlanId(id);
    showToast(isEn ? `Saved "${name}"` : `已保存方案「${name}」`);
  };

  const handleLoadPlan = (plan: TreePlan) => {
    const main: number[] = [];
    const asc: number[] = [];
    for (const id of plan.allocated) {
      if (nodeMap[String(id)]?.asc) asc.push(id);
      else main.push(id);
    }
    applyTreeState({
      name: plan.name,
      classKey: plan.className,
      ascendancyName: plan.ascendancyName,
      allocated: main,
      ascAllocated: asc,
      weaponSet1: plan.weaponSet1,
      weaponSet2: plan.weaponSet2,
      weaponSet3: plan.weaponSet3,
      attrChoices: plan.attrChoices,
      jewelRadii: extractJewelRadii(plan.jewels),
      anointedId: plan.anointedId ?? null,
    });
    setStoreActivePlanId(plan.id);
    engineRef.current?.resetView();
    showToast(isEn ? `Loaded "${plan.name}"` : `已切换方案「${plan.name}」`);
  };

  const handleDeletePlan = async (id: string) => {
    await storage.deleteTree(id);
    const refreshed = await storage.listTrees();
    setStorePlans(refreshed);
    if (storeActivePlanId === id) setStoreActivePlanId(null);
    showToast(isEn ? 'Plan deleted' : '已删除方案');
  };

  const handleNewPlan = () => {
    setStoreActivePlanId(null);
    setPlanName(`New Plan ${storePlans.length + 1}`);
    setAllocatedIds(startId !== null ? [startId] : []);
    setAscAllocatedIds(ascStartId !== null ? [ascStartId] : []);
    setWeaponSet1([]);
    setWeaponSet2([]);
    setWeaponSet3([]);
    setAttrChoices({});
    setJewelRadii({});
    setAnointId(null);
    setWsMode('main');
  };

  const handleUndo = () => {
    const prev = undoStackRef.current.pop();
    setCanUndo(undoStackRef.current.length > 0);
    if (!prev) return;
    handleLoadPlan(prev);
  };

  // Code share / import
  const handleExportPoe210 = () => {
    const code = encodePoe210Code({
      planName,
      classKey,
      ascName,
      classOptions,
      allocatedIds,
      ascAllocatedIds,
      startId,
      ascStartId,
      weaponSet1,
      weaponSet2,
      weaponSet3,
      anointId,
      attrChoices,
      jewelRadii,
    });
    setCodeText(code);
    void navigator.clipboard?.writeText(code).catch(() => {});
    showToast(isEn ? 'POE2_10_ code copied' : 'POE2_10_ 代码已复制');
  };

  const handleCopyShareUrl = () => {
    const code = encodePoe210Code({
      planName,
      classKey,
      ascName,
      classOptions,
      allocatedIds,
      ascAllocatedIds,
      startId,
      ascStartId,
      weaponSet1,
      weaponSet2,
      weaponSet3,
      anointId,
      attrChoices,
      jewelRadii,
    });
    const url = buildShareUrl(code);
    setCodeText(url);
    void navigator.clipboard?.writeText(url).catch(() => {});
    showToast(isEn ? '#build= share URL copied' : '#build= 分享链接已复制');
  };

  const handleExportJson = () => {
    const txt = JSON.stringify(currentPlanSnapshot(), null, 2);
    setCodeText(txt);
    void navigator.clipboard?.writeText(txt).catch(() => {});
    showToast(isEn ? 'JSON copied' : 'JSON 已复制');
  };

  const handleImportCode = () => {
    const parsed = decodeAnyTreeCode(codeText, nodeMap, classOptions);
    if (!parsed) {
      showToast(isEn ? 'Invalid POE2_10_ / #build= / JSON code' : '无效的天赋代码或 JSON', true);
      return;
    }
    pushUndo();
    applyTreeState(parsed);
    setStoreActivePlanId(null);
    engineRef.current?.resetView();
    showToast(isEn ? 'Tree build imported' : '天赋构筑已导入');
  };

  const handleToggleCardPicker = async () => {
    const next = !cardPickerOpen;
    setCardPickerOpen(next);
    if (next) {
      const list = await storage.listBuilds().catch(() => []);
      setCards(list);
    }
  };

  const handleImportFromCard = async (cardId: string) => {
    const rec = await storage.getBuild(cardId).catch(() => null);
    const snap = rec?.snapshot as Record<string, unknown> | undefined;
    const tb = snap?.tree_build;
    const parsed = decodeAnyTreeCode(
      typeof tb === 'string' ? tb : JSON.stringify(tb ?? {}),
      nodeMap,
      classOptions
    );
    if (!parsed) {
      showToast(isEn ? 'Card has no passive tree data' : '该角色卡片没有天赋树数据', true);
      return;
    }
    pushUndo();
    applyTreeState({ ...parsed, name: rec?.note || rec?.name || parsed.name });
    setCardPickerOpen(false);
    engineRef.current?.resetView();
    showToast(isEn ? 'Imported tree from BD card' : '已从 BD 卡片导入天赋树');
  };

  const jewelPopNode = jewelPopId !== null ? nodeMap[String(jewelPopId)] : null;
  const hoverNode = hoverInfo ? nodeMap[String(hoverInfo.id)] : null;
  const activeRadiiEntries = Object.entries(jewelRadii).filter(
    ([jid, cfg]) => cfg.enabled && Boolean(nodeMap[jid])
  );

  if (loading) {
    return (
      <div className="p2f-planner">
        <div className="p2f-planner-skeleton">
          <div className="p2f-planner-shimmer-bar" style={{ width: '56%' }} />
          <div className="p2f-planner-shimmer-bar" style={{ width: '72%' }} />
          <div className="p2f-planner-shimmer-bar" style={{ width: '44%' }} />
          <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
            {isEn ? 'Loading passive tree graph...' : '正在加载天赋树节点与连线...'}
          </span>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="p2f-planner">
        <div className="p2f-planner-skeleton">
          <span style={{ color: 'var(--status-crimson)', fontSize: 13 }}>{loadError}</span>
        </div>
      </div>
    );
  }

  return (
    <div className={`p2f-planner${fullscreen ? ' is-fullscreen' : ''}`}>
      {/* Toolbar */}
      <div className="p2f-planner-toolbar">
        <button
          type="button"
          className={`p2f-planner-btn${plansOpen ? ' is-active' : ''}`}
          onClick={() => setPlansOpen((v) => !v)}
        >
          {isEn ? 'Plans' : '方案'} ({storePlans.length})
        </button>

        <select
          className="p2f-planner-select"
          value={classKey}
          onChange={(e) => handleClassChange(e.target.value)}
          aria-label="Class"
        >
          {classOptions.map((o) => (
            <option key={o.key} value={o.key}>
              {o.name || o.key}
            </option>
          ))}
        </select>

        <select
          className="p2f-planner-select"
          value={ascName}
          onChange={(e) => handleAscChange(e.target.value)}
          aria-label="Ascendancy"
        >
          <option value="">{isEn ? 'No Ascendancy' : '无升华'}</option>
          {(activeOpt?.ascendancies ?? []).map((a) => (
            <option key={a.name} value={a.name}>
              {a.name}
            </option>
          ))}
        </select>

        <input
          type="text"
          className="p2f-planner-input p2f-planner-search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && searchHitIds.length > 0) {
              engineRef.current?.focusNode(searchHitIds[0], 0.22);
            }
          }}
          placeholder={isEn ? 'Search nodes or stats...' : '搜索节点名或词条...'}
        />

        <button type="button" className="p2f-planner-btn" onClick={() => engineRef.current?.resetView()}>
          {isEn ? 'Fit' : '居中'}
        </button>
        {canUndo && (
          <button type="button" className="p2f-planner-btn" onClick={handleUndo}>
            {isEn ? 'Undo' : '撤销'}
          </button>
        )}
        <button
          type="button"
          className={`p2f-planner-btn${sideOpen ? ' is-active' : ''}`}
          onClick={() => setSideOpen((v) => !v)}
        >
          {isEn ? 'Stats' : '统计'}
        </button>
        <button
          type="button"
          className="p2f-planner-btn"
          onClick={() => setFullscreen((v) => !v)}
        >
          {fullscreen ? (isEn ? 'Exit' : '退出') : isEn ? 'Expand' : '全屏'}
        </button>
      </div>

      {/* Status & Weapon Set Bar */}
      <div className="p2f-planner-statusbar">
        <div className="p2f-ws-group">
          {(['main', 'set1', 'set2', ...(supportsSet3 ? (['set3'] as const) : [])] as WeaponSetMode[]).map(
            (mode) => {
              const cnt =
                mode === 'main'
                  ? sharedSpent
                  : mode === 'set1'
                    ? weaponSet1.length
                    : mode === 'set2'
                      ? weaponSet2.length
                      : weaponSet3.length;
              const lbl =
                mode === 'main'
                  ? isEn
                    ? 'Main'
                    : '主干'
                  : mode === 'set1'
                    ? isEn
                      ? 'Set I'
                      : '武器 I'
                    : mode === 'set2'
                      ? isEn
                        ? 'Set II'
                        : '武器 II'
                      : isEn
                        ? 'Set III'
                        : '武器 III';
              return (
                <button
                  key={mode}
                  type="button"
                  className={`p2f-ws-btn${wsMode === mode ? ' active' : ''}`}
                  onClick={() => setWsMode(mode)}
                >
                  <span className="p2f-ws-dot" style={{ background: WS_DOT_COLOR[mode] }} />
                  <span>{lbl}</span>
                  <span className="p2f-ws-cnt">{cnt}</span>
                </button>
              );
            }
          )}
        </div>

        <span className="p2f-planner-pts">
          {totalSpent}/{maxTotalPts} ({maxTotalPts - totalSpent})
        </span>
        <span className="p2f-planner-pts is-asc">
          ASC {ascSpent}/{maxAscPts}
        </span>
        {anointId !== null && <span className="p2f-planner-pts is-anoint">Anoint 1</span>}

        <button
          type="button"
          className={`p2f-planner-btn is-sm${attachedToChat ? ' is-active' : ''}`}
          style={{ marginLeft: 'auto' }}
          onClick={() => {
            const next = !attachedToChat;
            setAttachedLocal(next);
            onAttachToChatChange?.(next, currentPlanSnapshot());
          }}
        >
          {attachedToChat
            ? isEn
              ? 'Attached'
              : '已附加对话'
            : isEn
              ? 'Attach to Chat'
              : '附加到对话'}
        </button>
      </div>

      {/* Interactive Canvas Stage */}
      <div className="p2f-planner-stage" ref={stageRef}>
        <canvas ref={canvasRef} className="p2f-planner-canvas" />

        {/* Active Jewel Radii Pills */}
        {activeRadiiEntries.length > 0 && (
          <div className="p2f-planner-hud">
            {activeRadiiEntries.map(([jid, cfg]) => {
              const spec = JEWEL_RADII[cfg.size] ?? JEWEL_RADII.medium;
              const stats = getJewelRadiusStats(
                jid,
                nodeList,
                nodeMap,
                cfg,
                new Set(allocatedIds)
              );
              return (
                <span
                  key={jid}
                  className="p2f-planner-radii-pill"
                  onClick={() => {
                    engineRef.current?.focusNode(Number(jid), 0.2);
                    setJewelPopId(Number(jid));
                  }}
                >
                  <span
                    className="p2f-ws-dot"
                    style={{ background: cfg.color || '#5AB3AC' }}
                  />
                  <span className="mono-num">
                    #{jid} {isEn ? spec.en : spec.zh}
                    {stats ? ` ${stats.notables}N/${stats.smalls}S` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setJewelRadii((prev) => {
                        const next = { ...prev };
                        delete next[jid];
                        return next;
                      });
                    }}
                  >
                    x
                  </button>
                </span>
              );
            })}
          </div>
        )}

        {/* Saved Plans Drawer (40+ plans persisted via storage) */}
        <PlannerPlansDrawer
          open={plansOpen}
          lang={lang}
          plans={storePlans}
          activePlanId={storeActivePlanId}
          planName={planName}
          codeText={codeText}
          cards={cards}
          cardPickerOpen={cardPickerOpen}
          onClose={() => setPlansOpen(false)}
          onPlanNameChange={setPlanName}
          onNewPlan={handleNewPlan}
          onSavePlan={() => void handleSavePlan()}
          onLoadPlan={handleLoadPlan}
          onDeletePlan={(id) => void handleDeletePlan(id)}
          onCodeTextChange={setCodeText}
          onExportCode={handleExportPoe210}
          onCopyShareUrl={handleCopyShareUrl}
          onExportJson={handleExportJson}
          onImportCode={handleImportCode}
          onToggleCardPicker={() => void handleToggleCardPicker()}
          onImportFromCard={(cid) => void handleImportFromCard(cid)}
        />

        {/* Right Inspector & Stats Sidebar */}
        <PlannerSidebar
          open={sideOpen}
          lang={lang}
          selectedNode={selectedNodeId !== null ? nodeMap[String(selectedNodeId)] ?? null : null}
          selectedNodeAllocated={
            selectedNodeId !== null &&
            (allocatedIds.includes(selectedNodeId) ||
              ascAllocatedIds.includes(selectedNodeId) ||
              weaponSet1.includes(selectedNodeId) ||
              weaponSet2.includes(selectedNodeId) ||
              weaponSet3.includes(selectedNodeId))
          }
          attrChoice={selectedNodeId !== null ? attrChoices[String(selectedNodeId)] : undefined}
          searchQuery={searchQuery}
          searchHitNodes={searchHitNodes}
          aggregatedStats={aggregatedStats}
          activeTotalPts={totalSpent}
          maxTotalPts={maxTotalPts}
          ascSpentPts={ascSpent}
          maxAscPts={maxAscPts}
          attachedToChat={attachedToChat}
          onClose={() => setSideOpen(false)}
          onFocusNode={(id) => {
            setSelectedNodeId(id);
            engineRef.current?.focusNode(id, 0.22);
          }}
          onSetAttrChoice={(id, choice) =>
            setAttrChoices((prev) => ({ ...prev, [String(id)]: choice }))
          }
          onToggleAnoint={(id) => setAnointId((prev) => (prev === id ? null : id))}
          onToggleAttachChat={() => {
            const next = !attachedToChat;
            setAttachedLocal(next);
            onAttachToChatChange?.(next, currentPlanSnapshot());
          }}
          onClearAll={handleNewPlan}
        />

        {/* Jewel Radius Popup Configurator (13 PoE2 radii) */}
        {jewelPopNode && jewelPopId !== null && (
          <div className="p2f-jewel-pop" style={{ top: 52, left: plansOpen ? 294 : 14 }}>
            <div className="p2f-jewel-pop-hdr">
              <span>
                {classifyNodeKind(jewelPopNode) === 'keystone'
                  ? jewelPopNode.n || `#${jewelPopId}`
                  : isEn
                    ? `Jewel Socket #${jewelPopId}`
                    : `珠宝插槽 #${jewelPopId}`}
              </span>
              <button
                type="button"
                className="p2f-planner-btn is-sm"
                onClick={() => setJewelPopId(null)}
              >
                {isEn ? 'Close' : '关闭'}
              </button>
            </div>
            <div className="p2f-jewel-pop-body">
              {classifyNodeKind(jewelPopNode) === 'keystone' ? (
                <button
                  type="button"
                  className={`p2f-planner-btn${jewelRadii[String(jewelPopId)]?.size === 'fromNothing' ? ' is-active' : ''}`}
                  onClick={() => toggleJewelSize(jewelPopId, 'fromNothing')}
                >
                  {isEn ? 'From Nothing (700 · Remote Alloc)' : '从无到有（700 · 隔空加点）'}
                </button>
              ) : (
                <>
                  <div className="p2f-jewel-colors">
                    {JEWEL_COLORS.map((col) => (
                      <button
                        key={col}
                        type="button"
                        className={`p2f-jewel-dot${(jewelRadii[String(jewelPopId)]?.color ?? pendingJewelColor) === col ? ' active' : ''}`}
                        style={{ background: col }}
                        onClick={() => {
                          setPendingJewelColor(col);
                          setJewelRadii((prev) => {
                            const cur = prev[String(jewelPopId)];
                            if (!cur) return prev;
                            return { ...prev, [String(jewelPopId)]: { ...cur, color: col } };
                          });
                        }}
                      />
                    ))}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                    {isEn ? 'Standard Circular (4)' : '圆形范围（4 档）'}
                  </div>
                  <div className="p2f-jewel-grid">
                    {JEWEL_CIRCLE_KEYS.map((sk) => {
                      const spec = JEWEL_RADII[sk];
                      const active = jewelRadii[String(jewelPopId)]?.size === sk;
                      return (
                        <button
                          key={sk}
                          type="button"
                          className={`p2f-jewel-tile${active ? ' active' : ''}`}
                          onClick={() => toggleJewelSize(jewelPopId, sk)}
                        >
                          <span>{isEn ? spec.en : isTw ? spec.tw : spec.zh}</span>
                          <span className="sub">{spec.sub}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                    {isEn ? 'Controlled Metamorphosis (8 Rings · Remote)' : '受控蜕变（8 档环形 · 隔空加点）'}
                  </div>
                  <div className="p2f-jewel-grid">
                    {JEWEL_RING_KEYS.map((sk) => {
                      const spec = JEWEL_RADII[sk];
                      const active = jewelRadii[String(jewelPopId)]?.size === sk;
                      return (
                        <button
                          key={sk}
                          type="button"
                          className={`p2f-jewel-tile${active ? ' active' : ''}`}
                          onClick={() => toggleJewelSize(jewelPopId, sk)}
                        >
                          <span>{isEn ? spec.en : isTw ? spec.tw : spec.zh}</span>
                          <span className="sub">{spec.sub}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
              <button
                type="button"
                className="p2f-planner-btn is-primary is-sm"
                onClick={() => handleAllocateOrRefund(jewelPopId, true)}
              >
                {allocatedIds.includes(jewelPopId) ||
                weaponSet1.includes(jewelPopId) ||
                weaponSet2.includes(jewelPopId) ||
                weaponSet3.includes(jewelPopId)
                  ? isEn
                    ? 'Refund Node'
                    : '退回节点'
                  : isEn
                    ? 'Allocate Node'
                    : '分配节点'}
              </button>
            </div>
          </div>
        )}

        {/* AI Proposed Tree Edit Confirm / Undo Bar */}
        {aiProposal && (
          <div className="p2f-planner-ai-bar">
            <span style={{ color: 'var(--accent-bronze)', fontWeight: 600 }}>{aiProposal.label}</span>
            {aiProposal.diffSummary && (
              <span className="mono-num" style={{ color: 'var(--ink-muted)' }}>
                {aiProposal.diffSummary}
              </span>
            )}
            <button
              type="button"
              className="p2f-planner-btn is-sm is-primary"
              onClick={aiProposal.onConfirm}
            >
              {isEn ? 'Apply' : '确认应用'}
            </button>
            {aiProposal.onUndo && (
              <button
                type="button"
                className="p2f-planner-btn is-sm"
                onClick={aiProposal.onUndo}
              >
                {isEn ? 'Undo' : '撤销'}
              </button>
            )}
            <button
              type="button"
              className="p2f-planner-btn is-sm"
              onClick={aiProposal.onDismiss}
            >
              {isEn ? 'Dismiss' : '忽略'}
            </button>
          </div>
        )}

        {/* Hover Tooltip */}
        {hoverInfo && hoverNode && jewelPopId !== hoverInfo.id && (
          <div
            className="p2f-planner-tip"
            style={{
              left: Math.min((stageRef.current?.clientWidth ?? 600) - 292, Math.max(10, hoverInfo.x + 14)),
              top: Math.min((stageRef.current?.clientHeight ?? 400) - 140, Math.max(10, hoverInfo.y + 14)),
            }}
          >
            <div className="p2f-planner-tip-hdr">
              {hoverNode.n || `#${hoverNode.id}`}
              <span>
                {hoverNode.t}
                {hoverNode.asc ? ` · ${hoverNode.asc}` : ''}
              </span>
            </div>
            <div className="p2f-planner-tip-stats">
              {(hoverNode.s ?? []).map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
            <div className="p2f-planner-tip-hint">
              {previewPathIds.length > 0
                ? isEn
                  ? `Click to allocate (+${Math.max(1, previewPathIds.length - 1)} pts)`
                  : `点击加点（+${Math.max(1, previewPathIds.length - 1)} 点）`
                : isAttrNode(hoverNode)
                  ? isEn
                    ? 'Right-click allocated node to cycle +5 STR/DEX/INT'
                    : '右键已点属性小点切换 +5 力/敏/智'
                  : isEn
                    ? 'Click to inspect or refund'
                    : '点击查看或退点'}
            </div>
          </div>
        )}

        {toast && (
          <div className={`p2f-planner-toast${toast.warn ? ' warn' : ''}`}>{toast.msg}</div>
        )}
      </div>
    </div>
  );
}
