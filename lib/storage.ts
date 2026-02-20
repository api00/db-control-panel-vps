import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { DatabaseRecord } from "@/lib/types";

function resolveDataFilePath(): string {
  if (process.env.DATA_FILE?.trim()) {
    return process.env.DATA_FILE;
  }

  if (process.env.NODE_ENV === "production") {
    return "/app/data/databases.json";
  }

  return `${process.cwd()}/data/databases.json`;
}

async function ensureDataFile(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });

  try {
    await readFile(filePath, "utf8");
  } catch {
    await writeFile(filePath, "[]\n", "utf8");
  }
}

export async function readDatabaseRecords(): Promise<DatabaseRecord[]> {
  const filePath = resolveDataFilePath();
  await ensureDataFile(filePath);

  const raw = await readFile(filePath, "utf8");

  try {
    const parsed = JSON.parse(raw) as DatabaseRecord[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function writeDatabaseRecords(records: DatabaseRecord[]): Promise<void> {
  const filePath = resolveDataFilePath();
  await ensureDataFile(filePath);
  await writeFile(filePath, `${JSON.stringify(records, null, 2)}\n`, "utf8");
}
