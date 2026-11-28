import { MinecraftView } from "@/components/minecraft/minecraft-view";

export const dynamic = "force-dynamic";

export const metadata = { title: "Minecraft" };

/** Minecraft module page: server cards, console, players — all stacks of the "Minecraft" project. */
export default function MinecraftModulePage() {
  return <MinecraftView />;
}
