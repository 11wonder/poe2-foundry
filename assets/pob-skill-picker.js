/* Skill-group editor: local presentation only; PoB source and atlas stay server-side. */
window.PobSkillPicker = function (dialog, body, submit, {data, selected, en, request, save}) {
  const t = (cn, us) => en ? us : cn;
  const el = (tag, text, cls) => Object.assign(document.createElement(tag), {textContent: text == null ? '' : String(text), className: cls || ''});
  const button = (where, text, click, cls = 'psp-button') => {
    const b = el('button', text, cls); b.type = 'button'; if (click) b.onclick = click; where.append(b); return b;
  };
  const control = (where, label, tag = 'input') => {
    const row = el('label', label, 'psp-field'), input = el(tag); row.append(input); where.append(row); return input;
  };
  const number = (where, label, value) => {
    const input = control(where, label); input.type = 'number'; input.min = '1'; input.max = '100'; input.step = '1';
    input.required = true; input.value = value == null ? 1 : value; return input;
  };
  const quality = (where, value) => {
    const input = control(where, t(zhLabel('品质 %', '品質 %'), 'Quality %')); input.type = 'number'; input.min = '0'; input.max = '100'; input.step = '1';
    input.required = true; input.value = value == null ? 0 : value; return input;
  };
  const enabled = (where, value) => {
    const row = el('label', '', 'psp-check'), input = el('input'); input.type = 'checkbox'; input.checked = value !== false;
    row.append(input, document.createTextNode(t(zhLabel('启用', '啟用'), 'Enabled'))); where.append(row); return input;
  };
  const gemName = gem => en ? (gem.english_name || gem.name || '') : (gem.name || gem.english_name || '');
  const groupName = group => {
    const display = group.display;
    if (display && !Array.isArray(display) && typeof display === 'object') return en ? (display.en || display.english_name || display.name || group.label || '') : (display.zh || display.name || display.cn || group.label || '');
    return (en && group.label_en) || group.label || '';
  };
  const safeIcon = icon => typeof icon === 'string' && /^\/(?:[a-z0-9_-]+\/)*[a-z0-9_.-]+\.(?:png|webp|jpe?g|gif|svg)$/i.test(icon) && !icon.includes('..');
  function title(where, gem, fallback) {
    const head = el('div', '', 'psp-title'), caption = el('div');
    if (safeIcon(gem?.icon)) { const img = el('img'); img.src = gem.icon; img.alt = ''; head.append(img); }
    caption.append(el('strong', gemName(gem) || fallback));
    if (en && gem?.name && gem.english_name && gem.name !== gem.english_name) caption.append(el('small', gem.name));
    head.append(caption); where.append(head);
  }
  const alert = dialog.querySelector('[role=alert]');
  const manager = el('div', '', 'psp-manager'), editor = el('div', '', 'psp-editor');
  body.append(manager, editor);
  const groups = Array.isArray(data?.groups) ? data.groups : [];
  const edits = new Map();
  let epoch = 0, atlasEpoch = 0, busy = false;

  function message(text) { if (alert) alert.textContent = text || ''; }
  function fail(err) { message(err && err.message ? err.message : String(err || t(zhLabel('操作失败，请重试。', '操作失敗，請重試。'), 'Operation failed. Please try again.'))); }
  function setBusy(value) {
    busy = value; submit.disabled = value || !edits.size; body.setAttribute('aria-busy', value ? 'true' : 'false');
    body.inert = value; if (!value) updateSubmit();
  }
  function updateSubmit() {
    submit.hidden = !edits.size; submit.disabled = busy || !edits.size;
    submit.textContent = t(zhLabel('保存宝石修改', '儲存寶石修改'), 'Save gem changes');
  }
  function parseSelection() {
    if (typeof selected !== 'string') return null;
    const match = /^(\d+):(\d+)$/.exec(selected); if (!match) return null;
    return {group: Number(match[1]), gem: Number(match[2])};
  }
  function gemKey(group, gem) { return `${group}:${gem}`; }
  function findGem(group, gem) {
    return groups[group]?.gems?.[gem] || groups[group]?.gems?.find(item => item.index === gem);
  }
  function currentValues(entry) {
    const level = entry.level.valueAsNumber, q = entry.quality.valueAsNumber, on = entry.enabled.checked;
    if (!Number.isInteger(level) || level < 1 || level > 100) throw Error(t(zhLabel('等级须为 1–100 的整数。', '等級須為 1–100 的整數。'), 'Level must be a whole number from 1 to 100.'));
    if (!Number.isInteger(q) || q < 0 || q > 100) throw Error(t(zhLabel('品质须为 0–100 的整数。', '品質須為 0–100 的整數。'), 'Quality must be a whole number from 0 to 100.'));
    return {level, quality: q, enabled: on};
  }
  function operation() {
    if (busy) throw Error(t(zhLabel('正在保存，请稍候。', '正在儲存，請稍候。'), 'Saving in progress. Please wait.'));
    if (!edits.size) return null;
    const changes=[];
    for(const entry of edits.values()){
      const values=currentValues(entry);
      if(Object.entries(values).some(([key,value])=>value!==entry.original[key]))
        changes.push({kind:'gem',group:entry.group,gem:entry.gem,...values});
    }
    if(!changes.length)return null;
    return changes.length===1?changes[0]:{kind:'gem_values',changes};
  }
  async function persist(op, focus) {
    if (busy) return;
    if (!op) { message(t(zhLabel('没有需要保存的修改。', '沒有需要儲存的修改。'), 'There are no changes to save.')); return; }
    if(edits.size && !['gem','gem_values'].includes(op.kind)) {
      message(t(zhLabel('请先保存或取消尚未提交的宝石修改。', '請先儲存或取消尚未提交的寶石修改。'),'Save or discard pending gem changes first.'));
      return;
    }
    message(''); setBusy(true);
    try {
      await save(op);
      if (op.kind === 'gem') {
        const saved = [...edits.values()].find(entry => entry.group === op.group && entry.gem === op.gem);
        edits.delete(gemKey(op.group, op.gem)); saved?.onChange();
      }else if(op.kind==='gem_values'){for(const entry of [...edits.values()]){edits.delete(gemKey(entry.group,entry.gem));entry.onChange();}}
    } catch (err) { fail(err); }
    finally { setBusy(false); if (focus?.isConnected) focus.focus(); }
  }
  function record(entry) {
    try {
      const values = currentValues(entry);
      const changed = Object.entries(values).some(([key, value]) => value !== entry.original[key]);
      if (changed) edits.set(gemKey(entry.group, entry.gem), entry); else edits.delete(gemKey(entry.group, entry.gem));
      message('');
    } catch (err) {
      // Keep the edit pending so submitting surfaces the initial-value error instead of silently discarding it.
      edits.set(gemKey(entry.group, entry.gem), entry); message('');
    }
    updateSubmit();
  }
  function gemRow(group, groupIndex, gem, gemIndex) {
    const groupId = group.index ?? groupIndex + 1, gemId = gem.index ?? gemIndex;
    const row = el('article', '', 'psp-gem'); row.dataset.group = groupIndex; row.dataset.gem = gemIndex;
    const head = el('header', '', 'psp-gem-head'); title(head, gem, gem.role === 'support' ? t(zhLabel('辅助宝石', '輔助寶石'), 'Support gem') : t(zhLabel('技能宝石', '技能寶石'), 'Skill gem'));
    const role = el('small', gem.role === 'support' ? t(zhLabel('辅助', '輔助'), 'Support') : t(zhLabel('主动', '主動'), 'Active'), 'psp-badge'); head.append(role);
    const fields = el('div', '', 'psp-gem-fields');
    const entry = {group: groupId, gem: gemId, original: {level: gem.level ?? 1, quality: gem.quality ?? 0, enabled: gem.enabled !== false}};
    entry.level = number(fields, t(zhLabel('等级', '等級'), 'Level'), entry.original.level);
    entry.quality = quality(fields, entry.original.quality);
    entry.enabled = enabled(fields, entry.original.enabled);
    for (const input of [entry.level, entry.quality, entry.enabled]) input.addEventListener('input', () => record(entry));
    const actions = el('div', '', 'psp-row-actions'), apply = button(actions, t(zhLabel('应用修改', '應用修改'), 'Apply changes'), () => {
      const key = gemKey(groupId, gemId);
      if (!edits.has(key)) return;
      try { persist(operation(),apply); } catch(err) { fail(err); }
    });
    apply.hidden = true;
    button(actions, t(zhLabel('从图鉴替换', '從圖鑑替換'), 'Replace from atlas'), () => openAtlas('replace_gem', groupIndex, gemIndex));
    if (gem.role === 'support') button(actions, t(zhLabel('删除辅助', '刪除輔助'), 'Remove support'), () => persist({kind: 'remove_support', group: groupId, gem: gemId}, actions.querySelector('button')), 'psp-button is-danger');
    const updateApply = () => { apply.hidden = !edits.has(gemKey(groupId, gemId)); };
    entry.onChange = updateApply;
    entry.level.addEventListener('input', updateApply); entry.quality.addEventListener('input', updateApply); entry.enabled.addEventListener('input', updateApply);
    row.append(head, fields, actions);
    return row;
  }
  function renderManager() {
    manager.hidden = false;
    manager.replaceChildren(); editor.replaceChildren(); ++atlasEpoch;
    const intro = el('p', t(zhLabel('管理当前技能套。改动已有宝石后保存；图鉴、增删与主组操作立即保存。', '管理當前技能套。改動已有寶石後儲存；圖鑑、增刪與主組操作立即儲存。'), 'Manage the active skill set. Save edits to existing gems; atlas, add/remove and primary-group actions save immediately.'), 'psp-intro');
    manager.append(intro);
    if (!groups.length) manager.append(el('p', t(zhLabel('当前技能套为空，可添加主动或辅助宝石。', '當前技能套為空，可新增主動或輔助寶石。'), 'This skill set is empty. Add an active or support gem.'), 'psp-empty'));
    const selection = parseSelection();
    const selectedArrayGroup = selection ? groups.findIndex(group => (group.index ?? groups.indexOf(group) + 1) === selection.group) : -1;
    groups.forEach((group, groupIndex) => {
      const card = el('section', '', 'psp-group' + (group.enabled === false ? ' is-disabled' : '')); card.dataset.group = groupIndex;
      const head = el('header', '', 'psp-group-head'), caption = el('div');
       caption.append(el('h3', `${t(zhLabel('技能组', '技能組'), 'Skill group')} ${(group.index ?? groupIndex) + 1}${groupName(group) ? ' · '+groupName(group) : ''}`));
      const badges = el('div', '', 'psp-badges');
      if (group.primary) badges.append(el('span', t(zhLabel('主组', '主組'), 'Primary'), 'psp-badge is-primary'));
      if (group.enabled === false) badges.append(el('span', t('已停用', 'Disabled'), 'psp-badge'));
      if (group.protected) badges.append(el('span', t(zhLabel('只读', '只讀'), 'Read-only'), 'psp-badge'));
      caption.append(badges); head.append(caption);
      const actions = el('div', '', 'psp-group-actions');
      if (!group.primary && group.gems.some(gem=>gem.role==='active')) {
        const primary=button(actions,t(zhLabel('设为主组', '設為主組'),'Set as primary'),event=>
          persist({kind:'primary_group',group:group.index??groupIndex+1},event.currentTarget));
        primary.dataset.action='primary-group';
      }
      if (!group.protected) {
        button(actions, t(zhLabel('删除组', '刪除組'), 'Delete group'), () => {
          if (!window.confirm(t(zhLabel('删除整个技能组？可用撤销恢复。', '刪除整個技能組？可用撤銷恢復。'), 'Delete this skill group? You can undo the change.'))) return;
          return persist({kind: 'remove_group', group: group.index ?? groupIndex + 1}, card);
        }, 'psp-button is-danger');
      }
      card.append(head, actions);
      const gems = el('div', '', 'psp-gems');
      for (const [gemIndex, gem] of (group.gems || []).entries()) {
        const row = gemRow(group, groupIndex, gem, gemIndex);
        if (group.protected) {
          row.querySelectorAll('input,button').forEach(input => { input.disabled = true; });
        }
        gems.append(row);
      }
      card.append(gems);
      if (!group.protected) {
        const add = button(card, t(zhLabel('＋ 添加辅助', '＋ 新增輔助'), '+ Add support'), () => openAtlas('add_support', groupIndex), 'psp-button is-add');
        add.dataset.group = groupIndex;
      }
      manager.append(card);
    });
    const addGroup=button(intro,t(zhLabel('＋ 新增技能组', '＋ 新增技能組'),'+ New skill group'),()=>openAtlas('add_group'),'psp-button is-add');
    addGroup.dataset.action='add-group';
    if (selection) {
      const selectedGroup = groups[selectedArrayGroup];
      const selectedArrayGem = selectedGroup?.gems?.findIndex(gem => (gem.index ?? selectedGroup.gems.indexOf(gem)) === selection.gem) ?? -1;
      const target = selectedArrayGroup < 0 || selectedArrayGem < 0 ? null : manager.querySelector(`[data-group="${selectedArrayGroup}"] [data-gem="${selectedArrayGem}"]`);
      if (target) {
        target.classList.add('is-selected'); target.scrollIntoView({block: 'nearest'});
        const heading = target.querySelector('h3,strong') || target; heading.setAttribute('tabindex', '-1'); heading.focus({preventScroll: true});
      }
    }
    updateSubmit();
  }
  function atlasHeader(mode, targetGroup) {
    const title = el('h3', mode === 'add_group' ? t(zhLabel('新增技能组', '新增技能組'), 'New skill group') : mode === 'add_support' ? t(zhLabel('添加辅助宝石', '新增輔助寶石'), 'Add support gem') : t(zhLabel('从图鉴替换宝石', '從圖鑑替換寶石'), 'Replace gem from atlas'));
    const back = button(editor, t('← 返回技能套', '← Back to skill set'), () => {
      ++atlasEpoch; renderManager();
      const groupCard = targetGroup == null ? null : manager.querySelector(`[data-group="${targetGroup}"]`);
      if (groupCard) { groupCard.scrollIntoView({block: 'nearest'}); groupCard.setAttribute('tabindex', '-1'); groupCard.focus({preventScroll: true}); }
    });
    editor.append(back, title); back.focus();
  }
  function openAtlas(mode, groupIndex, gemIndex) {
    if (busy) return;
    if(edits.size) {message(t(zhLabel('请先保存或取消尚未提交的宝石修改。', '請先儲存或取消尚未提交的寶石修改。'),'Save or discard pending gem changes first.'));return;}
    const group = groups[groupIndex], oldGem = mode === 'replace_gem' ? findGem(groupIndex, gemIndex) : null;
    if (mode === 'replace_gem' && (!group || group.protected || !oldGem)) return;
    if ((mode === 'add_support' || mode === 'replace_gem') && group?.protected) return;
    manager.hidden = true; editor.replaceChildren(); message('');
    atlasHeader(mode, groupIndex);
    const filters = el('div', '', 'psp-filters'), query = control(filters, t(zhLabel('搜索宝石', '搜尋寶石'), 'Search gems'));
    query.type = 'search'; query.maxLength = 100; query.placeholder = t('中文名、英文名或效果', 'Chinese, English or effect text');
    const roleValue = mode === 'add_group' ? 'active' : mode === 'add_support' ? 'support' : oldGem.role === 'support' ? 'support' : 'active';
    const role = control(filters, t(zhLabel('类型', '型別'), 'Type'), 'select'); role.add(new Option(t(zhLabel('主动与增益', '主動與增益'), 'Active & aura'), 'active')); role.add(new Option(t(zhLabel('辅助', '輔助'), 'Support'), 'support'));
    role.value = roleValue; if (mode === 'add_support') role.disabled = true;
    const searchButton = button(filters, t(zhLabel('搜索', '搜尋'), 'Search'), () => search(0)); searchButton.classList.add('psp-search-button');
    editor.append(filters);
    const layout = el('div', '', 'psp-atlas-layout'), results = el('div', '', 'psp-results'), preview = el('div', '', 'psp-preview');
    layout.append(results, preview); editor.append(layout);
    preview.textContent = t(zhLabel('选择一颗宝石以预览并设置数值。', '選擇一顆寶石以預覽並設定數值。'), 'Select a gem to preview it and set its values.');
    let offset = 0, total = 0, chosen = null, timer = 0, previewVersion = 0;
    function showPreview(item) {
      chosen = item; const version = ++previewVersion; preview.replaceChildren(); title(preview, item);
      preview.append(el('p', item.description || '', 'psp-description'));
      const fields = el('div', '', 'psp-preview-fields');
      const level = number(fields, t(zhLabel('等级', '等級'), 'Level'), oldGem?.level ?? 1), q = quality(fields, oldGem?.quality ?? 0), on = enabled(fields, oldGem?.enabled !== false);
      const submitGem = button(preview, mode === 'add_group' ? t(zhLabel('新增技能组', '新增技能組'), 'Create skill group') : mode === 'add_support' ? t(zhLabel('添加辅助', '新增輔助'), 'Add support') : t(zhLabel('替换宝石', '替換寶石'), 'Replace gem'), async () => {
        if (!chosen || version !== previewVersion) return;
        let values; try { values = currentValues({level, quality: q, enabled: on}); } catch (err) { fail(err); return; }
        const op = {kind: mode, ...values};
        if (mode === 'replace_gem') { op.group = group.index ?? groupIndex + 1; op.gem = oldGem.index ?? gemIndex; op.id = item.id; }
        else if (mode === 'add_support') { op.group = group.index ?? groupIndex + 1; op.id = item.id; }
        else { op.id = item.id; }
        await persist(op, submitGem);
      }, 'psp-button is-primary');
      submitGem.dataset.action = 'save-atlas';
      preview.append(fields, submitGem);
      results.querySelectorAll('.psp-result').forEach(node => { const active = node === results.querySelector(`[data-result-index="${results.dataset.selectedIndex || ''}"]`); node.classList.toggle('is-selected', active); node.setAttribute('aria-pressed', String(active)); });
    }
    async function search(nextOffset = 0) {
      const ticket = ++atlasEpoch, requestToken = ++epoch;
      clearTimeout(timer); searchButton.disabled = true; results.setAttribute('aria-busy', 'true');
      if (!nextOffset) {
        chosen=null; delete results.dataset.selectedIndex;
        preview.textContent=t(zhLabel('选择一颗宝石以预览并设置数值。', '選擇一顆寶石以預覽並設定數值。'),'Select a gem to preview it and set its values.');
        results.textContent=t(zhLabel('搜索中…', '搜尋中…'),'Searching…');
      }
      try {
        const page = await request('gem_search', {role: role.value, query: query.value.trim(), offset: nextOffset});
        if (ticket !== atlasEpoch || requestToken !== epoch) return;
        const items = Array.isArray(page?.items) ? page.items : [];
        if (!nextOffset) results.replaceChildren(); else results.querySelector('.psp-more')?.remove();
        offset = nextOffset; total = offset;
        if (!items.length && !nextOffset) results.textContent = t(zhLabel('没有匹配的宝石。', '沒有匹配的寶石。'), 'No matching gems.');
        for (const item of items) {
          const result = button(results, '', () => {
            results.dataset.selectedIndex = String(Number(result.dataset.resultIndex)); showPreview(item);
            const firstField = preview.querySelector('input,select'); if (firstField) firstField.focus();
          }, 'psp-result');
          result.dataset.resultIndex = String(total++); result.setAttribute('aria-pressed', 'false');
          title(result, item);
          if (item.description) result.append(el('small', item.description, 'psp-result-description'));
        }
        if (page?.more) {
          const more = button(results, t(zhLabel('加载更多', '載入更多'), 'Load more'), () => search(offset + items.length), 'psp-button psp-more');
          more.dataset.more = 'true';
        }
      } catch (err) { if (ticket === atlasEpoch) { results.replaceChildren(); fail(err); } }
      finally { if (ticket === atlasEpoch) { searchButton.disabled = false; results.removeAttribute('aria-busy'); } }
    }
    query.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => search(0), 250); });
    query.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); clearTimeout(timer); search(0); } });
    role.addEventListener('change', () => search(0));
    search(0);
  }
  submit.onclick = async () => {
    let op; try { op = operation(); } catch (err) { fail(err); return; }
    if (!op) { message(t(zhLabel('没有需要保存的修改。', '沒有需要儲存的修改。'), 'There are no changes to save.')); return; }
    const entry = edits.get(gemKey(op.group, op.gem));
    await persist(op, entry?.level);
  };
  body.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !submit.hidden && !submit.disabled) { event.preventDefault(); submit.click(); }
  });
  renderManager();
  updateSubmit();
  return operation;
};
