export const SESSION_COOKIE_NAME = "dbcp_session";

function trimEnv(value: string | undefined): string {
  return value?.trim() || "";
}

export function getPanelCredentials(): { username: string; password: string } | null {
  const username = trimEnv(process.env.PANEL_USERNAME);
  const password = trimEnv(process.env.PANEL_PASSWORD);

  if (!username || !password) {
    return null;
  }

  return { username, password };
}

function getSessionSecret(): string {
  const fromEnv = trimEnv(process.env.PANEL_SESSION_SECRET);
  return fromEnv || "db-control-panel-session-v1";
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function buildSessionToken(username: string, password: string): Promise<string> {
  return sha256Hex(`${username}:${password}:${getSessionSecret()}`);
}

export async function getExpectedSessionToken(): Promise<string> {
  const credentials = getPanelCredentials();
  if (!credentials) {
    return "";
  }

  return buildSessionToken(credentials.username, credentials.password);
}

export function sanitizeNextPath(input: string | null): string {
  if (!input) {
    return "/";
  }

  if (!input.startsWith("/") || input.startsWith("//")) {
    return "/";
  }

  return input;
}

export function isSecureCookieEnabled(): boolean {
  return trimEnv(process.env.SESSION_COOKIE_SECURE) === "true";
}
