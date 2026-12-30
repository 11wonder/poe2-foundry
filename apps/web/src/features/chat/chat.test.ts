import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SlugMap } from '@p2f/types';
import {
  createInitialStreamState,
  extractPassiveNodeIds,
  reduceStreamEvent,
  streamStateToSteps,
  streamStateToTrace,
} from './streamReducer.js';
import {
  buildEntityMatcher,
  extractMentionedEntities,
  parseMarkdown,
  sanitizeImageSrc,
  sanitizeUrl,
  splitTextWithEntities,
} from './markdown.js';
import { AutoLinkMarkdown } from './AutoLinkMarkdown.js';
import {
  MAX_VISION_FILE_BYTES,
  MAX_VISION_IMAGES,
  MAX_VISION_TOTAL_BYTES,
  computeContentHashHex,
  estimateDataUrlBytes,
  validateVisionAttachmentBatch,
  type VisionAttachmentCandidate,
} from './attachments.js';

describe('streamReducer', () => {
  it('handles all single-agent and normalized ChatStreamEvent variants', () => {
    let state = createInitialStreamState(1000);

    state = reduceStreamEvent(state, { type: 'meta', requestId: 'req_1', message: 'init' }, 1050);
    expect(state.requestId).toBe('req_1');
    expect(state.statusMessage).toBe('init');

    state = reduceStreamEvent(state, { type: 'status', message: 'Searching local PoE2 data' }, 1100);
    expect(state.statusMessage).toBe('Searching local PoE2 data');

    state = reduceStreamEvent(
      state,
      {
        type: 'step_start',
        step: { id: 's1', tool: 'search_uniques', label: 'Search Uniques' },
      },
      1150
    );
    expect(state.tools).toHaveLength(1);
    expect(state.tools[0].status).toBe('running');

    state = reduceStreamEvent(
      state,
      {
        type: 'step_end',
        step: { id: 's1', tool: 'search_uniques', label: 'Search Uniques', summary: '3 hits' },
        elapsed_ms: 42,
        ok: true,
      },
      1200
    );
    expect(state.tools[0].status).toBe('done');
    expect(state.tools[0].summary).toBe('3 hits');
    expect(state.tools[0].elapsedMs).toBe(42);

    state = reduceStreamEvent(state, { type: 'token', delta: 'Hello ' }, 1300);
    state = reduceStreamEvent(state, { type: 'delta', text: 'Exile!' }, 1350);
    expect(state.content).toBe('Hello Exile!');

    state = reduceStreamEvent(
      state,
      {
        type: 'done',
        reply: 'Hello Exile! Final answer.',
        tool_count: 1,
        skill_refs: [{ slug: 'spark', name: 'Spark', category: 'Skill' }],
        passive_path: {
          total_points: 16,
          legs: [{ path: [101, 102, 103] }, { path: [103, 104] }],
        },
      },
      1500
    );
    expect(state.done).toBe(true);
    expect(state.content).toBe('Hello Exile! Final answer.');
    expect(state.elapsedMs).toBe(500);
    expect(state.skillRefs).toEqual([{ slug: 'spark', name: 'Spark', category: 'Skill' }]);
    expect(state.passivePath?.nodeIds).toEqual([101, 102, 103, 104]);
    expect(state.passivePath?.totalPoints).toBe(16);

    const steps = streamStateToSteps(state);
    expect(steps).toEqual([
      {
        id: 's1',
        tool: 'search_uniques',
        label: 'search_uniques',
        status: 'done',
        summary: '3 hits',
      },
    ]);
  });

  it('tracks 4 parallel specialists with interleaved tool_call and tool_result frames', () => {
    let state = createInitialStreamState(0);

    state = reduceStreamEvent(
      state,
      {
        type: 'route',
        decision: {
          route: 'multi_expert',
          experts: ['gear', 'skill', 'passive', 'mechanic'],
          reason: 'Cross-domain build question',
        },
      },
      50
    );
    expect(state.route?.experts).toHaveLength(4);

    // Start all 4 specialists concurrently
    for (const [expert, label] of [
      ['gear', 'Gear Specialist'],
      ['skill', 'Skill Specialist'],
      ['passive', 'Passive Specialist'],
      ['mechanic', 'Mechanic Specialist'],
    ] as const) {
      state = reduceStreamEvent(state, { type: 'specialist_start', expert, label }, 100);
    }
    expect(state.specialists).toHaveLength(4);
    expect(state.specialists.every((s) => s.status === 'running')).toBe(true);

    // Interleaved tool calls using p2f_ai raw `call_id`
    state = reduceStreamEvent(
      state,
      { type: 'tool_call', specialist: 'gear', call_id: 'c1', name: 'search_uniques', args: { q: 'life' } },
      120
    );
    state = reduceStreamEvent(
      state,
      { type: 'tool_call', specialist: 'skill', call_id: 'c2', name: 'rank_skills', args: { level: 40 } },
      130
    );
    state = reduceStreamEvent(
      state,
      { type: 'tool_call', specialist: 'passive', call_id: 'c3', name: 'shortest_path', args: { to: 'EB' } },
      140
    );
    state = reduceStreamEvent(
      state,
      { type: 'tool_call', specialist: 'mechanic', call_id: 'c4', name: 'search_mechanism', args: { q: 'frenzy' } },
      150
    );

    // Tool results return out of order
    state = reduceStreamEvent(
      state,
      { type: 'tool_result', specialist: 'passive', call_id: 'c3', name: 'shortest_path', summary: '14 pts' },
      200
    );
    state = reduceStreamEvent(
      state,
      { type: 'tool_result', specialist: 'gear', call_id: 'c1', name: 'search_uniques', summary: '5 uniques' },
      210
    );
    state = reduceStreamEvent(
      state,
      { type: 'tool_result', specialist: 'mechanic', call_id: 'c4', name: 'search_mechanism', summary: '2 mods' },
      220
    );
    state = reduceStreamEvent(
      state,
      { type: 'tool_result', specialist: 'skill', call_id: 'c2', name: 'rank_skills', summary: 'top 10' },
      230
    );

    for (const [expert, label, summary] of [
      ['gear', 'Gear Specialist', 'Found Kaom Heart variants'],
      ['skill', 'Skill Specialist', 'Spark ranks highest'],
      ['passive', 'Passive Specialist', '14 points from Witch'],
      ['mechanic', 'Mechanic Specialist', 'Charge retention notes'],
    ] as const) {
      state = reduceStreamEvent(
        state,
        { type: 'specialist_done', expert, label, tool_count: 1, summary },
        300
      );
    }

    expect(state.totalToolCount).toBe(4);
    expect(state.specialists.every((s) => s.status === 'done')).toBe(true);
    expect(state.specialists.find((s) => s.expert === 'skill')?.summary).toBe('Spark ranks highest');

    const trace = streamStateToTrace(state);
    expect(trace.specialists).toHaveLength(4);
    expect(trace.tools.every((t) => t.status === 'done')).toBe(true);
  });

  it('normalizes tree_proposal and proposal events with diff counts', () => {
    let state = createInitialStreamState(0);
    state = reduceStreamEvent(
      state,
      {
        type: 'tree_proposal',
        proposal: {
          kind: 'tree_edit',
          payload: {
            updated_tree: { allocated: [10, 20, 30] },
            diff: { added: [20, 30], removed: [5] },
          },
        },
      },
      100
    );

    expect(state.treeProposal).not.toBeNull();
    expect(state.treeProposal?.addedNodeIds).toEqual([20, 30]);
    expect(state.treeProposal?.removedNodeIds).toEqual([5]);
    expect(state.treeProposal?.updatedTree?.allocated).toEqual([10, 20, 30]);

    // Also supports flat p2f_ai proposal event with snake_case fields
    state = reduceStreamEvent(
      state,
      {
        type: 'proposal',
        proposal: {
          kind: 'tree_edit',
          payload: { diff: { added_passives: [44, 55], removed_passives: [12] } },
        },
      },
      150
    );
    expect(state.treeProposal?.addedNodeIds).toEqual([44, 55]);
    expect(state.treeProposal?.removedNodeIds).toEqual([12]);
  });

  it('handles error and cancelled terminal states cleanly', () => {
    let errState = createInitialStreamState(0);
    errState = reduceStreamEvent(errState, { type: 'error', message: 'Upstream 502' }, 250);
    expect(errState.done).toBe(true);
    expect(errState.error).toBe('Upstream 502');

    let cancelState = createInitialStreamState(0);
    cancelState = reduceStreamEvent(cancelState, { type: 'token', delta: 'partial' }, 100);
    cancelState = reduceStreamEvent(cancelState, { type: 'cancelled' }, 200);
    expect(cancelState.done).toBe(true);
    expect(cancelState.cancelled).toBe(true);
    expect(cancelState.content).toBe('partial');
  });

  it('extracts deduplicated node IDs across path and legs shapes', () => {
    expect(
      extractPassiveNodeIds({
        node_ids: [1, 2],
        legs: [{ path: [2, 3, 4] }, { path_ids: [4, 5] }],
      })
    ).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('markdown parser & PoE2 entity auto-linking', () => {
  const sampleSlugMap: SlugMap = {
    uniques: {
      'headhunter': { en: 'Headhunter', zh: '猎首', tw: '獵首' },
      'hand-of-wisdom': { en: 'Hand of Wisdom and Action', zh: '智行之手' },
    },
    skills: {
      'spark': { en: 'Spark', zh: '电球' },
      'spark-nova': { en: 'Spark Nova', zh: '电球新星' },
    },
    passives: {
      '12345': { en: 'Eldritch Battery', zh: '异能魔力' },
      '67890': { en: 'Mind Over Matter', zh: '心灵升华' },
    },
    bases: {
      'heavy-belt': { en: 'Heavy Belt', zh: '重革腰带' },
    },
    ascendancies: {
      'stormweaver': { en: 'Stormweaver', zh: '风暴编织者' },
    },
  };

  it('parses headings, lists, bold/italic, inline code, fenced code blocks, and GFM tables', () => {
    const md = [
      '# Build Summary',
      '',
      'Use **Headhunter** with *Spark* and `crit_chance`.',
      '',
      '- Item 1',
      '- Item 2',
      '',
      '1. Step A',
      '2. Step B',
      '',
      '| Stat | Value |',
      '| :--- | ---: |',
      '| DPS | 12000 |',
      '',
      '```json',
      '{"ok": true}',
      '```',
      '',
      '> Quoted note',
      '',
      '---',
    ].join('\n');

    const blocks = parseMarkdown(md);
    expect(blocks.map((b) => b.type)).toEqual([
      'heading',
      'paragraph',
      'list',
      'list',
      'table',
      'code',
      'blockquote',
      'hr',
    ]);
    if (blocks[4].type === 'table') {
      expect(blocks[4].aligns).toEqual(['left', 'right']);
      expect(blocks[4].rows).toHaveLength(1);
    }
    if (blocks[5].type === 'code') {
      expect(blocks[5].lang).toBe('json');
      expect(blocks[5].value).toBe('{"ok": true}');
    }
  });

  it('blocks unsafe javascript: and data: URLs while allowing safe https and pack assets', () => {
    expect(sanitizeUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeUrl('https://poe2db.tw/us/')).toBe('https://poe2db.tw/us/');
    expect(sanitizeImageSrc('/pack-assets/uniques/headhunter.webp')).toBe(
      '/pack-assets/uniques/headhunter.webp'
    );
    expect(sanitizeImageSrc('javascript:evil()')).toBeNull();
  });

  it('matches longest-first non-overlapping entities with English word boundaries and CJK exact hits', () => {
    const enMatcher = buildEntityMatcher(sampleSlugMap, 'en');
    const enSegs = splitTextWithEntities(
      'Spark Nova beats Spark and Sparking while wearing Headhunter on a Heavy Belt.',
      enMatcher
    );
    const matchedEn = enSegs.filter((s) => s.type === 'entity').map((s) => s.match);
    expect(matchedEn.map((m) => `${m.kind}:${m.text}`)).toEqual([
      'skill:Spark Nova',
      'skill:Spark',
      'unique:Headhunter',
      'base:Heavy Belt',
    ]);
    // "Sparking" must NOT match "Spark"
    expect(enSegs.some((s) => s.type === 'text' && s.text.includes('Sparking'))).toBe(true);

    const zhMatcher = buildEntityMatcher(sampleSlugMap, 'zh');
    const mentionedZh = extractMentionedEntities(
      '推荐猎首配合电球新星，同时点出异能魔力和心灵升华。',
      zhMatcher
    );
    expect(mentionedZh.uniques.map((x) => x.id)).toEqual(['headhunter']);
    expect(mentionedZh.skills.map((x) => x.id)).toEqual(['spark-nova']);
    expect(mentionedZh.passives.map((x) => x.id)).toEqual(['12345', '67890']);
  });

  it('renders AutoLinkMarkdown safely with PoE2 semantic entity chips and no raw HTML injection', () => {
    const matcher = buildEntityMatcher(sampleSlugMap, 'en');
    const html = renderToStaticMarkup(
      createElement(AutoLinkMarkdown, {
        content: 'Equip **Headhunter** with **Spark** and Eldritch Battery. <script>alert(1)</script>',
        matcher,
      })
    );
    expect(html).toContain('p2f-entity-chip unique');
    expect(html).toContain('p2f-entity-chip skill');
    expect(html).toContain('p2f-entity-chip passive');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});

describe('vision attachment validation and deduplication', () => {
  function makeCand(overrides: Partial<VisionAttachmentCandidate> & { seed: string }): VisionAttachmentCandidate {
    const { seed, ...rest } = overrides;
    return {
      name: `${seed}.png`,
      mimeType: 'image/png',
      sizeBytes: 1024 * 1024, // 1 MiB
      contentHash: computeContentHashHex(seed),
      dataUrl: `data:image/png;base64,${btoa(seed)}`,
      ...rest,
    };
  }

  it('accepts valid PNG/JPEG/WebP up to 3 images and rejects duplicates', () => {
    const batch = [
      makeCand({ seed: 'a', mimeType: 'image/png' }),
      makeCand({ seed: 'b', mimeType: 'image/jpeg', name: 'b.jpg' }),
      makeCand({ seed: 'a', mimeType: 'image/png', name: 'a-copy.png' }), // duplicate hash
      makeCand({ seed: 'c', mimeType: 'image/webp', name: 'c.webp' }),
      makeCand({ seed: 'd', mimeType: 'image/png', name: 'd.png' }), // 4th image
    ];

    const res = validateVisionAttachmentBatch([], batch);
    expect(res.accepted).toHaveLength(MAX_VISION_IMAGES);
    expect(res.accepted.map((x) => x.name)).toEqual(['a.png', 'b.jpg', 'c.webp']);
    expect(res.rejected.map((r) => r.reason)).toEqual(['duplicate', 'too_many']);
  });

  it('rejects unsupported MIME types and oversized individual files', () => {
    const batch = [
      makeCand({ seed: 'svg', mimeType: 'image/svg+xml', name: 'icon.svg' }),
      makeCand({ seed: 'gif', mimeType: 'image/gif', name: 'anim.gif' }),
      makeCand({ seed: 'huge', sizeBytes: MAX_VISION_FILE_BYTES + 1, name: 'huge.png' }),
    ];

    const res = validateVisionAttachmentBatch([], batch);
    expect(res.accepted).toHaveLength(0);
    expect(res.rejected.map((r) => r.reason)).toEqual([
      'unsupported_mime',
      'unsupported_mime',
      'file_too_large',
    ]);
  });

  it('enforces the 12 MiB total attachment cap across existing and incoming files', () => {
    const existing = [
      { contentHash: computeContentHashHex('e1'), sizeBytes: 4.5 * 1024 * 1024 },
      { contentHash: computeContentHashHex('e2'), sizeBytes: 4.5 * 1024 * 1024 },
    ];
    const incoming = [
      makeCand({ seed: 'n1', sizeBytes: 3.5 * 1024 * 1024 }), // would total 12.5 MiB > 12 MiB
    ];
    expect(MAX_VISION_TOTAL_BYTES).toBe(12 * 1024 * 1024);

    const res = validateVisionAttachmentBatch(existing, incoming);
    expect(res.accepted).toHaveLength(0);
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0].reason).toBe('total_too_large');
  });

  it('estimates base64 dataUrl byte size accurately', () => {
    const dataUrl = 'data:image/png;base64,SGVsbG8='; // "Hello" = 5 bytes
    expect(estimateDataUrlBytes(dataUrl)).toBe(5);
  });
});
