async function ensureBdGraph() {
  if (TREE && TREE.loaded && TREE.nodes && Object.keys(TREE.nodes).length) {
    return { nodes: TREE.nodes, edges: TREE.edges || [], group_centers: TREE.groupCenters || {} };
  }
  if (BD_CARDS.graph) return BD_CARDS.graph;
  const valid=BD_CARDS.ticket();
  const data = await getCatalogJson("/api/passive_graph");
  if (!valid()) return null;
  BD_CARDS.graph = { nodes: data.nodes || {}, edges: data.edges || [], group_centers: data.group_centers || {} };
  return BD_CARDS.graph;
}

function _bdNodeRole(tv, id) {
  if (id === tv.startId) return "start";
  if (id === tv.ascStartId) return "asc_start";
  if (tv.mode === "set1" && tv.set1.has(id)) return "set1";
  if (tv.mode === "set2" && tv.set2.has(id)) return "set2";
  if (tv.mode === "set3" && tv.set3.has(id)) return "set3";
  if (tv.set1.has(id)) return "set1";
  if (tv.set2.has(id)) return "set2";
  if (tv.set3.has(id)) return "set3";
  if (tv.ascAlloc.has(id)) return "asc";
  if (tv.mainAlloc.has(id)) return "shared";
  return "unalloc";
}

function _bdRoleMeta(role) {
  const isEn = ACTIVE_LANG === "us";
  switch (role) {
    case "set1": return { label: isEn ? "Weapon Set I" : zhLabel("第一套武器天赋 (Set I)", "第一套武器天賦 (Set I)"), color: "#ff5c57" };
    case "set2": return { label: isEn ? "Weapon Set II" : zhLabel("第二套武器天赋 (Set II)", "第二套武器天賦 (Set II)"), color: "#2ee59d" };
    case "set3": return { label: isEn ? "Weapon Set III" : zhLabel("第三套武器天赋 (Set III)", "第三套武器天賦 (Set III)"), color: "#56CCF2" };
    case "asc": return { label: isEn ? "Ascendancy" : zhLabel("升华天赋", "昇華天賦"), color: "#b388ff" };
    case "asc_start": return { label: isEn ? "Ascendancy Start" : zhLabel("升华起点", "昇華起點"), color: "#b388ff" };
    case "shared": return { label: isEn ? "Shared Trunk" : zhLabel("共用主干天赋", "共用主幹天賦"), color: "#e5b968" };
    case "start": return { label: isEn ? "Class Start" : zhLabel("职业起点", "職業起點"), color: "#f6d58b" };
    default: return { label: isEn ? "Unallocated" : zhLabel("未点亮节点", "未點亮節點"), color: "#8B92A0" };
  }
}

function _bdIsRoleActive(mode, role) {
  if (role === "unalloc") return false;
  if (mode === "all") return true;
  if (mode === "set1") return role === "shared" || role === "start" || role === "set1" || role === "asc" || role === "asc_start";
  if (mode === "set2") return role === "shared" || role === "start" || role === "set2" || role === "asc" || role === "asc_start";
  if (mode === "set3") return role === "shared" || role === "start" || role === "set3" || role === "asc" || role === "asc_start";
  if (mode === "diff") return role === "set1" || role === "set2" || role === "set3";
  if (mode === "asc") return role === "asc" || role === "asc_start";
  return true;
}

