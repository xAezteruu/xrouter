// Client-side node:crypto stand-in (matches what Next's browser polyfill
// provided). Only the surface reachable from client bundles is implemented —
// randomBytes works via the Web Crypto API; server-only primitives throw with
// a clear message if something ever pulls them into the browser graph.
export function randomBytes(size, callback) {
  const bytes = new Uint8Array(Number(size) || 0);
  crypto.getRandomValues(bytes);
  if (typeof callback === "function") {
    setTimeout(() => callback(null, Buffer.from(bytes)), 0);
    return undefined;
  }
  return Buffer.from(bytes);
}

const missing = (name) => () => {
  throw new Error(`node:crypto.${name} is not available in the browser bundle`);
};

export const createHash = missing("createHash");
export const createHmac = missing("createHmac");
export const scryptSync = missing("scryptSync");
export const pbkdf2Sync = missing("pbkdf2Sync");

export default {
  randomBytes,
  createHash,
  createHmac,
  scryptSync,
  pbkdf2Sync,
};
