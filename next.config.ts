import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["better-sqlite3", "dockerode", "ssh2", "cpu-features"],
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
