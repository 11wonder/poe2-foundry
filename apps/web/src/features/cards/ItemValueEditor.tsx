import { useMemo } from 'react';
import { useI18n } from '../../i18n/index.js';
import { isValidDecimalInput, normalizeDecimalString, pickText } from './cardState.js';
import type { PobEditableMod, PobGearItem } from './types.js';

export interface ItemValueDraft {
  quality: string;
  modValues: Record<string, string[]>;
}

export interface ItemValueEditorProps {
  slot: string;
  item: PobGearItem;
  draft: ItemValueDraft;
  onChangeDraft: (next: ItemValueDraft) => void;
}

const MOD_GROUP_ORDER = [
  'granted_skills',
  'rune_mods',
  'implicits',
  'enchants',
  'desecrated',
  'explicits',
] as const;

export function createInitialItemValueDraft(item: PobGearItem): ItemValueDraft {
  const modValues: Record<string, string[]> = {};
  for (const mod of item.mods ?? []) {
    modValues[mod.id] = (mod.fields ?? []).map((f) => String(f.value ?? ''));
  }
  return {
    quality: String(item.quality ?? 0),
    modValues,
  };
}

export function buildItemValueEditOp(
  slot: string,
  item: PobGearItem,
  draft: ItemValueDraft
): { op: Record<string, unknown> | null; error: string | null } {
  const qRaw = draft.quality.trim();
  if (!isValidDecimalInput(qRaw)) {
    return { op: null, error: 'Invalid quality decimal value.' };
  }
  const origQuality = normalizeDecimalString(String(item.quality ?? 0));
  const nextQuality = normalizeDecimalString(qRaw);
  const qualityChanged = origQuality !== nextQuality;

  const changes: Array<{ id: string; values: string[] }> = [];
  for (const mod of item.mods ?? []) {
    if (!mod.fields?.length) continue;
    const rawVals = draft.modValues[mod.id] ?? mod.fields.map((f) => String(f.value ?? ''));
    const normalizedVals: string[] = [];
    let dirty = false;
    for (let i = 0; i < mod.fields.length; i += 1) {
      const val = (rawVals[i] ?? '').trim();
      if (!isValidDecimalInput(val)) {
        return { op: null, error: `Invalid decimal value in modifier: ${mod.text}` };
      }
      const norm = normalizeDecimalString(val);
      const orig = normalizeDecimalString(String(mod.fields[i].value ?? ''));
      if (norm !== orig) dirty = true;
      normalizedVals.push(norm);
    }
    if (dirty) {
      changes.push({ id: mod.id, values: normalizedVals });
    }
  }

  if (!qualityChanged && changes.length === 0) {
    return { op: null, error: null };
  }

  return {
    op: {
      kind: 'item_values',
      slot,
      quality: qualityChanged ? nextQuality : null,
      changes,
    },
    error: null,
  };
}

export function ItemValueEditor({
  item,
  draft,
  onChangeDraft,
}: ItemValueEditorProps) {
  const { lang } = useI18n();

  const groupLabels: Record<(typeof MOD_GROUP_ORDER)[number], string> = {
    granted_skills: pickText(lang, '获得技能', '獲得技能', 'Granted skills'),
    rune_mods: pickText(lang, '镶嵌物', '鑲嵌物', 'Socketed effects'),
    implicits: pickText(lang, '固有词缀', '固有詞綴', 'Implicits'),
    enchants: pickText(lang, '附魔', '附魔', 'Enchants'),
    desecrated: pickText(lang, '亵渎词缀', '褻瀆詞綴', 'Desecrated'),
    explicits: pickText(lang, '显式词缀', '顯式詞綴', 'Explicits'),
  };

  const grouped = useMemo(() => {
    const mods = item.mods ?? [];
    return MOD_GROUP_ORDER.map((field) => ({
      field,
      rows: mods.filter((m) => m.field === field),
    })).filter((g) => g.rows.length > 0);
  }, [item.mods]);

  const qualityInvalid = !isValidDecimalInput(draft.quality);

  const updateModValue = (mod: PobEditableMod, fieldIndex: number, value: string) => {
    const current = draft.modValues[mod.id]
      ? [...draft.modValues[mod.id]]
      : mod.fields.map((f) => String(f.value ?? ''));
    current[fieldIndex] = value;
    onChangeDraft({
      ...draft,
      modValues: {
        ...draft.modValues,
        [mod.id]: current,
      },
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <label className="bd-field" style={{ maxWidth: 160 }}>
        <span>{pickText(lang, '品质 % (精确十进制)', '品質 % (精確十進位)', 'Quality % (exact Decimal)')}</span>
        <input
          type="text"
          inputMode="decimal"
          className="bd-input bd-input-mono"
          value={draft.quality}
          aria-invalid={qualityInvalid}
          onChange={(e) => onChangeDraft({ ...draft, quality: e.target.value })}
        />
        {qualityInvalid && (
          <span style={{ color: 'var(--status-crimson)', fontSize: 11 }}>
            {pickText(lang, '请输入合法十进制数值', '請輸入合法十進位數值', 'Enter a valid decimal number')}
          </span>
        )}
      </label>

      {grouped.map((group) => (
        <section key={group.field} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div className="bd-panel-hint" style={{ marginBottom: 4 }}>
            {groupLabels[group.field]}
          </div>
          {group.rows.map((mod) => {
            const values =
              draft.modValues[mod.id] ?? mod.fields.map((f) => String(f.value ?? ''));
            return (
              <div className="bd-mod-row" key={mod.id}>
                <span style={{ color: 'var(--poe-affix-blue)', overflowWrap: 'anywhere' }}>
                  {mod.text}
                </span>
                {mod.fields.length > 0 && (
                  <div className="bd-mod-inputs">
                    {mod.fields.map((f, idx) => {
                      const val = values[idx] ?? '';
                      const invalid = !isValidDecimalInput(val);
                      const hint =
                        f.min !== undefined && f.max !== undefined
                          ? `${f.min}–${f.max}`
                          : undefined;
                      return (
                        <input
                          key={`${mod.id}-${idx}`}
                          type="text"
                          inputMode="decimal"
                          className="bd-input bd-input-mono"
                          value={val}
                          title={hint}
                          aria-label={`${mod.text} · ${idx + 1}`}
                          aria-invalid={invalid}
                          style={invalid ? { borderColor: 'var(--status-crimson)' } : undefined}
                          onChange={(e) => updateModValue(mod, idx, e.target.value)}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
