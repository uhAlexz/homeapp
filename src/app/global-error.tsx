"use client";

import { useEffect, type CSSProperties } from "react";

/**
 * Last-resort boundary: replaces the root layout when it (or anything outside a nested
 * error boundary) throws. Renders its own <html>/<body> with inline styles so it works
 * even if global CSS or fonts failed to load.
 */
const page: CSSProperties = {
  margin: 0,
  minHeight: "100dvh",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  padding: "max(1.5rem, env(safe-area-inset-top)) 1.5rem max(1.5rem, env(safe-area-inset-bottom))",
  background: "#000",
  color: "#fafafa",
  textAlign: "center",
  fontFamily: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  WebkitFontSmoothing: "antialiased",
};

const tile: CSSProperties = {
  width: 64,
  height: 64,
  borderRadius: "22%",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: "rgb(255 255 255 / 0.06)",
  border: "1px solid rgb(255 255 255 / 0.1)",
  fontSize: 28,
};

const button: CSSProperties = {
  minHeight: 44,
  padding: "0 20px",
  borderRadius: 10,
  fontFamily: "inherit",
  fontSize: 14,
  fontWeight: 500,
  cursor: "pointer",
};

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="en" className="dark">
      <body style={page}>
        <main id="main-content" data-testid="global-error" role="alert">
          <div style={{ display: "flex", justifyContent: "center" }}>
            <span style={tile} aria-hidden="true">
              !
            </span>
          </div>
          <h1 style={{ margin: "24px 0 0", fontSize: 24, fontWeight: 600, letterSpacing: "-0.02em" }}>
            Something went wrong
          </h1>
          <p style={{ margin: "8px auto 0", maxWidth: 320, fontSize: 14, lineHeight: 1.5, color: "#a1a1a1" }}>
            Home hit an unexpected error. Try again, or reload the page if it keeps happening.
          </p>
          {error.digest ? (
            <p
              style={{
                margin: "12px 0 0",
                fontSize: 12,
                color: "#737373",
                fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
              }}
            >
              Error ID: {error.digest}
            </p>
          ) : null}
          <div style={{ marginTop: 24, display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{ ...button, background: "#fafafa", color: "#0a0a0a", border: "1px solid #fafafa" }}
            >
              Try again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{ ...button, background: "transparent", color: "#fafafa", border: "1px solid rgb(255 255 255 / 0.15)" }}
            >
              Reload
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
