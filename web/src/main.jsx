// SPA entry: generated route table from the (unchanged) Next app pages.
// - every src/app/**/page.js default export is a route component
// - route groups "(dashboard)" carry the DashboardLayout wrapper (ported from
//   src/app/(dashboard)/layout.js)
// - dynamic segments [id] -> :id, [...path] -> *
// - RootLayout's client providers (ThemeProvider, RuntimeI18nProvider) wrap
//   everything; its server-only side effects now live in server/index.js.
import React, { Suspense, lazy, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate, Outlet, Link as RouterLink } from "react-router-dom";
import { ThemeProvider } from "@/shared/components/ThemeProvider";
import { RuntimeI18nProvider } from "@/i18n/RuntimeI18nProvider";
import { DashboardLayout } from "@/shared/components";
import { NotFoundSignal } from "./shims/nextNavigation.js";
import "../../src/app/globals.css";
import "./fonts.css";

// Build a lazy component per page module discovered by Vite's glob.
const pageModules = import.meta.glob("../../src/app/**/page.js");

function routePathFromKey(key) {
  let rel = key.replace(/^.*\/src\/app/, "").replace(/\/page\.js$/, "");
  rel = rel.replace(/\/\([^)]+\)/g, ""); // route groups
  rel = rel.replace(/\[\.\.\.(\w+)\]/g, "*");
  rel = rel.replace(/\[(\w+)\]/g, ":$1");
  return rel === "" ? "/" : rel;
}

const pageEntries = Object.entries(pageModules).map(([key, loader]) => ({
  path: routePathFromKey(key),
  Component: lazy(loader),
  key,
}));

// The root page only calls redirect("/dashboard"); map it to a router redirect.
const rootEntry = pageEntries.find((e) => e.path === "/");
if (rootEntry) rootEntry.redirect = "/dashboard";

const dashboardPages = pageEntries.filter((e) => e.path.startsWith("/dashboard"));
const standalonePages = pageEntries.filter((e) => !e.path.startsWith("/dashboard"));

function RouteFallback() {
  return (
    <div style={{ display: "grid", placeItems: "center", minHeight: "60vh", color: "#888" }}>
      Loading...
    </div>
  );
}

// notFound() throws this signal; the boundary renders a minimal 404 screen
// (Next's built-in 404 is not available outside the framework).
class NotFoundBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { notFound: false };
  }
  static getDerivedStateFromError(error) {
    if (error instanceof NotFoundSignal) return { notFound: true };
    return null;
  }
  componentDidCatch(error) {
    if (!(error instanceof NotFoundSignal)) console.error(error);
  }
  render() {
    if (this.state.notFound) {
      return (
        <div style={{ display: "grid", placeItems: "center", minHeight: "70vh", gap: 12, textAlign: "center" }}>
          <div>
            <h1 style={{ fontSize: 40, fontWeight: 700 }}>404</h1>
            <p style={{ color: "#888" }}>This page could not be found.</p>
          </div>
          <RouterLink to="/dashboard" style={{ color: "var(--primary, #3b82f6)" }}>
            Back to dashboard
          </RouterLink>
        </div>
      );
    }
    return this.props.children;
  }
}

function PageRoute({ entry }) {
  if (entry.redirect) return <Navigate to={entry.redirect} replace />;
  return <entry.Component />;
}

function AppRoutes() {
  return (
    <NotFoundBoundary>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route
            path="/dashboard/*"
            element={
              <DashboardLayout>
                <Outlet />
              </DashboardLayout>
            }
          >
            {dashboardPages.map((entry) => {
              const childPath = entry.path === "/dashboard" ? "" : entry.path.slice("/dashboard/".length);
              return <Route key={entry.key} path={childPath} element={<PageRoute entry={entry} />} />;
            })}
          </Route>
          {standalonePages.map((entry) => (
            <Route key={entry.key} path={entry.path} element={<PageRoute entry={entry} />} />
          ))}
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </Suspense>
    </NotFoundBoundary>
  );
}

function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <RuntimeI18nProvider>
          <AppRoutes />
        </RuntimeI18nProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}

createRoot(document.getElementById("__next")).render(<App />);
