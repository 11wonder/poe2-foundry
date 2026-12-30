import { useState } from 'react';
import type { AtlasTabId } from '@p2f/types';
import { useAppStore } from '../../stores/appStore.js';
import { UniquesView } from './UniquesView.js';
import { ModsView } from './ModsView.js';
import { BasesView } from './BasesView.js';
import { CraftingView } from './CraftingView.js';
import { SkillsView } from './SkillsView.js';
import { AscendancyView } from './AscendancyView.js';
import { AnointView } from './AnointView.js';
import { EndgameView } from './EndgameView.js';
import { LogicEditorView } from './LogicEditorView.js';
import { EmptyState } from './helpers.js';
import './atlas.css';

export interface AtlasPanelProps {
  activeTab: AtlasTabId;
}

export function AtlasPanel({ activeTab }: AtlasPanelProps) {
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const [pendingUniqueSlug, setPendingUniqueSlug] = useState<string | null>(null);
  const [pendingSkillSlug, setPendingSkillSlug] = useState<string | null>(null);

  function handleOpenUnique(slugOrName: string) {
    if (!slugOrName) return;
    setPendingUniqueSlug(slugOrName);
    setActiveTab('uniques');
  }

  function handleOpenSkill(slug: string) {
    if (!slug) return;
    setPendingSkillSlug(slug);
    setActiveTab('skills');
  }

  return (
    <div className="p2f-atlas-root" data-atlas-tab={activeTab}>
      {activeTab === 'uniques' && (
        <UniquesView
          initialSlug={pendingUniqueSlug}
          onClearInitialSlug={() => setPendingUniqueSlug(null)}
          onOpenSkill={handleOpenSkill}
        />
      )}
      {activeTab === 'mods' && <ModsView />}
      {activeTab === 'bases' && <BasesView onOpenSkill={handleOpenSkill} />}
      {activeTab === 'craft' && <CraftingView />}
      {activeTab === 'skills' && (
        <SkillsView
          initialSlug={pendingSkillSlug}
          onClearInitialSlug={() => setPendingSkillSlug(null)}
        />
      )}
      {activeTab === 'asc' && <AscendancyView />}
      {activeTab === 'anoint' && <AnointView />}
      {activeTab === 'monsters' && <EndgameView onOpenUnique={handleOpenUnique} />}
      {activeTab === 'logic' && <LogicEditorView />}
      {(activeTab === 'tree' || activeTab === 'timeless' || activeTab === 'bdcards') && (
        <EmptyState
          title={activeTab}
          description="This tab is mounted by its dedicated workbench module."
        />
      )}
    </div>
  );
}
