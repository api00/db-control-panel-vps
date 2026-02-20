import { NextResponse } from "next/server";
import {
  deleteAuditEvents,
  readAuditEvents,
  type AuditEventFilter,
  type AuditLevel,
} from "@/lib/audit-log";

function toStringValue(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function toNumberValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return undefined;
}

function parseLevel(value: unknown): AuditLevel | undefined {
  if (value === "info" || value === "warn" || value === "error") {
    return value;
  }

  return undefined;
}

function parseSort(value: unknown): "asc" | "desc" {
  return value === "asc" ? "asc" : "desc";
}

function parseLimit(value: unknown, fallback = 200, max = 1000): number {
  const numberValue = toNumberValue(value);

  if (!numberValue) {
    return fallback;
  }

  return Math.min(Math.max(Math.floor(numberValue), 1), max);
}

function parseFilterFromUnknown(source: Record<string, unknown>): AuditEventFilter {
  const filter: AuditEventFilter = {};

  const dbId = toStringValue(source.dbId);
  if (dbId) {
    filter.dbId = dbId;
  }

  const level = parseLevel(source.level);
  if (level) {
    filter.level = level;
  }

  const action = toStringValue(source.action);
  if (action) {
    filter.action = action;
  }

  const search = toStringValue(source.search);
  if (search) {
    filter.search = search;
  }

  const sinceHours = toNumberValue(source.sinceHours);
  if (sinceHours && sinceHours > 0) {
    filter.sinceHours = sinceHours;
  }

  return filter;
}

function parseFilterFromSearchParams(searchParams: URLSearchParams): AuditEventFilter {
  return parseFilterFromUnknown({
    dbId: searchParams.get("dbId") || undefined,
    level: searchParams.get("level") || undefined,
    action: searchParams.get("action") || undefined,
    search: searchParams.get("search") || undefined,
    sinceHours: searchParams.get("sinceHours") || undefined,
  });
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = parseLimit(searchParams.get("limit"), 200, 1000);
    const sort = parseSort(searchParams.get("sort"));
    const filter = parseFilterFromSearchParams(searchParams);

    const logs = await readAuditEvents({ limit, sort, filter });

    const [allLogs, allFilteredLogs] = await Promise.all([
      readAuditEvents({ limit: 5000, sort: "desc" }),
      readAuditEvents({ limit: 5000, sort, filter }),
    ]);

    const availableActions = [...new Set(allLogs.map((entry) => entry.action))].sort((a, b) =>
      a.localeCompare(b),
    );

    const availableDbIds = [...new Set(allLogs.map((entry) => entry.dbId).filter(Boolean) as string[])].sort((a, b) =>
      a.localeCompare(b),
    );

    return NextResponse.json({
      logs,
      total: allLogs.length,
      filteredCount: allFilteredLogs.length,
      availableActions,
      availableDbIds,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to load logs.",
      },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const bodyUnknown = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    const ids = Array.isArray(bodyUnknown.ids)
      ? bodyUnknown.ids.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      : [];

    const all = Boolean(bodyUnknown.all);
    const filtersSource =
      bodyUnknown.filters && typeof bodyUnknown.filters === "object" && !Array.isArray(bodyUnknown.filters)
        ? (bodyUnknown.filters as Record<string, unknown>)
        : {};

    const filter = parseFilterFromUnknown(filtersSource);
    const hasFilter = Object.keys(filter).length > 0;

    if (!all && ids.length === 0 && !hasFilter) {
      return NextResponse.json(
        { error: "Provide ids, filters, or all=true when deleting logs." },
        { status: 400 },
      );
    }

    const result = await deleteAuditEvents({
      ids: ids.length > 0 ? ids : undefined,
      all,
      filter: hasFilter ? filter : undefined,
    });

    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to delete logs.",
      },
      { status: 500 },
    );
  }
}
