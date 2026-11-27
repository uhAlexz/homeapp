"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Logout, Settings } from "@/components/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { monogramLetter } from "@/lib/app-icons";

/** Small glass avatar button pinned top-right on Home (Umbrel keeps chrome minimal). */
export function AccountMenu({ username }: { username: string }) {
  const router = useRouter();

  async function signOut() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.push("/login");
      router.refresh();
    }
  }

  return (
    <div
      className="fixed z-40"
      style={{
        top: "max(1rem, env(safe-area-inset-top))",
        right: "max(1rem, env(safe-area-inset-right))",
      }}
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="home-account"
            aria-label={`Account, signed in as ${username}`}
            className="glass flex size-11 items-center justify-center rounded-full text-sm font-semibold text-white/90 transition-[background-color,scale] duration-150 ease-standard hover:bg-white/10 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 md:size-9"
          >
            {monogramLetter(username)}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={8} className="w-52">
          <DropdownMenuLabel className="font-normal">
            <span className="block truncate text-sm text-foreground">{username}</span>
            <span className="block text-xs text-muted-foreground">Signed in</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href="/settings">
              <Settings size={16} aria-hidden />
              Settings
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void signOut()}>
            <Logout size={16} aria-hidden />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
