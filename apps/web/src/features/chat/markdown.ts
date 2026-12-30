import type { Lang, SlugMap } from '@p2f/types';

export type EntityKind = 'unique' | 'skill' | 'passive' | 'base' | 'ascendancy';

export interface EntityIndexEntry {
  kind: EntityKind;
  id: string;
  name: string;
  label: string;
}

export interface MatchedEntity {
  kind: EntityKind;
  id: string;
  text: string;
  label: string;
}

export type TextOrEntitySegment =
  | { type: 'text'; text: string }
  | { type: 'entity'; match: MatchedEntity };

export interface EntityMatcher {
  entries: EntityIndexEntry[];
  /** Unique entries sorted longest-first for greedy non-overlapping matching. */
  firstCharMap: Map<string, EntityIndexEntry[]>;
}

const ENTITY_STOPWORDS = new Set([
  'life',
  'mana',
  'fire',
  'cold',
  'lightning',
  'chaos',
  'physical',
  'attack',
  'spell',
  'speed',
  'power',
  'skill',
  'skills',
  'support',
  'damage',
  'armour',
  'evasion',
  'shield',
  'energy',
  'block',
  'dodge',
  'charge',
  'charges',
  'aura',
  'curse',
  'ring',
  'belt',
  'boots',
  'gloves',
  'helmet',
  'bow',
  'wand',
  'staff',
  'mace',
  'spear',
  'quiver',
  'flask',
  'charm',
  'jewel',
  '生命',
  '魔力',
  '火焰',
  '冰霜',
  '闪电',
  '閃電',
  '混沌',
  '物理',
  '攻击',
  '攻擊',
  '法术',
  '法術',
  '速度',
  '技能',
  '辅助',
  '輔助',
  '伤害',
  '傷害',
  '护甲',
  '護甲',
  '闪避',
  '閃避',
  '戒指',
  '腰带',
  '腰帶',
  '鞋子',
  '手套',
  '头盔',
  '頭盔',
  '珠宝',
  '珠寶',
]);

function isAsciiLetter(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 127) return false;
  }
  return true;
}

function minNameLength(name: string): number {
  return isPureAscii(name) ? 4 : 2;
}

/**
 * Build a longest-first, non-overlapping entity matcher from `SlugMap`
 * plus optional extra skill references surfaced by tool calls.
 */
export function buildEntityMatcher(
  slugMap: SlugMap | null | undefined,
  lang: Lang,
  extraSkills?: Array<{ slug: string; name: string }>
): EntityMatcher {
  const entries: EntityIndexEntry[] = [];
  const seenKey = new Set<string>();

  const pushEntry = (kind: EntityKind, id: string, rawName: string | undefined, label?: string) => {
    const name = (rawName ?? '').trim();
    if (!name || name.length < minNameLength(name)) return;
    if (ENTITY_STOPWORDS.has(name.toLowerCase())) return;
    const dedupKey = `${name.toLowerCase()}`;
    if (seenKey.has(dedupKey)) return;
    seenKey.add(dedupKey);
    entries.push({ kind, id, name, label: label ?? name });
  };

  const ingestBucket = (
    kind: EntityKind,
    bucket: Record<string, Partial<Record<Lang, string>>> | undefined
  ) => {
    if (!bucket) return;
    for (const [id, names] of Object.entries(bucket)) {
      const preferred = names[lang] ?? names.en ?? names.zh ?? names.tw;
      // Add preferred locale first so label matches active language.
      pushEntry(kind, id, preferred, preferred);
      for (const loc of ['zh', 'tw', 'en'] as const) {
        const alt = names[loc];
        if (alt && alt !== preferred) {
          pushEntry(kind, id, alt, preferred ?? alt);
        }
      }
    }
  };

  if (Array.isArray(extraSkills)) {
    for (const sk of extraSkills) {
      pushEntry('skill', sk.slug, sk.name, sk.name);
    }
  }

  if (slugMap) {
    // Priority order on identical names: unique > skill > passive > ascendancy > base
    ingestBucket('unique', slugMap.uniques);
    ingestBucket('skill', slugMap.skills);
    ingestBucket('passive', slugMap.passives);
    ingestBucket('ascendancy', slugMap.ascendancies);
    ingestBucket('base', slugMap.bases);
  }

  // Sort longest first so compound names win over substrings.
  entries.sort((a, b) => b.name.length - a.name.length);

  const firstCharMap = new Map<string, EntityIndexEntry[]>();
  for (const entry of entries) {
    const key = entry.name[0];
    const bucket = firstCharMap.get(key);
    if (bucket) {
      bucket.push(entry);
    } else {
      firstCharMap.set(key, [entry]);
    }
  }

  return { entries, firstCharMap };
}

