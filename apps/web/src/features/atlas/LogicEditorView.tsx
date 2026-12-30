import { useEffect, useState } from 'react';
import type { Lang } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { ErrorBanner, IconReset, IconSave, SkeletonRows, tx } from './helpers.js';

const LANG_LABELS: Record<Lang, string> = {
  zh: '简体中文',
  tw: '繁體中文',
  en: 'English',
};

export function LogicEditorView() {
  const { lang, setLang, t } = useI18n();
  const { storage } = usePlatform();

  const [editLang, setEditLang] = useState<Lang>(lang);
  const [savedContent, setSavedContent] = useState('');
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    setEditLang(lang);
  }, [lang]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setSavedNotice(null);
    void storage
      .getCustomLogic(editLang)
      .then((content) => {
        if (!active) return;
        const text = typeof content === 'string' ? content : '';
        setSavedContent(text);
        setDraft(text);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [storage, editLang]);

  const isDirty = draft !== savedContent;

  async function handleSave() {
    setSaving(true);
    setError(null);
    setSavedNotice(null);
    try {
      await storage.saveCustomLogic(editLang, draft);
      setSavedContent(draft);
      setSavedNotice(
        tx(
          lang,
          `已保存（${draft.length} 字）`,
          `已儲存（${draft.length} 字）`,
          `Saved (${draft.length} chars)`
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  function handleReset() {
    setDraft(savedContent);
    setSavedNotice(null);
  }

  function handleClear() {
    setDraft('');
    setSavedNotice(null);
  }

  return (
    <div className="p2f-atlas-view">
      <div className="p2f-atlas-subtabs" role="tablist">
        {(['zh', 'tw', 'en'] as Lang[]).map((code) => (
          <button
            key={code}
            type="button"
            role="tab"
            aria-selected={editLang === code}
            className={`p2f-atlas-subtab${editLang === code ? ' active' : ''}`}
            onClick={() => {
              setEditLang(code);
              setLang(code);
            }}
          >
            {LANG_LABELS[code]} ({code})
          </button>
        ))}

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
          {isDirty && (
            <span className="p2f-atlas-pill copper">
              {tx(lang, '未保存更改', '未儲存變更', 'Unsaved')}
            </span>
          )}
          <span className="mono-num" style={{ fontSize: 11, color: 'var(--ink-graphite)' }}>
            {t('logicLoadedFmt', { n: draft.length })}
          </span>
        </div>
      </div>

      <div className="p2f-atlas-meta-bar">
        <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{t('logicHint')}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {savedNotice && (
            <span className="p2f-atlas-pill verdigris mono-num">{savedNotice}</span>
          )}
          <button
            type="button"
            className="p2f-atlas-btn p2f-atlas-btn-ghost"
            style={{ height: 28 }}
            disabled={!isDirty}
            onClick={handleReset}
          >
            <IconReset size={13} />
            <span>{tx(lang, '还原', '還原', 'Reset')}</span>
          </button>
          <button
            type="button"
            className="p2f-atlas-btn p2f-atlas-btn-danger"
            style={{ height: 28 }}
            disabled={!draft.length}
            onClick={handleClear}
          >
            <span>{t('clear')}</span>
          </button>
          <button
            type="button"
            className="p2f-atlas-btn p2f-atlas-btn-primary"
            style={{ height: 28 }}
            disabled={saving || !isDirty}
            onClick={() => void handleSave()}
          >
            <IconSave size={13} />
            <span>{saving ? tx(lang, '保存中…', '儲存中…', 'Saving…') : t('saveShortcutBtn')}</span>
          </button>
        </div>
      </div>

      {error && <ErrorBanner message={error} />}

      {loading ? (
        <SkeletonRows count={5} />
      ) : (
        <div className="p2f-logic-wrap">
          <textarea
            className="p2f-logic-textarea"
            aria-label={`custom_logic (${editLang})`}
            placeholder={tx(
              lang,
              '# 自定义构筑与检索规则（Markdown）\n\n在此编写希望注入 AI System Prompt 的偏好、术语表或核对清单。',
              '# 自定義構築與檢索規則（Markdown）\n\n在此編寫希望注入 AI System Prompt 的偏好、術語表或核對清單。',
              '# Custom build & retrieval logic (Markdown)\n\nWrite rules, glossary notes, or checklists to inject into the AI System Prompt for this language.'
            )}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setSavedNotice(null);
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                if (isDirty) void handleSave();
              }
            }}
          />
        </div>
      )}
    </div>
  );
}
