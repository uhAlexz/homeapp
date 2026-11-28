import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./globals.css";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ServiceWorkerRegister } from "@/components/sw-register";
import { ContextMenuProvider } from "@/components/context-menu/provider";

export const metadata: Metadata = {
  title: {
    default: "Home",
    template: "%s — Home",
  },
  description: "There's nothing like Home.",
  applicationName: "Home",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Home",
  },
  icons: {
    apple: "/icons/180",
  },
};

export const viewport: Viewport = {
  themeColor: "#000000",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark h-full antialiased">
      <body className="min-h-full flex flex-col bg-background text-foreground">
        {/* Global custom context menu: the browser menu never shows (Shift + right-click excepted). */}
        <ContextMenuProvider>
          <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
        </ContextMenuProvider>
        {/* Top-centre so toasts never collide with the bottom dock; clear the notch on phones.
            Defaults (4s, close button) live in components/ui/sonner.tsx. */}
        <Toaster
          position="top-center"
          richColors={false}
          mobileOffset={{ top: "max(1rem, env(safe-area-inset-top))" }}
        />
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
