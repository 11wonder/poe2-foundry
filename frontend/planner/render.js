/* ---------- 视图变换 ---------- */
function treeBoxSize() {
  const box = treeEl("tree-canvas-box");
  return { w: (box && box.clientWidth) || 600, h: (box && box.clientHeight) || 500 };
}
// 左右侧栏展开时会盖住两侧，取景按中间可视区算
function treeFitSize() {
  const { w, h } = treeBoxSize();
  const leftPad = TREE.plansOpen && w >= 720 ? Math.min(310, Math.max(240, w - 360)) : 0;
  const rightPad = TREE.sideOpen && w >= 700 ? Math.min(316, Math.max(240, w - 360)) : 0;
  const usableW = Math.max(220, w - leftPad - rightPad);
  return { left: leftPad, w: usableW, h };
}
function treeToScreen(x, y) { return [x * TREE.scale + TREE.ox, y * TREE.scale + TREE.oy]; }
function treeToWorld(sx, sy) { return [(sx - TREE.ox) / TREE.scale, (sy - TREE.oy) / TREE.scale]; }

function resizeTreeCanvas() {
  const box = treeEl("tree-canvas-box");
  const cv = treeEl("tree-canvas");
  if (!box || !cv) return;
  const dpr = window.devicePixelRatio || 1;
  const w = box.clientWidth || 600;
  const h = box.clientHeight || 500;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
}

function resetTreeView() {
  if (!TREE.loaded) return;
  const { left, w, h } = treeFitSize();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of TREE.list) {
    if (n.asc) continue;
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }
  if (!isFinite(minX)) return;
  const pad = 44;
  TREE.scale = Math.max(0.004, Math.min(0.5, Math.min((w - pad) / Math.max(1, maxX - minX), (h - pad) / Math.max(1, maxY - minY))));
  TREE.ox = left + w / 2 - ((minX + maxX) / 2) * TREE.scale;
  TREE.oy = h / 2 - ((minY + maxY) / 2) * TREE.scale;
  requestTreeRender();
}

function treeCenterOn(x, y, scale) {
  const { left, w, h } = treeFitSize();
  if (scale) TREE.scale = Math.max(0.004, Math.min(0.9, scale));
  TREE.ox = left + w / 2 - x * TREE.scale;
  TREE.oy = h / 2 - y * TREE.scale;
  requestTreeRender();
}

function focusTreeClass() {
  const n = TREE.nodes[TREE.startId];
  if (!n) return;
  treeCenterOn(n.x, n.y, Math.max(TREE.scale, 0.22));
}

function focusTreeAscendancy() {
  if (!TREE.ascKey) return;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of TREE.list) {
    if (n.asc !== TREE.ascKey) continue;
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }
  if (!isFinite(minX)) return;
  const { w, h } = treeFitSize();
  const pad = 120;
  const scale = Math.max(0.05, Math.min(0.4, Math.min((w - pad) / Math.max(1, maxX - minX), (h - pad) / Math.max(1, maxY - minY))));
  treeCenterOn((minX + maxX) / 2, (minY + maxY) / 2, scale);
}

function zoomTree(factor, anchorX, anchorY) {
  const { w, h } = treeBoxSize();
  const ax = anchorX === undefined ? w / 2 : anchorX;
  const ay = anchorY === undefined ? h / 2 : anchorY;
  const next = Math.max(0.004, Math.min(0.9, TREE.scale * factor));
  TREE.ox = ax - ((ax - TREE.ox) / TREE.scale) * next;
  TREE.oy = ay - ((ay - TREE.oy) / TREE.scale) * next;
  TREE.scale = next;
  requestTreeRender();
}

