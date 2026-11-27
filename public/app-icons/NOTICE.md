# App icons

The SVG logos in this folder are vendored from
[homarr-labs/dashboard-icons](https://github.com/homarr-labs/dashboard-icons)
(`svg/<name>.svg` on `main`), licensed under the Apache License 2.0
(https://www.apache.org/licenses/LICENSE-2.0). Files are unmodified; some are saved under a
different file name (e.g. `pi-hole.svg` → `pihole.svg`, light variants such as
`tailscale-light.svg` → `tailscale.svg` because the Home UI is black).

All product names, logos and brands are property of their respective owners. They are used
only to identify the corresponding applications; their use does not imply endorsement.

Reproduce or update with `node scripts/fetch-app-icons.mjs` — it also regenerates
`src/lib/app-icons.generated.ts`.