async function initBdStarMap(snapshot) {
  const canvas = document.getElementById("bd-tree-canvas");
  if (!canvas) return;
  const graph = await ensureBdGraph();
  if (!graph || canvas !== document.getElementById("bd-tree-canvas")) return;

  document.getElementById("bd-asc-art").hidden = true;
  const tb = snapshot.tree_build || {};
  const set1 = new Set((tb.weapon_set_1 || []).map(String));
  const set2 = new Set((tb.weapon_set_2 || []).map(String));
  const set3 = new Set((tb.weapon_set_3 || []).map(String));
  const mainAlloc = new Set((tb.passives || []).map(String));
  const ascAlloc = new Set((tb.ascendancy_passives || []).map(String));
  const startId = tb.class_start ? String(tb.class_start) : "";
  const ascStartId = tb.ascendancy_start ? String(tb.ascendancy_start) : "";
  if (startId) mainAlloc.add(startId);
  if (ascStartId) ascAlloc.add(ascStartId);
  for (const id of set1) mainAlloc.add(id);
  for (const id of set2) mainAlloc.add(id);
  for (const id of set3) mainAlloc.add(id);

  // Separate main nodes & map allocated ascendancy cluster neatly into center medallion (0,0)
  const pos = {};
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const mainNodes = [];
  const ascNodes = [];
  const ascGroups = {};
  for (const [id, n] of Object.entries(graph.nodes)) {
    if (!n.asc) {
      mainNodes.push(n);
      pos[id] = { x: n.x, y: n.y, asc: false, n };
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    } else if (ascAlloc.has(id) || (tb.ascendancy && n.asc === tb.ascendancy)) {
      ascNodes.push(n);
    }
  }
  const cx = (minX + maxX) / 2 || 0;
  const cy = (minY + maxY) / 2 || 0;
  if (ascNodes.length) {
    let ax = 0, ay = 0;
    for (const n of ascNodes) { ax += n.x; ay += n.y; }
    ax /= ascNodes.length; ay /= ascNodes.length;
    const ascScale = 0.72;
    for (const n of ascNodes) {
      pos[n.id] = { x: cx + (n.x - ax) * ascScale, y: cy + (n.y - ay) * ascScale, asc: true, n };
    }
    for (const [gid, cxy] of Object.entries(graph.group_centers || {})) {
      ascGroups[gid] = [cx + (cxy[0] - ax) * ascScale, cy + (cxy[1] - ay) * ascScale];
    }
  }

  BD_CARDS.treeView = {
    snapshot, graph, pos, mainNodes, ascNodes, ascGroups,
    mainAlloc, ascAlloc, set1, set2, set3, startId, ascStartId,
    bounds: { minX, maxX, minY, maxY, cx, cy },
    mode: "all", showBg: true, search: "", searchHits: new Set(),
    tx: 0, ty: 0, scale: 1, selectedId: null,
    dragging: false, moved: false, lx: 0, ly: 0,
  };
  renderBdTreeSide();
  bdFitStarView("allocated");

  canvas.onwheel = (ev) => {
    ev.preventDefault();
    const tv = BD_CARDS.treeView;
    if (!tv) return;
    const rect = canvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const factor = ev.deltaY < 0 ? 1.18 : 1 / 1.18;
    const ns = Math.max(0.015, Math.min(0.45, tv.scale * factor));
    const ratio = ns / tv.scale;
    tv.tx = mx - (mx - tv.tx) * ratio;
    tv.ty = my - (my - tv.ty) * ratio;
    tv.scale = ns;
    drawBdStarMap();
  };
  canvas.onmousedown = (ev) => {
    const tv = BD_CARDS.treeView;
    if (!tv) return;
    tv.dragging = true; tv.moved = false; tv.lx = ev.clientX; tv.ly = ev.clientY;
  };
  window.addEventListener("mouseup", () => { if (BD_CARDS.treeView) BD_CARDS.treeView.dragging = false; });
  canvas.onclick = (ev) => {
    const tv = BD_CARDS.treeView;
    if (!tv || tv.moved) return;
    const hit = _bdHitTestStar(canvas, tv, ev);
    tv.selectedId = hit ? hit.n.id : null;
    renderBdTreeSide();
    drawBdStarMap();
  };
  canvas.onmousemove = (ev) => {
    const tv = BD_CARDS.treeView;
    if (!tv) return;
    if (tv.dragging) {
      const dx = ev.clientX - tv.lx, dy = ev.clientY - tv.ly;
      if (Math.hypot(dx, dy) > 3) tv.moved = true;
      tv.tx += dx; tv.ty += dy;
      tv.lx = ev.clientX; tv.ly = ev.clientY;
      drawBdStarMap();
      return;
    }
    const best = _bdHitTestStar(canvas, tv, ev);
    if (best && best.n.n) {
      const rm = _bdRoleMeta(_bdNodeRole(tv, best.n.id));
      showBdNodeTooltip(ev, best.n.n, best.n.s, `${rm.label} · ${best.n.t || ""}`, rm.color);
    } else {
      hideBdTooltip();
    }
  };
  canvas.onmouseleave = hideBdTooltip;
}

