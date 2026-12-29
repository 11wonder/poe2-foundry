/* ==================== 左侧：升华职业图鉴 ==================== */
let ASC_LIST = [];
async function ensureAscLoaded() {
  if (ASC_LIST.length) { renderAscList(); return; }
  const lang = ACTIVE_LANG;
  const data = await getCatalogJson("/api/ascendancies");
  if (lang !== ACTIVE_LANG) return;
  ASC_LIST = data.items || [];
  renderAscList();
  const deepLink = new URLSearchParams(location.search).get("asc");
  if (deepLink && ascEl("overlay").dataset.opened !== deepLink) {
    ascEl("overlay").dataset.opened = deepLink;
    openAscDetail(deepLink);
  }
}
const ascEl = id => document.getElementById("asc-" + id);
const ascEnglish = () => ACTIVE_LANG === "us";
const ascName = n => ascEnglish() ? n.english_name || n.name : n.alias || n.name.replace(/^.*?\(([^()]+)\)$/, "$1");
let ascBand = "", ascZoom = 1, ascSelected = "";
const ascWords = n => [...Object.values(SLUG_MAP.passives?.[n.id] || {}),n.name,n.alias,n.english_name,n.warband,...n.stats,
  ...(n.choices || []).flatMap(c => [c.alias,c.skill,c.english_name,c.description,...c.stats])].join(" ").toLowerCase();

function renderAscList() {
  const q = ascEl("kw").value.trim().toLowerCase();
  const filtered = ASC_LIST.filter(a => !q || [...Object.values(SLUG_MAP.ascendancies?.[a.slug] || {}),a.name,a.english_name,a.tree_name,a.base_class,a.slug].join(" ").toLowerCase().includes(q)
    || a.nodes.some(n => ascWords(n).includes(q)));
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  ascEl("meta").textContent = t.ascMetaFmt(filtered.length, ASC_LIST.length);
  ascEl("grid").innerHTML = filtered.map(a => `
    <button class="asc-cover" data-slug="${escAttr(a.slug)}" style="background-image:url('${escAttr(a.art_web_path)}')">
      <span><i class="asc-portrait" style="background-image:url('${escAttr(a.art_web_path)}')"></i><b>${escHtml(a.name)}
      <small>${escHtml(a.base_class)} · ${a.nodes.filter(n=>!n.placeholder).length} ${escHtml(t.nodesUnit)}</small></b></span>
    </button>`).join("");
}
ascEl("grid").onclick = e => {
  const card = e.target.closest("[data-slug]");
  if (card) openAscDetail(card.dataset.slug);
};
let ASC_ATLAS = null;
let ASC_CUR = null;
async function ensureAscAtlas() {
  if (ASC_ATLAS) return ASC_ATLAS;
  try {
    const atlas = await fetch("/api/passive_atlas").then(r => r.json());
    const img = new Image();
    const ready = new Promise(res => { img.onload = res; img.onerror = res; });
    img.src = ((atlas.images || {}).icons) || "";
    await ready;
    ASC_ATLAS = { atlas, img };
  } catch (e) {
    ASC_ATLAS = { atlas: null, img: null };
  }
  return ASC_ATLAS;
}

function ascIconStyle(node, size) {
  const at = ASC_ATLAS || {};
  const atlas = at.atlas, img = at.img;
  if (!atlas || !atlas.icons || !img || !img.naturalWidth || node.icon_index == null || node.icon_index < 0) return "";
  const ic = atlas.icons[node.icon_index];
  if (!ic) return "";
  const rect = node.is_notable ? (ic.t || ic.n) : (ic.n || ic.t);
  if (!rect) return "";
  const k = size / rect[2];
  const sx = img.naturalWidth * k, sy = img.naturalHeight * k;
  return `width:${size}px;height:${size}px;background-image:url('${(atlas.images || {}).icons}');` +
         `background-size:${sx}px ${sy}px;background-position:${-rect[0] * k}px ${-rect[1] * k}px;`;
}

