import { NextResponse, type NextRequest } from 'next/server';

/**
 * Coarse auth gate (Workstream G3.1). Any app route without a session cookie is
 * bounced to /login with a `next` param so the user returns to where they were.
 * Fine-grained, permission-based route protection (403s) is enforced in the
 * authenticated layout via `canAccessRoute` + the session's decoded roles — and
 * ultimately by the API's RbacGuard, the real authority. This middleware only
 * reads cookie presence, so it needs no crypto and runs cheaply on every request.
 */

const COOKIE = process.env.WEB_SESSION_COOKIE ?? 'rg_session';

// Routes reachable without a session. `/api/*` is excluded from the matcher
// entirely (route handlers own their own auth and return JSON status codes, never
// a redirect), so only the page routes need listing here.
const PUBLIC_PREFIXES = ['/login', '/experience'];

export function middleware(req: NextRequest): NextResponse {
  const { pathname } = req.nextUrl;
  if (PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'))) {
    return NextResponse.next();
  }
  const hasSession = Boolean(req.cookies.get(COOKIE)?.value);
  if (!hasSession) {
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    if (pathname !== '/') url.searchParams.set('next', pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  // Run on page routes only — skip API routes (they self-authenticate and must
  // return status codes, not redirects) and Next internals / static files.
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico|robots.txt).*)'],
};