function treeFocusNodes(ids) {
  const pts = ids.map(id => TREE.nodes[id]).filter(Boolean);
  if (!pts.length) return;
  const { w, h } = treeFitSize();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of pts) {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }
  const spanX = Math.max(1800, maxX - minX + 1200);
  const spanY = Math.max(1800, maxY - minY + 1200);
  TREE.scale = Math.max(0.02, Math.min(0.24, Math.min(w / spanX, h / spanY)));
  TREE.ox = w / 2 - ((minX + maxX) / 2) * TREE.scale;
  TREE.oy = h / 2 - ((minY + maxY) / 2) * TREE.scale;
  requestTreeRender();
}

/* ---------- 渲染 ---------- */
function requestTreeRender() {
  if (TREE.raf) return;
  TREE.raf = requestAnimationFrame(() => { TREE.raf = 0; renderTree(); });
}

function treeKind(n) {
  if (n.kb || n.t === "基石天赋") return "keystone";
  if (n.nb || n.t === "核心天赋") return "notable";
  if (n.jb || n.t === "珠宝插槽") return "jewel";
  if (n.t === "职业起点" || n.t === "升华起点") return "start";
  return "normal";
}
function treeIconRadius(n) {
  switch (treeKind(n)) {
    case "keystone": return 69;
    case "notable":
    case "jewel": return 49;
    case "start": return 62;
    default: return 34;
  }
}
function treeFrameRadius(n) {
  switch (treeKind(n)) {
    case "keystone": return 109;
    case "notable":
    case "jewel":
    case "start": return 76;
    default: return 51;
  }
}
function treeDotRadius(n) {
  switch (treeKind(n)) {
    case "keystone": return 2.8;
    case "start": return 3.2;
    case "notable":
    case "jewel": return 1.9;
    default: return 1.2;
  }
}

function treeIconRect(n) {
  const atlas = TREE.atlas;
  if (!atlas || !atlas.icons) return null;
  const ic = atlas.icons[n.i];
  if (!ic) return null;
  const kind = treeKind(n);
  if (kind === "keystone") return ic.k || ic.t || ic.n || null;
  if (kind === "notable") return ic.t || ic.n || null;
  return ic.n || ic.t || ic.k || null;
}

function treeFrameRect(n, allocated, canAlloc) {
  const frames = (TREE.atlas && TREE.atlas.frames) || null;
  if (!frames) return null;
  const key = allocated ? "Allocated" : (canAlloc ? "CanAllocate" : "Unallocated");
  const kind = treeKind(n);
  let name;
  switch (kind) {
    case "start": name = n.t === "升华起点" ? "AscendancyStartNode" : "PSSkillFrameActive"; break;
    case "keystone": name = "KeystoneFrame" + key; break;
    case "notable": name = (n.asc ? "AscendancyFrameNotable" : "NotableFrame") + key; break;
    case "jewel": name = "JewelFrame" + key; break;
    default: name = n.asc ? "AscendancyFrameNormal" + key
      : (allocated ? "PSSkillFrameActive" : (canAlloc ? "PSSkillFrameHighlighted" : "PSSkillFrame"));
  }
  return frames[name] || null;
}

function treeEdgeColorSet() {
  return {
    base: new Path2D(),
    alloc: new Path2D(),
    asc: new Path2D(),
    set1: new Path2D(),
    set2: new Path2D(),
    set3: new Path2D(),
    ghost1: new Path2D(),
    ghost2: new Path2D(),
    ghost3: new Path2D(),
    preview: new Path2D(),
    ai: new Path2D(),
  };
}

