import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TimelessMeta } from '@p2f/types';
import {
  TimelessCanvasEngine,
  TimelessSweepClient,
  type PassiveGraphData,
  type TimelessHitInfo,
  type TimelessNodeCoord,
  type TimelessSocket,
  type TimelessSweepMatch,
  type TimelessSweepProgress,
  type TimelessSweepRunner,
} from '@p2f/ui-canvas';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore } from '../../stores/appStore.js';
import { useTimelessStore } from '../../stores/timelessStore.js';
import './timeless.css';

type TimelessSubTab = 'filter' | 'results' | 'inspect' | 'global';

interface NormalizedJewelType {
  id: number;
  key: string;
  name: string;
  seedMin: number;
  seedMax: number;
}

interface NormalizedConqueror {
  key: string;
  name: string;
  keystoneName: string;
}

interface NormalizedPoolEntry {
  id: string;
  weight: number;
  name: string;
  nameEn?: string;
  stats: string[];
}

interface NormalizedPreset {
  id: string;
  label: string;
  targets: Record<string, number>;
}

interface NormalizedTradeServer {
  key: 'cn' | 'intl' | 'tw';
  label: string;
  defaultLeague: string;
  leagues: string[];
}

interface NormalizedMeta {
  jewelTypes: NormalizedJewelType[];
  sockets: TimelessSocket[];
  nodes: Record<string, TimelessNodeCoord>;
  passives: Record<string, { name: string; nameEn?: string; stats: string[] }>;
  pools: Record<string, NormalizedPoolEntry[]>;
  conquerors: Record<string, NormalizedConqueror[]>;
  presets: Record<string, NormalizedPreset[]>;
  overrides: string[];
  tradeServers: NormalizedTradeServer[];
}

const FALLBACK_JEWEL_TYPES: NormalizedJewelType[] = [
  { id: 7, key: 'undying_hate', name: 'Undying Hate', seedMin: 79, seedMax: 30977 },
  { id: 6, key: 'heroic_tragedy', name: 'Heroic Tragedy', seedMin: 100, seedMax: 8000 },
];

const FALLBACK_SERVERS: NormalizedTradeServer[] = [
  { key: 'cn', label: 'CN', defaultLeague: 'Standard', leagues: ['Standard'] },
  { key: 'intl', label: 'INTL', defaultLeague: 'Standard', leagues: ['Standard'] },
  { key: 'tw', label: 'TW', defaultLeague: 'Standard', leagues: ['Standard'] },
];

