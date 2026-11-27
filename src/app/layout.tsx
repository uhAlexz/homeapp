import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./globals.css";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ServiceWorkerRegister } from "@/components/sw-register";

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
        <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
        {/* On phones, toasts sit above the glass dock (see --dock-* in globals.css). */}
        <Toaster
          position="bottom-right"
          richColors={false}
          mobileOffset={{
            bottom: "calc(var(--dock-height) + max(var(--dock-offset), env(safe-area-inset-bottom)) + 0.75rem)",
          }}
        />
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
