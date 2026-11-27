# Liquid Glass (vendored)

Source: https://github.com/bilalgursen/liquid-glass — `src/components/liquid-glass/` on `main`,
copied verbatim. License: MIT (see `LICENSE`, Copyright (c) 2026 Bilal Abdullah Gürşen).

Files included: `engine.ts`, `dom-snapshot.ts`, `glass-layer.tsx`, `glass-card.tsx`, `glass-badge.tsx`,
`glass-action-button.tsx`, `glass-slide-to-confirm.tsx`. `index.ts` is ours (a trimmed copy of the upstream
index that only re-exports the files above).

Not included (they need `@ui-sdk/*` or are not used): `glass-button`, `glass-button-group`, `glass-tabs`,
`glass-select`, `glass-menu`, `glass-dropdown-menu`, `glass-popover`, `glass-popup`, `glass-lens`, `controls/`.

Local changes: none to the component sources. Don't edit them — re-copy from upstream to update.
