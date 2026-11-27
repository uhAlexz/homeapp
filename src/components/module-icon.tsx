import {
  Cloud,
  Network,
  GitBranch,
  Download,
  Box,
  Plug,
  type LucideIcon,
} from "lucide-react";
import type { ModuleIcon as ModuleIconName } from "@/lib/adapters/registry";

const ICONS: Record<ModuleIconName, LucideIcon> = {
  cloud: Cloud,
  network: Network,
  "git-branch": GitBranch,
  download: Download,
  box: Box,
  plug: Plug,
};

export function ModuleIcon({
  icon,
  className,
}: {
  icon: ModuleIconName;
  className?: string;
}) {
  const Icon = ICONS[icon] ?? Box;
  return <Icon className={className} />;
}
