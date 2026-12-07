// Port of the custom-server.js request-wrapper's IP layer (unchanged semantics):
// - derive the client IP from the TCP socket (unspoofable) and strip
//   client-supplied forwarding headers so downstream rate-limiting keys on the
//   real peer address instead of attacker-controlled XFF;
// - trust Cloudflare-forwarded headers ONLY when the TCP peer is loopback
//   (Cloudflare tunnel), never from a direct public socket;
// - stamp x-9r-real-ip + x-9r-peer-token (the per-process secret proving the
//   stamp came from this server) exactly like custom-server.js did;
// - fast-path IP Jail gate before any DB/guard work.
import { isIpJailed } from "@/lib/security/ipJail.js";

const LOOPBACK_SOCKETS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

const STRIP_HEADERS = [
  "x-9r-real-ip",
  "x-forwarded-for",
  "x-forwarded-host",
  "forwarded",
  "x-9r-via-proxy",
  "x-9r-peer-token",
];

const CF_STRIP_HEADERS = ["cf-ray", "cf-ipcountry", "cf-visitor", "cf-connecting-ip"];

export async function ipSanitize(c, next) {
  const raw = c.req.raw;
  const headers = raw.headers;

  // Bun hands the live server object through the fetch env so the socket peer
  // can be read per request — the unspoofable source custom-server.js used.
  let socketIp = "";
  try {
    socketIp = c.env?.server?.requestIP?.(raw)?.address || "";
  } catch {
    socketIp = "";
  }

  const cfIp = headers.get("cf-connecting-ip");
  const xff = headers.get("x-forwarded-for");
  const xRealIp = headers.get("x-real-ip");
  const viaProxy = !!(xff || xRealIp || cfIp);
  const isLoopbackProxy = LOOPBACK_SOCKETS.has(socketIp);

  // CF-Connecting-IP is set by Cloudflare edge and CANNOT be forged by the
  // client. If the TCP peer is loopback (Cloudflare tunnel), CF-Connecting-IP
  // is the single source of truth. NEVER allow attacker-controlled
  // X-Forwarded-For or X-Real-IP to override or substitute!
  const realClientIp = isLoopbackProxy && cfIp
    ? String(cfIp).trim()
    : isLoopbackProxy
      ? (xRealIp || (xff ? String(xff).split(",")[0].trim() : ""))
      : socketIp;
  const ip = realClientIp || socketIp;

  const trustedFwdHost = isLoopbackProxy ? headers.get("x-forwarded-host") : null;
  const trustedFwdProto = isLoopbackProxy
    ? (headers.get("x-forwarded-proto") || headers.get("x-forwarded-protocol"))
    : null;

  for (const name of STRIP_HEADERS) headers.delete(name);

  if (trustedFwdHost) {
    const host = headers.get("host") || "";
    const isHostLoopback =
      !host ||
      host.startsWith("127.0.0.1") ||
      host.startsWith("localhost") ||
      host.startsWith("[::1]");
    if (isHostLoopback) {
      try { headers.set("host", trustedFwdHost); } catch { /* forbidden header name — the guard reads x-9r-forwarded-host first anyway */ }
    }
    headers.set("x-9r-forwarded-host", trustedFwdHost);
  }
  if (trustedFwdProto) headers.set("x-9r-forwarded-proto", trustedFwdProto);

  if (!isLoopbackProxy) {
    // Strip forged Cloudflare headers sent directly to the raw socket.
    for (const name of CF_STRIP_HEADERS) headers.delete(name);
  } else {
    headers.set("cf-connecting-ip", ip);
  }

  headers.set("x-9r-real-ip", ip);
  headers.set("x-9r-peer-token", process.env.NINEROUTER_PEER_TOKEN || "");
  if (viaProxy) headers.set("x-9r-via-proxy", "1");

  // Fast-path IP Jail Gate: reject jailed attackers before running the guard
  // or any SQLite query (same wording and status as custom-server.js).
  if (ip && isIpJailed(ip)) {
    return c.json(
      { error: "Access denied: IP temporarily jailed due to repeated security violations." },
      403,
    );
  }

  await next();
}
