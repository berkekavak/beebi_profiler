// Thin fetch client for the FastAPI backend.
// In production the UI is served from the same origin as the API (BASE = ""),
// so all calls are same-origin. In dev, set NEXT_PUBLIC_API_BASE.

const BASE = process.env.NEXT_PUBLIC_API_BASE || "";

async function request(path, { method = "GET", body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const j = await res.json();
      detail = j.detail || detail;
    } catch (_) {}
    throw new Error(detail);
  }
  return res.json();
}

export const api = {
  base: BASE,
  catalogs: () => request("/api/catalogs"),
  schemas: (catalog) => request(`/api/schemas?catalog=${encodeURIComponent(catalog)}`),
  tables: (catalog, schema) =>
    request(
      `/api/tables?catalog=${encodeURIComponent(catalog)}&schema=${encodeURIComponent(schema)}`
    ),
  load: (payload) => request("/api/load", { method: "POST", body: payload }),
  profile: (payload) => request("/api/profile", { method: "POST", body: payload }),
  column: (payload) => request("/api/column", { method: "POST", body: payload }),
  save: (payload) => request("/api/save", { method: "POST", body: payload }),
  // Model Monitor
  monitorRun: (tool) => request("/api/monitor/run", { method: "POST", body: { tool } }),
  monitorCancel: (runId) =>
    request("/api/monitor/cancel", { method: "POST", body: { run_id: runId } }),
  monitorStatus: (runId) =>
    request(`/api/monitor/run-status?run_id=${encodeURIComponent(runId)}`),
  monitorActiveRun: (tool) =>
    request(`/api/monitor/active-run?tool=${encodeURIComponent(tool)}`),
  monitorResults: (tool) =>
    request("/api/monitor/results", { method: "POST", body: { tool } }),
  // Dashboards
  dashboardDemand: () => request("/api/dashboards/demand"),
  dashboardDemandStoreArticles: (storePos) =>
    request(
      `/api/dashboards/demand/store-articles?store_pos=${encodeURIComponent(storePos)}`
    ),
  dashboardDemandSeries: (articles) =>
    request(
      `/api/dashboards/demand/series?articles=${encodeURIComponent(
        (articles?.articles || articles || []).join(",")
      )}${articles?.storePos ? `&store_pos=${encodeURIComponent(articles.storePos)}` : ""}`
    ),
  // Data Upload (Unity Catalog volume)
  uploadedFiles: () => request("/api/uploads/files"),
  uploadFiles: async (fileList) => {
    const form = new FormData();
    Array.from(fileList).forEach((f) => form.append("files", f));
    const res = await fetch(BASE + "/api/uploads", { method: "POST", body: form });
    if (!res.ok) {
      let detail = res.statusText;
      try {
        const j = await res.json();
        detail = j.detail || detail;
      } catch (_) {}
      throw new Error(detail);
    }
    return res.json();
  },
  deleteUploadedFile: (name) =>
    request(`/api/uploads/files/${encodeURIComponent(name)}`, { method: "DELETE" }),
  // returns a download URL for the Excel export (POST), handled via fetch+blob
  exportExcel: async (payload) => {
    const res = await fetch(BASE + "/api/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error("Export failed");
    return res.blob();
  },
  // PE + MDO pipeline
  mdoUpload: async (file) => {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(BASE + "/api/mdo/upload", { method: "POST", body: form });
    if (!res.ok) {
      let detail = res.statusText;
      try { const j = await res.json(); detail = j.detail || detail; } catch (_) {}
      throw new Error(detail);
    }
    return res.json();
  },
  peRun: (payload) => request("/api/pe/run", { method: "POST", body: payload }),
  peStatus: (runId) => request(`/api/pe/status/${encodeURIComponent(runId)}`),
  mdoRun: (payload) => request("/api/mdo/run", { method: "POST", body: payload }),
  mdoStatus: (runId) => request(`/api/mdo/status/${encodeURIComponent(runId)}`),
  mdoRecommendations: (params) => {
    const q = new URLSearchParams({
      output_schema: params.output_schema || "workspace.default",
      table_prefix: params.table_prefix || "beebi_ui_current",
      limit: params.limit || 5000,
      offset: params.offset || 0,
    });
    return request(`/api/mdo/recommendations?${q}`);
  },
};

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
