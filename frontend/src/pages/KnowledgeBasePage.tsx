import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Eye,
  FileText,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { apiFetch } from "../api";
import { useToast } from "../context/ToastContext";
import type {
  DocumentChunk,
  DocumentItem,
  DocumentPreview,
  IndexingJob,
  KnowledgeBase,
} from "../types";

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function KnowledgeBasePage() {
  const toast = useToast();
  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [selectedKb, setSelectedKb] = useState<number | null>(null);
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [jobs, setJobs] = useState<IndexingJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [docSearch, setDocSearch] = useState("");
  const [showCreateKb, setShowCreateKb] = useState(false);

  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newSize, setNewSize] = useState(180);
  const [newOverlap, setNewOverlap] = useState(40);

  const [chunkSize, setChunkSize] = useState(180);
  const [chunkOverlap, setChunkOverlap] = useState(40);
  const [background, setBackground] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [preview, setPreview] = useState<DocumentPreview | null>(null);
  const [chunkView, setChunkView] = useState<{
    filename: string;
    total: number;
    chunks: DocumentChunk[];
  } | null>(null);
  const [chunkSearch, setChunkSearch] = useState("");

  const loadKbs = useCallback(
    async (keepId?: number | null) => {
      const res = await apiFetch<{ items: KnowledgeBase[] }>("/api/kbs");
      const items = res.items || [];
      setKbs(items);
      const active = items.find((k) => k.id === (keepId ?? selectedKb)) || items[0] || null;
      if (active) {
        setSelectedKb(active.id);
        setChunkSize(active.chunk_size);
        setChunkOverlap(active.chunk_overlap);
      }
      return active?.id ?? null;
    },
    [selectedKb]
  );

  const loadKbDetails = useCallback(async (kid: number | null) => {
    if (!kid) return;
    const [dRes, jRes] = await Promise.all([
      apiFetch<{ items: DocumentItem[] }>(`/api/kbs/${kid}/documents`),
      apiFetch<{ items: IndexingJob[] }>(`/api/documents/jobs?kb_id=${kid}`),
    ]);
    setDocs(dRes.items || []);
    setJobs(jRes.items || []);
  }, []);

  useEffect(() => {
    loadKbs()
      .then((kid) => loadKbDetails(kid))
      .catch((err) =>
        toast.error(err instanceof Error ? err.message : "Failed to load knowledge bases.")
      )
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!selectedKb) return;
    const hasActive = jobs.some((j) => j.status === "queued" || j.status === "processing");
    if (!hasActive) return;
    const id = setInterval(() => {
      void loadKbDetails(selectedKb).then(() => loadKbs(selectedKb));
    }, 1000);
    return () => clearInterval(id);
  }, [jobs, selectedKb, loadKbDetails, loadKbs]);

  const selectKb = async (kb: KnowledgeBase) => {
    setSelectedKb(kb.id);
    setChunkSize(kb.chunk_size);
    setChunkOverlap(kb.chunk_overlap);
    setPreview(null);
    setChunkView(null);
    await loadKbDetails(kb.id);
  };

  const uploadFiles = async (selectedFiles: File[]) => {
    if (!selectedKb || selectedFiles.length === 0) return;
    setUploading(true);
    try {
      for (const file of selectedFiles) {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("background", String(background));
        fd.append("chunk_size", String(chunkSize));
        fd.append("chunk_overlap", String(chunkOverlap));
        const res = await apiFetch<{ job_id?: string; chunks?: number }>(
          `/api/kbs/${selectedKb}/documents`,
          { method: "POST", body: fd }
        );
        toast.success(
          res.job_id
            ? `Queued ${file.name} for background indexing.`
            : `Indexed ${file.name} (${res.chunks ?? 0} chunks).`
        );
      }
      await loadKbs(selectedKb);
      await loadKbDetails(selectedKb);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const handleCreateKb = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const created = await apiFetch<KnowledgeBase>("/api/kbs", {
        method: "POST",
        body: JSON.stringify({
          name: newName.trim(),
          description: newDesc.trim(),
          chunk_size: Number(newSize),
          chunk_overlap: Number(newOverlap),
        }),
      });
      setNewName("");
      setNewDesc("");
      setShowCreateKb(false);
      await loadKbs(created.id);
      await loadKbDetails(created.id);
      toast.success(`Created "${created.name}".`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create knowledge base.");
    }
  };

  const handleSaveSettings = async () => {
    if (!selectedKb) return;
    try {
      await apiFetch(`/api/kbs/${selectedKb}`, {
        method: "PATCH",
        body: JSON.stringify({
          chunk_size: Number(chunkSize),
          chunk_overlap: Number(chunkOverlap),
        }),
      });
      await loadKbs(selectedKb);
      toast.success("Chunking defaults saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update KB defaults.");
    }
  };

  const handleDeleteKb = async () => {
    if (!selectedKb || kbs.length <= 1) return;
    try {
      await apiFetch(`/api/kbs/${selectedKb}`, { method: "DELETE" });
      setPreview(null);
      setChunkView(null);
      const nextId = await loadKbs(null);
      await loadKbDetails(nextId);
      toast.success("Deleted knowledge base.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    }
  };

  const handleReindex = async () => {
    if (!selectedKb) return;
    try {
      const res = await apiFetch<{ chunks: number }>(`/api/kbs/${selectedKb}/reindex`, {
        method: "POST",
      });
      await loadKbs(selectedKb);
      toast.success(`Re-indexed ${res.chunks} chunks into versioned ChromaDB collection.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Re-index failed.");
    }
  };

  const handleMigrate = async () => {
    if (!selectedKb) return;
    try {
      const res = await apiFetch<{ reports: Array<{ migrated_chunks: number; new_model: string; embed_dim: number | null; new_collection: string }> }>(
        `/api/kbs/${selectedKb}/migrate`,
        { method: "POST", body: JSON.stringify({ target_model: "bge-m3", delete_old: false }) }
      );
      await loadKbs(selectedKb);
      const rep = res.reports?.[0];
      toast.success(
        rep
          ? `Migrated ${rep.migrated_chunks} chunks to ${rep.new_model} (${rep.embed_dim || "?"}d). Old collection preserved.`
          : "Migration completed."
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Migration failed.");
    }
  };

  const openPreview = async (filename: string) => {
    try {
      const data = await apiFetch<DocumentPreview>(
        `/api/kbs/${selectedKb}/documents/${encodeURIComponent(filename)}/preview`
      );
      setChunkView(null);
      setPreview(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load preview.");
    }
  };

  const openChunks = async (filename: string, q = "") => {
    try {
      const data = await apiFetch<{ filename: string; total: number; chunks: DocumentChunk[] }>(
        `/api/kbs/${selectedKb}/documents/${encodeURIComponent(filename)}/chunks?search=${encodeURIComponent(q)}&limit=50`
      );
      setPreview(null);
      setChunkView(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load chunks.");
    }
  };

  const handleDeleteDoc = async (filename: string) => {
    try {
      await apiFetch(`/api/kbs/${selectedKb}/documents/${encodeURIComponent(filename)}`, {
        method: "DELETE",
      });
      if (preview?.filename === filename) setPreview(null);
      if (chunkView?.filename === filename) setChunkView(null);
      await loadKbs(selectedKb);
      await loadKbDetails(selectedKb);
      toast.success(`Deleted ${filename}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    }
  };

  const filteredDocs = useMemo(() => {
    const q = docSearch.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter(
      (d) =>
        d.filename.toLowerCase().includes(q) ||
        d.mime_type.toLowerCase().includes(q) ||
        d.status.toLowerCase().includes(q)
    );
  }, [docs, docSearch]);

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl space-y-4">
        <div className="skeleton h-8 w-64" />
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="skeleton h-20" />
          <div className="skeleton h-20" />
          <div className="skeleton h-20" />
        </div>
        <div className="skeleton h-48 w-full" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Knowledge bases</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Manage collections, OCR ingestion, structure-aware chunking, and vector indexing.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCreateKb((v) => !v)}
            className="btn-primary"
          >
            <Plus size={14} /> New Knowledge Base
          </button>
          {selectedKb && (
            <>
              <button
                type="button"
                onClick={() => void handleMigrate()}
                className="btn-secondary"
              >
                <Layers size={13} /> Migrate to BGE-M3
              </button>
              <button
                type="button"
                onClick={() => void handleReindex()}
                className="btn-secondary"
              >
                <RefreshCw size={13} /> Re-index
              </button>
            </>
          )}
          {selectedKb && kbs.length > 1 && (
            <button
              type="button"
              onClick={() => void handleDeleteKb()}
              className="btn-secondary text-rose-600 hover:border-rose-300 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
            >
              <Trash2 size={13} /> Delete KB
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Create KB Drawer */}
      {showCreateKb && (
        <form onSubmit={handleCreateKb} className="panel space-y-4 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Create knowledge base</h3>
            <button
              type="button"
              onClick={() => setShowCreateKb(false)}
              className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              <X size={15} />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
              placeholder="Collection name"
              className="input-field"
            />
            <input
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Optional description"
              className="input-field"
            />
            <input
              type="number"
              min={30}
              max={2000}
              value={newSize}
              onChange={(e) => setNewSize(Number(e.target.value))}
              aria-label="Default chunk size"
              placeholder="Chunk size"
              className="input-field"
            />
            <input
              type="number"
              min={0}
              max={500}
              value={newOverlap}
              onChange={(e) => setNewOverlap(Number(e.target.value))}
              aria-label="Default overlap"
              placeholder="Overlap"
              className="input-field"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowCreateKb(false)} className="btn-secondary">
              Cancel
            </button>
            <button type="submit" className="btn-primary">
              Create Collection
            </button>
          </div>
        </form>
      )}

      {/* Knowledge Base Selector Row */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {kbs.map((k) => {
          const active = selectedKb === k.id;
          return (
            <button
              key={k.id}
              type="button"
              onClick={() => void selectKb(k)}
              className={`rounded-2xl border p-4 text-left transition-all ${
                active
                  ? "border-indigo-400 bg-indigo-50/40 shadow-sm dark:border-indigo-500/70 dark:bg-indigo-950/25"
                  : "border-zinc-200/90 bg-white hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/60 dark:hover:border-zinc-700"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BookOpen
                    size={15}
                    className={active ? "text-indigo-600 dark:text-indigo-400" : "text-zinc-400"}
                  />
                  <span className="truncate text-sm font-semibold">{k.name}</span>
                </div>
                <span className="rounded-full bg-zinc-100 px-2 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                  {k.doc_count} docs
                </span>
              </div>
              <p className="mt-1 truncate text-xs text-zinc-500 dark:text-zinc-400">
                {k.description || "Isolated vector & BM25 collection"}
              </p>
              <div className="mt-2.5 flex flex-wrap gap-3 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                <span>{k.chunk_count} chunks</span>
                <span>
                  {k.chunk_size}/{k.chunk_overlap}w
                </span>
                <span className="text-indigo-600 dark:text-indigo-400">{k.embed_model}</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Drag & Drop Upload Zone */}
      <div className="panel p-5">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const dropped = Array.from(e.dataTransfer.files || []);
            void uploadFiles(dropped);
          }}
          onClick={() => fileInputRef.current?.click()}
          className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed px-6 py-8 text-center transition-all ${
            dragging
              ? "border-indigo-500 bg-indigo-50/50 dark:bg-indigo-950/25"
              : "border-zinc-300 bg-zinc-50/60 hover:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-950/60"
          }`}
        >
          <div className="mb-3 grid h-10 w-10 place-items-center rounded-xl bg-white text-indigo-600 shadow-sm dark:bg-zinc-900 dark:text-indigo-400">
            <UploadCloud size={20} />
          </div>
          <p className="text-sm font-medium">
            {uploading ? "Uploading documents..." : "Drop files here, or click to upload"}
          </p>
          <div className="mt-2.5 flex flex-wrap justify-center gap-1.5">
            {["PDF + OCR", "DOCX", "TXT", "MD", "CSV"].map((fmt) => (
              <span
                key={fmt}
                className="rounded-full border border-zinc-200 bg-white px-2.5 py-0.5 text-[10px] font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
              >
                {fmt}
              </span>
            ))}
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,.docx,.txt,.md,.csv"
            className="hidden"
            onChange={(e) => {
              const picked = Array.from(e.target.files || []);
              e.target.value = "";
              void uploadFiles(picked);
            }}
          />
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400">
              <span>Chunk</span>
              <input
                type="number"
                min={30}
                max={2000}
                value={chunkSize}
                onChange={(e) => setChunkSize(Number(e.target.value))}
                className="w-20 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-xs dark:border-zinc-800 dark:bg-zinc-950"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400">
              <span>Overlap</span>
              <input
                type="number"
                min={0}
                max={500}
                value={chunkOverlap}
                onChange={(e) => setChunkOverlap(Number(e.target.value))}
                className="w-16 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-xs dark:border-zinc-800 dark:bg-zinc-950"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={background}
                onChange={(e) => setBackground(e.target.checked)}
                className="rounded accent-indigo-600"
              />
              <span>Background indexing</span>
            </label>
          </div>
          <button type="button" onClick={() => void handleSaveSettings()} className="btn-secondary">
            Save KB defaults
          </button>
        </div>
      </div>

      {/* Indexing Progress */}
      {jobs.length > 0 && (
        <div className="panel space-y-3 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Indexing activity</h3>
            <button
              type="button"
              onClick={() => void loadKbDetails(selectedKb)}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              <RefreshCw size={12} /> Refresh
            </button>
          </div>
          <div className="space-y-2.5">
            {jobs.slice(0, 5).map((j) => (
              <div key={j.id} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="truncate font-medium">{j.filename}</span>
                  <span className="shrink-0 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                    {j.stage} · {j.processed_chunks}/{j.total_chunks || "?"} ·{" "}
                    {Math.round((j.progress || 0) * 100)}%
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  <div
                    className={`h-full rounded-full transition-all ${
                      j.status === "failed" ? "bg-rose-500" : "bg-indigo-600"
                    }`}
                    style={{ width: `${Math.round((j.progress || 0) * 100)}%` }}
                  />
                </div>
                {j.error && <p className="text-xs text-rose-500">{j.error}</p>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Documents Table with Search */}
      <div className="panel overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-zinc-200/80 px-5 py-3.5 dark:border-zinc-800/80 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-sm font-semibold">Documents ({filteredDocs.length})</h3>
          <div className="relative w-full sm:w-64">
            <Search
              size={13}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400"
            />
            <input
              type="text"
              value={docSearch}
              onChange={(e) => setDocSearch(e.target.value)}
              placeholder="Filter documents..."
              aria-label="Search documents"
              className="w-full rounded-lg border border-zinc-200 bg-zinc-50 py-1.5 pl-8 pr-3 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-zinc-950"
            />
          </div>
        </div>

        {filteredDocs.length === 0 ? (
          <div className="p-10 text-center">
            <FileText className="mx-auto mb-2 h-8 w-8 text-zinc-300 dark:text-zinc-600" />
            <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
              {docs.length === 0 ? "No documents indexed yet" : "No matching documents"}
            </p>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              {docs.length === 0
                ? "Upload a PDF, DOCX, TXT, MD, or CSV above to start asking grounded questions."
                : "Try clearing your document search filter."}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200/80 bg-zinc-50/70 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/80 dark:bg-zinc-950/60 dark:text-zinc-400">
                <tr>
                  <th className="px-5 py-2.5">Name</th>
                  <th className="px-3 py-2.5">Type</th>
                  <th className="px-3 py-2.5">Size</th>
                  <th className="px-3 py-2.5">Pages</th>
                  <th className="px-3 py-2.5">Chunks</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-5 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {filteredDocs.map((d) => (
                  <tr key={d.id} className="hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30">
                    <td className="px-5 py-3 font-medium text-zinc-900 dark:text-zinc-100">
                      {d.filename}
                    </td>
                    <td className="px-3 py-3 font-mono text-[11px] uppercase text-zinc-500">
                      {d.mime_type}
                    </td>
                    <td className="px-3 py-3 font-mono text-[11px] text-zinc-500">
                      {formatBytes(d.file_size)}
                    </td>
                    <td className="px-3 py-3 font-mono text-[11px]">{d.page_count || "—"}</td>
                    <td className="px-3 py-3 font-mono text-[11px]">{d.chunk_count}</td>
                    <td className="px-3 py-3">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          d.status === "ready"
                            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                            : "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                        }`}
                      >
                        {d.status}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void openPreview(d.filename)}
                          className="btn-secondary px-2.5 py-1 text-[11px]"
                        >
                          <Eye size={12} /> Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setChunkSearch("");
                            void openChunks(d.filename, "");
                          }}
                          className="btn-secondary px-2.5 py-1 text-[11px]"
                        >
                          <Layers size={12} /> Chunks
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDoc(d.filename)}
                          className="rounded-lg border border-transparent p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                          title="Delete document"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Preview Panel */}
      {preview && (
        <div className="panel space-y-3 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Preview · {preview.filename}</h3>
            <button type="button" onClick={() => setPreview(null)} className="btn-secondary py-1">
              Close
            </button>
          </div>
          <div className="max-h-96 space-y-3 overflow-y-auto pr-1">
            {preview.pages.map((pg, i) => (
              <div
                key={i}
                className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-950"
              >
                {pg.page && (
                  <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                    Page {pg.page}
                  </div>
                )}
                <pre className="whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                  {pg.text}
                </pre>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Chunk Viewer */}
      {chunkView && (
        <div className="panel space-y-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">
              Chunks · {chunkView.filename} ({chunkView.total})
            </h3>
            <button type="button" onClick={() => setChunkView(null)} className="btn-secondary py-1">
              Close
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void openChunks(chunkView.filename, chunkSearch);
            }}
            className="flex gap-2"
          >
            <input
              value={chunkSearch}
              onChange={(e) => setChunkSearch(e.target.value)}
              placeholder="Search inside chunks..."
              className="input-field py-1.5 text-xs"
            />
            <button type="submit" className="btn-primary">
              Search
            </button>
          </form>
          <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
            {chunkView.chunks.map((ch) => (
              <div
                key={ch.id}
                className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-950"
              >
                <div className="font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                  Chunk #{ch.chunk_index}
                  {ch.page ? ` · p.${ch.page}` : ""}
                  {ch.heading ? ` · ${ch.heading}` : ""} · {ch.char_count} chars
                </div>
                <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                  {ch.text}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
