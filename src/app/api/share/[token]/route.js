"use server";

import { NextResponse } from "@/shims/nextServer.js";
import { getAdapter } from "@/lib/db/driver.js";
import { getShareToken, touchShareToken } from "@/lib/db/repos/abuseRepo.js";
import { getApiKeyById } from "@/lib/db/repos/apiKeysRepo.js";

// Server side of the public share monitor. The SPA page used to run this
// against the database directly inside an async server component; in the
// browser that never completes, so the data now comes from this endpoint.
// The token in the URL is the whole authorisation — responses carry
// aggregates only, never a credential value.

const DAYS_SHOWN = 14;
const LATENCY_SAMPLE = 400;

function dayStartIso() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

function monthStartIso() {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

function lastDays(count) {
  const out = [];
  const now = new Date();
  now.setUTCHours(0, 0, 0, 0);
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86_400_000);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

function percentiles(values) {
  const list = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!list.length) return null;
  const at = (q) => list[Math.min(list.length - 1, Math.floor((q / 100) * list.length))];
  return {
    n: list.length,
    avg: Math.round(list.reduce((s, v) => s + v, 0) / list.length),
    p50: at(50),
    p95: at(95),
    min: list[0],
    max: list[list.length - 1],
  };
}

async function collect(db, keyRow) {
  const keyValue = keyRow?.key || "";
  const resetMs = keyRow?.lastResetAt ? new Date(keyRow.lastResetAt).getTime() : NaN;
  const resetAt = Number.isFinite(resetMs) ? new Date(resetMs).toISOString() : null;
  const one = (sql, args) => db.get(sql, args) || {};
  const scope = resetAt
    ? `FROM usageHistory WHERE apiKey = ? AND timestamp >= ?`
    : `FROM usageHistory WHERE apiKey = ?`;
  const scopeArgs = resetAt ? [keyValue, resetAt] : [keyValue];

  const total = one(
    `SELECT COUNT(*) AS requests, COALESCE(SUM(promptTokens),0) AS input, COALESCE(SUM(completionTokens),0) AS output,
            COALESCE(SUM(cost),0) AS cost ${scope}`,
    scopeArgs
  );
  const today = one(
    `SELECT COUNT(*) AS requests, COALESCE(SUM(promptTokens),0) AS input, COALESCE(SUM(completionTokens),0) AS output
     ${scope} AND timestamp >= ?`,
    [...scopeArgs, dayStartIso()]
  );
  const month = one(
    `SELECT COUNT(*) AS requests, COALESCE(SUM(promptTokens),0) AS input, COALESCE(SUM(completionTokens),0) AS output
     ${scope} AND timestamp >= ?`,
    [...scopeArgs, monthStartIso()]
  );

  const statusRows = db.all(`SELECT status, COUNT(*) AS n ${scope} GROUP BY status`, scopeArgs) || [];
  const statuses = new Map(statusRows.map((r) => [String(r.status || "unknown"), Number(r.n) || 0]));
  const failed = Array.from(statuses.entries())
    .filter(([s]) => !["ok", "success", "200"].includes(s.toLowerCase()))
    .reduce((sum, [, n]) => sum + n, 0);

  const dayRows = db.all(
    `SELECT substr(timestamp,1,10) AS day, COUNT(*) AS n, COALESCE(SUM(promptTokens+completionTokens),0) AS tokens
     ${scope} GROUP BY day`,
    scopeArgs
  ) || [];
  const byDay = new Map(dayRows.map((r) => [r.day, { requests: Number(r.n) || 0, tokens: Number(r.tokens) || 0 }]));
  const days = lastDays(DAYS_SHOWN).map((day) => ({ day, ...(byDay.get(day) || { requests: 0, tokens: 0 }) }));

  const models = (db.all(
    `SELECT model, COUNT(*) AS n, COALESCE(SUM(promptTokens+completionTokens),0) AS tokens
     ${scope} GROUP BY model ORDER BY n DESC LIMIT 6`,
    scopeArgs
  ) || []).map((r) => ({ model: String(r.model || "unknown"), requests: Number(r.n) || 0, tokens: Number(r.tokens) || 0 }));

  const recent = (db.all(
    `SELECT timestamp, model, promptTokens, completionTokens, cost, status
     ${scope} ORDER BY timestamp DESC LIMIT 8`,
    scopeArgs
  ) || []).map((r) => ({
    timestamp: r.timestamp,
    model: String(r.model || "—"),
    tokens: (Number(r.promptTokens) || 0) + (Number(r.completionTokens) || 0),
    cost: Number(r.cost) || 0,
    status: String(r.status || "unknown"),
  }));

  // Latency lives in requestDetails, which keys rows by the masked credential.
  let latency = { ttft: null, total: null };
  const masked = keyValue.length > 10 ? `${keyValue.slice(0, 6)}...${keyValue.slice(-4)}` : "";
  if (masked) {
    const detailSql = resetAt
      ? `SELECT data FROM requestDetails WHERE data LIKE ? AND timestamp >= ? ORDER BY timestamp DESC LIMIT ?`
      : `SELECT data FROM requestDetails WHERE data LIKE ? ORDER BY timestamp DESC LIMIT ?`;
    const detailArgs = resetAt
      ? [`%${masked}%`, resetAt, LATENCY_SAMPLE]
      : [`%${masked}%`, LATENCY_SAMPLE];
    const detail = db.all(detailSql, detailArgs) || [];
    const ttft = [];
    const totals = [];
    for (const row of detail) {
      try {
        const parsed = JSON.parse(row.data);
        if (parsed?.latency?.ttft) ttft.push(Number(parsed.latency.ttft));
        if (parsed?.latency?.total) totals.push(Number(parsed.latency.total));
      } catch {
        /* a row that will not parse is simply not a latency sample */
      }
    }
    latency = { ttft: percentiles(ttft), total: percentiles(totals) };
  }

  const sum = (row) => ({
    ...row,
    tokens: (Number(row.input) || 0) + (Number(row.output) || 0),
  });

  return {
    total: sum(total),
    today: sum(today),
    month: sum(month),
    errorCount: failed,
    statuses: Array.from(statuses.entries()).map(([status, n]) => ({ status, n })),
    days,
    models,
    recent,
    latency,
  };
}

