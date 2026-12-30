import type { TreePlan } from '@p2f/types';
import {
  ATTR_META,
  isAttrNode,
  normalizeJewelSizeKey,
  type AttrChoice,
  type ClassOption,
  type JewelRadiusConfig,
  type PassiveNode,
} from '@p2f/ui-canvas';

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decodeBase64Utf8(b64: string): string {
  const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function extractJewelRadii(
  raw: Record<string, unknown> | undefined
): Record<string, JewelRadiusConfig> {
  const out: Record<string, JewelRadiusConfig> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [jid, val] of Object.entries(raw)) {
    if (!val || typeof val !== 'object') continue;
    const obj = val as Record<string, unknown>;
    out[jid] = {
      size: normalizeJewelSizeKey(obj.size),
      color: typeof obj.color === 'string' ? obj.color : '#5AB3AC',
      enabled: obj.enabled !== false && obj.enabled !== 0,
    };
  }
  return out;
}

export function encodePoe210Code(params: {
  planName: string;
  classKey: string;
  ascName: string;
  classOptions: ClassOption[];
  allocatedIds: number[];
  ascAllocatedIds: number[];
  startId: number | null;
  ascStartId: number | null;
  weaponSet1: number[];
  weaponSet2: number[];
  weaponSet3: number[];
  anointId: number | null;
  attrChoices: Record<string, AttrChoice>;
  jewelRadii: Record<string, JewelRadiusConfig>;
}): string {
  const opt = params.classOptions.find((o) => o.key === params.classKey);
  const ascObj = (opt?.ascendancies ?? []).find((a) => a.name === params.ascName);
  const mainIds = params.allocatedIds.filter((id) => id !== params.startId);
  const ascIds = params.ascAllocatedIds.filter((id) => id !== params.ascStartId);
  const jArr: Array<[string, string, string, number]> = [];
  for (const [jid, cfg] of Object.entries(params.jewelRadii)) {
    if (cfg.enabled) {
      jArr.push([jid, cfg.size, cfg.color || '#5AB3AC', 1]);
    }
  }
  const obj: Record<string, unknown> = {
    v: 1,
    name: params.planName || 'New Plan',
    c: (params.classKey || '').toLowerCase(),
    a: ascObj ? ascObj.id ?? ascObj.name : params.ascName || '',
    n: [...mainIds, ...ascIds],
    w1: params.weaponSet1,
    w2: params.weaponSet2,
    r: params.anointId !== null ? [params.anointId] : [],
    at: params.attrChoices,
    j: jArr,
    b: 0,
  };
  if (params.weaponSet3.length > 0) {
    obj.w3 = params.weaponSet3;
  }
  return `POE2_10_${encodeBase64Utf8(JSON.stringify(obj))}`;
}

export function buildShareUrl(code: string): string {
  if (typeof window === 'undefined') return `#build=${code}`;
  return `${window.location.origin}${window.location.pathname}#build=${encodeURIComponent(code)}`;
}

export interface NormalizedImportedTree {
  name?: string;
  classKey: string;
  ascendancyName: string;
  allocated: number[];
  ascAllocated: number[];
  weaponSet1: number[];
  weaponSet2: number[];
  weaponSet3: number[];
  attrChoices: Record<string, AttrChoice>;
  jewelRadii: Record<string, JewelRadiusConfig>;
  anointedId: number | null;
}

function toNumList(val: unknown): number[] {
  if (!Array.isArray(val)) return [];
  return val.map(Number).filter((n) => Number.isFinite(n) && n > 0);
}

