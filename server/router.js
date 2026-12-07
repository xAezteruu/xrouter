// The router app: Next route-handler discovery + rewrite table + static files.
// Registered order mirrors the old stack: rewrites first (Next rewrites ran
// after middleware but before routing), then the discovered /api/** handlers,
// then public/ files and the SPA shell as the last-resort GET.
import { Hono } from "hono";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const API_DIR = path.join(ROOT, "src", "app", "api");
const PUBLIC_DIR = path.join(ROOT, "public");
const SPA_DIST = path.join(ROOT, "web", "dist");

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"];

// --- Route discovery -------------------------------------------------------

// Convert an app-dir segment list into (a) a Hono route pattern and (b) a
// regex + param-name list so params are extracted exactly like Next did
// ([...path] params are arrays of segments, others are decoded strings).
function compileRoute(segments) {
  const honoParts = [];
  const regexParts = [];
  const names = [];
  // Capture-group index: only dynamic segments capture, so the name entry has
  // to remember which regex group it maps to (static segments add no group).
  let captureIndex = 0;
  for (const seg of segments) {
    const catchAll = seg.match(/^\[\.\.\.(\w+)\]$/);
    const dynamic = seg.match(/^\[(\w+)\]$/);
    if (catchAll) {
      honoParts.push("*");
      regexParts.push("(.+)");
      names.push({ name: catchAll[1], catchAll: true, capture: captureIndex++ });
    } else if (dynamic) {
      honoParts.push(":" + dynamic[1]);
      regexParts.push("([^/]+)");
      names.push({ name: dynamic[1], capture: captureIndex++ });
    } else {
      honoParts.push(seg);
      regexParts.push(seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      names.push(null);
    }
  }
  const pattern = segments.length ? "/api/" + honoParts.join("/") : "/api";
  const regex = new RegExp("^/api/" + regexParts.join("/") + "$");
  return { pattern, regex, names };
}

function extractParams(route, pathname) {
  const match = route.regex.exec(pathname);
  if (!match) return null;
  const params = {};
  route.names.forEach((entry) => {
    if (!entry) return;
    // Match the regex group this dynamic segment compiled to — the names
    // array also holds nulls for static segments, which capture nothing.
    const raw = match[(entry.capture ?? 0) + 1] ?? "";
    if (entry.catchAll) {
      params[entry.name] = raw.split("/").map((part) => {
        try { return decodeURIComponent(part); } catch { return part; }
      });
    } else {
      try { params[entry.name] = decodeURIComponent(raw); } catch { params[entry.name] = raw; }
    }
  });
  return params;
}

async function discoverRouteFiles() {
  const files = [];
  async function walk(dir) {
    let dirents;
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents) {
      const full = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        if (dirent.name.startsWith("(")) continue; // route groups never host routes
        await walk(full);
      } else if (dirent.name === "route.js") {
        files.push(full);
      }
    }
  }
  await walk(API_DIR);
  return files;
}

// Next 15/16 pass params as a Promise (`await params` at every call site), so
// hand the handler a resolved promise — `await` treats it identically.
function invokeHandler(handler, c, params) {
  return handler(c.req.raw, { params: Promise.resolve(params || {}) });
}

function makeRouteHandler(route, handler) {
  return async (c) => {
    const params = extractParams(route, c.req.path);
    try {
      const response = await invokeHandler(handler, c, params);
      if (response instanceof Response) return response;
      console.error(`[route] ${c.req.method} ${c.req.path} returned no Response`);
      return c.json({ error: "Internal server error" }, 500);
    } catch (error) {
      console.error(`[route] ${c.req.method} ${c.req.path} failed:`, error?.stack || error);
      return c.json({ error: "Internal server error" }, 500);
    }
  };
}

// --- Rewrite table (verbatim order from next.config.mjs rewrites()) --------

