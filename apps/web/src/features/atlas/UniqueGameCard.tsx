import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { str, strArr, tx } from './helpers.js';
import './unique-card.css';

type CardToken = [kind: string, text: string, slug?: string];
type CardRow = [kind: string, parts: CardToken[]];

export interface UniqueCardData {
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

function renderGrantedSkillSpan(
  skill: GrantedSkillRef,
  label: string,
  detail: boolean,
  assetUrl: (key: string) => string,
  onOpenSkill?: (slug: string) => void,
  key?: string | number
): ReactNode {
  const slug = str(skill.slug);
  const iconSrc = skill.icon_web_path ? assetUrl(str(skill.icon_web_path)) : '';
  return (
    <Fragment key={key}>
      {iconSrc && <img className="poe-skill-icon" src={iconSrc} alt="" />}
      <span
        className="skill-hover"
        {...(detail ? { 'data-skill-slug': slug } : { 'data-preview-skill': slug })}
        onClick={detail && onOpenSkill ? () => onOpenSkill(slug) : undefined}
      >
        {label}
      </span>
    </Fragment>
  );
}

function renderPlainWithSkills(
  text: string,
  grantedSkills: GrantedSkillRef[],
  detail: boolean,
  assetUrl: (key: string) => string,
  onOpenSkill?: (slug: string) => void
): ReactNode {
  if (!grantedSkills.length) return text;
  const grantMatch = text.match(
    /^(\s*(?:Grants? Skill|获得技能|獲得技能)\s*[:：]\s*(?:(?:Level|等级|等級)\s*\d+\s*)?)(.+?)(\s*)$/i
  );
  if (grantMatch) {
    const [, prefix, name, suffix] = grantMatch;
    const refs = grantedSkills.filter((sk) => sk.slug && sk.name === name);
    if (refs.length === 1 || (refs.length > 1 && refs.every((r) => r.slug === refs[0].slug))) {
      return (
        <>
          {prefix}
          {renderGrantedSkillSpan(refs[0], name, detail, assetUrl, onOpenSkill, 'grant')}
          {suffix}
        </>
      );
    }
    return text;
  }

  const valid = grantedSkills.filter((sk) => sk.name && sk.slug);
  if (!valid.length) return text;
  const names = Array.from(new Set(valid.map((sk) => str(sk.name)))).sort(
    (a, b) => b.length - a.length
  );
  if (!names.length) return text;
  const pattern = new RegExp(
    `(?<![A-Za-z])(?:${names.map(escapeRegExp).join('|')})(?![A-Za-z])`,
    'g'
  );
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0;
    const word = match[0];
    const sk = valid.find((s) => s.name === word);
    if (!sk) continue;
    if (idx > cursor) parts.push(text.slice(cursor, idx));
    parts.push(renderGrantedSkillSpan(sk, word, detail, assetUrl, onOpenSkill, `${idx}-${sk.slug}`));
    cursor = idx + word.length;
  }
  if (!parts.length) return text;
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

export interface UniqueCardMarkupProps {
  item: UniqueItemRecord;
  detail?: boolean;
  onOpenSkill?: (slug: string) => void;
}

export function UniqueCardMarkup({
  item,
  detail = false,
  onOpenSkill,
}: UniqueCardMarkupProps) {
  const { t } = useI18n();
  const { transport } = usePlatform();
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

  const imgSrc = item.image_web_path ? transport.assetUrl(str(item.image_web_path)) : '';

  function renderToken(token: CardToken, idx: number): ReactNode {
    const [kind, text, tokSlug] = token;
    if (!kind) return text;
    if (kind === 'br') return <br key={idx} />;
    if (kind === 'plain') {
      return (
        <Fragment key={idx}>
          {renderPlainWithSkills(text, grantedSkills, detail, transport.assetUrl, onOpenSkill)}
        </Fragment>
      );
    }
    if (kind === 'skill') {
      const matched = grantedSkills.find((s) => s.slug === tokSlug);
      const skillRef: GrantedSkillRef = matched ?? { slug: tokSlug, name: text };
      return renderGrantedSkillSpan(
        skillRef,
        text,
        detail,
        transport.assetUrl,
        onOpenSkill,
        idx
      );
    }
    if (kind === 'KeywordPopups') {
      return (
        <span key={idx} className="kw-hover" data-kw={text}>
          {text}
        </span>
      );
    }
    if (kind === 'mod-value') {
      const pieces = text.split('—');
      return (
        <span key={idx} className="uc-mod-value">
          {pieces.map((p, pi) => (
            <Fragment key={pi}>
              {pi > 0 && <span className="uc-dash">—</span>}
              {p}
            </Fragment>
          ))}
        </span>
      );
    }
    return (
      <span key={idx} className={`uc-${kind}`}>
        {text}
      </span>
    );
  }

  return (
    <div className="unique-card">
      <div className="uc-panel">
        <div className={detail ? 'uc-title' : 'uc-title tt-u-hdr'}>
          {card.title.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
        <div className="uc-content">
          {card.rows.map(([kind, parts], ri) => (
            <div key={ri} className={`uc-${kind}`}>
              {Array.isArray(parts) ? parts.map((tok, ti) => renderToken(tok, ti)) : null}
            </div>
          ))}
        </div>
      </div>
      {imgSrc && <img className="uc-art" src={imgSrc} alt={str(item.name)} />}
    </div>
  );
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

  const [affFilter, setAffFilter] = useState('');
  const [excFilter, setExcFilter] = useState('');
  const [tagDraft, setTagDraft] = useState('');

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
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, width: '100%' }}>
      <UniqueCardMarkup item={item} detail onOpenSkill={onOpenSkill} />

