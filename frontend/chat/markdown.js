/* ==================== 右侧：AI 对话 + 自动识别暗金链接 & 左侧联动 ==================== */
function findMentionedUniques(rawText, markdown = rawText) {
  // 优先识别「重点推荐」的暗金（出现在标题、加粗、图片语法中），其次才是正文顺带提及的暗金
  const featured = [];
  const normal = [];
  const seen = new Set();

  const isFeatured = (text, name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // 命中图片 ![名称]、加粗 **...名称...** 或 Markdown 标题行 # ...名称
    const re = new RegExp(`(!\\[${escaped}\\]|\\*\\*[^\\n*]{0,20}${escaped}[^\\n*]{0,20}\\*\\*|^#{1,4}\\s+[^\\n]*${escaped})`, "m");
    return re.test(text);
  };

  const hits = [];
  for (const item of UNIQUE_INDEX) {
    const idx = rawText.indexOf(item.name);
    if (idx !== -1) {
      hits.push({
        idx,
        name: item.name,
        slug: item.slug,
        item_class: item.item_class || "",
        featured: isFeatured(markdown, item.name),
      });
    }
  }
  // 重点推荐优先，同级别按首次出现位置排序
  hits.sort((a, b) => (b.featured - a.featured) || (a.idx - b.idx) || (b.name.length - a.name.length));
  const nameCounts = {};
  hits.forEach(h => { nameCounts[h.name] = (nameCounts[h.name] || 0) + 1; });
  for (const h of hits) {
    if (!seen.has(h.slug)) {
      seen.add(h.slug);
      const label = nameCounts[h.name] > 1 && h.item_class ? `${h.name}(${h.item_class})` : h.name;
      (h.featured ? featured : normal).push({ name: h.name, label, slug: h.slug });
    }
  }
  return [...featured, ...normal];
}

function findMentionedSkills(rawText, toolSkills) {
  const fromToolSlugs = new Set((toolSkills || []).map(x => x.slug));
  const pool = [...(toolSkills || [])];
  SKILL_INDEX.forEach(s => {
    if (!fromToolSlugs.has(s.slug) && !SKILL_STOPWORDS.has(s.name)) {
      pool.push(s);
    }
  });

  const hits = [];
  const seen = new Set();
  for (const item of pool) {
    if (seen.has(item.slug)) continue;
    const idx = rawText.indexOf(item.name);
    if (idx !== -1) {
      seen.add(item.slug);
      hits.push({
        idx,
        name: item.name,
        slug: item.slug,
        category: item.category || "",
        fromTool: fromToolSlugs.has(item.slug),
      });
    }
  }
  // 本轮工具返回的技能优先，其次按在回复中首次出现顺序
  hits.sort((a, b) => (b.fromTool - a.fromTool) || (a.idx - b.idx) || (b.name.length - a.name.length));
  // 同名去重（如重名技能只留第一条）
  const out = [];
  const seenName = new Set();
  for (const h of hits) {
    if (!seenName.has(h.name)) {
      seenName.add(h.name);
      out.push(h);
    }
  }
  return out;
}

function findMentionedBases(rawText, excludeNames) {
  const ex = new Set(excludeNames || []);
  const hits = [];
  const seen = new Set();
  for (const item of BASE_INDEX) {
    if (seen.has(item.name) || ex.has(item.name)) continue;
    const idx = rawText.indexOf(item.name);
    if (idx !== -1) {
      seen.add(item.name);
      hits.push({ idx, name: item.name, slug: item.slug, category: item.category || "" });
    }
  }
  hits.sort((a, b) => (a.idx - b.idx) || (b.name.length - a.name.length));
  return hits;
}

function findMentionedPassives(rawText, excludeNames) {
  if (!rawText || !PASSIVE_INDEX.length) return [];
  const ex = new Set(excludeNames || []);
  const hits = [];
  const seenId = new Set();
  const seenMatch = new Set();
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  for (const item of PASSIVE_INDEX) {
    if (seenId.has(item.id)) continue;
    let matchText = "";
    let idx = -1;

    // 1. 优先匹配完整双语名（如 Chaos Inoculation(异灵之体)）
    if (item.name && !ex.has(item.name) && !PASSIVE_STOPWORDS.has(item.name)) {
      const i = rawText.indexOf(item.name);
      if (i !== -1) { matchText = item.name; idx = i; }
    }
    // 2. 其次匹配中文名（如 异灵之体）
    if (idx === -1 && item.cn && item.cn.length >= 2 && !ex.has(item.cn) && !PASSIVE_STOPWORDS.has(item.cn)) {
      const i = rawText.indexOf(item.cn);
      if (i !== -1) { matchText = item.cn; idx = i; }
    }
    // 3. 再次匹配英文名（长度 >= 5 且词边界匹配，避免误伤单词片段）
    if (idx === -1 && item.en && item.en.length >= 5 && !ex.has(item.en)) {
      const m = new RegExp(`(?<![A-Za-z])${escRe(item.en)}(?![A-Za-z])`).exec(rawText);
      if (m) { matchText = item.en; idx = m.index; }
    }

    if (idx !== -1 && matchText && !seenMatch.has(matchText)) {
      seenId.add(item.id);
      seenMatch.add(matchText);
      hits.push({
        idx,
        id: item.id,
        name: item.name,
        matchText,
        type: item.type || "",
        asc: item.asc || "",
      });
    }
  }
  hits.sort((a, b) => (a.idx - b.idx) || (b.matchText.length - a.matchText.length));
  return hits;
}