function _bdHitTestStar(canvas, tv, ev) {
  const rect = canvas.getBoundingClientRect();
  const wx = (ev.clientX - rect.left - tv.tx) / tv.scale;
  const wy = (ev.clientY - rect.top - tv.ty) / tv.scale;
  const hitR = Math.max(115, 12 / tv.scale);
  let best = null, bestD = hitR * hitR;
  const art = tv.mode === "asc" && tv.ascArt;
  const positions = art ? art.pos : tv.pos;
  for (const id of Object.keys(positions)) {
    const p = positions[id];
    if (art && !tv.showBg && !tv.ascAlloc.has(id) && id !== tv.ascStartId) continue;
    if (tv.mode === "asc" && !p.asc) continue;
    const dx = p.x - wx, dy = p.y - wy;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD) { bestD = d2; best = p; }
  }
  return best;
}

async function bdLoadAscArt(tv) {
  if (tv.ascArt || tv.loadingArt) return;
  tv.loadingArt = true;
  try {
    const [items, sprites] = await Promise.all([
      ASC_LIST.length ? ASC_LIST : getCatalogJson("/api/ascendancies").then(d => d.items),
      ensureAscAtlas()
    ]);
    const a = items.find(v => v.start.id === tv.ascStartId)
      || items.find(v => v.tree_name === tv.snapshot.tree_build?.ascendancy)
      || items.find(v => v.nodes.some(n => tv.ascAlloc.has(n.id)));
    if (!a?.art_web_path || !sprites.img?.naturalWidth) return;
    const art = new Image();
    art.src = a.art_web_path;
    await art.decode();
    const layer = document.getElementById("bd-asc-art");
    if (!layer || tv !== BD_CARDS.treeView) return;
    const band = a.nodes.find(n => n.warband && tv.ascAlloc.has(n.id))?.warband
      || a.nodes.find(n => n.warband)?.warband || "";
    const {nodes, points, svg} = ascArtwork(a, band, "bd-asc");
    layer.style.backgroundImage = 'url("' + a.art_web_path + '")';
    layer.innerHTML = svg;
    const lit = id => id === a.start.id || tv.ascAlloc.has(id);
    const pos = {};
    for (const node of nodes) {
      const [x,y] = points.get(node.id);
      const n = tv.graph.nodes[node.id] || {id:node.id, n:node.name, s:node.stats || [], t:a.name};
      pos[node.id] = {x,y,asc:true,n};
    }
    const dots = [...layer.querySelectorAll(".asc-node")];
    for (const dot of dots) {
      dot.removeAttribute("tabindex");
      dot.classList.toggle("lit", lit(dot.dataset.id));
    }
    for (const edge of layer.querySelectorAll(".asc-line")) {
      edge.classList.toggle("lit", lit(edge.dataset.from) && lit(edge.dataset.to));
    }
    tv.ascArt = {layer, pos, dots};
    if (tv.mode === "asc") bdFitStarView("asc");
  } catch (err) {
    console.warn("Ascendancy artwork unavailable", err);
  } finally {
    tv.loadingArt = false;
  }
}

function bdSetTreeMode(mode) {
  const tv = BD_CARDS.treeView;
  if (!tv) return;
  tv.mode = mode;
  document.querySelectorAll("#bd-tree-modes .bd-tbtn").forEach(b => b.classList.toggle("active", b.dataset.mode === mode));
  if (mode === "asc") { bdFitStarView("asc"); bdLoadAscArt(tv); }
  else if (mode === "set1" && tv.set1.size) bdFitStarView("set1");
  else if (mode === "set2" && tv.set2.size) bdFitStarView("set2");
  else if (mode === "set3" && tv.set3.size) bdFitStarView("set3");
  else if (mode === "diff" && (tv.set1.size || tv.set2.size || tv.set3.size)) bdFitStarView("diff");
  else bdFitStarView("allocated");
}