function normalizeTimelessMeta(raw: TimelessMeta): NormalizedMeta {
  const anyRaw = raw as unknown as Record<string, unknown>;

  const rawJewelTypes = anyRaw.jewelTypes as Array<Record<string, unknown>> | undefined;
  const jewelTypes: NormalizedJewelType[] = rawJewelTypes?.length
    ? rawJewelTypes.map((j) => {
        const id = Number(j.id ?? 7);
        return {
          id,
          key: String(j.key ?? (id === 6 ? 'heroic_tragedy' : 'undying_hate')),
          name: String(j.name ?? (id === 6 ? 'Heroic Tragedy' : 'Undying Hate')),
          seedMin: Number(j.seedMin ?? (id === 6 ? 100 : 79)),
          seedMax: Number(j.seedMax ?? (id === 6 ? 8000 : 30977)),
        };
      })
    : raw.jewels?.length
      ? raw.jewels.map((j) => {
          const isHeroic = /heroic|tragedy|6/i.test(j.id);
          return {
            id: isHeroic ? 6 : 7,
            key: j.id,
            name: j.name,
            seedMin: j.minSeed ?? (isHeroic ? 100 : 79),
            seedMax: j.maxSeed ?? (isHeroic ? 8000 : 30977),
          };
        })
      : FALLBACK_JEWEL_TYPES;

  const sockets: TimelessSocket[] = (raw.sockets ?? []).map((s) => {
    const rec = s as unknown as Record<string, unknown>;
    return {
      id: Number(rec.id),
      x: Number(rec.x ?? 0),
      y: Number(rec.y ?? 0),
      slot: rec.slot !== undefined ? Number(rec.slot) : undefined,
      radius: Number(rec.radius ?? 1200),
      label: String(rec.label ?? rec.name ?? `#${rec.id}`),
      nearest: String(rec.nearest ?? rec.name ?? `#${rec.id}`),
      zone: String(rec.zone ?? ''),
      clock: rec.clock !== undefined ? Number(rec.clock) : undefined,
      maxBaseTribute: Number(rec.maxBaseTribute ?? 0),
      notables: Array.isArray(rec.notables) ? rec.notables.map(Number) : [],
      keystones: Array.isArray(rec.keystones) ? rec.keystones.map(Number) : [],
      smalls: Array.isArray(rec.smalls)
        ? (rec.smalls as Array<Record<string, unknown>>).map((sm) => ({
            id: Number(sm.id),
            x: Number(sm.x ?? 0),
            y: Number(sm.y ?? 0),
            a: Boolean(sm.a),
          }))
        : [],
      edges: Array.isArray(rec.edges)
        ? (rec.edges as Array<[number, number]>)
        : [],
    };
  });

  const nodes = (anyRaw.nodes && typeof anyRaw.nodes === 'object'
    ? anyRaw.nodes
    : {}) as Record<string, TimelessNodeCoord>;

  const passives = (anyRaw.passives && typeof anyRaw.passives === 'object'
    ? anyRaw.passives
    : {}) as Record<string, { name: string; nameEn?: string; stats: string[] }>;

  // Populate passives from conqueredPassives if absent
  if (Object.keys(passives).length === 0 && Array.isArray(raw.conqueredPassives)) {
    for (const cp of raw.conqueredPassives) {
      passives[String(cp.id)] = { name: cp.name, stats: cp.stats ?? [] };
    }
  }

  const pools: Record<string, NormalizedPoolEntry[]> = {};
  const rawPools = anyRaw.pools as Record<string, Array<Record<string, unknown>>> | undefined;
  if (rawPools && typeof rawPools === 'object') {
    for (const [ver, entries] of Object.entries(rawPools)) {
      pools[ver] = (entries ?? []).map((e) => {
        const id = String(e.id ?? '');
        const p = passives[id];
        return {
          id,
          weight: Number(e.w ?? e.weight ?? 0),
          name: p?.name ?? id,
          nameEn: p?.nameEn,
          stats: p?.stats ?? [],
        };
      });
    }
  } else if (Array.isArray(raw.conqueredPassives)) {
    const entries = raw.conqueredPassives.map((cp) => ({
      id: String(cp.id),
      weight: 100,
      name: cp.name,
      stats: cp.stats ?? [],
    }));
    pools['7'] = entries;
    pools['6'] = entries;
  }

  const conquerors: Record<string, NormalizedConqueror[]> = {};
  const rawConqs = anyRaw.conquerors as Record<string, Array<Record<string, unknown>>> | undefined;
  if (rawConqs && typeof rawConqs === 'object') {
    for (const [ver, list] of Object.entries(rawConqs)) {
      conquerors[ver] = (list ?? []).map((c) => ({
        key: String(c.key ?? c.name ?? ''),
        name: String(c.name ?? c.key ?? ''),
        keystoneName: String(c.keystoneName ?? ''),
      }));
    }
  }

  const presets: Record<string, NormalizedPreset[]> = {};
  const rawPresets = anyRaw.presets;
  if (Array.isArray(rawPresets)) {
    const list = rawPresets.map((p: { id: string; name: string; notableIds?: number[] }) => ({
      id: p.id,
      label: p.name,
      targets: Object.fromEntries((p.notableIds ?? []).map((id: number) => [String(id), 1])),
    }));
    presets['7'] = list;
    presets['6'] = list;
  } else if (rawPresets && typeof rawPresets === 'object') {
    for (const [ver, list] of Object.entries(rawPresets as Record<string, Array<Record<string, unknown>>>)) {
      presets[ver] = (list ?? []).map((p) => ({
        id: String(p.id ?? ''),
        label: String(p.label ?? p.name ?? ''),
        targets: (p.targets && typeof p.targets === 'object'
          ? p.targets
          : {}) as Record<string, number>,
      }));
    }
  }

  const overrides = Array.isArray(anyRaw.overrides)
    ? (anyRaw.overrides as unknown[]).map(String)
    : [];

  const rawServers = anyRaw.tradeServers as Array<Record<string, unknown>> | undefined;
  const tradeServers: NormalizedTradeServer[] = rawServers?.length
    ? rawServers.map((srv) => {
        const key = String(srv.key ?? 'intl') as 'cn' | 'intl' | 'tw';
        const leagues = Array.isArray(srv.leagues) ? srv.leagues.map(String) : ['Standard'];
        return {
          key: key === 'cn' || key === 'tw' ? key : 'intl',
          label: String(srv.label ?? key.toUpperCase()),
          defaultLeague: String(srv.defaultLeague ?? leagues[0] ?? 'Standard'),
          leagues,
        };
      })
    : FALLBACK_SERVERS;

  return {
    jewelTypes,
    sockets,
    nodes,
    passives,
    pools,
    conquerors,
    presets,
    overrides,
    tradeServers,
  };
}

export interface TimelessWorkbenchViewProps {
  /** Optional pluggable WASM sweep runner (falls back to transport.sweepTimeless when omitted). */
  wasmRunner?: TimelessSweepRunner;
}

