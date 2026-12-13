// X Router — Hono on Bun entrypoint.
// Replaces custom-server.js (Next wrapper) with a Bun.serve + Hono stack:
//   gateway  = als -> ipSanitize -> authGuard -> originGate -> router
//   router   = rewrites -> /api/** route handlers -> public/ + SPA static
// Startup side effects that lived in src/app/layout.js and custom-server.js
// (console capture, outbound proxy, initializeApp, background token refresh,
// telegram backup scheduler, db maintenance scheduler) run below, after env.
import { Hono } from "hono";
import path from "node:path";
import { pathToFileURL } from "node:url";
import fs from "node:fs";

// --- Env: .env.local and .env are the supreme configuration authority -------
// Same semantics as custom-server.js applyDotEnv: file values override
// process defaults. (Bun's automatic .env loading does NOT override existing
// vars, which would silently change behaviour vs the Next stack.)
// XROUTER_ENV_SKIP=1 bypasses the files entirely — smoke tests point DATA_DIR
// and PORT at throwaway copies without touching the repo .env.
function applyDotEnv() {
  if (process.env.XROUTER_ENV_SKIP === "1") return;
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  for (const name of [".env.local", ".env"]) {
    let text;
    try {
      text = fs.readFileSync(path.join(root, name), "utf8");
    } catch {
      continue; // no such file - fine
    }
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || m[1] === "") continue;
      const key = m[1];
      const val = m[2].replace(/^(["'])(.*)\1$/, "$2").trim();
      process.env[key] = val;
    }
  }
  process.env.PORT = String(process.env.PORT || "20128");
}

applyDotEnv();

// Per-process secret proving x-9r-real-ip was stamped by this server rather
// than sent by the client (src/lib/auth/trustedPeer.js verifies it).
if (!process.env.NINEROUTER_PEER_TOKEN) {
  process.env.NINEROUTER_PEER_TOKEN = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
}

// Expose native require globally so CJS-context helpers can load native binary
// modules (wreq-js), same contract custom-server.js provided to Next bundles.
try {
  globalThis.__xrouter_wreq__ = require("wreq-js");
} catch {}

// Last-resort safety net: a rejected promise nobody awaited must not take the
// whole gateway down. Log it and keep serving (uncaughtException deliberately
// not trapped — continuing after one is unsafe).
process.on("unhandledRejection", (err) => {
  console.error("[unhandledRejection]", err?.stack || err);
});

// --- Runtime-side-effect bootstraps (were layout.js imports + custom-server) --
try {
  const { initConsoleLogCapture } = await import("@/lib/consoleLogBuffer.js");
  initConsoleLogCapture();
} catch (e) {
  console.error("[Bootstrap] console capture failed:", e?.message || e);
}
try {
  await import("@/lib/network/initOutboundProxy.js");
} catch (e) {
  console.error("[Bootstrap] outbound proxy init failed:", e?.message || e);
}
try {
  await import("@/shared/services/bootstrap.js");
} catch (e) {
  console.error("[Bootstrap] initializeApp failed:", e?.message || e);
}

// --- Build the app ------------------------------------------------------------
const { alsMiddleware } = await import("./context.js");
const { ipSanitize } = await import("./middleware/ip.js");
const { authGuard, originGate } = await import("./middleware/guards.js");
const { buildRouter } = await import("./router.js");

const router = await buildRouter();

const gateway = new Hono();
gateway.use("*", alsMiddleware);
gateway.use("*", ipSanitize);
gateway.use("*", authGuard);
gateway.use("*", originGate);
gateway.all("*", (c) => router.fetch(c.req.raw));

// Proxy client max body size carried over from next.config.mjs
// (NINEROUTER_PROXY_CLIENT_MAX_BODY_SIZE, default 128mb — LLM clients send
// long context or base64 image payloads through /v1 rewrites).
function parseMaxBodySize(raw) {
  const value = String(raw || "128mb").trim().toLowerCase();
  const match = value.match(/^(\d+(?:\.\d+)?)\s*(kb|mb|gb|b)?$/);
  if (!match) return 128 * 1024 * 1024;
  const unit = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[match[2] || "b"];
  return Math.floor(Number(match[1]) * unit);
}

const port = Number(process.env.PORT || 20128);

const server = Bun.serve({
  port,
  hostname: "0.0.0.0", // same exposure as Next (nginx/cloudflared terminate TLS in front)
  development: false,
  idleTimeout: 255, // long-lived SSE streams (Bun max)
  maxRequestBodySize: parseMaxBodySize(process.env.NINEROUTER_PROXY_CLIENT_MAX_BODY_SIZE),
  fetch(req, srv) {
    return gateway.fetch(req, { server: srv });
  },
});

// --- Listening-time schedulers (were custom-server.js "listening" hooks) ------
try {
  const { startBackgroundTokenRefresh } = await import("@/sse/services/backgroundTokenRefresh.js");
  startBackgroundTokenRefresh();
} catch (e) {
  if (process.env.DEBUG_BACKGROUND_TOKEN_REFRESH) {
    console.error("[BackgroundTokenRefresh] start failed:", e?.message || e);
  }
}
try {
  const { configureTelegramBackup } = await import("@/shared/services/telegramBackup.js");
  configureTelegramBackup().catch((e) =>
    console.error("[AutoBackup] configure failed:", e?.message || e),
  );
} catch (e) {
  if (process.env.DEBUG_AUTO_BACKUP) console.error("[AutoBackup] import failed:", e?.message || e);
}
try {
  const { startDatabaseMaintenanceScheduler } = await import("@/lib/db/repos/dbMaintenanceRepo.js");
  startDatabaseMaintenanceScheduler();
} catch (e) {
  console.error("[DatabaseMaintenance] start failed:", e?.message || e);
}
try {
  const { startLiveCatalogRefresh } = await import("@/lib/modelCatalog/liveCatalogs.js");
  startLiveCatalogRefresh();
} catch (e) {
  console.error("[LiveCatalog] start failed:", e?.message || e);
}
// Upstream v0.2.1 instrumentation boot (src/instrumentation.js register()) —
// Next.js never runs it here, so wire the server-only sources directly.
try {
  const { initConsoleLogCapture } = await import("@/lib/consoleLogBuffer.js");
  initConsoleLogCapture();
} catch (e) {
  console.error("[Instrumentation] consoleLogBuffer failed:", e?.message || e);
}
try {
  const { installCatalogSource } = await import("open-sse/providers/catalogOverride.js");
  await installCatalogSource();
} catch (e) {
  console.error("[Instrumentation] catalogOverride failed:", e?.message || e);
}
try {
  const { installCustomCapsSource } = await import("open-sse/providers/customCapsOverride.js");
  await installCustomCapsSource();
} catch (e) {
  console.error("[Instrumentation] customCapsOverride failed:", e?.message || e);
}
try {
  const { startModelCatalogSync } = await import("@/lib/modelCatalog/sync.js");
  startModelCatalogSync();
} catch (e) {
  console.error("[Instrumentation] modelCatalogSync failed:", e?.message || e);
}

// Background token refresh must stop on signals (same contract as the wrapper).
process.once("SIGINT", () => {
  import("@/sse/services/backgroundTokenRefresh.js")
    .then((m) => m.stopBackgroundTokenRefresh?.())
    .catch(() => {});
  process.exit(0);
});
process.once("SIGTERM", () => {
  import("@/sse/services/backgroundTokenRefresh.js")
    .then((m) => m.stopBackgroundTokenRefresh?.())
    .catch(() => {});
  process.exit(0);
});

// Aggressive memory optimizer for low-spec environments (1GB RAM VPS):
// force GC when the heap exceeds 300MB (Bun exposes Bun.gc).
setInterval(() => {
  try {
    if (typeof Bun?.gc === "function" && process.memoryUsage().heapUsed > 300 * 1024 * 1024) {
      Bun.gc(false);
    }
  } catch {}
}, 60000).unref();

console.log(`X Router (Hono/Bun) listening on http://0.0.0.0:${port}`);
