/* ---------- 方案与分享抽屉 + POE2_10_ 编解码 + 从卡片导入 ---------- */
function loadSavedTreePlans() {
  try {
    const raw = localStorage.getItem(TREE.plansKey);
    const list = raw ? JSON.parse(raw) : [];
    TREE.plans = Array.isArray(list) ? list.filter(p => p && p.id && p.data) : [];
  } catch (_) {
    TREE.plans = [];
  }
  if (!TREE.planName) {
    TREE.planName = (ACTIVE_LANG === "us" ? "New Plan " : zhLabel("新构筑 ", "新構築 ")) + (TREE.plans.length + 1);
  }
}

function persistSavedTreePlans() {
  try { localStorage.setItem(TREE.plansKey, JSON.stringify(TREE.plans)); } catch (_) {}
}

function saveCurrentTreePlan() {
  const isEn = ACTIVE_LANG === "us";
  const inp = treeEl("tree-plan-name");
  const name = ((inp && inp.value) || TREE.planName || "").trim() || ((isEn ? "New Plan " : zhLabel("新构筑 ", "新構築 ")) + (TREE.plans.length + 1));
  TREE.planName = name;
  const payload = treeBuildData();
  payload.name = name;
  const now = Date.now();
  let target = TREE.activePlanId ? TREE.plans.find(p => p.id === TREE.activePlanId) : null;
  if (target) {
    target.name = name;
    target.updatedAt = now;
    target.data = payload;
  } else {
    const id = "plan_" + now + "_" + Math.random().toString(36).slice(2, 6);
    TREE.activePlanId = id;
    TREE.plans.unshift({ id, name, updatedAt: now, data: payload });
    TREE.plans = TREE.plans.slice(0, 40);
  }
  persistSavedTreePlans();
  renderTreePlansDrawer();
  renderTreeHud();
  treeToast(isEn ? `Saved plan "${name}"` : (ACTIVE_LANG === "tw" ? `已儲存方案「${name}」` : `已保存方案「${name}」`));
}

function newTreePlan() {
  const isEn = ACTIVE_LANG === "us";
  TREE.activePlanId = "";
  TREE.planName = (isEn ? "New Plan " : zhLabel("新构筑 ", "新構築 ")) + (TREE.plans.length + 1);
  TREE.alloc = new Set(TREE.startId ? [TREE.startId] : []);
  TREE.set1 = new Set();
  TREE.set2 = new Set();
  TREE.set3 = new Set();
  TREE.attrChoices = {};
  TREE.jewelRadii = {};
  TREE.ascAlloc = new Set(TREE.ascStartId ? [TREE.ascStartId] : []);
  TREE.anointId = "";
  TREE.selectedId = null;
  TREE.wsMode = "main";
  treeOnBuildChanged();
  treeToast(isEn ? `Created "${TREE.planName}"` : `已新建空白方案「${TREE.planName}」`);
}

function loadTreePlan(id) {
  const plan = TREE.plans.find(p => p.id === id);
  if (!plan) return;
  TREE.activePlanId = plan.id;
  TREE.planName = plan.name || "";
  if (applyTreeBuild(plan.data)) {
    resetTreeView();
    renderTreePlansDrawer();
    treeToast(ACTIVE_LANG === "us" ? `Loaded "${plan.name}"` : (ACTIVE_LANG === "tw" ? `已切換方案「${plan.name}」` : `已切换方案「${plan.name}」`));
  }
}

function deleteTreePlan(id) {
  TREE.plans = TREE.plans.filter(p => p.id !== id);
  if (TREE.activePlanId === id) TREE.activePlanId = "";
  persistSavedTreePlans();
  renderTreePlansDrawer();
  renderTreeHud();
  treeToast(ACTIVE_LANG === "us" ? "Plan deleted" : zhLabel("已删除该方案", "已刪除該方案"));
}

