import type { ChatMessage, ChatStreamEvent, TreePlan } from '@p2f/types';

/**
 * Extended SSE event shape covering both `@p2f/types` `ChatStreamEvent`
 * and raw `p2f_ai::ChatStreamEvent` frames emitted by `apps/server`.
 */
export interface RouteDecisionInfo {
  route: string;
  experts: string[];
  reason: string;
}

export interface ExtendedChatStreamEvent extends ChatStreamEvent {
  // Raw p2f_ai::ChatStreamEvent fields
  decision?: RouteDecisionInfo;
  call_id?: string;
  label?: string;
  tool_count?: number;
  reply?: string;
  skill_refs?: Array<{ slug: string; name: string; category?: string }>;
  passive_path?: Record<string, unknown> | null;
}

export interface TraceToolEntry {
  id: string;
  name: string;
  specialist?: string;
  args?: Record<string, unknown>;
  status: 'running' | 'done' | 'error';
  summary?: string;
  elapsedMs?: number;
}

export interface TraceSpecialistEntry {
  expert: string;
  label: string;
  status: 'running' | 'done' | 'error';
  toolCount: number;
  summary?: string;
  tools: TraceToolEntry[];
  startedAt?: number;
  finishedAt?: number;
}

export interface TreeProposalState {
  kind: 'tree_edit' | 'build_edit';
  payload: Record<string, unknown>;
  updatedTree?: Partial<TreePlan> & Record<string, unknown>;
  diff?: Record<string, unknown>;
  addedNodeIds: number[];
  removedNodeIds: number[];
  applied?: boolean;
}

export interface PassivePathState {
  raw: Record<string, unknown>;
  nodeIds: number[];
  totalPoints?: number;
  summary?: string;
}

export interface ChatStreamState {
  requestId?: string;
  statusMessage: string;
  route?: RouteDecisionInfo;
  tools: TraceToolEntry[];
  specialists: TraceSpecialistEntry[];
  content: string;
  skillRefs: Array<{ slug: string; name: string; category?: string }>;
  treeProposal: TreeProposalState | null;
  passivePath: PassivePathState | null;
  startedAt: number;
  elapsedMs: number;
  done: boolean;
  cancelled: boolean;
  error: string | null;
  totalToolCount: number;
}

export function createInitialStreamState(startedAt = Date.now()): ChatStreamState {
  return {
    statusMessage: '',
    tools: [],
    specialists: [],
    content: '',
    skillRefs: [],
    treeProposal: null,
    passivePath: null,
    startedAt,
    elapsedMs: 0,
    done: false,
    cancelled: false,
    error: null,
    totalToolCount: 0,
  };
}

function summarizeValue(val: unknown): string {
  if (val === undefined || val === null) return '';
  if (typeof val === 'string') return val;
  try {
    const serialized = JSON.stringify(val);
    return serialized.length > 260 ? `${serialized.slice(0, 257)}...` : serialized;
  } catch {
    return String(val);
  }
}

function toNumberArray(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const item of value) {
    const n = typeof item === 'number' ? item : Number(item);
    if (Number.isInteger(n) && n > 0) out.push(n);
  }
  return out;
}

