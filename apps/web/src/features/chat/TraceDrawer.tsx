import { useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import type {
  RouteDecisionInfo,
  TraceSpecialistEntry,
  TraceToolEntry,
} from './streamReducer.js';
import { IconChevronDown } from './chatIcons.js';

export interface TraceDrawerProps {
  route?: RouteDecisionInfo;
  tools: TraceToolEntry[];
  specialists: TraceSpecialistEntry[];
  elapsedMs: number;
  totalToolCount: number;
  isStreaming?: boolean;
  statusMessage?: string;
  defaultOpen?: boolean;
}

function formatSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

function safeJson(val: unknown): string {
  if (val === undefined || val === null) return '';
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function ToolRow({ tool }: { tool: TraceToolEntry }) {
  return (
    <div className="p2f-tool-item">
      <div className={`p2f-tool-item-head${tool.status === 'error' ? ' error' : ''}`}>
        <span>{tool.name}</span>
        <span className="mono-num">
          {tool.status === 'running'
            ? '...'
            : tool.elapsedMs != null
              ? `${tool.elapsedMs}ms`
              : tool.status}
        </span>
      </div>
      {tool.args && Object.keys(tool.args).length > 0 && (
        <div className="p2f-tool-args">{safeJson(tool.args)}</div>
      )}
      {tool.summary && <div className="p2f-tool-result">{tool.summary}</div>}
    </div>
  );
}

function SpecialistCard({ specialist }: { specialist: TraceSpecialistEntry }) {
  const [open, setOpen] = useState(specialist.status === 'running');
  const dotClass =
    specialist.status === 'error'
      ? 'p2f-chat-dot error'
      : specialist.status === 'done'
        ? 'p2f-chat-dot done'
        : 'p2f-chat-dot';

  return (
    <div className="p2f-spec-card">
      <button
        type="button"
        className="p2f-spec-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="p2f-spec-head-left">
          <span className={dotClass} />
          <span className="p2f-spec-name">{specialist.label || specialist.expert}</span>
        </span>
        <span className="mono-num" style={{ fontSize: 11, color: 'var(--ink-graphite)' }}>
          {specialist.toolCount}
        </span>
      </button>
      {open && (
        <div className="p2f-spec-body">
          {specialist.tools.map((tool) => (
            <ToolRow key={tool.id} tool={tool} />
          ))}
          {specialist.summary && (
            <div className="p2f-spec-summary">{specialist.summary}</div>
          )}
        </div>
      )}
    </div>
  );
}

export function TraceDrawer({
  route,
  tools,
  specialists,
  elapsedMs,
  totalToolCount,
  isStreaming = false,
  statusMessage,
  defaultOpen = false,
}: TraceDrawerProps) {
  const { lang } = useI18n();
  const [open, setOpen] = useState(defaultOpen || isStreaming);

  const hasContent =
    isStreaming ||
    Boolean(route) ||
    tools.length > 0 ||
    specialists.length > 0 ||
    Boolean(statusMessage);
  if (!hasContent) return null;

  const toolCount = Math.max(totalToolCount, tools.length);
  const label = isStreaming
    ? statusMessage ||
      (lang === 'en'
        ? 'Querying local PoE2 database...'
        : lang === 'tw'
          ? '正在思考並檢索本地資料庫...'
          : '正在思考并检索本地数据库...')
    : specialists.length > 0
      ? lang === 'en'
        ? `Multi-Specialist (${specialists.length}) · ${toolCount} tool calls`
        : lang === 'tw'
          ? `多專家協作（${specialists.length}）· ${toolCount} 次查庫`
          : `多专家协作（${specialists.length}）· ${toolCount} 次查库`
      : lang === 'en'
        ? `${toolCount} local DB tool calls`
        : lang === 'tw'
          ? `已呼叫 ${toolCount} 次本地資料庫工具`
          : `已调用 ${toolCount} 次本地数据库工具`;

  const ungroupedTools =
    specialists.length > 0
      ? tools.filter((t) => !t.specialist)
      : tools;

  return (
    <div className="p2f-trace">
      <button
        type="button"
        className="p2f-trace-summary"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="p2f-trace-summary-left">
          <span className={`p2f-chat-dot${isStreaming ? '' : ' done'}`} />
          <span className="p2f-trace-label">{label}</span>
        </span>
        <span className="p2f-trace-summary-right mono-num">
          <span>{formatSeconds(elapsedMs)}</span>
          <IconChevronDown
            size={14}
            className={`p2f-trace-chevron${open ? ' open' : ''}`}
          />
        </span>
      </button>

      {open && (
        <div className="p2f-trace-body">
          {route && (route.experts.length > 0 || route.reason) && (
            <div className="p2f-trace-reason">
              {route.experts.length > 0 && (
                <span>
                  {lang === 'en' ? 'Route: ' : lang === 'tw' ? '路由：' : '路由：'}
                  {route.experts.join(' + ')}
                  {route.reason ? ' — ' : ''}
                </span>
              )}
              {route.reason && <span>{route.reason}</span>}
            </div>
          )}

          {specialists.length > 0 && (
            <div className="p2f-spec-grid">
              {specialists.map((spec) => (
                <SpecialistCard key={spec.expert} specialist={spec} />
              ))}
            </div>
          )}

          {ungroupedTools.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {ungroupedTools.map((tool) => (
                <ToolRow key={tool.id} tool={tool} />
              ))}
            </div>
          )}

          {isStreaming && tools.length === 0 && specialists.length === 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="p2f-skeleton" style={{ width: '72%', marginTop: 0 }} />
              <div className="p2f-skeleton" style={{ width: '48%', marginTop: 0 }} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
