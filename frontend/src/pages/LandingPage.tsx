import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, BookOpen, CheckCircle2, Cpu, FlaskConical, Moon, Shield, Sun } from "lucide-react";
import { apiFetch } from "../api";
import { useAuth } from "../context/AuthContext";

export default function LandingPage() {
  const { user, theme, toggleTheme } = useAuth();
  const [health, setHealth] = useState<{ ollama_connected?: boolean; installed_models?: string[] } | null>(null);

  useEffect(() => {
    apiFetch<{ ollama_connected: boolean; installed_models: string[] }>("/api/health")
      .then(setHealth)
      .catch(() => setHealth({ ollama_connected: false, installed_models: [] }));
  }, []);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <div className="flex items-center gap-2.5">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-indigo-600 text-white">
            <Shield size={18} />
          </div>
          <div>
            <div className="text-sm font-bold sm:text-base">Domain Specific Chatbot with RAG</div>
            <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400">TrustRAG</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <a
            href="/docs"
            target="_blank"
            rel="noreferrer"
            className="hidden sm:inline-flex rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-900"
          >
            API Docs
          </a>
          <button
            type="button"
            onClick={() => void toggleTheme()}
            aria-label="Toggle theme"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-800 dark:hover:bg-slate-900"
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
            <span>{theme === "dark" ? "Light" : "Dark"}</span>
          </button>
          {user ? (
            <Link
              to="/chat"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
            >
              Open Workspace <ArrowRight size={14} />
            </Link>
          ) : (
            <>
              <Link
                to="/login"
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-800 dark:hover:bg-slate-900"
              >
                Log in
              </Link>
              <Link
                to="/register"
                className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
              >
                Register
              </Link>
            </>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-16 pt-12 sm:px-6 sm:pt-16">
        <div className="mx-auto max-w-3xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300">
            Local Ollama · Hybrid Vector + BM25 RRF · Evidence Verification
          </div>
          <h1 className="mt-5 text-3xl font-bold tracking-tight sm:text-5xl">
            Domain Specific Chatbot with RAG
          </h1>
          <p className="mt-4 text-base text-slate-600 dark:text-slate-400 sm:text-lg">
            Ask questions grounded in your private documents with ChromaDB vector indexing, cross-encoder reranking,
            clickable passage citations, sentence-level support checks, and local RAGAS evaluation.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            {user ? (
              <Link
                to="/chat"
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                Go to Chat <ArrowRight size={16} />
              </Link>
            ) : (
              <>
                <Link
                  to="/register"
                  className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
                >
                  Create Account <ArrowRight size={16} />
                </Link>
                <Link
                  to="/login"
                  className="rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Sign In
                </Link>
              </>
            )}
          </div>

          <div className="mt-6 inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
            <span
              className={`h-2 w-2 rounded-full ${
                health?.ollama_connected ? "bg-emerald-500" : "bg-amber-500"
              }`}
            />
            <span>
              {health
                ? health.ollama_connected
                  ? `Ollama connected (${health.installed_models?.length ?? 0} installed models)`
                  : "Ollama disconnected — run ollama serve locally"
                : "Checking Ollama connection..."}
            </span>
          </div>
        </div>

        <section className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              icon: BookOpen,
              title: "Knowledge Bases & OCR",
              desc: "Upload PDF, DOCX, TXT, MD, or CSV files with background indexing progress, OCR fallback, and a chunk viewer.",
            },
            {
              icon: CheckCircle2,
              title: "Citations & Support Check",
              desc: "Click any cited passage to inspect the source text in a side panel and review model-judged claim verification.",
            },
            {
              icon: FlaskConical,
              title: "Retrieval & RAGAS Eval",
              desc: "Compare Vector, BM25, Hybrid, and Reranked retrieval with Recall@K, MRR, faithfulness, and CSV export.",
            },
            {
              icon: Cpu,
              title: "100% Local Models",
              desc: "Runs privately on local Ollama models with strict per-user SQLite and ChromaDB data isolation.",
            },
          ].map(({ icon: Icon, title, desc }) => (
            <div
              key={title}
              className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
            >
              <Icon size={20} className="text-indigo-600 dark:text-indigo-400" />
              <h2 className="mt-3 text-sm font-semibold">{title}</h2>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">{desc}</p>
            </div>
          ))}
        </section>
      </main>
    </div>
  );
}
