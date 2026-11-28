import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["better-sqlite3", "dockerode", "ssh2", "cpu-features"],
  async headers() {
    return [
      {
        // Vendored dashboard icons ship with the app — no per-view revalidation.
        source: "/app-icons/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" },
        ],
      },
      {
        // Generated PWA icons change only with instance branding.
        source: "/icons/:path*",
        headers: [{ key: "Cache-Control", value: "private, max-age=3600" }],
      },
    ];
  },
  experimental: {
    // reicon-react's root index re-exports ~2.7k icons; only load what we import.
    optimizePackageImports: ["reicon-react"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
