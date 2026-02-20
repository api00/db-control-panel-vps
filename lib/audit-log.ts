import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type AuditLevel = "info" | "warn" | "error";

export interface AuditEvent {
  id: string;
  level: AuditLevel;
  action: string;
  message: string;
  dbId?: string;
  projectName?: string;
  timestamp: string;
  meta?: Record<string, string | number | boolean | null>;
}

export interface AuditEventFilter {
  dbId?: string;
  level?: AuditLevel;
  action?: string;
  search?: string;
  sinceHours?: number;
}

export interface ReadAuditEventsOptions {
  limit?: number;
  sort?: "asc" | "desc";
  filter?: AuditEventFilter;
}

function resolveAuditFilePath(): string {
  if (process.env.EVENTS_FILE?.trim()) {
    return process.env.EVENTS_FILE;
  }

  if (process.env.NODE_ENV === "production") {
    return "/app/data/events.log";
  }

  return `${process.cwd()}/data/events.log`;
}

async function ensureAuditFile(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });

  try {
    await readFile(filePath, "utf8");
  } catch {
    await writeFile(filePath, "", "utf8");
  }
}

function toId(): string {
  return `ev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseAuditEvent(rawLine: string): AuditEvent | null {
  try {
    const value = JSON.parse(rawLine) as AuditEvent;

    if (!value?.id || !value?.timestamp || !value?.level || !value?.action) {
      return null;
    }

    return value;
  } catch {
    return null;
  }
}

function sanitizeFilter(filter?: AuditEventFilter): AuditEventFilter {
  if (!filter) {
    return {};
  }

  const sanitized: AuditEventFilter = {};

  if (filter.dbId?.trim()) {
    sanitized.dbId = filter.dbId.trim();
  }

  if (filter.level === "info" || filter.level === "warn" || filter.level === "error") {
    sanitized.level = filter.level;
  }

  if (filter.action?.trim()) {
    sanitized.action = filter.action.trim();
  }

  if (filter.search?.trim()) {
    sanitized.search = filter.search.trim().toLowerCase();
  }

  if (typeof filter.sinceHours === "number" && Number.isFinite(filter.sinceHours) && filter.sinceHours > 0) {
    sanitized.sinceHours = filter.sinceHours;
  }

  return sanitized;
}

function eventToSearchText(event: AuditEvent): string {
  return [
    event.action,
    event.message,
    event.projectName || "",
    event.dbId || "",
    event.meta ? JSON.stringify(event.meta) : "",
  ]
    .join(" ")
    .toLowerCase();
}

function matchesFilter(event: AuditEvent, filter?: AuditEventFilter): boolean {
  const sanitized = sanitizeFilter(filter);

  if (sanitized.dbId && event.dbId !== sanitized.dbId) {
    return false;
  }

  if (sanitized.level && event.level !== sanitized.level) {
    return false;
  }

  if (sanitized.action && event.action !== sanitized.action) {
    return false;
  }

  if (sanitized.sinceHours) {
    const cutoff = Date.now() - sanitized.sinceHours * 60 * 60 * 1000;
    const timestamp = Date.parse(event.timestamp);

    if (!Number.isFinite(timestamp) || timestamp < cutoff) {
      return false;
    }
  }

  if (sanitized.search && !eventToSearchText(event).includes(sanitized.search)) {
    return false;
  }

  return true;
}

function sortEvents(events: AuditEvent[], sort: "asc" | "desc"): AuditEvent[] {
  return [...events].sort((a, b) => {
    if (a.timestamp === b.timestamp) {
      return a.id.localeCompare(b.id);
    }

    if (sort === "asc") {
      return a.timestamp > b.timestamp ? 1 : -1;
    }

    return a.timestamp > b.timestamp ? -1 : 1;
  });
}

async function loadAuditEvents(filePath: string): Promise<AuditEvent[]> {
  await ensureAuditFile(filePath);
  const raw = await readFile(filePath, "utf8");

  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseAuditEvent)
    .filter((value): value is AuditEvent => Boolean(value));
}

async function writeAuditEvents(filePath: string, events: AuditEvent[]): Promise<void> {
  const serialized = events.map((event) => JSON.stringify(event)).join("\n");
  const output = serialized ? `${serialized}\n` : "";
  await writeFile(filePath, output, "utf8");
}

export async function appendAuditEvent(
  level: AuditLevel,
  action: string,
  message: string,
  options?: {
    dbId?: string;
    projectName?: string;
    meta?: Record<string, string | number | boolean | null>;
  },
): Promise<void> {
  const entry: AuditEvent = {
    id: toId(),
    level,
    action,
    message,
    dbId: options?.dbId,
    projectName: options?.projectName,
    timestamp: new Date().toISOString(),
    meta: options?.meta,
  };

  const filePath = resolveAuditFilePath();
  await ensureAuditFile(filePath);
  await appendFile(filePath, `${JSON.stringify(entry)}\n`, "utf8");
}

export async function readAuditEvents(limitOrOptions: number | ReadAuditEventsOptions = 200): Promise<AuditEvent[]> {
  const filePath = resolveAuditFilePath();
  const events = await loadAuditEvents(filePath);

  const options: { limit: number; sort: "asc" | "desc"; filter?: AuditEventFilter } = typeof limitOrOptions === "number"
    ? { limit: limitOrOptions, sort: "desc", filter: undefined }
    : {
      limit: typeof limitOrOptions.limit === "number" ? limitOrOptions.limit : 200,
      sort: limitOrOptions.sort === "asc" ? "asc" : "desc",
      filter: limitOrOptions.filter,
    };

  const filtered = events.filter((event) => matchesFilter(event, options.filter));
  const sorted = sortEvents(filtered, options.sort);

  if (typeof options.limit !== "number" || !Number.isFinite(options.limit) || options.limit <= 0) {
    return sorted;
  }

  return sorted.slice(0, options.limit);
}

export async function deleteAuditEvents(options?: {
  ids?: string[];
  all?: boolean;
  filter?: AuditEventFilter;
}): Promise<{ removed: number; remaining: number }> {
  const filePath = resolveAuditFilePath();
  const events = await loadAuditEvents(filePath);

  const ids = new Set((options?.ids || []).filter(Boolean));
  const all = Boolean(options?.all);
  const filter = sanitizeFilter(options?.filter);
  const hasFilter = Object.keys(filter).length > 0;

  if (!all && ids.size === 0 && !hasFilter) {
    return { removed: 0, remaining: events.length };
  }

  const retained = events.filter((event) => {
    if (all) {
      return false;
    }

    if (ids.has(event.id)) {
      return false;
    }

    if (hasFilter && matchesFilter(event, filter)) {
      return false;
    }

    return true;
  });

  await writeAuditEvents(filePath, retained);

  return {
    removed: events.length - retained.length,
    remaining: retained.length,
  };
}
