import { resolveImageIcon, resolveNameIcon, type AppIconSlug } from "@/lib/app-icons";

/**
 * Where a template's logo comes from. Plain module (no "use client") so the
 * logo route handler and the client components share it.
 */

/** Vendored logo (public/app-icons) for a template, when one matches its id/slug/name. */
export function vendoredTemplateIcon(t: { id: string; name: string; selfhstSlug: string | null }): AppIconSlug | null {
  return (
    resolveNameIcon(t.id) ??
    (t.selfhstSlug ? resolveNameIcon(t.selfhstSlug) : null) ??
    resolveNameIcon(t.name) ??
    // "gitea-sqlite" → gitea, "nextcloud-aio" → nextcloud (suffix / prefix matching).
    resolveImageIcon(t.id) ??
    (t.selfhstSlug ? resolveImageIcon(t.selfhstSlug) : null)
  );
}

/** Same-origin logo URL (proxied + cached by /api/templates/[id]/logo). */
export function templateLogoUrl(id: string): string {
  return `/api/templates/${encodeURIComponent(id)}/logo`;
}
