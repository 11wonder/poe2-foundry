function apiUrl(path) {
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}lang=${encodeURIComponent(ACTIVE_LANG)}`;
}

// Shared transport for localized read-only catalog endpoints.
function getCatalogJson(path) {
  return fetch(apiUrl(path)).then(response => response.json());
}
