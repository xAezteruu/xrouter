// Vite config for the X Router dashboard SPA.
// Reuses the Next app source verbatim: pages under ../src/app/**/page.js are
// routed by the generated table in web/src/main.jsx, and every next/* client
// API is mapped to a local shim so component code stays untouched.
import { defineConfig, transformWithOxc } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// .env values baked at build time (Next did this for NEXT_PUBLIC_*).
function readEnv() {
  const out = {};
  for (const name of [".env.local", ".env"]) {
    let text;
    try {
      text = fs.readFileSync(path.join(ROOT, name), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || m[1] === "" || line.trim().startsWith("#")) continue;
      out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2").trim();
    }
  }
  return out;
}
const env = readEnv();

// Client build replaces the whole `process.env` token with a safe object
// (Next replaced NEXT_PUBLIC_* and stubbed the rest as undefined).
const publicEnv = {};
for (const key of ["NEXT_PUBLIC_BASE_URL", "NEXT_PUBLIC_CLOUD_URL", "NEXT_PUBLIC_TURNSTILE_SITE_KEY"]) {
  if (env[key] !== undefined) publicEnv[key] = env[key];
}

export default defineConfig({
  root: HERE,
  plugins: [
    {
      // The Next sources keep JSX inside .js files (SWC compiled them as JSX),
      // while Vite 8's oxc pipeline only parses JSX in .jsx/.tsx. Pre-transform
      // .js sources with the jsx language so the builtin never sees JSX in .js.
      name: "jsx-in-js",
      enforce: "pre",
      async transform(code, id) {
        const file = id.split("?")[0];
        if (!/\.(js|mjs)$/.test(file) || file.includes("node_modules")) return null;
        if (!/<[>/A-Za-z$_]/.test(code)) return null; // cheap skip for non-JSX modules (covers fragments too)
        try {
          const result = await transformWithOxc(
            code,
            file.replace(/\.m?js$/, ".jsx"),
            { lang: "jsx", jsx: { runtime: "automatic" } },
          );
          if (result?.errors?.length) return null;
          return { code: result.code, map: result.map };
        } catch {
          return null;
        }
      },
    },
    react({ include: /\.(js|jsx|ts|tsx)$/ }),
    tailwindcss(),
  ],
  base: "/",
  resolve: {
    alias: {
      "@": path.resolve(ROOT, "src"),
      "open-sse": path.resolve(ROOT, "open-sse"),
      "next/link": path.resolve(HERE, "src/shims/nextLink.jsx"),
      "next/navigation": path.resolve(HERE, "src/shims/nextNavigation.js"),
      "next/image": path.resolve(HERE, "src/shims/nextImage.jsx"),
      "next/dynamic": path.resolve(HERE, "src/shims/nextDynamic.jsx"),
      // Same semantics as the Next webpack fallback (fs: false, path: false):
      // shared modules guarded by typeof window keep importing these, the
      // browser bundle gets an empty module.
      // Browser-node shims. Cover BOTH the node: prefixed and bare specifier
      // forms — vite's browser-compat externalizer would otherwise swap bare
      // "fs"/"os"/"crypto" for throwing stubs (same behavior Next's polyfill
      // replaced with inert browser stubs).
      "fs": path.resolve(HERE, "src/shims/empty.js"),
      "node:fs": path.resolve(HERE, "src/shims/empty.js"),
      "path": path.resolve(HERE, "src/shims/empty.js"),
      "node:path": path.resolve(HERE, "src/shims/empty.js"),
      "os": path.resolve(HERE, "src/shims/nodeOs.js"),
      "node:os": path.resolve(HERE, "src/shims/nodeOs.js"),
      "crypto": path.resolve(HERE, "src/shims/nodeCrypto.js"),
      "node:crypto": path.resolve(HERE, "src/shims/nodeCrypto.js"),
      "url": path.resolve(HERE, "src/shims/empty.js"),
      "node:url": path.resolve(HERE, "src/shims/empty.js"),
      "child_process": path.resolve(HERE, "src/shims/empty.js"),
    },
  },
  define: {
    "process.env": JSON.stringify(publicEnv),
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) return "react_vendor";
          if (id.includes("recharts") || id.includes("d3-")) return "charts";
          if (id.includes("@monaco-editor")) return "editor";
          if (id.includes("@xyflow")) return "flow";
          if (id.includes("react-markdown") || id.includes("react-syntax-highlighter") || id.includes("highlight.js") || id.includes("refractor")) return "markdown";
          return undefined;
        },
      },
    },
  },
  server: {
    port: 20130,
    proxy: {
      "/api": "http://127.0.0.1:20128",
      "/v1": "http://127.0.0.1:20128",
      "/v1beta": "http://127.0.0.1:20128",
      "/models": "http://127.0.0.1:20128",
      "/model": "http://127.0.0.1:20128",
      "/codex": "http://127.0.0.1:20128",
      "/responses": "http://127.0.0.1:20128",
      "/systemone": "http://127.0.0.1:20128",
    },
  },
});
