import { NextResponse } from "@/shims/nextServer.js";
import { assertPublicUrlResolved, fetchPublic } from "@/shared/utils/ssrfGuard.js";
import { isLocalRequest } from "@/dashboardGuard";
import { parseCompatibleModels } from "@/lib/compatibleProviderModels.js";

export const dynamic = "force-dynamic";

// Discovery timeout matches MODELS_TIMEOUT_MS in compatibleProviderModels.js.
const DISCOVERY_TIMEOUT_MS = 20000;

// M9 pattern (same as provider-nodes/validate): remote callers go through
// fetchPublic — DNS-resolved target check plus safe redirect handling (a 302
// to 169.254.169.254 must not be followed). Local requests (self-hosted
// nodes, e.g. ollama behind LAN) keep the plain fetch.
const mkGuardedFetch = (requestIsLocal) => (url, options) => {
  if (requestIsLocal) {
    return fetch(url, { ...options, signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS) });
  }
  return Promise.race([
    fetchPublic(url, options, { maxRedirects: 3 }),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("Request timeout")), DISCOVERY_TIMEOUT_MS)
    ),
  ]);
};

const getModelsErrorMessage = (status) => {
  if (status === 401 || status === 403) return "API key unauthorized";
  if (status === 404) return "/models endpoint not found - the key is still imported; add models manually after creation";
  if (status >= 500) return "Server error - try again later";
  return `Unexpected response (${status})`;
};

// POST /api/provider-nodes/models - Discover models from a compatible
// upstream BEFORE the node exists, using the raw baseUrl + apiKey typed in
// AddCompatibleModal. The browser never talks to the upstream directly and
// the key is only echoed back to the same authenticated dashboard session.
export async function POST(request) {
  try {
    const body = await request.json();
    const { baseUrl, apiKey, type } = body;

    if (!baseUrl || !apiKey) {
      return NextResponse.json({ error: "Base URL and API key required" }, { status: 400 });
    }

    let normalizedBase = baseUrl.trim().replace(/\/$/, "");
    const isAnthropic = type === "anthropic-compatible";
    if (isAnthropic) {
      if (normalizedBase.endsWith("/messages")) {
        normalizedBase = normalizedBase.slice(0, -9);
      }
    } else if (!normalizedBase && type !== "openai-compatible") {
      return NextResponse.json({ error: "Invalid provider node type" }, { status: 400 });
    }

    // SSRF guard for remote callers; local host keeps self-hosted nodes.
    const requestIsLocal = isLocalRequest(request);
    if (!requestIsLocal) {
      try {
        await assertPublicUrlResolved(normalizedBase);
      } catch {
        return NextResponse.json({ error: "URL not allowed" }, { status: 400 });
      }
    }

    const headers = { "Content-Type": "application/json" };
    if (isAnthropic) {
      headers["anthropic-version"] = "2023-06-01";
      headers["x-api-key"] = apiKey;
      headers.Authorization = `Bearer ${apiKey}`;
    } else {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const gFetch = mkGuardedFetch(requestIsLocal);
    const res = await gFetch(`${normalizedBase}/models`, { method: "GET", headers });

    if (!res.ok) {
      // M9: never reflect internal response bodies — status-derived message only.
      const status = res.status;
      return NextResponse.json({
        valid: false,
        error: getModelsErrorMessage(status),
        status,
        models: [],
      });
    }

    const data = await res.json().catch(() => null);
    const models = parseCompatibleModels(data || {});
    return NextResponse.json({ valid: true, models });
  } catch (error) {
    const message = error?.cause?.code
      ? `Network error: ${error.cause.code}`
      : error?.message || "Network connection failed";
    console.log("Error discovering provider node models:", {
      message: error?.message,
      cause: error?.cause?.code,
    });
    return NextResponse.json({ valid: false, error: message, models: [] }, { status: 500 });
  }
}
