import { useMemo, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore } from '../../stores/appStore.js';
import { IconClose, IconExternal, str, strArr, tx } from './helpers.js';

type CardToken = [kind: string, text: string, slug?: string];
type CardRow = [kind: string, parts: CardToken[]];

interface UniqueCardData {
  title: string[];
  rows: CardRow[];
}

export interface GrantedSkillRef {
  slug?: string;
  name?: string;
  icon_web_path?: string;
}

export interface UniqueItemRecord {
  slug?: string;
  name?: string;
  english_name?: string;
  base_type?: string;
  item_class?: string;
  image_web_path?: string;
  url?: string;
  properties?: string[];
  detailed_properties?: string[];
  requirements?: string;
  implicit_mods?: string[];
  explicit_mods?: string[];
  cultivated_mods?: string[];
  affinity_mods?: string[];
  exclusive_mods?: string[];
  flavour_text?: string;
  corrupted?: boolean;
  granted_skills?: GrantedSkillRef[];
  custom_tags?: string[];
  card?: UniqueCardData;
  [key: string]: unknown;
}

function buildFallbackCard(item: UniqueItemRecord, corruptedLabel: string): UniqueCardData {
  const rows: CardRow[] = [];
  const pushLine = (kind: string, text: string) => {
    rows.push([kind, [['plain', text]]]);
  };
  const props =
    Array.isArray(item.detailed_properties) && item.detailed_properties.length
      ? item.detailed_properties
      : strArr(item.properties);
  for (const prop of props) pushLine('property', prop);

  const sections: Array<[string, string[]]> = [
    ['requirements', item.requirements ? [str(item.requirements)] : []],
    ['implicitMod', strArr(item.implicit_mods)],
    ['explicitMod', strArr(item.explicit_mods)],
    ['FlavourText', item.flavour_text ? [str(item.flavour_text)] : []],
  ];
  for (const [kind, lines] of sections) {
    if (!lines.length) continue;
    if (rows.length) rows.push(['separator', []]);
    for (const line of lines) pushLine(kind, line);
  }
  if (item.corrupted) pushLine('corrupted', corruptedLabel);
  if (item.english_name && item.english_name !== item.name) {
    pushLine('english', str(item.english_name));
  }
  return {
    title: [str(item.name), str(item.base_type || item.item_class)].filter(Boolean),
    rows,
  };
}

export interface UniqueGameCardProps {
  item: UniqueItemRecord;
  tags?: string[];
  allKnownTags?: string[];
  onSaveTags?: (slug: string, nextTags: string[]) => void;
  onOpenSkill?: (slug: string) => void;
}

