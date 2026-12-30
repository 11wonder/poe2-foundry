import { describe, expect, it } from 'vitest';
import type { StoredCard } from '@p2f/types';
import {
  canRedoStack,
  canUndoStack,
  cardGemCount,
  cardSkillGroups,
  cardSkillOrigin,
  checkRevisionConflict,
  computeTreeNodeDiff,
  createTicketManager,
  createUndoStack,
  currentUndoValue,
  deriveCardSummary,
  detectImportSource,
  formatStatValue,
  formatUnavailableFields,
  getImportWarningInfo,
  getUnavailableFields,
  hasWeaponSet3Support,
  isBuildImportUrlOrCode,
  isGroupReadOnly,
  isModifiedFromOriginal,
  isValidDecimalInput,
  normalizeDecimalString,
  parseSquireSections,
  pushUndoRevision,
  redoStackStep,
  refreshAttachedBuildMeta,
  restoreOriginalStack,
  sanitizeNote,
  sanitizeSquireText,
  undoStackStep,
} from './cardState.js';
import {
  clampRollPct,
  clearDetailState,
  closeTipIfUnpinned,
  createAffixTipState,
  formatDesecratedNote,
  formatRequirementRow,
  formatSkillStatLines,
  formatTierBadge,
  getRarityTone,
  groupAffixRows,
  handleEscapeTip,
  inspectDetailState,
  isSafeLocalIcon,
  showHoverTip,
  sourceDescriptionForLang,
  sourceGuideText,
  togglePinTip,
} from './affixTipModel.js';