function bdToggleTreeBg(checked) {
  if (!BD_CARDS.treeView) return;
  BD_CARDS.treeView.showBg = Boolean(checked);
  drawBdStarMap();
}

function bdSetTreeSearch(val) {
  const tv = BD_CARDS.treeView;
  if (!tv) return;
  const q = (val || "").trim().toLowerCase();
  tv.search = q;
  tv.searchHits = new Set();
  if (q) {
    for (const [id, p] of Object.entries(tv.pos)) {
      const blob = ((p.n.n || "") + " " + (p.n.s || []).join(" ")).toLowerCase();
      if (blob.includes(q)) tv.searchHits.add(id);
    }
  }
  drawBdStarMap();
}

function bdZoomStar(factor) {
  const canvas = document.getElementById("bd-tree-canvas");
  const tv = BD_CARDS.treeView;
  if (!canvas || !tv) return;
  const w = canvas.clientWidth || 640, h = canvas.clientHeight || 480;
  const mx = w / 2, my = h / 2;
  const ns = Math.max(0.015, Math.min(0.45, tv.scale * factor));
  const ratio = ns / tv.scale;
  tv.tx = mx - (mx - tv.tx) * ratio;
  tv.ty = my - (my - tv.ty) * ratio;
  tv.scale = ns;
  drawBdStarMap();
}

function bdFitStarView(scope) {
  const canvas = document.getElementById("bd-tree-canvas");
  const tv = BD_CARDS.treeView;
  if (!canvas || !tv) return;
  const w = canvas.clientWidth || 640, h = canvas.clientHeight || 480;
  if (tv.mode === "asc" && tv.ascArt) {
    tv.scale = Math.max(.015, Math.min(w - 14, h - 14) / 3000);
    tv.tx = (w - 3000 * tv.scale) / 2;
    tv.ty = (h - 3000 * tv.scale) / 2;
    drawBdStarMap();
    return;
  }
  let ids = [];
  if (scope === "asc") ids = [...tv.ascAlloc];
  else if (scope === "set1") ids = [...tv.set1];
  else if (scope === "set2") ids = [...tv.set2];
  else if (scope === "set3") ids = [...tv.set3];
  else if (scope === "diff") ids = [...tv.set1, ...tv.set2, ...tv.set3];

  let minX = tv.bounds.minX, maxX = tv.bounds.maxX, minY = tv.bounds.minY, maxY = tv.bounds.maxY;
  if (ids.length) {
    minX = Infinity; maxX = -Infinity; minY = Infinity; maxY = -Infinity;
    for (const id of ids) {
      const p = tv.pos[id];
      if (!p) continue;
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    }
    if (!isFinite(minX)) { minX = tv.bounds.minX; maxX = tv.bounds.maxX; minY = tv.bounds.minY; maxY = tv.bounds.maxY; }
    else { const pad = 1200; minX -= pad; maxX += pad; minY -= pad; maxY += pad; }
  }
  const spanX = Math.max(1500, maxX - minX);
  const spanY = Math.max(1500, maxY - minY);
  tv.scale = Math.min((w - 36) / spanX, (h - 36) / spanY);
  tv.tx = w / 2 - ((minX + maxX) / 2) * tv.scale;
  tv.ty = h / 2 - ((minY + maxY) / 2) * tv.scale;
  drawBdStarMap();
}

function bdFocusStarNode(nid) {
  const canvas = document.getElementById("bd-tree-canvas");
  const tv = BD_CARDS.treeView;
  if (!canvas || !tv) return;
  if (tv.mode === "asc" && tv.ascArt && !tv.ascArt.pos[nid]) bdSetTreeMode("all");
  const p = (tv.mode === "asc" && tv.ascArt ? tv.ascArt.pos : tv.pos)[nid];
  if (!p) return;
  const w = canvas.clientWidth || 640, h = canvas.clientHeight || 480;
  tv.scale = Math.max(tv.scale, 0.1);
  tv.tx = w / 2 - p.x * tv.scale;
  tv.ty = h / 2 - p.y * tv.scale;
  tv.selectedId = nid;
  renderBdTreeSide();
  drawBdStarMap();
}