async function openPassiveNode(nodeId) {
  if (!nodeId) return;
  switchLeftTab("tree");
  await ensureTreeLoaded();
  const n = TREE.nodes[nodeId];
  if (!n) {
    treeToast("未在当前天赋图中找到该节点", true);
    return;
  }
  if (n.asc) {
    const grp = TREE.classGroups.find(g => (g.ascendancies || []).some(a => a.name === n.asc));
    if (grp && grp.start !== TREE.startId) setTreeClass(grp.start, false);
    if (TREE.ascName !== n.asc) setTreeAsc(n.asc, true);
  } else if (TREE.ascName) {
    setTreeAsc("", true);
  }
  TREE.selectedId = nodeId;
  TREE.searchMatches = new Set([nodeId]);
  TREE.sideOpen = true;
  treeFocusNodes([nodeId]);
  renderTreeSide();
  requestTreeRender();
  treeToast(`已定位天赋：${n.n || nodeId}`);
  if (window.innerWidth <= 960) switchMobilePane("atlas");
}

function openBaseItem(name, category) {
  switchLeftTab("bases");
  const kwEl = document.getElementById("b-kw");
  const grpEl = document.getElementById("b-group");
  const catEl = document.getElementById("b-cat");
  const impEl = document.getElementById("b-imp");
  if (kwEl) kwEl.value = name || "";
  if (grpEl) grpEl.value = "";
  if (catEl) catEl.value = category || "";
  if (impEl) impEl.checked = false;
  runBaseSearch();
  if (window.innerWidth <= 960) switchMobilePane("atlas");
}

