"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { Banner, Badge, Button, Card, Field, Select, Spinner } from "@/components/ui";

const ACTIVE_STATES = ["PENDING", "QUEUED", "RUNNING", "TERMINATING", "BLOCKED"];
const RESULT_TONE = { SUCCESS: "ok", FAILED: "danger", CANCELED: "warn", TIMEDOUT: "danger" };

const DISCOUNT_OPTIONS = [
  { value: 0, label: "0%" },
  { value: 0.05, label: "5%" },
  { value: 0.075, label: "7.5%" },
  { value: 0.1, label: "10%" },
  { value: 0.15, label: "15%" },
  { value: 0.2, label: "20%" },
];

function isActive(s) { return s && ACTIVE_STATES.includes(s.life_cycle_state); }
function statusTone(s) { if (!s) return "neutral"; if (isActive(s)) return "warn"; return RESULT_TONE[s.result_state] || "neutral"; }
function statusLabel(s) { if (!s) return "—"; if (isActive(s)) return s.life_cycle_state; return s.result_state || s.life_cycle_state || "—"; }

function TaskProgress({ tasks }) {
  if (!tasks || tasks.length === 0) return null;
  return (
    <div className="mt-3 space-y-1.5">
      {tasks.map((t) => {
        const done = t.result_state === "SUCCESS";
        const failed = t.result_state === "FAILED";
        const running = isActive(t);
        return (
          <div key={t.task_key} className="flex items-center gap-2 text-xs text-ink-muted">
            <span className={`h-2 w-2 rounded-full flex-shrink-0 ${done ? "bg-emerald-400" : failed ? "bg-red-400" : running ? "bg-honey animate-pulse" : "bg-sand"}`} />
            <span className={done ? "text-ink" : failed ? "text-red-700" : ""}>{t.task_key}</span>
            {running && <span className="h-3 w-3 animate-spin rounded-full border-2 border-sand border-t-honey" />}
          </div>
        );
      })}
    </div>
  );
}

function StepSource({ onDone }) {
  const [tablePrefix, setTablePrefix] = useState("m5_pe");
  const [outputSchema, setOutputSchema] = useState("workspace.default");
  return (
    <Card className="p-6 space-y-5">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Step 1 of 3</p>
        <h3 className="mt-1 text-base font-bold text-ink">Select PE Output Source</h3>
        <p className="mt-1 text-sm text-ink-muted">MDO reads the Price Elasticity output tables. Enter the table prefix from a completed PE run.</p>
      </div>
      <div className="rounded-lg border border-line bg-sand/30 p-4 text-sm space-y-1">
        <p className="font-semibold text-ink text-xs uppercase tracking-wide text-ink-muted">How to find your table prefix</p>
        <p className="text-ink-muted">Run PE from the <strong>Price Elasticity</strong> tab first. That job writes to prefix <span className="font-mono text-xs bg-sand rounded px-1">m5_pe</span> by default.</p>
        <p className="text-ink-muted mt-1">MDO will read: <span className="font-mono text-xs">{outputSchema}.{tablePrefix}_mdo_input_ready</span></p>
      </div>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <Field label="Output Schema" hint="Unity Catalog catalog.schema">
          <input type="text" value={outputSchema} onChange={(e) => setOutputSchema(e.target.value.trim())} className="w-full rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-honey focus:ring-2 focus:ring-honey-100" />
        </Field>
        <Field label="Table Prefix" hint="Default is m5_pe (PE tab output). Use beebi_ui_current for older runs.">
          <input type="text" value={tablePrefix} onChange={(e) => setTablePrefix(e.target.value.trim())} className="w-full rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-honey focus:ring-2 focus:ring-honey-100" />
        </Field>
      </div>
      <div className="flex justify-end">
        <Button onClick={() => onDone({ output_schema: outputSchema, table_prefix: tablePrefix })} disabled={!tablePrefix.trim() || !outputSchema.trim()}>
          Continue to MDO Config →
        </Button>
      </div>
    </Card>
  );
}

