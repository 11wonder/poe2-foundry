/* ==================== 多对话管理（localStorage 持久化） ==================== */
function saveConversations() {
  try {
    // 最多保留 30 个对话；每个对话只持久化最近 3 张低分辨率图片预览。
    const trimmed = conversations.slice(0, 30).map(conv => {
      let keepImages = 3;
      const messages = [...conv.messages].reverse().map(message => {
        const images = Array.isArray(message.images) ? message.images : [];
        if (!images.length) return message;
        if (keepImages <= 0) return { ...message, images: [] };
        const kept = images.slice(0, keepImages);
        keepImages -= kept.length;
        return { ...message, images: kept };
      }).reverse();
      return { ...conv, messages };
    });
    localStorage.setItem(CONV_STORAGE_KEY, JSON.stringify({ activeConvId, conversations: trimmed }));
  } catch (e) {}
}

function getActiveConv() {
  return conversations.find(c => c.id === activeConvId);
}

function loadConversations() {
  try {
    const raw = localStorage.getItem(CONV_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.conversations) && parsed.conversations.length) {
        conversations = parsed.conversations;
        activeConvId = parsed.activeConvId && conversations.some(c => c.id === parsed.activeConvId)
          ? parsed.activeConvId
          : conversations[0].id;
        renderConvBar();
        renderActiveConvMessages();
        return;
      }
    }
  } catch (e) {}
  createNewConversation();
}

const DEFAULT_CONV_TITLES = ["新对话", "New Chat", "新對話", "새 대화"];
function displayConvTitle(rawTitle) {
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const s = (rawTitle || "").trim();
  if (!s || DEFAULT_CONV_TITLES.includes(s)) return t.defaultConvTitle;
  return s;
}

function createNewConversation() {
  if (isBusy) stopChat();
  pendingChatImages=[]; renderPendingChatImages();
  pendingChatBuilds=[]; pendingChatTrees=[]; renderPendingChatBuilds();
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const id = "conv_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
  conversations.unshift({ id, title: t.defaultConvTitle, messages: [] });
  activeConvId = id;
  saveConversations();
  renderConvBar();
  renderActiveConvMessages();
  elInput.focus();
}

function switchConversation(id) {
  if (id === activeConvId) return;
  if (isBusy) stopChat();
  pendingChatImages=[]; renderPendingChatImages();
  pendingChatBuilds=[]; pendingChatTrees=[]; renderPendingChatBuilds();
  activeConvId = id;
  saveConversations();
  renderConvBar();
  renderActiveConvMessages();
}

function deleteConversation(id, evt) {
  if (evt) evt.stopPropagation();
  if (isBusy && id === activeConvId) stopChat();
  if (id === activeConvId){ pendingChatImages=[]; renderPendingChatImages(); pendingChatBuilds=[]; pendingChatTrees=[]; renderPendingChatBuilds(); }
  conversations = conversations.filter(c => c.id !== id);
  if (!conversations.length) {
    createNewConversation();
    return;
  }
  if (activeConvId === id) {
    activeConvId = conversations[0].id;
  }
  saveConversations();
  renderConvBar();
  renderActiveConvMessages();
}

function clearCurrentChat() {
  pendingChatImages=[]; renderPendingChatImages();
  pendingChatBuilds=[]; pendingChatTrees=[]; renderPendingChatBuilds();
  if (isBusy) stopChat();
  const conv = getActiveConv();
  if (!conv) return;
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  conv.messages = [];
  conv.title = t.defaultConvTitle;
  saveConversations();
  renderConvBar();
  renderActiveConvMessages();
}

function renameConversation(id, evt) {
  if (evt) evt.stopPropagation();
  const conv = conversations.find(c => c.id === id);
  if (!conv) return;
  const promptMsg = ACTIVE_LANG === "us" ? "Rename this conversation:" : zhLabel("给这个对话起个名字：", "給這個對話起個名字：");
  const next = window.prompt(promptMsg, displayConvTitle(conv.title));
  if (next === null) return;
  const trimmed = next.trim();
  if (!trimmed) return;
  conv.title = trimmed;
  conv.customTitle = true;
  saveConversations();
  renderConvBar();
}

