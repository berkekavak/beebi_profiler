"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import Plot from "@/components/Plot";
import { BRAND } from "@/lib/theme";
import { Badge, Banner, Button, Card, Field, Spinner } from "@/components/ui";

function fmtInt(v) {
  if (v === null || v === undefined) return "—";
  return Number(v).toLocaleString();
}

function fmtDate(v) {
  if (!v) return "—";
  const s = String(v);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

function fmtTimestamp(v) {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString();
}

function labelForStore(option) {
  if (!option) return "";
  const id = option.store_pos ?? option.id ?? option.value ?? option;
  const qty = option.total_qty ?? option.qty;
  return qty === undefined || qty === null
    ? String(id)
    : `${id} · ${Number(qty).toLocaleString()} units`;
}

function labelForArticle(option) {
  if (!option) return "";
  const id = option.group_article_id ?? option.id ?? option.value ?? option;
  const qty = option.total_qty ?? option.qty;
  return qty === undefined || qty === null
    ? String(id)
    : `${id} · ${Number(qty).toLocaleString()} units`;
}

export default function DemandDashboard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [selectedStore, setSelectedStore] = useState("");
  const [storeArticles, setStoreArticles] = useState([]);
  const [selectedArticles, setSelectedArticles] = useState([]);
  const [series, setSeries] = useState([]);
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [seriesError, setSeriesError] = useState("");

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.dashboardDemand();
      setData(res);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const storeOptions = useMemo(() => data?.store_options || [], [data]);
  const ts = data?.timeseries || [];
  const lastUpdated = fmtTimestamp(data?.last_updated?.timestamp);

  useEffect(() => {
    if (!storeOptions.length) return;
    if (!selectedStore) setSelectedStore(String(storeOptions[0].store_pos));
  }, [storeOptions, selectedStore]);

  const loadStoreArticles = useCallback(async (storePos) => {
    if (!storePos) {
      setStoreArticles([]);
      setSelectedArticles([]);
      return;
    }
    try {
      const res = await api.dashboardDemandStoreArticles(storePos);
      const options = res.articles || [];
      setStoreArticles(options);
      setSelectedArticles((prev) => {
        const prevValid = prev.filter((a) => options.some((o) => String(o.group_article_id) === String(a)));
        if (prevValid.length) return prevValid;
        return options[0] ? [String(options[0].group_article_id)] : [];
      });
    } catch (e) {
      setSeriesError(e.message);
      setStoreArticles([]);
      setSelectedArticles([]);
    }
  }, []);

  useEffect(() => {
    if (!selectedStore) return;
    loadStoreArticles(selectedStore);
  }, [selectedStore, loadStoreArticles]);

  const loadSeries = useCallback(async (storePos, articles) => {
    const unique = [...new Set((articles || []).map(String).filter(Boolean))];
    if (!storePos || !unique.length) {
      setSeries([]);
      return;
    }
    setSeriesLoading(true);
    setSeriesError("");
    try {
      const res = await api.dashboardDemandSeries({ storePos, articles: unique });
      setSeries(res.series || []);
    } catch (e) {
      setSeriesError(e.message);
      setSeries([]);
    } finally {
      setSeriesLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSeries(selectedStore, selectedArticles);
  }, [selectedStore, selectedArticles, loadSeries]);

  const overviewTrace = [
    {
      x: ts.map((r) => fmtDate(r.date)),
      y: ts.map((r) => r.total_qty),
      type: "scatter",
      mode: "lines",
      fill: "tozeroy",
      line: { color: BRAND.honeyDark, width: 2.5 },
      fillcolor: "rgba(250, 219, 73, 0.18)",
      hovertemplate: "%{x}<br>%{y:,.0f} units<extra></extra>",
      name: "All articles",
    },
  ];

  const compareTraces = useMemo(() => {
    const palette = [BRAND.honeyDark, BRAND.ink, "#8A7A5C", "#D9B36A"];
    const grouped = new Map();
    for (const row of series || []) {
      const key = String(row.group_article_id);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(row);
    }
    return [...grouped.entries()].map(([articleId, rows], idx) => ({
      x: rows.map((r) => fmtDate(r.date)),
      y: rows.map((r) => r.total_qty),
      type: "scatter",
      mode: "lines+markers",
      line: { color: palette[idx % palette.length], width: 2.5 },
      marker: { size: 5 },
      name: `Article ${articleId}`,
      hovertemplate: `%{x}<br>%{y:,.0f} units<extra></extra>`,
    }));
  }, [series]);

  const currentStoreArticles = storeArticles;
  const selectedStoreLabel = storeOptions.find((o) => String(o.store_pos) === String(selectedStore));

  return (
    <div className="space-y-6">
      <div className="rounded-xl2 border border-line bg-white/80 p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-extrabold tracking-tight text-ink">
                Demand Forecasting Dashboard
              </h2>
              {lastUpdated ? (
                <Badge tone="ok">Last updated: {lastUpdated}</Badge>
              ) : (
                <Badge tone="neutral">Freshness unknown</Badge>
              )}
            </div>
            <p className="mt-1 max-w-3xl text-sm text-ink-muted">
              Start from a store, drill into its articles, and compare multiple article demand curves.
            </p>
            {data?.table && (
              <p className="mt-1 text-xs text-ink-muted">Source table: {data.table}</p>
            )}
          </div>
          <Button variant="ghost" onClick={loadOverview} disabled={loading}>
            {loading ? "Refreshing…" : "↻ Refresh"}
          </Button>
        </div>
      </div>

      {error && <Banner tone="error">{error}</Banner>}

      {loading && !data ? (
        <Card className="p-6">
          <Spinner label="Loading dashboard…" />
        </Card>
      ) : data ? (
        <>
          <Card className="p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-ink">Predicted demand over time</h3>
              <Badge tone="target">All articles</Badge>
            </div>
            {ts.length ? (
              <Plot data={overviewTrace} height={330} />
            ) : (
              <p className="text-sm text-ink-muted">No time-series data.</p>
            )}
          </Card>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[0.9fr_1.1fr]">
            <Card className="p-4">
              <h3 className="text-sm font-bold text-ink">Store drill-down</h3>
              <p className="mt-1 text-xs text-ink-muted">
                Pick a store, then choose one or more articles from that store.
              </p>
              <div className="mt-4 grid gap-4">
                <Field label="Store">
                  <select
                    value={selectedStore}
                    onChange={(e) => setSelectedStore(e.target.value)}
                    className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm outline-none transition focus:border-honey focus:ring-2 focus:ring-honey-100"
                  >
                    {storeOptions.map((o) => {
                      const value = String(o.store_pos);
                      return (
                        <option key={value} value={value}>
                          {labelForStore(o)}
                        </option>
                      );
                    })}
                  </select>
                </Field>

                <Field
                  label="Articles"
                  hint="Select one article to start. Hold Ctrl/Cmd to add more."
                >
                  <select
                    multiple
                    size={8}
                    value={selectedArticles}
                    onChange={(e) => {
                      const values = Array.from(e.target.selectedOptions, (opt) => opt.value);
                      setSelectedArticles(values);
                    }}
                    className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm outline-none transition focus:border-honey focus:ring-2 focus:ring-honey-100"
                  >
                    {currentStoreArticles.map((o) => {
                      const value = String(o.group_article_id);
                      return (
                        <option key={value} value={value}>
                          {labelForArticle(o)}
                        </option>
                      );
                    })}
                  </select>
                </Field>

                <div className="rounded-lg border border-line bg-sand/35 p-3 text-xs text-ink-muted">
                  {selectedStoreLabel
                    ? `Store ${selectedStoreLabel.store_pos} is selected. ${currentStoreArticles.length} articles available.`
                    : "Select a store to load article choices."}
                </div>
              </div>
            </Card>

            <Card className="p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-ink">Selected article demand curves</h3>
                {selectedArticles.length ? (
                  <Badge tone="ok">{selectedArticles.length} selected</Badge>
                ) : (
                  <Badge tone="neutral">Select articles</Badge>
                )}
              </div>
              {seriesError && <Banner tone="error">{seriesError}</Banner>}
              {seriesLoading ? (
                <Spinner label="Loading article comparison…" />
              ) : compareTraces.length ? (
                <Plot
                  data={compareTraces}
                  height={420}
                  layout={{
                    legend: { orientation: "h", y: -0.24 },
                    margin: { l: 48, r: 16, t: 20, b: 60 },
                  }}
                />
              ) : (
                <p className="text-sm text-ink-muted">
                  Choose a store and at least one article to see the demand graph.
                </p>
              )}
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
