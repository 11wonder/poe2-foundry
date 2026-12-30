import { describe, expect, it } from 'vitest';
import {
  buildBasesQuery,
  buildMechanismPayload,
  buildModProbabilityPayload,
  buildModsQuery,
  buildRankSkillsPayload,
  buildSkillsQuery,
  buildUniquesQuery,
  buildVaalQuery,
  optNumber,
  optString,
  splitQueryKeywords,
} from './queryBuilders.js';

describe('atlas queryBuilders', () => {
  it('splits keywords into string arrays and returns [] for empty or whitespace', () => {
    expect(splitQueryKeywords('')).toEqual([]);
    expect(splitQueryKeywords('   \t\n  ')).toEqual([]);
    expect(splitQueryKeywords(undefined)).toEqual([]);
    expect(splitQueryKeywords('  Life   CRIT\t暴击 ')).toEqual([
      'life',
      'crit',
      '暴击',
    ]);
  });

  it('normalizes optional strings and numbers', () => {
    expect(optString('')).toBeUndefined();
    expect(optString('   ')).toBeUndefined();
    expect(optString(' Helmets ')).toBe('Helmets');

    expect(optNumber('')).toBeUndefined();
    expect(optNumber('   ')).toBeUndefined();
    expect(optNumber('abc')).toBeUndefined();
    expect(optNumber(NaN)).toBeUndefined();
    expect(optNumber('42.5')).toBe(42.5);
    expect(optNumber(0)).toBe(0);
  });

  it('builds normalized uniques query payloads without empty filter strings', () => {
    expect(
      buildUniquesQuery({
        lang: 'zh',
        keywords: '',
        tab: '',
        itemClass: '   ',
        customTag: '',
        onlyCultivated: false,
      })
    ).toEqual({
      lang: 'zh',
      keywords: [],
      only_cultivated: false,
    });

    expect(
      buildUniquesQuery({
        lang: 'en',
        keywords: 'headhunter  belt',
        tab: 'Accessories',
        itemClass: 'Belts',
        customTag: 'chase',
        onlyCultivated: true,
      })
    ).toEqual({
      lang: 'en',
      keywords: ['headhunter', 'belt'],
      tab: 'Accessories',
      item_class: 'Belts',
      custom_tag: 'chase',
      only_cultivated: true,
    });
  });

  it('builds normalized mods query payloads and omits empty min_number', () => {
    expect(
      buildModsQuery({
        lang: 'zh',
        keywords: '',
        category: '',
        source: '',
        affixType: '',
        minNumber: '',
      })
    ).toEqual({
      lang: 'zh',
      keywords: [],
    });

    expect(
      buildModsQuery({
        lang: 'zh',
        keywords: '最大生命 抗性',
        category: 'Body Armours',
        source: 'Base',
        affixType: 'Prefix',
        minNumber: '120',
      })
    ).toEqual({
      lang: 'zh',
      keywords: ['最大生命', '抗性'],
      category: 'Body Armours',
      source: 'Base',
      affix_type: 'Prefix',
      min_number: 120,
    });
  });

  it('builds normalized bases, vaal, and skills query payloads', () => {
    expect(
      buildBasesQuery({
        lang: 'zh',
        keywords: '  ',
        category: '',
        sortBy: 'req_desc',
        hasImplicit: false,
      })
    ).toEqual({
      lang: 'zh',
      keywords: [],
      sort_by: 'req_desc',
      has_implicit: false,
    });

    expect(buildVaalQuery({ lang: 'zh', category: '' })).toEqual({
      lang: 'zh',
    });
    expect(
      buildVaalQuery({ lang: 'en', category: 'Rings', keywords: 'crit chance' })
    ).toEqual({
      lang: 'en',
      category: 'Rings',
      keywords: ['crit', 'chance'],
    });

    expect(
      buildSkillsQuery({
        lang: 'zh',
        keywords: '',
        category: '',
        gemColor: '',
        tags: [' ', 'Attack', 'Projectile '],
      })
    ).toEqual({
      lang: 'zh',
      keywords: [],
      tags: ['Attack', 'Projectile'],
    });
  });

  it('builds Rust-aligned compute payloads for probability, ranking, and mechanism', () => {
    expect(
      buildModProbabilityPayload({
        lang: 'zh',
        targetKeywords: '最大生命 生命',
        category: 'Rings',
        itemLevel: '82',
        affixType: '',
      })
    ).toEqual({
      lang: 'zh',
      category: 'Rings',
      item_level: 82,
      target_keywords: ['最大生命', '生命'],
    });

    expect(
      buildRankSkillsPayload({
        lang: 'zh',
        level: '40',
        metric: 'damage_effectiveness',
        topN: '15',
        tagFilter: 'Attack',
      })
    ).toEqual({
      lang: 'zh',
      level: 40,
      metric: 'attack_multiplier',
      tag_filter: 'Attack',
      top_n: 15,
    });

    expect(
      buildRankSkillsPayload({
        lang: 'en',
        level: 20,
        metric: 'mana_cost',
        topN: 10,
        tagFilter: '',
      })
    ).toEqual({
      lang: 'en',
      level: 20,
      metric: 'mana',
      top_n: 10,
    });

    expect(
      buildMechanismPayload({
        lang: 'zh',
        coreStat: '  狂怒球 ',
      })
    ).toEqual({
      lang: 'zh',
      core_stat: '狂怒球',
    });
  });
});