function uniqueNumbers(ids: number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function extractPassiveNodeIds(
  passivePath: Record<string, unknown> | null | undefined
): number[] {
  if (!passivePath || typeof passivePath !== 'object') return [];
  const ids: number[] = [];
  ids.push(...toNumberArray(passivePath.node_ids));
  ids.push(...toNumberArray(passivePath.nodeIds));
  ids.push(...toNumberArray(passivePath.path));
  ids.push(...toNumberArray(passivePath.path_ids));
  ids.push(...toNumberArray(passivePath.nodes));

  if (Array.isArray(passivePath.legs)) {
    for (const leg of passivePath.legs) {
      if (!leg || typeof leg !== 'object') continue;
      const rec = leg as Record<string, unknown>;
      ids.push(...toNumberArray(rec.path));
      ids.push(...toNumberArray(rec.path_ids));
      ids.push(...toNumberArray(rec.node_ids));
      ids.push(...toNumberArray(rec.nodeIds));
    }
  }
  return uniqueNumbers(ids);
}

function normalizePassivePath(
  raw: Record<string, unknown> | null | undefined
): PassivePathState | null {
  if (!raw || typeof raw !== 'object') return null;
  const nodeIds = extractPassiveNodeIds(raw);
  const totalRaw = raw.total_points ?? raw.totalPoints ?? raw.cost ?? raw.points;
  const totalPoints =
    typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : undefined;
  const summary =
    typeof raw.summary === 'string'
      ? raw.summary
      : typeof raw.description === 'string'
        ? raw.description
        : undefined;
  return { raw, nodeIds, totalPoints, summary };
}

function normalizeTreeProposal(
  raw: Record<string, unknown>,
  kind: 'tree_edit' | 'build_edit' = 'tree_edit',
  explicitDiff?: Record<string, unknown>,
  explicitTree?: Record<string, unknown>
): TreeProposalState {
  const nestedTree =
    explicitTree ??
    (raw.updated_tree && typeof raw.updated_tree === 'object'
      ? (raw.updated_tree as Record<string, unknown>)
      : raw.updatedTree && typeof raw.updatedTree === 'object'
        ? (raw.updatedTree as Record<string, unknown>)
        : raw.tree && typeof raw.tree === 'object'
          ? (raw.tree as Record<string, unknown>)
          : undefined);

  const nestedDiff =
    explicitDiff ??
    (raw.diff && typeof raw.diff === 'object'
      ? (raw.diff as Record<string, unknown>)
      : undefined);

  const addedFromDiff = [
    ...toNumberArray(nestedDiff?.added),
    ...toNumberArray(nestedDiff?.added_passives),
    ...toNumberArray(nestedDiff?.addedPassives),
    ...toNumberArray(raw.added),
  ];
  const removedFromDiff = [
    ...toNumberArray(nestedDiff?.removed),
    ...toNumberArray(nestedDiff?.removed_passives),
    ...toNumberArray(nestedDiff?.removedPassives),
    ...toNumberArray(raw.removed),
  ];

  return {
    kind,
    payload: raw,
    updatedTree: nestedTree,
    diff: nestedDiff,
    addedNodeIds: uniqueNumbers(addedFromDiff),
    removedNodeIds: uniqueNumbers(removedFromDiff),
    applied: false,
  };
}

function upsertTool(
  tools: TraceToolEntry[],
  entry: TraceToolEntry
): TraceToolEntry[] {
  const idx = tools.findIndex((t) => t.id === entry.id);
  if (idx === -1) return [...tools, entry];
  const next = [...tools];
  next[idx] = { ...next[idx], ...entry };
  return next;
}

function upsertSpecialist(
  specialists: TraceSpecialistEntry[],
  expert: string,
  patch: Partial<TraceSpecialistEntry>,
  toolUpdate?: TraceToolEntry
): TraceSpecialistEntry[] {
  const idx = specialists.findIndex((s) => s.expert === expert);
  if (idx === -1) {
    const tools = toolUpdate ? [toolUpdate] : [];
    return [
      ...specialists,
      {
        expert,
        label: patch.label ?? expert,
        status: patch.status ?? 'running',
        toolCount: patch.toolCount ?? tools.length,
        summary: patch.summary,
        tools,
        startedAt: patch.startedAt,
        finishedAt: patch.finishedAt,
      },
    ];
  }
  const existing = specialists[idx];
  const tools = toolUpdate ? upsertTool(existing.tools, toolUpdate) : existing.tools;
  const next = [...specialists];
  next[idx] = {
    ...existing,
    ...patch,
    tools,
    toolCount: patch.toolCount ?? tools.length,
  };
  return next;
}

/**
 * Pure reducer handling all `ChatStreamEvent` and `p2f_ai` SSE frame variants.
 */
export function reduceStreamEvent(
  state: ChatStreamState,
  event: ExtendedChatStreamEvent,
  nowMs = Date.now()
): ChatStreamState {
  const baseElapsed = Math.max(state.elapsedMs, Math.max(0, nowMs - state.startedAt));
  const requestId = event.requestId ?? state.requestId;

  switch (event.type) {
    case 'meta': {
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        statusMessage: event.message ?? state.statusMessage,
      };
    }

    case 'status': {
      const msg = event.message ?? event.text ?? '';
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        statusMessage: msg,
      };
    }

    case 'route': {
      const decision: RouteDecisionInfo = event.decision ?? {
        route: 'multi_expert',
        experts: event.specialists ?? [],
        reason: event.reason ?? '',
      };
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        route: decision,
        statusMessage: event.message ?? state.statusMessage,
      };
    }

    case 'specialist_start': {
      const expert = event.expert ?? event.specialist ?? 'specialist';
      const label = event.label ?? expert;
      const specialists = upsertSpecialist(state.specialists, expert, {
        label,
        status: 'running',
        startedAt: nowMs,
      });
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        specialists,
        statusMessage: label,
      };
    }

    case 'specialist_done': {
      const expert = event.expert ?? event.specialist ?? 'specialist';
      const label = event.label ?? expert;
      const specialists = upsertSpecialist(state.specialists, expert, {
        label,
        status: event.ok === false ? 'error' : 'done',
        toolCount: event.tool_count,
        summary: event.summary ?? event.text,
        finishedAt: nowMs,
      });
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        specialists,
      };
    }

    case 'tool_call': {
      const toolName = event.name ?? event.tool ?? 'tool';
      const callId = event.call_id ?? event.step?.id ?? `call_${state.tools.length + 1}_${toolName}`;
      const specialist = event.specialist ?? event.expert;
      const entry: TraceToolEntry = {
        id: callId,
        name: toolName,
        specialist,
        args: event.args,
        status: 'running',
      };
      const tools = upsertTool(state.tools, entry);
      const specialists = specialist
        ? upsertSpecialist(state.specialists, specialist, { status: 'running' }, entry)
        : state.specialists;
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        tools,
        specialists,
        totalToolCount: tools.length,
        statusMessage: toolName,
      };
    }

    case 'tool_result': {
      const toolName = event.name ?? event.tool ?? 'tool';
      const callId =
        event.call_id ??
        event.step?.id ??
        findLastRunningToolId(state.tools, toolName, event.specialist ?? event.expert) ??
        `call_${state.tools.length + 1}_${toolName}`;
      const specialist = event.specialist ?? event.expert;
      const summaryText = summarizeValue(event.summary);
      const entry: TraceToolEntry = {
        id: callId,
        name: toolName,
        specialist,
        status: event.ok === false ? 'error' : 'done',
        summary: summaryText,
        elapsedMs: event.elapsed_ms,
      };
      const tools = upsertTool(state.tools, entry);
      const specialists = specialist
        ? upsertSpecialist(state.specialists, specialist, {}, entry)
        : state.specialists;
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        tools,
        specialists,
        totalToolCount: tools.length,
      };
    }

    case 'step_start': {
      if (!event.step) return { ...state, requestId, elapsedMs: baseElapsed };
      const specialist = event.specialist ?? event.expert;
      const entry: TraceToolEntry = {
        id: event.step.id,
        name: event.step.tool || event.step.label,
        specialist,
        status: 'running',
        summary: event.step.summary,
      };
      const tools = upsertTool(state.tools, entry);
      const specialists = specialist
        ? upsertSpecialist(state.specialists, specialist, { status: 'running' }, entry)
        : state.specialists;
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        tools,
        specialists,
        totalToolCount: tools.length,
        statusMessage: event.step.label || event.step.tool,
      };
    }

    case 'step_end': {
      if (!event.step) return { ...state, requestId, elapsedMs: baseElapsed };
      const specialist = event.specialist ?? event.expert;
      const entry: TraceToolEntry = {
        id: event.step.id,
        name: event.step.tool || event.step.label,
        specialist,
        status: event.ok === false ? 'error' : 'done',
        summary: event.step.summary ?? summarizeValue(event.summary),
        elapsedMs: event.elapsed_ms,
      };
      const tools = upsertTool(state.tools, entry);
      const specialists = specialist
        ? upsertSpecialist(state.specialists, specialist, {}, entry)
        : state.specialists;
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        tools,
        specialists,
        totalToolCount: tools.length,
      };
    }

    case 'token':
    case 'delta': {
      const chunk = event.delta ?? event.text ?? '';
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        content: state.content + chunk,
      };
    }

    case 'tree_proposal': {
      const payload =
        event.proposal && typeof event.proposal === 'object'
          ? ('payload' in event.proposal &&
            event.proposal.payload &&
            typeof event.proposal.payload === 'object'
              ? (event.proposal.payload as Record<string, unknown>)
              : (event.proposal as Record<string, unknown>))
          : {
              updated_tree: event.updated_tree,
              diff: event.diff,
            };
      const treeProposal = normalizeTreeProposal(
        payload,
        'tree_edit',
        event.diff,
        event.updated_tree
      );
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        treeProposal,
      };
    }

    case 'proposal': {
      if (!event.proposal) return { ...state, requestId, elapsedMs: baseElapsed };
      const treeProposal = normalizeTreeProposal(
        event.proposal.payload,
        event.proposal.kind,
        event.diff,
        event.updated_tree
      );
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        treeProposal,
      };
    }

    case 'done': {
      const finalContent =
        typeof event.reply === 'string' && event.reply.length > 0
          ? event.reply
          : state.content;
      const skillRefs =
        Array.isArray(event.skill_refs) && event.skill_refs.length > 0
          ? event.skill_refs
          : state.skillRefs;
      const passivePath = event.passive_path
        ? normalizePassivePath(event.passive_path)
        : state.passivePath;
      const finalElapsed =
        typeof event.elapsed_ms === 'number' ? event.elapsed_ms : baseElapsed;
      return {
        ...state,
        requestId,
        content: finalContent,
        skillRefs,
        passivePath,
        elapsedMs: finalElapsed,
        totalToolCount:
          typeof event.tool_count === 'number'
            ? Math.max(event.tool_count, state.tools.length)
            : state.tools.length,
        done: true,
        statusMessage: '',
      };
    }

    case 'error': {
      const errMsg = event.message ?? event.error ?? 'Unknown error';
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        error: errMsg,
        done: true,
        statusMessage: '',
      };
    }

    case 'cancelled': {
      return {
        ...state,
        requestId,
        elapsedMs: baseElapsed,
        cancelled: true,
        done: true,
        statusMessage: '',
      };
    }

    default:
      return { ...state, requestId, elapsedMs: baseElapsed };
  }
}

