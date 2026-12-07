// Auth + CSRF gates, running the UNCHANGED Next-middleware modules through the
// adapter in server/context.js:
//   - src/dashboardGuard.js proxy()  — dashboard auth, public path lists, the
//     deny-by-default /api/* gate, /dashboard page protection (fail-closed)
//   - src/middleware.js middleware() — Origin/Sec-Fetch-Site gate for mutating
//     /api/* requests (config.matcher: /api/:path*)
// Both run BEFORE rewrites, exactly like the old stack: custom-server wrapper
// ran the guard on the original URL and Next applied rewrites afterwards.
import { proxy as dashboardGuardProxy } from "@/dashboardGuard.js";
import { middleware as originGateMiddleware } from "@/middleware.js";
import { runNextMiddleware } from "../context.js";

// Same skip list as custom-server.js (M11 normalization kept: skip matches the
// plain pathname) plus /assets/ for the SPA build served by this server.
const GUARD_SKIP = /^\/(_next\/(static|image)\/|assets\/|favicon\.ico$)/;

export async function authGuard(c, next) {
  if (GUARD_SKIP.test(c.req.path)) return next();
  let response;
  try {
    response = await runNextMiddleware(c, dashboardGuardProxy);
  } catch (error) {
    // L2 fix carried over: guard execution failure fails closed (never falls
    // through to the route handler).
    console.error("[AuthGuard] proxy threw — FAILING CLOSED:", error?.message || error);
    return c.json({ error: "Auth guard error" }, 503);
  }
  if (response) return response;
  return next();
}

export async function originGate(c, next) {
  if (!c.req.path.startsWith("/api/")) return next();
  let response;
  try {
    response = await runNextMiddleware(c, originGateMiddleware);
  } catch (error) {
    console.error("[OriginGate] middleware threw — FAILING CLOSED:", error?.message || error);
    return c.json({ error: "Cross-origin request blocked" }, 403);
  }
  if (response) return response;
  return next();
}