const REWRITES = [
  [/^\/v1\/models(\/.*)?$/, (m) => `/api/v1/models${m[1] || ""}`],
  [/^\/models(\/.*)?$/, (m) => `/api/v1/models${m[1] || ""}`],
  [/^\/model(\/.*)?$/, (m) => `/api/v1/models${m[1] || ""}`],
  [/^\/v1\/model(\/.*)?$/, (m) => `/api/v1/models${m[1] || ""}`],
  [/^\/v1\/v1(\/.*)?$/, (m) => `/api/v1${m[1] || ""}`],
  [/^\/codex(\/.*)?$/, () => "/api/v1/responses"],
  [/^\/responses$/, () => "/api/v1/responses"],
  [/^\/systemone$/, () => "/api/v1/systemone"],
  [/^\/v1beta(\/.*)?$/, (m) => `/api/v1beta${m[1] || ""}`],
  [/^\/v1(\/.*)?$/, (m) => `/api/v1${m[1] || ""}`],
];

function rewritePath(pathname) {
  for (const [regex, build] of REWRITES) {
    const match = regex.exec(pathname);
    if (match) return build(match);
  }
  return null;
}

// --- Public/static files ----------------------------------------------------

function safePublicFile(pathname) {
  if (pathname === "/" || pathname.endsWith("/")) return null;
  const candidate = path.join(PUBLIC_DIR, pathname);
  if (!candidate.startsWith(PUBLIC_DIR + path.sep)) return null; // traversal
  try {
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;
  } catch {
    return null;
  }
  return candidate;
}

function safeDistFile(pathname) {
  const candidate = path.join(SPA_DIST, pathname);
  if (!candidate.startsWith(SPA_DIST + path.sep)) return null;
  try {
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;
  } catch {
    return null;
  }
  return candidate;
}

// --- Router assembly ---------------------------------------------------------

export async function buildRouter() {
  const router = new Hono();
  const routes = [];

  for (const file of await discoverRouteFiles()) {
    const relDir = path.relative(API_DIR, path.dirname(file));
    const segments = relDir === "" ? [] : relDir.split(path.sep);
    const meta = compileRoute(segments);
    let mod;
    try {
      mod = await import(pathToFileURL(file).href);
    } catch (error) {
      console.error(`[router] failed to load ${file}:`, error?.message || error);
      continue;
    }
    const handlers = {};
    for (const method of METHODS) {
      if (typeof mod[method] === "function") handlers[method] = mod[method];
    }
    if (Object.keys(handlers).length === 0) continue;
    routes.push({ ...meta, handlers });
    for (const method of Object.keys(handlers)) {
      router.on(method, meta.pattern, makeRouteHandler(meta, handlers[method]));
    }
  }
  console.log(`[router] mounted ${routes.length} API route modules`);

  // Rewrites: same first-match-wins order as next.config.mjs. Runs before the
  // router's own route matching, resolves the DESTINATION route from the
  // registry and invokes it directly — middleware above (guard) already saw
  // the original path, matching Next's "middleware runs before rewrites".
  router.use("*", async (c, next) => {
    const rewritten = rewritePath(c.req.path);
    if (!rewritten) return next();
    const method = c.req.method === "HEAD" && !routes.some((r) => r.handlers.HEAD && r.regex.test(rewritten))
      ? "GET"
      : c.req.method;
    const route = routes.find((r) => r.handlers[method] && r.regex.test(rewritten));
    if (!route) return next();
    const params = extractParams(route, rewritten);
    try {
      const response = await invokeHandler(route.handlers[method], c, params);
      if (response instanceof Response) return response;
      return c.json({ error: "Internal server error" }, 500);
    } catch (error) {
      console.error(`[rewrite] ${c.req.method} ${c.req.path} -> ${rewritten} failed:`, error?.stack || error);
      return c.json({ error: "Internal server error" }, 500);
    }
  });

  // Public assets first (exact files), then the SPA build if present, then 404.
  router.get("*", async (c) => {
    const pathname = c.req.path;
    const publicFile = safePublicFile(pathname);
    if (publicFile) return new Response(Bun.file(publicFile));
    const distFile = safeDistFile(pathname);
    if (distFile) return new Response(Bun.file(distFile));
    const indexFile = path.join(SPA_DIST, "index.html");
    if (fs.existsSync(indexFile)) return new Response(Bun.file(indexFile));
    return c.json({ error: "Not found" }, 404);
  });

  return router;
}
