import { createErrorResult, parseUpstreamError, formatProviderError } from "../utils/error.js";
import { HTTP_STATUS, FETCH_CONNECT_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { PROVIDER_MEDIA } from "../providers/index.js";
import { generateSessionId } from "../executors/opencode-zen.js";

/**
 * Normalize any accepted state shape into Google's Decisions API "input".
 * Google schema: Input = string | Content | Content[] where Content blocks are
 * {type: "text"|"image"|"audio"|"video"|"document", text|data|uri, mime_type}.
 * Accepted inbound shapes (TypeSafe-compatible superset):
 * - "plain text"                                   → single text block as string
 * - Content / Content[] with type                  → field-renamed as needed
 * - [{role, content}] chat messages                → flattened text/image blocks
 * - {content: "..."} / {text: "..."}               → single text block
 * - {messages: [...]} wrapper                      → flattened message blocks
 * - body.assets {key: {type:"image", format, data_base64}} → image blocks appended
 */
function buildGoogleDecisionsBody(body, model) {
  const toBlock = (el) => {
    if (typeof el === "string") return { type: "text", text: el };
    if (!el || typeof el !== "object") return null;
    if (Array.isArray(el.messages)) return el.messages.flatMap((m) => toBlock(m) || []);
    if (Array.isArray(el.content)) return el.content.flatMap((p) => toBlock(p) || []);
    if (Array.isArray(el.contents)) return el.contents.flatMap((p) => toBlock(p) || []);
    if (el.type) {
      // OpenAI Responses-style types map to Google block types.
      const type = el.type === "input_text" ? "text" : el.type === "input_image" ? "image" : el.type;
      switch (type) {
        case "text":
          return { type: "text", text: el.text ?? el.content ?? "" };
        case "image":
        case "audio":
        case "video":
        case "document": {
          const data = el.data ?? el.data_base64;
          const mime =
            el.mime_type ??
            el.mimeType ??
            (type === "document"
              ? "application/pdf"
              : el.format
                ? `${type}/${el.format === "jpg" ? "jpeg" : el.format}`
                : { image: "image/png", audio: "audio/mp3", video: "video/mp4" }[type]);
          return {
            type,
            ...(data ? { data } : el.uri ? { uri: el.uri } : {}),
            ...(mime ? { mime_type: mime } : {}),
          };
        }
        default:
          return null;
      }
    }
    if (typeof el.content === "string") {
      return { type: "text", text: (el.role ? `${el.role}: ` : "") + el.content };
    }
    if (typeof el.text === "string") return { type: "text", text: el.text };
    return null;
  };

  const imageMime = (fmt, fallback) => `image/${fmt === "jpg" ? "jpeg" : fmt || fallback}`;

  // Normalize any accepted shape into a non-empty block list, or null.
  const collectBlocks = (v) => {
    if (v === undefined || v === null || v === "") return null;
    const els = Array.isArray(v) ? v : [v];
    const blocks = [];
    for (const el of els) {
      const b = toBlock(el);
      if (Array.isArray(b)) blocks.push(...b);
      else if (b) blocks.push(b);
    }
    return blocks.length ? blocks : null;
  };

  // `input` wins when it carries usable content; `state` is the fallback.
  // A junk state must never clobber a valid input (and vice versa).
  let blocks = collectBlocks(body.input) || collectBlocks(body.state);

  // TypeSafe assets map: {key: {type:"image", format, data_base64|uri}}
  if (body.assets && typeof body.assets === "object") {
    for (const a of Object.values(body.assets)) {
      if (a && a.type === "image" && (a.data_base64 || a.uri)) {
        blocks = blocks || [];
        blocks.push({
          type: "image",
          ...(a.data_base64 ? { data: a.data_base64 } : { uri: a.uri }),
          mime_type: a.mime_type ?? imageMime(a.format, "png"),
        });
      }
    }
  }

  if (!blocks || blocks.length === 0) {
    // Signal the caller to reject cleanly — never send an empty input upstream.
    return null;
  }

  // Collapse a lone text block back to the plain string form from the docs.
  const input =
    blocks.length === 1 && blocks[0]?.type === "text"
      ? blocks[0].text
      : blocks;

  // Google strictly validates request params (unknown keys are rejected),
  // so send exactly the documented three and nothing else.
  return { model, input, questions: body.questions ?? {} };
}

/**
 * Core System One (Jev) handler — native decision payload pass-through.
 * URL/headers come from the registry's systemoneConfig; body and JSON response
 * are forwarded untouched (decision models have no chat translation layer).
 *
 * @returns {Promise<{ success: boolean, response: Response, usage?: object, status?: number, error?: string }>}
 */
export async function handleSystemoneCore({
  body,
  modelInfo,
  credentials,
  log,
  onRequestSuccess,
}) {
  const { provider, model } = modelInfo;
  const cfg = PROVIDER_MEDIA[provider]?.systemoneConfig;
  const targetUrl = credentials?.providerSpecificData?.baseUrl || cfg?.baseUrl;
  if (!targetUrl) {
    return createErrorResult(
      HTTP_STATUS.BAD_REQUEST,
      `Provider '${provider}' does not support System One.`
    );
  }

  // Validate input at the trust boundary; question-level shape is upstream's job.
  // TypeSafe clients send "state"; Google-native clients may send "input".
  if (
    (body.state === undefined || body.state === null) &&
    (body.input === undefined || body.input === null)
  ) {
    return createErrorResult(
      HTTP_STATUS.BAD_REQUEST,
      "Missing required field: state (or input)"
    );
  }
  if (!body.questions || typeof body.questions !== "object" || Array.isArray(body.questions)) {
    return createErrorResult(HTTP_STATUS.BAD_REQUEST, "Missing required field: questions");
  }

  // noAuth free lanes carry accessToken "public" from the credential stub.
  // Google's Decisions API authenticates with x-goog-api-key, not Bearer.
  const token = credentials?.apiKey || credentials?.accessToken;
  const headers = {
    "Content-Type": "application/json",
    ...(token
      ? cfg?.authHeader
        ? { [cfg.authHeader]: token }
        : { Authorization: `Bearer ${token}` }
      : {}),
    ...(cfg.headers || {}),
    // Zen lanes expect the official client session header on every request.
    "x-opencode-session": generateSessionId(),
  };
  // Google's Decisions API takes "input" where TypeSafe sends "state".
  // Google input schema: string | Content | Content[], with blocks
  // {type: text|image|audio|video|document, text|data|uri, mime_type}.
  const requestBody =
    cfg?.adapter === "google-decisions"
      ? buildGoogleDecisionsBody(body, model)
      : { ...body, model };
  if (requestBody === null) {
    return createErrorResult(
      HTTP_STATUS.BAD_REQUEST,
      "Could not derive input content. Send `input` (string, or blocks like [{\"type\":\"text\",\"text\":\"...\"}]) or `state` (string, Content blocks, [{role,content}] messages, {contents:[...]}, or {messages:[...]}) together with `questions`."
    );
  }

  log?.debug?.("SYSTEMONE", `${provider.toUpperCase()} | ${model}`);

  let providerResponse;
  try {
    providerResponse = await fetch(targetUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
      ...(typeof AbortSignal?.timeout === "function"
        ? { signal: AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS) }
        : {}),
    });
  } catch (error) {
    const errMsg = formatProviderError(error, provider, model, HTTP_STATUS.BAD_GATEWAY);
    log?.debug?.("SYSTEMONE", `Fetch error: ${errMsg}`);
    return createErrorResult(HTTP_STATUS.BAD_GATEWAY, errMsg);
  }

  if (!providerResponse.ok) {
    const { statusCode, message } = await parseUpstreamError(providerResponse);
    const errMsg = formatProviderError(new Error(message), provider, model, statusCode);
    log?.debug?.("SYSTEMONE", `Provider error: ${errMsg}`);
    return createErrorResult(statusCode, errMsg);
  }

  let responseBody;
  try {
    responseBody = await providerResponse.json();
  } catch {
    return createErrorResult(HTTP_STATUS.BAD_GATEWAY, `Invalid JSON response from ${provider}`);
  }

  if (onRequestSuccess) await onRequestSuccess();

  const usage = responseBody?.usage;
  return {
    success: true,
    usage: usage
      ? {
          prompt_tokens:
            usage.input_tokens ?? usage.total_input_tokens ?? 0,
          completion_tokens:
            usage.output_tokens ?? usage.total_output_tokens ?? 0,
        }
      : null,
    response: new Response(JSON.stringify(responseBody), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    }),
  };
}
