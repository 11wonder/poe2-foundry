import { describe, expect, it, vi } from 'vitest';
import { TimelessSweepClient } from './TimelessSweepClient.js';
import type { TimelessSweepProgress } from './types.js';

describe('TimelessSweepClient', () => {
  it('prefers pluggable WASM runner when provided', async () => {
    const httpFallback = vi.fn();
    const client = new TimelessSweepClient({
      httpFallback,
      wasmRunner: async (req, onProgress) => {
        onProgress({ doneSockets: 1, totalSockets: req.socketIds.length, foundCount: 2, percent: 100 });
        return {
          matches: [
            { seed: 17814, socketId: 38615, totalHits: 3, counts: { legion_a: 3 }, equivSeeds: [17814] },
          ],
          totalMatched: 1,
        };
      },
    });

    const progressUpdates: TimelessSweepProgress[] = [];
    const res = await client.sweep(
      {
        jewelType: 7,
        socketIds: [38615],
        targets: { legion_a: 2 },
        minTotal: 2,
      },
      (p) => progressUpdates.push(p)
    );

    expect(httpFallback).not.toHaveBeenCalled();
    expect(res.engine).toBe('wasm');
    expect(res.aborted).toBe(false);
    expect(res.matches).toHaveLength(1);
    expect(progressUpdates.at(-1)?.percent).toBe(100);
  });

  it('chunks HTTP fallback sweep requests and aggregates sorted results', async () => {
    const httpFallback = vi.fn(async (payload: Record<string, unknown>) => {
      const ids = payload.socketIds as number[];
      return {
        matches: ids.map((sid) => ({
          seed: 100 + sid,
          socketId: sid,
          totalHits: sid === 3 ? 5 : 2,
          counts: { notable_x: sid === 3 ? 5 : 2 },
          equivSeeds: [100 + sid],
        })),
        totalMatched: ids.length,
      };
    });

    const client = new TimelessSweepClient({
      httpFallback,
      batchSize: 2,
    });

    const progress: TimelessSweepProgress[] = [];
    const res = await client.sweep(
      {
        jewelType: 7,
        socketIds: [1, 2, 3, 4, 5],
        targets: { notable_x: 1 },
        minTotal: 1,
      },
      (p) => progress.push(p)
    );

    expect(httpFallback).toHaveBeenCalledTimes(3);
    expect(res.engine).toBe('http');
    expect(res.totalMatched).toBe(5);
    expect(res.matches[0].socketId).toBe(3);
    expect(res.matches[0].totalHits).toBe(5);
    expect(progress.at(-1)?.percent).toBe(100);
  });

  it('cancels cleanly when AbortSignal aborts mid-sweep', async () => {
    const ac = new AbortController();
    const httpFallback = vi.fn(async (payload: Record<string, unknown>) => {
      const ids = payload.socketIds as number[];
      ac.abort();
      return { matches: [{ seed: 1, socketId: ids[0], totalHits: 2, counts: {} }], totalMatched: 1 };
    });

    const client = new TimelessSweepClient({ httpFallback, batchSize: 1 });
    const res = await client.sweep(
      { jewelType: 6, socketIds: [10, 20, 30], targets: { a: 1 }, minTotal: 1 },
      () => {},
      ac.signal
    );

    expect(res.aborted).toBe(true);
    expect(httpFallback).toHaveBeenCalledTimes(1);
  });
});