      {cultivatedMods.length > 0 && (
        <div className="poe-cult-box">
          <div className="poe-cult-title">Cultivated</div>
          {cultivatedMods.map((mod, i) => (
            <div key={i} className="poe-cult-mod">
              {renderPlainWithSkills(mod, grantedSkills, true, transport.assetUrl, onOpenSkill)}
            </div>
          ))}
        </div>
      )}

      {affinityMods.length > 0 && (
        <div className="poe-cult-box">
          <div
            className="poe-cult-title"
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
          >
            <span>Affinities Mods ({affinityMods.length})</span>
            <input
              type="text"
              placeholder="Filter…"
              value={affFilter}
              onChange={(e) => setAffFilter(e.target.value)}
              style={{
                width: 150,
                padding: '2px 6px',
                fontSize: 11,
                background: 'var(--bg-obsidian)',
                color: 'var(--ink-primary)',
                border: '1px solid var(--border-slate)',
                borderRadius: 4,
              }}
            />
          </div>
          <div style={{ maxHeight: 360, overflowY: 'auto', marginTop: 6, textAlign: 'left' }}>
            {filteredAffinity.map((mod, i) => (
              <div
                key={i}
                className="poe-cult-mod poe-aff-mod"
                style={{
                  padding: '4px 0',
                  borderBottom: '1px solid rgba(255,255,255,.06)',
                  fontSize: 12,
                  lineHeight: 1.45,
                }}
              >
                {renderPlainWithSkills(mod, grantedSkills, true, transport.assetUrl, onOpenSkill)}
              </div>
            ))}
          </div>
        </div>
      )}

      {exclusiveMods.length > 0 && (
        <div className="poe-cult-box">
          <div
            className="poe-cult-title"
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
          >
            <span>Exclusive Mods ({exclusiveMods.length})</span>
            <input
              type="text"
              placeholder="Filter…"
              value={excFilter}
              onChange={(e) => setExcFilter(e.target.value)}
              style={{
                width: 150,
                padding: '2px 6px',
                fontSize: 11,
                background: 'var(--bg-obsidian)',
                color: 'var(--ink-primary)',
                border: '1px solid var(--border-slate)',
                borderRadius: 4,
              }}
            />
          </div>
          <div style={{ maxHeight: 360, overflowY: 'auto', marginTop: 6, textAlign: 'left' }}>
            {filteredExclusive.map((mod, i) => (
              <div
                key={i}
                className="poe-cult-mod poe-exc-mod"
                style={{
                  padding: '4px 0',
                  borderBottom: '1px solid rgba(255,255,255,.06)',
                  fontSize: 12,
                  lineHeight: 1.45,
                }}
              >
                {renderPlainWithSkills(mod, grantedSkills, true, transport.assetUrl, onOpenSkill)}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="detail-tags-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 12, color: 'var(--gold, var(--accent-bronze))' }}>
            {t('customTagsHint')}
          </strong>
          {item.url && (
            <a
              href={str(item.url)}
              target="_blank"
              rel="noopener noreferrer"
              style={{ fontSize: 12, color: '#70c8ff', textDecoration: 'none' }}
            >
              {t('poe2dbOrigLink')}
            </a>
          )}
        </div>
        <div className="unique-tags-row" id="detail-tags-row">
          {activeTags.map((tag) => (
            <span key={tag} className="utag">
              {tag}
              {onSaveTags && (
                <button
                  type="button"
                  aria-label={tx(lang, `移除 ${tag}`, `移除 ${tag}`, `Remove ${tag}`)}
                  onClick={() => handleRemoveTag(tag)}
                >
                  ×
                </button>
              )}
            </span>
          ))}
          {onSaveTags && slug && (
            <>
              <input
                type="text"
                list="p2f-unique-tag-datalist"
                className="utag-input p2f-atlas-input"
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
                style={{ padding: '3px 9px', borderRadius: 99, height: 'auto' }}
                onClick={handleAddTag}
              >
                {t('addTagBtn')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