/**
 * Split a plain text run into alternating text and matched PoE2 entity segments.
 * Guaranteed non-overlapping, word-boundary safe for ASCII names.
 */
export function splitTextWithEntities(
  text: string,
  matcher: EntityMatcher | null | undefined
): TextOrEntitySegment[] {
  if (!text || !matcher || matcher.firstCharMap.size === 0) {
    return text ? [{ type: 'text', text }] : [];
  }

  const segments: TextOrEntitySegment[] = [];
  let cursor = 0;
  let plainStart = 0;

  while (cursor < text.length) {
    const candidates = matcher.firstCharMap.get(text[cursor]);
    let matched: EntityIndexEntry | null = null;

    if (candidates) {
      for (const entry of candidates) {
        const len = entry.name.length;
        if (cursor + len > text.length) continue;
        if (!text.startsWith(entry.name, cursor)) continue;

        const firstCh = entry.name[0];
        const lastCh = entry.name[len - 1];
        if (isAsciiLetter(firstCh) && isAsciiLetter(text[cursor - 1])) continue;
        if (isAsciiLetter(lastCh) && isAsciiLetter(text[cursor + len])) continue;

        matched = entry;
        break;
      }
    }

    if (matched) {
      if (cursor > plainStart) {
        segments.push({ type: 'text', text: text.slice(plainStart, cursor) });
      }
      segments.push({
        type: 'entity',
        match: {
          kind: matched.kind,
          id: matched.id,
          text: matched.name,
          label: matched.label,
        },
      });
      cursor += matched.name.length;
      plainStart = cursor;
    } else {
      cursor += 1;
    }
  }

  if (plainStart < text.length) {
    segments.push({ type: 'text', text: text.slice(plainStart) });
  }

  return segments;
}

export interface MentionedEntityGroups {
  uniques: MatchedEntity[];
  skills: MatchedEntity[];
  passives: MatchedEntity[];
  bases: MatchedEntity[];
}

export function extractMentionedEntities(
  markdown: string,
  matcher: EntityMatcher | null | undefined
): MentionedEntityGroups {
  const groups: MentionedEntityGroups = {
    uniques: [],
    skills: [],
    passives: [],
    bases: [],
  };
  if (!markdown || !matcher || matcher.firstCharMap.size === 0) return groups;

  const plain = markdown.replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]*)`/g, '$1');
  const seen = new Set<string>();
  for (const seg of splitTextWithEntities(plain, matcher)) {
    if (seg.type !== 'entity') continue;
    const { match } = seg;
    const key = `${match.kind}:${match.id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (match.kind === 'unique') groups.uniques.push(match);
    else if (match.kind === 'skill') groups.skills.push(match);
    else if (match.kind === 'passive' || match.kind === 'ascendancy') groups.passives.push(match);
    else if (match.kind === 'base') groups.bases.push(match);
  }
  return groups;
}

/* ==================== Safe Markdown AST Parser ==================== */

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: InlineToken[] }
  | { type: 'em'; children: InlineToken[] }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string }
  | { type: 'image'; alt: string; src: string };

export type TableAlign = 'left' | 'center' | 'right' | null;

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; children: InlineToken[] }
  | { type: 'paragraph'; children: InlineToken[] }
  | { type: 'code'; lang: string; value: string }
  | { type: 'blockquote'; blocks: MarkdownBlock[] }
  | { type: 'hr' }
  | { type: 'list'; ordered: boolean; items: InlineToken[][] }
  | {
      type: 'table';
      headers: InlineToken[][];
      aligns: TableAlign[];
      rows: InlineToken[][][];
    };