function encodePoe210Code() {
  const opt = (TREE.classOptions || []).find(o => o.key === TREE.classOptionKey);
  const ascList = (opt && opt.ascendancies) || [];
  const ascObj = ascList.find(a => a.name === TREE.ascKey);
  const allMain = [...TREE.alloc].filter(id => id !== TREE.startId);
  const allAsc = [...TREE.ascAlloc].filter(id => id !== TREE.ascStartId);
  const jArr = [];
  for (const [jid, jcfg] of Object.entries(TREE.jewelRadii || {})) {
    if (jcfg && jcfg.enabled) jArr.push([jid, jcfg.size || "medium", jcfg.color || "#8ce06c", 1]);
  }
  const atObj = {};
  for (const [nid, ak] of Object.entries(TREE.attrChoices || {})) {
    if (TREE_ATTR_META[ak] && treeIsAllocated(nid)) atObj[nid] = ak;
  }
  const obj = {
    v: 1,
    name: TREE.planName || (ACTIVE_LANG === "us" ? "New Plan 1" : zhLabel("新构筑 1", "新構築 1")),
    c: (TREE.classOptionKey || "").toLowerCase(),
    a: ascObj ? (ascObj.id || ascObj.name) : (TREE.ascKey || ""),
    n: [...allMain, ...allAsc],
    w1: [...TREE.set1],
    w2: [...TREE.set2],
    r: TREE.anointId ? [TREE.anointId] : [],
    at: atObj,
    j: jArr,
    b: 0,
  };
  if (TREE.set3.size) obj.w3 = [...TREE.set3];
  return "POE2_10_" + treeB64Encode(JSON.stringify(obj));
}

function decodeAnyTreeCode(raw) {
  const txt = String(raw || "").trim();
  if (!txt) return null;
  // 1. Direct JSON (P2F or POE2_10_ decoded object)
  if (txt.startsWith("{")) {
    try { return normalizeImportedTreeObj(JSON.parse(txt)); } catch (_) { return null; }
  }
  // 2. POE2_10_ code or URL containing #POE2_10_...
  const m10 = txt.match(/POE2_10_([A-Za-z0-9_\-+/=]+)/);
  if (m10) {
    try { return normalizeImportedTreeObj(JSON.parse(treeB64Decode(m10[1]))); } catch (_) { return null; }
  }
  // 3. Legacy P2F #build=... URL or raw base64
  const mb = txt.match(/#build=([A-Za-z0-9_\-+/=]+)/);
  if (mb) {
    try { return normalizeImportedTreeObj(JSON.parse(treeB64Decode(mb[1]))); } catch (_) { return null; }
  }
  try { return normalizeImportedTreeObj(JSON.parse(treeB64Decode(txt))); } catch (_) { return null; }
}

function normalizeImportedTreeObj(obj) {
  if (!obj || typeof obj !== "object") return null;
  // Already P2F format
  if (obj.app === "poe2-foundry" || Array.isArray(obj.passives)) return obj;
  // POE2_10_ compact format
  if (Array.isArray(obj.n) || obj.c) {
    const cLow = String(obj.c || "").toLowerCase();
    const opt = (TREE.classOptions || []).find(o => String(o.key || "").toLowerCase() === cLow);
    const ascVal = String(obj.a || "");
    let ascName = "";
    if (opt && ascVal) {
      const aObj = (opt.ascendancies || []).find(a => a.id === ascVal || a.name === ascVal || (a.name && a.name.toLowerCase().includes(ascVal.toLowerCase())));
      if (aObj) ascName = aObj.name;
    }
    const passives = [];
    const ascPassives = [];
    for (const id of obj.n || []) {
      const sid = String(id);
      const node = TREE.nodes[sid];
      if (!node) continue;
      if (node.asc) {
        ascPassives.push(sid);
        if (!ascName) ascName = node.asc;
      } else {
        passives.push(sid);
      }
    }
    const jewelRadii = {};
    for (const row of obj.j || []) {
      if (Array.isArray(row) && row[0]) {
        jewelRadii[String(row[0])] = {
          size: treeNormalizeJewelSizeKey(row[1]),
          color: typeof row[2] === "string" ? row[2] : "#8ce06c",
          enabled: row[3] !== 0 && row[3] !== false,
        };
      }
    }
    return {
      app: "poe2-foundry",
      kind: "passive-build",
      version: 1,
      name: obj.name || "",
      class: opt ? (opt.name || opt.key) : (obj.c || ""),
      class_key: opt ? opt.key : "",
      class_start: opt ? opt.start : "",
      ascendancy: ascName,
      passives,
      ascendancy_passives: ascPassives,
      weapon_set_1: (obj.w1 || []).map(String),
      weapon_set_2: (obj.w2 || []).map(String),
      weapon_set_3: (obj.w3 || []).map(String),
      anoint: (Array.isArray(obj.r) && obj.r[0]) ? String(obj.r[0]) : "",
      attr_choices: (obj.at && typeof obj.at === "object") ? obj.at : {},
      jewel_radii: jewelRadii,
    };
  }
  return null;
}

function treeExportCopyCode() {
  const isEn = ACTIVE_LANG === "us";
  const code = encodePoe210Code();
  const box = treeEl("tree-code-box");
  if (box) { box.value = code; box.select(); }
  const done = () => treeToast(isEn ? "Build code generated & copied" : zhLabel("构筑代码已生成并复制到剪贴板", "構築程式碼已生成並複製到剪貼簿"));
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(code).then(done, () => treeToast(isEn ? "Build code generated (copy from box)" : zhLabel("构筑代码已生成，请手动复制", "構築程式碼已生成，請手動複製")));
  } else done();
}

