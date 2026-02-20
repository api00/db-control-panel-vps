import { randomBytes } from "node:crypto";
import { appendAuditEvent } from "@/lib/audit-log";
import type {
  CreateDatabaseInput,
  DatabaseRecord,
  PostgresVersion,
  PostgresVersionCatalog,
} from "@/lib/types";
import { readDatabaseRecords, writeDatabaseRecords } from "@/lib/storage";
import { runCommand } from "@/lib/shell";

const FALLBACK_SUPPORTED_VERSIONS: PostgresVersion[] = ["15", "16", "17", "18"];
const FALLBACK_RECOMMENDED_VERSION: PostgresVersion = "18";
const VERSION_CACHE_MS = Number(process.env.POSTGRES_VERSION_CACHE_MS || 1000 * 60 * 30);
const DOCKER_HUB_TAGS_URL = "https://registry.hub.docker.com/v2/repositories/library/postgres/tags?page_size=100";

const DB_PORT_START = Number(process.env.DB_PORT_START || 5500);
const DB_PORT_END = Number(process.env.DB_PORT_END || 6500);

const SAFE_IDENTIFIER = /^[a-z_][a-z0-9_]{0,30}$/;
const IPV4_OR_CIDR = /^(?:\d{1,3}\.){3}\d{1,3}(?:\/(?:[0-9]|[1-2][0-9]|3[0-2]))?$/;

interface VersionCache {
  value: PostgresVersionCatalog;
  expiresAt: number;
}

interface DockerHubTagResponse {
  next: string | null;
  results: Array<{ name?: string }>;
}

let versionCache: VersionCache | null = null;

