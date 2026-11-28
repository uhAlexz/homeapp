"use client";

import { useCallback, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ConnectDialog } from "./connect-dialog";
import { IntegrationCard } from "./integration-card";
import {
  PROVIDER_GROUPS,
  type IntegrationKind,
  type IntegrationView,
  type ProviderCatalog,
} from "./providers";

/**
 * /settings/integrations: provider cards grouped Code / Networking. `initialConnect`
 * (from `?connect=<kind>`) opens that provider's connect flow straight away.
 */
export function IntegrationsHub({
  initial,
  catalog,
  initialConnect,
}: {
  initial: IntegrationView[];
  catalog: ProviderCatalog;
  initialConnect: IntegrationKind | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [items, setItems] = useState<IntegrationView[]>(initial);
  const [connectKind, setConnectKind] = useState<IntegrationKind | null>(initialConnect);
  const [replacing, setReplacing] = useState<IntegrationView | null>(null);

  const closeDialog = useCallback(() => {
    setConnectKind(null);
    setReplacing(null);
    // Drop ?connect= so a reload doesn't reopen the dialog.
    if (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("connect")) {
      router.replace(pathname, { scroll: false });
    }
  }, [router, pathname]);

  const upsert = useCallback((view: IntegrationView) => {
    setItems((prev) => {
      const i = prev.findIndex((p) => p.id === view.id);
      if (i === -1) return [view, ...prev];
      const next = prev.slice();
      next[i] = view;
      return next;
    });
  }, []);

  return (
    <div data-testid="integrations-page" className="space-y-8">
      {PROVIDER_GROUPS.map((group) => (
        <section key={group.id} aria-labelledby={`integrations-${group.id}`} className="space-y-3">
          <div className="space-y-0.5">
            <h2 id={`integrations-${group.id}`} className="text-sm font-medium">
              {group.title}
            </h2>
            <p className="text-sm text-muted-foreground">{group.description}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {group.kinds.map((kind) => (
              <IntegrationCard
                key={kind}
                kind={kind}
                connections={items.filter((i) => i.kind === kind)}
                onConnect={(k) => {
                  setReplacing(null);
                  setConnectKind(k);
                }}
                onReplaceToken={(integration) => {
                  setReplacing(integration);
                  setConnectKind(integration.kind);
                }}
                onChanged={upsert}
                onRemoved={(id) => setItems((prev) => prev.filter((p) => p.id !== id))}
              />
            ))}
          </div>
        </section>
      ))}

      <p className="text-xs text-muted-foreground">
        Tokens are encrypted on this server and never shown again; Home only displays their last four characters.
      </p>

      <ConnectDialog
        kind={connectKind}
        catalog={catalog}
        existing={replacing}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        onSaved={(view) => {
          upsert(view);
          closeDialog();
          router.refresh();
        }}
      />
    </div>
  );
}
