import { NextResponse, type NextRequest } from "next/server";

/**
 * Edge-safe proxy: only checks for the presence of the session cookie on app
 * routes. Real session validation happens in server layouts/route handlers.
 * Never intercepts /api, /_next, static files, the service worker, or PWA assets.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const hasSession = request.cookies.has("home_session");

  const isAppRoute =
    pathname === "/" ||
    pathname.startsWith("/projects") ||
    pathname.startsWith("/templates") ||
    pathname.startsWith("/debloat") ||
    pathname.startsWith("/settings") ||
    pathname.startsWith("/modules") ||
    // The wizard moves here right after creating the admin (signed in), so it is an app route.
    pathname === "/onboarding/continue";

  if (isAppRoute && !hasSession) {
    const login = new URL("/login", request.url);
    // Remember where the user was headed; the login form sends them back (validated with safeNextPath).
    const next = pathname + request.nextUrl.search;
    if (next !== "/") login.searchParams.set("next", next);
    return NextResponse.redirect(login);
  }

  // Auth routes (/login, /onboarding) are deliberately not bounced on cookie
  // presence: the pages validate the session themselves, and a stale cookie
  // (e.g. after a data reset) would otherwise loop / ↔ /onboarding forever.
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/",
    "/projects/:path*",
    "/templates/:path*",
    "/debloat/:path*",
    "/settings/:path*",
    "/modules/:path*",
    "/login",
    "/onboarding",
    "/onboarding/continue",
  ],
};
