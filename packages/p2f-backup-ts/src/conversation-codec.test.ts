import { describe, expect, it } from 'vitest';
import {
  COMPRESSED_PREFIX,
  compressConversation,
  decompressConversation,
  isCompressedConversation,
} from './conversation-codec.js';
import {
  BUNDLE_FORMAT,
  BUNDLE_SCHEMA_VERSION,
  CONVERSATION_EXPORT_FORMAT,
  createConversationExport,
} from './schema.js';

describe('@p2f/backup-ts conversation codec', () => {
  it('round-trips arbitrary conversation JSON with z1 prefix', () => {
    const sample = JSON.stringify({
      id: 'conv-1',
      title: 'Blood Mage Life Stacking',
      createdAt: 1735560000000,
      updatedAt: 1735560005000,
      messages: [
        { id: 'm1', role: 'user', content: 'Which uniques scale damage with Maximum Life?', createdAt: 1735560001000 },
        { id: 'm2', role: 'assistant', content: 'Consider Rathpith Globe style life-scaling mechanics and spell crit scaling.', createdAt: 1735560002000 },
      ],
    });

    const compressed = compressConversation(sample);
    expect(compressed.startsWith(COMPRESSED_PREFIX)).toBe(true);
    expect(isCompressedConversation(compressed)).toBe(true);
    expect(decompressConversation(compressed)).toBe(sample);
  });

  it('achieves strong compression ratio on repetitive Chinese theorycrafting text', () => {
    const paragraph =
      '从魔巫起点同时点出异能魔力和心灵升华需要多少天赋点？建议先检查能量护盾转化为魔力上限、精魂保留、暴击伤害以及抗性上限的联动收益。';
    const longConv = JSON.stringify({
      id: 'conv-zh',
      title: '魔巫心灵升华构筑推演',
      messages: Array.from({ length: 30 }, (_, idx) => ({
        id: `m-${idx}`,
        role: idx % 2 === 0 ? 'user' : 'assistant',
        content: `[第 ${idx + 1} 轮] ${paragraph}`,
        createdAt: 1735560000000 + idx * 1000,
      })),
    });

    const compressed = compressConversation(longConv);
    const ratio = compressed.length / longConv.length;
    expect(ratio).toBeLessThan(0.35);
    expect(decompressConversation(compressed)).toBe(longConv);
  });

  it('passes plaintext JSON through untouched on decompress', () => {
    const plain = JSON.stringify({ id: 'plain-1', title: 'Plain', messages: [] });
    expect(isCompressedConversation(plain)).toBe(false);
    expect(decompressConversation(plain)).toBe(plain);
  });

  it('avoids double-compressing already compressed payloads', () => {
    const raw = JSON.stringify({ id: 'once', messages: [{ role: 'user', content: 'hello world hello world' }] });
    const once = compressConversation(raw);
    const twice = compressConversation(once);
    expect(twice).toBe(once);
    expect(decompressConversation(twice)).toBe(raw);
  });

  it('exports schema constants and conversation-only export envelope', () => {
    expect(BUNDLE_FORMAT).toBe('poe2-foundry-bundle');
    expect(BUNDLE_SCHEMA_VERSION).toBe(1);

    const exported = createConversationExport([], '2026-12-30T00:00:00.000Z');
    expect(exported).toEqual({
      format: CONVERSATION_EXPORT_FORMAT,
      schema_version: 1,
      exported_at: '2026-12-30T00:00:00.000Z',
      conversations: [],
    });
  });
});
