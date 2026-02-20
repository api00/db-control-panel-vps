"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { DatabaseRecord } from "@/lib/types";

interface Props {
  id: string;
}

function escapeSingleQuotes(value: string): string {
  return value.replace(/'/g, "'\\''");
}

function buildCommandBlock(url: string): string {
  const quoted = escapeSingleQuotes(url);

  return [
    `export DATABASE_URL='${quoted}'`,
    "npx drizzle-kit push",
    "npx drizzle-kit studio   # live table browser",
    "npx drizzle-kit pull",
    "psql \"$DATABASE_URL\" -c '\\dt'",
  ].join("\n");
}

export default function DbDetailsClient({ id }: Props) {
  const [database, setDatabase] = useState<DatabaseRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const response = await fetch(`/api/databases/${id}`, { cache: "no-store" });
        const body = (await response.json()) as { database?: DatabaseRecord; error?: string };

        if (!response.ok || !body.database) {
          throw new Error(body.error || "Could not load database details.");
        }

        if (!cancelled) {
          setDatabase(body.database);
          setError("");
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load details.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const commandBlock = useMemo(() => {
    if (!database) {
      return "";
    }

    return buildCommandBlock(database.externalUrl);
  }, [database]);

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  return (
    <main>
      <section className="header">
        <h1>Database Details</h1>
        <p>Connection strings, Drizzle instructions, and operational notes.</p>
        <div className="row">
          <Link href="/" className="link-btn">Back to Panel</Link>
          <button type="button" className="secondary" onClick={signOut}>Sign Out</button>
        </div>
      </section>

      {loading ? <section className="panel"><p>Loading database details...</p></section> : null}
      {error ? <section className="panel"><p className="status error">{error}</p></section> : null}

      {!loading && !error && database ? (
        <>
          <section className="panel" style={{ marginBottom: 16 }}>
            <h2>{database.projectName}</h2>
            <div className="kv-grid">
              <div><span className="muted">Status</span><div>{database.status}</div></div>
              <div><span className="muted">Postgres Version</span><div>{database.postgresVersion}</div></div>
              <div><span className="muted">Database</span><div>{database.databaseName}</div></div>
              <div><span className="muted">Username</span><div>{database.username}</div></div>
              <div><span className="muted">Port</span><div>{database.hostPort}</div></div>
              <div><span className="muted">Access</span><div>{database.accessMode}</div></div>
              <div><span className="muted">Container</span><div>{database.containerName}</div></div>
              <div><span className="muted">Volume</span><div>{database.volumeName}</div></div>
            </div>
          </section>

          <section className="panel" style={{ marginBottom: 16 }}>
            <h2>Connection Strings</h2>
            <p className="muted">Use external URL from local machine or Vercel. Internal URL is for local Docker-network usage.</p>

            <div><strong>External DATABASE_URL</strong></div>
            <div className="output">{database.externalUrl}</div>

            <div style={{ marginTop: 12 }}><strong>Internal URL</strong></div>
            <div className="output">{database.internalUrl}</div>

            <div className="row" style={{ marginTop: 8 }}>
              <button type="button" className="secondary" onClick={() => navigator.clipboard.writeText(database.externalUrl)}>
                Copy External URL
              </button>
              <button type="button" className="secondary" onClick={() => navigator.clipboard.writeText(database.internalUrl)}>
                Copy Internal URL
              </button>
            </div>
          </section>

          <section className="panel" style={{ marginBottom: 16 }}>
            <h2>Drizzle + Live Table Commands</h2>
            <div className="output">{commandBlock}</div>
            <div className="row" style={{ marginTop: 8 }}>
              <button type="button" className="secondary" onClick={() => navigator.clipboard.writeText(commandBlock)}>
                Copy Commands
              </button>
            </div>
          </section>

          <section className="panel">
            <h2>How To Connect</h2>
            <ol className="steps">
              <li>Set `DATABASE_URL` in your local `.env` or Vercel project settings.</li>
              <li>Run `npx drizzle-kit push` to apply schema changes.</li>
              <li>Run `npx drizzle-kit studio` to browse and manage tables live.</li>
              <li>Use `psql "$DATABASE_URL" -c '\\dt'` to quickly list tables in terminal.</li>
            </ol>
            {database.notes.length > 0 ? <p className="muted">Notes: {database.notes.join(" ")}</p> : null}
          </section>
        </>
      ) : null}
    </main>
  );
}
