import type { EvidenceCheck, RouteKind, SourcePassage, ThemeMode } from "./types";

const THEME_KEY = "trustrag_theme";
export const API_BASE = (import.meta.env.VITE_API_URL || "").trim().replace(/\/+$/, "");

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return API_BASE ? `${API_BASE}${normalized}` : normalized;
}

export function getStoredTheme(): ThemeMode {
  const val = localStorage.getItem(THEME_KEY);
  return val === "light" ? "light" : "dark";
}

export function setStoredTheme(theme: ThemeMode): void {
  localStorage.setItem(THEME_KEY, theme);
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.setAttribute("data-theme", theme);
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function formatErrorDetail(detail: unknown, fallback: string): string {
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail) && detail.length > 0) {
    const parts = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && "msg" in item) {
          return String((item as { msg: unknown }).msg).replace(/^Value error,\s*/i, "");
        }
        return "";
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join(" ");
  }
  return fallback;
}

export async function apiFetch<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const resp = await fetch(apiUrl(path), {
    ...options,
    headers,
    credentials: "include",
  });
  if (!resp.ok) {
    let msg = `Request failed (${resp.status})`;
    try {
      const data = await resp.json();
      msg = formatErrorDetail(data.detail ?? data.message, msg);
    } catch {
      // ignore non-JSON body
    }
    throw new ApiError(msg, resp.status);
  }
  const ct = resp.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    return (await resp.json()) as T;
  }
  return (await resp.text()) as unknown as T;
}

export interface StreamHandlers {
  signal: AbortSignal;
  onRoute?: (data: { route: RouteKind; chat_id: number | null; model: string; stream_id: string }) => void;
  onSources?: (data: { sources: SourcePassage[] }) => void;
  onTokens?: (data: { delta: string }) => void;
  onEvidenceCheck?: (data: { checks: EvidenceCheck[]; judgement_note?: string }) => void;
  onDone?: (data: {
    chat_id: number;
    message_id: number;
    route: RouteKind;
    sources: SourcePassage[];
    checks: EvidenceCheck[];
    seconds: number;
  }) => void;
}

export async function streamChat(
  payload: Record<string, unknown>,
  handlers: StreamHandlers
): Promise<void> {
  const resp = await fetch(apiUrl("/api/chat/stream"), {
    method: "POST",
    credentials: "include",
    signal: handlers.signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    let msg = `Request failed (${resp.status})`;
    try {
      const data = await resp.json();
      msg = formatErrorDetail(data.detail ?? data.message, msg);
    } catch {
      // ignore
    }
    throw new ApiError(msg, resp.status);
  }
  if (!resp.body) {
    throw new Error("Streaming response body missing.");
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() || "";
    for (const frame of frames) {
      if (!frame.trim()) continue;
      let eventName = "message";
      const dataLines: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      const parsed = JSON.parse(dataLines.join("\n"));
      if (eventName === "route") handlers.onRoute?.(parsed);
      else if (eventName === "sources") handlers.onSources?.(parsed);
      else if (eventName === "tokens") handlers.onTokens?.(parsed);
      else if (eventName === "evidence_check") handlers.onEvidenceCheck?.(parsed);
      else if (eventName === "done") handlers.onDone?.(parsed);
      else if (eventName === "error") throw new Error(parsed.detail || "Streaming failed.");
    }
  }
}