// Fields the public monitor may show — never the key value itself.
function publicKey(key) {
  if (!key) return null;
  return {
    name: key.name || "",
    isActive: key.isActive,
    tokenLimit: key.tokenLimit,
    usedTokens: key.usedTokens,
    rpmLimit: key.rpmLimit,
    tpmLimit: key.tpmLimit,
    resetInterval: key.resetInterval || "never",
    lastResetAt: key.lastResetAt || null,
    createdAt: key.createdAt,
  };
}

export async function GET(_request, { params }) {
  try {
    // Next 15+ (and the Hono router shim) pass params as a Promise.
    const { token } = await (params || {});
    if (!token) {
      return NextResponse.json({ status: "unknown" }, { status: 404 });
    }
    const share = await getShareToken(token);
    if (!share) {
      return NextResponse.json({ status: "unknown" }, { status: 404 });
    }
    const key = await getApiKeyById(share.apiKeyId).catch(() => null);
    if (!key) {
      return NextResponse.json({ status: "unknown" }, { status: 404 });
    }
    if (!key.isActive) {
      return NextResponse.json({ status: "disabled" }, { status: 403 });
    }
    const db = await getAdapter();
    const data = await collect(db, key);
    await touchShareToken(token);

    return NextResponse.json({
      status: "ok",
      share: {
        token: share.token,
        expiresAt: share.expiresAt || null,
        viewCount: (Number(share.viewCount) || 0) + 1,
      },
      key: publicKey(key),
      data,
    });
  } catch (error) {
    return NextResponse.json(
      { status: "error", error: error?.message || "Failed to load share data" },
      { status: 500 }
    );
  }
}
