import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { apiFetch, getStoredTheme, setStoredTheme } from "../api";
import type { OllamaStatus, ThemeMode, User, UserSettings } from "../types";

interface AuthContextValue {
  user: User | null;
  setUser: React.Dispatch<React.SetStateAction<User | null>>;
  settings: UserSettings;
  setSettings: React.Dispatch<React.SetStateAction<UserSettings>>;
  loading: boolean;
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => Promise<void>;
  ollamaStatus: OllamaStatus;
  setOllamaGenerating: (active: boolean) => void;
  refreshHealth: () => Promise<void>;
  loginSuccess: (user: User) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const DEFAULT_SETTINGS: UserSettings = {
  theme: "dark",
  default_model: "",
  default_mode: "Auto",
  default_threshold: 0.55,
  default_temperature: 0.2,
  default_kb_id: null,
  default_eval_method: "Hybrid + rerank",
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [settings, setSettings] = useState<UserSettings>({ ...DEFAULT_SETTINGS, theme: getStoredTheme() });
  const [loading, setLoading] = useState(true);
  const [theme, setThemeState] = useState<ThemeMode>(getStoredTheme());
  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatus>("disconnected");
  const [localGenerating, setLocalGenerating] = useState(false);

  useEffect(() => {
    setStoredTheme(theme);
  }, [theme]);

  const setTheme = useCallback((next: ThemeMode) => {
    setThemeState(next);
    setStoredTheme(next);
  }, []);

  const refreshHealth = useCallback(async () => {
    try {
      const h = await apiFetch<{ ollama_status?: OllamaStatus; ollama_connected?: boolean }>("/api/health");
      if (localGenerating) {
        setOllamaStatus("generating");
      } else if (h.ollama_status) {
        setOllamaStatus(h.ollama_status);
      } else {
        setOllamaStatus(h.ollama_connected ? "connected" : "disconnected");
      }
    } catch {
      setOllamaStatus("disconnected");
    }
  }, [localGenerating]);

  const setOllamaGenerating = useCallback(
    (active: boolean) => {
      setLocalGenerating(active);
      setOllamaStatus(active ? "generating" : "connected");
      if (!active) {
        void refreshHealth();
      }
    },
    [refreshHealth]
  );

  const loadSession = useCallback(async () => {
    try {
      const [me, cfg] = await Promise.all([
        apiFetch<User>("/api/auth/me"),
        apiFetch<UserSettings>("/api/settings"),
      ]);
      setUser(me);
      setSettings(cfg);
      if (cfg.theme) setTheme(cfg.theme);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [setTheme]);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    void refreshHealth();
    const id = setInterval(() => {
      void refreshHealth();
    }, 8000);
    return () => clearInterval(id);
  }, [refreshHealth]);

  const toggleTheme = useCallback(async () => {
    const next: ThemeMode = theme === "dark" ? "light" : "dark";
    setTheme(next);
    if (user) {
      try {
        const updated = await apiFetch<UserSettings>("/api/settings", {
          method: "PUT",
          body: JSON.stringify({ theme: next }),
        });
        setSettings((prev) => ({ ...prev, ...updated }));
      } catch {
        // local toggle already applied
      }
    }
  }, [theme, user, setTheme]);

  const loginSuccess = useCallback(
    async (loggedUser: User) => {
      setUser(loggedUser);
      try {
        const cfg = await apiFetch<UserSettings>("/api/settings");
        setSettings(cfg);
        if (cfg.theme) setTheme(cfg.theme);
      } catch {
        // ignore
      }
    },
    [setTheme]
  );

  const logout = useCallback(async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    setUser(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      setUser,
      settings,
      setSettings,
      loading,
      theme,
      setTheme,
      toggleTheme,
      ollamaStatus,
      setOllamaGenerating,
      refreshHealth,
      loginSuccess,
      logout,
      refreshUser: loadSession,
    }),
    [
      user,
      settings,
      loading,
      theme,
      setTheme,
      toggleTheme,
      ollamaStatus,
      setOllamaGenerating,
      refreshHealth,
      loginSuccess,
      logout,
      loadSession,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