describe('affixTipModel (ported from upstream tests/affix_tip.test.cjs)', () => {
  it('formats tier badges for T1..Tn, R, V, C, D, A and field defaults', () => {
    expect(formatTierBadge('T1', 'explicits')).toEqual({ badge: 'T1', tone: 't1' });
    expect(formatTierBadge('t2', 'explicits')).toEqual({ badge: 'T2', tone: 't2' });
    expect(formatTierBadge('T5', 'explicits')).toEqual({ badge: 'T5', tone: 'tier' });
    expect(formatTierBadge(undefined, 'rune_mods')).toEqual({ badge: 'R', tone: 'rune' });
    expect(formatTierBadge('V', 'implicits')).toEqual({ badge: 'V', tone: 'corrupted' });
    expect(formatTierBadge('C', 'explicits')).toEqual({ badge: 'C', tone: 'crafted' });
    expect(formatTierBadge(undefined, 'desecrated')).toEqual({ badge: 'D', tone: 'desecrated' });
    expect(formatTierBadge('A', 'explicits')).toEqual({ badge: 'A', tone: 'affinity' });
    expect(formatTierBadge('', 'explicits')).toEqual({ badge: '·', tone: 'none' });
  });

  it('clamps roll percentile bars to [0, 100]', () => {
    expect(clampRollPct(-20)).toBe(0);
    expect(clampRollPct(50)).toBe(50);
    expect(clampRollPct(145)).toBe(100);
    expect(clampRollPct('not-a-number')).toBe(0);
    expect(clampRollPct(undefined)).toBe(0);
  });

  it('pairs hybrid affixes by group index and handles sparse arrays safely', () => {
    const lines = ['+20 to Intelligence', '10% increased Fire Damage', '+10 to Life'];
    const meta = [
      {
        tier: 'T2',
        group: 0,
        pattern: '+# to Intelligence',
        rolls: [{ value: 20, low: 10, high: 30, pct: 50 }],
        sources: [{ name: 'Essence', type: 'essence' }],
      },
      {
        tier: 'T1',
        group: 0,
        pattern: '#% increased Fire Damage',
        rolls: [{ value: 10, low: 5, high: 15, pct: 100 }],
      },
      null,
    ];
    const rows = groupAffixRows(lines, meta, 'explicits', 82, 'en');
    expect(rows).toHaveLength(2);
    expect(rows[0].lines).toEqual(['+20 to Intelligence', '10% increased Fire Damage']);
    expect(rows[0].rolls).toHaveLength(2);
    expect(rows[0].rolls[1].isMax).toBe(true);
    expect(rows[1].lines).toEqual(['+10 to Life']);
    expect(rows[1].tier).toBe('·');
  });

  it('expands Pale Sovereign affinity stages without claiming activation', () => {
    const rows = groupAffixRows(
      ['获得 低阶灵巧亲和', 'unmatched'],
      [
        {
          affinity: true,
          name: '低阶灵巧亲和',
          pattern: '1: 技能速度提高 4% ｜ 2: 移动速度提高 2%',
        },
        null,
      ],
      'explicits',
      84,
      'zh'
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].isAffinity).toBe(true);
    expect(rows[0].tier).toBe('A');
    expect(rows[0].affinityEffects).toEqual(['1: 技能速度提高 4%', '2: 移动速度提高 2%']);
    expect(rows[1].lines).toEqual(['unmatched']);
  });

  it('formats desecrated bone ilvl note and protects EN mode from Chinese craft text', () => {
    const rows = groupAffixRows(
      ['+45% Chaos Resistance'],
      [{ tier: 'D', ilvl: 81 }],
      'desecrated',
      78,
      'en'
    );
    expect(rows[0].desecratedNote).toBe('Desecrated bone · iLvl 81');
    expect(formatDesecratedNote({ tier: 'D' }, 83, 'zh')).toBe('亵渎词缀 · 骨骸物等 83');

    const src = { type: 'essence', description: '中文工艺原文', description_en: '' };
    expect(sourceDescriptionForLang(src, 'en')).toBe('');
    expect(sourceDescriptionForLang(src, 'zh')).toBe('中文工艺原文');
    expect(sourceGuideText(src, 'en')).toMatch(/Upgrade a magic item to rare/i);
  });

  it('accepts only safe local icon URLs and rejects remote/traversal paths', () => {
    expect(isSafeLocalIcon('/crafting-images/iron.png')).toBe(true);
    expect(isSafeLocalIcon('/skill-icons/fireball.png')).toBe(true);
    expect(isSafeLocalIcon('/unique-images/mageblood.webp')).toBe(true);
    expect(isSafeLocalIcon('https://example.invalid/x.png')).toBe(false);
    expect(isSafeLocalIcon('/assets/../secret.png')).toBe(false);
    expect(isSafeLocalIcon('')).toBe(false);
  });

  it('manages pinnable two-layer popover state and layered Escape dismissal', () => {
    const itemA = { name: 'Item A', rarity: 'Rare' };
    const itemB = { name: 'Item B', rarity: 'Magic' };

    let state = createAffixTipState();
    state = showHoverTip(state, itemA, 'slot-a');
    expect(state.open).toBe(true);
    expect(state.pinned).toBe(false);

    // Transient detail hover does not pin
    state = inspectDetailState(state, 'src-0', false);
    expect(state.detailOpen).toBe(true);
    expect(state.pinned).toBe(false);

    // Clicking source pins both layers
    state = inspectDetailState(state, 'src-0', true);
    expect(state.pinned).toBe(true);
    expect(state.detailHeld).toBe(true);

    // Locked hover must not replace pinned card
    const ignored = showHoverTip(state, itemB, 'slot-b');
    expect(ignored.anchorId).toBe('slot-a');

    // First Escape closes detail only
    state = handleEscapeTip(state);
    expect(state.detailOpen).toBe(false);
    expect(state.open).toBe(true);
    expect(state.pinned).toBe(true);

    // Leave does not close pinned tip
    expect(closeTipIfUnpinned(state).open).toBe(true);

    // Second Escape closes main tip
    state = handleEscapeTip(state);
    expect(state.open).toBe(false);

    // Toggle pin replaces with another item or closes same item
    state = togglePinTip(state, itemA, 'slot-a');
    expect(state.pinned).toBe(true);
    state = togglePinTip(state, itemB, 'slot-b');
    expect(state.anchorId).toBe('slot-b');
    state = togglePinTip(state, itemB, 'slot-b');
    expect(state.open).toBe(false);

    // clearDetailState resets held flag
    state = inspectDetailState(togglePinTip(createAffixTipState(), itemA, 'a'), 'd1', true);
    state = clearDetailState(state);
    expect(state.detailOpen).toBe(false);
    expect(state.detailHeld).toBe(false);
  });

  it('formats granted skill stats and item requirements cleanly', () => {
    const stats = formatSkillStatLines({
      lv_headers: ['Level', 'Cast Time', 'Required Level', '20% increased Spell Damage'],
      lv_row: [20, '0.80', 60, '20% increased Spell Damage'],
    });
    expect(stats.some((s) => /Required/.test(s.label))).toBe(false);
    expect(stats.length).toBeGreaterThanOrEqual(2);

    const req = formatRequirementRow(
      [
        { label: 'Level', value: 62, origin: 'item' },
        { label: 'Strength', value: 45, origin: 'base' },
      ],
      'en'
    );
    expect(req?.heading).toBe('Requires');
    expect(req?.parts[0]).toEqual({ label: 'Level', value: '62', levelFirst: true });

    expect(getRarityTone('暗金')).toBe('unique');
    expect(getRarityTone('Rare')).toBe('rare');
    expect(getRarityTone('Magic')).toBe('magic');
  });
});

