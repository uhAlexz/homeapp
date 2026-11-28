"use client";

import { useEffect } from "react";
import { toast } from "sonner";

const UPDATE_CHECK_MS = 60 * 60 * 1000;

function announceUpdate() {
  toast("A new version of Home is ready.", {
    id: "sw-update",
    duration: Number.POSITIVE_INFINITY,
    action: { label: "Reload", onClick: () => window.location.reload() },
  });
}

/**
 * Registers the service worker in production only and never reloads on its own.
 *
 * public/sw.js calls skipWaiting() on install and clients.claim() on activate, so a new
 * worker takes over by itself; this component only tells the user (persistent toast with
 * "Reload") so unsaved work isn't thrown away. Checks for updates when the tab becomes
 * visible again and every 60 minutes.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;

    const sw = navigator.serviceWorker;
    // No controller on first visit: the first install isn't an "update".
    const hadController = Boolean(sw.controller);
    let announced = false;
    const announceOnce = () => {
      if (announced) return;
      announced = true;
      announceUpdate();
    };

    const onControllerChange = () => {
      if (hadController) announceOnce();
    };
    sw.addEventListener("controllerchange", onControllerChange);

    let registration: ServiceWorkerRegistration | null = null;
    const checkForUpdate = () => {
      void registration?.update().catch(() => {
        // Offline or server unreachable: try again next time.
      });
    };

    sw.register("/sw.js", { updateViaCache: "none" })
      .then((reg) => {
        registration = reg;
        // A worker already waiting (e.g. installed by another tab) is a pending update too.
        if (reg.waiting && sw.controller) announceOnce();
        reg.addEventListener("updatefound", () => {
          const worker = reg.installing;
          // Uncontrolled page = first install (clients.claim() gives it a controller later): not an update.
          if (!worker || !sw.controller) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" || worker.state === "activated") announceOnce();
          });
        });
      })
      .catch(() => {
        // SW registration is best-effort; the app works without it.
      });

    const onVisibility = () => {
      if (document.visibilityState === "visible") checkForUpdate();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const interval = window.setInterval(checkForUpdate, UPDATE_CHECK_MS);

    return () => {
      sw.removeEventListener("controllerchange", onControllerChange);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(interval);
    };
  }, []);

  return null;
}