function treeImportCodeBox() {
  const isEn = ACTIVE_LANG === "us";
  const box = treeEl("tree-code-box");
  const raw = (box && box.value || "").trim();
  if (!raw) {
    treeToast(isEn ? "Paste a POE2_10_ code or URL first" : zhLabel("请先粘贴构筑代码或链接", "請先貼上構築程式碼或連結"), true);
    return;
  }
  const parsed = decodeAnyTreeCode(raw);
  if (!parsed || !applyTreeBuild(parsed)) {
    treeToast(isEn ? "Invalid build code or unrecognized class" : zhLabel("构筑代码格式不对，或职业起点无法识别", "構築程式碼格式不對，或職業起點無法識別"), true);
    return;
  }
  if (parsed.name) TREE.planName = parsed.name;
  TREE.activePlanId = "";
  resetTreeView();
  renderTreePlansDrawer();
  treeToast(isEn ? "Build code imported!" : zhLabel("构筑代码已导入！", "構築程式碼已匯入！"));
}

async function toggleTreeCardPicker(forceOpen) {
  TREE.cardPickerOpen = typeof forceOpen === "boolean" ? forceOpen : !TREE.cardPickerOpen;
  const token=++BD_CARDS.treeEpoch;
  if (TREE.cardPickerOpen) {
    try {
      const resp = await fetch(apiUrl("/api/builds"));
      const data = await resp.json();
      if (token!==BD_CARDS.treeEpoch) return;
      TREE.cardPickerList = data.items || [];
    } catch (_) {
      if (token!==BD_CARDS.treeEpoch) return;
      TREE.cardPickerList = [];
    }
  }
  renderTreePlansDrawer();
}

async function openTreePlansCardPicker() {
  const box = treeEl("tree-canvas-box");
  if (!TREE.plansOpen) {
    TREE.plansOpen = true;
    if (box && box.clientWidth < 960 && TREE.sideOpen) {
      TREE.sideOpen = false;
      const side = treeEl("tree-side");
      if (side) side.classList.add("collapsed");
    }
    renderTreeHud();
  }
  await toggleTreeCardPicker(true);
}

