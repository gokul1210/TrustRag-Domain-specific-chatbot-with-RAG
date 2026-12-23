import React, { useEffect, useState } from "react";
import { Check, CheckCircle2, Copy, Cpu, Play, RefreshCw, Terminal, XCircle } from "lucide-react";
import { apiFetch } from "../api";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import type { ModelsInfo } from "../types";

const PULL_COMMANDS = `ollama pull bge-m3            # 1024-dim multilingual embeddings
ollama pull qwen2.5:7b        # Primary RAG chat model (~4.7 GB)
ollama pull llama3.2          # Lightweight fallback (~2.0 GB)
ollama pull nomic-embed-text  # Legacy 768-dim embeddings`;

export default function ModelsPage() {
  const { refreshHealth, refreshUser } = useAuth();
  const toast = useToast();

  const [info, setInfo] = useState<ModelsInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [settingModel, setSettingModel] = useState<string | null>(null);
  const [copiedCmds, setCopiedCmds] = useState(false);

  const [testModel, setTestModel] = useState("");
  const [testPrompt, setTestPrompt] = useState(
    "Say hello and confirm you are ready in one concise sentence."
  );
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    model: string;
    reply: string;
    latency_s: number;
  } | null>(null);

  async function loadModels() {
    setLoading(true);
    try {
      const res = await apiFetch<ModelsInfo>("/api/models");
      setInfo(res);
      if (!testModel && res.active_model) setTestModel(res.active_model);
      await refreshHealth();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to inspect Ollama models.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadModels();
  }, []);

  async function handleSetActive(model: string) {
    setSettingModel(model);
    try {
      await apiFetch("/api/models/active", {
        method: "PUT",
        body: JSON.stringify({ model }),
      });
      await Promise.all([loadModels(), refreshUser()]);
      toast.success(`Active chat model set to ${model}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to set active model.");
    } finally {
      setSettingModel(null);
    }
  }

  async function handleTestPrompt(e: React.FormEvent) {
    e.preventDefault();
    setTesting(true);
    setTestResult(null);
    try {
      const res = await apiFetch<{ model: string; reply: string; latency_s: number }>(
        "/api/models/test",
        {
          method: "POST",
          body: JSON.stringify({ model: testModel || undefined, prompt: testPrompt }),
        }
      );
      setTestResult(res);
      toast.success(`Responded in ${res.latency_s}s.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Test generation failed.");
    } finally {
      setTesting(false);
    }
  }

  const copyCommands = async () => {
    try {
      await navigator.clipboard.writeText(PULL_COMMANDS);
      setCopiedCmds(true);
      toast.success("Copied CLI commands.");
      setTimeout(() => setCopiedCmds(false), 1500);
    } catch {
      toast.error("Clipboard copy blocked.");
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Models</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Manage local or remote Ollama inference models, embeddings, and connection diagnostics.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadModels()}
          disabled={loading}
          className="btn-secondary self-start"
        >
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      {loading && !info ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="skeleton h-20" />
          <div className="skeleton h-20" />
          <div className="skeleton h-20" />
          <div className="skeleton h-20" />
        </div>
      ) : info ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="panel space-y-1 p-4">
              <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                Connection {info.ollama_mode ? `(${info.ollama_mode})` : ""}
              </div>
              <div className="flex items-center gap-1.5 text-sm font-semibold">
                {info.ollama_connected ? (
                  <>
                    <CheckCircle2 size={15} className="text-emerald-500" />
                    Connected ({info.status})
                  </>
                ) : (
                  <>
                    <XCircle size={15} className="text-rose-500" />
                    Disconnected
                  </>
                )}
              </div>
              {!info.ollama_connected && info.ollama_error && (
                <div className="truncate text-[11px] text-rose-500" title={info.ollama_error}>
                  {info.ollama_error}
                </div>
              )}
            </div>

            <div className="panel space-y-1 p-4">
              <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                Active chat model
              </div>
              <div className="truncate font-mono text-sm font-semibold">{info.active_model}</div>
            </div>

            <div className="panel space-y-1 p-4">
              <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                Embedding model
              </div>
              <div className="truncate font-mono text-sm font-semibold">
                {info.default_embed_model}
                {info.embed_dim ? ` (${info.embed_dim}d)` : ""}
              </div>
            </div>

            <div className="panel space-y-1 p-4">
              <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                Cross-encoder reranker
              </div>
              <div className="truncate text-sm font-semibold">
                {info.reranker_available ? info.rerank_model : "RRF fallback"}
              </div>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Installed Models */}
            <div className="panel space-y-3 p-5">
              <div className="flex items-center gap-2">
                <Cpu size={15} className="text-indigo-500" />
                <h3 className="text-sm font-semibold">
                  Installed chat models ({info.chat_models.length})
                </h3>
              </div>
              {info.chat_models.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  No chat models available. Run <code>ollama pull llama3.2</code>.
                </p>
              ) : (
                <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200/80 dark:divide-zinc-800/70 dark:border-zinc-800">
                  {info.chat_models.map((m) => {
                    const isActive = m === info.active_model;
                    return (
                      <div key={m} className="flex items-center justify-between px-4 py-2.5 text-xs">
                        <span className="font-mono font-medium">{m}</span>
                        {isActive ? (
                          <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                            Active
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleSetActive(m)}
                            disabled={settingModel === m}
                            className="btn-secondary px-2.5 py-1 text-[11px]"
                          >
                            {settingModel === m ? "Setting..." : "Set active"}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {info.embed_models.length > 0 && (
                <div className="pt-2">
                  <div className="mb-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    Embedding models installed
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {info.embed_models.map((em) => (
                      <span
                        key={em}
                        className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 font-mono text-[11px] dark:border-zinc-800 dark:bg-zinc-950"
                      >
                        {em}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Live Connection Test */}
            <form onSubmit={handleTestPrompt} className="panel space-y-4 p-5">
              <div className="flex items-center gap-2">
                <Play size={15} className="text-indigo-500" />
                <h3 className="text-sm font-semibold">Test connection</h3>
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  Target model
                </label>
                <select
                  value={testModel}
                  onChange={(e) => setTestModel(e.target.value)}
                  className="input-field"
                >
                  {info.chat_models.length === 0 ? (
                    <option value={info.active_model}>{info.active_model}</option>
                  ) : (
                    info.chat_models.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  Prompt
                </label>
                <textarea
                  rows={3}
                  value={testPrompt}
                  onChange={(e) => setTestPrompt(e.target.value)}
                  className="input-field"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={testing || !info.ollama_connected}
                  className="btn-primary"
                >
                  <Play size={13} /> {testing ? "Testing..." : "Run test prompt"}
                </button>
              </div>

              {testResult && (
                <div className="space-y-1.5 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="flex items-center justify-between font-mono text-[11px] text-zinc-500">
                    <span>{testResult.model}</span>
                    <span>{testResult.latency_s}s</span>
                  </div>
                  <p className="whitespace-pre-wrap leading-relaxed">{testResult.reply}</p>
                </div>
              )}
            </form>
          </div>
        </>
      ) : null}

      {/* Pull Models Reference */}
      <div className="panel space-y-2.5 p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal size={15} className="text-indigo-500" />
            <h3 className="text-sm font-semibold">Pull models via Ollama CLI</h3>
          </div>
          <button type="button" onClick={() => void copyCommands()} className="btn-secondary py-1">
            {copiedCmds ? <Check size={12} /> : <Copy size={12} />}
            <span>{copiedCmds ? "Copied" : "Copy"}</span>
          </button>
        </div>
        <pre className="overflow-x-auto rounded-xl border border-zinc-200/80 bg-zinc-50 p-3.5 font-mono text-xs text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
          {PULL_COMMANDS}
        </pre>
      </div>
    </div>
  );
}
