import { describe, expect, it, vi } from 'vitest';
import { isCompressedConversation } from '@p2f/backup-ts';
import type { Conversation, QuotaWarning } from '@p2f/types';
import {
  STORAGE_KEYS,
  createLocalStorageAdapter,
} from './localStorageAdapter.js';

function createMemoryStorage(maxBytes = Infinity): Storage {
  const map = new Map<string, string>();
  const usedBytes = () => {
    let total = 0;
    for (const [k, v] of map.entries()) {
      total += (k.length + v.length) * 2;
    }
    return total;
  };

  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) as string) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      const prev = map.get(key);
      const prevBytes = prev === undefined ? 0 : (key.length + prev.length) * 2;
      const nextBytes = usedBytes() - prevBytes + (key.length + value.length) * 2;
      if (nextBytes > maxBytes) {
        const err = new Error('Quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(key, value);
    },
  };
}

function makeConv(id: string, updatedAt: number, repeat = 10): Conversation {
  const text =
    '从魔巫起点同时点出异能魔力和心灵升华需要多少天赋点？建议关注精魂保留、抗性上限与暴击伤害收益。';
  return {
    id,
    title: `构筑对话 ${id}`,
    createdAt: updatedAt - 1000,
    updatedAt,
    messages: Array.from({ length: repeat }, (_, i) => ({
      id: `${id}-m${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `${i}: ${text}`,
      createdAt: updatedAt - 500 + i,
    })),
  };
}

describe('localStorageAdapter', () => {
  it('keeps the newest N conversations hot and auto-compresses older ones with z1:', async () => {
    const mem = createMemoryStorage();
    const adapter = createLocalStorageAdapter({
      storage: mem,
      hotConversationCount: 2,
    });

    await adapter.saveConversation(makeConv('c1', 1000));
    await adapter.saveConversation(makeConv('c2', 2000));
    await adapter.saveConversation(makeConv('c3', 3000));

    const raw1 = mem.getItem(`${STORAGE_KEYS.convPrefix}c1`) ?? '';
    const raw2 = mem.getItem(`${STORAGE_KEYS.convPrefix}c2`) ?? '';
    const raw3 = mem.getItem(`${STORAGE_KEYS.convPrefix}c3`) ?? '';

    expect(isCompressedConversation(raw1)).toBe(true);
    expect(isCompressedConversation(raw2)).toBe(false);
    expect(isCompressedConversation(raw3)).toBe(false);

    // Index reflects compressed state
    const metas = await adapter.listConversations();
    expect(metas.map((m) => m.id)).toEqual(['c3', 'c2', 'c1']);
    expect(metas.find((m) => m.id === 'c1')?.compressed).toBe(true);
    expect(metas.find((m) => m.id === 'c2')?.compressed).toBe(false);

    // Reading cold compressed conversation transparently decompresses
    const restored = await adapter.getConversation('c1');
    expect(restored?.id).toBe('c1');
    expect(restored?.messages.length).toBe(10);
    expect(restored?.title).toBe('构筑对话 c1');
  });

  it('tracks quota breakdown and emits high-watermark warning at >= 80%', async () => {
    const mem = createMemoryStorage();
    const adapter = createLocalStorageAdapter({
      storage: mem,
      quotaLimitBytes: 10_000,
      highWatermarkRatio: 0.8,
    });

    const onWarn = vi.fn<(w: QuotaWarning) => void>();
    const unsubscribe = adapter.onQuotaWarning?.(onWarn);

    await adapter.saveCustomLogic('zh', 'A'.repeat(4500));

    expect(onWarn).toHaveBeenCalled();
    const warning = onWarn.mock.calls[0][0];
    expect(warning.reason).toBe('high_watermark');
    expect(warning.ratio).toBeGreaterThanOrEqual(0.8);

    const breakdown = await adapter.getQuotaBreakdown();
    expect(breakdown.otherBytes).toBeGreaterThan(8000);
    expect(breakdown.limitBytes).toBe(10_000);

    unsubscribe?.();
  });

  it('emits quota_exceeded warning when underlying storage throws QuotaExceededError', async () => {
    const mem = createMemoryStorage(4000);
    const adapter = createLocalStorageAdapter({
      storage: mem,
      quotaLimitBytes: 4000,
      highWatermarkRatio: 0.8,
    });

    const onWarn = vi.fn<(w: QuotaWarning) => void>();
    adapter.onQuotaWarning?.(onWarn);

    await expect(
      adapter.saveCustomLogic('en', 'X'.repeat(3000))
    ).rejects.toThrow();

    expect(onWarn).toHaveBeenCalled();
    expect(onWarn.mock.calls.some((c) => c[0].reason === 'quota_exceeded')).toBe(
      true
    );
  });

  it('uses version-agnostic p2f.* keys (no v2 prefixes)', async () => {
    const mem = createMemoryStorage();
    const adapter = createLocalStorageAdapter({ storage: mem });

    await adapter.savePrefs({ lang: 'zh' });
    await adapter.saveConversation(makeConv('sample', 100, 1));

    const keys: string[] = [];
    for (let i = 0; i < mem.length; i++) {
      const k = mem.key(i);
      if (k) keys.push(k);
    }

    expect(keys.every((k) => k.startsWith('p2f.'))).toBe(true);
    expect(keys.some((k) => /v2/i.test(k))).toBe(false);
  });

  it('prunes selected conversations, updates index, and reduces quota breakdown', async () => {
    const mem = createMemoryStorage();
    const adapter = createLocalStorageAdapter({
      storage: mem,
      hotConversationCount: 2,
    });

    await adapter.saveConversation(makeConv('old-1', 1000, 12));
    await adapter.saveConversation(makeConv('old-2', 2000, 12));
    await adapter.saveConversation(makeConv('new-1', 3000, 12));
    await adapter.saveConversation(makeConv('new-2', 4000, 12));

    const beforeQuota = await adapter.getQuotaBreakdown();
    const pruned = (await adapter.pruneConversations?.(['old-1', 'old-2', 'missing-id'])) ?? 0;

    expect(pruned).toBe(2);
    expect(await adapter.getConversation('old-1')).toBeNull();
    expect(await adapter.getConversation('old-2')).toBeNull();
    expect(mem.getItem(`${STORAGE_KEYS.convPrefix}old-1`)).toBeNull();
    expect(mem.getItem(`${STORAGE_KEYS.convPrefix}old-2`)).toBeNull();

    const remaining = await adapter.listConversations();
    expect(remaining.map((m) => m.id)).toEqual(['new-2', 'new-1']);

    const afterQuota = await adapter.getQuotaBreakdown();
    expect(afterQuota.conversationsBytes).toBeLessThan(beforeQuota.conversationsBytes);

    // Pruning empty list returns 0 without error
    expect(await adapter.pruneConversations?.([])).toBe(0);
  });
});
