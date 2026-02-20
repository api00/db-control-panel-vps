import { NextResponse } from "next/server";
import { appendAuditEvent } from "@/lib/audit-log";
import { deleteDatabase, getDatabaseById, purgeDatabaseRecord } from "@/lib/provisioner";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const database = await getDatabaseById(id);

    if (!database) {
      return NextResponse.json({ error: "Database record not found." }, { status: 404 });
    }

    return NextResponse.json({ database });
  } catch (error) {
    await appendAuditEvent("error", "api.database.get", error instanceof Error ? error.message : "Get DB API failed");

    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to get database.",
      },
      { status: 400 },
    );
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { searchParams } = new URL(request.url);

    const purge = searchParams.get("purge") === "true";
    if (purge) {
      await purgeDatabaseRecord(id);
      return NextResponse.json({ ok: true, id });
    }

    const removeVolume = searchParams.get("removeVolume") === "true";
    const database = await deleteDatabase(id, removeVolume);

    return NextResponse.json({ database });
  } catch (error) {
    await appendAuditEvent("error", "api.database.delete", error instanceof Error ? error.message : "Delete DB API failed");

    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to delete database.",
      },
      { status: 400 },
    );
  }
}