async function importTreeFromBdCard(cardId) {
  const isEn = ACTIVE_LANG === "us";
  if (!cardId) return;
  const token=++BD_CARDS.treeEpoch;
  try {
    const resp = await fetch(apiUrl("/api/builds/" + encodeURIComponent(cardId)));
    if (!resp.ok) throw new Error(isEn ? "Load failed" : zhLabel("读取卡片失败", "讀取卡片失敗"));
    const rec = await resp.json();
    if (token!==BD_CARDS.treeEpoch) return;
    const tb = rec.snapshot && rec.snapshot.tree_build;
    if (!tb || !tb.class_start) {
      treeToast(isEn ? "This BD card has no passive tree data" : zhLabel("该角色卡片没有可导入的天赋树数据", "該角色卡片沒有可匯入的天賦樹資料"), true);
      return;
    }
    const label = (rec.note || "").trim() || (rec.snapshot.character && rec.snapshot.character.name) || "";
    TREE.activePlanId = "";
    if (label) TREE.planName = label;
    if (applyTreeBuild(tb)) {
      TREE.cardPickerOpen = false;
      resetTreeView();
      renderTreePlansDrawer();
      treeToast(isEn ? `Imported tree from "${label}"` : (ACTIVE_LANG === "tw" ? `已從角色卡片「${label}」匯入天賦樹` : `已从角色卡片「${label}」导入天赋树`));
    } else {
      treeToast(isEn ? "Failed to apply card passive tree" : zhLabel("卡片天赋树导入失败", "卡片天賦樹匯入失敗"), true);
    }
  } catch (err) {
    if (token!==BD_CARDS.treeEpoch) return;
    treeToast((isEn ? "Import failed: " : zhLabel("导入失败：", "匯入失敗：")) + err.message, true);
  }
}

