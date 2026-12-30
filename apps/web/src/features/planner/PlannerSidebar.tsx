import { useState } from 'react';
import type { CardSummary, Lang, TreePlan } from '@p2f/types';
import {
  ATTR_META,
  isAttrNode,
  type AttrChoice,
  type PassiveNode,
} from '@p2f/ui-canvas';
import type { AggregatedStatLine } from './shareCodec.js';

export interface PlannerPlansDrawerProps {
  open: boolean;
  lang: Lang;
  plans: TreePlan[];
  activePlanId: string | null;
  planName: string;
  codeText: string;
  cards: CardSummary[];
  cardPickerOpen: boolean;
  onClose: () => void;
  onPlanNameChange: (name: string) => void;
  onNewPlan: () => void;
  onSavePlan: () => void;
  onLoadPlan: (plan: TreePlan) => void;
  onDeletePlan: (id: string) => void;
  onCodeTextChange: (text: string) => void;
  onExportCode: () => void;
  onCopyShareUrl: () => void;
  onExportJson: () => void;
  onImportCode: () => void;
  onToggleCardPicker: () => void;
  onImportFromCard: (cardId: string) => void;
}

export function PlannerPlansDrawer({
  open,
  lang,
  plans,
  activePlanId,
  planName,
  codeText,
  cards,
  cardPickerOpen,
  onClose,
  onPlanNameChange,
  onNewPlan,
  onSavePlan,
  onLoadPlan,
  onDeletePlan,
  onCodeTextChange,
  onExportCode,
  onCopyShareUrl,
  onExportJson,
  onImportCode,
  onToggleCardPicker,
  onImportFromCard,
}: PlannerPlansDrawerProps) {
  const [filterQ, setFilterQ] = useState('');
  if (!open) return null;

  const isEn = lang === 'en';
  const isTw = lang === 'tw';
  const q = filterQ.trim().toLowerCase();
  const visiblePlans = q
    ? plans.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.className.toLowerCase().includes(q) ||
          p.ascendancyName.toLowerCase().includes(q)
      )
    : plans;

  return (
    <aside className="p2f-planner-drawer is-left" aria-label={isEn ? 'Saved Plans' : '天赋方案'}>
      <div className="p2f-planner-drawer-hdr">
        <span>
          {isEn ? 'Saved Plans' : isTw ? '天賦方案' : '天赋方案'}{' '}
          <span className="mono-num" style={{ color: 'var(--ink-muted)', fontWeight: 400 }}>
            ({plans.length})
          </span>
        </span>
        <button type="button" className="p2f-planner-btn is-sm" onClick={onClose}>
          {isEn ? 'Hide' : '收起'}
        </button>
      </div>

      <div className="p2f-planner-drawer-body">
        <div className="p2f-planner-sec">
          <div style={{ display: 'flex', gap: 5 }}>
            <input
              type="text"
              className="p2f-planner-input"
              style={{ flex: 1, minWidth: 0 }}
              value={planName}
              onChange={(e) => onPlanNameChange(e.target.value)}
              placeholder={isEn ? 'Plan name' : isTw ? '輸入方案名稱' : '输入方案名'}
            />
            <button type="button" className="p2f-planner-btn is-sm" onClick={onNewPlan}>
              {isEn ? 'New' : '新建'}
            </button>
            <button
              type="button"
              className="p2f-planner-btn is-sm is-primary"
              onClick={onSavePlan}
            >
              {isEn ? 'Save' : isTw ? '儲存' : '保存'}
            </button>
          </div>
          {plans.length > 6 && (
            <input
              type="text"
              className="p2f-planner-input"
              value={filterQ}
              onChange={(e) => setFilterQ(e.target.value)}
              placeholder={isEn ? 'Filter 40+ saved plans...' : '筛选已保存方案...'}
            />
          )}
        </div>

        <div className="p2f-planner-sec">
          <div className="p2f-planner-sec-hd">
            <span>{isEn ? 'Library (40+ supported)' : isTw ? '已儲存方案（支援 40+）' : '已保存方案（支持 40+）'}</span>
            <span className="mono-num">{visiblePlans.length}</span>
          </div>
          {visiblePlans.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
              {isEn
                ? 'Save your current tree, weapon sets, and jewel radii locally.'
                : '点击上方保存即可本地保存职业、升华、武器套与珠宝范围。'}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {visiblePlans.map((plan) => {
                const pts =
                  plan.allocated.length +
                  Math.max(
                    plan.weaponSet1.length,
                    plan.weaponSet2.length,
                    plan.weaponSet3.length
                  );
                const sub = [plan.ascendancyName || plan.className, `${pts} pts`]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <div
                    key={plan.id}
                    className={`p2f-planner-plan-row${activePlanId === plan.id ? ' active' : ''}`}
                    onClick={() => onLoadPlan(plan)}
                  >
                    <div className="p2f-planner-plan-meta">
                      <div className="p2f-planner-plan-nm">{plan.name}</div>
                      <div className="p2f-planner-plan-sub">{sub}</div>
                    </div>
                    <button
                      type="button"
                      className="p2f-planner-btn is-sm is-danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeletePlan(plan.id);
                      }}
                    >
                      {isEn ? 'Del' : '删'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="p2f-planner-sec">
          <div className="p2f-planner-sec-hd">
            <span>{isEn ? 'Import / Share' : isTw ? '匯入 / 分享代碼' : '导入 / 分享代码'}</span>
          </div>
          <textarea
            className="p2f-planner-code-box"
            value={codeText}
            onChange={(e) => onCodeTextChange(e.target.value)}
            placeholder={
              isEn
                ? 'Paste POE2_10_, #build= URL, or JSON...'
                : '粘贴 POE2_10_、#build= 链接或 JSON...'
            }
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
            <button type="button" className="p2f-planner-btn is-sm" onClick={onImportCode}>
              {isEn ? 'Import Code' : '导入代码'}
            </button>
            <button type="button" className="p2f-planner-btn is-sm" onClick={onExportCode}>
              {isEn ? 'Copy POE2_10_' : '复制 POE2_10_'}
            </button>
            <button type="button" className="p2f-planner-btn is-sm" onClick={onCopyShareUrl}>
              {isEn ? 'Copy #build=' : '复制 #build='}
            </button>
            <button type="button" className="p2f-planner-btn is-sm" onClick={onExportJson}>
              {isEn ? 'Copy JSON' : '复制 JSON'}
            </button>
          </div>
        </div>

        <div className="p2f-planner-sec">
          <div className="p2f-planner-sec-hd">
            <span>{isEn ? 'Import from BD Card' : isTw ? '從角色卡片匯入' : '从 BD 卡片导入'}</span>
          </div>
          <button
            type="button"
            className={`p2f-planner-btn is-sm${cardPickerOpen ? ' is-active' : ''}`}
            onClick={onToggleCardPicker}
          >
            {cardPickerOpen
              ? isEn
                ? 'Hide BD Cards'
                : '收起卡片列表'
              : isEn
                ? 'Select Local BD Card'
                : '选择本地 BD 卡片'}
          </button>
          {cardPickerOpen && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {cards.length === 0 ? (
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                  {isEn ? 'No saved BD cards yet.' : '暂无本地 BD 卡片。'}
                </div>
              ) : (
                cards.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    className="p2f-planner-hit-row"
                    style={{ textAlign: 'left', color: 'var(--ink-primary)' }}
                    onClick={() => onImportFromCard(card.id)}
                  >
                    <div style={{ fontWeight: 500 }}>{card.name || card.id}</div>
                    <div className="mono-num" style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                      {card.ascendancyName || card.className} Lv.{card.level}
                    </div>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

export interface PlannerSidebarProps {
  open: boolean;
  lang: Lang;
  selectedNode: PassiveNode | null;
  selectedNodeAllocated: boolean;
  attrChoice?: AttrChoice;
  searchQuery: string;
  searchHitNodes: PassiveNode[];
  aggregatedStats: AggregatedStatLine[];
  activeTotalPts: number;
  maxTotalPts: number;
  ascSpentPts: number;
  maxAscPts: number;
  attachedToChat: boolean;
  onClose: () => void;
  onFocusNode: (nodeId: number) => void;
  onSetAttrChoice: (nodeId: number, choice: AttrChoice) => void;
  onToggleAnoint: (nodeId: number) => void;
  onToggleAttachChat: () => void;
  onClearAll: () => void;
}

export function PlannerSidebar({
  open,
  lang,
  selectedNode,
  selectedNodeAllocated,
  attrChoice,
  searchQuery,
  searchHitNodes,
  aggregatedStats,
  activeTotalPts,
  maxTotalPts,
  ascSpentPts,
  maxAscPts,
  attachedToChat,
  onClose,
  onFocusNode,
  onSetAttrChoice,
  onToggleAnoint,
  onToggleAttachChat,
  onClearAll,
}: PlannerSidebarProps) {
  if (!open) return null;
  const isEn = lang === 'en';
  const isTw = lang === 'tw';

  return (
    <aside className="p2f-planner-drawer is-right" aria-label={isEn ? 'Planner Inspector' : '天赋统计'}>
      <div className="p2f-planner-drawer-hdr">
        <span>{isEn ? 'Passive Inspector' : isTw ? '天賦統計與詳情' : '天赋统计与详情'}</span>
        <button type="button" className="p2f-planner-btn is-sm" onClick={onClose}>
          {isEn ? 'Hide' : '收起'}
        </button>
      </div>

      <div className="p2f-planner-drawer-body">
        <div className="p2f-planner-sec">
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className={`p2f-planner-btn is-sm${attachedToChat ? ' is-active' : ''}`}
              style={{ flex: 1 }}
              onClick={onToggleAttachChat}
            >
              {attachedToChat
                ? isEn
                  ? 'Attached to Chat'
                  : '已关联到对话'
                : isEn
                  ? 'Attach to Chat'
                  : '关联到对话'}
            </button>
            <button type="button" className="p2f-planner-btn is-sm is-danger" onClick={onClearAll}>
              {isEn ? 'Reset' : '清空'}
            </button>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--ink-muted)' }}>
            <span>{isEn ? 'Passives' : '主天赋'}</span>
            <span className="mono-num" style={{ color: 'var(--ink-primary)' }}>
              {activeTotalPts} / {maxTotalPts}
            </span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--ink-muted)' }}>
            <span>{isEn ? 'Ascendancy' : '升华'}</span>
            <span className="mono-num" style={{ color: 'var(--poe-affix-blue)' }}>
              {ascSpentPts} / {maxAscPts}
            </span>
          </div>
        </div>

        {selectedNode && (
          <div className="p2f-planner-sec">
            <div className="p2f-planner-sec-hd">
              <span>{isEn ? 'Selected Node' : '当前选中节点'}</span>
              <span className="mono-num">#{selectedNode.id}</span>
            </div>
            <div
              style={{
                padding: 8,
                borderRadius: 8,
                background: 'var(--bg-obsidian)',
                border: '1px solid var(--border-slate)',
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--accent-bronze)' }}>
                {selectedNode.n || `#${selectedNode.id}`}
              </div>
              {selectedNode.t && (
                <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 4 }}>
                  {selectedNode.t}
                  {selectedNode.asc ? ` · ${selectedNode.asc}` : ''}
                </div>
              )}
              {(selectedNode.s ?? []).map((line, idx) => (
                <div key={idx} style={{ fontSize: 11.5, color: 'var(--poe-affix-blue)' }}>
                  {line}
                </div>
              ))}
              {selectedNode.a && (
                <div style={{ fontSize: 11, color: 'var(--poe-gem-verdigris)', marginTop: 4 }}>
                  {isEn ? 'Anoint: ' : '涂油: '}
                  {selectedNode.a}
                </div>
              )}
              {selectedNodeAllocated && isAttrNode(selectedNode) && (
                <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
                  {(['str', 'dex', 'int'] as AttrChoice[]).map((ak) => (
                    <button
                      key={ak}
                      type="button"
                      className={`p2f-planner-btn is-sm${attrChoice === ak ? ' is-active' : ''}`}
                      style={{ flex: 1, color: ATTR_META[ak].color }}
                      onClick={() => onSetAttrChoice(Number(selectedNode.id), ak)}
                    >
                      +5 {isEn ? ATTR_META[ak].shortEn : ATTR_META[ak].shortZh}
                    </button>
                  ))}
                </div>
              )}
              {selectedNode.sp && selectedNode.a && (
                <button
                  type="button"
                  className="p2f-planner-btn is-sm"
                  style={{ width: '100%', marginTop: 6 }}
                  onClick={() => onToggleAnoint(Number(selectedNode.id))}
                >
                  {isEn ? 'Toggle Anoint (0 pts)' : '切换涂油标记（0 点）'}
                </button>
              )}
            </div>
          </div>
        )}

        {searchQuery.trim() && (
          <div className="p2f-planner-sec">
            <div className="p2f-planner-sec-hd">
              <span>{isEn ? 'Search Hits' : '搜索命中'}</span>
              <span className="mono-num">{searchHitNodes.length}</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 170, overflowY: 'auto' }}>
              {searchHitNodes.slice(0, 40).map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="p2f-planner-hit-row"
                  style={{ textAlign: 'left', color: 'var(--ink-primary)' }}
                  onClick={() => onFocusNode(Number(n.id))}
                >
                  <div style={{ fontWeight: 500, color: 'var(--poe-gem-verdigris)' }}>
                    {n.n || `#${n.id}`}
                  </div>
                  {(n.s ?? [])[0] && (
                    <div style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>{n.s?.[0]}</div>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="p2f-planner-sec">
          <div className="p2f-planner-sec-hd">
            <span>{isEn ? 'Aggregated Stats' : isTw ? '已點天賦屬性彙總' : '已点天赋属性汇总'}</span>
            <span className="mono-num">{aggregatedStats.length}</span>
          </div>
          {aggregatedStats.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
              {isEn ? 'Allocate nodes on the canvas to aggregate stats.' : '在画布上点击节点加点以查看实时属性汇总。'}
            </div>
          ) : (
            <div>
              {aggregatedStats.slice(0, 80).map((row) => (
                <div key={row.text} className="p2f-planner-stat-row">
                  <span>{row.text}</span>
                  {row.count > 1 && <span className="cnt">x{row.count}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