export function normalizeImportedTree(
  obj: unknown,
  nodeMap: Record<string, PassiveNode>,
  classOptions: ClassOption[]
): NormalizedImportedTree | null {
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;

  // Already TreePlan format
  if (Array.isArray(rec.allocated)) {
    const alloc = toNumList(rec.allocated);
    const main: number[] = [];
    const asc: number[] = [];
    let ascName = String(rec.ascendancyName ?? '');
    for (const id of alloc) {
      const node = nodeMap[String(id)];
      if (node?.asc) {
        asc.push(id);
        if (!ascName) ascName = node.asc;
      } else {
        main.push(id);
      }
    }
    return {
      name: typeof rec.name === 'string' ? rec.name : undefined,
      classKey: String(rec.className ?? ''),
      ascendancyName: ascName,
      allocated: main,
      ascAllocated: asc,
      weaponSet1: toNumList(rec.weaponSet1),
      weaponSet2: toNumList(rec.weaponSet2),
      weaponSet3: toNumList(rec.weaponSet3),
      attrChoices: (rec.attrChoices && typeof rec.attrChoices === 'object'
        ? rec.attrChoices
        : {}) as Record<string, AttrChoice>,
      jewelRadii: extractJewelRadii(rec.jewels as Record<string, unknown> | undefined),
      anointedId: rec.anointedId !== undefined && rec.anointedId !== null ? Number(rec.anointedId) : null,
    };
  }

  // Upstream P2F JSON format
  if (rec.app === 'poe2-foundry' || Array.isArray(rec.passives)) {
    const cLow = String(rec.class_key ?? rec.class ?? '').toLowerCase();
    const startStr = String(rec.class_start ?? '');
    const opt =
      classOptions.find((o) => o.key.toLowerCase() === cLow) ??
      classOptions.find((o) => String(o.start) === startStr) ??
      classOptions.find((o) => o.name.toLowerCase() === cLow);
    return {
      name: typeof rec.name === 'string' ? rec.name : undefined,
      classKey: opt?.key ?? String(rec.class_key ?? rec.class ?? ''),
      ascendancyName: String(rec.ascendancy ?? ''),
      allocated: toNumList(rec.passives),
      ascAllocated: toNumList(rec.ascendancy_passives),
      weaponSet1: toNumList(rec.weapon_set_1),
      weaponSet2: toNumList(rec.weapon_set_2),
      weaponSet3: toNumList(rec.weapon_set_3),
      attrChoices: (rec.attr_choices && typeof rec.attr_choices === 'object'
        ? rec.attr_choices
        : {}) as Record<string, AttrChoice>,
      jewelRadii: extractJewelRadii(rec.jewel_radii as Record<string, unknown> | undefined),
      anointedId: rec.anoint ? Number(rec.anoint) : null,
    };
  }

  // Compact POE2_10_ format
  if (Array.isArray(rec.n) || rec.c) {
    const cLow = String(rec.c ?? '').toLowerCase();
    const opt = classOptions.find((o) => o.key.toLowerCase() === cLow);
    const ascVal = String(rec.a ?? '');
    let ascName = '';
    if (opt && ascVal) {
      const match = (opt.ascendancies ?? []).find(
        (a) =>
          a.id === ascVal ||
          a.name === ascVal ||
          a.name.toLowerCase().includes(ascVal.toLowerCase())
      );
      if (match) ascName = match.name;
    }
    const main: number[] = [];
    const asc: number[] = [];
    for (const id of toNumList(rec.n)) {
      const node = nodeMap[String(id)];
      if (node?.asc) {
        asc.push(id);
        if (!ascName) ascName = node.asc;
      } else {
        main.push(id);
      }
    }
    const jewelRadii: Record<string, JewelRadiusConfig> = {};
    if (Array.isArray(rec.j)) {
      for (const row of rec.j) {
        if (Array.isArray(row) && row[0] !== undefined) {
          jewelRadii[String(row[0])] = {
            size: normalizeJewelSizeKey(row[1]),
            color: typeof row[2] === 'string' ? row[2] : '#5AB3AC',
            enabled: row[3] !== 0 && row[3] !== false,
          };
        }
      }
    }
    const anointArr = toNumList(rec.r);
    return {
      name: typeof rec.name === 'string' ? rec.name : undefined,
      classKey: opt?.key ?? String(rec.c ?? ''),
      ascendancyName: ascName,
      allocated: main,
      ascAllocated: asc,
      weaponSet1: toNumList(rec.w1),
      weaponSet2: toNumList(rec.w2),
      weaponSet3: toNumList(rec.w3),
      attrChoices: (rec.at && typeof rec.at === 'object'
        ? rec.at
        : {}) as Record<string, AttrChoice>,
      jewelRadii,
      anointedId: anointArr.length > 0 ? anointArr[0] : null,
    };
  }

  return null;
}