export function UniqueGameCard({
  item,
  tags,
  allKnownTags = [],
  onSaveTags,
  onOpenSkill,
}: UniqueGameCardProps) {
  const { lang, t } = useI18n();
  const { transport } = usePlatform();
  const openHover = useAppStore((s) => s.openHover);

  const [affFilter, setAffFilter] = useState('');
  const [excFilter, setExcFilter] = useState('');
  const [tagDraft, setTagDraft] = useState('');

  const corruptedLabel = t('corruptedBadge');
  const card = useMemo(() => {
    if (item.card && Array.isArray(item.card.title) && Array.isArray(item.card.rows)) {
      return item.card;
    }
    return buildFallbackCard(item, corruptedLabel);
  }, [item, corruptedLabel]);

  const grantedSkills = useMemo<GrantedSkillRef[]>(() => {
    return Array.isArray(item.granted_skills) ? item.granted_skills : [];
  }, [item.granted_skills]);

  const cultivatedMods = strArr(item.cultivated_mods);
  const affinityMods = strArr(item.affinity_mods);
  const exclusiveMods = strArr(item.exclusive_mods);

  const filteredAffinity = useMemo(() => {
    const q = affFilter.trim().toLowerCase();
    return q ? affinityMods.filter((m) => m.toLowerCase().includes(q)) : affinityMods;
  }, [affinityMods, affFilter]);

  const filteredExclusive = useMemo(() => {
    const q = excFilter.trim().toLowerCase();
    return q ? exclusiveMods.filter((m) => m.toLowerCase().includes(q)) : exclusiveMods;
  }, [exclusiveMods, excFilter]);

  const activeTags = tags ?? strArr(item.custom_tags);
  const slug = str(item.slug);
  const imgSrc = item.image_web_path ? transport.assetUrl(str(item.image_web_path)) : '';

  function triggerSkillHover(
    e: React.MouseEvent<HTMLElement>,
    skillSlug: string,
    label: string
  ) {
    const rect = e.currentTarget.getBoundingClientRect();
    openHover({
      kind: 'skill',
      id: skillSlug,
      label,
      anchorRect: {
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
      },
    });
  }

  function triggerKeywordHover(e: React.MouseEvent<HTMLElement>, keyword: string) {
    const rect = e.currentTarget.getBoundingClientRect();
    openHover({
      kind: 'keyword',
      id: keyword,
      label: keyword,
      anchorRect: {
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
      },
    });
  }

  function renderPlainWithSkills(text: string): React.ReactNode {
    if (!grantedSkills.length) return text;
    const valid = grantedSkills.filter((sk) => sk.name && sk.slug);
    if (!valid.length) return text;

    const parts: React.ReactNode[] = [];
    let cursor = 0;
    while (cursor < text.length) {
      let bestIdx = -1;
      let bestSkill: GrantedSkillRef | null = null;
      for (const sk of valid) {
        const name = str(sk.name);
        const idx = text.indexOf(name, cursor);
        if (idx >= 0 && (bestIdx < 0 || idx < bestIdx || (idx === bestIdx && name.length > str(bestSkill?.name).length))) {
          bestIdx = idx;
          bestSkill = sk;
        }
      }
      if (bestIdx < 0 || !bestSkill) {
        parts.push(text.slice(cursor));
        break;
      }
      if (bestIdx > cursor) parts.push(text.slice(cursor, bestIdx));
      const skSlug = str(bestSkill.slug);
      const skName = str(bestSkill.name);
      parts.push(
        <button
          key={`${bestIdx}-${skSlug}`}
          type="button"
          className="p2f-hover-chip"
          onMouseEnter={(e) => triggerSkillHover(e, skSlug, skName)}
          onClick={() => (onOpenSkill ? onOpenSkill(skSlug) : undefined)}
        >
          {bestSkill.icon_web_path && (
            <img
              src={transport.assetUrl(bestSkill.icon_web_path)}
              alt=""
              style={{ width: 15, height: 15, objectFit: 'contain' }}
            />
          )}
          <span>{skName}</span>
        </button>
      );
      cursor = bestIdx + skName.length;
    }
    return parts;
  }

  function renderToken(token: CardToken, idx: number): React.ReactNode {
    const [kind, text, tokSlug] = token;
    if (!kind) return <span key={idx}>{text}</span>;
    if (kind === 'br') return <br key={idx} />;
    if (kind === 'plain') return <span key={idx}>{renderPlainWithSkills(text)}</span>;
    if (kind === 'skill' && tokSlug) {
      const matched = grantedSkills.find((s) => s.slug === tokSlug);
      return (
        <button
          key={idx}
          type="button"
          className="p2f-hover-chip"
          onMouseEnter={(e) => triggerSkillHover(e, tokSlug, text)}
          onClick={() => onOpenSkill?.(tokSlug)}
        >
          {matched?.icon_web_path && (
            <img
              src={transport.assetUrl(matched.icon_web_path)}
              alt=""
              style={{ width: 15, height: 15, objectFit: 'contain' }}
            />
          )}
          <span>{text}</span>
        </button>
      );
    }
    if (kind === 'KeywordPopups') {
      return (
        <button
          key={idx}
          type="button"
          className="p2f-hover-chip kw"
          onMouseEnter={(e) => triggerKeywordHover(e, text)}
          onClick={(e) => triggerKeywordHover(e, text)}
        >
          {text}
        </button>
      );
    }
    if (kind === 'mod-value') {
      const pieces = text.split('—');
      return (
        <span key={idx} className="p2f-uc-mod-value">
          {pieces.map((p, pi) => (
            <span key={pi}>
              {pi > 0 && <span className="p2f-uc-dash">—</span>}
              {p}
            </span>
          ))}
        </span>
      );
    }
    return (
      <span key={idx} className={`p2f-uc-${kind}`}>
        {text}
      </span>
    );
  }

  function handleAddTag() {
    if (!onSaveTags || !slug) return;
    const raw = tagDraft.trim();
    if (!raw) return;
    const merged = [...activeTags];
    raw
      .split(/[\s,，、]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((tag) => {
        if (!merged.includes(tag)) merged.push(tag);
      });
    setTagDraft('');
    onSaveTags(slug, merged);
  }

  function handleRemoveTag(target: string) {
    if (!onSaveTags || !slug) return;
    onSaveTags(
      slug,
      activeTags.filter((tag) => tag !== target)
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <article className="p2f-unique-card">
        <div className="p2f-uc-panel">
          <div className="p2f-uc-title">
            {card.title.map((line, i) => (
              <div
                key={i}
                className={i === 0 ? 'p2f-uc-title-name' : 'p2f-uc-title-base'}
              >
                {line}
              </div>
            ))}
          </div>
          <div className="p2f-uc-content">
            {card.rows.map(([kind, parts], ri) => (
              <div key={ri} className={`p2f-uc-${kind}`}>
                {parts.map((tok, ti) => renderToken(tok, ti))}
              </div>
            ))}
          </div>
        </div>
        {imgSrc && (
          <div className="p2f-uc-art-wrap">
            <img className="p2f-uc-art" src={imgSrc} alt={str(item.name)} />
          </div>
        )}
      </article>

      {cultivatedMods.length > 0 && (
        <section className="p2f-uc-extra-box">
          <div className="p2f-uc-extra-head">
            <span className="p2f-uc-extra-title">
              Cultivated ({cultivatedMods.length})
            </span>
          </div>
          <div className="p2f-uc-extra-list">
            {cultivatedMods.map((mod, i) => (
              <div key={i} className="p2f-uc-extra-item">
                {renderPlainWithSkills(mod)}
              </div>
            ))}
          </div>
        </section>
      )}

      {affinityMods.length > 0 && (
        <section className="p2f-uc-extra-box">
          <div className="p2f-uc-extra-head">
            <span className="p2f-uc-extra-title">
              Affinities Mods ({filteredAffinity.length}/{affinityMods.length})
            </span>
            <input
              type="text"
              className="p2f-atlas-input"
              style={{ width: 150, height: 26, fontSize: 11.5 }}
              placeholder={tx(lang, '筛选…', '篩選…', 'Filter…')}
              value={affFilter}
              onChange={(e) => setAffFilter(e.target.value)}
            />
          </div>
          <div className="p2f-uc-extra-list">
            {filteredAffinity.map((mod, i) => (
              <div key={i} className="p2f-uc-extra-item">
                {renderPlainWithSkills(mod)}
              </div>
            ))}
          </div>
        </section>
      )}

      {exclusiveMods.length > 0 && (
        <section className="p2f-uc-extra-box">
          <div className="p2f-uc-extra-head">
            <span className="p2f-uc-extra-title">
              Exclusive Mods ({filteredExclusive.length}/{exclusiveMods.length})
            </span>
            <input
              type="text"
              className="p2f-atlas-input"
              style={{ width: 150, height: 26, fontSize: 11.5 }}
              placeholder={tx(lang, '筛选…', '篩選…', 'Filter…')}
              value={excFilter}
              onChange={(e) => setExcFilter(e.target.value)}
            />
          </div>
          <div className="p2f-uc-extra-list">
            {filteredExclusive.map((mod, i) => (
              <div key={i} className="p2f-uc-extra-item">
                {renderPlainWithSkills(mod)}
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="p2f-uc-extra-box">
        <div className="p2f-uc-extra-head">
          <span className="p2f-uc-extra-title">{t('customTagsHint')}</span>
          {item.url && (
            <a
              href={str(item.url)}
              target="_blank"
              rel="noopener noreferrer"
              className="p2f-atlas-pill clickable"
              style={{ textDecoration: 'none', color: 'var(--poe-affix-blue)' }}
            >
              <span>{t('poe2dbOrigLink')}</span>
              <IconExternal size={11} />
            </a>
          )}
        </div>
        <div className="p2f-tags-row">
          {activeTags.map((tag) => (
            <span key={tag} className="p2f-utag">
              <span>{tag}</span>
              {onSaveTags && (
                <button
                  type="button"
                  className="p2f-utag-remove"
                  aria-label={tx(lang, `移除 ${tag}`, `移除 ${tag}`, `Remove ${tag}`)}
                  onClick={() => handleRemoveTag(tag)}
                >
                  <IconClose size={11} />
                </button>
              )}
            </span>
          ))}
          {onSaveTags && slug && (
            <>
              <input
                type="text"
                list="p2f-unique-tag-datalist"
                className="p2f-atlas-input"
                style={{ width: 150, height: 28, fontSize: 12 }}
                placeholder={t('addTagPh')}
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddTag();
                  }
                }}
              />
              <datalist id="p2f-unique-tag-datalist">
                {allKnownTags.map((tag) => (
                  <option key={tag} value={tag} />
                ))}
              </datalist>
              <button
                type="button"
                className="p2f-atlas-btn"
                style={{ height: 28, fontSize: 11.5 }}
                onClick={handleAddTag}
              >
                {t('addTagBtn')}
              </button>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