function renderBdTreeSide() {
  const side = document.getElementById("bd-tree-side");
  const tv = BD_CARDS.treeView;
  if (!side || !tv) return;
  const isEn = ACTIVE_LANG === "us";
  const ps = tv.snapshot.passives_summary || {};
  window.__BD_NODES_MAP = {};

  let selHtml = "";
  const positions = tv.mode === "asc" && tv.ascArt ? tv.ascArt.pos : tv.pos;
  if (tv.selectedId && positions[tv.selectedId]) {
    const n = positions[tv.selectedId].n;
    const rm = _bdRoleMeta(_bdNodeRole(tv, n.id));
    selHtml = `
      <div class="bd-tree-group" style="border-color:${escAttr(rm.color)}">
        <h4 style="color:${escAttr(rm.color)}">${isEn ? "Selected: " : zhLabel("已选中：", "已選中：")}${escHtml(n.n || n.id)}</h4>
        <div style="font-size:11px;color:var(--bd-muted)">${escHtml(rm.label)} · ID #${escHtml(n.id)}</div>
        ${(n.s || []).map(st => `<div style="font-size:11.5px;color:#9ab8f5">• ${escHtml(st)}</div>`).join("")}
      </div>`;
  }

  function renderTagList(list, cls, roleLabel, roleColor) {
    if (!list || !list.length) return `<span style="font-size:11.5px;color:var(--bd-muted)">—</span>`;
    return list.map(n => {
      const liveNode = tv.pos[n.id]?.n;
      const dispObj = liveNode ? { ...n, name: liveNode.n || n.name, stats: (liveNode.s && liveNode.s.length) ? liveNode.s : n.stats } : n;
      window.__BD_NODES_MAP[n.id] = dispObj;
      const cName = n._kind === "ks" ? "ks" : (n._kind === "jw" ? "jw" : (cls || ""));
      return `<button type="button" class="bd-node-tag ${cName}"
        onclick="bdFocusStarNode('${escAttr(n.id)}')"
        onmouseenter="showBdNodeTooltip(event, window.__BD_NODES_MAP['${escAttr(n.id)}'].name, window.__BD_NODES_MAP['${escAttr(n.id)}'].stats, '${escAttr(roleLabel)}', '${escAttr(roleColor)}')"
        onmousemove="positionBdTooltip(event)" onmouseleave="hideBdTooltip()">${escHtml(_bdShortNodeName(dispObj.name))}</button>`;
    }).join("");
  }

  const ksAndJw = [...(ps.keystones || []).map(x => ({ ...x, _kind: "ks" })), ...(ps.jewel_sockets || []).map(x => ({ ...x, _kind: "jw" }))];
  const ascList = (ps.ascendancy_nodes || []).filter(x => x.is_notable || (ps.ascendancy_nodes || []).length <= 8);
  const set1Nots = ps.set1_notables || [];
  const set2Nots = ps.set2_notables || [];
  const set3Nots = ps.set3_notables || [];
  const sharedNots = ps.notables || [];

  side.innerHTML = `
    ${selHtml}
    <div class="bd-tree-group">
      <h4>${isEn ? "Keystones & Jewels" : zhLabel("基石 & 珠宝槽", "基石 & 珠寶槽")} (${ksAndJw.length})</h4>
      <div class="bd-node-tags">${renderTagList(ksAndJw, "", isEn ? "Keystone / Jewel Socket" : zhLabel("基石 / 珠宝槽", "基石 / 珠寶槽"), "#D4AE74")}</div>
    </div>
    <div class="bd-tree-group">
      <h4 style="color:#b388ff">${isEn ? "Ascendancy Notables" : zhLabel("升华大点", "昇華大點")} (${ascList.length})</h4>
      <div class="bd-node-tags">${renderTagList(ascList, "asc", isEn ? "Ascendancy" : zhLabel("升华天赋", "昇華天賦"), "#b388ff")}</div>
    </div>
    ${set1Nots.length ? `
      <div class="bd-tree-group">
        <h4 style="color:#ff5c57">${isEn ? "Weapon Set I Notables" : zhLabel("第一套武器专属大点", "第一套武器專屬大點")} (${set1Nots.length})</h4>
        <div class="bd-node-tags">${renderTagList(set1Nots, "set1", isEn ? "Weapon Set I" : zhLabel("第一套武器天赋 (Set I)", "第一套武器天賦 (Set I)"), "#ff5c57")}</div>
      </div>` : ""}
    ${set2Nots.length ? `
      <div class="bd-tree-group">
        <h4 style="color:#2ee59d">${isEn ? "Weapon Set II Notables" : zhLabel("第二套武器专属大点", "第二套武器專屬大點")} (${set2Nots.length})</h4>
        <div class="bd-node-tags">${renderTagList(set2Nots, "set2", isEn ? "Weapon Set II" : zhLabel("第二套武器天赋 (Set II)", "第二套武器天賦 (Set II)"), "#2ee59d")}</div>
      </div>` : ""}
    ${set3Nots.length ? `
      <div class="bd-tree-group">
        <h4 style="color:#56CCF2">${isEn ? "Weapon Set III Notables" : zhLabel("第三套武器专属大点", "第三套武器專屬大點")} (${set3Nots.length})</h4>
        <div class="bd-node-tags">${renderTagList(set3Nots, "set3", isEn ? "Weapon Set III" : zhLabel("第三套武器天赋 (Set III)", "第三套武器天賦 (Set III)"), "#56CCF2")}</div>
      </div>` : ""}
    <div class="bd-tree-group">
      <h4>${isEn ? "Shared Notables" : zhLabel("共用核心大点", "共用核心大點")} (${sharedNots.length})</h4>
      <div class="bd-node-tags">${renderTagList(sharedNots, "", isEn ? "Shared Notable" : zhLabel("共用主干核心大点", "共用主幹核心大點"), "#e5b968")}</div>
    </div>
  `;
}

