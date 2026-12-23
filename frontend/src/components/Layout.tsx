import { useEffect, useMemo, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  BarChart3,
  BookOpen,
  Check,
  Cpu,
  Edit2,
  FlaskConical,
  History,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Shield,
  Sun,
  Trash2,
  User,
  X,
} from "lucide-react";
import { apiFetch } from "../api";
import { useAuth } from "../context/AuthContext";
import { useChatList } from "../context/ChatListContext";
import { useToast } from "../context/ToastContext";
import type { ChatThread, ModelsInfo } from "../types";

const NAV_ITEMS = [
  { to: "/chat", label: "Chat", icon: MessageSquare, exact: true },
  { to: "/knowledge-base", label: "Knowledge Base", icon: BookOpen },
  { to: "/evaluation", label: "Evaluation", icon: FlaskConical },
  { to: "/analytics", label: "Analytics", icon: BarChart3 },
  { to: "/history", label: "History", icon: History },
  { to: "/models", label: "Models", icon: Cpu },
  { to: "/settings", label: "Settings", icon: Settings },
];

const PAGE_TITLES: Record<string, string> = {
  "/chat": "Chat Workspace",
  "/knowledge-base": "Knowledge Base",
  "/documents": "Knowledge Base",
  "/evaluation": "Evaluation",
  "/analytics": "Analytics",
  "/history": "History",
  "/models": "Models",
  "/profile": "Profile",
  "/settings": "Settings",
};

function groupChatsByDate(chats: ChatThread[]): { label: string; items: ChatThread[] }[] {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayMs = 24 * 60 * 60 * 1000;

  const today: ChatThread[] = [];
  const yesterday: ChatThread[] = [];
  const prev7: ChatThread[] = [];
  const older: ChatThread[] = [];

  for (const chat of chats) {
    const raw = chat.updated_at || chat.created_at;
    const parsed = raw ? Date.parse(raw.includes("T") ? raw : raw.replace(" ", "T") + "Z") : NaN;
    if (Number.isNaN(parsed)) {
      today.push(chat);
    } else if (parsed >= startOfToday) {
      today.push(chat);
    } else if (parsed >= startOfToday - dayMs) {
      yesterday.push(chat);
    } else if (parsed >= startOfToday - 7 * dayMs) {
      prev7.push(chat);
    } else {
      older.push(chat);
    }
  }

  return [
    { label: "Today", items: today },
    { label: "Yesterday", items: yesterday },
    { label: "Previous 7 days", items: prev7 },
    { label: "Older", items: older },
  ].filter((g) => g.items.length > 0);
}

export function OllamaStatusBadge() {
  const { ollamaStatus } = useAuth();
  const cfg =
    ollamaStatus === "generating"
      ? {
          label: "Ollama: generating",
          dot: "bg-amber-500 animate-pulse",
          pill: "border-amber-200 bg-amber-50/90 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/50 dark:text-amber-300",
        }
      : ollamaStatus === "connected"
      ? {
          label: "Ollama: connected",
          dot: "bg-emerald-500",
          pill: "border-emerald-200 bg-emerald-50/90 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/50 dark:text-emerald-300",
        }
      : {
          label: "Ollama: disconnected",
          dot: "bg-rose-500",
          pill: "border-rose-200 bg-rose-50/90 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-300",
        };
  return (
    <span
      data-testid="ollama-status-badge"
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${cfg.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} />
      <span>{cfg.label}</span>
    </span>
  );
}