function findLastRunningToolId(
  tools: TraceToolEntry[],
  name: string,
  specialist?: string
): string | null {
  for (let i = tools.length - 1; i >= 0; i--) {
    const t = tools[i];
    if (t.status === 'running' && t.name === name) {
      if (!specialist || t.specialist === specialist) return t.id;
    }
  }
  return null;
}

export function streamStateToSteps(
  state: ChatStreamState
): NonNullable<ChatMessage['steps']> {
  return state.tools.map((t) => ({
    id: t.id,
    tool: t.name,
    label: t.specialist ? `${t.specialist}: ${t.name}` : t.name,
    status: t.status,
    summary: t.summary,
  }));
}

export interface PersistedMessageTrace {
  route?: RouteDecisionInfo;
  tools: TraceToolEntry[];
  specialists: TraceSpecialistEntry[];
  treeProposal?: TreeProposalState | null;
  passivePath?: PassivePathState | null;
  skillRefs?: Array<{ slug: string; name: string; category?: string }>;
  elapsedMs: number;
  error?: string | null;
  cancelled?: boolean;
  totalToolCount: number;
}

export function streamStateToTrace(state: ChatStreamState): PersistedMessageTrace {
  return {
    route: state.route,
    tools: state.tools,
    specialists: state.specialists,
    treeProposal: state.treeProposal,
    passivePath: state.passivePath,
    skillRefs: state.skillRefs,
    elapsedMs: state.elapsedMs,
    error: state.error,
    cancelled: state.cancelled,
    totalToolCount: state.totalToolCount,
  };
}
