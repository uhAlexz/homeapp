import { DebloatView } from "@/components/debloat/debloat-view";
import { isDemoMode } from "@/lib/docker";

export const dynamic = "force-dynamic";

export const metadata = { title: "Debloat" };

export default function DebloatPage() {
  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground">Debloat</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Find what&apos;s taking up space and clear it safely.
        </p>
      </header>
      <DebloatView demoMode={isDemoMode()} />
    </div>
  );
}
