import React, { useEffect, useMemo, useState } from "react";
import { BarChart3, Download, FileSpreadsheet, Play, RefreshCw, Upload } from "lucide-react";
import { apiFetch, apiUrl } from "../api";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import type { EvalRun, KnowledgeBase, RetrievalMethod } from "../types";

const METHODS: RetrievalMethod[] = ["Vector", "BM25", "Hybrid", "Hybrid + rerank"];

function formatPct(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  return `${(val * 100).toFixed(1)}%`;
}

function formatNum(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  return val.toFixed(3);
}

export default function EvaluationPage() {
  const { settings } = useAuth();
  const toast = useToast();

  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [chatModels, setChatModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);

  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [mode, setMode] = useState<"retrieval" | "rag">("retrieval");
  const [k, setK] = useState<number>(4);
  const [method, setMethod] = useState<RetrievalMethod>("Hybrid + rerank");
  const [selectedKbId, setSelectedKbId] = useState<string>("");
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [useRagas, setUseRagas] = useState<boolean>(true);

  const [compareIds, setCompareIds] = useState<number[]>([]);
  const [expandedRunId, setExpandedRunId] = useState<number | null>(null);
  const [chartMetric, setChartMetric] = useState<
    "recall_at_k" | "precision" | "mrr" | "faithfulness" | "answer_relevance" | "citation_support_rate"
  >("recall_at_k");

  async function loadAll() {
    setLoading(true);
    try {
      const [runsRes, kbsRes, modelsRes] = await Promise.all([
        apiFetch<{ items: EvalRun[] }>("/api/eval/runs"),
        apiFetch<{ items: KnowledgeBase[] }>("/api/kbs"),
        apiFetch<{ chat_models: string[]; active_model: string }>("/api/models"),
      ]);
      const items = runsRes.items || [];
      setRuns(items);
      setKbs(kbsRes.items || []);
      setChatModels(modelsRes.chat_models || []);
      if (!selectedModel && modelsRes.active_model) setSelectedModel(modelsRes.active_model);
      if (!selectedKbId && settings.default_kb_id) setSelectedKbId(String(settings.default_kb_id));
      if (items.length > 0 && compareIds.length === 0) {
        setCompareIds(items.slice(0, Math.min(4, items.length)).map((r) => r.id));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load evaluation runs.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleUploadEval(e: React.FormEvent) {
    e.preventDefault();
    if (!csvFile) {
      toast.error("Select a CSV test file first.");
      return;
    }
    setRunning(true);
    try {
      const form = new FormData();
      form.append("file", csvFile);
      form.append("mode", mode);
      form.append("k", String(k));
      form.append("method", method);
      form.append("use_ragas", String(useRagas));
      if (selectedKbId) form.append("kb_id", selectedKbId);
      if (selectedModel) form.append("model", selectedModel);

      const data = await apiFetch<{ runs?: unknown[] }>("/api/eval/upload", {
        method: "POST",
        body: form,
      });
      toast.success(
        mode === "retrieval"
          ? `Completed ${(data.runs || []).length} retrieval benchmarks.`
          : "Completed end-to-end RAG evaluation."
      );
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Evaluation failed.");
    } finally {
      setRunning(false);
    }
  }

  async function handleDownloadCsv() {
    try {
      const res = await fetch(apiUrl("/api/eval/export"), { credentials: "include" });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "evaluation.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to download CSV.");
    }
  }

  const toggleCompare = (id: number) =>
    setCompareIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const latest = runs[0] || null;
  const comparedRuns = useMemo(() => runs.filter((r) => compareIds.includes(r.id)), [runs, compareIds]);
  const chartRuns = comparedRuns.length > 0 ? comparedRuns : runs.slice(0, 6);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Evaluation</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Research metrics computed strictly from real runs against your indexed documents.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void loadAll()} disabled={loading} className="btn-secondary">
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadCsv()}
            disabled={runs.length === 0}
            className="btn-secondary"
          >
            <Download size={13} /> Export CSV
          </button>
        </div>
      </div>

      {/* Latest Run Metric Strip (real data only, "—" when empty) */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {[
          { label: "Precision@K", value: formatPct(latest?.precision) },
          { label: "Recall@K", value: formatPct(latest?.recall_at_k) },
          { label: "MRR", value: formatNum(latest?.mrr) },
          { label: "Faithfulness", value: formatPct(latest?.faithfulness) },
          { label: "Ctx Precision", value: formatPct(latest?.context_precision) },
          { label: "Ctx Recall", value: formatPct(latest?.context_recall) },
          { label: "Citation Sup.", value: formatPct(latest?.citation_support_rate) },
        ].map((m) => (
          <div key={m.label} className="panel p-3.5">
            <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              {m.label}
            </div>
            <div className="mt-1 font-mono text-base font-semibold tracking-tight">{m.value}</div>
          </div>
        ))}
      </div>

      {/* Upload & Run Benchmark */}
      <form onSubmit={handleUploadEval} className="panel space-y-4 p-5">
        <div className="flex items-center gap-2">
          <FileSpreadsheet size={15} className="text-indigo-500" />
          <h3 className="text-sm font-semibold">Run CSV Benchmark</h3>
        </div>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              Evaluation CSV
            </label>
            <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-zinc-300 bg-zinc-50 px-3 py-2 text-xs transition-colors hover:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-950">
              <Upload size={14} className="shrink-0 text-indigo-500" />
              <span className="truncate">{csvFile ? csvFile.name : "Choose .csv file..."}</span>
              <input
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => setCsvFile(e.target.files?.[0] || null)}
              />
            </label>
            <p className="mt-1 text-[10px] text-zinc-400">
              Columns: <code>question</code>, optional <code>doc</code>, <code>page</code>,{" "}
              <code>relevant_passages</code>, <code>reference</code>.
            </p>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              Mode
            </label>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as "retrieval" | "rag")}
              className="input-field"
            >
              <option value="retrieval">Retrieval comparison (Vector, BM25, Hybrid, Rerank)</option>
              <option value="rag">End-to-end RAG + local judge / RAGAS</option>
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              Knowledge base
            </label>
            <select
              value={selectedKbId}
              onChange={(e) => setSelectedKbId(e.target.value)}
              className="input-field"
            >
              <option value="">All my knowledge bases</option>
              {kbs.map((kb) => (
                <option key={kb.id} value={String(kb.id)}>
                  {kb.name} ({kb.doc_count} docs)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              Top-K passages
            </label>
            <input
              type="number"
              min={1}
              max={20}
              value={k}
              onChange={(e) => setK(Math.max(1, Math.min(20, Number(e.target.value) || 4)))}
              className="input-field"
            />
          </div>

          {mode === "rag" && (
            <>
              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  Retrieval strategy
                </label>
                <select
                  value={method}
                  onChange={(e) => setMethod(e.target.value as RetrievalMethod)}
                  className="input-field"
                >
                  {METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  Judge / Chat model
                </label>
                <select
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  className="input-field"
                >
                  {chatModels.length === 0 ? (
                    <option value="">Active default model</option>
                  ) : (
                    chatModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          {mode === "rag" ? (
            <label className="inline-flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
              <input
                type="checkbox"
                checked={useRagas}
                onChange={(e) => setUseRagas(e.target.checked)}
                className="rounded accent-indigo-600"
              />
              Prefer local RAGAS evaluator (falls back to Ollama judge if unavailable)
            </label>
          ) : (
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              Benchmarks Vector, BM25, Hybrid, and Hybrid + rerank in one run.
            </span>
          )}
          <button type="submit" disabled={running || !csvFile} className="btn-primary">
            <Play size={13} /> {running ? "Running..." : "Run Evaluation"}
          </button>
        </div>
      </form>

      {/* Run Comparison Chart */}
      {runs.length > 0 && (
        <div className="panel space-y-4 p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <BarChart3 size={15} className="text-indigo-500" />
              <h3 className="text-sm font-semibold">Run comparison</h3>
            </div>
            <select
              value={chartMetric}
              onChange={(e) => setChartMetric(e.target.value as typeof chartMetric)}
              className="input-field w-full sm:w-52"
            >
              <option value="recall_at_k">Recall@K</option>
              <option value="precision">Precision@K</option>
              <option value="mrr">MRR</option>
              <option value="faithfulness">Faithfulness (RAG)</option>
              <option value="answer_relevance">Answer Relevance (RAG)</option>
              <option value="citation_support_rate">Citation Support (RAG)</option>
            </select>
          </div>
          <div className="space-y-2.5">
            {chartRuns.map((run) => {
              const rawVal = run[chartMetric];
              const pct = typeof rawVal === "number" ? Math.max(0, Math.min(100, rawVal * 100)) : 0;
              return (
                <div key={run.id} className="grid grid-cols-12 items-center gap-3 text-xs">
                  <div className="col-span-4 truncate font-medium">
                    #{run.id} · {run.method}
                  </div>
                  <div className="col-span-6 h-2.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                    <div
                      className="h-full rounded-full bg-indigo-500 transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="col-span-2 text-right font-mono text-zinc-500">
                    {typeof rawVal === "number" ? formatPct(rawVal) : "—"}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Results Table */}
      <div className="panel overflow-hidden">
        <div className="flex items-center justify-between border-b border-zinc-200/80 px-5 py-3.5 dark:border-zinc-800/80">
          <h3 className="text-sm font-semibold">Evaluation history ({runs.length})</h3>
          <span className="text-[11px] text-zinc-500">Click any row to inspect question traces</span>
        </div>

        {loading ? (
          <div className="space-y-2 p-5">
            <div className="skeleton h-9 w-full" />
            <div className="skeleton h-9 w-full" />
          </div>
        ) : runs.length === 0 ? (
          <div className="p-10 text-center">
            <FileSpreadsheet className="mx-auto mb-2 h-8 w-8 text-zinc-300 dark:text-zinc-600" />
            <p className="text-sm font-medium">No evaluation runs yet</p>
            <p className="mt-1 text-xs text-zinc-500">
              Upload a CSV benchmark above to measure retrieval and RAG accuracy on real data.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200/80 bg-zinc-50/70 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/80 dark:bg-zinc-950/60 dark:text-zinc-400">
                <tr>
                  <th className="px-4 py-2.5">Compare</th>
                  <th className="px-3 py-2.5">Run</th>
                  <th className="px-3 py-2.5">Method</th>
                  <th className="px-3 py-2.5">Q / K</th>
                  <th className="px-3 py-2.5">Recall@K</th>
                  <th className="px-3 py-2.5">Precision</th>
                  <th className="px-3 py-2.5">MRR</th>
                  <th className="px-3 py-2.5">Faithfulness</th>
                  <th className="px-3 py-2.5">Citation Sup.</th>
                  <th className="px-4 py-2.5 text-right">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {runs.map((run) => {
                  const expanded = expandedRunId === run.id;
                  return (
                    <React.Fragment key={run.id}>
                      <tr
                        onClick={() => setExpandedRunId(expanded ? null : run.id)}
                        className="cursor-pointer hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30"
                      >
                        <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={compareIds.includes(run.id)}
                            onChange={() => toggleCompare(run.id)}
                            className="rounded accent-indigo-600"
                            aria-label={`Compare run ${run.id}`}
                          />
                        </td>
                        <td className="px-3 py-2.5 font-mono">#{run.id}</td>
                        <td className="px-3 py-2.5 font-medium">{run.method}</td>
                        <td className="px-3 py-2.5 font-mono">
                          {run.questions}/{run.k}
                        </td>
                        <td className="px-3 py-2.5 font-mono">{formatPct(run.recall_at_k)}</td>
                        <td className="px-3 py-2.5 font-mono">{formatPct(run.precision)}</td>
                        <td className="px-3 py-2.5 font-mono">{formatNum(run.mrr)}</td>
                        <td className="px-3 py-2.5 font-mono">{formatPct(run.faithfulness)}</td>
                        <td className="px-3 py-2.5 font-mono">
                          {formatPct(run.citation_support_rate)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono">
                          {run.latency_s !== undefined && run.latency_s !== null
                            ? `${run.latency_s}s`
                            : "—"}
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="bg-zinc-50/70 dark:bg-zinc-950/60">
                          <td colSpan={10} className="px-5 py-3.5">
                            <div className="space-y-2">
                              <div className="flex flex-wrap gap-4 text-[11px] text-zinc-500">
                                <span>Run at: {run.run_at || "—"}</span>
                                <span>Context precision: {formatPct(run.context_precision)}</span>
                                <span>Context recall: {formatPct(run.context_recall)}</span>
                                {run.evaluator && <span>Evaluator: {run.evaluator}</span>}
                                {run.ragas_error && (
                                  <span className="text-amber-500">{run.ragas_error}</span>
                                )}
                              </div>
                              {run.details && run.details.length > 0 ? (
                                <div className="space-y-1.5">
                                  {run.details.map((d, idx) => (
                                    <div
                                      key={idx}
                                      className="rounded-xl border border-zinc-200 bg-white p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900"
                                    >
                                      <p className="font-medium">{String(d.question)}</p>
                                      {d.answer && (
                                        <p className="mt-1 line-clamp-2 text-zinc-500">
                                          {String(d.answer)}
                                        </p>
                                      )}
                                      <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] text-zinc-500">
                                        {typeof d.recall_at_k === "number" && (
                                          <span>Recall: {formatPct(d.recall_at_k)}</span>
                                        )}
                                        {typeof d.faithfulness === "number" && (
                                          <span>Faithfulness: {formatPct(d.faithfulness)}</span>
                                        )}
                                        {typeof d.citation_support_rate === "number" && (
                                          <span>
                                            Citations: {formatPct(d.citation_support_rate)}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <p className="text-xs text-zinc-500">
                                  No per-question detail rows stored.
                                </p>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
