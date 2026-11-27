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
        {/* Top-centre so toasts never collide with the bottom dock; clear the notch on phones. */}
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
