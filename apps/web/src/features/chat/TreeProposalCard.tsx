import { useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { useAppStore } from '../../stores/appStore.js';
import { usePlannerStore } from '../../stores/plannerStore.js';
import type { PassivePathState, TreeProposalState } from './streamReducer.js';
import { IconCheck, IconTree, IconUndo } from './chatIcons.js';

export interface TreeProposalCardProps {
  treeProposal?: TreeProposalState | null;
  passivePath?: PassivePathState | null;
}

export function TreeProposalCard({ treeProposal, passivePath }: TreeProposalCardProps) {
  const { lang } = useI18n();
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setMobilePane = useAppStore((s) => s.setMobilePane);

  const allocatedIds = usePlannerStore((s) => s.allocatedIds);
  const setAllocatedIds = usePlannerStore((s) => s.setAllocatedIds);
  const setPreviewPathIds = usePlannerStore((s) => s.setPreviewPathIds);

  const [previousAllocated, setPreviousAllocated] = useState<number[] | null>(null);
  const [applied, setApplied] = useState(Boolean(treeProposal?.applied));

  if (!treeProposal && !passivePath) return null;

  const highlightIds =
    (passivePath?.nodeIds?.length ? passivePath.nodeIds : null) ??
    (treeProposal?.addedNodeIds?.length ? treeProposal.addedNodeIds : []);

  const updatedTreeAllocated = Array.isArray(treeProposal?.updatedTree?.allocated)
    ? (treeProposal.updatedTree.allocated as number[])
    : Array.isArray(treeProposal?.updatedTree?.passives)
      ? (treeProposal.updatedTree.passives as number[])
      : null;

  const canApply = Boolean(treeProposal && (updatedTreeAllocated || treeProposal.addedNodeIds.length > 0 || treeProposal.removedNodeIds.length > 0));

  function handleHighlight() {
    if (highlightIds.length > 0) {
      setPreviewPathIds(highlightIds);
    }
    setActiveTab('tree');
    setMobilePane('atlas');
  }

  function handleApply() {
    if (!treeProposal) return;
    setPreviousAllocated([...allocatedIds]);
    if (updatedTreeAllocated) {
      setAllocatedIds([...updatedTreeAllocated]);
    } else {
      const next = new Set(allocatedIds);
      for (const id of treeProposal.removedNodeIds) next.delete(id);
      for (const id of treeProposal.addedNodeIds) next.add(id);
      setAllocatedIds(Array.from(next));
    }
    if (highlightIds.length > 0) {
      setPreviewPathIds(highlightIds);
    }
    setApplied(true);
    setActiveTab('tree');
    setMobilePane('atlas');
  }

  function handleUndo() {
    if (!previousAllocated) return;
    setAllocatedIds(previousAllocated);
    setPreviousAllocated(null);
    setApplied(false);
  }

  const title = treeProposal
    ? lang === 'en'
      ? 'Passive Tree Proposal'
      : lang === 'tw'
        ? '天賦樹修改建議'
        : '天赋树修改建议'
    : lang === 'en'
      ? 'Passive Path Result'
      : lang === 'tw'
        ? '天賦路徑結果'
        : '天赋路径结果';

  return (
    <div className="p2f-proposal-card">
      <div className="p2f-proposal-head">
        <div className="p2f-proposal-title">
          <IconTree size={14} />
          <span>{title}</span>
        </div>
        {passivePath?.totalPoints != null && (
          <span className="mono-num" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
            {passivePath.totalPoints}{' '}
            {lang === 'en' ? 'pts' : lang === 'tw' ? '點' : '点'}
          </span>
        )}
      </div>

      {(treeProposal || passivePath?.summary || highlightIds.length > 0) && (
        <div className="p2f-proposal-diff mono-num">
          {treeProposal && treeProposal.addedNodeIds.length > 0 && (
            <span className="p2f-proposal-add">
              +{treeProposal.addedNodeIds.length}{' '}
              {lang === 'en' ? 'nodes' : lang === 'tw' ? '節點' : '节点'}
            </span>
          )}
          {treeProposal && treeProposal.removedNodeIds.length > 0 && (
            <span className="p2f-proposal-rem">
              -{treeProposal.removedNodeIds.length}{' '}
              {lang === 'en' ? 'nodes' : lang === 'tw' ? '節點' : '节点'}
            </span>
          )}
          {!treeProposal && highlightIds.length > 0 && (
            <span>
              {highlightIds.length}{' '}
              {lang === 'en' ? 'nodes in path' : lang === 'tw' ? '個路徑節點' : '个路径节点'}
            </span>
          )}
          {passivePath?.summary && <span>{passivePath.summary}</span>}
        </div>
      )}

      <div className="p2f-proposal-actions">
        {highlightIds.length > 0 && (
          <button type="button" className="p2f-btn" onClick={handleHighlight}>
            <IconTree size={13} />
            <span>
              {lang === 'en'
                ? 'Highlight on Tree'
                : lang === 'tw'
                  ? '在天賦樹高亮'
                  : '在天赋树高亮'}
            </span>
          </button>
        )}

        {canApply && !applied && (
          <button type="button" className="p2f-btn p2f-btn-primary" onClick={handleApply}>
            <IconCheck size={13} />
            <span>
              {lang === 'en'
                ? 'Apply to Planner'
                : lang === 'tw'
                  ? '套用到規劃器'
                  : '应用到规划器'}
            </span>
          </button>
        )}

        {applied && previousAllocated && (
          <button type="button" className="p2f-btn" onClick={handleUndo}>
            <IconUndo size={13} />
            <span>
              {lang === 'en' ? 'Undo' : lang === 'tw' ? '撤銷修改' : '撤销修改'}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
