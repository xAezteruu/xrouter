// Minimal stand-in for `next/server` so the entire route layer runs framework-
// free under the Hono/Bun server while keeping 100% of its business logic.
// NextResponse is already a Response subclass in Next.js itself, so handlers
// keep returning the exact same shape — the Hono router passes the Response
// through untouched.
//
// Cookie mutations made through next/headers cookies() are queued per-request
// and attached here — the same point where Next.js attaches them to the
// outgoing response.
import { takePendingCookies } from "./nextHeaders.js";

// Supported surface (mirrors the APIs the codebase actually calls):
//   NextResponse.json(body, init?)   — 1217 call sites
//   NextResponse.redirect(url, init?) — 18 call sites (307 default)
//   NextResponse.next(init?)          — guard/middleware files (x-middleware-next: 1)
//   new NextResponse(body, init?)     — body: string | null | ReadableStream
export class NextResponse extends Response {
  constructor(body, init) {
    super(body, init);
    // Attach cookies mutated via cookies().set/delete during this request.
    try {
      for (const cookie of takePendingCookies()) {
        this.headers.append("set-cookie", cookie);
      }
    } catch {
      // Never let cookie bookkeeping break a response.
    }
  }

  static json(body, init = {}) {
    const headers = new Headers(init?.headers || {});
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    return new NextResponse(JSON.stringify(body), {
      status: init?.status ?? 200,
      statusText: init?.statusText,
      headers,
    });
  }

  static text(body, init = {}) {
    const headers = new Headers(init?.headers || {});
    if (!headers.has("content-type")) {
      headers.set("content-type", "text/plain; charset=utf-8");
    }
    return new NextResponse(body, { ...init, headers });
  }

  static redirect(url, init = 307) {
    const status = typeof init === "number" ? init : init?.status ?? 307;
    const headers = new Headers(typeof init === "object" ? init?.headers : undefined);
    headers.set("location", String(url));
    return new NextResponse(null, { status, headers });
  }

  // Marker response consumed by the guard adapter in server/app.js: a guard
  // that returns `next()` means "allow through to the route handler".
  static next(init = {}) {
    const headers = new Headers(init?.headers || {});
    headers.set("x-middleware-next", "1");
    return new NextResponse(null, { status: 200, headers });
  }
}

export default NextResponse;
