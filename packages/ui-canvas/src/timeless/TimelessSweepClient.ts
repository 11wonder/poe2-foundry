import type {
  TimelessSweepMatch,
  TimelessSweepProgress,
  TimelessSweepRequest,
  TimelessSweepResult,
  TimelessSweepRunner,
} from './types.js';

export interface TimelessSweepClientOptions {
  /** Optional pluggable client-side WASM sweep runner (preferred when available). */
  wasmRunner?: TimelessSweepRunner;
  /** Required HTTP fallback callback (typically calling `transport.sweepTimeless`). */
  httpFallback: (
    payload: Record<string, unknown>,
    signal?: AbortSignal
  ) => Promise<Record<string, unknown>>;
  /** Number of sockets to include per HTTP batch for incremental progress reporting. */
  batchSize?: number;
}

function normalizeMatches(raw: Record<string, unknown>): {
  matches: TimelessSweepMatch[];
  totalMatched: number;
} {
  const list = (raw.matches ?? raw.results ?? raw.items ?? []) as Array<Record<string, unknown>>;
  const matches: TimelessSweepMatch[] = [];
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    matches.push({
      seed: Number(row.seed ?? 0),
      socketId: Number(row.socketId ?? row.socket_id ?? 0),
      totalHits: Number(row.totalHits ?? row.total_hits ?? 0),
      counts: (row.counts && typeof row.counts === 'object'
        ? row.counts
        : {}) as Record<string, number>,
      equivSeeds: Array.isArray(row.equivSeeds ?? row.equiv_seeds)
        ? ((row.equivSeeds ?? row.equiv_seeds) as unknown[]).map(Number)
        : [Number(row.seed ?? 0)],
    });
  }
  const totalMatched = Number(raw.totalMatched ?? raw.total_matched ?? matches.length);
  return { matches, totalMatched };
}

/**
 * Coordinates timeless seed sweeps across either a pluggable WASM runner
 * or chunked HTTP fallback calls, with clean AbortController cancellation
 * and incremental progress updates.
 */
export class TimelessSweepClient {
  private readonly wasmRunner?: TimelessSweepRunner;
  private readonly httpFallback: TimelessSweepClientOptions['httpFallback'];
  private readonly batchSize: number;

  constructor(opts: TimelessSweepClientOptions) {
    this.wasmRunner = opts.wasmRunner;
    this.httpFallback = opts.httpFallback;
    this.batchSize = Math.max(1, opts.batchSize ?? 4);
  }

  async sweep(
    req: TimelessSweepRequest,
    onProgress: (progress: TimelessSweepProgress) => void,
    signal?: AbortSignal
  ): Promise<TimelessSweepResult> {
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const internalAbort = new AbortController();
    const onExternalAbort = () => internalAbort.abort();

    if (signal) {
      if (signal.aborted) internalAbort.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const totalSockets = Math.max(1, req.socketIds.length);
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    };

    try {
      if (this.wasmRunner) {
        onProgress({ doneSockets: 0, totalSockets, foundCount: 0, percent: 0 });
        const res = await this.wasmRunner(req, onProgress, internalAbort.signal);
        const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
        return {
          matches: res.matches,
          totalMatched: res.totalMatched,
          elapsedMs: Math.max(0, Math.round(end - start)),
          aborted: internalAbort.signal.aborted,
          engine: 'wasm',
        };
      }

      const aggregated: TimelessSweepMatch[] = [];
      let totalMatched = 0;
      let doneSockets = 0;
      onProgress({ doneSockets: 0, totalSockets, foundCount: 0, percent: 0 });

      const chunks: number[][] = [];
      for (let i = 0; i < req.socketIds.length; i += this.batchSize) {
        chunks.push(req.socketIds.slice(i, i + this.batchSize));
      }

      for (const chunk of chunks) {
        if (internalAbort.signal.aborted) break;
        const raw = await this.httpFallback(
          {
            jewelType: req.jewelType,
            conqueror: req.conqueror ?? '',
            socketIds: chunk,
            socketId: chunk[0],
            targets: req.targets,
            minTotal: req.minTotal,
            override1: req.override1 ?? '',
            override2: req.override2 ?? '',
            excludedNodes: req.excludedNodes ?? {},
            lang: req.lang ?? 'zh',
            seedMin: req.seedMin,
            seedMax: req.seedMax,
          },
          internalAbort.signal
        );
        const normalized = normalizeMatches(raw);
        aggregated.push(...normalized.matches);
        totalMatched += normalized.totalMatched;
        doneSockets += chunk.length;
        onProgress({
          doneSockets,
          totalSockets,
          foundCount: totalMatched,
          percent: Math.min(100, Math.round((doneSockets / totalSockets) * 100)),
        });
      }

      aggregated.sort((a, b) => b.totalHits - a.totalHits || a.seed - b.seed);
      const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
      return {
        matches: aggregated,
        totalMatched,
        elapsedMs: Math.max(0, Math.round(end - start)),
        aborted: internalAbort.signal.aborted,
        engine: 'http',
      };
    } catch (err) {
      if (internalAbort.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
        return {
          matches: [],
          totalMatched: 0,
          elapsedMs: Math.max(0, Math.round(end - start)),
          aborted: true,
          engine: this.wasmRunner ? 'wasm' : 'http',
        };
      }
      throw err;
    } finally {
      cleanup();
    }
  }
}
