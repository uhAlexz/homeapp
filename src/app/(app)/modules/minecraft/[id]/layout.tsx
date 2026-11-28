import type { ReactNode } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MinecraftServerHeader } from "@/components/minecraft/server-header";
import { MinecraftServerProvider } from "@/components/minecraft/server-context";
import type { MinecraftServer } from "@/lib/adapters/minecraft";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { isServiceError } from "@/lib/errors";
import { getMinecraftServer } from "@/lib/minecraft/service";

export const dynamic = "force-dynamic";

interface Props {
  children: ReactNode;
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: Omit<Props, "children">): Promise<Metadata> {
  const { id } = await params;
  try {
    const server = await getMinecraftServer(id);
    return { title: server.name };
  } catch {
    return { title: "Minecraft server" };
  }
}

/**
 * Minecraft server page shell (`/modules/minecraft/<id>/*`): loads the server
 * once on the server, then the client provider keeps it fresh. Every tab
 * renders below the header + tab bar.
 */
export default async function MinecraftServerLayout({ children, params }: Props) {
  const { id } = await params;
  await ensureDemoSeed();

  let server: MinecraftServer;
  try {
    server = await getMinecraftServer(id);
  } catch (err) {
    if (isServiceError(err) && err.status === 404) notFound();
    throw err;
  }

  return (
    <MinecraftServerProvider initial={server}>
      <div data-testid="mc-server-page" className="flex min-h-full flex-col">
        <MinecraftServerHeader />
        <div className="flex-1 px-4 py-5 md:px-6">{children}</div>
      </div>
    </MinecraftServerProvider>
  );
}
