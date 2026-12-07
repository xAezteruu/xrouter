// next/dynamic stand-in mapped onto React.lazy. The Next build shipped the
// client component in its own chunk on first paint; in the SPA the same code
// splitting happens through Vite's dynamic import, so ssr:false and ssr:true
// are both treated as a lazy client component with an optional loading node.
import { lazy, Suspense } from "react";

export default function dynamic(loader, options = {}) {
  const Lazy = lazy(loader);
  return function DynamicComponent(props) {
    const fallback = typeof options.loading === "function" ? options.loading(props) : null;
    return (
      <Suspense fallback={fallback}>
        <Lazy {...props} />
      </Suspense>
    );
  };
}
