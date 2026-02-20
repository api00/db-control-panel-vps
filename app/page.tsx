"use client";

import { useEffect, useMemo, useState } from "react";
import type { DatabaseRecord, PostgresVersion } from "@/lib/types";
import LogsPanel from "@/app/logs-panel";

type TabKey = "create" | "databases" | "logs";

interface FormState {
  projectName: string;
  postgresVersion: PostgresVersion;
  databaseName: string;
  username: string;
  password: string;
  preferredPort: string;
  publicAccess: boolean;
  requireSSL: boolean;
  allowedIp: string;
  initSql: string;
}

interface DatabasesApiResponse {
  databases?: DatabaseRecord[];
  supportedVersions?: PostgresVersion[];
  recommendedVersion?: PostgresVersion;
  latestVersion?: PostgresVersion;
  checkedAt?: string;
  source?: "dockerhub" | "fallback";
  newerAvailable?: boolean;
  versionCheckError?: string | null;
  error?: string;
}

interface AuditEvent {
  id: string;
  level: "info" | "warn" | "error";
  action: string;
  message: string;
  dbId?: string;
  projectName?: string;
  timestamp: string;
  meta?: Record<string, string | number | boolean | null>;
}

interface LogsApiResponse {
  logs?: AuditEvent[];
  error?: string;
}

const initialForm: FormState = {
  projectName: "",
  postgresVersion: "18",
  databaseName: "",
  username: "",
  password: "",
  preferredPort: "",
  publicAccess: true,
  requireSSL: false,
  allowedIp: "",
  initSql: "",
};

function toIdentifier(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 28);
}

function makePassword(length = 28): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*()-_=+";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => chars[byte % chars.length]).join("");
}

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