function nowIso(): string {
  return new Date().toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sortVersionsDescending(values: string[]): string[] {
  return [...values].sort((a, b) => Number(b) - Number(a));
}

function latestFrom(values: string[]): string {
  return sortVersionsDescending(values)[0] || FALLBACK_RECOMMENDED_VERSION;
}

function buildFallbackVersionCatalog(error?: string): PostgresVersionCatalog {
  const sorted = sortVersionsDescending(FALLBACK_SUPPORTED_VERSIONS);
  return {
    supportedVersions: sorted,
    recommendedVersion: latestFrom(sorted),
    latestVersion: latestFrom(sorted),
    checkedAt: nowIso(),
    source: "fallback",
    newerAvailable: false,
    error,
  };
}

function parseMajorFromTag(tagName: string): string | null {
  const match = tagName.match(/^(\d+)-alpine$/);
  if (!match) {
    return null;
  }

  const major = Number(match[1]);
  if (!Number.isInteger(major) || major < 10 || major > 30) {
    return null;
  }

  return String(major);
}

async function fetchDockerHubVersionCatalog(): Promise<PostgresVersionCatalog> {
  const collected = new Set<string>();
  let next: string | null = DOCKER_HUB_TAGS_URL;
  let pages = 0;

  while (next && pages < 4) {
    pages += 1;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7_000);

    try {
      const response = await fetch(next, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Docker Hub responded with ${response.status}`);
      }

      const payload = (await response.json()) as DockerHubTagResponse;

      for (const tag of payload.results || []) {
        const major = parseMajorFromTag(tag.name || "");
        if (major) {
          collected.add(major);
        }
      }

      next = payload.next;
    } finally {
      clearTimeout(timeout);
    }
  }

  if (collected.size === 0) {
    throw new Error("Could not determine Postgres versions from Docker Hub tags.");
  }

  const sorted = sortVersionsDescending([...collected]);
  const latestVersion = latestFrom(sorted);
  const fallbackLatest = latestFrom(FALLBACK_SUPPORTED_VERSIONS);

  return {
    supportedVersions: sorted,
    recommendedVersion: latestVersion,
    latestVersion,
    checkedAt: nowIso(),
    source: "dockerhub",
    newerAvailable: Number(latestVersion) > Number(fallbackLatest),
  };
}

export async function getPostgresVersionCatalog(forceRefresh = false): Promise<PostgresVersionCatalog> {
  const now = Date.now();

  if (!forceRefresh && versionCache && versionCache.expiresAt > now) {
    return versionCache.value;
  }

  try {
    const fetched = await fetchDockerHubVersionCatalog();
    versionCache = {
      value: fetched,
      expiresAt: now + VERSION_CACHE_MS,
    };
    return fetched;
  } catch (error) {
    const fallback = buildFallbackVersionCatalog(
      error instanceof Error ? error.message : "Unexpected version check error.",
    );

    versionCache = {
      value: fallback,
      expiresAt: now + Math.min(VERSION_CACHE_MS, 5 * 60 * 1000),
    };

    return fallback;
  }
}

function slugifyProjectName(value: string): string {
  const slug = value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);

  if (!slug) {
    throw new Error("Project name must include letters or numbers.");
  }

  return slug;
}

function toDbIdentifier(value: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 31);

  const withPrefix = /^[a-z_]/.test(normalized) ? normalized : `p_${normalized}`;
  const candidate = withPrefix.slice(0, 31);

  if (!SAFE_IDENTIFIER.test(candidate)) {
    throw new Error("Database identifiers can only use lowercase letters, numbers, and underscores.");
  }

  return candidate;
}

function validateVersion(version: string, catalog: PostgresVersionCatalog): PostgresVersion {
  const candidate = String(version || "").trim();

  if (/^\d+$/.test(candidate) && catalog.supportedVersions.includes(candidate)) {
    return candidate;
  }

  return catalog.recommendedVersion;
}

function generatePassword(length = 28): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*()_+-=";
  const bytes = randomBytes(length);
  let output = "";

  for (let i = 0; i < length; i += 1) {
    output += alphabet[bytes[i] % alphabet.length];
  }

  return output;
}

function parseUsedPorts(portsText: string): Set<number> {
  const used = new Set<number>();

  const matches = portsText.matchAll(/:(\d+)->5432\/tcp/g);
  for (const match of matches) {
    const parsed = Number(match[1]);
    if (Number.isInteger(parsed)) {
      used.add(parsed);
    }
  }

  return used;
}

async function getUsedPorts(records: DatabaseRecord[]): Promise<Set<number>> {
  const used = new Set<number>();

  for (const record of records) {
    if (record.status !== "deleted") {
      used.add(record.hostPort);
    }
  }

  try {
    const { stdout } = await runCommand("docker", ["ps", "--format", "{{.Ports}}"]);
    for (const port of parseUsedPorts(stdout)) {
      used.add(port);
    }
  } catch {
    // Keep fallback from persisted records only.
  }

  return used;
}

async function allocatePort(preferredPort: number | undefined, records: DatabaseRecord[]): Promise<number> {
  const usedPorts = await getUsedPorts(records);

  if (preferredPort) {
    if (preferredPort < DB_PORT_START || preferredPort > DB_PORT_END) {
      throw new Error(`Preferred port must be between ${DB_PORT_START} and ${DB_PORT_END}.`);
    }

    if (usedPorts.has(preferredPort)) {
      throw new Error(`Preferred port ${preferredPort} is already in use.`);
    }

    return preferredPort;
  }

  for (let port = DB_PORT_START; port <= DB_PORT_END; port += 1) {
    if (!usedPorts.has(port)) {
      return port;
    }
  }

  throw new Error(`No free ports available in ${DB_PORT_START}-${DB_PORT_END}.`);
}

function resolvePublicHost(): string {
  const host = process.env.PUBLIC_DB_HOST?.trim();
  if (host) {
    return host;
  }

  return "72.60.208.61";
}

function ensureSafeIp(ip: string): string {
  const candidate = ip.trim();

  if (!IPV4_OR_CIDR.test(candidate)) {
    throw new Error("Allowed IP must be IPv4 or CIDR (example: 103.20.1.4 or 103.20.1.0/24).");
  }

  return candidate;
}

async function waitForPostgres(containerName: string, user: string, database: string): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await runCommand("docker", ["exec", containerName, "pg_isready", "-U", user, "-d", database], 7_000);
      return;
    } catch {
      await sleep(2_000);
    }
  }

  throw new Error("Postgres did not become healthy in time.");
}

async function bootstrapSchema(
  containerName: string,
  user: string,
  password: string,
  database: string,
  initSql?: string,
): Promise<void> {
  const bootstrapSql =
    "CREATE TABLE IF NOT EXISTS __db_control_health (id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());";

  await runCommand("docker", [
    "exec",
    "-e",
    `PGPASSWORD=${password}`,
    containerName,
    "psql",
    "-U",
    user,
    "-d",
    database,
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    bootstrapSql,
  ]);

  if (initSql?.trim()) {
    await runCommand("docker", [
      "exec",
      "-i",
      "-e",
      `PGPASSWORD=${password}`,
      containerName,
      "psql",
      "-U",
      user,
      "-d",
      database,
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      initSql,
    ]);
  }
}

async function cleanup(containerName: string, volumeName: string): Promise<void> {
  try {
    await runCommand("docker", ["rm", "-f", containerName]);
  } catch {
    // noop
  }

  try {
    await runCommand("docker", ["volume", "rm", volumeName]);
  } catch {
    // noop
  }
}

function buildExternalUrl(
  user: string,
  password: string,
  host: string,
  port: number,
  database: string,
  sslMode: "require" | "disable",
): string {
  const encodedUser = encodeURIComponent(user);
  const encodedPassword = encodeURIComponent(password);

  return `postgresql://${encodedUser}:${encodedPassword}@${host}:${port}/${database}?sslmode=${sslMode}`;
}

export async function listDatabases(): Promise<DatabaseRecord[]> {
  const records = await readDatabaseRecords();
  return [...records].sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1));
}

export async function getDatabaseById(id: string): Promise<DatabaseRecord | null> {
  const records = await readDatabaseRecords();
  return records.find((entry) => entry.id === id) || null;
}

export async function createDatabase(input: CreateDatabaseInput): Promise<DatabaseRecord> {
  const records = await readDatabaseRecords();
  const versionCatalog = await getPostgresVersionCatalog();

  const baseSlug = slugifyProjectName(input.projectName);
  const conflictCount = records.filter((record) => record.slug === baseSlug).length;
  const slug = conflictCount > 0 ? `${baseSlug}-${conflictCount + 1}` : baseSlug;

  const postgresVersion = validateVersion(input.postgresVersion, versionCatalog);
  const databaseName = toDbIdentifier(input.databaseName || `${slug.replace(/-/g, "_")}_db`);
  const username = toDbIdentifier(input.username || `${slug.replace(/-/g, "_")}_owner`);
  const password = input.password?.trim() || generatePassword();

  const preferredPort = input.preferredPort && Number.isInteger(input.preferredPort)
    ? Number(input.preferredPort)
    : undefined;

  const hostPort = await allocatePort(preferredPort, records);

  const accessMode = input.publicAccess ? "public" : "private";
  const bindAddress = accessMode === "public" ? "0.0.0.0" : "127.0.0.1";
  const sslMode = input.requireSSL ? "require" : "disable";

  const containerName = `pg_${slug}`.replace(/-/g, "_").slice(0, 40);
  const volumeName = `pgdata_${slug}`.replace(/-/g, "_").slice(0, 50);

  const id = `${slug}-${Date.now().toString(36)}`;
  const publicHost = accessMode === "public" ? resolvePublicHost() : "127.0.0.1";
  const createdAt = nowIso();

  try {
    await runCommand("docker", ["volume", "create", volumeName]);

    await runCommand("docker", [
      "run",
      "-d",
      "--name",
      containerName,
      "--restart",
      "unless-stopped",
      "--label",
      "managed-by=db-control-panel",
      "--label",
      `project=${slug}`,
      "-e",
      `POSTGRES_USER=${username}`,
      "-e",
      `POSTGRES_PASSWORD=${password}`,
      "-e",
      `POSTGRES_DB=${databaseName}`,
      "-p",
      `${bindAddress}:${hostPort}:5432`,
      "-v",
      `${volumeName}:/var/lib/postgresql/data`,
      `postgres:${postgresVersion}-alpine`,
    ]);

    await waitForPostgres(containerName, username, databaseName);
    await bootstrapSchema(containerName, username, password, databaseName, input.initSql);
  } catch (error) {
    await appendAuditEvent("error", "database.create", error instanceof Error ? error.message : "Create database failed", {
      dbId: id,
      projectName: input.projectName.trim(),
      meta: { slug, stage: "provision" },
    });
    await cleanup(containerName, volumeName);
    throw error;
  }

  const notes: string[] = [];

  if (input.allowedIp?.trim()) {
    const safeIp = ensureSafeIp(input.allowedIp);

    if (accessMode === "private") {
      notes.push("Allowed IP ignored because database is private (127.0.0.1 binding).");
    } else if (process.env.ENABLE_UFW === "true") {
      try {
        await runCommand("ufw", ["allow", "from", safeIp, "to", "any", "port", `${hostPort}`, "proto", "tcp"]);
        notes.push(`UFW allow rule added for ${safeIp} on port ${hostPort}.`);
      } catch {
        notes.push("Could not apply UFW rule automatically. Add it manually if needed.");
      }
    } else {
      notes.push("Allowed IP provided, but ENABLE_UFW is false. No firewall rule applied.");
    }
  }

  if (accessMode === "public" && sslMode === "disable") {
    notes.push("Public access without SSL. Use only for temporary/dev setups.");
  }

  if (postgresVersion !== input.postgresVersion) {
    notes.push(`Requested PG ${input.postgresVersion} was not available. Used PG ${postgresVersion} instead.`);
  }

  const externalUrl = buildExternalUrl(username, password, publicHost, hostPort, databaseName, sslMode);
  const internalUrl = buildExternalUrl(username, password, containerName, 5432, databaseName, "disable");

  const record: DatabaseRecord = {
    id,
    projectName: input.projectName.trim(),
    slug,
    postgresVersion,
    databaseName,
    username,
    password,
    containerName,
    volumeName,
    hostPort,
    accessMode,
    sslMode,
    publicHost,
    internalHost: containerName,
    externalUrl,
    internalUrl,
    status: "healthy",
    notes,
    createdAt,
    updatedAt: createdAt,
  };

  const updated = [record, ...records];
  await writeDatabaseRecords(updated);

  await appendAuditEvent("info", "database.create", `Created DB ${record.databaseName} on port ${record.hostPort}.`, {
    dbId: record.id,
    projectName: record.projectName,
    meta: { postgresVersion: record.postgresVersion, accessMode: record.accessMode },
  });

  return record;
}

export async function deleteDatabase(id: string, removeVolume = false): Promise<DatabaseRecord> {
  const records = await readDatabaseRecords();
  const record = records.find((entry) => entry.id === id);

  if (!record) {
    throw new Error("Database record not found.");
  }

  if (record.status !== "deleted") {
    try {
      await runCommand("docker", ["rm", "-f", record.containerName]);
    } catch {
      // If already gone, still mark as deleted.
    }

    if (removeVolume) {
      try {
        await runCommand("docker", ["volume", "rm", record.volumeName]);
      } catch {
        // If already gone, ignore.
      }
    }
  }

  const timestamp = nowIso();
  const updatedRecord: DatabaseRecord = {
    ...record,
    status: "deleted",
    updatedAt: timestamp,
    removedAt: timestamp,
    notes: removeVolume
      ? [...record.notes, "Container and volume deleted."]
      : [...record.notes, "Container deleted. Volume retained."],
  };

  const next = records.map((entry) => (entry.id === id ? updatedRecord : entry));
  await writeDatabaseRecords(next);

  await appendAuditEvent("warn", "database.delete", `Deleted DB container ${record.containerName}.`, {
    dbId: record.id,
    projectName: record.projectName,
    meta: { removeVolume },
  });

  return updatedRecord;
}

export async function purgeDatabaseRecord(id: string): Promise<void> {
  const records = await readDatabaseRecords();
  const record = records.find((entry) => entry.id === id);

  if (!record) {
    throw new Error("Database record not found.");
  }

  const filtered = records.filter((entry) => entry.id !== id);
  await writeDatabaseRecords(filtered);

  await appendAuditEvent("info", "database.purge", `Purged DB record ${id} from panel history.`, {
    dbId: id,
    projectName: record.projectName,
  });
}
