import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowUp,
  Check,
  Copy,
  Edit3,
  FileText,
  MessageSquare,
  Paperclip,
  RefreshCw,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import { apiFetch, streamChat } from "../api";
import { useAuth } from "../context/AuthContext";
import { useChatList } from "../context/ChatListContext";
import { useToast } from "../context/ToastContext";
import MarkdownMessage from "../components/MarkdownMessage";
import type {
  AnswerMode,
  ChatMessage,
  ChatThread,
  KnowledgeBase,
  ModelsInfo,
  SourcePassage,
} from "../types";

const ROUTE_LABEL: Record<string, string> = {
  rag: "Knowledge base",
  general: "General AI",
  fallback: "Insufficient evidence",
};

const MODE_OPTIONS: { value: AnswerMode; label: string }[] = [
  { value: "Auto", label: "Auto" },
  { value: "Documents", label: "Knowledge base" },
  { value: "General", label: "General" },
];

const STARTER_PROMPTS = [
  {
    title: "Summarize key findings",
    prompt: "Summarize the main findings and takeaways from my uploaded documents.",
  },
  {
    title: "Extract facts & citations",
    prompt: "List the key concepts, metrics, or methods described in my knowledge base with citations.",
  },
  {
    title: "Compare concepts",
    prompt: "Compare two important approaches or terms mentioned across my documents.",
  },
];