function ascEffects(n, full) {
  const lines = stats => stats.map(s => escHtml(s).replace(/\n/g,"<br>")).join("<br>");
  return lines(n.stats) + (n.choices || []).map((c,i) => {
    const title = c.skill || (c.alias && (ascEnglish() ? c.english_name : c.alias)) || (ascEnglish() ? "Option " : zhLabel("选项 ", "選項 ")) + (i+1);
    const desc = full && c.description ? `<details><summary>${ascEnglish() ? "Skill details" : escHtml(c.english_name || title)}</summary>${escHtml(c.description)}</details>` : "";
    const extra = c.skill ? c.stats.filter(s=>!/^(赋予技能|Grants Skill)/i.test(s)) : c.stats;
    return `<div class="asc-choice"><strong>${escHtml([c.warband,title].filter(Boolean).join(" · "))}</strong>${extra.length ? "<br>"+lines(extra) : ""}${desc}</div>`;
  }).join("");
}

function ascArtwork(a, band, prefix = "asc") {
  const atlas = ASC_ATLAS.atlas;
  const nodes = [a.start,...a.nodes.filter(n => !n.placeholder && (!n.warband || n.warband === band))];
  const edges = [...a.edges];
  for (const parent of a.nodes) {
    for (const c of parent.choices || []) {
      if (c.x == null) continue;
      const id = String(c.effect);
      nodes.push({...c,id,name:c.alias || c.english_name,parent:parent.id});
      edges.push([parent.id,id]);
    }
  }
  const origin = a.origin || [0,0];
  const curves = a.curves || {};
  const points = new Map(nodes.map(n => [n.id, a.origin ? [n.x-origin[0],n.y-origin[1]] : [n.lx*30,n.ly*30]]));
  const lines = edges.map(([u,v]) => {
    if (!points.has(u) || !points.has(v)) return "";
    if (curves[v+"-"+u]) [u,v] = [v,u];
    const arc = curves[u+"-"+v];
    const command = arc ? `A ${arc[0]} ${arc[0]} 0 0 ${arc[1]}` : "L";
    return `<path class="asc-line" data-from="${u}" data-to="${v}" d="M ${points.get(u)} ${command} ${points.get(v)}"/>`;
  }).join("");
  const dots = nodes.map(n => {
    const [x,y] = points.get(n.id);
    const start = n === a.start;
    const icon = atlas?.icons?.[n.icon_index];
    const rect = icon && (n.is_notable ? icon.t || icon.n : icon.n || icon.t);
    const radius = start ? 85 : n.is_notable ? 73 : 49;
    const r = Math.min(radius, ...nodes.filter(m=>m!==n).map(m=>{
      const [xx,yy] = points.get(m.id);
      return Math.hypot(xx-x,yy-y)*.44;
    }));
    const portrait = start || !rect;
    const crop = portrait ? "240 125 520 520" : rect.join(" ");
    const url = portrait ? a.art_web_path : atlas.images.icons;
    const w = portrait ? 1000 : ASC_ATLAS.img.naturalWidth;
    const h = portrait ? 1000 : ASC_ATLAS.img.naturalHeight;
    return `<defs><pattern id="${prefix}-art-${n.id}" width="1" height="1" viewBox="${crop}">
      <image href="${escAttr(url)}" width="${w}" height="${h}"/></pattern></defs>
    <g class="asc-node" transform="translate(${x} ${y})" data-id="${n.id}" role="button" tabindex="0"
      aria-label="${escAttr(start ? a.name : ascName(n))}">
      <circle class="rim" r="${r}"/><circle r="${r-3}" fill="url(#${prefix}-art-${n.id})"/>
      ${n.is_notable || start ? `<circle class="ring" r="${r+8}"/>` : ""}
    </g>`;
  }).join("");
  return {nodes, points, svg: `<svg viewBox="0 0 3000 3000">${lines}${dots}</svg>`};
}