function escapeSingleQuotes(value: string): string {
  return value.replace(/'/g, "'\\''");
}

function buildDrizzleCommandBlock(url: string): string {
  const quoted = escapeSingleQuotes(url);

  return [
    `export DATABASE_URL='${quoted}'`,
    "npx drizzle-kit studio   # live DB browser (tables)",
    "npx drizzle-kit push     # push schema",
    "npx drizzle-kit pull     # introspect schema",
    "psql \"$DATABASE_URL\" -c '\\dt'   # list tables",
  ].join("\n");
}

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabKey>("create");

  const [form, setForm] = useState<FormState>(initialForm);
  const [records, setRecords] = useState<DatabaseRecord[]>([]);
  const [logs, setLogs] = useState<AuditEvent[]>([]);

  const [supportedVersions, setSupportedVersions] = useState<PostgresVersion[]>(["18", "17", "16", "15"]);
  const [recommendedVersion, setRecommendedVersion] = useState<PostgresVersion>("18");
  const [latestVersion, setLatestVersion] = useState<PostgresVersion>("18");
  const [versionCheckedAt, setVersionCheckedAt] = useState<string>("");
  const [versionSource, setVersionSource] = useState<"dockerhub" | "fallback">("fallback");
  const [newerAvailable, setNewerAvailable] = useState(false);
  const [versionCheckError, setVersionCheckError] = useState<string>("");

  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [latestUrl, setLatestUrl] = useState<string>("");
  const [removeVolume, setRemoveVolume] = useState(false);

  const latestCommandBlock = useMemo(() => {
    return latestUrl ? buildDrizzleCommandBlock(latestUrl) : "";
  }, [latestUrl]);

  const versionHint = useMemo(() => {
    if (form.postgresVersion === latestVersion) {
      return "Latest major version detected from Docker Hub.";
    }

    if (form.postgresVersion === recommendedVersion) {
      return "Recommended by the live version checker.";
    }

    return "Supported version. Keep your app dependencies compatible.";
  }, [form.postgresVersion, latestVersion, recommendedVersion]);

  async function loadLogs() {
    const response = await fetch("/api/logs?limit=200", { cache: "no-store" });
    const payload = (await response.json()) as LogsApiResponse;

    if (!response.ok) {
      throw new Error(payload.error || "Could not load logs.");
    }

    setLogs(payload.logs || []);
  }

  async function loadRecords() {
    const response = await fetch("/api/databases", { cache: "no-store" });
    const payload = (await response.json()) as DatabasesApiResponse;

    if (!response.ok) {
      throw new Error(payload.error || "Could not load database list.");
    }

    const versions = payload.supportedVersions && payload.supportedVersions.length > 0
      ? payload.supportedVersions
      : ["18", "17", "16", "15"];

    const recommended = payload.recommendedVersion || versions[0] || "18";
    const latest = payload.latestVersion || recommended;

    setRecords(payload.databases || []);
    setSupportedVersions(versions);
    setRecommendedVersion(recommended);
    setLatestVersion(latest);
    setVersionCheckedAt(payload.checkedAt || "");
    setVersionSource(payload.source || "fallback");
    setNewerAvailable(Boolean(payload.newerAvailable));
    setVersionCheckError(payload.versionCheckError || "");

    setForm((previous) => ({
      ...previous,
      postgresVersion: versions.includes(previous.postgresVersion)
        ? previous.postgresVersion
        : recommended,
    }));
  }

  async function refreshAll() {
    await Promise.all([loadRecords(), loadLogs()]);
  }

  useEffect(() => {
    refreshAll().catch((err) => {
      setError(err instanceof Error ? err.message : "Could not load panel data.");
    });
  }, []);

  function updateForm<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((previous) => ({ ...previous, [key]: value }));
  }

  function handleProjectName(value: string) {
    const normalized = toIdentifier(value);

    setForm((previous) => ({
      ...previous,
      projectName: value,
      databaseName: previous.databaseName ? previous.databaseName : normalized ? `${normalized}_db` : "",
      username: previous.username ? previous.username : normalized ? `${normalized}_owner` : "",
    }));
  }

  async function createDb(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setStatus("Creating database container and bootstrap table...");
    setError("");
    setLatestUrl("");

    try {
      const payload = {
        projectName: form.projectName,
        postgresVersion: form.postgresVersion,
        databaseName: form.databaseName || undefined,
        username: form.username || undefined,
        password: form.password || undefined,
        preferredPort: form.preferredPort ? Number(form.preferredPort) : undefined,
        publicAccess: form.publicAccess,
        requireSSL: form.requireSSL,
        allowedIp: form.allowedIp || undefined,
        initSql: form.initSql || undefined,
      };

      const response = await fetch("/api/databases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const body = (await response.json()) as { database?: DatabaseRecord; error?: string };

      if (!response.ok || !body.database) {
        throw new Error(body.error || "Failed to create database.");
      }

      setLatestUrl(body.database.externalUrl);
      setStatus("Database created successfully.");
      setForm((previous) => ({
        ...previous,
        projectName: "",
        databaseName: "",
        username: "",
        password: "",
        preferredPort: "",
        allowedIp: "",
        initSql: "",
      }));

      setActiveTab("databases");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unexpected error while creating database.");
      setStatus("");
      await loadLogs().catch(() => undefined);
    } finally {
      setLoading(false);
    }
  }

  async function deleteDb(id: string) {
    if (!window.confirm("Delete this database container now?")) {
      return;
    }

    setLoading(true);
    setError("");
    setStatus("Removing database container...");

    try {
      const response = await fetch(`/api/databases/${id}?removeVolume=${removeVolume ? "true" : "false"}`, {
        method: "DELETE",
      });

      const body = (await response.json()) as { error?: string };

      if (!response.ok) {
        throw new Error(body.error || "Delete failed.");
      }

      setStatus(removeVolume ? "Container and volume removed." : "Container removed. Volume retained.");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete request failed.");
      setStatus("");
      await loadLogs().catch(() => undefined);
    } finally {
      setLoading(false);
    }
  }

  async function purgeRecord(id: string) {
    if (!window.confirm("Remove this deleted entry from panel history?")) {
      return;
    }

    setLoading(true);
    setError("");
    setStatus("Removing entry from panel history...");

    try {
      const response = await fetch(`/api/databases/${id}?purge=true`, { method: "DELETE" });
      const body = (await response.json()) as { error?: string };

      if (!response.ok) {
        throw new Error(body.error || "Purge failed.");
      }

      setStatus("Deleted entry removed from panel history.");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not purge entry.");
      setStatus("");
      await loadLogs().catch(() => undefined);
    } finally {
      setLoading(false);
    }
  }

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  return (
    <main>
      <section className="header">
        <div className="row header-row">
          <h1>Database Control Panel</h1>
          <button type="button" className="secondary" onClick={signOut}>
            Sign Out
          </button>
        </div>
        <p>Create and manage databases on this VPS without Coolify.</p>
        <p className="muted">
          Latest PG detected: <strong>{latestVersion}</strong> (checked {formatTimestamp(versionCheckedAt)} via {versionSource}).
          {newerAvailable ? " Newer major than built-in fallback is available." : ""}
        </p>
        {versionCheckError ? <p className="muted">Version check fallback reason: {versionCheckError}</p> : null}
      </section>

      <section className="tabs" style={{ marginBottom: 16 }}>
        <button
          type="button"
          className={`tab-btn ${activeTab === "create" ? "active" : ""}`}
          onClick={() => setActiveTab("create")}
        >
          Create Config
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "databases" ? "active" : ""}`}
          onClick={() => setActiveTab("databases")}
        >
          Created Databases
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "logs" ? "active" : ""}`}
          onClick={() => setActiveTab("logs")}
        >
          Logs
        </button>
      </section>

      <p className={`status ${error ? "error" : status ? "ok" : ""}`}>{error || status}</p>

      {activeTab === "create" ? (
        <section className="panel" style={{ marginBottom: 16 }}>
          <h2>Create New Database</h2>

          <form onSubmit={createDb} className="stack">
            <div className="grid">
              <div className="field">
                <label htmlFor="project">Project Name</label>
                <input
                  id="project"
                  value={form.projectName}
                  onChange={(event) => handleProjectName(event.target.value)}
                  placeholder="example: marketing-site"
                  required
                />
              </div>

              <div className="field">
                <label htmlFor="version">Postgres Version</label>
                <select
                  id="version"
                  value={form.postgresVersion}
                  onChange={(event) => updateForm("postgresVersion", event.target.value)}
                >
                  {supportedVersions.map((version) => (
                    <option key={version} value={version}>
                      {version} {version === recommendedVersion ? "(recommended)" : ""}
                    </option>
                  ))}
                </select>
                <span className="muted">{versionHint}</span>
              </div>
            </div>

            <div className="grid-3">
              <div className="field">
                <label htmlFor="dbName">Database Name</label>
                <input
                  id="dbName"
                  value={form.databaseName}
                  onChange={(event) => updateForm("databaseName", event.target.value)}
                  placeholder="marketing_site_db"
                />
              </div>

              <div className="field">
                <label htmlFor="username">Username</label>
                <input
                  id="username"
                  value={form.username}
                  onChange={(event) => updateForm("username", event.target.value)}
                  placeholder="marketing_site_owner"
                />
              </div>

              <div className="field">
                <label htmlFor="port">Preferred Port (optional)</label>
                <input
                  id="port"
                  type="number"
                  value={form.preferredPort}
                  onChange={(event) => updateForm("preferredPort", event.target.value)}
                  placeholder="5501"
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="password">Password</label>
              <div className="row">
                <input
                  id="password"
                  value={form.password}
                  onChange={(event) => updateForm("password", event.target.value)}
                  placeholder="Leave empty to auto-generate"
                />
                <button type="button" className="secondary" onClick={() => updateForm("password", makePassword())}>
                  Generate
                </button>
              </div>
            </div>

            <div className="grid">
              <label className="check">
                <input
                  type="checkbox"
                  checked={form.publicAccess}
                  onChange={(event) => updateForm("publicAccess", event.target.checked)}
                />
                Public access (bind 0.0.0.0)
              </label>

              <label className="check">
                <input
                  type="checkbox"
                  checked={form.requireSSL}
                  onChange={(event) => updateForm("requireSSL", event.target.checked)}
                />
                SSL mode require in URL
              </label>
            </div>

            <div className="grid">
              <div className="field">
                <label htmlFor="allowedIp">Allow IP / CIDR (optional)</label>
                <input
                  id="allowedIp"
                  value={form.allowedIp}
                  onChange={(event) => updateForm("allowedIp", event.target.value)}
                  placeholder="103.135.232.35 or 103.135.232.0/24"
                />
                <span className="muted">Applied only if ENABLE_UFW=true and public access is on.</span>
              </div>

              <div className="field">
                <label htmlFor="initSql">Init SQL (optional)</label>
                <textarea
                  id="initSql"
                  value={form.initSql}
                  onChange={(event) => updateForm("initSql", event.target.value)}
                  placeholder="CREATE TABLE users(id serial primary key, email text unique not null);"
                />
              </div>
            </div>

            <div className="row">
              <button type="submit" disabled={loading}>
                {loading ? "Working..." : "Create Database"}
              </button>
              <span className="muted">Default provisioning range: 5500-6500.</span>
            </div>
          </form>

          {latestUrl ? (
            <div>
              <strong>Generated DATABASE_URL</strong>
              <div className="output">{latestUrl}</div>

              <div style={{ marginTop: 10 }}>
                <strong>Drizzle Commands (live table view + schema)</strong>
                <div className="output">{latestCommandBlock}</div>
              </div>

              <div className="row" style={{ marginTop: 8 }}>
                <button className="secondary" type="button" onClick={() => navigator.clipboard.writeText(latestUrl)}>
                  Copy URL
                </button>
                <button
                  className="secondary"
                  type="button"
                  onClick={() => navigator.clipboard.writeText(latestCommandBlock)}
                >
                  Copy Drizzle Commands
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {activeTab === "databases" ? (
        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2>Created Databases</h2>
            <label className="check">
              <input
                type="checkbox"
                checked={removeVolume}
                onChange={(event) => setRemoveVolume(event.target.checked)}
              />
              Remove volume when deleting
            </label>
          </div>

          {records.length === 0 ? (
            <p className="muted">No databases created yet.</p>
          ) : (
            <div className="cards-grid">
              {records.map((record) => {
                const quickCommands = buildDrizzleCommandBlock(record.externalUrl);

                return (
                  <article className="card" key={record.id}>
                    <div className="card-title">
                      <strong>{record.projectName}</strong>
                      <span className={`badge ${record.status === "deleted" ? "deleted" : ""}`}>{record.status}</span>
                    </div>

                    <div className="muted">
                      PG {record.postgresVersion} | {record.accessMode} | Port {record.hostPort} | DB {record.databaseName}
                    </div>

                    <div className="output">{record.externalUrl}</div>

                    <div className="row">
                      <a className="link-btn" href={`/db/${record.id}`}>Open Details</a>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => navigator.clipboard.writeText(record.externalUrl)}
                      >
                        Copy URL
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => navigator.clipboard.writeText(quickCommands)}
                      >
                        Copy Commands
                      </button>
                    </div>

                    <div className="row">
                      {record.status !== "deleted" ? (
                        <button type="button" className="danger" onClick={() => deleteDb(record.id)} disabled={loading}>
                          Delete
                        </button>
                      ) : (
                        <button type="button" className="secondary" onClick={() => purgeRecord(record.id)} disabled={loading}>
                          Remove Entry
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {activeTab === "logs" ? (
        <LogsPanel records={records} />
      ) : null}
    </main>
  );
}