describe('cardState (ported from upstream tests/card-state.test.cjs + M3)', () => {
  it('sanitizes and truncates notes to <= 80 characters', () => {
    const long = '  榜一\t双锤  ' + 'a'.repeat(120);
    const cleaned = sanitizeNote(long);
    expect(cleaned.length).toBe(80);
    expect(cleaned.startsWith('榜一 双锤 ')).toBe(true);
    expect(cleaned.includes('\t')).toBe(false);
  });

  it('maintains a 20-step RAM undo/redo/restore stack', () => {
    let stack = createUndoStack('v0', 20);
    expect(canUndoStack(stack)).toBe(false);
    expect(canRedoStack(stack)).toBe(false);

    for (let i = 1; i <= 25; i += 1) {
      stack = pushUndoRevision(stack, `v${i}`);
    }
    // Keeps original + at most 20 steps (21 entries)
    expect(stack.history.length).toBe(21);
    expect(currentUndoValue(stack)).toBe('v25');
    expect(isModifiedFromOriginal(stack)).toBe(true);

    // Undo 20 times stops cleanly at v5
    for (let i = 0; i < 20; i += 1) {
      stack = undoStackStep(stack);
    }
    expect(currentUndoValue(stack)).toBe('v5');
    expect(canUndoStack(stack)).toBe(false);
    expect(canRedoStack(stack)).toBe(true);

    // Redo 2 steps -> v7
    stack = redoStackStep(redoStackStep(stack));
    expect(currentUndoValue(stack)).toBe('v7');

    // Restore original pushes v0 as undoable step
    stack = restoreOriginalStack(stack);
    expect(currentUndoValue(stack)).toBe('v0');
    expect(isModifiedFromOriginal(stack)).toBe(false);
    expect(canUndoStack(stack)).toBe(true);
    expect(currentUndoValue(undoStackStep(stack))).toBe('v7');
  });

  it('blocks stale async responses and refreshes chat references without retargeting', () => {
    const manager = createTicketManager();
    const ticketA = manager.next('A', 'zh', 'r1');
    const ticketB = manager.next('B', 'zh', 'r1');
    expect(ticketA('B', 'zh', 'r1')).toBe(false);
    expect(ticketB('B', 'zh', 'r1')).toBe(true);
    expect(ticketB('B', 'en', 'r1')).toBe(false);

    const attached = [{ id: 'A', name: 'Old', level: 80 }];
    const res = refreshAttachedBuildMeta(attached, [
      { id: 'A', name: 'New', level: 95, edit_revision: 'r2' },
      { id: 'B', name: 'Other', level: 99 },
    ]);
    expect(res.changed).toBe(true);
    expect(res.updated[0].id).toBe('A');
    expect(res.updated[0].level).toBe(95);
    expect(res.updated[0].edit_revision).toBe('r2');
  });

  it('checks revision conflicts, derives compact card summary, and detects import sources', () => {
    expect(checkRevisionConflict('r1', 'r1')).toBe('ok');
    expect(checkRevisionConflict('r1', 'r2')).toBe('conflict');
    expect(checkRevisionConflict('r1', 'r2', true)).toBe('readonly');

    const fullCard: StoredCard = {
      id: 'c1',
      name: 'Ritualist',
      className: 'Huntress',
      ascendancyName: 'Ritualist',
      level: 94,
      source: 'pob',
      note: '  Endgame  ' + 'x'.repeat(90),
      updatedAt: 1000,
      hasPob: false,
      revision: 3,
      pobCurrent: 'eNrt...',
    };
    const summary = deriveCardSummary(fullCard);
    expect(summary.note.length).toBe(80);
    expect(summary.hasPob).toBe(true);

    expect(detectImportSource('https://pobb.in/abc123')).toBe('pobbin');
    expect(detectImportSource('https://www.wegame.com.cn/helper/poe2/#/share/xyz')).toBe('wegame');
    expect(detectImportSource('https://poe.ninja/poe2/builds/dawn/char/foo')).toBe('ninja');
    expect(detectImportSource('<PathOfBuilding2></PathOfBuilding2>')).toBe('xml');
    expect(isBuildImportUrlOrCode('https://pobb.in/abc123')).toBe(true);
  });

  it('handles unavailable stats honestly, unmapped warnings, skill origins, ws3, and Squire helpers', () => {
    const unavailable = getUnavailableFields({
      unavailable_fields: ['stats', 'items'],
      import_warnings: [{ id: 'UnknownPassive_42' }, { raw_id: 'UnknownGem_9' }],
    });
    expect(formatUnavailableFields(unavailable, 'en')).toContain('equipment');
    expect(formatStatValue(1234, unavailable, 'life', 'en')).toBe('—');
    expect(formatStatValue(1234, new Set(), 'life', 'en')).toBe('1,234');

    const warnings = getImportWarningInfo({
      import_warnings: [{ id: 'UnknownPassive_42' }, { raw_id: 'UnknownGem_9' }],
    });
    expect(warnings.count).toBe(2);
    expect(warnings.ids).toEqual(['UnknownPassive_42', 'UnknownGem_9']);

    const groups = cardSkillGroups({
      skills: [
        { skill_source: 'generated', skill_id: 'EnemyExplode' },
        {
          name: 'Fireball',
          skill_source: 'item',
          source_slot: 'Weapon2',
          socketed_gems: [{ is_support: false }, { is_support: true }],
        },
        {
          name: 'Summon Squire',
          skill_source: 'companion',
          socketed_gems: [],
        },
      ],
    });
    expect(groups).toHaveLength(2);
    expect(cardSkillOrigin(groups[0], 'en')).toBe('Item skill · Main hand II');
    expect(cardGemCount(groups[0], 'en')).toBe('1 Active · 1 Support');
    expect(isGroupReadOnly(groups[1])).toBe(true);

    expect(hasWeaponSet3Support({ items: [{ slot: 'Weapon3' }] })).toBe(true);
    expect(hasWeaponSet3Support({ character: { ascendancy: '万兵之主' } })).toBe(true);
    expect(hasWeaponSet3Support({ items: [{ slot: 'Weapon' }] })).toBe(false);

    const squire = sanitizeSquireText('Helmet\r\n+100 Life\r\n\r\nBoots\r\n30% Movement Speed');
    const sections = parseSquireSections(squire);
    expect(sections).toHaveLength(2);
    expect(sections[0].heading).toBe('Helmet');
    expect(sections[1].lines).toEqual(['30% Movement Speed']);
  });

  it('validates exact Decimal strings and computes tree diffs accurately', () => {
    expect(isValidDecimalInput('20')).toBe(true);
    expect(isValidDecimalInput('12.50')).toBe(true);
    expect(isValidDecimalInput('-3.14')).toBe(true);
    expect(isValidDecimalInput('12.5.1')).toBe(false);
    expect(isValidDecimalInput('')).toBe(false);
    expect(normalizeDecimalString('12.5000')).toBe('12.5');
    expect(normalizeDecimalString('20.00')).toBe('20');

    const diff = computeTreeNodeDiff(
      { passives: [1, 2, 3], weapon_set_1: [4] },
      {
        id: 't1',
        name: 'Test',
        updatedAt: 1,
        className: 'Witch',
        ascendancyName: '',
        allocated: [1, 2, 5],
        weaponSet1: [4],
        weaponSet2: [],
        weaponSet3: [],
        attrChoices: {},
        jewels: {},
      }
    );
    expect(diff.added).toEqual(['5']);
    expect(diff.removed).toEqual(['3']);
  });
});
