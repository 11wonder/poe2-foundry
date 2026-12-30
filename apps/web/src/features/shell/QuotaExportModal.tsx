import { useEffect, useMemo, useState } from 'react';
import { createConversationExport, exportBackupZip } from '@p2f/backup-ts';
import type { Conversation, Lang, StoredCard, TreePlan } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore } from '../../stores/appStore.js';
import { useChatStore } from '../../stores/chatStore.js';
import { useSettingsStore } from '../../stores/settingsStore.js';
import './shell.css';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const COPY: Record<
  Lang,
  {
    title: string;
    subtitle: string;
    convs: string;
    builds: string;
    trees: string;
    other: string;
    selectOlder: string;
    selectAll: string;
    clearSel: string;
    hotTag: string;
    coldTag: string;
    noConvs: string;
    exportJsonBtn: string;
    exportZipBtn: string;
    deleteSelectedBtn: string;
    confirmCheck: string;
    exportedNotice: string;
    deletedNotice: string;
    emptyNotice: string;
    closeBtn: string;
    busyExport: string;
    busyDelete: string;
    msgCount: string;
  }
> = {
  zh: {
    title: '存储配额与导出清理',
    subtitle: '先将旧对话导出为 JSON 或完整 .p2f.zip 备份，再按需清理浏览器空间。',
    convs: '对话记录',
    builds: 'BD 卡片',
    trees: '天赋方案',
    other: '设置与其他',
    selectOlder: '选中较早对话',
    selectAll: '全选',
    clearSel: '取消选择',
    hotTag: '热数据',
    coldTag: '已压缩',
    noConvs: '当前没有可导出的对话记录。',
    exportJsonBtn: '导出所选对话 JSON',
    exportZipBtn: '导出完整 .p2f.zip',
    deleteSelectedBtn: '删除所选旧对话',
    confirmCheck: '我已确认所选对话已导出或不再需要',
    exportedNotice: '已导出 {n} 条记录。现在可安全勾选删除已导出的旧对话。',
    deletedNotice: '已清理 {n} 条旧对话并刷新配额统计。',
    emptyNotice: '请先勾选至少一条对话记录。',
    closeBtn: '关闭',
    busyExport: '正在打包导出...',
    busyDelete: '正在清理...',
    msgCount: '{n} 条消息',
  },
  tw: {
    title: '儲存配額與匯出清理',
    subtitle: '先將舊對話匯出為 JSON 或完整 .p2f.zip 備份，再按需清理瀏覽器空間。',
    convs: '對話記錄',
    builds: 'BD 卡片',
    trees: '天賦方案',
    other: '設定與其他',
    selectOlder: '選取較早對話',
    selectAll: '全選',
    clearSel: '取消選取',
    hotTag: '熱資料',
    coldTag: '已壓縮',
    noConvs: '目前沒有可匯出的對話記錄。',
    exportJsonBtn: '匯出所選對話 JSON',
    exportZipBtn: '匯出完整 .p2f.zip',
    deleteSelectedBtn: '刪除所選舊對話',
    confirmCheck: '我已確認所選對話已匯出或不再需要',
    exportedNotice: '已匯出 {n} 筆記錄。現在可安全勾選刪除已匯出的舊對話。',
    deletedNotice: '已清理 {n} 筆舊對話並更新配額統計。',
    emptyNotice: '請先勾選至少一筆對話記錄。',
    closeBtn: '關閉',
    busyExport: '正在打包匯出...',
    busyDelete: '正在清理...',
    msgCount: '{n} 則訊息',
  },
  en: {
    title: 'Storage Quota & Export',
    subtitle:
      'Export older conversations as JSON or a full .p2f.zip archive before pruning browser storage.',
    convs: 'Conversations',
    builds: 'Builds',
    trees: 'Trees',
    other: 'Other',
    selectOlder: 'Select older',
    selectAll: 'Select all',
    clearSel: 'Clear',
    hotTag: 'Hot',
    coldTag: 'Compressed',
    noConvs: 'No stored conversations found.',
    exportJsonBtn: 'Export Older JSON',
    exportZipBtn: 'Export Full .p2f.zip',
    deleteSelectedBtn: 'Delete Selected',
    confirmCheck: 'I confirm selected conversations are exported or no longer needed',
    exportedNotice: 'Exported {n} item(s). You can safely delete the selected older conversations now.',
    deletedNotice: 'Pruned {n} conversation(s) and updated storage quota.',
    emptyNotice: 'Select at least one conversation first.',
    closeBtn: 'Close',
    busyExport: 'Exporting...',
    busyDelete: 'Deleting...',
    msgCount: '{n} msgs',
  },
};

