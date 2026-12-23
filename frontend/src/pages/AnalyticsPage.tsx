import React, { useEffect, useMemo, useState } from "react";
import { Activity, BookOpen, Clock, Layers, MessageSquare, RefreshCw, Sparkles } from "lucide-react";
import { apiFetch } from "../api";
import { useToast } from "../context/ToastContext";
import type { AnalyticsSummary } from "../types";

export default function AnalyticsPage() {
  const toast = useToast();
  const [data, setData] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);

  async function loadAnalytics() {
    setLoading(true);
    try {
      const res = await apiFetch<AnalyticsSummary>("/api/analytics");
      setData(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load analytics.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAnalytics();
  }, []);

  const routeEntries = data ? Object.entries(data.by_route) : [];
  const modelEntries = data ? Object.entries(data.by_model) : [];
  const dayEntries = useMemo(
    () => (data ? Object.entries(data.per_day).sort(([a], [b]) => a.localeCompare(b)) : []),
    [data]
  );

  // Weekly roll-up computed strictly from real per_day backend data
  const weeklyEntries = useMemo(() => {
    const map = new Map<string, number>();
    for (const [day, count] of dayEntries) {
      const dt = new Date(`${day}T00:00:00Z`);
      if (Number.isNaN(dt.getTime())) continue;
      const monday = new Date(dt);
      const offset = (dt.getUTCDay() + 6) % 7;
      monday.setUTCDate(dt.getUTCDate() - offset);
      const label = monday.toISOString().slice(0, 10);
      map.set(label, (map.get(label) || 0) + count);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [dayEntries]);

  const maxDayCount = dayEntries.reduce((m, [, v]) => Math.max(m, v), 1);
  const maxWeekCount = weeklyEntries.reduce((m, [, v]) => Math.max(m, v), 1);
  const ragCount = data?.by_route?.rag || 0;
  const generalCount = data?.by_route?.general || 0;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Analytics</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Real-time query volume, route usage, latency, and model distribution for your account.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAnalytics()}
          disabled={loading}
          className="btn-secondary self-start"
        >
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      {loading && !data ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="skeleton h-24" />
          <div className="skeleton h-24" />
          <div className="skeleton h-24" />
          <div className="skeleton h-24" />
        </div>
      ) : data ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              icon={<MessageSquare size={15} className="text-indigo-500" />}
              label="Total Queries"
              value={String(data.answers_generated)}
              sub={`${data.chats} conversation${data.chats === 1 ? "" : "s"}`}
            />
            <StatCard
              icon={<BookOpen size={15} className="text-indigo-500" />}
              label="Documents"
              value={String(data.documents)}
              sub={`${data.knowledge_bases} KB · ${data.chunks} chunks`}
            />
            <StatCard
              icon={<Layers size={15} className="text-indigo-500" />}
              label="RAG vs General AI"
              value={`${ragCount} / ${generalCount}`}
              sub={`${data.eval_runs} evaluation run${data.eval_runs === 1 ? "" : "s"}`}
            />
            <StatCard
              icon={<Clock size={15} className="text-indigo-500" />}
              label="Avg Response Time"
              value={data.avg_response_seconds !== null ? `${data.avg_response_seconds}s` : "—"}
              sub="Measured across real calls"
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="panel space-y-4 p-5">
              <div className="flex items-center gap-2">
                <Activity size={15} className="text-indigo-500" />
                <h3 className="text-sm font-semibold">Route usage</h3>
              </div>
              {routeEntries.length === 0 ? (
                <p className="text-xs text-zinc-500">No queries logged yet.</p>
              ) : (
                <BarBreakdown entries={routeEntries} total={data.answers_generated || 1} />
              )}
            </div>

            <div className="panel space-y-4 p-5">
              <div className="flex items-center gap-2">
                <Sparkles size={15} className="text-indigo-500" />
                <h3 className="text-sm font-semibold">Model usage</h3>
              </div>
              {modelEntries.length === 0 ? (
                <p className="text-xs text-zinc-500">No model usage logged yet.</p>
              ) : (
                <BarBreakdown entries={modelEntries} total={data.answers_generated || 1} />
              )}
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Daily Activity */}
            <div className="panel space-y-4 p-5">
              <h3 className="text-sm font-semibold">Daily activity</h3>
              {dayEntries.length === 0 ? (
                <p className="text-xs text-zinc-500">No daily activity logged yet.</p>
              ) : (
                <div className="flex items-end gap-3 overflow-x-auto pb-2 pt-4">
                  {dayEntries.map(([day, count]) => {
                    const heightPx = Math.max(8, Math.round((count / maxDayCount) * 120));
                    return (
                      <div key={day} className="flex min-w-[48px] flex-col items-center gap-1.5">
                        <span className="font-mono text-[11px] font-medium">{count}</span>
                        <div
                          className="w-7 rounded-t-md bg-indigo-500/90"
                          style={{ height: `${heightPx}px` }}
                          title={`${day}: ${count}`}
                        />
                        <span className="text-[10px] text-zinc-500">{day.slice(5)}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Weekly Trends */}
            <div className="panel space-y-4 p-5">
              <h3 className="text-sm font-semibold">Weekly trends</h3>
              {weeklyEntries.length === 0 ? (
                <p className="text-xs text-zinc-500">No weekly trend data logged yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {weeklyEntries.map(([weekStart, count]) => {
                    const pct = Math.round((count / maxWeekCount) * 100);
                    return (
                      <div key={weekStart} className="space-y-1 text-xs">
                        <div className="flex justify-between">
                          <span className="font-mono text-zinc-600 dark:text-zinc-300">
                            Week of {weekStart}
                          </span>
                          <span className="font-mono font-medium">{count}</span>
                        </div>
                        <div className="h-2 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                          <div
                            className="h-full rounded-full bg-violet-500"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="panel space-y-1.5 p-4">
      <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
        <span>{label}</span>
        {icon}
      </div>
      <div className="text-2xl font-semibold tracking-tight">{value}</div>
      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">{sub}</div>
    </div>
  );
}

function BarBreakdown({ entries, total }: { entries: [string, number][]; total: number }) {
  return (
    <div className="space-y-3">
      {entries.map(([label, count]) => {
        const pct = Math.round((count / total) * 100);
        return (
          <div key={label} className="space-y-1 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium capitalize">{label}</span>
              <span className="font-mono text-zinc-500">
                {count} ({pct}%)
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
              <div className="h-full rounded-full bg-indigo-500" style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
