/**
 * Generates a self-contained browser console snippet to export PoE2 Foundry
 * 0.4.x `localStorage` data (conversations, planner tree state, preferences)
 * into a downloadable JSON file without touching OAuth tokens.
 */
export function buildLegacyBrowserExportSnippet(): string {
  return [
    '(() => {',
    '  const BLOCK = /oauth|refresh_token|access_token|id_token|api_key|apikey/i;',
    '  const entries = {};',
    '  let skipped = 0;',
    '  for (let i = 0; i < localStorage.length; i++) {',
    '    const k = localStorage.key(i);',
    '    if (!k) continue;',
    '    if (!/(^p2f[_.-]|poe2|planner|conv|build|chat|tree|bdcard|unique_tag|runtime_settings)/i.test(k)) continue;',
    '    if (BLOCK.test(k)) { skipped++; continue; }',
    '    const raw = localStorage.getItem(k);',
    '    try { entries[k] = raw ? JSON.parse(raw) : raw; } catch { entries[k] = raw; }',
    '  }',
    '  const payload = {',
    '    format: "poe2-foundry-legacy-browser-export",',
    '    schema_version: 1,',
    '    exported_at: new Date().toISOString(),',
    '    origin: location.origin,',
    '    skipped_secret_keys: skipped,',
    '    entries',
    '  };',
    '  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });',
    '  const a = document.createElement("a");',
    '  a.href = URL.createObjectURL(blob);',
    '  a.download = "p2f-legacy-browser-" + new Date().toISOString().slice(0, 10) + ".json";',
    '  document.body.appendChild(a);',
    '  a.click();',
    '  a.remove();',
    '  URL.revokeObjectURL(a.href);',
    '  console.log("[P2F] Exported", Object.keys(entries).length, "keys (skipped", skipped, "secret keys).");',
    '})();',
  ].join('\n');
}

/**
 * Wraps the legacy browser export snippet as a `javascript:` bookmarklet URI.
 */
export function buildLegacyBrowserBookmarklet(): string {
  const compact = buildLegacyBrowserExportSnippet()
    .split('\n')
    .map((line) => line.trim())
    .join(' ');
  return `javascript:${encodeURIComponent(compact)}`;
}
