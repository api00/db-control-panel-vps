export type PostgresVersion = string;

export type AccessMode = "public" | "private";

export interface CreateDatabaseInput {
  projectName: string;
  postgresVersion: PostgresVersion;
  databaseName?: string;
  username?: string;
  password?: string;
  preferredPort?: number;
  publicAccess: boolean;
  requireSSL: boolean;
  allowedIp?: string;
  initSql?: string;
}

export interface DatabaseRecord {
  id: string;
  projectName: string;
  slug: string;
  postgresVersion: PostgresVersion;
  databaseName: string;
  username: string;
  password: string;
  containerName: string;
  volumeName: string;
  hostPort: number;
  accessMode: AccessMode;
  sslMode: "require" | "disable";
  publicHost: string;
  internalHost: string;
  externalUrl: string;
  internalUrl: string;
  status: "healthy" | "provisioning" | "failed" | "deleted";
  notes: string[];
  createdAt: string;
  updatedAt: string;
  removedAt?: string;
}

export interface PostgresVersionCatalog {
  supportedVersions: PostgresVersion[];
  recommendedVersion: PostgresVersion;
  latestVersion: PostgresVersion;
  checkedAt: string;
  source: "dockerhub" | "fallback";
  newerAvailable: boolean;
  error?: string;
}
