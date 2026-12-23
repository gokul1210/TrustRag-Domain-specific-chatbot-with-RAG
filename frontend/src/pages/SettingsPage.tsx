import React, { useEffect, useState } from "react";
import { Save, SlidersHorizontal } from "lucide-react";
import { apiFetch } from "../api";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import type { AnswerMode, KnowledgeBase, RetrievalMethod, ThemeMode, UserSettings } from "../types";

export default function SettingsPage() {
  const { settings, setSettings, setTheme, refreshUser } = useAuth();
  const toast = useToast();

  const [form, setForm] = useState<UserSettings>(settings);
  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [chatModels, setChatModels] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    async function load() {
      try {
        const [sRes, kbRes, mRes] = await Promise.all([
          apiFetch<UserSettings>("/api/settings"),
          apiFetch<{ items: KnowledgeBase[] }>("/api/kbs"),
          apiFetch<{ chat_models: string[] }>("/api/models"),
        ]);
        setForm(sRes);
        setKbs(kbRes.items || []);
        setChatModels(mRes.chat_models || []);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to load settings.");
      }
    }
    void load();
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await apiFetch<UserSettings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify(form),
      });
      setSettings(updated);
      setTheme(updated.theme);
      await refreshUser();
      toast.success("Preferences saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save settings.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-[var(--text-muted)]">
          Configure your default appearance, knowledge base, model, and RAG retrieval preferences.
        </p>
      </div>

      <form onSubmit={handleSave} className="panel space-y-5 p-5">
        <div className="flex items-center gap-2 border-b border-[var(--border)] pb-3">
          <SlidersHorizontal className="h-4 w-4 text-indigo-500" />
          <h2 className="text-sm font-semibold">Workspace Defaults</h2>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
              Interface theme
            </label>
            <select
              value={form.theme}
              onChange={(e) => {
                const nextTheme = e.target.value as ThemeMode;
                setForm({ ...form, theme: nextTheme });
                setTheme(nextTheme);
              }}
              className="input-field"
            >
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
              Default answer mode
            </label>
            <select
              value={form.default_mode}
              onChange={(e) => setForm({ ...form, default_mode: e.target.value as AnswerMode })}
              className="input-field"
            >
              <option value="Auto">Auto (route dynamically)</option>
              <option value="Documents">Knowledge base only</option>
              <option value="General">General chat only</option>
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
              Default Ollama chat model
            </label>
            <select
              value={form.default_model}
              onChange={(e) => setForm({ ...form, default_model: e.target.value })}
              className="input-field"
            >
              {chatModels.length === 0 ? (
                <option value={form.default_model}>{form.default_model}</option>
              ) : (
                chatModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
              Default knowledge base
            </label>
            <select
              value={form.default_kb_id ?? ""}
              onChange={(e) =>
                setForm({ ...form, default_kb_id: e.target.value ? Number(e.target.value) : null })
              }
              className="input-field"
            >
              <option value="">All knowledge bases</option>
              {kbs.map((kb) => (
                <option key={kb.id} value={kb.id}>
                  {kb.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-muted)]">
              Default evaluation retrieval method
            </label>
            <select
              value={form.default_eval_method}
              onChange={(e) =>
                setForm({ ...form, default_eval_method: e.target.value as RetrievalMethod })
              }
              className="input-field"
            >
              <option value="Hybrid + rerank">Hybrid + rerank</option>
              <option value="Hybrid">Hybrid</option>
              <option value="Vector">Vector</option>
              <option value="BM25">BM25</option>
            </select>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--text-muted)]">
                Auto-route evidence threshold
              </span>
              <span className="font-mono">{form.default_threshold.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={form.default_threshold}
              onChange={(e) => setForm({ ...form, default_threshold: Number(e.target.value) })}
              className="w-full accent-indigo-600"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--text-muted)]">
                Default generation temperature
              </span>
              <span className="font-mono">{form.default_temperature.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={form.default_temperature}
              onChange={(e) => setForm({ ...form, default_temperature: Number(e.target.value) })}
              className="w-full accent-indigo-600"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--text-muted)]">
                Default retrieval Top-K
              </span>
              <span className="font-mono">{form.default_top_k ?? 4}</span>
            </div>
            <input
              type="range"
              min={1}
              max={12}
              step={1}
              value={form.default_top_k ?? 4}
              onChange={(e) => setForm({ ...form, default_top_k: Number(e.target.value) })}
              className="w-full accent-indigo-600"
            />
          </div>

          <label className="flex items-center gap-2.5 self-end pb-1 text-xs font-medium text-[var(--text-muted)]">
            <input
              type="checkbox"
              checked={form.default_rerank ?? true}
              onChange={(e) => setForm({ ...form, default_rerank: e.target.checked })}
              className="rounded accent-indigo-600"
            />
            <span>Enable BGE cross-encoder reranker (`BAAI/bge-reranker-v2-m3`)</span>
          </label>
        </div>

        <div className="flex justify-end pt-2">
          <button type="submit" disabled={saving} className="btn-primary inline-flex items-center gap-2">
            <Save className="h-4 w-4" />
            {saving ? "Saving..." : "Save Settings"}
          </button>
        </div>
      </form>
    </div>
  );
}
