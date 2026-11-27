import type { MetadataRoute } from "next";
import { getInstanceSettings } from "@/lib/db/settings";

export const dynamic = "force-dynamic";

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const s = await getInstanceSettings();
  return {
    name: s.title,
    short_name: s.title,
    description: s.slogan || "There's nothing like Home.",
    theme_color: "#0F1521",
    background_color: "#0F1521",
    display: "standalone",
    start_url: "/",
    scope: "/",
    icons: [
      { src: "/icons/180", sizes: "180x180", type: "image/png" },
      { src: "/icons/192", sizes: "192x192", type: "image/png" },
      { src: "/icons/512", sizes: "512x512", type: "image/png" },
      {
        src: "/icons/maskable",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