export function sanitizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (
    /^\/(?:pack-assets|unique-images|skill-icons|base-images|crafting-images|emotion-images|liquid-emotions|ascendancy-images|passive-assets)\//.test(
      trimmed
    )
  ) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function sanitizeImageSrc(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (
    /^\/(?:pack-assets|unique-images|skill-icons|base-images|crafting-images|emotion-images|liquid-emotions|ascendancy-images|passive-assets)\//.test(
      trimmed
    )
  ) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

const INLINE_PATTERN_SOURCE =
  '(`[^`\\n]+`)|(!\\[([^\\]]*)\\]\\(([^)\\s]+)\\))|(\\[([^\\]]+)\\]\\(([^)\\s]+)\\))|(\\*\\*([^*]+)\\*\\*)|(__([^_]+)__)|(\\*([^*\\n]+)\\*)|(_([^_\\n]+)_)';

export function parseInline(input: string): InlineToken[] {
  if (!input) return [];
  const pattern = new RegExp(INLINE_PATTERN_SOURCE, 'g');
  const tokens: InlineToken[] = [];
  let lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', text: input.slice(lastIndex, match.index) });
    }

    if (match[1]) {
      tokens.push({ type: 'code', text: match[1].slice(1, -1) });
    } else if (match[2]) {
      const alt = match[3] ?? '';
      const safeSrc = sanitizeImageSrc(match[4] ?? '');
      if (safeSrc) {
        tokens.push({ type: 'image', alt, src: safeSrc });
      } else {
        tokens.push({ type: 'text', text: alt || match[2] });
      }
    } else if (match[5]) {
      const label = match[6] ?? '';
      const safeHref = sanitizeUrl(match[7] ?? '');
      if (safeHref) {
        tokens.push({ type: 'link', text: label, href: safeHref });
      } else {
        tokens.push({ type: 'text', text: label });
      }
    } else if (match[8] || match[10]) {
      const inner = match[9] ?? match[11] ?? '';
      tokens.push({ type: 'strong', children: parseInline(inner) });
    } else if (match[12] || match[14]) {
      const inner = match[13] ?? match[15] ?? '';
      tokens.push({ type: 'em', children: parseInline(inner) });
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < input.length) {
    tokens.push({ type: 'text', text: input.slice(lastIndex) });
  }
  return tokens;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableDelimiterLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseTableAligns(line: string): TableAlign[] {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

function looksLikeTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.includes('|') && (trimmed.startsWith('|') || trimmed.endsWith('|') || /\s\|\s/.test(trimmed));
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = /^```([^\s`]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, value: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading (h1..h4)
    const headingMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, children: parseInline(headingMatch[2].trim()) });
      i += 1;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', blocks: parseMarkdown(quoteLines.join('\n')) });
      continue;
    }

    // GFM Table
    if (
      looksLikeTableRow(line) &&
      i + 1 < lines.length &&
      isTableDelimiterLine(lines[i + 1])
    ) {
      const headerCells = splitTableRow(line).map(parseInline);
      const aligns = parseTableAligns(lines[i + 1]);
      i += 2;
      const rows: InlineToken[][][] = [];
      while (i < lines.length && looksLikeTableRow(lines[i]) && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]).map(parseInline));
        i += 1;
      }
      blocks.push({ type: 'table', headers: headerCells, aligns, rows });
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: InlineToken[][] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(parseInline(lines[i].replace(/^\s*[-*+]\s+/, '')));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: InlineToken[][] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(parseInline(lines[i].replace(/^\s*\d+[.)]\s+/, '')));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // Paragraph (consume consecutive non-block lines)
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        /^```/.test(nextTrim) ||
        /^#{1,4}\s+/.test(nextTrim) ||
        /^>\s?/.test(nextTrim) ||
        /^(?:---+|\*\*\*+|___+)$/.test(nextTrim) ||
        /^\s*[-*+]\s+/.test(next) ||
        /^\s*\d+[.)]\s+/.test(next) ||
        (looksLikeTableRow(next) &&
          i + 1 < lines.length &&
          isTableDelimiterLine(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ type: 'paragraph', children: parseInline(paraLines.join('\n')) });
  }

  return blocks;
}