export function QuotaExportModal() {
  const { lang } = useI18n();
  const { storage } = usePlatform();

  const quotaModalOpen = useAppStore((s) => s.quotaModalOpen);
  const setQuotaModalOpen = useAppStore((s) => s.setQuotaModalOpen);
  const quotaBreakdown = useAppStore((s) => s.quotaBreakdown);
  const setQuotaBreakdown = useAppStore((s) => s.setQuotaBreakdown);
  const setQuotaWarning = useAppStore((s) => s.setQuotaWarning);

  const conversations = useChatStore((s) => s.conversations);
  const setConversations = useChatStore((s) => s.setConversations);
  const activeConvId = useChatStore((s) => s.activeConvId);
  const setActiveConv = useChatStore((s) => s.setActiveConv);

  const settings = useSettingsStore((s) => s.settings);
  const providers = useSettingsStore((s) => s.providers);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState<'export' | 'delete' | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  const copy = COPY[lang];

  // Refresh conversations & quota and pre-select conversations beyond newest 2
  useEffect(() => {
    if (!quotaModalOpen) return;
    setNotice(null);
    setConfirmDelete(false);

    let cancelled = false;
    void (async () => {
      try {
        const [metas, quota] = await Promise.all([
          storage.listConversations(),
          storage.getQuotaBreakdown(),
        ]);
        if (cancelled) return;
        setConversations(metas);
        setQuotaBreakdown(quota);
        // Pre-select older conversations (beyond newest 2)
        setSelectedIds(metas.slice(2).map((m) => m.id));
      } catch {
        // Ignore transient read error
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [quotaModalOpen, storage, setConversations, setQuotaBreakdown]);

  useEffect(() => {
    if (!quotaModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQuotaModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [quotaModalOpen, setQuotaModalOpen]);

  const sortedConvs = useMemo(
    () => [...conversations].sort((a, b) => b.updatedAt - a.updatedAt),
    [conversations]
  );

  if (!quotaModalOpen) return null;

  const limitBytes = quotaBreakdown?.limitBytes || 5 * 1024 * 1024;
  const totalBytes = quotaBreakdown?.totalBytes || 0;
  const convBytes = quotaBreakdown?.conversationsBytes || 0;
  const buildBytes = quotaBreakdown?.buildsBytes || 0;
  const treeBytes = quotaBreakdown?.treesBytes || 0;
  const otherBytes = quotaBreakdown?.otherBytes || 0;
  const ratioPct = Math.min(100, Math.round((totalBytes / limitBytes) * 100));

  const segPct = (val: number) => `${Math.max(0, Math.min(100, (val / limitBytes) * 100))}%`;

  const toggleId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleExportJson = async () => {
    const targetIds = selectedIds.length > 0 ? selectedIds : sortedConvs.slice(2).map((c) => c.id);
    if (targetIds.length === 0) {
      setNotice({ kind: 'error', text: copy.emptyNotice });
      return;
    }

    setBusy('export');
    setNotice(null);
    try {
      const full: Conversation[] = [];
      for (const id of targetIds) {
        const conv = await storage.getConversation(id);
        if (conv) full.push(conv);
      }
      const payload = createConversationExport(full);
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      downloadBlob(blob, `p2f-conversations-older-${new Date().toISOString().slice(0, 10)}.json`);
      setSelectedIds(targetIds);
      setNotice({
        kind: 'info',
        text: copy.exportedNotice.replace('{n}', String(full.length)),
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Export failed.',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleExportZip = async () => {
    setBusy('export');
    setNotice(null);
    try {
      const [convMetas, buildSummaries, trees, uniqueTags, logicZh, logicTw, logicEn] =
        await Promise.all([
          storage.listConversations(),
          storage.listBuilds(),
          storage.listTrees(),
          storage.getUniqueTags(),
          storage.getCustomLogic('zh'),
          storage.getCustomLogic('tw'),
          storage.getCustomLogic('en'),
        ]);

      const fullConvs: Conversation[] = [];
      for (const meta of convMetas) {
        const conv = await storage.getConversation(meta.id);
        if (conv) fullConvs.push(conv);
      }

      const fullBuilds: StoredCard[] = [];
      for (const summary of buildSummaries) {
        const card = await storage.getBuild(summary.id);
        if (card) fullBuilds.push(card);
      }

      const zipBytes = await exportBackupZip(
        {
          settings,
          providers,
          uniqueTags,
          customLogic: { zh: logicZh, tw: logicTw, en: logicEn },
          trees: trees as TreePlan[],
          builds: fullBuilds,
          conversations: fullConvs,
        },
        { sourceApp: 'web', appVersion: '1.0.0' }
      );

      const copyBuf = new ArrayBuffer(zipBytes.byteLength);
      new Uint8Array(copyBuf).set(zipBytes);
      downloadBlob(
        new Blob([copyBuf], { type: 'application/zip' }),
        `p2f-backup-${new Date().toISOString().slice(0, 10)}.p2f.zip`
      );
      setNotice({
        kind: 'info',
        text: copy.exportedNotice.replace(
          '{n}',
          String(fullConvs.length + fullBuilds.length + trees.length)
        ),
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Backup failed.',
      });
    } finally {
      setBusy(null);
    }
  };

  const handlePruneSelected = async () => {
    if (selectedIds.length === 0) {
      setNotice({ kind: 'error', text: copy.emptyNotice });
      return;
    }

    setBusy('delete');
    setNotice(null);
    try {
      let pruned = 0;
      if (storage.pruneConversations) {
        pruned = await storage.pruneConversations(selectedIds);
      } else {
        for (const id of selectedIds) {
          await storage.deleteConversation(id);
          pruned++;
        }
      }

      if (activeConvId && selectedIds.includes(activeConvId)) {
        setActiveConv(null, []);
      }

      const [nextMetas, nextQuota] = await Promise.all([
        storage.listConversations(),
        storage.getQuotaBreakdown(),
      ]);
      setConversations(nextMetas);
      setQuotaBreakdown(nextQuota);
      if (nextQuota.limitBytes > 0 && nextQuota.totalBytes / nextQuota.limitBytes < 0.8) {
        setQuotaWarning(null);
      }
      setSelectedIds([]);
      setConfirmDelete(false);
      setNotice({
        kind: 'info',
        text: copy.deletedNotice.replace('{n}', String(pruned)),
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Prune failed.',
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="p2f-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) setQuotaModalOpen(false);
      }}
    >
      <div className="p2f-quota-modal" role="dialog" aria-modal="true" aria-label={copy.title}>
        <div className="p2f-modal-head">
          <div className="p2f-modal-title-group">
            <h2 className="p2f-modal-title">{copy.title}</h2>
            <span className="p2f-modal-subtitle">{copy.subtitle}</span>
          </div>
          <button
            type="button"
            className="p2f-btn p2f-btn-ghost"
            onClick={() => setQuotaModalOpen(false)}
          >
            {copy.closeBtn}
          </button>
        </div>

        <div className="p2f-modal-body">
          <div className="p2f-quota-summary">
            <div className="p2f-quota-summary-top">
              <span style={{ fontSize: 13, fontWeight: 500 }}>{copy.convs} / {copy.builds} / {copy.trees}</span>
              <span className="mono-num" style={{ fontSize: 13 }}>
                {formatBytes(totalBytes)} / {formatBytes(limitBytes)} ({ratioPct}%)
              </span>
            </div>
            <div className="p2f-quota-stacked-bar">
              <div className="p2f-quota-seg convs" style={{ width: segPct(convBytes) }} />
              <div className="p2f-quota-seg builds" style={{ width: segPct(buildBytes) }} />
              <div className="p2f-quota-seg trees" style={{ width: segPct(treeBytes) }} />
              <div className="p2f-quota-seg other" style={{ width: segPct(otherBytes) }} />
            </div>
            <div className="p2f-quota-legend">
              <div className="p2f-quota-legend-item">
                <span className="p2f-quota-legend-label">
                  <span className="p2f-quota-dot" style={{ background: 'var(--accent-bronze)' }} />
                  {copy.convs}
                </span>
                <span className="mono-num">{formatBytes(convBytes)}</span>
              </div>
              <div className="p2f-quota-legend-item">
                <span className="p2f-quota-legend-label">
                  <span className="p2f-quota-dot" style={{ background: 'var(--poe-unique-copper)' }} />
                  {copy.builds}
                </span>
                <span className="mono-num">{formatBytes(buildBytes)}</span>
              </div>
              <div className="p2f-quota-legend-item">
                <span className="p2f-quota-legend-label">
                  <span className="p2f-quota-dot" style={{ background: 'var(--poe-gem-verdigris)' }} />
                  {copy.trees}
                </span>
                <span className="mono-num">{formatBytes(treeBytes)}</span>
              </div>
              <div className="p2f-quota-legend-item">
                <span className="p2f-quota-legend-label">
                  <span className="p2f-quota-dot" style={{ background: 'var(--poe-affix-blue)' }} />
                  {copy.other}
                </span>
                <span className="mono-num">{formatBytes(otherBytes)}</span>
              </div>
            </div>
          </div>

          <div className="p2f-quota-list-head">
            <span className="mono-num">
              {selectedIds.length} / {sortedConvs.length}
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="p2f-tooltip-btn"
                onClick={() => setSelectedIds(sortedConvs.slice(2).map((c) => c.id))}
              >
                {copy.selectOlder}
              </button>
              <button
                type="button"
                className="p2f-tooltip-btn"
                onClick={() => setSelectedIds(sortedConvs.map((c) => c.id))}
              >
                {copy.selectAll}
              </button>
              <button
                type="button"
                className="p2f-tooltip-btn"
                onClick={() => setSelectedIds([])}
              >
                {copy.clearSel}
              </button>
            </div>
          </div>

          <div className="p2f-quota-list">
            {sortedConvs.length === 0 ? (
              <div style={{ padding: 16, fontSize: 13, color: 'var(--ink-graphite)' }}>
                {copy.noConvs}
              </div>
            ) : (
              sortedConvs.map((conv) => (
                <label key={conv.id} className="p2f-quota-row">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(conv.id)}
                    onChange={() => toggleId(conv.id)}
                  />
                  <div className="p2f-quota-row-main">
                    <span className="p2f-quota-row-title">{conv.title}</span>
                    <span className="p2f-quota-row-meta">
                      <span>{copy.msgCount.replace('{n}', String(conv.messageCount))}</span>
                      <span>{formatBytes(conv.approxBytes)}</span>
                      <span>{new Date(conv.updatedAt).toISOString().slice(0, 10)}</span>
                    </span>
                  </div>
                  <span className={conv.compressed ? 'p2f-tag-cold' : 'p2f-tag-hot'}>
                    {conv.compressed ? copy.coldTag : copy.hotTag}
                  </span>
                </label>
              ))
            )}
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 12.5,
              color: 'var(--ink-muted)',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={confirmDelete}
              onChange={(e) => setConfirmDelete(e.target.checked)}
              style={{ accentColor: 'var(--accent-bronze)' }}
            />
            <span>{copy.confirmCheck}</span>
          </label>

          {notice && (
            <div className={`p2f-quota-notice${notice.kind === 'error' ? ' error' : ''}`} role="status">
              {notice.text}
            </div>
          )}
        </div>

        <div className="p2f-modal-foot">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="p2f-btn"
              disabled={busy !== null}
              onClick={() => void handleExportJson()}
            >
              {busy === 'export' ? copy.busyExport : copy.exportJsonBtn}
            </button>
            <button
              type="button"
              className="p2f-btn"
              disabled={busy !== null}
              onClick={() => void handleExportZip()}
            >
              {copy.exportZipBtn}
            </button>
          </div>
          <button
            type="button"
            className="p2f-btn p2f-btn-danger"
            disabled={busy !== null || !confirmDelete || selectedIds.length === 0}
            onClick={() => void handlePruneSelected()}
          >
            {busy === 'delete' ? copy.busyDelete : copy.deleteSelectedBtn}
          </button>
        </div>
      </div>
    </div>
  );
}