export default function Layout() {
  const { user, settings, theme, toggleTheme, logout } = useAuth();
  const { chats, loading: chatsLoading, renameChat, deleteChat } = useChatList();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const { chatId: routeChatId } = useParams();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [activeModel, setActiveModel] = useState<string>(settings.default_model || "");

  const currentBase = "/" + (location.pathname.split("/")[1] || "chat");
  const isChatRoute = currentBase === "/chat";
  const activeChatId = routeChatId ? Number(routeChatId) : null;
  const title = PAGE_TITLES[currentBase] || "TrustRAG";

  // Keep active model pill synced with backend
  useEffect(() => {
    if (!user) return;
    apiFetch<ModelsInfo>("/api/models")
      .then((res) => {
        if (res.active_model) setActiveModel(res.active_model);
      })
      .catch(() => {});
  }, [user?.id, settings.default_model]);

  // Keyboard shortcut: Ctrl/Cmd + B toggles sidebar collapse on desktop
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setCollapsed((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? chats.filter((c) => c.title.toLowerCase().includes(q)) : chats;
    return groupChatsByDate(list);
  }, [chats, search]);

  const handleNewChat = () => {
    setDrawerOpen(false);
    setEditingId(null);
    navigate("/chat");
  };

  const handleOpenChat = (cid: number) => {
    setDrawerOpen(false);
    setEditingId(null);
    navigate(`/chat/${cid}`);
  };

  const startRename = (cid: number, currentTitle: string) => {
    setEditingId(cid);
    setEditDraft(currentTitle);
  };

  const commitRename = async (cid: number) => {
    const clean = editDraft.trim();
    if (!clean) {
      toast.error("Conversation title cannot be empty.");
      return;
    }
    try {
      await renameChat(cid, clean);
      setEditingId(null);
      setEditDraft("");
      toast.success("Conversation renamed.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to rename conversation.");
    }
  };

  const handleDeleteChat = async (cid: number) => {
    try {
      await deleteChat(cid);
      if (editingId === cid) {
        setEditingId(null);
        setEditDraft("");
      }
      if (activeChatId === cid) navigate("/chat");
      toast.success("Conversation deleted.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete conversation.");
    }
  };

  const handleLogout = async () => {
    await logout();
    toast.info("Signed out.");
    navigate("/login");
  };

  return (
    <div className="flex h-screen w-full overflow-hidden bg-white text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      {/* Mobile overlay backdrop */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-30 bg-zinc-950/50 backdrop-blur-[2px] lg:hidden"
          onClick={() => setDrawerOpen(false)}
        />
      )}

      {/* SINGLE COLLAPSIBLE LEFT SIDEBAR (~260px) */}
      <aside
        aria-label="Primary sidebar"
        className={`fixed inset-y-0 left-0 z-40 flex h-full shrink-0 flex-col border-r border-zinc-200/80 bg-[#f8f9fb] transition-all duration-200 ease-out dark:border-zinc-800/80 dark:bg-[#111113] lg:static lg:translate-x-0 ${
          collapsed ? "w-[68px]" : "w-[260px]"
        } ${drawerOpen ? "translate-x-0 shadow-2xl lg:shadow-none" : "-translate-x-full"}`}
      >
        {/* Top: Brand + Collapse + New Chat */}
        <div className="shrink-0 space-y-2.5 p-3">
          <div className={`flex items-center ${collapsed ? "justify-center" : "justify-between"} gap-2`}>
            {!collapsed && (
              <NavLink
                to="/"
                onClick={() => setDrawerOpen(false)}
                className="flex min-w-0 items-center gap-2.5 text-zinc-900 dark:text-zinc-100"
              >
                <div className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-zinc-900 text-white dark:bg-indigo-600">
                  <Shield size={15} />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold tracking-tight leading-tight">
                    TrustRAG
                  </div>
                  <div className="truncate text-[11px] leading-tight text-zinc-500 dark:text-zinc-400">
                    Domain Specific Chatbot
                  </div>
                </div>
              </NavLink>
            )}

            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={collapsed ? "Expand sidebar (Ctrl+B)" : "Collapse sidebar (Ctrl+B)"}
              className="hidden rounded-lg p-1.5 text-zinc-500 transition-colors hover:bg-zinc-200/60 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 lg:inline-flex"
            >
              {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
            </button>

            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Close navigation"
              className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 lg:hidden"
            >
              <X size={17} />
            </button>
          </div>

          <button
            type="button"
            onClick={handleNewChat}
            title="New Chat"
            aria-label="New Chat"
            className={`flex w-full items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-semibold text-zinc-900 shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-all hover:border-indigo-300 hover:text-indigo-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:border-indigo-500/60 dark:hover:text-indigo-300 ${
              collapsed ? "px-0" : ""
            }`}
          >
            <Plus size={15} className="shrink-0" />
            {!collapsed && <span>New Chat</span>}
          </button>
        </div>

        {/* Navigation Links */}
        <nav className="shrink-0 space-y-0.5 px-2.5 pb-2">
          {NAV_ITEMS.map(({ to, label, icon: Icon, exact }) => (
            <NavLink
              key={to}
              to={to}
              end={exact}
              title={collapsed ? label : undefined}
              onClick={() => setDrawerOpen(false)}
              className={({ isActive }) =>
                `flex items-center ${
                  collapsed ? "justify-center px-0" : "gap-2.5 px-2.5"
                } rounded-lg py-1.5 text-[13px] font-medium transition-colors ${
                  isActive
                    ? "bg-zinc-200/70 text-zinc-950 dark:bg-zinc-800/90 dark:text-white"
                    : "text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/50 dark:hover:text-zinc-100"
                }`
              }
            >
              <Icon size={15} className="shrink-0" />
              {!collapsed && <span className="truncate">{label}</span>}
            </NavLink>
          ))}
        </nav>

        {/* RECENT CHATS — Grouped & Searchable */}
        {!collapsed && (
          <div className="mt-1 flex min-h-0 flex-1 flex-col border-t border-zinc-200/75 px-2.5 pt-2.5 dark:border-zinc-800/75">
            <div className="relative mb-2 shrink-0">
              <Search
                size={13}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search chats..."
                aria-label="Search recent chats"
                className="w-full rounded-lg border border-transparent bg-zinc-200/50 py-1.5 pl-8 pr-2.5 text-xs text-zinc-800 placeholder:text-zinc-400 transition-colors focus:border-indigo-400/70 focus:bg-white focus:outline-none dark:bg-zinc-800/50 dark:text-zinc-200 dark:placeholder:text-zinc-500 dark:focus:bg-zinc-900"
              />
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto pb-2 pr-0.5">
              {chatsLoading && chats.length === 0 ? (
                <div className="space-y-1.5 px-1.5">
                  <div className="skeleton h-6 w-full" />
                  <div className="skeleton h-6 w-4/5" />
                  <div className="skeleton h-6 w-11/12" />
                </div>
              ) : filteredGroups.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-zinc-400 dark:text-zinc-500">
                  {search.trim() ? "No matching chats." : "No recent chats yet."}
                </p>
              ) : (
                filteredGroups.map((group) => (
                  <div key={group.label} className="space-y-0.5">
                    <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                      {group.label}
                    </div>
                    {group.items.map((chat) => {
                      const isActive = isChatRoute && activeChatId === chat.id;
                      const isEditing = editingId === chat.id;

                      return (
                        <div
                          key={chat.id}
                          className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                            isActive
                              ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200"
                              : "text-zinc-700 hover:bg-zinc-200/50 dark:text-zinc-300 dark:hover:bg-zinc-800/60"
                          }`}
                        >
                          {isEditing ? (
                            <form
                              className="flex flex-1 items-center gap-1"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void commitRename(chat.id);
                              }}
                            >
                              <input
                                autoFocus
                                value={editDraft}
                                onChange={(e) => setEditDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Escape") {
                                    setEditingId(null);
                                    setEditDraft("");
                                  }
                                }}
                                aria-label="Rename conversation"
                                className="min-w-0 flex-1 rounded border border-indigo-400 bg-white px-1.5 py-0.5 text-xs text-zinc-900 focus:outline-none dark:border-indigo-500 dark:bg-zinc-950 dark:text-zinc-100"
                              />
                              <button
                                type="submit"
                                aria-label="Save title"
                                className="rounded p-1 text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/50"
                              >
                                <Check size={12} />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(null);
                                  setEditDraft("");
                                }}
                                aria-label="Cancel rename"
                                className="rounded p-1 text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                              >
                                <X size={12} />
                              </button>
                            </form>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => handleOpenChat(chat.id)}
                                title={chat.title}
                                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                              >
                                <span className="truncate font-medium">{chat.title}</span>
                              </button>
                              <div
                                className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
                                  isActive
                                    ? "opacity-100"
                                    : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    startRename(chat.id, chat.title);
                                  }}
                                  aria-label={`Rename ${chat.title}`}
                                  title="Rename"
                                  className="rounded p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
                                >
                                  <Edit2 size={11} />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleDeleteChat(chat.id);
                                  }}
                                  aria-label={`Delete ${chat.title}`}
                                  title="Delete"
                                  className="rounded p-1 text-zinc-400 hover:bg-rose-100 hover:text-rose-600 dark:hover:bg-rose-950/60 dark:hover:text-rose-400"
                                >
                                  <Trash2 size={11} />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {collapsed && <div className="flex-1" />}

        {/* Bottom: User Profile + Sign Out */}
        <div className="shrink-0 border-t border-zinc-200/75 p-2.5 dark:border-zinc-800/75">
          <NavLink
            to="/profile"
            onClick={() => setDrawerOpen(false)}
            title={collapsed ? `${user?.display_name || user?.name} (${user?.role})` : undefined}
            className={`mb-1.5 flex items-center ${
              collapsed ? "justify-center px-0" : "gap-2.5 px-2"
            } rounded-lg py-1.5 transition-colors hover:bg-zinc-200/50 dark:hover:bg-zinc-800/60`}
          >
            <div className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-indigo-600 text-[11px] font-semibold text-white">
              {(user?.display_name || user?.name || "U")[0].toUpperCase()}
            </div>
            {!collapsed && (
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold leading-tight">
                  {user?.display_name || user?.name}
                </div>
                <div className="truncate text-[10px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  {user?.role}
                </div>
              </div>
            )}
            {!collapsed && <User size={13} className="shrink-0 text-zinc-400" />}
          </NavLink>
          <button
            type="button"
            onClick={() => void handleLogout()}
            title="Sign out"
            aria-label="Sign out"
            className={`flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-200/90 px-2.5 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-200/50 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 ${
              collapsed ? "px-0" : ""
            }`}
          >
            <LogOut size={13} />
            {!collapsed && <span>Sign out</span>}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-white dark:bg-zinc-950">
        <header className="z-20 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-zinc-200/80 bg-white/90 px-4 backdrop-blur dark:border-zinc-800/80 dark:bg-zinc-950/90 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open menu"
              className="rounded-lg border border-zinc-200 p-1.5 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800 lg:hidden"
            >
              <Menu size={18} />
            </button>
            <h1 className="truncate text-sm font-semibold tracking-tight sm:text-[15px]">{title}</h1>
            {activeModel && (
              <span className="hidden items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 font-mono text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 md:inline-flex">
                <Cpu size={11} className="text-indigo-500" />
                {activeModel}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <OllamaStatusBadge />
            <button
              type="button"
              onClick={() => void toggleTheme()}
              aria-label="Toggle theme"
              title="Toggle light/dark theme"
              className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
              <span className="hidden sm:inline">{theme === "dark" ? "Light" : "Dark"}</span>
            </button>
          </div>
        </header>

        <main
          className={
            isChatRoute
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8"
          }
        >
          <Outlet />
        </main>
      </div>
    </div>
  );
}