function ascDraw() {
  const a = ASC_CUR;
  const {nodes, svg} = ascArtwork(a, ascBand);
  ascEl("stage").innerHTML = svg;
  for (const el of ascEl("stage").querySelectorAll(".asc-node")) {
    const id = el.dataset.id;
    const n = nodes.find(v=>v.id===id);
    el.onmouseenter = () => {
      ascMark(n.parent || id);
      const tip = ascEl("tip");
      tip.innerHTML = `<b>${escHtml(n===a.start ? a.name : ascName(n))}</b><div>${n===a.start ? escHtml(a.base_class) : ascEffects(n,false)}</div>`;
      tip.hidden = false;
      const rect = el.getBoundingClientRect();
      fitPreview(tip,rect.right+tip.offsetWidth+18<innerWidth ? rect.right+12 : rect.left-tip.offsetWidth-12,rect.top-10);
    };
    el.onmouseleave = () => {ascEl("tip").hidden = true; ascMark(ascSelected);};
    el.onclick = () => {
      ascEl("tip").hidden = true;
      ascSelected = n.parent || id;
      ascEl("filter").value = "";
      ascRows();
      const row = ascEl("rows").querySelector(".marked");
      if (row) row.scrollIntoView({block:"nearest"});
      else ascEl("rows").scrollTop = 0;
    };
    el.onkeydown = e => { if (e.key==="Enter" || e.key===" ") { e.preventDefault(); el.onclick(); } };
  }
  ascEl("bands").querySelectorAll("button").forEach(b => {
    b.classList.toggle("on",b.textContent===ascBand);
    b.setAttribute("aria-pressed",String(b.textContent===ascBand));
  });
}

function ascMark(id) {
  ascEl("overlay").querySelectorAll("[data-id]").forEach(el => el.classList.toggle("marked",el.dataset.id===id));
}

function ascRows() {
  const a = ASC_CUR, t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const q = ascEl("filter").value.trim().toLowerCase();
  const list = a.nodes.filter(n=>!n.placeholder && (!n.warband || q || n.warband===ascBand));
  const shown = list.filter(n=>ascWords(n).includes(q)).sort((n,m)=>
    Number(!!m.choices)-Number(!!n.choices) || Number(m.is_notable)-Number(n.is_notable));
  ascEl("count").textContent = shown.length + " / " + list.length;
  ascEl("rows").innerHTML = shown.map(n => {
    const prereqs = (n.prereqs || []).map(name=>{
      const ref = a.nodes.find(v=>v.name===name || v.english_name===name.split("(")[0]);
      return ref ? ascName(ref) : name;
    });
    const meta = [n.warband,n.free ? (ascEnglish() ? "Free" : zhLabel("免费", "免費")) : "",
      n.choices ? (ascEnglish() ? "Choose one" : zhLabel("任选其一", "任選其一")) : "",
      prereqs.length ? prereqs.join(" → ") : t.ascDirectStart].filter(Boolean).join(" · ");
    return `<div class="asc-row" data-id="${n.id}" tabindex="0">
      <div class="asc-medal" style="${ascIconStyle(n,n.is_notable?34:26)}"></div>
      <div><b>${escHtml(ascName(n))}</b><small>${escHtml(meta)}</small>${ascEffects(n,true)}</div></div>`;
  }).join("");
  if (!shown.length) {
    ascEl("rows").textContent = ascEnglish() ? "No matching passives" : zhLabel("未找到匹配的升华天赋", "未找到匹配的昇華天賦");
  }
  const matches = new Set(shown.map(n=>n.id));
  ascEl("stage").querySelectorAll(".asc-node").forEach(el=>el.classList.toggle("dim",!!q && !matches.has(el.dataset.id)));
  for (const row of ascEl("rows").children) {
    const n = shown.find(v=>v.id===row.dataset.id);
    row.onmouseenter = () => ascMark(n.id);
    row.onmouseleave = () => ascMark(ascSelected);
    row.onclick = e => {
      if (e.target.closest("details")) return;
      ascSelected = n.id;
      if (n.warband && n.warband!==ascBand) {ascBand=n.warband; ascDraw();}
      ascMark(n.id);
      ascEl("stage").querySelector(".marked")?.scrollIntoView({block:"nearest",inline:"nearest"});
    };
    row.onkeydown = e => {if(e.key==="Enter" && e.target===row) row.click();};
  }
  ascMark(ascSelected);
}

