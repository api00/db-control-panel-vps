import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getExpectedSessionToken, getPanelCredentials, SESSION_COOKIE_NAME } from "@/lib/auth";

function redirectToLogin(request: NextRequest): NextResponse {
  const loginUrl = new URL("/login", request.url);
  const nextPath = `${request.nextUrl.pathname}${request.nextUrl.search}`;

  if (nextPath && nextPath !== "/login") {
    loginUrl.searchParams.set("next", nextPath);
  }

  return NextResponse.redirect(loginUrl);
}

function unauthorizedApi(): NextResponse {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

export async function middleware(request: NextRequest) {
  const credentials = getPanelCredentials();

  if (!credentials) {
    return NextResponse.next();
  }

  const pathname = request.nextUrl.pathname;

  if (pathname.startsWith("/api/health") || pathname.startsWith("/api/auth/login")) {
    return NextResponse.next();
  }

  const expectedToken = await getExpectedSessionToken();
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value || "";
  const authenticated = Boolean(expectedToken && sessionToken && sessionToken === expectedToken);

  if (pathname === "/login") {
    if (authenticated) {
      return NextResponse.redirect(new URL("/", request.url));
    }

    return NextResponse.next();
  }

  if (authenticated) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return unauthorizedApi();
  }

  return redirectToLogin(request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