function _bdAddArcOrLine(path, pa, pb, tv) {
  const x1 = pa.x * tv.scale + tv.tx, y1 = pa.y * tv.scale + tv.ty;
  const x2 = pb.x * tv.scale + tv.tx, y2 = pb.y * tv.scale + tv.ty;
  const a = pa.n, b = pb.n;
  if (a.g && a.g === b.g && a.o === b.o && a.o > 0) {
    const c = pa.asc ? tv.ascGroups[a.g] : (tv.graph.group_centers || {})[a.g];
    if (c) {
      const cx = c[0] * tv.scale + tv.tx, cy = c[1] * tv.scale + tv.ty;
      const r = Math.hypot(x1 - cx, y1 - cy);
      if (r > 2) {
        const a1 = Math.atan2(y1 - cy, x1 - cx);
        const a2 = Math.atan2(y2 - cy, x2 - cx);
        let delta = a2 - a1;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        path.moveTo(x1, y1);
        path.arc(cx, cy, r, a1, a1 + delta, delta < 0);
        return;
      }
    }
  }
  path.moveTo(x1, y1);
  path.lineTo(x2, y2);
}

function drawBdStarMap() {
  const canvas = document.getElementById("bd-tree-canvas");
  const tv = BD_CARDS.treeView;
  if (!canvas || !tv) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 640;
  const h = canvas.clientHeight || 480;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (tv.ascArt) {
    const {layer, dots} = tv.ascArt;
    layer.hidden = tv.mode !== "asc";
    if (!layer.hidden) {
      ctx.clearRect(0, 0, w, h);
      layer.style.transform = `translate(${tv.tx}px,${tv.ty}px) scale(${tv.scale * 3})`;
      layer.classList.toggle("only-lit", !tv.showBg);
      for (const dot of dots) {
        dot.classList.toggle("marked", dot.dataset.id === tv.selectedId);
        dot.classList.toggle("found", tv.searchHits.has(dot.dataset.id));
      }
      return;
    }
  }
  ctx.fillStyle = "#0c0d10";
  ctx.fillRect(0, 0, w, h);

  const sx = (x) => x * tv.scale + tv.tx;
  const sy = (y) => y * tv.scale + tv.ty;

  // 0. Central Ascendancy Medallion Halo
  if (tv.ascNodes.length) {
    const cx0 = sx(tv.bounds.cx), cy0 = sy(tv.bounds.cy);
    const mr = 1150 * tv.scale;
    const grad = ctx.createRadialGradient(cx0, cy0, mr * 0.1, cx0, cy0, mr);
    grad.addColorStop(0, "rgba(179,136,255,0.13)");
    grad.addColorStop(0.75, "rgba(42,30,68,0.18)");
    grad.addColorStop(1, "rgba(12,13,16,0.35)");
    ctx.beginPath();
    ctx.arc(cx0, cy0, mr, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = "rgba(179,136,255,0.38)";
    ctx.lineWidth = Math.max(1, 18 * tv.scale);
    ctx.stroke();
  }

  // 1. Group edges by role (supporting Set I, Set II, Set III, Ghost, Shared, Ascendancy with orbital arcs)
  const pBg = new Path2D(), pShared = new Path2D(), pSet1 = new Path2D(), pSet2 = new Path2D(), pSet3 = new Path2D(), pAsc = new Path2D(), pGhost1 = new Path2D(), pGhost2 = new Path2D(), pGhost3 = new Path2D();
  for (const [a, b] of tv.graph.edges) {
    const pa = tv.pos[a], pb = tv.pos[b];
    if (!pa || !pb) continue;
    if (tv.mode === "asc" && (!pa.asc || !pb.asc)) continue;
    const ra = _bdNodeRole(tv, a), rb = _bdNodeRole(tv, b);
    if (ra === "unalloc" || rb === "unalloc") {
      if (tv.showBg) _bdAddArcOrLine(pBg, pa, pb, tv);
    } else if (ra === "asc" || rb === "asc" || ra === "asc_start" || rb === "asc_start") {
      _bdAddArcOrLine(pAsc, pa, pb, tv);
    } else if (ra === "set1" || rb === "set1") {
      _bdAddArcOrLine(_bdIsRoleActive(tv.mode, "set1") ? pSet1 : pGhost1, pa, pb, tv);
    } else if (ra === "set2" || rb === "set2") {
      _bdAddArcOrLine(_bdIsRoleActive(tv.mode, "set2") ? pSet2 : pGhost2, pa, pb, tv);
    } else if (ra === "set3" || rb === "set3") {
      _bdAddArcOrLine(_bdIsRoleActive(tv.mode, "set3") ? pSet3 : pGhost3, pa, pb, tv);
    } else {
      _bdAddArcOrLine(pShared, pa, pb, tv);
    }
  }

  if (tv.showBg) {
    ctx.strokeStyle = "rgba(139,146,160,0.14)";
    ctx.lineWidth = 1;
    ctx.stroke(pBg);
  }
  ctx.strokeStyle = tv.mode === "diff" ? "rgba(229,185,104,0.22)" : "rgba(229,185,104,0.88)";
  ctx.lineWidth = Math.max(1.8, Math.min(4.2, 72 * tv.scale));
  ctx.stroke(pShared);

  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = "rgba(255,92,87,0.28)";
  ctx.lineWidth = Math.max(1.4, 52 * tv.scale);
  ctx.stroke(pGhost1);
  ctx.strokeStyle = "rgba(46,229,157,0.28)";
  ctx.stroke(pGhost2);
  ctx.strokeStyle = "rgba(86,204,242,0.28)";
  ctx.stroke(pGhost3);
  ctx.restore();

  ctx.strokeStyle = "#ff5c57";
  ctx.lineWidth = Math.max(2.1, Math.min(4.8, 86 * tv.scale));
  ctx.stroke(pSet1);

  ctx.strokeStyle = "#2ee59d";
  ctx.lineWidth = Math.max(2.1, Math.min(4.8, 86 * tv.scale));
  ctx.stroke(pSet2);

  ctx.strokeStyle = "#56CCF2";
  ctx.lineWidth = Math.max(2.1, Math.min(4.8, 86 * tv.scale));
  ctx.stroke(pSet3);

  ctx.strokeStyle = "rgba(179,136,255,0.9)";
  ctx.lineWidth = Math.max(1.8, Math.min(4.0, 68 * tv.scale));
  ctx.stroke(pAsc);

  // 2. Background unallocated dots
  if (tv.showBg && tv.mode !== "asc") {
    ctx.fillStyle = "rgba(139,146,160,0.22)";
    const br = Math.max(1.1, Math.min(3.4, 42 * tv.scale));
    for (const n of tv.mainNodes) {
      if (tv.mainAlloc.has(n.id)) continue;
      const p = tv.pos[n.id];
      const x = sx(p.x), y = sy(p.y);
      if (x < -10 || x > w + 10 || y < -10 || y > h + 10) continue;
      ctx.fillRect(x - br * 0.7, y - br * 0.7, br * 1.4, br * 1.4);
    }
  }

  // 3. Allocated nodes colored by role
  const callouts = [];
  for (const id of [...tv.mainAlloc, ...tv.ascAlloc]) {
    const p = tv.pos[id];
    if (!p) continue;
    if (tv.mode === "asc" && !p.asc) continue;
    const role = _bdNodeRole(tv, id);
    const active = _bdIsRoleActive(tv.mode, role);
    const rm = _bdRoleMeta(role);
    const x = sx(p.x), y = sy(p.y);
    const isKs = p.n.ks || p.n.t === "关键天赋";
    const isJw = p.n.jw || p.n.t === "珠宝插槽";
    const isNb = p.n.nb || p.n.t === "核心天赋";
    const r = Math.max(2.3, (isKs ? 155 : (isNb || isJw ? 108 : 68)) * tv.scale);
    ctx.save();
    ctx.globalAlpha = active ? 1 : 0.28;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = isJw ? "#7ce2ff" : (isKs ? "#ffd88a" : rm.color);
    ctx.fill();
    if (isKs || isNb || isJw) {
      ctx.strokeStyle = "#0c0d10";
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    ctx.restore();
    if (active && (isKs || isJw)) {
      callouts.push({ x, y, text: isJw ? (ACTIVE_LANG === "us" ? "Jewel Socket" : zhLabel("珠宝插槽", "珠寶插槽")) : _bdShortNodeName(p.n.n) });
    }
  }

  // 4. Search hit highlights
  if (tv.searchHits && tv.searchHits.size) {
    ctx.strokeStyle = "#5AB3AC";
    ctx.lineWidth = 2;
    for (const id of tv.searchHits) {
      const p = tv.pos[id];
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(sx(p.x), sy(p.y), Math.max(8, 170 * tv.scale), 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // 5. Selected focus ring
  if (tv.selectedId && tv.pos[tv.selectedId]) {
    const fp = tv.pos[tv.selectedId];
    ctx.beginPath();
    ctx.arc(sx(fp.x), sy(fp.y), 14, 0, Math.PI * 2);
    ctx.strokeStyle = "#D4AE74";
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  // 6. Callout tags for Keystones & Jewel sockets
  ctx.font = "11px Outfit, PingFang SC, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const co of callouts.slice(0, 12)) {
    if (co.x < 24 || co.x > w - 24 || co.y < 24 || co.y > h - 14) continue;
    const tw = ctx.measureText(co.text).width + 10;
    const bx = co.x - tw / 2, by = co.y - 20;
    ctx.fillStyle = "rgba(17, 18, 20, 0.9)";
    ctx.strokeStyle = "rgba(194, 155, 97, 0.55)";
    ctx.lineWidth = 1;
    ctx.fillRect(bx, by, tw, 17);
    ctx.strokeRect(bx, by, tw, 17);
    ctx.fillStyle = "#ECEEF2";
    ctx.fillText(co.text, co.x, by + 8.5);
  }
}
/* === End Local BD Cards Module (P2F Foundry) === */
