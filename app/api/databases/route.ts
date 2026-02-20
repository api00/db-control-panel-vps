import { NextResponse } from "next/server";
import { appendAuditEvent } from "@/lib/audit-log";
import { createDatabase, getPostgresVersionCatalog, listDatabases } from "@/lib/provisioner";
import type { CreateDatabaseInput } from "@/lib/types";

export async function GET() {
  try {
    const [databases, versionCatalog] = await Promise.all([
      listDatabases(),
      getPostgresVersionCatalog(),
    ]);

    return NextResponse.json({
      databases,
      supportedVersions: versionCatalog.supportedVersions,
      recommendedVersion: versionCatalog.recommendedVersion,
      latestVersion: versionCatalog.latestVersion,
      checkedAt: versionCatalog.checkedAt,
      source: versionCatalog.source,
      newerAvailable: versionCatalog.newerAvailable,
      versionCheckError: versionCatalog.error || null,
    });
  } catch (error) {
    await appendAuditEvent("error", "api.databases.list", error instanceof Error ? error.message : "List API failed");

    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to load databases.",
      },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as Partial<CreateDatabaseInput>;

    if (!payload.projectName?.trim()) {
      return NextResponse.json({ error: "projectName is required." }, { status: 400 });
    }

    const versionCatalog = await getPostgresVersionCatalog();

    const input: CreateDatabaseInput = {
      projectName: payload.projectName.trim(),
      postgresVersion: String(payload.postgresVersion || versionCatalog.recommendedVersion),
      databaseName: payload.databaseName,
      username: payload.username,
      password: payload.password,
      preferredPort: payload.preferredPort,
      publicAccess: payload.publicAccess ?? true,
      requireSSL: payload.requireSSL ?? false,
      allowedIp: payload.allowedIp,
      initSql: payload.initSql,
    };

    const database = await createDatabase(input);

    return NextResponse.json({ database }, { status: 201 });
  } catch (error) {
    await appendAuditEvent("error", "api.databases.create", error instanceof Error ? error.message : "Create API failed");

    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to create database.",
      },
      { status: 400 },
    );
  }
}