export function TimelessWorkbenchView({ wasmRunner }: TimelessWorkbenchViewProps) {
  const { lang } = useI18n();
  const { transport } = usePlatform();
  const isEn = lang === 'en';
  const isTw = lang === 'tw';

  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setStoreJewelType = useTimelessStore((s) => s.setJewelType);
  const setStoreConqueror = useTimelessStore((s) => s.setConqueror);
  const setStoreSocketId = useTimelessStore((s) => s.setSocketId);
  const setStoreSeed = useTimelessStore((s) => s.setSeed);
  const setStoreSweepState = useTimelessStore((s) => s.setSweepState);

  const miniCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const miniEngineRef = useRef<TimelessCanvasEngine | null>(null);
  const miniWrapRef = useRef<HTMLDivElement | null>(null);

  const pickerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pickerEngineRef = useRef<TimelessCanvasEngine | null>(null);
  const sweepAbortRef = useRef<AbortController | null>(null);

  const [meta, setMeta] = useState<NormalizedMeta | null>(null);
  const [fullGraph, setFullGraph] = useState<PassiveGraphData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [jewelTypeId, setJewelTypeId] = useState<number>(7);
  const [subTab, setSubTab] = useState<TimelessSubTab>('filter');
  const [socketId, setSocketId] = useState<number | null>(null);
  const [conqueror, setConqueror] = useState('');
  const [override1, setOverride1] = useState('');
  const [override2, setOverride2] = useState('');

  const [filterKw, setFilterKw] = useState('');
  const [selectedTargets, setSelectedTargets] = useState<Record<string, number>>({});
  const [minTotal, setMinTotal] = useState(2);

  const [seed, setSeed] = useState(17814);
  const [seedInput, setSeedInput] = useState('17814');
  const [activeEquiv, setActiveEquiv] = useState<number[]>([17814]);
  const [inspectResult, setInspectResult] = useState<Record<string, unknown> | null>(null);

  const [results, setResults] = useState<TimelessSweepMatch[]>([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [searchMs, setSearchMs] = useState(0);
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState<TimelessSweepProgress>({
    doneSockets: 0,
    totalSockets: 1,
    foundCount: 0,
    percent: 0,
  });

  const [excludedBySocket, setExcludedBySocket] = useState<Record<number, number[]>>({});
  const [selectedSmallsBySocket, setSelectedSmallsBySocket] = useState<Record<number, number[]>>({});
  const [pickerOpen, setPickerOpen] = useState(false);
  const [hoverTip, setHoverTip] = useState<{ hit: TimelessHitInfo; x: number; y: number } | null>(null);

  const [tradeServer, setTradeServer] = useState<'cn' | 'intl' | 'tw'>(
    lang === 'en' ? 'intl' : lang === 'tw' ? 'tw' : 'cn'
  );
  const [tradeLeague, setTradeLeague] = useState('Standard');
  const [buyoutOnly, setBuyoutOnly] = useState(true);
  const [tradeError, setTradeError] = useState<string | null>(null);

  const sweepClient = useMemo(
    () =>
      new TimelessSweepClient({
        wasmRunner,
        httpFallback: (payload, signal) => transport.sweepTimeless(payload, signal),
        batchSize: 4,
      }),
    [wasmRunner, transport]
  );

  // Load timeless meta via transport
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void transport
      .getTimelessMeta(lang)
      .then((raw) => {
        if (cancelled) return;
        const norm = normalizeTimelessMeta(raw);
        setMeta(norm);
        if (norm.sockets.length > 0) {
          setSocketId((prev) =>
            prev !== null && norm.sockets.some((s) => s.id === prev) ? prev : norm.sockets[0].id
          );
        }
        const srv =
          norm.tradeServers.find((s) => s.key === tradeServer) ?? norm.tradeServers[0];
        if (srv) setTradeLeague(srv.defaultLeague);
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
  }, [lang, transport]);

  const activeJewel = useMemo(
    () =>
      meta?.jewelTypes.find((j) => j.id === jewelTypeId) ??
      FALLBACK_JEWEL_TYPES.find((j) => j.id === jewelTypeId) ??
      FALLBACK_JEWEL_TYPES[0],
    [meta, jewelTypeId]
  );

  const activeSocket = useMemo(
    () => meta?.sockets.find((s) => s.id === socketId) ?? meta?.sockets[0] ?? null,
    [meta, socketId]
  );

  const activeConqs = meta?.conquerors[String(jewelTypeId)] ?? [];
  const activePresets = meta?.presets[String(jewelTypeId)] ?? [];
  const activePool = meta?.pools[String(jewelTypeId)] ?? [];

  const filteredPool = useMemo(() => {
    const q = filterKw.trim().toLowerCase();
    if (!q) return activePool;
    const kws = q.split(/\s+/).filter(Boolean);
    return activePool.filter((entry) => {
      const blob = `${entry.name} ${entry.nameEn ?? ''} ${entry.stats.join(' ')}`.toLowerCase();
      return kws.every((k) => blob.includes(k));
    });
  }, [activePool, filterKw]);

  const activeServerInfo = useMemo(
    () =>
      meta?.tradeServers.find((s) => s.key === tradeServer) ??
      meta?.tradeServers[0] ??
      FALLBACK_SERVERS[0],
    [meta, tradeServer]
  );

  // Sync store
  useEffect(() => {
    setStoreJewelType(activeJewel.key);
  }, [activeJewel.key, setStoreJewelType]);

  useEffect(() => {
    setStoreConqueror(conqueror);
  }, [conqueror, setStoreConqueror]);

  useEffect(() => {
    setStoreSocketId(socketId);
  }, [socketId, setStoreSocketId]);

  useEffect(() => {
    setStoreSeed(seed);
  }, [seed, setStoreSeed]);

  // Trigger backend inspect preview when seed / socket / overrides change
  useEffect(() => {
    if (!meta || socketId === null) return;
    let cancelled = false;
    void transport
      .inspectTimeless({
        lang,
        jewelType: activeJewel.key,
        seed,
        socketId,
        conqueror: conqueror || undefined,
        ...(override1 || override2
          ? { override1, override2 }
          : {}),
      } as Parameters<typeof transport.inspectTimeless>[0])
      .then((res) => {
        if (!cancelled) setInspectResult(res);
      })
      .catch(() => {
        // Optional live inspect endpoint; mini canvas continues rendering socket layout cleanly
      });
    return () => {
      cancelled = true;
    };
  }, [meta, lang, activeJewel.key, seed, socketId, conqueror, override1, override2, transport]);

  // Mount mini single-socket TimelessCanvasEngine
  useEffect(() => {
    const cv = miniCanvasRef.current;
    if (!cv) return;
    const engine = new TimelessCanvasEngine();
    engine.mount(cv, {
      mode: 'mini',
      lang,
      onNodeClick: (hit) => {
        if (!activeSocket) return;
        if (hit.kind === 'notable') {
          setExcludedBySocket((prev) => {
            const list = prev[activeSocket.id] ?? [];
            const next = list.includes(hit.id)
              ? list.filter((x) => x !== hit.id)
              : [...list, hit.id];
            return { ...prev, [activeSocket.id]: next };
          });
        } else if (hit.kind === 'small' && jewelTypeId === 7) {
          setSelectedSmallsBySocket((prev) => {
            const list = prev[activeSocket.id] ?? [];
            const next = list.includes(hit.id)
              ? list.filter((x) => x !== hit.id)
              : [...list, hit.id];
            return { ...prev, [activeSocket.id]: next };
          });
        }
      },
      onNodeHover: (nodeId, cx, cy, hit) => {
        if (nodeId === null || !hit) {
          setHoverTip(null);
          return;
        }
        const rect = miniWrapRef.current?.getBoundingClientRect();
        setHoverTip({
          hit,
          x: rect ? cx - rect.left : cx,
          y: rect ? cy - rect.top : cy,
        });
      },
    });
    miniEngineRef.current = engine;
    return () => {
      engine.destroy();
      miniEngineRef.current = null;
    };
  }, [loading, lang, activeSocket, jewelTypeId]);

  // Extract conquered / override / highlighted nodes from inspect result
  const nodeLegionMap = useMemo(() => {
    const out: Record<number, { legionId: string; isOverride?: boolean }> = {};
    const rawMap = inspectResult?.notables as Record<string, { legionId?: string; isOverride?: boolean }> | undefined;
    if (rawMap && typeof rawMap === 'object') {
      for (const [nid, info] of Object.entries(rawMap)) {
        if (!info || !info.legionId) continue;
        out[Number(nid)] = { legionId: String(info.legionId), isOverride: Boolean(info.isOverride) };
      }
    }
    return out;
  }, [inspectResult]);

  const highlightedNodeIds = useMemo(
    () =>
      Object.entries(nodeLegionMap)
        .filter(([, info]) => selectedTargets[info.legionId] !== undefined)
        .map(([nid]) => Number(nid)),
    [nodeLegionMap, selectedTargets]
  );

  const desecratedOverrideIds = useMemo(
    () =>
      Object.entries(nodeLegionMap)
        .filter(([, info]) => info.isOverride)
        .map(([nid]) => Number(nid)),
    [nodeLegionMap]
  );

  // Sync mini engine state
  useEffect(() => {
    if (!meta || !miniEngineRef.current) return;
    const skId = activeSocket?.id ?? null;
    miniEngineRef.current.updateState({
      mode: 'mini',
      lang,
      jewelType: jewelTypeId,
      selectedSocketId: skId,
      jewelRadius: activeSocket?.radius ?? 1200,
      sockets: meta.sockets,
      nodes: meta.nodes,
      highlightedNodeIds,
      conqueredNodeIds: Object.keys(nodeLegionMap).map(Number),
      desecratedOverrideIds,
      excludedNodeIds: skId !== null ? excludedBySocket[skId] ?? [] : [],
      selectedSmallIds: skId !== null ? selectedSmallsBySocket[skId] ?? [] : [],
      nodeLegionMap,
    });
  }, [
    meta,
    lang,
    jewelTypeId,
    activeSocket,
    highlightedNodeIds,
    desecratedOverrideIds,
    nodeLegionMap,
    excludedBySocket,
    selectedSmallsBySocket,
  ]);

  // Mount full-tree 60-socket picker engine when modal opens
  useEffect(() => {
    if (!pickerOpen || !pickerCanvasRef.current || !meta) return;
    if (!fullGraph) {
      void transport
        .getPassiveGraph(lang)
        .then((g) => setFullGraph(g as unknown as PassiveGraphData))
        .catch(() => {});
    }
    const engine = new TimelessCanvasEngine();
    engine.mount(pickerCanvasRef.current, {
      mode: 'picker',
      lang,
      onSocketSelect: (sid) => {
        setSocketId(sid);
        setPickerOpen(false);
      },
    });
    engine.updateState({
      mode: 'picker',
      lang,
      selectedSocketId: socketId,
      jewelRadius: 1200,
      sockets: meta.sockets,
      nodes: meta.nodes,
      fullGraph,
      highlightedNodeIds: [],
      conqueredNodeIds: [],
      desecratedOverrideIds: [],
    });
    pickerEngineRef.current = engine;
    return () => {
      engine.destroy();
      pickerEngineRef.current = null;
    };
  }, [pickerOpen, meta, fullGraph, lang, socketId, transport]);

  const handleToggleTarget = (legionId: string) => {
    setSelectedTargets((prev) => {
      if (prev[legionId] !== undefined) {
        const next = { ...prev };
        delete next[legionId];
        return next;
      }
      if (Object.keys(prev).length >= 6) return prev;
      return { ...prev, [legionId]: 1 };
    });
  };

  const handleRunSweep = useCallback(async () => {
    if (!meta || searching || Object.keys(selectedTargets).length === 0) return;
    sweepAbortRef.current?.abort();
    const ac = new AbortController();
    sweepAbortRef.current = ac;

    const targetSockets =
      subTab === 'global'
        ? meta.sockets.map((s) => s.id)
        : activeSocket
          ? [activeSocket.id]
          : [];

    if (!targetSockets.length) return;
    setSearching(true);
    setSubTab('results');
    setProgress({ doneSockets: 0, totalSockets: targetSockets.length, foundCount: 0, percent: 0 });
    setStoreSweepState(true, 0, 0);

    try {
      const res = await sweepClient.sweep(
        {
          jewelType: activeJewel.id,
          conqueror,
          socketIds: targetSockets,
          targets: selectedTargets,
          minTotal,
          override1,
          override2,
          excludedNodes: Object.fromEntries(
            Object.entries(excludedBySocket).map(([k, v]) => [k, v])
          ),
          lang,
          seedMin: activeJewel.seedMin,
          seedMax: activeJewel.seedMax,
        },
        (p) => {
          setProgress(p);
          setStoreSweepState(true, p.percent, p.foundCount);
        },
        ac.signal
      );
      if (!res.aborted) {
        setResults(res.matches);
        setTotalMatched(res.totalMatched);
        setSearchMs(res.elapsedMs);
        if (res.matches.length > 0) {
          setSeed(res.matches[0].seed);
          setSeedInput(String(res.matches[0].seed));
          setSocketId(res.matches[0].socketId);
          setActiveEquiv(res.matches[0].equivSeeds);
        }
      }
      setStoreSweepState(false, 100, res.totalMatched);
    } catch {
      setStoreSweepState(false, 0, 0);
    } finally {
      setSearching(false);
    }
  }, [
    meta,
    searching,
    selectedTargets,
    subTab,
    activeSocket,
    activeJewel,
    conqueror,
    minTotal,
    override1,
    override2,
    excludedBySocket,
    lang,
    sweepClient,
    setStoreSweepState,
  ]);

  const handleCancelSweep = () => {
    sweepAbortRef.current?.abort();
    setSearching(false);
    setStoreSweepState(false, progress.percent, progress.foundCount);
  };

  const handleOpenTrade = async (useEquivBatch: boolean) => {
    setTradeError(null);
    const seeds = useEquivBatch && activeEquiv.length > 1 ? activeEquiv.slice(0, 4) : [seed];
    try {
      const res = await transport.buildTimelessTradeUrl({
        server: tradeServer,
        league: tradeLeague,
        jewelType: activeJewel.key,
        conqueror: conqueror || undefined,
        seeds,
        buyoutOnly,
      } as Parameters<typeof transport.buildTimelessTradeUrl>[0]);
      const targetUrl = res.url || res.urls?.[0];
      if (targetUrl) {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      setTradeError(err instanceof Error ? err.message : String(err));
    }
  };

  const simTribute = useMemo(() => {
    if (!activeSocket) return 0;
    const picked = new Set(selectedSmallsBySocket[activeSocket.id] ?? []);
    let total = 0;
    for (const sm of activeSocket.smalls ?? []) {
      if (picked.has(sm.id)) total += sm.a ? 3 : 5;
    }
    return total;
  }, [activeSocket, selectedSmallsBySocket]);

  if (loading) {
    return (
      <div className="p2f-tl">
        <div className="p2f-tl-skeleton">
          <div className="p2f-tl-shimmer" style={{ width: '58%' }} />
          <div className="p2f-tl-shimmer" style={{ width: '74%' }} />
          <div className="p2f-tl-shimmer" style={{ width: '48%' }} />
          <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
            {isEn ? 'Loading Timeless Jewel catalog...' : '正在加载永恒珠宝引擎与全树插槽数据...'}
          </span>
        </div>
      </div>
    );
  }

  if (loadError || !meta) {
    return (
      <div className="p2f-tl">
        <div className="p2f-tl-skeleton">
          <span style={{ color: 'var(--status-crimson)', fontSize: 13 }}>
            {loadError ?? 'Failed to load timeless metadata'}
          </span>
        </div>
      </div>
    );
  }

  const isUndying = jewelTypeId === 7;
  const selKeys = Object.keys(selectedTargets);

  return (
    <div className="p2f-tl">
      {/* Top Bar: Jewel Type Switcher + 4 Sub-Tabs */}
      <div className="p2f-tl-topbar">
        <div className="p2f-tl-seg">
          {meta.jewelTypes.map((jt) => (
            <button
              key={jt.id}
              type="button"
              className={`p2f-tl-seg-btn${jt.id === jewelTypeId ? ' active' : ''}`}
              onClick={() => {
                setJewelTypeId(jt.id);
                setConqueror('');
                setOverride1('');
                setOverride2('');
                setSelectedTargets({});
                const clamped = Math.max(jt.seedMin, Math.min(jt.seedMax, seed));
                setSeed(clamped);
                setSeedInput(String(clamped));
              }}
            >
              {jt.name}{' '}
              <span className="mono-num" style={{ opacity: 0.65, fontSize: 10.5 }}>
                {jt.seedMin}-{jt.seedMax}
              </span>
            </button>
          ))}
        </div>

        <div className="p2f-tl-seg" role="tablist">
          {(
            [
              { id: 'filter', label: isEn ? 'Filter' : '筛选' },
              { id: 'results', label: isEn ? `Results (${results.length})` : `结果 (${results.length})` },
              { id: 'inspect', label: isEn ? 'Inspect' : '反查' },
              { id: 'global', label: isEn ? 'Global' : '全树 60 槽' },
            ] as Array<{ id: TimelessSubTab; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={subTab === tab.id}
              className={`p2f-tl-seg-btn${subTab === tab.id ? ' active' : ''}`}
              onClick={() => setSubTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Socket / Conqueror / Dual Desecrated Overrides */}
      <div
        className="p2f-tl-controls"
        style={{
          gridTemplateColumns: isUndying
            ? 'minmax(180px, 1.5fr) minmax(130px, 1fr) minmax(110px, 0.85fr) minmax(110px, 0.85fr)'
            : 'minmax(200px, 1.6fr) minmax(150px, 1fr)',
        }}
      >
        <div className="p2f-tl-field">
          <label>{isEn ? 'Jewel Socket (60 total)' : isTw ? '珠寶插槽（全樹 60 個）' : '珠宝插槽（全树 60 个）'}</label>
          <div style={{ display: 'flex', gap: 5 }}>
            <select
              className="p2f-tl-select"
              style={{ flex: 1 }}
              value={socketId ?? ''}
              onChange={(e) => setSocketId(Number(e.target.value))}
            >
              {meta.sockets.map((sk) => (
                <option key={sk.id} value={sk.id}>
                  {sk.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="p2f-tl-btn is-primary"
              onClick={() => setPickerOpen(true)}
            >
              {isEn ? 'Map Picker' : '全树选槽'}
            </button>
          </div>
        </div>

        <div className="p2f-tl-field">
          <label>{isEn ? 'Conqueror / Keystone' : '首领 / 替换基石'}</label>
          <select
            className="p2f-tl-select"
            value={conqueror}
            onChange={(e) => setConqueror(e.target.value)}
          >
            <option value="">{isEn ? 'Any Conqueror' : '任意首领'}</option>
            {activeConqs.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}
                {c.keystoneName ? ` · ${c.keystoneName}` : ''}
              </option>
            ))}
          </select>
        </div>

        {isUndying && (
          <>
            <div className="p2f-tl-field">
              <label>{isEn ? 'Desecrated #1' : '亵渎覆写 #1'}</label>
              <select
                className="p2f-tl-select"
                value={override1}
                onChange={(e) => {
                  const val = e.target.value;
                  setOverride1(val);
                  if (!val) setOverride2('');
                }}
              >
                <option value="">{isEn ? 'None' : '无'}</option>
                {meta.overrides.map((oid) => (
                  <option key={oid} value={oid}>
                    {meta.passives[oid]?.name ?? oid}
                  </option>
                ))}
              </select>
            </div>
            <div className="p2f-tl-field">
              <label>{isEn ? 'Desecrated #2' : '亵渎覆写 #2'}</label>
              <select
                className="p2f-tl-select"
                disabled={!override1}
                value={override2}
                onChange={(e) => setOverride2(e.target.value)}
              >
                <option value="">{isEn ? 'None' : '无'}</option>
                {meta.overrides
                  .filter((oid) => oid !== override1)
                  .map((oid) => (
                    <option key={oid} value={oid}>
                      {meta.passives[oid]?.name ?? oid}
                    </option>
                  ))}
              </select>
            </div>
          </>
        )}
      </div>

      {/* Main Split Workspace */}
      <div className="p2f-tl-main">
        {/* Left Column: Filter / Results / Inspect / Global */}
        <div className="p2f-tl-col">
          {(subTab === 'filter' || subTab === 'global') && (
            <>
              <div className="p2f-tl-col-head">
                <span>
                  {subTab === 'global'
                    ? isEn
                      ? 'Global 60-Socket Sweep'
                      : '全树 60 插槽跨槽寻优'
                    : isEn
                      ? `Target Notables (${selKeys.length}/6)`
                      : `目标核心大点 (${selKeys.length}/6)`}
                </span>
                {selKeys.length > 0 && (
                  <button
                    type="button"
                    className="p2f-tl-btn is-sm"
                    onClick={() => setSelectedTargets({})}
                  >
                    {isEn ? 'Clear' : '清空'}
                  </button>
                )}
              </div>
              <div className="p2f-tl-col-body">
                {activePresets.length > 0 && (
                  <div className="p2f-tl-presets">
                    {activePresets.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className="p2f-tl-preset-chip"
                        onClick={() => setSelectedTargets({ ...preset.targets })}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="p2f-tl-selected-bar">
                  {selKeys.length === 0 ? (
                    <span style={{ color: 'var(--ink-muted)' }}>
                      {isEn
                        ? 'Select up to 6 notable targets or click a preset above.'
                        : '点击下方大点卡片加入筛选（最多 6 项）或选择快捷预设。'}
                    </span>
                  ) : (
                    selKeys.map((lid) => (
                      <span key={lid} className="p2f-tl-sel-pill">
                        <span>{meta.passives[lid]?.name ?? lid}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedTargets((prev) => ({
                              ...prev,
                              [lid]: Math.max(0, (prev[lid] ?? 1) - 1),
                            }))
                          }
                        >
                          -
                        </button>
                        <span className="mono-num">
                          {(selectedTargets[lid] ?? 0) === 0 ? 'any' : `${selectedTargets[lid]}+`}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedTargets((prev) => ({
                              ...prev,
                              [lid]: (prev[lid] ?? 0) + 1,
                            }))
                          }
                        >
                          +
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedTargets((prev) => {
                              const next = { ...prev };
                              delete next[lid];
                              return next;
                            })
                          }
                        >
                          x
                        </button>
                      </span>
                    ))
                  )}
                </div>

                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    className="p2f-tl-input"
                    style={{ flex: 1, minWidth: 130 }}
                    value={filterKw}
                    onChange={(e) => setFilterKw(e.target.value)}
                    placeholder={isEn ? 'Filter notable name or stat...' : '筛选大点名或词条...'}
                  />
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--ink-muted)' }}>
                    <span>{isEn ? 'Min' : '至少'}</span>
                    <input
                      type="number"
                      min={1}
                      max={17}
                      className="p2f-tl-input mono-num"
                      style={{ width: 54 }}
                      value={minTotal}
                      onChange={(e) => setMinTotal(Math.max(1, Number(e.target.value) || 1))}
                    />
                  </label>
                  <button
                    type="button"
                    className="p2f-tl-btn is-primary"
                    disabled={selKeys.length === 0 || searching}
                    onClick={() => void handleRunSweep()}
                  >
                    {subTab === 'global'
                      ? isEn
                        ? 'Scan 60 Sockets'
                        : '扫描 60 插槽'
                      : isEn
                        ? 'Search Seeds'
                        : '搜索全量种子'}
                  </button>
                </div>

                <div className="p2f-tl-pool-grid">
                  {filteredPool.map((entry) => {
                    const selected = selectedTargets[entry.id] !== undefined;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        className={`p2f-tl-pool-card${selected ? ' selected' : ''}`}
                        onClick={() => handleToggleTarget(entry.id)}
                      >
                        <div className="p2f-tl-pool-name">
                          <span>{entry.name}</span>
                          <span className="mono-num" style={{ color: 'var(--ink-muted)', fontWeight: 400, fontSize: 10 }}>
                            {entry.weight}
                          </span>
                        </div>
                        <div className="p2f-tl-pool-stat">
                          {entry.stats.map((line, i) => (
                            <div key={i}>{line}</div>
                          ))}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {subTab === 'results' && (
            <>
              <div className="p2f-tl-col-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="p2f-tl-btn is-sm"
                    onClick={() => setSubTab('filter')}
                  >
                    {isEn ? 'Edit Filter' : '修改筛选'}
                  </button>
                  <span>{isEn ? 'Matching Seeds' : '符合条件的种子'}</span>
                </div>
                <span className="mono-num" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                  {searchMs}ms · {totalMatched}
                </span>
              </div>
              <div className="p2f-tl-col-body">
                {searching && (
                  <div className="p2f-tl-progress">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5 }}>
                      <span className="mono-num">
                        {progress.doneSockets}/{progress.totalSockets} ({progress.percent}%) · {progress.foundCount}
                      </span>
                      <button
                        type="button"
                        className="p2f-tl-btn is-sm"
                        onClick={handleCancelSweep}
                      >
                        {isEn ? 'Cancel' : '取消'}
                      </button>
                    </div>
                    <div className="p2f-tl-progress-track">
                      <div
                        className="p2f-tl-progress-fill"
                        style={{ transform: `scaleX(${Math.max(0.02, progress.percent / 100)})` }}
                      />
                    </div>
                  </div>
                )}

                {!searching && results.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                    {isEn
                      ? 'No matching seeds yet. Select targets and run a sweep.'
                      : '暂无匹配种子，请在筛选页选择目标并运行扫描。'}
                  </div>
                ) : (
                  results.slice(0, 60).map((item) => {
                    const isAct = item.seed === seed && item.socketId === socketId;
                    return (
                      <div
                        key={`${item.socketId}-${item.seed}`}
                        className={`p2f-tl-result-card${isAct ? ' active' : ''}`}
                        onClick={() => {
                          setSeed(item.seed);
                          setSeedInput(String(item.seed));
                          setSocketId(item.socketId);
                          setActiveEquiv(item.equivSeeds);
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span className="mono-num" style={{ fontWeight: 600, color: 'var(--accent-bronze)' }}>
                              #{item.seed}
                            </span>
                            <span className="p2f-tl-badge gold mono-num">
                              {item.totalHits} {isEn ? 'hits' : '命中'}
                            </span>
                            <span className="mono-num" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                              slot #{item.socketId}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="p2f-tl-btn is-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              void navigator.clipboard?.writeText(String(item.seed)).catch(() => {});
                            }}
                          >
                            {isEn ? 'Copy' : '复制'}
                          </button>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {Object.entries(item.counts).map(([lid, cnt]) => (
                            <span key={lid} className="p2f-tl-badge">
                              {meta.passives[lid]?.name ?? lid} x{cnt}
                            </span>
                          ))}
                        </div>
                        {item.equivSeeds.length > 1 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, fontSize: 11, color: 'var(--ink-muted)' }}>
                            <span>+{item.equivSeeds.length} equiv:</span>
                            {item.equivSeeds.slice(0, 6).map((s) => (
                              <span key={s} className="p2f-tl-badge blue mono-num">
                                {s}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}

          {subTab === 'inspect' && (
            <>
              <div className="p2f-tl-col-head">
                <span>{isEn ? 'Inspect Seed' : '反查指定种子'}</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="p2f-tl-btn is-sm"
                    onClick={() => {
                      const next = Math.max(activeJewel.seedMin, seed - 1);
                      setSeed(next);
                      setSeedInput(String(next));
                    }}
                  >
                    -1
                  </button>
                  <button
                    type="button"
                    className="p2f-tl-btn is-sm"
                    onClick={() => {
                      const next = Math.min(activeJewel.seedMax, seed + 1);
                      setSeed(next);
                      setSeedInput(String(next));
                    }}
                  >
                    +1
                  </button>
                  <button
                    type="button"
                    className="p2f-tl-btn is-sm"
                    onClick={() => {
                      const rand =
                        activeJewel.seedMin +
                        Math.floor(Math.random() * (activeJewel.seedMax - activeJewel.seedMin + 1));
                      setSeed(rand);
                      setSeedInput(String(rand));
                    }}
                  >
                    {isEn ? 'Random' : '随机'}
                  </button>
                </div>
              </div>
              <div className="p2f-tl-col-body">
                <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
                  <div className="p2f-tl-field" style={{ flex: 1 }}>
                    <label className="mono-num">
                      {isEn ? 'Seed' : '种子编号'} ({activeJewel.seedMin}-{activeJewel.seedMax})
                    </label>
                    <input
                      type="number"
                      min={activeJewel.seedMin}
                      max={activeJewel.seedMax}
                      className="p2f-tl-input mono-num"
                      value={seedInput}
                      onChange={(e) => setSeedInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const parsed = Number(seedInput);
                          if (Number.isFinite(parsed)) {
                            setSeed(Math.max(activeJewel.seedMin, Math.min(activeJewel.seedMax, Math.round(parsed))));
                          }
                        }
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    className="p2f-tl-btn is-primary"
                    onClick={() => {
                      const parsed = Number(seedInput);
                      if (Number.isFinite(parsed)) {
                        setSeed(Math.max(activeJewel.seedMin, Math.min(activeJewel.seedMax, Math.round(parsed))));
                      }
                    }}
                  >
                    {isEn ? 'Inspect' : '查询'}
                  </button>
                </div>
                {(activeSocket?.notables ?? []).map((nid) => {
                  const orig = meta.nodes[String(nid)];
                  const info = nodeLegionMap[nid];
                  const p = info ? meta.passives[info.legionId] : undefined;
                  return (
                    <div
                      key={nid}
                      className={`p2f-tl-pool-card${info?.isOverride ? ' selected' : ''}`}
                      style={{ cursor: 'default' }}
                    >
                      <div className="p2f-tl-pool-name">
                        <span style={{ color: info?.isOverride ? 'var(--poe-affix-blue)' : 'var(--accent-bronze)' }}>
                          {p?.name ?? orig?.name ?? `#${nid}`}
                        </span>
                        <span style={{ color: 'var(--ink-muted)', fontSize: 10.5, fontWeight: 400 }}>
                          {orig?.name ?? `#${nid}`}
                        </span>
                      </div>
                      {(p?.stats ?? orig?.stats ?? []).map((line, i) => (
                        <div key={i} className="p2f-tl-pool-stat">
                          {line}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Right Column: Interactive Mini-Canvas Preview & Trade 2 Builder */}
        <div className="p2f-tl-col">
          <div className="p2f-tl-col-head">
            <span className="mono-num">
              {activeSocket?.nearest ?? `#${socketId ?? ''}`} · #{seed}
            </span>
            <button
              type="button"
              className="p2f-tl-btn is-sm"
              onClick={() => setActiveTab('tree')}
            >
              {isEn ? 'Locate in Tree' : '定位到天赋树'}
            </button>
          </div>

          <div className="p2f-tl-canvas-wrap" ref={miniWrapRef}>
            <canvas ref={miniCanvasRef} className="p2f-tl-canvas" />
            <div className="p2f-tl-hud">
              <span className="p2f-tl-hud-pill mono-num">
                {isUndying
                  ? `${isEn ? 'Max Tribute' : '贡品上限'} ${activeSocket?.maxBaseTribute ?? 0}${simTribute > 0 ? ` · +${simTribute}` : ''}`
                  : `${activeSocket?.notables?.length ?? 0} ${isEn ? 'Notables' : '核心大点'}`}
              </span>
            </div>
            {hoverTip && (
              <div
                className="p2f-tl-tooltip"
                style={{
                  left: Math.min((miniWrapRef.current?.clientWidth ?? 400) - 246, Math.max(8, hoverTip.x + 12)),
                  top: Math.min((miniWrapRef.current?.clientHeight ?? 260) - 96, Math.max(8, hoverTip.y + 12)),
                }}
              >
                <div style={{ fontWeight: 600, color: hoverTip.hit.isOverride ? 'var(--poe-affix-blue)' : 'var(--accent-bronze)' }}>
                  {hoverTip.hit.kind === 'small'
                    ? hoverTip.hit.isAttr
                      ? '+3 Tribute'
                      : '+5 Tribute'
                    : meta.passives[hoverTip.hit.legionId ?? '']?.name ??
                      meta.nodes[String(hoverTip.hit.id)]?.name ??
                      `#${hoverTip.hit.id}`}
                </div>
                {hoverTip.hit.kind !== 'small' && (
                  <div style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                    {hoverTip.hit.isOverride
                      ? isEn
                        ? 'Desecrated Override'
                        : '亵渎覆写'
                      : hoverTip.hit.excluded
                        ? isEn
                          ? 'Excluded'
                          : '已排除'
                        : meta.nodes[String(hoverTip.hit.id)]?.name ?? ''}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="p2f-tl-inspect-list">
            {(activeSocket?.notables ?? []).map((nid) => {
              const orig = meta.nodes[String(nid)];
              const info = nodeLegionMap[nid];
              const p = info ? meta.passives[info.legionId] : undefined;
              const isEx = (activeSocket ? excludedBySocket[activeSocket.id] ?? [] : []).includes(nid);
              return (
                <div
                  key={nid}
                  className={`p2f-tl-inspect-row${info?.isOverride ? ' override' : ''}`}
                  style={{ opacity: isEx ? 0.45 : 1 }}
                >
                  <span style={{ color: info?.isOverride ? 'var(--poe-affix-blue)' : 'var(--accent-bronze)', fontWeight: 500 }}>
                    {p?.name ?? orig?.name ?? `#${nid}`}
                  </span>
                  <span style={{ color: 'var(--ink-muted)' }}>{orig?.name ?? `#${nid}`}</span>
                </div>
              );
            })}
          </div>

          {/* Trade 2 Single & 4-Seed Batch URL Builder */}
          <div className="p2f-tl-trade-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <div className="p2f-tl-seg">
                {meta.tradeServers.map((srv) => (
                  <button
                    key={srv.key}
                    type="button"
                    className={`p2f-tl-seg-btn${tradeServer === srv.key ? ' active' : ''}`}
                    style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                    onClick={() => {
                      setTradeServer(srv.key);
                      setTradeLeague(srv.defaultLeague);
                    }}
                  >
                    {srv.label}
                  </button>
                ))}
              </div>
              <select
                className="p2f-tl-select"
                style={{ height: 26, fontSize: 11.5 }}
                value={tradeLeague}
                onChange={(e) => setTradeLeague(e.target.value)}
              >
                {activeServerInfo.leagues.map((lg) => (
                  <option key={lg} value={lg}>
                    {lg}
                  </option>
                ))}
              </select>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--ink-muted)' }}>
                <input
                  type="checkbox"
                  checked={buyoutOnly}
                  onChange={(e) => setBuyoutOnly(e.target.checked)}
                />
                <span>{isEn ? 'Buyout' : '一口价'}</span>
              </label>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {activeEquiv.length > 1 && (
                <button
                  type="button"
                  className="p2f-tl-btn is-sm"
                  onClick={() => void handleOpenTrade(true)}
                >
                  {isEn
                    ? `Trade Batch (${Math.min(4, activeEquiv.length)})`
                    : `市集搜等效组 (${Math.min(4, activeEquiv.length)})`}
                </button>
              )}
              <button
                type="button"
                className="p2f-tl-btn is-sm is-primary"
                onClick={() => void handleOpenTrade(false)}
              >
                {isEn ? `Trade #${seed}` : `市集搜 #${seed}`}
              </button>
            </div>
            {tradeError && (
              <div style={{ width: '100%', fontSize: 11, color: 'var(--status-crimson)' }}>
                {tradeError}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Full-Tree 60-Socket Picker Modal */}
      {pickerOpen && (
        <div className="p2f-tl-picker-modal" role="dialog" aria-label="Socket Picker">
          <div className="p2f-tl-col-head">
            <span>{isEn ? 'Select Any Jewel Socket (60 Sockets)' : '在全树天赋图上选择珠宝插槽（60 个）'}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="p2f-tl-btn is-sm"
                onClick={() => pickerEngineRef.current?.resetView()}
              >
                {isEn ? 'Reset View' : '重置视图'}
              </button>
              <button
                type="button"
                className="p2f-tl-btn is-sm"
                onClick={() => setPickerOpen(false)}
              >
                {isEn ? 'Close' : '关闭'}
              </button>
            </div>
          </div>
          <div className="p2f-tl-picker-body">
            <canvas ref={pickerCanvasRef} className="p2f-tl-canvas" />
          </div>
        </div>
      )}
    </div>
  );
}
