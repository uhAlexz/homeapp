import Link from "next/link";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Page not found" };

/**
 * Branded 404 for unknown URLs and every `notFound()` call (e.g. /modules/<unknown>).
 * Static on purpose (no DB): the logo is the PWA icon, same as the offline page.
 */
export default function NotFound() {
  return (
    <main
      id="main-content"
      data-testid="not-found"
      className="flex min-h-dvh flex-1 flex-col items-center justify-center bg-black px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] text-center"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icons/192" alt="" width={64} height={64} className="size-16 rounded-[22%]" />
      <h1 className="mt-6 text-2xl font-semibold tracking-tight text-foreground">Page not found</h1>
      <p className="mt-2 max-w-xs text-sm text-pretty text-muted-foreground">
        This page doesn&apos;t exist or was moved.
      </p>
      <Button asChild className="mt-6 h-11 px-5 active:scale-[0.97] md:h-9">
        <Link href="/">Back to Home</Link>
      </Button>
    </main>
  );
}