function ascScale(value) {
  const view = ascEl("viewport");
  const x = (view.scrollLeft+view.clientWidth/2)/view.scrollWidth;
  const y = (view.scrollTop+view.clientHeight/2)/view.scrollHeight;
  ascZoom = Math.min(3,Math.max(1,value));
  ascEl("stage").style.setProperty("--zoom",ascZoom);
  view.scrollLeft = x*view.scrollWidth-view.clientWidth/2;
  view.scrollTop = y*view.scrollHeight-view.clientHeight/2;
  ascEl("scale").textContent = Math.round(ascZoom*100)+"%";
}

async function openAscDetail(slug) {
  const a = ASC_LIST.find(x=>x.slug===slug);
  if (!a) return;
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  ASC_CUR = a;
  await ensureAscAtlas();
  if (ASC_CUR!==a) return;
  ascSelected = "";
  const bands = [...new Set(a.nodes.flatMap(n=>(n.choices||[]).map(c=>c.warband)).filter(Boolean))];
  const q = ascEl("kw").value.trim().toLowerCase();
  const match = q && ![...Object.values(SLUG_MAP.ascendancies?.[a.slug] || {}),a.name,a.english_name,a.tree_name,a.slug,a.base_class].join(" ").toLowerCase().includes(q) && a.nodes.find(n=>ascWords(n).includes(q));
  ascBand = match?.warband || bands[0] || "";
  ascEl("book").innerHTML = `
    <header class="asc-bar"><i class="asc-portrait" style="background-image:url('${escAttr(a.art_web_path)}')"></i>
      <select aria-label="${escAttr(t.ascLabel)}" onchange="openAscDetail(this.value)">
      ${ASC_LIST.map(v=>`<option value="${escAttr(v.slug)}" ${v===a?"selected":""}>${escHtml(v.name)} · ${escHtml(v.base_class)}</option>`).join("")}</select>
      <a href="${escAttr(a.url)}" target="_blank" rel="noopener">PoE2DB ↗</a>
      <button class="btn" aria-label="${escAttr(t.closeEscBtn)}" onclick="closeAscOverlay()">×</button>
    </header>
    <div class="asc-content"><div class="asc-map">
      <div class="asc-viewport" id="asc-viewport"><div class="asc-stage" id="asc-stage" style="background-image:url('${escAttr(a.art_web_path)}')"></div></div>
      <div class="asc-controls"><button onclick="ascScale(ascZoom-.5)">−</button><button id="asc-scale" onclick="ascScale(1)">100%</button><button onclick="ascScale(ascZoom+.5)">+</button></div>
      <div id="asc-bands" ${bands.length?'class="asc-bands"':'hidden'}>${bands.length?(ascEnglish()?"Warband":zhLabel("战团", "戰團")):""}
        ${bands.map(b=>`<button>${escHtml(b)}</button>`).join("")}</div>
    </div><aside class="asc-index">
      <div class="asc-find"><input type="search" id="asc-filter" placeholder="${ascEnglish()?"Search passives and effects":zhLabel("搜索天赋、技能或效果", "搜尋天賦、技能或效果")}" oninput="ascRows()"><span id="asc-count"></span></div>
      <div id="asc-rows" class="asc-rows"></div>
    </aside></div><div class="asc-tip" id="asc-tip" hidden></div>`;
  ascEl("bands").onclick = e => {
    if (e.target.tagName!=="BUTTON") return;
    ascBand=e.target.textContent;
    ascSelected="";
    ascEl("filter").value="";
    ascDraw(); ascRows();
  };
  ascEl("filter").value = match ? q : "";
  ascEl("overlay").classList.add("show");
  ascDraw(); ascRows(); ascScale(1);
}
function closeAscOverlay() {
  ASC_CUR = null;
  ascEl("overlay").classList.remove("show");
  ascEl("book").replaceChildren();
}
document.addEventListener("keydown",e => {if(e.key==="Escape" && ASC_CUR) closeAscOverlay();});
