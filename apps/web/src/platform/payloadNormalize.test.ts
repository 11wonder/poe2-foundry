import { describe, expect, it } from 'vitest';
import {
  normalizeCatalogQuery,
  normalizeTimelessInspectPayload,
  normalizeTimelessSweepPayload,
  normalizeTimelessTradeUrlPayload,
  parseJewelTypeId,
} from './payloadNormalize.js';

describe('payloadNormalize', () => {
  it('normalizes legacy catalog search payloads at the transport boundary', () => {
    expect(
      normalizeCatalogQuery('uniques', {
        lang: 'zh',
        keywords: '',
        tab: '',
        item_class: '   ',
        custom_tag: '',
        only_cultivated: false,
      })
    ).toEqual({
      lang: 'zh',
      keywords: [],
      only_cultivated: false,
    });

    expect(
      normalizeCatalogQuery('mods', {
        lang: 'en',
        keywords: 'life  regeneration',
        category: '',
        source: 'Base',
        affix_type: '',
        min_number: '',
      })
    ).toEqual({
      lang: 'en',
      keywords: ['life', 'regeneration'],
      source: 'Base',
    });

    expect(
      normalizeCatalogQuery('mods', {
        min_number: '25.5',
        exclude_keywords: 'chaos fire',
      })
    ).toEqual({
      min_number: 25.5,
      exclude_keywords: ['chaos', 'fire'],
    });

    expect(
      normalizeCatalogQuery('keywords', {
        query: 'ignite',
        limit: 20,
      })
    ).toEqual({
      query: 'ignite',
      limit: 20,
    });
  });

  it('maps timeless jewel keys to numeric ids', () => {
    expect(parseJewelTypeId('undying_hate')).toBe(7);
    expect(parseJewelTypeId('heroic_tragedy')).toBe(6);
    expect(parseJewelTypeId('6')).toBe(6);
    expect(parseJewelTypeId(7)).toBe(7);
  });

  it('normalizes timeless inspect payloads with canonical snake_case keys only', () => {
    const out = normalizeTimelessInspectPayload({
      lang: 'zh',
      jewelType: 'undying_hate',
      seed: 17814,
      socketId: 2491,
      conqueror: 'amanamu',
      desecratedOverrides: [111, 222],
    });
    expect(out).toEqual({
      jewel_type: 7,
      seed: 17814,
      socket_id: 2491,
      conqueror: 'amanamu',
      override1: '111',
      override2: '222',
      lang: 'zh',
    });
    expect('jewelType' in out).toBe(false);
    expect('socketId' in out).toBe(false);
  });

  it('normalizes timeless sweep payloads from TimelessSweepClient format', () => {
    const out = normalizeTimelessSweepPayload({
      jewelType: 7,
      conqueror: 'amanamu',
      socketIds: [2491, 26725],
      socketId: 2491,
      targets: { 'legion-a': 1, 'legion-b': 2 },
      minTotal: 2,
      override1: 'ov1',
      override2: '',
      seedMin: 79,
      seedMax: 30977,
    });
    expect(out).toEqual({
      jewel_type: 7,
      socket_id: 2491,
      conqueror: 'amanamu',
      override1: 'ov1',
      override2: '',
      target_ids: ['legion-a', 'legion-b'],
      min_total: 2,
      per_id_min: { 'legion-a': 1, 'legion-b': 2 },
      seed_start: 79,
      seed_end: 30977,
    });
    expect('jewelType' in out).toBe(false);
    expect('socketId' in out).toBe(false);
    expect('targetIds' in out).toBe(false);
    expect('perIdMin' in out).toBe(false);
  });

  it('normalizes timeless trade URL payloads with numeric jewel_type', () => {
    const out = normalizeTimelessTradeUrlPayload({
      server: 'intl',
      league: 'Standard',
      jewelType: 'heroic_tragedy',
      conqueror: 'vorana',
      seeds: [1234, 5678],
      buyoutOnly: false,
    });
    expect(out).toEqual({
      jewel_type: 6,
      seeds: [1234, 5678],
      conqueror: 'vorana',
      league: 'Standard',
      buyout_only: false,
      server: 'intl',
    });
    expect('jewelType' in out).toBe(false);
    expect('buyoutOnly' in out).toBe(false);
  });
});