function treeAddEdge(path, a, b) {
  const x1 = a.x * TREE.scale + TREE.ox, y1 = a.y * TREE.scale + TREE.oy;
  const x2 = b.x * TREE.scale + TREE.ox, y2 = b.y * TREE.scale + TREE.oy;
  const gid = a.g;
  if (gid && gid === b.g && a.o === b.o) {
    const c = TREE.groupCenters[gid];
    if (c) {
      const cx = c[0] * TREE.scale + TREE.ox;
      const cy = c[1] * TREE.scale + TREE.oy;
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

function renderTree() {
  const cv = treeEl("tree-canvas");
  const box = treeEl("tree-canvas-box");
  if (!cv || !box || !TREE.loaded) return;
  const ctx = cv.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const w = box.clientWidth || 600;
  const h = box.clientHeight || 500;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) resizeTreeCanvas();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const margin = 40;
  const inView = (x, y) => x > -margin && x < w + margin && y > -margin && y < h + margin;
  const searching = !!TREE.searchQ;
  // 缩略图：核心/基石/珠宝槽/起点始终画图集图标（约 1,000 个，能撑住 60fps）；
  // 放大到一定比例后再把所有小天赋也换成图标（此时视野里没几个，成本可控）
  const spriteAll = TREE.iconsReady && TREE.scale >= TREE.spriteZoom;

  /* 0. 珠宝范围模拟（圆形范围 + 受控蜕变环形 + 基石从无到有） */
  for (const [jid, jcfg] of Object.entries(TREE.jewelRadii || {})) {
    if (!jcfg || !jcfg.enabled) continue;
    const jn = TREE.nodes[jid];
    if (!jn || !treeVisible(jn)) continue;
    const spec = TREE_JEWEL_RADII[jcfg.size] || TREE_JEWEL_RADII.medium;
    const jx = jn.x * TREE.scale + TREE.ox;
    const jy = jn.y * TREE.scale + TREE.oy;
    const outerR = spec.r * TREE.scale;
    const innerR = (spec.inner || 0) * TREE.scale;
    if (jx + outerR < -margin || jx - outerR > w + margin || jy + outerR < -margin || jy - outerR > h + margin) continue;
    const col = jcfg.color || (spec.isFromNothing ? "#e5b968" : "#8ce06c");
    ctx.save();
    ctx.fillStyle = col;
    ctx.globalAlpha = innerR > 0 ? 0.13 : 0.095;
    if (innerR > 0) {
      ctx.beginPath();
      ctx.arc(jx, jy, outerR, 0, Math.PI * 2, false);
      ctx.arc(jx, jy, innerR, 0, Math.PI * 2, true);
      ctx.fill("evenodd");
    } else {
      ctx.beginPath();
      ctx.arc(jx, jy, outerR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 0.88;
    ctx.strokeStyle = col;
    ctx.lineWidth = Math.max(1.5, Math.min(3, 55 * TREE.scale));
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.arc(jx, jy, outerR, 0, Math.PI * 2);
    ctx.stroke();
    if (innerR > 0) {
      ctx.globalAlpha = 0.72;
      ctx.beginPath();
      ctx.arc(jx, jy, innerR, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /* 1. 连线：底图 → 主干 / 武器套 / 升华 → 预览路径 → AI 路线 */
  const paths = treeEdgeColorSet();
  const wsMode = TREE.wsMode;
  for (const pair of TREE.edges) {
    const a = TREE.nodes[pair[0]];
    const b = TREE.nodes[pair[1]];
    if (!a || !b) continue;
    if (!treeVisible(a) || !treeVisible(b)) continue;
    const ax = a.x * TREE.scale + TREE.ox, ay = a.y * TREE.scale + TREE.oy;
    const bx = b.x * TREE.scale + TREE.ox, by = b.y * TREE.scale + TREE.oy;
    if (!inView(ax, ay) && !inView(bx, by)) continue;
    const key = treeEdgeKey(a.id, b.id);
    if (TREE.aiEdges.has(key)) { treeAddEdge(paths.ai, a, b); continue; }
    if (TREE.previewEdges.has(key)) { treeAddEdge(paths.preview, a, b); continue; }
    if (TREE.ascAlloc.has(a.id) && TREE.ascAlloc.has(b.id)) { treeAddEdge(paths.asc, a, b); continue; }
    if (TREE.alloc.has(a.id) && TREE.alloc.has(b.id)) { treeAddEdge(paths.alloc, a, b); continue; }
    let matchedWs = false;
    for (let wi = 0; wi < TREE_WS_KEYS.length; wi++) {
      const wk = TREE_WS_KEYS[wi];
      const wset = treeWsSet(wk);
      if (!wset.size) continue;
      const aIn = wset.has(a.id), bIn = wset.has(b.id);
      if ((aIn || bIn) && (aIn || TREE.alloc.has(a.id)) && (bIn || TREE.alloc.has(b.id))) {
        const active = wsMode === "main" || wsMode === wk;
        treeAddEdge(active ? paths[wk] : paths["ghost" + (wi + 1)], a, b);
        matchedWs = true;
      }
    }
    if (!matchedWs) treeAddEdge(paths.base, a, b);
  }
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.globalAlpha = 1;
  ctx.lineWidth = Math.max(0.8, Math.min(1.8, 90 * TREE.scale));
  ctx.strokeStyle = "rgba(104, 116, 143, 0.62)";
  ctx.stroke(paths.base);

  // Dimmed inactive weapon sets (dashed ghost lines)
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.lineWidth = Math.max(1.2, Math.min(3, 120 * TREE.scale));
  ctx.strokeStyle = "rgba(255, 92, 87, 0.30)";
  ctx.stroke(paths.ghost1);
  ctx.strokeStyle = "rgba(46, 229, 157, 0.28)";
  ctx.stroke(paths.ghost2);
  ctx.strokeStyle = "rgba(86, 204, 242, 0.30)";
  ctx.stroke(paths.ghost3);
  ctx.restore();

  // Shared trunk & ascendancy edges
  ctx.lineWidth = Math.max(1.4, Math.min(4, 150 * TREE.scale));
  ctx.strokeStyle = "#b8873f";
  ctx.stroke(paths.alloc);
  ctx.strokeStyle = "#a982e8";
  ctx.stroke(paths.asc);

  // Active Weapon Set I / II / III edges
  ctx.lineWidth = Math.max(1.8, Math.min(4.6, 168 * TREE.scale));
  ctx.strokeStyle = "#ff5c57";
  ctx.stroke(paths.set1);
  ctx.strokeStyle = "#2ee59d";
  ctx.stroke(paths.set2);
  ctx.strokeStyle = "#56CCF2";
  ctx.stroke(paths.set3);

  ctx.save();
  const prevColor = (TREE_WS_META[wsMode] || TREE_WS_META.main).preview;
  ctx.lineWidth = Math.max(2, Math.min(5, 190 * TREE.scale));
  ctx.strokeStyle = prevColor;
  ctx.shadowColor = prevColor;
  ctx.shadowBlur = 8;
  ctx.stroke(paths.preview);
  ctx.strokeStyle = "#f0bd63";
  ctx.shadowColor = "rgba(240, 189, 99, 0.75)";
  ctx.stroke(paths.ai);
  ctx.restore();

  /* 2. 节点 */
  const labels = [];
  for (const n of TREE.list) {
    if (!treeVisible(n)) continue;
    const sx = n.x * TREE.scale + TREE.ox;
    const sy = n.y * TREE.scale + TREE.oy;
    if (!inView(sx, sy)) continue;

    const wsList = treeNodeWsList(n.id);
    const inShared = TREE.alloc.has(n.id) || TREE.ascAlloc.has(n.id);
    const allocated = treeIsActiveAllocated(n.id);
    const onlyOtherWs = !inShared && wsList.length > 0 && wsMode !== "main" && !wsList.includes(wsMode);
    const canAlloc = !allocated && TREE.canAlloc.has(n.id);
    const isStart = n.id === TREE.startId || n.id === TREE.ascStartId;
    const hit = TREE.hoverId === n.id;
    const selected = TREE.selectedId === n.id;
    const onPreview = TREE.previewNodes.has(n.id);
    const onAi = TREE.aiNodes.has(n.id) && !allocated;
    const isSearchHit = searching && TREE.searchHits.has(n.id);
    const anointed = TREE.anointId === n.id;

    let alpha = 1;
    if (onlyOtherWs && !hit && !selected) alpha = 0.36;
    if (searching && !isSearchHit) alpha = Math.min(alpha, 0.22);

    ctx.globalAlpha = alpha;

    const kind = treeKind(n);
    const spriteOn = spriteAll || (TREE.iconsReady && kind !== "normal");
    if (spriteOn) {
      const frameRect = treeFrameRect(n, allocated || onlyOtherWs, canAlloc);
      const iconRect = treeIconRect(n);
      const iconR = Math.max(2.2, treeIconRadius(n) * TREE.scale);
      if (iconRect && TREE.imgIcons) {
        if (iconR > 6) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(sx, sy, iconR * 0.96, 0, Math.PI * 2);
          ctx.clip();
          ctx.drawImage(TREE.imgIcons, iconRect[0], iconRect[1], iconRect[2], iconRect[3], sx - iconR, sy - iconR, iconR * 2, iconR * 2);
          ctx.restore();
        } else {
          // 小尺寸时省掉每节点一次 clip/save/restore（全图 5000 节点时这就是几十毫秒的差别）
          ctx.drawImage(TREE.imgIcons, iconRect[0], iconRect[1], iconRect[2], iconRect[3], sx - iconR, sy - iconR, iconR * 2, iconR * 2);
        }
      }
      if (frameRect && TREE.imgFrames) {
        const fh = Math.max(4, treeFrameRadius(n) * TREE.scale * 2);
        const fw = fh * (frameRect[2] / frameRect[3]);
        ctx.drawImage(TREE.imgFrames, frameRect[0], frameRect[1], frameRect[2], frameRect[3], sx - fw / 2, sy - fh / 2, fw, fh);
      }
    } else {
      let fill = "#5c6579";
      if (kind === "keystone") fill = "#d99b3f";
      else if (kind === "notable") fill = "#a9803f";
      else if (kind === "jewel") fill = "#4fa9b0";
      if (n.asc) fill = "#8f74c4";
      if (n.sp) fill = "#5fbfc7";
      if (inShared) fill = n.asc ? "#b388ff" : "#f0bd63";
      else if (wsList.length) {
        const leadWs = (wsMode !== "main" && wsList.includes(wsMode)) ? wsMode : wsList[0];
        fill = TREE_WS_META[leadWs].color;
      }
      else if (canAlloc) fill = "#9aa7bf";
      if (onPreview) fill = prevColor;
      if (onAi) fill = "#f5d08a";
      if (isSearchHit) fill = "#5ad3e0";
      if (anointed) fill = "#7be3db";
      const r = treeDotRadius(n) * (isStart ? 1.15 : 1);
      ctx.beginPath();
      if (kind === "keystone" || kind === "jewel") {
        ctx.moveTo(sx, sy - r * 1.3);
        ctx.lineTo(sx + r * 1.3, sy);
        ctx.lineTo(sx, sy + r * 1.3);
        ctx.lineTo(sx - r * 1.3, sy);
        ctx.closePath();
      } else {
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
      }
      ctx.fillStyle = fill;
      ctx.fill();
    }

    /* 武器套彩色外环（即使开图集贴图也一眼区分武器 I/II/III，多套共享节点分段着色） */
    const ringR = spriteOn ? Math.max(4, treeFrameRadius(n) * TREE.scale * 1.08) : treeDotRadius(n) + 2.4;
    if (wsList.length && !inShared) {
      const segs = (wsMode !== "main" && wsList.includes(wsMode)) ? [wsMode] : wsList;
      const step = (Math.PI * 2) / segs.length;
      for (let si = 0; si < segs.length; si++) {
        ctx.beginPath();
        ctx.arc(sx, sy, ringR + 0.8, -Math.PI / 2 + si * step, -Math.PI / 2 + (si + 1) * step);
        ctx.strokeStyle = TREE_WS_META[segs[si]].color;
        ctx.lineWidth = spriteOn ? 2.1 : 1.7;
        ctx.stroke();
      }
    }

    /* 状态描边 */
    if (selected || hit || onPreview || onAi || isSearchHit || (canAlloc && !spriteOn)) {
      ctx.beginPath();
      ctx.arc(sx, sy, ringR + (wsList.length && !inShared ? 2.6 : 0), 0, Math.PI * 2);
      if (selected) { ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2.2; }
      else if (hit) { ctx.strokeStyle = "rgba(255,255,255,0.92)"; ctx.lineWidth = 1.8; }
      else if (onPreview) { ctx.strokeStyle = TREE.previewOk ? prevColor : "#c95d63"; ctx.lineWidth = 1.6; }
      else if (onAi) { ctx.strokeStyle = "#f5d08a"; ctx.lineWidth = 1.4; }
      else if (isSearchHit) { ctx.strokeStyle = "#5ad3e0"; ctx.lineWidth = 1.4; }
      else { ctx.strokeStyle = "rgba(154, 167, 191, 0.5)"; ctx.lineWidth = 1; }
      ctx.stroke();
    }

    /* 起点光环 */
    if (isStart) {
      ctx.beginPath();
      ctx.arc(sx, sy, ringR + 3, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(240, 189, 99, 0.55)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    /* 涂油标记 / 涂油专属（零邻居）节点的青色虚线环 */
    if (anointed) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(sx, sy, ringR + 4, 0, Math.PI * 2);
      ctx.strokeStyle = "#7be3db";
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();
    } else if (n.sp) {
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.arc(sx, sy, ringR + 2, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(95, 191, 199, 0.55)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }

    /* 属性小点（力/敏/智）色彩标记 */
    const attrKey = allocated && treeIsAttrNode(n) ? TREE.attrChoices[n.id] : "";
    if (attrKey && TREE_ATTR_META[attrKey]) {
      const am = TREE_ATTR_META[attrKey];
      ctx.save();
      ctx.beginPath();
      ctx.arc(sx, sy, Math.max(3.2, ringR * 0.78), 0, Math.PI * 2);
      ctx.strokeStyle = am.color;
      ctx.lineWidth = 1.8;
      ctx.stroke();
      if (TREE.scale >= 0.085) {
        ctx.font = `700 ${Math.max(8, Math.min(12, Math.round(ringR * 1.1)))}px "Outfit", "Microsoft YaHei", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = am.color;
        ctx.strokeStyle = "rgba(9,10,12,0.92)";
        ctx.lineWidth = 2.5;
        const ch = ACTIVE_LANG === "us" ? am.shortEn : am.shortZh;
        ctx.strokeText(ch, sx, sy);
        ctx.fillText(ch, sx, sy);
      }
      ctx.restore();
    }

    /* 收集标签（过路小点与路径预览不标注文字，避免画面杂乱） */
    const wantLabel = anointed
      || ((selected || hit) && kind !== "normal")
      || (TREE.scale >= TREE.labelZoom && kind !== "normal")
      || (TREE.scale >= 0.3 && isSearchHit);
    if (wantLabel && (n.n || isStart)) {
      labels.push({ n, sx, sy, r: ringR, priority: selected || hit ? 2 : 1, anointed });
    }
  }
  ctx.globalAlpha = 1;

  /* 3. 标签 */
  for (const item of labels) {
    let name = item.n.n || (item.n.id === TREE.startId ? TREE.classKey : "");
    if (!name) continue;
    if (item.anointed) name = "涂油·" + name;
    const size = item.priority === 2 ? 12 : 11;
    ctx.font = `600 ${size}px "Outfit", "Microsoft YaHei", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const y = item.sy - item.r - 4;
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(9, 10, 12, 0.9)";
    ctx.strokeText(name, item.sx, y);
    ctx.fillStyle = item.priority === 2 ? "#f4e3bd" : "#c9b48a";
    ctx.fillText(name, item.sx, y);
  }
}
