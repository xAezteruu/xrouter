// Shared request-scope plumbing for the Hono server.
//
// The shim layer (src/shims/nextHeaders.js) exposes cookies()/headers() backed
// by a Hono context stored in AsyncLocalStorage. Every entrypoint middleware
// chain must therefore wrap its work in runWithRequestContext so both the
// Next-middleware adapters below and the route handlers see the same context.
import { runWithRequestContext } from "@/shims/nextHeaders.js";
import { getCookie } from "hono/cookie";

/** First middleware of every Hono app: bind the request context for the ALS shims. */
export function alsMiddleware(c, next) {
  return runWithRequestContext(c, () => next());
}

/**
 * NextRequest-shaped view of a Hono request: exactly the surface
 * src/dashboardGuard.js and src/middleware.js read (headers.get, nextUrl,
 * cookies.get, method, url).
 */
export function toNextRequest(c) {
  const url = new URL(c.req.url);
  return {
    method: c.req.raw.method,
    url: c.req.url,
    nextUrl: { pathname: url.pathname, searchParams: url.searchParams },
    headers: c.req.raw.headers,
    cookies: {
      get(name) {
        const value = getCookie(c, name);
        return value === undefined ? undefined : { name, value };
      },
    },
  };
}

/**
 * Run a Next-middleware-style function (request-like -> NextResponse) against
 * the current Hono context. Returns null when the middleware voted "pass"
 * (NextResponse.next() or a falsy answer), otherwise the response it produced
 * (401/403/redirect) which must be sent as-is.
 */
export async function runNextMiddleware(c, fn) {
  const response = await fn(toNextRequest(c));
  if (!response || response.headers.get("x-middleware-next") === "1") return null;
  return response;
}
