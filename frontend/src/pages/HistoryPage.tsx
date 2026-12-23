import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, Edit2, MessageSquare, Plus, Search, Trash2, X } from "lucide-react";
import { apiFetch } from "../api";
import { useChatList } from "../context/ChatListContext";
import { useToast } from "../context/ToastContext";
import type { ChatThread, KnowledgeBase } from "../types";

export default function HistoryPage() {
  const navigate = useNavigate();
  const { refreshChats } = useChatList();
  const toast = useToast();

  const [chats, setChats] = useState<ChatThread[]>([]);
  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [query, setQuery] = useState("");
  const [kbFilter, setKbFilter] = useState("");
  const [loading, setLoading] = useState(true);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState("");

  async function loadChats(search = query, kbId = kbFilter) {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set("q", search.trim());
      if (kbId) params.set("kb_id", kbId);
      const qs = params.toString();
      const [chatRes, kbRes] = await Promise.all([
        apiFetch<{ items: ChatThread[] }>(`/api/chats${qs ? `?${qs}` : ""}`),
        apiFetch<{ items: KnowledgeBase[] }>("/api/kbs"),
      ]);
      setChats(chatRes.items || []);
      setKbs(kbRes.items || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load chat history.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadChats("", "");
  }, []);

  async function handleCreateNew() {
    try {
      const created = await apiFetch<ChatThread>("/api/chats", {
        method: "POST",
        body: JSON.stringify({
          title: "New chat",
          kb_id: kbFilter ? Number(kbFilter) : null,
        }),
      });
      await refreshChats();
      navigate(`/chat/${created.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create conversation.");
    }
  }

  async function handleRename(id: number) {
    const trimmed = editTitle.trim();
    if (!trimmed) {
      toast.error("Chat title cannot be empty.");
      return;
    }
    try {
      await apiFetch(`/api/chats/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ title: trimmed }),
      });
      setEditingId(null);
      toast.success("Conversation renamed.");
      await Promise.all([loadChats(), refreshChats()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Rename failed.");
    }
  }

  async function handleDelete(id: number) {
    try {
      await apiFetch(`/api/chats/${id}`, { method: "DELETE" });
      setChats((prev) => prev.filter((c) => c.id !== id));
      void refreshChats();
      toast.success("Conversation deleted.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    }
  }

  const kbName = (kbId?: number | null) =>
    kbs.find((k) => k.id === kbId)?.name || (kbId ? `KB #${kbId}` : "All knowledge bases");

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">History</h1>
          <p className="text-sm text-[var(--text-muted)]">
            Search, rename, resume, or delete your private conversations.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleCreateNew()}
          className="btn-primary inline-flex items-center gap-1.5 self-start"
        >
          <Plus className="h-4 w-4" />
          New Chat
        </button>
      </div>

      {/* Filter Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void loadChats(query, kbFilter);
        }}
        className="panel flex flex-col gap-3 p-4 sm:flex-row sm:items-center"
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search conversation titles or message text..."
            className="input-field pl-9"
          />
        </div>
        <select
          value={kbFilter}
          onChange={(e) => {
            const val = e.target.value;
            setKbFilter(val);
            void loadChats(query, val);
          }}
          className="input-field sm:w-56"
        >
          <option value="">All knowledge bases</option>
          {kbs.map((kb) => (
            <option key={kb.id} value={String(kb.id)}>
              {kb.name}
            </option>
          ))}
        </select>
        <button type="submit" className="btn-secondary">
          Search
        </button>
      </form>

      {/* Conversations List */}
      <div className="panel divide-y divide-[var(--border)]">
        {loading ? (
          <div className="p-8 text-center text-sm text-[var(--text-muted)]">Loading conversations...</div>
        ) : chats.length === 0 ? (
          <div className="p-10 text-center">
            <MessageSquare className="mx-auto mb-2 h-8 w-8 text-[var(--text-muted)]" />
            <p className="text-sm font-medium">No conversations found</p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Start a new chat or adjust your search filter.
            </p>
          </div>
        ) : (
          chats.map((chat) => (
            <div
              key={chat.id}
              className="flex flex-col gap-2 px-5 py-3.5 hover:bg-[var(--bg-soft)] sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1">
                {editingId === chat.id ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="input-field max-w-md py-1"
                      autoFocus
                    />
                    <button
                      type="button"
                      onClick={() => void handleRename(chat.id)}
                      className="btn-primary px-2.5 py-1.5"
                      title="Save title"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="btn-secondary px-2.5 py-1.5"
                      title="Cancel"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => navigate(`/chat/${chat.id}`)}
                    className="block w-full text-left"
                  >
                    <div className="truncate text-sm font-medium hover:text-indigo-500">
                      {chat.title}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]">
                      <span>{kbName(chat.kb_id)}</span>
                      {chat.updated_at && <span>Updated {chat.updated_at}</span>}
                    </div>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigate(`/chat/${chat.id}`)}
                  className="btn-secondary px-3 py-1.5 text-xs"
                >
                  Open
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(chat.id);
                    setEditTitle(chat.title);
                  }}
                  className="btn-secondary px-2.5 py-1.5"
                  title="Rename"
                >
                  <Edit2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(chat.id)}
                  className="btn-secondary px-2.5 py-1.5 text-rose-500 hover:border-rose-500/40"
                  title="Delete"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