export function decodeAnyTreeCode(
  raw: string,
  nodeMap: Record<string, PassiveNode>,
  classOptions: ClassOption[]
): NormalizedImportedTree | null {
  const txt = raw.trim();
  if (!txt) return null;

  if (txt.startsWith('{')) {
    try {
      return normalizeImportedTree(JSON.parse(txt), nodeMap, classOptions);
    } catch {
      return null;
    }
  }

  const m10 = txt.match(/POE2_10_([A-Za-z0-9_\-+/=]+)/);
  if (m10) {
    try {
      return normalizeImportedTree(JSON.parse(decodeBase64Utf8(m10[1])), nodeMap, classOptions);
    } catch {
      return null;
    }
  }

  const mb = txt.match(/#build=([A-Za-z0-9_\-+/=%]+)/);
  if (mb) {
    const inner = decodeURIComponent(mb[1]);
    if (inner.startsWith('POE2_10_')) {
      return decodeAnyTreeCode(inner, nodeMap, classOptions);
    }
    try {
      return normalizeImportedTree(JSON.parse(decodeBase64Utf8(inner)), nodeMap, classOptions);
    } catch {
      return null;
    }
  }

  try {
    return normalizeImportedTree(JSON.parse(decodeBase64Utf8(txt)), nodeMap, classOptions);
  } catch {
    return null;
  }
}

export interface AggregatedStatLine {
  text: string;
  count: number;
}

export function aggregatePassiveStats(params: {
  activeNodeIds: number[];
  nodeMap: Record<string, PassiveNode>;
  attrChoices: Record<string, AttrChoice>;
  lang: 'zh' | 'tw' | 'en';
}): AggregatedStatLine[] {
  const counts = new Map<string, number>();
  let bonusStr = 0;
  let bonusDex = 0;
  let bonusInt = 0;

  for (const id of params.activeNodeIds) {
    const node = params.nodeMap[String(id)];
    if (!node) continue;
    const choice = isAttrNode(node) ? params.attrChoices[String(id)] : undefined;
    if (choice === 'str') {
      bonusStr += 5;
      continue;
    }
    if (choice === 'dex') {
      bonusDex += 5;
      continue;
    }
    if (choice === 'int') {
      bonusInt += 5;
      continue;
    }
    for (const rawStat of node.s ?? []) {
      const line = String(rawStat).trim();
      if (!line) continue;
      counts.set(line, (counts.get(line) ?? 0) + 1);
    }
  }

  const result: AggregatedStatLine[] = [];
  if (bonusStr > 0) {
    const label = params.lang === 'en' ? `+${bonusStr} to ${ATTR_META.str.en}` : `+${bonusStr} ${ATTR_META.str.zh}`;
    result.push({ text: label, count: bonusStr / 5 });
  }
  if (bonusDex > 0) {
    const label = params.lang === 'en' ? `+${bonusDex} to ${ATTR_META.dex.en}` : `+${bonusDex} ${ATTR_META.dex.zh}`;
    result.push({ text: label, count: bonusDex / 5 });
  }
  if (bonusInt > 0) {
    const label = params.lang === 'en' ? `+${bonusInt} to ${ATTR_META.int.en}` : `+${bonusInt} ${ATTR_META.int.zh}`;
    result.push({ text: label, count: bonusInt / 5 });
  }

  for (const [text, count] of counts.entries()) {
    result.push({ text, count });
  }
  return result.sort((a, b) => b.count - a.count || a.text.localeCompare(b.text));
}

export function buildTreePlanRecord(params: {
  id: string;
  name: string;
  classKey: string;
  ascName: string;
  allocatedIds: number[];
  ascAllocatedIds: number[];
  weaponSet1: number[];
  weaponSet2: number[];
  weaponSet3: number[];
  attrChoices: Record<string, AttrChoice>;
  jewelRadii: Record<string, JewelRadiusConfig>;
  anointId: number | null;
}): TreePlan {
  const merged = Array.from(new Set([...params.allocatedIds, ...params.ascAllocatedIds]));
  return {
    id: params.id,
    name: params.name,
    updatedAt: Date.now(),
    className: params.classKey,
    ascendancyName: params.ascName,
    allocated: merged,
    weaponSet1: [...params.weaponSet1],
    weaponSet2: [...params.weaponSet2],
    weaponSet3: [...params.weaponSet3],
    attrChoices: { ...params.attrChoices },
    jewels: { ...params.jewelRadii },
    anointedId: params.anointId,
  };
}
