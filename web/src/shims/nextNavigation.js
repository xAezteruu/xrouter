// Stand-ins for next/navigation client APIs, mapped onto react-router.
// useRouter(): push/replace/back/refresh + no-op prefetch.
// usePathname(): current pathname.
// useSearchParams(): [URLSearchParams, setSearchParams] like Next.
// useParams(): route params object.
// notFound(): throws a signal caught by NotFoundBoundary (renders the 404 UI).
// redirect(): assigns window.location (page-level; used by the root page).
import { useNavigate, useLocation, useParams as useRRParams, useSearchParams as useRRSearchParams } from "react-router-dom";

export class NotFoundSignal extends Error {
  constructor() {
    super("404 Not Found");
    this.name = "NotFoundSignal";
  }
}

export function useRouter() {
  const navigate = useNavigate();
  return {
    push(url, options = {}) {
      navigate(url, { replace: Boolean(options?.replace) });
    },
    replace(url) {
      navigate(url, { replace: true });
    },
    back() {
      navigate(-1);
    },
    forward() {
      navigate(1);
    },
    refresh() {
      window.location.reload();
    },
    prefetch() {
      /* no-op */
    },
  };
}

export function usePathname() {
  const location = useLocation();
  return location.pathname;
}

export function useSearchParams() {
  // All consumers in this codebase treat the result as the params object
  // (searchParams.get(...)), matching Next.js — return it directly.
  const [params] = useRRSearchParams();
  return params;
}

export { useRRParams as useParams };

export function notFound() {
  throw new NotFoundSignal();
}

// Next throws a special error during render to unwind to the server redirect.
// On the client the page calls this at render time (root page) — assign
// immediately; the current render result is discarded by the navigation.
export function redirect(url, type) {
  if (type === "replace") window.location.replace(url);
  else window.location.assign(url);
  return null;
}

// Render-prop free alias some files import: permanentRedirect.
export function permanentRedirect(url) {
  window.location.replace(url);
  return null;
}