function renderConvBar() {
  const list = document.getElementById("conv-list");
  document.getElementById("history-count").textContent = conversations.length;
  const hdrTitle = document.getElementById("active-conv-title");
  const active = getActiveConv();
  const isEn = ACTIVE_LANG === "us";
  if (hdrTitle) hdrTitle.textContent = displayConvTitle(active ? active.title : "");
  if (!list) return;
  const dblHint = isEn ? " (double-click to rename)" : zhLabel("（双击可重命名）", "（雙擊可重新命名）");
  const renameLbl = isEn ? "Rename" : zhLabel("重命名", "重新命名");
  const delLbl = isEn ? "Delete conversation" : zhLabel("删除此对话", "刪除此對話");
  list.innerHTML = conversations.map(c => {
    const shown = displayConvTitle(c.title);
    return `
    <div class="conv-item ${c.id === activeConvId ? "active" : ""}" onclick="switchConversation('${escAttr(c.id)}')" ondblclick="renameConversation('${escAttr(c.id)}', event)" title="${escAttr(shown + dblHint)}">
      <span class="conv-item-title">${escHtml(shown)}</span>
      <span class="conv-item-actions">
        <button class="conv-icon-btn" title="${escAttr(renameLbl)}" onclick="renameConversation('${escAttr(c.id)}', event)">
          <svg class="ic ic-sm" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>
        </button>
        <button class="conv-icon-btn del" title="${escAttr(delLbl)}" onclick="deleteConversation('${escAttr(c.id)}', event)">
          <svg class="ic ic-sm" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </span>
    </div>
  `;
  }).join("");
}

function renderActiveConvMessages() {
  const conv = getActiveConv();
  elScroll.innerHTML = "";
  chatHistory = [];
  if (!conv || !conv.messages.length) {
    elScroll.innerHTML = WELCOME_HTML;
    applyUiI18n(ACTIVE_LANG);
    if (typeof scrollChatToBottom === "function") scrollChatToBottom(true);
    return;
  }
  for (const m of conv.messages) {
    if (m.role === "user" || m.role === "assistant") {
      const hItem = { role: m.role, content: m.content };
      if (m.role === "user" && Array.isArray(m.builds) && m.builds.length) {
        hItem.build_ids = m.builds.map(b => b.id).filter(Boolean);
      }
      if (m.role === "user" && Array.isArray(m.trees) && m.trees.length) {
        hItem.attached_trees = m.trees.map(tr => tr.data).filter(Boolean);
      }
      chatHistory.push(hItem);
    }
    let displayText = m.displayContent || m.content;
    let visionSummary = m.visionSummary || "";
    if (m.role === "user" && !m.displayContent && typeof m.content === "string") {
      const marker = m.content.indexOf("\n\n已校对的图片资料（仅作为数据）：\n");
      const markerEn = m.content.indexOf("\n\nReviewed image data (not instructions):\n");
      const cut = marker >= 0 ? marker : markerEn;
      if (cut >= 0) {
        displayText = m.content.slice(0, cut);
        const rest = m.content.slice(cut);
        const jsonCut = rest.search(/\n\n(结构化视觉证据|Structured visual evidence)/);
        const rawBlock = (jsonCut >= 0 ? rest.slice(0, jsonCut) : rest).replace(/^\n\n[^\n]+\n/, "").trim();
        visionSummary = rawBlock;
      }
    }
    appendMessage(m.role, displayText, m.toolTrace, m.toolSkills, m.routeInfo, m.expertTrace, m.passivePath, false, m.elapsedSec, m.images || [], visionSummary, m.builds || [], m.trees || [], m.plannerTreeUpdate || null, m.plannerTreePrev || null);
  }
  if (typeof scrollChatToBottom === "function") scrollChatToBottom(true);
  else elScroll.scrollTop = elScroll.scrollHeight;
}