function renderTreePlansDrawer() {
  const drawer = treeEl("tree-plans");
  const box = treeEl("tree-canvas-box");
  if (!drawer) return;
  const isEn = ACTIVE_LANG === "us";
  drawer.classList.toggle("collapsed", !TREE.plansOpen);
  if (box) {
    box.classList.toggle("has-plans-open", TREE.plansOpen && box.clientWidth >= 720);
    drawer.style.width = box.clientWidth < 700 ? Math.max(240, box.clientWidth - 20) + "px" : "";
  }
  const plansHtml = TREE.plans.length
    ? `<div class="tree-plan-list">` + TREE.plans.map(p => {
        const d = p.data || {};
        const mainCnt = (d.passives || []).length;
        const w1 = (d.weapon_set_1 || []).length;
        const w2 = (d.weapon_set_2 || []).length;
        const w3 = (d.weapon_set_3 || []).length;
        const pts = mainCnt + Math.max(w1, w2, w3);
        const sub = [d.ascendancy || d.class || d.class_key || "", `${pts} ${isEn ? "pts" : zhLabel("点", "點")}`].filter(Boolean).join(" · ");
        const isPlanAttached = pendingChatTrees.some(t => t.id === "plan_" + p.id);
        return `<div class="tree-plan-item${TREE.activePlanId === p.id ? " active" : ""}" onclick="loadTreePlan('${escAttr(p.id)}')">
          <div class="tree-plan-item-main">
            <div class="tree-plan-item-nm">${escHtml(p.name || (isEn ? "Untitled" : "未命名方案"))}</div>
            <div class="tree-plan-item-meta">${escHtml(sub)}</div>
          </div>
          <button type="button" class="tree-plan-chat${isPlanAttached ? " is-attached" : ""}" data-tree-plan-chat="${escAttr(p.id)}" title="${isEn ? "Attach this plan to chat" : zhLabel("将此方案导入对话", "將此方案匯入對話")}" onclick="event.stopPropagation();attachSavedPlanToChat('${escAttr(p.id)}')">${isPlanAttached ? (isEn ? "✓ Added" : zhLabel("✓ 已导入", "✓ 已匯入")) : (isEn ? "+ Chat" : zhLabel("+ 对话", "+ 對話"))}</button>
          <button type="button" class="tree-plan-del" title="${isEn ? "Delete plan" : zhLabel("删除方案", "刪除方案")}" onclick="event.stopPropagation();deleteTreePlan('${escAttr(p.id)}')">×</button>
        </div>`;
      }).join("") + `</div>`
    : `<div class="tree-empty">${isEn
        ? `Click <b>Save</b> above to store your current class, ascendancy, passives, weapon sets, and jewel radii locally.`
        : zhLabel(`点击上方「保存」即可本地保存当前职业、升华、加点、武器套与珠宝模拟，可随时新建和切换多个方案。`, `點選上方「儲存」即可本地儲存當前職業、昇華、加點、武器套與珠寶模擬，可隨時新建和切換多個方案。`)}</div>`;

  let pickerHtml = "";
  if (TREE.cardPickerOpen) {
    const cards = TREE.cardPickerList || [];
    pickerHtml = `<div class="tree-card-picker">` +
      (cards.length
        ? cards.map(c => {
            const dispName = (c.note || "").trim() || c.name || (isEn ? "Unnamed" : "未命名角色");
            const ascDisp = (isEn && c.ascendancy_en) ? c.ascendancy_en : (c.ascendancy || (isEn ? "Exile" : "流放者"));
            const av = c.avatar
              ? `<img class="tree-card-pick-av" src="${escAttr(c.avatar)}" alt="" />`
              : `<span class="tree-card-pick-fb">${escHtml((ascDisp || "?").slice(0, 1))}</span>`;
            return `<div class="tree-card-pick-row" onclick="importTreeFromBdCard('${escAttr(c.id)}')">
              ${av}
              <div class="tree-card-pick-info">
                <div class="tree-card-pick-nm">${escHtml(dispName)}</div>
                <div class="tree-card-pick-sub">${escHtml(ascDisp)} Lv.${escHtml(String(c.level || "?"))} · ${isEn ? "Passives" : zhLabel("天赋", "天賦")} ${escHtml(String(c.passives_count || 0))} + ${escHtml(String(c.ascendancy_count || 0))}</div>
              </div>
            </div>`;
          }).join("")
        : `<div class="tree-empty">${isEn ? "No saved Local BD Cards yet. Import one in Local BD Cards tab first." : zhLabel("暂无本地 BD 卡片，请先在右上角「本地 BD 卡片」导入角色。", "暫無本地 BD 卡片，請先在右上角「本地 BD 卡片」匯入角色。")}</div>`) +
      `</div>`;
  }

  drawer.innerHTML = `
    <div class="tree-plans-hdr">
      <strong>${isEn ? "Passive Plans" : zhLabel("天赋方案", "天賦方案")}</strong>
      <button type="button" onclick="toggleTreePlans()" title="${isEn ? "Collapse" : "收起"}">«</button>
    </div>
    <div class="tree-plans-body">
      <div class="tree-plan-bar">
        <input id="tree-plan-name" type="text" value="${escAttr(TREE.planName || "")}" placeholder="${isEn ? "Plan name" : zhLabel("输入方案名", "輸入方案名")}" oninput="TREE.planName=this.value" />
        <button type="button" class="btn" onclick="newTreePlan()">${isEn ? "New" : "新建"}</button>
        <button type="button" class="btn btn-gold-outline" onclick="saveCurrentTreePlan()">${isEn ? "Save" : zhLabel("保存", "儲存")}</button>
      </div>

      <div class="tree-plan-sec">
        <div class="tree-plan-sec-hd"><span>${isEn ? "Saved Plans" : zhLabel("已保存方案", "已儲存方案")}</span><em>${TREE.plans.length}</em></div>
        ${plansHtml}
      </div>

      <div class="tree-plan-sec">
        <div class="tree-plan-sec-hd"><span>${isEn ? "Import from BD Card" : zhLabel("从卡片导入", "從卡片匯入")}</span></div>
        <div style="font-size:11.5px;color:var(--muted);line-height:1.45">${isEn
          ? "Pick a saved Local BD Card to load its passive tree (class, ascendancy & weapon sets)."
          : zhLabel("选择本地 BD 卡片，直接导入该角色的天赋树（含职业、升华与武器套）。", "選擇本地 BD 卡片，直接匯入該角色的天賦樹（含職業、昇華與武器套）。")}</div>
        <button type="button" class="btn${TREE.cardPickerOpen ? " btn-gold-outline" : ""}" style="width:100%" onclick="toggleTreeCardPicker()">${TREE.cardPickerOpen ? (isEn ? "Hide BD Cards" : "收起卡片列表") : (isEn ? "Select Local BD Card" : zhLabel("从卡片导入", "從卡片匯入"))}</button>
        ${pickerHtml}
      </div>

      <details class="tree-help-details">
        <summary>${isEn ? "Shortcuts & Controls" : zhLabel("快捷键与操作说明", "快捷鍵與操作說明")}</summary>
        <ul class="tree-help-list">
          ${isEn ? `
            <li><b>Left-click node</b>: Allocate / refund along shortest path</li>
            <li><b>Right-click allocated +5 Attribute</b>: Cycle STR / DEX / INT</li>
            <li><b>Click Jewel Socket / Keystone</b>: Open circular / Controlled Metamorphosis ring / From Nothing (700) popup with remote allocation (click size again to cancel)</li>
            <li><b>Top Weapon Set bar</b>: Switch Main Q / Set I W / Set II E / Set III R (Master at Arms)</li>
            <li><b>Q / W / E / R</b>: Switch Main / Set I / Set II / Set III while the pointer is over the talent canvas</li>
            <li><b>Scroll</b> to zoom · <b>Drag</b> to pan · <b>Esc</b> to exit fullscreen</li>
          ` : zhLabel(`
            <li><b>左键点击节点</b>：沿最短路径一键加点 / 退点</li>
            <li><b>右键点击已点属性小点（+5 能力）</b>：快速循环切换 力量 / 敏捷 / 智慧</li>
            <li><b>点击珠宝插槽 / 基石天赋</b>：原地弹出圆形范围、受控蜕变（8 档环形·隔空加点）或「从无到有（700·隔空加点）」小窗，再次点击同档位即可撤回</li>
            <li><b>画布上方武器套条</b>：自由切换 主干 Q / 一号武器 W / 二号武器 E / 三号武器 R（武器大师专属）</li>
            <li><b>Q / W / E / R</b>：鼠标在天赋画布内时，切换 主干 / 一号武器 / 二号武器 / 三号武器</li>
            <li><b>滚轮缩放</b> · <b>拖拽平移</b> · <b>Esc</b> 退出全屏或清空搜索</li>
          `, `
            <li><b>左鍵點選節點</b>：沿最短路徑一鍵加點 / 退點</li>
            <li><b>右鍵點選已點屬性小點（+5 能力）</b>：快速迴圈切換 力量 / 敏捷 / 智慧</li>
            <li><b>點選珠寶插槽 / 基石天賦</b>：原地彈出圓形範圍、受控蛻變（8 檔環形·隔空加點）或「從無到有（700·隔空加點）」小窗，再次點選同檔位即可撤回</li>
            <li><b>畫布上方武器套條</b>：自由切換 主幹 / 一號武器 / 二號武器 / 三號武器（武器大師專屬）</li>
            <li><b>滾輪縮放</b> · <b>拖拽平移</b> · <b>Esc</b> 退出全螢幕或清空搜尋</li>
          `)}
        </ul>
      </details>
    </div>
  `;
}