function StepMDORun({ source, onDone }) {
  const [cfg, setCfg] = useState({
    allowed_scenario_discounts: [0, 0.05, 0.075, 0.1, 0.15, 0.2],
    max_discount: 0.2, max_abs_elasticity: 11, mdo_ready_threshold: 0.7,
    mdo_objective: "revenue", min_history_days: 30, min_price_variation: 0,
    min_discount_variation: 0.01, min_prediction_confidence: 0.6, min_sales_uplift_pct: 0,
  });
  const [mdoStatus, setMdoStatus] = useState(null);
  const [mdoRunId, setMdoRunId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pollRef = useRef(null);

  function toggleDiscount(val) {
    if (val === 0) return;
    setCfg((p) => {
      const next = p.allowed_scenario_discounts.includes(val)
        ? p.allowed_scenario_discounts.filter((d) => d !== val)
        : [...p.allowed_scenario_discounts, val].sort((a, b) => a - b);
      return { ...p, allowed_scenario_discounts: next };
    });
  }
  function setField(key, value) { setCfg((p) => ({ ...p, [key]: value })); }

  async function startMDO() {
    setError(""); setBusy(true);
    try {
      const result = await api.mdoRun({ pe_run_id: 0, output_schema: source.output_schema, table_prefix: source.table_prefix, mdo_config: cfg });
      setMdoRunId(result.mdo_run_id);
      setMdoStatus({ life_cycle_state: "PENDING", result_state: null, tasks: [] });
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    if (!mdoRunId || !isActive(mdoStatus)) { clearInterval(pollRef.current); return; }
    pollRef.current = setInterval(async () => {
      try { const s = await api.mdoStatus(mdoRunId); setMdoStatus(s); } catch (e) { setError(e.message); }
    }, 5000);
    return () => clearInterval(pollRef.current);
  }, [mdoRunId, mdoStatus]);

  useEffect(() => {
    if (mdoStatus?.life_cycle_state === "TERMINATED" && mdoStatus?.result_state === "SUCCESS") {
      onDone({ ...source, mdo_run_id: mdoRunId });
    }
  }, [mdoStatus, mdoRunId, source, onDone]);

  const running = isActive(mdoStatus);
  const failed = mdoStatus?.life_cycle_state === "TERMINATED" && mdoStatus?.result_state !== "SUCCESS";

  const pctField = (key, label, hint) => (
    <Field key={key} label={label} hint={hint}>
      <input type="number" min={0} max={100} step={1} value={+(cfg[key] * 100).toFixed(4)}
        onChange={(e) => setField(key, Number(e.target.value) / 100)} disabled={running}
        className="w-full rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-honey focus:ring-2 focus:ring-honey-100 disabled:bg-sand/50" />
    </Field>
  );

  return (
    <Card className="p-6 space-y-5">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Step 2 of 3</p>
        <h3 className="mt-1 text-base font-bold text-ink">Configure & Run MDO</h3>
        <p className="mt-1 text-sm text-ink-muted">Using PE output: <span className="font-mono text-xs">{source.output_schema}.{source.table_prefix}_*</span></p>
      </div>
      {error && <Banner tone="error">{error}</Banner>}
      {failed && <Banner tone="error">MDO job failed: {mdoStatus.state_message || "check the Databricks run page."}</Banner>}
      <Field label="Discount Scenarios" hint="0% is always included as the baseline">
        <div className="mt-1 flex flex-wrap gap-2">
          {DISCOUNT_OPTIONS.map(({ value, label }) => {
            const selected = cfg.allowed_scenario_discounts.includes(value);
            return (
              <button key={value} onClick={() => toggleDiscount(value)} disabled={value === 0 || running}
                className={`rounded-lg border px-3 py-1.5 text-sm font-semibold transition disabled:cursor-default ${selected ? "border-honey bg-honey text-ink" : "border-line bg-white text-ink-muted hover:border-honey-300"}`}>
                {label}
              </button>
            );
          })}
        </div>
      </Field>
      <div className="grid grid-cols-2 gap-5 sm:grid-cols-3">
        <Field label="MDO Objective">
          <Select value={cfg.mdo_objective} onChange={(v) => setField("mdo_objective", v)} options={[{ value: "revenue", label: "Revenue" }, { value: "units", label: "Units" }]} disabled={running} />
        </Field>
        {pctField("mdo_ready_threshold", "MDO Ready Threshold (%)", "Min % of items ready")}
        {pctField("max_discount", "Max Discount (%)", "")}
        <Field label="Max Abs Elasticity" hint="Outlier cap">
          <input type="number" min={1} step={1} value={cfg.max_abs_elasticity} onChange={(e) => setField("max_abs_elasticity", Number(e.target.value))} disabled={running} className="w-full rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-honey focus:ring-2 focus:ring-honey-100 disabled:bg-sand/50" />
        </Field>
        <Field label="Min History Days">
          <input type="number" min={0} step={1} value={cfg.min_history_days} onChange={(e) => setField("min_history_days", Number(e.target.value))} disabled={running} className="w-full rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-honey focus:ring-2 focus:ring-honey-100 disabled:bg-sand/50" />
        </Field>
        {pctField("min_prediction_confidence", "Min Prediction Confidence (%)", "")}
        {pctField("min_discount_variation", "Min Discount Variation (%)", "")}
        {pctField("min_sales_uplift_pct", "Min Sales Uplift (%)", "")}
      </div>
      {mdoStatus && (
        <div className="rounded-lg border border-line bg-sand/30 p-4">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-ink">MDO Job</span>
            <Badge tone={statusTone(mdoStatus)}>{statusLabel(mdoStatus)}</Badge>
            {mdoStatus.run_page_url && (
              <a href={mdoStatus.run_page_url} target="_blank" rel="noreferrer" className="ml-auto text-xs text-ink-muted underline">View in Databricks ↗</a>
            )}
          </div>
          <TaskProgress tasks={mdoStatus.tasks} />
        </div>
      )}
      <div className="flex justify-end">
        <Button onClick={startMDO} disabled={busy || running}>
          {running ? <><span className="h-4 w-4 animate-spin rounded-full border-2 border-sand border-t-honey" /> Running MDO…</> : "Run MDO Pipeline"}
        </Button>
      </div>
    </Card>
  );
}

const ACTION_TONE = { Include: "ok", Exclude: "danger", "No Change": "neutral" };
const REC_COLUMNS = [
  { key: "pe_article", label: "Article" }, { key: "pe_store_group", label: "Store" },
  { key: "date", label: "Date" }, { key: "current_discount", label: "Current Disc." },
  { key: "recommended_discount", label: "Rec. Disc." }, { key: "recommended_price", label: "Rec. Price" },
  { key: "recommended_revenue_lift_pct", label: "Rev. Lift %" }, { key: "recommended_quantity_lift_pct", label: "Qty Lift %" },
  { key: "recommended_elasticity", label: "Elasticity" }, { key: "action_flag", label: "Action" }, { key: "reason_code", label: "Reason" },
];

function fmt(key, val) {
  if (val === null || val === undefined) return "—";
  if (key.endsWith("_discount") || key.endsWith("_pct")) { const pct = Math.abs(Number(val)) <= 1 ? Number(val) * 100 : Number(val); return `${pct.toFixed(1)}%`; }
  if (key.endsWith("_price")) return `$${Number(val).toFixed(2)}`;
  if (key === "recommended_elasticity") return Number(val).toFixed(3);
  return String(val);
}

function downloadCsv(rows) {
  const headers = REC_COLUMNS.map((c) => c.label);
  const lines = rows.map((r) => REC_COLUMNS.map((c) => String(r[c.key] ?? "")).join(","));
  const csv = [headers.join(","), ...lines].join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  const a = document.createElement("a"); a.href = url; a.download = "mdo_recommendations.csv"; a.click(); URL.revokeObjectURL(url);
}

function StepResults({ runInfo }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionFilter, setActionFilter] = useState("All");
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 50;

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { const result = await api.mdoRecommendations({ output_schema: runInfo.output_schema, table_prefix: runInfo.table_prefix }); setData(result); }
    catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, [runInfo]);

  useEffect(() => { load(); }, [load]);

  const recs = data?.recommendations || [];
  const qs = data?.quality_summary || null;
  const filtered = actionFilter === "All" ? recs : recs.filter((r) => r.action_flag === actionFilter);
  const pageRows = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);

  return (
    <div className="space-y-5">
      <Card className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Step 3 of 3</p>
            <h3 className="mt-1 text-base font-bold text-ink">MDO Recommendations</h3>
            <p className="mt-1 text-sm text-ink-muted">Source: <span className="font-mono text-xs">{runInfo.output_schema}.{runInfo.table_prefix}_*</span></p>
          </div>
          <button onClick={load} className="rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink hover:bg-sand transition">↻ Refresh</button>
        </div>
        {loading && <div className="py-8"><Spinner label="Loading recommendations…" /></div>}
        {error && <Banner tone="error">{error}</Banner>}
        {qs && (
          <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {[
              { label: "MDO Ready %", value: `${(+(qs.mdo_ready_pct || 0) * 100).toFixed(1)}%` },
              { label: "Readiness", value: qs.mdo_readiness_status || "—" },
              { label: "Include", value: qs.include_count ?? "—" },
              { label: "Exclude", value: qs.exclude_count ?? "—" },
            ].map(({ label, value }) => (
              <div key={label} className="rounded-lg border border-line bg-sand/30 p-3">
                <p className="text-xs uppercase tracking-wide text-ink-muted">{label}</p>
                <p className="mt-1 text-xl font-extrabold tabular-nums text-ink">{value}</p>
              </div>
            ))}
          </div>
        )}
      </Card>

      {!loading && recs.length > 0 && (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
            <span className="text-sm font-semibold text-ink">{filtered.length.toLocaleString()} rows</span>
            <div className="flex items-center gap-2 ml-auto">
              <label className="text-xs text-ink-muted">Action</label>
              <select value={actionFilter} onChange={(e) => { setActionFilter(e.target.value); setPage(0); }} className="rounded-md border border-line bg-white px-2 py-1 text-sm outline-none focus:border-honey">
                {["All", "Include", "Exclude", "No Change"].map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
              <button onClick={() => downloadCsv(filtered)} className="rounded-lg border border-line bg-white px-3 py-1 text-xs font-semibold text-ink hover:bg-sand transition">↓ CSV</button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-line bg-sand/40">
                  {REC_COLUMNS.map((c) => <th key={c.key} className="whitespace-nowrap px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted">{c.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row, i) => (
                  <tr key={i} className="border-b border-line last:border-0 hover:bg-sand/20">
                    {REC_COLUMNS.map((c) => (
                      <td key={c.key} className="whitespace-nowrap px-4 py-2.5 text-ink">
                        {c.key === "action_flag"
                          ? <Badge tone={ACTION_TONE[row[c.key]] || "neutral"}>{row[c.key] || "—"}</Badge>
                          : fmt(c.key, row[c.key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-line px-5 py-3 text-sm">
              <span className="text-ink-muted">Page {page + 1} of {totalPages}</span>
              <div className="flex gap-2">
                <button disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="rounded-md border border-line px-3 py-1 text-xs font-semibold disabled:opacity-40 hover:bg-sand">← Prev</button>
                <button disabled={page >= totalPages - 1} onClick={() => setPage((p) => p + 1)} className="rounded-md border border-line px-3 py-1 text-xs font-semibold disabled:opacity-40 hover:bg-sand">Next →</button>
              </div>
            </div>
          )}
        </Card>
      )}
      {!loading && recs.length === 0 && !error && (
        <Banner tone="warn">No recommendations found for prefix <span className="font-mono text-xs">{runInfo.table_prefix}</span>. Make sure the MDO job completed successfully.</Banner>
      )}
    </div>
  );
}

const STEPS = ["PE Source", "Configure & Run", "Results"];

export default function MdoWizard() {
  const [step, setStep] = useState(0);
  const [source, setSource] = useState(null);
  const [runInfo, setRunInfo] = useState(null);

  function reset() { setStep(0); setSource(null); setRunInfo(null); }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        {STEPS.map((label, i) => {
          const done = i < step; const active = i === step;
          return (
            <div key={label} className="flex items-center gap-2 flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <div className={`h-6 w-6 flex-shrink-0 rounded-full flex items-center justify-center text-xs font-bold transition ${done ? "bg-emerald-400 text-white" : active ? "bg-honey text-ink" : "bg-sand text-ink-muted"}`}>
                  {done ? "✓" : i + 1}
                </div>
                <span className={`hidden sm:block text-xs font-semibold whitespace-nowrap ${active ? "text-ink" : done ? "text-emerald-600" : "text-ink-muted"}`}>{label}</span>
              </div>
              {i < STEPS.length - 1 && <div className={`flex-1 h-0.5 ${done ? "bg-emerald-300" : "bg-sand"}`} />}
            </div>
          );
        })}
        {step > 0 && <button onClick={reset} className="ml-4 flex-shrink-0 text-xs text-ink-muted underline hover:text-ink">Start over</button>}
      </div>

      {step === 0 && <StepSource onDone={(src) => { setSource(src); setStep(1); }} />}
      {step === 1 && source && <StepMDORun source={source} onDone={(info) => { setRunInfo(info); setStep(2); }} />}
      {step === 2 && runInfo && <StepResults runInfo={runInfo} />}
    </div>
  );
}