function linkifyEntitiesInHtml(htmlStr, mentionedUniques, mentionedSkills, mentionedBases, mentionedPassives, matched = new Set()) {
  const all = [
    ...(mentionedUniques || []).map(u => ({ type: "unique", name: u.name, slug: u.slug })),
    ...(mentionedSkills || []).map(s => ({ type: "skill", name: s.name, slug: s.slug })),
    ...(mentionedBases || []).map(b => ({ type: "base", name: b.name, slug: b.slug, category: b.category || "" })),
    ...(mentionedPassives || []).map(p => ({ type: "passive", name: p.matchText || p.name, fullName: p.name, id: p.id })),
  ];
  if (!all.length) return htmlStr;
  // 跨类别按完整词长选取不重叠区间，同长时保留先出现的词。
  const byName = new Map();
  for (const ent of all) {
    const name = escHtml(ent.name);
    if (name && !byName.has(name)) byName.set(name, ent);
  }

  function linkRun(run) {
    // 只允许跨越行内样式。按文本偏移保存样式，避免链接和加粗标签交叉闭合。
    const spans = [], styles = [];
    let text = "";
    for (const part of run.split(/(<\/?(?:strong|code)>)/g)) {
      if (part.startsWith("</")) styles.pop();
      else if (part.startsWith("<")) styles.push(part.slice(1, -1));
      else if (part) {
        spans.push({ start: text.length, end: text.length + part.length, styles: [...styles] });
        text += part;
      }
    }
    // 识别中文成对引号/书名号包裹的单一专有名词（如「同袍战友」），禁止把其中半截子串拆成超链接
    const quotedTerms = [];
    const quotePairs = { "「": "」", "『": "』", "《": "》", "“": "”" };
    const quoteRe = /([「『《“])([^「」『』《》“”\s、，,。；;：:！？!?/\\|()（）\[\]【】和与及或與]{2,14})([」』》”])/g;
    for (let m; (m = quoteRe.exec(text)); ) {
      if (quotePairs[m[1]] === m[3]) {
        quotedTerms.push([m.index + 1, m.index + 1 + m[2].length]);
      }
    }
    const candidates = [];
    for (const [word, ent] of byName) {
      for (let start = text.indexOf(word); start >= 0; start = text.indexOf(word, start + 1)) {
        const end = start + word.length;
        if (/[A-Za-z]/.test(word[0]) && /[A-Za-z]/.test(text[start - 1] || "")) continue;
        if (/[A-Za-z]/.test(word.at(-1)) && /[A-Za-z]/.test(text[end] || "")) continue;
        if (quotedTerms.some(([qs, qe]) => start >= qs && end <= qe && (start !== qs || end !== qe))) continue;
        candidates.push({ start, end, ent });
      }
    }
    if (!candidates.length) return run;
    candidates.sort((a,b) => b.ent.name.length - a.ent.name.length || a.start - b.start);
    const used = new Uint8Array(text.length);
    const chosen = candidates.filter(({start, end}) => {
      if (used.subarray(start, end).includes(1)) return false;
      used.fill(1, start, end);
      return true;
    }).sort((a,b) => a.start - b.start);
    let spanIndex = 0;
    function styled(start, end) {
      let result = "";
      while (start < end) {
        const span = spans[spanIndex];
        const stop = Math.min(end, span.end);
        result += span.styles.reduceRight((s, tag) => '<'+tag+'>'+s+'</'+tag+'>', text.slice(start, stop));
        if (stop === span.end) spanIndex++;
        start = stop;
      }
      return result;
    }
    let cursor = 0, result = "";
    for (const {start, end, ent} of chosen) {
      matched.add(ent.name);
      result += styled(cursor, start) + anchor(ent, styled(start, end));
      cursor = end;
    }
    return result + styled(cursor, text.length);
  }

  function anchor(ent, en) {
    if (ent.type === "unique") {
      return `<a class="unique-ref" data-unique-slug="${escAttr(ent.slug)}" href="javascript:void(0)" onclick="openUniqueDetail('${escAttr(ent.slug)}')" title="点击在右侧查看暗金「${escAttr(ent.name)}」">${en}</a>`;
    } else if (ent.type === "skill") {
      return `<a class="skill-ref" href="javascript:void(0)" onclick="openSkillDetail('${escAttr(ent.slug)}')" title="点击在右侧查看技能「${escAttr(ent.name)}」详情与等级表">${en}</a>`;
    } else if (ent.type === "passive") {
      return `<a class="passive-ref" href="javascript:void(0)" onclick="openPassiveNode('${escAttr(ent.id)}')" title="点击在右侧天赋树定位「${escAttr(ent.fullName || ent.name)}」">${en}</a>`;
    } else {
      return `<a class="base-ref" href="javascript:void(0)" onclick="openBaseItem('${escAttr(ent.name)}','${escAttr(ent.category)}')" title="点击在右侧底材库查看「${escAttr(ent.name)}」">${en}</a>`;
    }
  }
  return htmlStr.split(/(<(?!\/?(?:strong|code)>)[^>]+>)/g)
    .map((run, i) => i % 2 ? run : linkRun(run)).join("");
}

function renderMarkdown(md, mentionedUniques, mentionedSkills, mentionedBases, mentionedPassives, matched = new Set()) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let html = "", inList = false, inTable = false;

  const fmtInline = s => escHtml(s)
    .replace(/!\[([^\]]*)\]\((\/unique-images\/[^)]+)\)/g, '<img src="$2" alt="$1" loading="lazy" />')
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

  const closeList = () => { if (inList) { html += "</ul>"; inList = false; } };
  const closeTable = () => { if (inTable) { html += "</tbody></table>"; inTable = false; } };

  for (const line of lines) {
    if (/^\s*\|.*\|\s*$/.test(line)) {
      closeList();
      const cells = line.trim().slice(1, -1).split("|").map(c => c.trim());
      if (cells.every(c => /^:?-{2,}:?$/.test(c))) continue;
      if (!inTable) {
        inTable = true;
        html += "<table><thead><tr>" + cells.map(c => `<th>${fmtInline(c)}</th>`).join("") + "</tr></thead><tbody>";
      } else {
        html += "<tr>" + cells.map(c => `<td>${fmtInline(c)}</td>`).join("") + "</tr>";
      }
      continue;
    } else {
      closeTable();
    }
    if (/^###\s+/.test(line)) { closeList(); html += `<h3>${fmtInline(line.replace(/^###\s+/, ""))}</h3>`; }
    else if (/^##\s+/.test(line)) { closeList(); html += `<h2>${fmtInline(line.replace(/^##\s+/, ""))}</h2>`; }
    else if (/^#\s+/.test(line)) { closeList(); html += `<h1>${fmtInline(line.replace(/^#\s+/, ""))}</h1>`; }
    else if (/^\s*[-*]\s+/.test(line)) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${fmtInline(line.replace(/^\s*[-*]\s+/, ""))}</li>`;
    } else if (line.trim() === "") {
      closeList();
    } else {
      closeList();
      html += `<p>${fmtInline(line)}</p>`;
    }
  }
  closeList(); closeTable();
  return linkifyEntitiesInHtml(html, mentionedUniques || [], mentionedSkills || [], mentionedBases || [], mentionedPassives || [], matched);
}