export default function ChatPage() {
  const { chatId } = useParams();
  const navigate = useNavigate();
  const { settings, setOllamaGenerating } = useAuth();
  const { chats, refreshChats } = useChatList();
  const toast = useToast();

  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [activeChatId, setActiveChatId] = useState<number | null>(chatId ? Number(chatId) : null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingChat, setLoadingChat] = useState(false);

  const [kbId, setKbId] = useState<string>("");
  const [mode, setMode] = useState<AnswerMode>(settings.default_mode || "Auto");
  const [model, setModel] = useState<string>(settings.default_model || "");
  const [threshold, setThreshold] = useState<number>(settings.default_threshold ?? 0.55);
  const [temperature, setTemperature] = useState<number>(settings.default_temperature ?? 0.2);
  const [topK, setTopK] = useState<number>(settings.default_top_k ?? 4);
  const [useRerank, setUseRerank] = useState<boolean>(settings.default_rerank ?? true);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [copiedId, setCopiedId] = useState<string | number | null>(null);
  const [editingMsgId, setEditingMsgId] = useState<string | number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [selectedSource, setSelectedSource] = useState<{ index: number; source: SourcePassage } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const streamIdRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const skipNextLoadRef = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const loadControls = useCallback(async () => {
    try {
      const [kbRes, modRes] = await Promise.all([
        apiFetch<{ items: KnowledgeBase[] }>("/api/kbs"),
        apiFetch<ModelsInfo>("/api/models"),
      ]);
      setKbs(kbRes.items || []);
      const chatMods = modRes.chat_models || [];
      setModels(chatMods);
      setModel((prev) => {
        if (prev && chatMods.includes(prev)) return prev;
        if (modRes.active_model && chatMods.includes(modRes.active_model)) return modRes.active_model;
        return chatMods[0] || "";
      });
    } catch (err) {
      toastRef.current.error(err instanceof Error ? err.message : "Failed to load chat workspace.");
    }
  }, []);

  useEffect(() => {
    void loadControls();
  }, [loadControls]);

  useEffect(() => {
    const cid = chatId ? Number(chatId) : null;
    setActiveChatId(cid);
    setSelectedSource(null);
    setEditingMsgId(null);
    if (!cid) {
      setMessages([]);
      return;
    }
    if (skipNextLoadRef.current === cid) {
      skipNextLoadRef.current = null;
      return;
    }
    setLoadingChat(true);
    apiFetch<ChatThread>(`/api/chats/${cid}`)
      .then((data) => {
        setMessages(data.messages || []);
        if (data.kb_id) setKbId(String(data.kb_id));
      })
      .catch((err) => toastRef.current.error(err instanceof Error ? err.message : "Failed to load chat."))
      .finally(() => setLoadingChat(false));
  }, [chatId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streaming]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const copyText = async (id: string | number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      toast.success("Copied to clipboard.");
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      toast.error("Clipboard copy blocked by browser.");
    }
  };

  const handleAttachFile = async (file: File | null) => {
    if (!file) return;
    const targetKbId = kbId ? Number(kbId) : kbs[0]?.id;
    if (!targetKbId) {
      toast.error("Create a knowledge base first before attaching documents.");
      return;
    }
    setAttaching(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("background", "true");
      await apiFetch(`/api/kbs/${targetKbId}/documents`, { method: "POST", body: fd });
      setKbId(String(targetKbId));
      await loadControls();
      toast.success(`Attached "${file.name}" for background indexing.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Attachment upload failed.");
    } finally {
      setAttaching(false);
    }
  };

  const stopGeneration = async () => {
    const sid = streamIdRef.current;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (sid) {
      try {
        await apiFetch("/api/chat/stop", {
          method: "POST",
          body: JSON.stringify({ stream_id: sid }),
        });
      } catch {
        // ignore stop notify failure
      }
      streamIdRef.current = null;
    }
    setStreaming(false);
    setOllamaGenerating(false);
  };

  const runStream = async (opts: {
    question: string;
    regenerate?: boolean;
    editMessageId?: number;
    baseMessages: ChatMessage[];
  }) => {
    if (!model) {
      toast.error("No Ollama chat model installed. Check the Models page.");
      return;
    }
    setStreaming(true);
    setOllamaGenerating(true);
    const controller = new AbortController();
    abortRef.current = controller;
    streamIdRef.current = null;

    const tempAssistantId = `temp-a-${Date.now()}`;
    const optimistic: ChatMessage[] = [
      ...opts.baseMessages,
      ...(opts.regenerate ? [] : [{ id: `temp-u-${Date.now()}`, role: "user" as const, text: opts.question }]),
      { id: tempAssistantId, role: "assistant", text: "", sources: [], checks: [], pending: true },
    ];
    setMessages(optimistic);

    try {
      await streamChat(
        {
          chat_id: activeChatId,
          question: opts.question,
          mode,
          threshold,
          top_k: topK,
          use_rerank: useRerank,
          model,
          temperature,
          kb_id: kbId ? Number(kbId) : null,
          regenerate: Boolean(opts.regenerate),
          edit_message_id: opts.editMessageId ?? null,
          verify_evidence: true,
        },
        {
          signal: controller.signal,
          onRoute: (meta) => {
            streamIdRef.current = meta.stream_id;
            setMessages((prev) =>
              prev.map((m) => (m.id === tempAssistantId ? { ...m, route: meta.route } : m))
            );
          },
          onSources: ({ sources }) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === tempAssistantId ? { ...m, sources: sources || [] } : m))
            );
          },
          onTokens: ({ delta }) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === tempAssistantId ? { ...m, text: (m.text || "") + delta } : m))
            );
          },
          onEvidenceCheck: ({ checks, judgement_note }) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === tempAssistantId ? { ...m, checks: checks || [], judgement_note } : m
              )
            );
          },
          onDone: async (done) => {
            setActiveChatId(done.chat_id);
            const fullChat = await apiFetch<ChatThread>(`/api/chats/${done.chat_id}`);
            setMessages(fullChat.messages || []);
            void refreshChats();
            if (!chatId || Number(chatId) !== done.chat_id) {
              skipNextLoadRef.current = done.chat_id;
              navigate(`/chat/${done.chat_id}`, { replace: true });
            }
          },
        }
      );
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId
              ? {
                  ...m,
                  text: m.text ? `${m.text}\n\n*(Generation stopped)*` : "*(Generation stopped)*",
                  pending: false,
                }
              : m
          )
        );
      } else {
        const msg = err instanceof Error ? err.message : "Streaming chat failed.";
        toast.error(msg);
        setMessages((prev) => prev.filter((m) => m.id !== tempAssistantId));
      }
    } finally {
      abortRef.current = null;
      streamIdRef.current = null;
      setStreaming(false);
      setOllamaGenerating(false);
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = input.trim();
    if (!q || streaming) return;
    setInput("");
    await runStream({ question: q, baseMessages: messages });
  };

  const handleRegenerate = async () => {
    if (streaming || !activeChatId) return;
    const revIdx = [...messages].reverse().findIndex((m) => m.role === "user");
    if (revIdx === -1) return;
    const cutIdx = messages.length - 1 - revIdx;
    await runStream({
      question: messages[cutIdx].text,
      regenerate: true,
      baseMessages: messages.slice(0, cutIdx + 1),
    });
  };

  const handleEditResend = async (msg: ChatMessage) => {
    const updated = editDraft.trim();
    if (!updated || streaming || typeof msg.id !== "number") return;
    const idx = messages.findIndex((m) => m.id === msg.id);
    if (idx === -1) return;
    setEditingMsgId(null);
    setEditDraft("");
    await runStream({
      question: updated,
      editMessageId: msg.id,
      baseMessages: messages.slice(0, idx),
    });
  };

  const hasSavedUserTurn = messages.some((m) => m.role === "user" && typeof m.id === "number");
  const lastAssistantIdx = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "assistant") return i;
    }
    return -1;
  })();

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-white dark:bg-zinc-950">
      {/* FULL-WIDTH CHAT WORKSPACE */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Minimal Chat Mode & Model Toolbar */}
        <div className="shrink-0 border-b border-zinc-200/70 bg-white px-4 py-2 dark:border-zinc-800/70 dark:bg-zinc-950 sm:px-6">
          <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2">
            {/* Mode Switch */}
            <div className="inline-flex rounded-xl bg-zinc-100 p-0.5 dark:bg-zinc-900">
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setMode(opt.value)}
                  className={`rounded-[10px] px-3 py-1 text-xs font-medium transition-all ${
                    mode === opt.value
                      ? "bg-white text-zinc-950 shadow-sm dark:bg-zinc-800 dark:text-white"
                      : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* KB + Model + Advanced Toggle */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                aria-label="Knowledge base filter"
                value={kbId}
                onChange={(e) => setKbId(e.target.value)}
                className="rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs text-zinc-700 transition-colors hover:border-zinc-300 focus:border-indigo-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
              >
                <option value="">All knowledge bases</option>
                {kbs.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name} ({k.doc_count})
                  </option>
                ))}
              </select>

              <select
                aria-label="Chat model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 font-mono text-[11px] text-zinc-700 transition-colors hover:border-zinc-300 focus:border-indigo-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
              >
                {models.length === 0 && <option value="">No chat models</option>}
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                aria-expanded={showAdvanced}
                title="Retrieval & temperature controls"
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                  showAdvanced
                    ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/50 dark:bg-indigo-950/50 dark:text-indigo-300"
                    : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
                }`}
              >
                <SlidersHorizontal size={12} />
                <span className="hidden sm:inline">Tune</span>
              </button>
            </div>
          </div>

          {/* Expandable Advanced Sliders */}
          {showAdvanced && (
            <div className="mx-auto mt-2.5 flex max-w-4xl flex-wrap items-center gap-6 border-t border-zinc-100 pt-2.5 text-xs dark:border-zinc-800/70">
              <label className="flex items-center gap-2.5 text-zinc-600 dark:text-zinc-400">
                <span>Temperature</span>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.1"
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="w-24 accent-indigo-600"
                />
                <span className="w-8 font-mono text-[11px] text-zinc-900 dark:text-zinc-200">
                  {temperature.toFixed(1)}
                </span>
              </label>

              <label className="flex items-center gap-2.5 text-zinc-600 dark:text-zinc-400">
                <span>Retrieval threshold</span>
                <input
                  type="range"
                  min="0.2"
                  max="0.9"
                  step="0.05"
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  className="w-24 accent-indigo-600"
                />
                <span className="w-8 font-mono text-[11px] text-zinc-900 dark:text-zinc-200">
                  {threshold.toFixed(2)}
                </span>
              </label>

              <label className="flex items-center gap-2.5 text-zinc-600 dark:text-zinc-400">
                <span>Top-K</span>
                <input
                  type="range"
                  min="1"
                  max="12"
                  step="1"
                  value={topK}
                  onChange={(e) => setTopK(Number(e.target.value))}
                  className="w-20 accent-indigo-600"
                />
                <span className="w-5 font-mono text-[11px] text-zinc-900 dark:text-zinc-200">
                  {topK}
                </span>
              </label>

              <label className="inline-flex items-center gap-2 text-zinc-600 dark:text-zinc-400">
                <input
                  type="checkbox"
                  checked={useRerank}
                  onChange={(e) => setUseRerank(e.target.checked)}
                  className="rounded accent-indigo-600"
                />
                <span>BGE Reranker</span>
              </label>
            </div>
          )}
        </div>

        {/* Scrollable Conversation Area */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 py-6 sm:px-6 lg:max-w-4xl">
            {loadingChat ? (
              <div className="flex flex-1 flex-col gap-5 py-8">
                <div className="ml-auto skeleton h-10 w-2/5 rounded-2xl" />
                <div className="space-y-2.5">
                  <div className="skeleton h-4 w-3/4" />
                  <div className="skeleton h-4 w-11/12" />
                  <div className="skeleton h-4 w-2/3" />
                </div>
              </div>
            ) : messages.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
                <div className="mb-5 grid h-11 w-11 place-items-center rounded-2xl border border-zinc-200 bg-white text-indigo-600 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 dark:text-indigo-400">
                  <Shield size={22} />
                </div>
                <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-2xl">
                  What would you like to explore?
                </h2>
                <p className="mt-2 max-w-md text-sm text-zinc-500 dark:text-zinc-400">
                  Ask grounded questions across your knowledge bases with citations and sentence-level evidence verification.
                </p>

                <div className="mt-7 grid w-full max-w-2xl gap-2.5 sm:grid-cols-3">
                  {STARTER_PROMPTS.map((item) => (
                    <button
                      key={item.title}
                      type="button"
                      onClick={() => {
                        setInput(item.prompt);
                        textareaRef.current?.focus();
                      }}
                      className="rounded-2xl border border-zinc-200/90 bg-zinc-50/70 p-4 text-left transition-all hover:border-indigo-300 hover:bg-white hover:shadow-sm dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-indigo-500/50 dark:hover:bg-zinc-900"
                    >
                      <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {item.title}
                      </div>
                      <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                        {item.prompt}
                      </div>
                    </button>
                  ))}
                </div>

                {chats.length > 0 && (
                  <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
                    <span className="text-[11px] text-zinc-400">Continue:</span>
                    {chats.slice(0, 3).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => navigate(`/chat/${c.id}`)}
                        className="inline-flex max-w-[180px] items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3 py-1 text-[11px] text-zinc-600 transition-colors hover:border-indigo-300 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-indigo-500/50 dark:hover:text-zinc-100"
                      >
                        <MessageSquare size={11} className="shrink-0 text-indigo-500" />
                        <span className="truncate">{c.title}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-7 pb-4">
                {messages.map((m, idx) =>
                  m.role === "user" ? (
                    <article key={m.id || idx} className="group flex flex-col items-end gap-1">
                      {editingMsgId === m.id ? (
                        <div className="w-full max-w-xl space-y-2 rounded-2xl border border-indigo-400 bg-white p-3 dark:border-indigo-500 dark:bg-zinc-900">
                          <textarea
                            rows={3}
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            className="input-field"
                          />
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingMsgId(null)}
                              className="btn-secondary"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleEditResend(m)}
                              className="btn-primary"
                            >
                              Save & Resend
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-zinc-100 px-4 py-2.5 text-sm leading-relaxed text-zinc-900 dark:bg-zinc-800/90 dark:text-zinc-100 sm:max-w-[75%]">
                            {m.text}
                          </div>
                          {typeof m.id === "number" && !streaming && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMsgId(m.id);
                                setEditDraft(m.text);
                              }}
                              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-zinc-400 opacity-0 transition-opacity hover:text-zinc-700 group-hover:opacity-100 focus:opacity-100 dark:hover:text-zinc-200"
                            >
                              <Edit3 size={11} /> Edit
                            </button>
                          )}
                        </>
                      )}
                    </article>
                  ) : (
                    <article key={m.id || idx} className="flex items-start gap-3.5">
                      <div className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full border border-zinc-200 bg-white text-indigo-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-indigo-400">
                        <Shield size={13} />
                      </div>

                      <div className="min-w-0 flex-1 space-y-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            TrustRAG
                          </span>
                          {m.route && (
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                                m.route === "rag"
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/50 dark:text-emerald-300"
                                  : m.route === "fallback"
                                  ? "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/50 dark:text-amber-300"
                                  : "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-900/70 dark:bg-indigo-950/50 dark:text-indigo-300"
                              }`}
                            >
                              {ROUTE_LABEL[m.route] || m.route}
                            </span>
                          )}
                        </div>

                        {m.text ? (
                          <div className="text-sm leading-7 text-zinc-800 dark:text-zinc-100">
                            <MarkdownMessage text={m.text} />
                          </div>
                        ) : (
                          <div
                            data-testid="typing-indicator"
                            className="inline-flex items-center gap-1.5 py-1.5 text-xs text-zinc-500 dark:text-zinc-400"
                          >
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-500" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-500 [animation-delay:120ms]" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-500 [animation-delay:240ms]" />
                            <span>Thinking...</span>
                          </div>
                        )}

                        {m.text && (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void copyText(m.id, m.text)}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                            >
                              {copiedId === m.id ? <Check size={12} /> : <Copy size={12} />}
                              <span>{copiedId === m.id ? "Copied" : "Copy"}</span>
                            </button>
                            {idx === lastAssistantIdx && hasSavedUserTurn && !streaming && (
                              <button
                                type="button"
                                onClick={() => void handleRegenerate()}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                              >
                                <RefreshCw size={12} />
                                <span>Regenerate</span>
                              </button>
                            )}
                          </div>
                        )}

                        {/* Source Citations */}
                        {m.sources && m.sources.length > 0 && (
                          <div className="pt-1">
                            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                              <FileText size={12} />
                              <span>Citations (click any source to inspect passage)</span>
                            </div>
                            <div className="grid gap-2 sm:grid-cols-2">
                              {m.sources.map((src, sIdx) => (
                                <button
                                  key={sIdx}
                                  type="button"
                                  onClick={() => setSelectedSource({ index: sIdx + 1, source: src })}
                                  className={`rounded-xl border p-2.5 text-left transition-all ${
                                    selectedSource?.source === src
                                      ? "border-indigo-400 bg-indigo-50/50 dark:border-indigo-500/70 dark:bg-indigo-950/30"
                                      : "border-zinc-200/90 bg-zinc-50/70 hover:border-zinc-300 hover:bg-white dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-zinc-700"
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2 text-xs font-medium text-zinc-900 dark:text-zinc-100">
                                    <span className="truncate">
                                      [{sIdx + 1}] {src.doc}
                                      {src.page ? `, p.${src.page}` : ""}
                                    </span>
                                    {(src.rerank_score !== undefined || src.score !== undefined) && (
                                      <span className="shrink-0 font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                                        {src.rerank_score !== undefined
                                          ? `rr ${src.rerank_score.toFixed(2)}`
                                          : src.score}
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                                    {src.text}
                                  </p>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Sentence-level Evidence Check */}
                        {m.checks && m.checks.length > 0 && (
                          <details className="rounded-xl border border-zinc-200/90 bg-zinc-50/50 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/40">
                            <summary className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-zinc-700 dark:text-zinc-300">
                              <ShieldCheck size={13} className="text-indigo-500" />
                              <span>
                                Evidence check: {m.checks.filter((c) => c.source > 0).length}/
                                {m.checks.length} statements supported
                              </span>
                            </summary>
                            <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                              {m.judgement_note ||
                                "Model judgement — verify directly against the cited passages."}
                            </p>
                            <ul className="mt-2 space-y-1.5">
                              {m.checks.map((chk, cIdx) => (
                                <li
                                  key={cIdx}
                                  className={`rounded-lg px-2.5 py-1.5 ${
                                    chk.source > 0
                                      ? "bg-emerald-50/80 text-emerald-900 dark:bg-emerald-950/35 dark:text-emerald-200"
                                      : "bg-amber-50/80 text-amber-900 dark:bg-amber-950/35 dark:text-amber-200"
                                  }`}
                                >
                                  <span className="font-semibold">
                                    {chk.source > 0 ? `Supported [${chk.source}]` : "Unsupported"}:
                                  </span>{" "}
                                  {chk.claim}
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </div>
                    </article>
                  )
                )}
                <div ref={bottomRef} />
              </div>
            )}
          </div>
        </div>

        {/* Modern Floating Composer */}
        <div className="shrink-0 bg-white px-4 pb-4 pt-2 dark:bg-zinc-950 sm:px-6">
          <form onSubmit={handleSend} className="mx-auto w-full max-w-3xl lg:max-w-4xl">
            <div className="rounded-2xl border border-zinc-200 bg-white p-2 shadow-[0_2px_12px_rgba(0,0,0,0.05)] transition-all focus-within:border-zinc-300 focus-within:ring-2 focus-within:ring-indigo-500/10 dark:border-zinc-800 dark:bg-zinc-900 dark:shadow-none dark:focus-within:border-zinc-700">
              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={
                  model
                    ? "Ask anything about your documents..."
                    : "No chat model available — check Ollama on Models page"
                }
                disabled={!model}
                className="max-h-44 min-h-[44px] w-full resize-none bg-transparent px-2.5 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
              <div className="flex items-center justify-between gap-2 px-1 pt-1">
                <div className="flex items-center gap-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.docx,.txt,.md,.csv"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      e.target.value = "";
                      void handleAttachFile(f);
                    }}
                  />
                  <button
                    type="button"
                    disabled={attaching}
                    onClick={() => fileInputRef.current?.click()}
                    title="Attach document to knowledge base"
                    aria-label="Attach document"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    <Paperclip size={16} />
                  </button>
                  <span className="hidden text-[11px] text-zinc-400 sm:inline">
                    {attaching ? "Uploading..." : "Enter to send · Shift+Enter newline"}
                  </span>
                </div>

                {streaming ? (
                  <button
                    type="button"
                    onClick={() => void stopGeneration()}
                    aria-label="Stop"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-rose-700"
                  >
                    <Square size={12} />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!model || !input.trim()}
                    aria-label="Send"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-zinc-900 text-white transition-colors hover:bg-indigo-600 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-400 dark:bg-indigo-600 dark:hover:bg-indigo-500 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-600"
                  >
                    <ArrowUp size={16} />
                  </button>
                )}
              </div>
            </div>
            <p className="mt-1.5 text-center text-[11px] text-zinc-400 dark:text-zinc-500">
              TrustRAG runs locally via Ollama · Verify critical facts against cited sources.
            </p>
          </form>
        </div>
      </div>

      {/* On-Demand Citation Side Drawer */}
      {selectedSource && (
        <aside
          data-testid="citation-side-panel"
          className="flex h-full w-80 shrink-0 flex-col border-l border-zinc-200 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-zinc-900/80 xl:w-96"
        >
          <div className="flex items-start justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <div className="min-w-0">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                Source Passage [{selectedSource.index}]
              </span>
              <h3 className="mt-0.5 break-all text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {selectedSource.source.doc}
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                {selectedSource.source.page ? `Page ${selectedSource.source.page}` : "Document text"}
                {selectedSource.source.score !== undefined
                  ? ` · Score ${selectedSource.source.score}`
                  : ""}
              </p>
              {selectedSource.source.heading && (
                <p className="mt-1 text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  {selectedSource.source.heading}
                </p>
              )}
            </div>
            <button
              type="button"
              aria-label="Close citation panel"
              onClick={() => setSelectedSource(null)}
              className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            >
              <X size={16} />
            </button>
          </div>
          <div className="mt-3 flex-1 overflow-y-auto whitespace-pre-wrap rounded-xl border border-zinc-200/80 bg-white p-3.5 text-xs leading-relaxed text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
            {selectedSource.source.text}
          </div>
        </aside>
      )}
    </div>
  );
}
