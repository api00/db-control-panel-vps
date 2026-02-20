import { NextResponse } from "next/server";
import {
  buildSessionToken,
  getPanelCredentials,
  isSecureCookieEnabled,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";

interface LoginBody {
  username?: string;
  password?: string;
}

function normalize(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export async function POST(request: Request) {
  const credentials = getPanelCredentials();

  if (!credentials) {
    return NextResponse.json({ error: "Panel credentials are not configured." }, { status: 500 });
  }

  const body = (await request.json().catch(() => ({}))) as LoginBody;
  const username = normalize(body.username);
  const password = normalize(body.password);

  if (!username || !password) {
    return NextResponse.json({ error: "Username and password are required." }, { status: 400 });
  }

  if (username !== credentials.username || password !== credentials.password) {
    return NextResponse.json({ error: "Invalid username or password." }, { status: 401 });
  }

  const token = await buildSessionToken(username, password);
  const response = NextResponse.json({ ok: true });

  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureCookieEnabled(),
    path: "/",
    maxAge: 60 * 60 * 24 * 14,
  });

  return response;
}
