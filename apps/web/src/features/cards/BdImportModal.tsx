import { useRef, useState } from 'react';
import type { StoredCard } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import {
  deriveCardSummary,
  detectImportSource,
  isNinjaSource,
  pickText,
  validateImportFileMeta,
} from './cardState.js';
import { IconClose, IconUpload, IconWarning } from './CardIcons.js';
import type { ImportSourceHint } from './types.js';

export interface BdImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (card: StoredCard, warnings: string[]) => void;
}

export function BdImportModal({ open, onClose, onImported }: BdImportModalProps) {
  const { lang } = useI18n();
  const { transport, storage } = usePlatform();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [rawInput, setRawInput] = useState('');
  const [sourceHint, setSourceHint] = useState<ImportSourceHint>('auto');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  if (!open) return null;

  const detected = sourceHint === 'auto' ? detectImportSource(rawInput) : sourceHint;
  const showCloudflareHint = isNinjaSource(rawInput, sourceHint);

  const runImport = async (inputText: string, hintOverride?: ImportSourceHint) => {
    const trimmed = inputText.trim();
    if (!trimmed) {
      setError(
        pickText(
          lang,
          '请先粘贴 PoB2 导出码、分享链接，或选择 .xml/.build/.txt 文件。',
          '請先貼上 PoB2 匯出碼、分享連結，或選擇 .xml/.build/.txt 檔案。',
          'Paste a PoB2 code, share URL, or choose a .xml/.build/.txt file first.'
        )
      );
      return;
    }
    const hint = hintOverride ?? (sourceHint === 'auto' ? detectImportSource(trimmed) : sourceHint);
    setBusy(true);
    setError(null);
    setInfoNotice(null);
    try {
      const result = await transport.importBuild({
        lang,
        input: trimmed,
        sourceHint: hint,
      });
      const rawCard = result.card;
      const summary = deriveCardSummary(rawCard);
      const compactCard: StoredCard = {
        ...rawCard,
        ...summary,
      };
      await storage.saveBuild(compactCard);
      setRawInput('');
      setSourceHint('auto');
      onImported(compactCard, result.warnings ?? []);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/cloudflare|403|captcha|needs_pob_code/i.test(msg)) {
        setInfoNotice(
          pickText(
            lang,
            'poe.ninja 在部分网络环境下受 Cloudflare 验证限制。请直接在浏览器打开该构建页面导出 `.build` 文件或复制 PoB2 分享码后粘贴/拖入此处。',
            'poe.ninja 在部分網路環境下受 Cloudflare 驗證限制。請直接在瀏覽器開啟該構築頁面匯出 `.build` 檔案或複製 PoB2 分享碼後貼上/拖入此處。',
            'poe.ninja may be gated by Cloudflare. Download the `.build` file or copy the PoB2 share code from your browser and drop/paste it here.'
          )
        );
      }
      setError(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const validationErr = validateImportFileMeta(file.name, file.size, lang);
    if (validationErr) {
      setError(validationErr);
      return;
    }
    setError(null);
    try {
      const text = (await file.text()).replace(/^\uFEFF/, '').trim();
      if (!text) {
        setError(pickText(lang, '所选文件不包含有效构筑内容。', '所選檔案不包含有效構築內容。', 'The selected file has no build content.'));
        return;
      }
      const nextHint: ImportSourceHint = /\.xml$/i.test(file.name)
        ? 'xml'
        : /\.build$/i.test(file.name)
          ? 'ninja'
          : detectImportSource(text);
      setRawInput(text);
      setSourceHint(nextHint);
      await runImport(text, nextHint);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="bd-modal-mask" onClick={onClose}>
      <div
        className="bd-modal"
        role="dialog"
        aria-modal="true"
        aria-label={pickText(lang, '导入 BD 构筑卡片', '匯入 BD 構築卡片', 'Import BD Card')}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="bd-modal-hd">
          <h3>{pickText(lang, '多来源导入构筑', '多來源匯入構築', 'Import build card')}</h3>
          <button type="button" className="bd-btn bd-btn-ghost bd-btn-icon" onClick={onClose}>
            <IconClose size={15} />
          </button>
        </header>

        <div className="bd-modal-body">
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <label className="bd-field" style={{ width: 170 }}>
              <span>{pickText(lang, '来源类型', '來源類型', 'Source type')}</span>
              <select
                className="bd-select"
                value={sourceHint}
                onChange={(e) => setSourceHint(e.target.value as ImportSourceHint)}
              >
                <option value="auto">{pickText(lang, '自动识别', '自動識別', 'Auto detect')}</option>
                <option value="pob">PoB2 Share Code</option>
                <option value="xml">PoB2 XML</option>
                <option value="pobbin">pobb.in URL</option>
                <option value="wegame">WeGame URL</option>
                <option value="ninja">poe.ninja / .build</option>
              </select>
            </label>
            {rawInput.trim() && (
              <span className="bd-badge bd-badge-bronze" style={{ marginTop: 18 }}>
                {pickText(lang, '识别为', '識別為', 'Detected')}: {detected.toUpperCase()}
              </span>
            )}
          </div>

          <label className="bd-field">
            <span>
              {pickText(
                lang,
                '粘贴 PoB2 导出码、pobb.in 链接、WeGame 分享链接或 XML',
                '貼上 PoB2 匯出碼、pobb.in 連結、WeGame 分享連結或 XML',
                'Paste PoB2 code, pobb.in URL, WeGame share link, or XML'
              )}
            </span>
            <textarea
              className="bd-textarea bd-input-mono"
              rows={6}
              value={rawInput}
              disabled={busy}
              onChange={(e) => setRawInput(e.target.value)}
              placeholder="eNrt... / https://pobb.in/... / https://www.wegame.com.cn/helper/poe2/..."
            />
          </label>

          <div
            className={`bd-dropzone${dragging ? ' is-dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void handleFile(e.dataTransfer.files?.[0]);
            }}
          >
            <span>
              {pickText(
                lang,
                '拖入或选择 .xml / .build / .txt 文件（最大 10 MiB）',
                '拖入或選擇 .xml / .build / .txt 檔案（最大 10 MiB）',
                'Drop or select a .xml / .build / .txt file (max 10 MiB)'
              )}
            </span>
            <button
              type="button"
              className="bd-btn bd-btn-sm"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              <IconUpload size={13} />
              <span>{pickText(lang, '选择文件', '選擇檔案', 'Browse file')}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              hidden
              accept=".build,.xml,.txt,application/xml,text/plain"
              onChange={(e) => {
                void handleFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          {showCloudflareHint && (
            <div className="bd-notice bd-notice-warn" style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              <IconWarning size={15} />
              <span>
                {pickText(
                  lang,
                  'poe.ninja 链接可能触发 Cloudflare 验证。如自动拉取失败，请在浏览器下载 `.build` 文件或复制 PoB2 分享码后直接导入。',
                  'poe.ninja 連結可能觸發 Cloudflare 驗證。如自動拉取失敗，請在瀏覽器下載 `.build` 檔案或複製 PoB2 分享碼後直接匯入。',
                  'poe.ninja links may be gated by Cloudflare verification. If fetching fails, download the `.build` file or copy the PoB2 share code from your browser and import it directly.'
                )}
              </span>
            </div>
          )}

          {infoNotice && <div className="bd-notice bd-notice-warn">{infoNotice}</div>}
          {error && <div className="bd-notice bd-notice-err" role="alert">{error}</div>}

          {busy && (
            <div className="bd-skeleton-card">
              <div className="bd-skeleton-bar" style={{ width: '65%' }} />
              <div className="bd-skeleton-bar" style={{ width: '48%' }} />
            </div>
          )}
        </div>

        <footer className="bd-modal-ft">
          <button type="button" className="bd-btn" disabled={busy} onClick={onClose}>
            {pickText(lang, '取消', '取消', 'Cancel')}
          </button>
          <button
            type="button"
            className="bd-btn bd-btn-primary"
            disabled={busy || !rawInput.trim()}
            onClick={() => void runImport(rawInput)}
          >
            {busy
              ? pickText(lang, '正在解析…', '正在解析…', 'Importing…')
              : pickText(lang, '导入生成卡片', '匯入生成卡片', 'Import BD Card')}
          </button>
        </footer>
      </div>
    </div>
  );
}
