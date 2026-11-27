"use client";

import { useEffect } from "react";

/**
 * Registers the service worker in production only. When a new worker takes
 * control, the page reloads once so the fresh shell is picked up.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;

    let reloaded = false;
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then((registration) => {
        registration.addEventListener("updatefound", () => {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (
              worker.state === "activated" &&
              navigator.serviceWorker.controller &&
              !reloaded
            ) {
              reloaded = true;
              window.location.reload();
            }
          });
        });
      })
      .catch(() => {
        // SW registration is best-effort; the app works without it.
      });
  }, []);

  return null;
}
