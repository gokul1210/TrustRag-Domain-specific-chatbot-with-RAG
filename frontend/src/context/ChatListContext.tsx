import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { apiFetch } from "../api";
import { useAuth } from "./AuthContext";
import type { ChatThread } from "../types";

interface ChatListContextValue {
  chats: ChatThread[];
  loading: boolean;
  refreshChats: () => Promise<ChatThread[]>;
  renameChat: (chatId: number, title: string) => Promise<void>;
  deleteChat: (chatId: number) => Promise<void>;
}

const ChatListContext = createContext<ChatListContextValue | null>(null);

export function ChatListProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [chats, setChats] = useState<ChatThread[]>([]);
  const [loading, setLoading] = useState(false);

  const refreshChats = useCallback(async (): Promise<ChatThread[]> => {
    if (!user) {
      setChats([]);
      return [];
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ items: ChatThread[] }>("/api/chats");
      const items = res.items || [];
      setChats(items);
      return items;
    } catch {
      return [];
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!user) {
      setChats([]);
      return;
    }
    void refreshChats();
  }, [user?.id, refreshChats]);

  const renameChat = useCallback(async (chatId: number, title: string) => {
    const clean = title.trim();
    if (!clean) {
      throw new Error("Conversation title cannot be empty.");
    }
    await apiFetch(`/api/chats/${chatId}`, {
      method: "PATCH",
      body: JSON.stringify({ title: clean }),
    });
    setChats((prev) =>
      prev.map((c) => (c.id === chatId ? { ...c, title: clean } : c))
    );
  }, []);

  const deleteChat = useCallback(async (chatId: number) => {
    await apiFetch(`/api/chats/${chatId}`, { method: "DELETE" });
    setChats((prev) => prev.filter((c) => c.id !== chatId));
  }, []);

  const value = useMemo<ChatListContextValue>(
    () => ({ chats, loading, refreshChats, renameChat, deleteChat }),
    [chats, loading, refreshChats, renameChat, deleteChat]
  );

  return (
    <ChatListContext.Provider value={value}>{children}</ChatListContext.Provider>
  );
}

export function useChatList(): ChatListContextValue {
  const ctx = useContext(ChatListContext);
  if (!ctx) throw new Error("useChatList must be used within ChatListProvider");
  return ctx;
}
