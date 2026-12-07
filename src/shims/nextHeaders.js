// Minimal stand-in for `next/headers`: cookies() and headers() backed by the
// per-request Hono context via AsyncLocalStorage. The Hono server wraps every
// request (including the auth guard) in the ALS scope set up in server/app.js,
// so both guard code and route handlers keep working unchanged.
//
// Supported surface (mirrors the APIs the codebase actually calls):
//   (await cookies()).get(name)         — { name, value } | undefined
//   (await cookies()).set(name, value, options?)
//   (await cookies()).delete(name, options?)
//   (await headers()).get(name)         — string | null
import { AsyncLocalStorage } from "node:async_hooks";
import { getCookie } from "hono/cookie";

import { serialize } from "hono/utils/cookie";

const requestStore = new AsyncLocalStorage();

/** Hono context of the request currently being served (null outside a request). */
export function currentRequestContext() {
  return requestStore.getStore()?.c ?? null;
}

/** Run `fn` with `c` bound as the current request scope (server/app.js calls this). */
export function runWithRequestContext(c, fn) {
  return requestStore.run({ c, pendingCookies: [] }, fn);
}

/**
 * Cookies mutated via cookies().set/delete are queued here instead of being
 * written on the Hono context immediately: handlers return their own Response
 * object (NextResponse), which would otherwise REPLACE the context headers and
 * silently drop every Set-Cookie (this is exactly how Next.js behaves too —
 * cookie mutations are attached to the response Next generates at the end).
 */
function queueCookie(serialized) {
  const store = requestStore.getStore();
  if (!store) return;
  if (!Array.isArray(store.pendingCookies)) store.pendingCookies = [];
  store.pendingCookies.push(serialized);
}

/** Serialized Set-Cookie strings queued by cookies().set/delete this request. */
export function takePendingCookies() {
  const store = requestStore.getStore();
  const out = Array.isArray(store?.pendingCookies) ? store.pendingCookies : [];
  if (store) store.pendingCookies = [];
  return out;
}

const DEFAULT_COOKIE_PATH = "/";

function normalizeSetOptions(options = {}) {
  const out = { path: options.path ?? DEFAULT_COOKIE_PATH };
  if (options.httpOnly !== undefined) out.httpOnly = options.httpOnly;
  if (options.secure !== undefined) out.secure = options.secure;
  if (options.domain !== undefined) out.domain = options.domain;
  if (options.maxAge !== undefined) out.maxAge = options.maxAge;
  if (options.expires !== undefined) out.expires = options.expires;
  if (options.sameSite !== undefined) out.sameSite = options.sameSite;
  return out;
}

function requireContext(api) {
  const c = currentRequestContext();
  if (!c) {
    throw new Error(
      `[next-headers shim] ${api}() called outside a request scope — the Hono server must wrap handlers in runWithRequestContext()`
    );
  }
  return c;
}

// Next.js 15+ exposes these as async APIs (callers `await cookies()`), and
// `await` on a plain object is a no-op, so a synchronous return keeps every
// call site working without changes.
export function cookies() {
  const c = requireContext("cookies");
  return {
    get(name) {
      const value = getCookie(c, name);
      return value === undefined ? undefined : { name, value };
    },
    getAll() {
      const header = c.req.header("cookie") || "";
      const out = [];
      for (const part of header.split(";")) {
        const eq = part.indexOf("=");
        if (eq === -1) continue;
        const name = part.slice(0, eq).trim();
        const value = part.slice(eq + 1).trim();
        if (!name) continue;
        try {
          out.push({ name, value: decodeURIComponent(value) });
        } catch {
          out.push({ name, value });
        }
      }
      return out;
    },
    has(name) {
      return getCookie(c, name) !== undefined;
    },
    set(name, value, options) {
      // Queue the serialized cookie — NextResponse attaches pending Set-Cookie
      // headers when it is constructed (handlers return their own Response).
      queueCookie(
        serialize(name, value, normalizeSetOptions(options))
      );
    },
    delete(name, options = {}) {
      // Mirror hono/cookie deleteCookie semantics: expired cookie, same path.
      queueCookie(
        serialize(name, "", {
          path: options.path ?? DEFAULT_COOKIE_PATH,
          ...(options.domain ? { domain: options.domain } : {}),
          maxAge: 0,
          expires: new Date(0),
        })
      );
    },
  };
}

export function headers() {
  const c = requireContext("headers");
  return {
    get(name) {
      return c.req.header(name);
    },
    has(name) {
      return c.req.header(name) !== undefined;
    },
    // Iteration parity with Headers: [name, value] tuples, lowercased names.
    *[Symbol.iterator]() {
      const all = c.req.header();
      for (const [name, value] of Object.entries(all)) {
        yield [name, value];
      }
    },
    forEach(callback, thisArg) {
      for (const [name, value] of this) callback.call(thisArg, value, name, this);
    },
    entries() {
      return this[Symbol.iterator]();
    },
  };
}
