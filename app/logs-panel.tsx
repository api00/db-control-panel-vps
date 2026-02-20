"use client";

import { useEffect, useMemo, useState } from "react";
import type { DatabaseRecord } from "@/lib/types";

type AuditLevel = "info" | "warn" | "error";

interface AuditEvent {
  id: string;
  level: AuditLevel;
  action: string;
  message: string;
  dbId?: string;
  projectName?: string;
  timestamp: string;
  meta?: Record<string, string | number | boolean | null>;
}

interface LogsApiResponse {
  logs?: AuditEvent[];
  total?: number;
  filteredCount?: number;
  availableActions?: string[];
  availableDbIds?: string[];
  removed?: number;
  remaining?: number;
  error?: string;
}

interface LogFilterState {
  dbId: string;
  level: "" | AuditLevel;
  action: string;
  search: string;
  sinceHours: "0" | "24" | "168" | "720";
  sort: "desc" | "asc";
}

const initialFilters: LogFilterState = {
  dbId: "",
  level: "",
  action: "",
  search: "",
  sinceHours: "0",
  sort: "desc",
};

function formatTimestamp(value: string): string {
  if (!value) {
    return "unknown";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleString();
}

function buildQuery(filters: LogFilterState): string {
  const params = new URLSearchParams();
  params.set("limit", "300");
  params.set("sort", filters.sort);

  if (filters.dbId) {
    params.set("dbId", filters.dbId);
  }

  if (filters.level) {
    params.set("level", filters.level);
  }

  if (filters.action) {
    params.set("action", filters.action);
  }

  const search = filters.search.trim();
  if (search) {
    params.set("search", search);
  }

  if (filters.sinceHours !== "0") {
    params.set("sinceHours", filters.sinceHours);
  }

  return params.toString();
}

function toFilterPayload(filters: LogFilterState): Record<string, string | number> {
  const payload: Record<string, string | number> = {};

  if (filters.dbId) {
    payload.dbId = filters.dbId;
  }

  if (filters.level) {
    payload.level = filters.level;
  }

  if (filters.action) {
    payload.action = filters.action;
  }

  const search = filters.search.trim();
  if (search) {
    payload.search = search;
  }

  if (filters.sinceHours !== "0") {
    payload.sinceHours = Number(filters.sinceHours);
  }

  return payload;
}

export default function LogsPanel({ records }: { records: DatabaseRecord[] }) {
  const [filters, setFilters] = useState<LogFilterState>(initialFilters);
  const [appliedFilters, setAppliedFilters] = useState<LogFilterState>(initialFilters);

  const [logs, setLogs] = useState<AuditEvent[]>([]);
  const [availableActions, setAvailableActions] = useState<string[]>([]);
  const [availableDbIds, setAvailableDbIds] = useState<string[]>([]);

  const [total, setTotal] = useState(0);
  const [filteredCount, setFilteredCount] = useState(0);

  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  const dbNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const record of records) {
      map.set(record.id, record.projectName);
    }
    return map;
  }, [records]);

  function setFilter<K extends keyof LogFilterState>(key: K, value: LogFilterState[K]) {
    setFilters((previous) => ({ ...previous, [key]: value }));
  }

  function getDbLabel(dbId: string): string {
    const name = dbNameById.get(dbId);
    return name ? `${name} (${dbId})` : dbId;
  }

  async function loadLogs(nextFilters: LogFilterState = appliedFilters) {
    setLoading(true);

    try {
      const response = await fetch(`/api/logs?${buildQuery(nextFilters)}`, { cache: "no-store" });
      const payload = (await response.json()) as LogsApiResponse;

      if (!response.ok) {
        throw new Error(payload.error || "Could not load logs.");
      }

      setLogs(payload.logs || []);
      setAvailableActions(payload.availableActions || []);
      setAvailableDbIds(payload.availableDbIds || []);
      setTotal(payload.total || 0);
      setFilteredCount(payload.filteredCount || (payload.logs || []).length);
    } finally {
      setLoading(false);
    }
  }

  async function applyFilters() {
    setError("");
    setStatus("");
    setAppliedFilters(filters);

    try {
      await loadLogs(filters);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not apply log filters.");
    }
  }

  async function resetFilters() {
    setError("");
    setStatus("");
    setFilters(initialFilters);
    setAppliedFilters(initialFilters);

    try {
      await loadLogs(initialFilters);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset log filters.");
    }
  }

  async function refreshLogs() {
    setError("");
    setStatus("");

    try {
      await loadLogs(appliedFilters);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh logs.");
    }
  }

  async function deleteWithPayload(payload: Record<string, unknown>, successLabel: string) {
    setActionBusy(true);
    setError("");
    setStatus("");

    try {
      const response = await fetch("/api/logs", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const body = (await response.json()) as LogsApiResponse;

      if (!response.ok) {
        throw new Error(body.error || "Failed to delete logs.");
      }

      const removed = body.removed ?? 0;
      setStatus(`${successLabel}. Removed ${removed} entr${removed === 1 ? "y" : "ies"}.`);
      await loadLogs(appliedFilters);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Log deletion failed.");
    } finally {
      setActionBusy(false);
    }
  }

  async function deleteOne(id: string) {
    if (!window.confirm("Delete this log entry?")) {
      return;
    }

    await deleteWithPayload({ ids: [id] }, "Log entry deleted");
  }

  async function deleteFiltered() {
    if (!window.confirm("Delete all log entries matching current filters?")) {
      return;
    }

    const filterPayload = toFilterPayload(appliedFilters);

    if (Object.keys(filterPayload).length === 0) {
      setError("Apply at least one filter before using Delete Filtered, or use Clear All Logs.");
      return;
    }

    await deleteWithPayload({ filters: filterPayload }, "Filtered logs deleted");
  }

  async function clearAll() {
    if (!window.confirm("Delete all logs permanently? This cannot be undone.")) {
      return;
    }

    await deleteWithPayload({ all: true }, "All logs deleted");
  }

  useEffect(() => {
    loadLogs(initialFilters).catch((err) => {
      setError(err instanceof Error ? err.message : "Could not load logs.");
    });
  }, []);

  const disableActions = loading || actionBusy;

  return (
    <section className="panel">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2>Logs</h2>
        <div className="row">
          <button type="button" className="secondary" onClick={refreshLogs} disabled={disableActions}>
            Refresh Logs
          </button>
          <button
            type="button"
            className="danger"
            onClick={deleteFiltered}
            disabled={disableActions || filteredCount === 0}
          >
            Delete Filtered
          </button>
          <button type="button" className="danger" onClick={clearAll} disabled={disableActions || total === 0}>
            Clear All Logs
          </button>
        </div>
      </div>

      <div className="log-filter-grid" style={{ marginBottom: 10 }}>
        <div className="field">
          <label htmlFor="logDb">Database</label>
          <select
            id="logDb"
            value={filters.dbId}
            onChange={(event) => setFilter("dbId", event.target.value)}
            disabled={disableActions}
          >
            <option value="">All databases</option>
            {availableDbIds.map((dbId) => (
              <option key={dbId} value={dbId}>
                {getDbLabel(dbId)}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="logLevel">Severity</label>
          <select
            id="logLevel"
            value={filters.level}
            onChange={(event) => setFilter("level", event.target.value as LogFilterState["level"])}
            disabled={disableActions}
          >
            <option value="">All levels</option>
            <option value="info">info</option>
            <option value="warn">warn</option>
            <option value="error">error</option>
          </select>
        </div>

        <div className="field">
          <label htmlFor="logAction">Action</label>
          <select
            id="logAction"
            value={filters.action}
            onChange={(event) => setFilter("action", event.target.value)}
            disabled={disableActions}
          >
            <option value="">All actions</option>
            {availableActions.map((action) => (
              <option key={action} value={action}>
                {action}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="logSince">Time Window</label>
          <select
            id="logSince"
            value={filters.sinceHours}
            onChange={(event) => setFilter("sinceHours", event.target.value as LogFilterState["sinceHours"])}
            disabled={disableActions}
          >
            <option value="0">All time</option>
            <option value="24">Last 24 hours</option>
            <option value="168">Last 7 days</option>
            <option value="720">Last 30 days</option>
          </select>
        </div>
      </div>

      <div className="log-filter-grid" style={{ marginBottom: 10 }}>
        <div className="field">
          <label htmlFor="logSearch">Search</label>
          <input
            id="logSearch"
            value={filters.search}
            onChange={(event) => setFilter("search", event.target.value)}
            placeholder="Search message, metadata, project, db id..."
            disabled={disableActions}
          />
        </div>

        <div className="field">
          <label htmlFor="logSort">Sort</label>
          <select
            id="logSort"
            value={filters.sort}
            onChange={(event) => setFilter("sort", event.target.value as LogFilterState["sort"])}
            disabled={disableActions}
          >
            <option value="desc">Newest first</option>
            <option value="asc">Oldest first</option>
          </select>
        </div>

        <div className="field">
          <label>&nbsp;</label>
          <div className="row">
            <button type="button" className="secondary" onClick={applyFilters} disabled={disableActions}>
              Apply Filters
            </button>
            <button type="button" className="secondary" onClick={resetFilters} disabled={disableActions}>
              Reset
            </button>
          </div>
        </div>

        <div className="field">
          <label>&nbsp;</label>
          <p className="muted" style={{ margin: 0 }}>
            Matching: {filteredCount} | Showing: {logs.length} | Total: {total}
          </p>
        </div>
      </div>

      <p className={`status ${error ? "error" : status ? "ok" : ""}`}>{error || status}</p>

      {loading ? (
        <p className="muted">Loading logs...</p>
      ) : logs.length === 0 ? (
        <p className="muted">No log entries match your current filters.</p>
      ) : (
        <div className="stack">
          {logs.map((entry) => (
            <article className="card" key={entry.id}>
              <div className="card-title">
                <strong>{entry.action}</strong>
                <span className={`badge ${entry.level === "error" ? "error" : entry.level === "warn" ? "warn" : ""}`}>
                  {entry.level}
                </span>
              </div>

              <div className="muted">{formatTimestamp(entry.timestamp)}</div>
              <div>{entry.message}</div>

              {entry.projectName ? <div className="muted">Project: {entry.projectName}</div> : null}
              {entry.dbId ? <div className="muted">Database ID: {entry.dbId}</div> : null}

              {entry.meta ? <div className="output">{JSON.stringify(entry.meta, null, 2)}</div> : null}

              <div className="row">
                <button type="button" className="secondary" onClick={() => deleteOne(entry.id)} disabled={disableActions}>
                  Delete Entry
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
