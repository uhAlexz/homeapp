import {
  Cloud,
  Containers,
  Download,
  GitBranch,
  Network,
  Plug,
  type IconComponent,
  type IconWeight,
} from "@/components/icons";
import type { ModuleIcon as ModuleIconName } from "@/lib/adapters/registry";

const ICONS: Record<ModuleIconName, IconComponent> = {
  cloud: Cloud,
  network: Network,
  "git-branch": GitBranch,
  download: Download,
  box: Containers,
  plug: Plug,
};

/** Registry module icon (src/lib/adapters/registry.ts `icon`) rendered from the semantic icon set. */
export function ModuleIcon({
  icon,
  className,
  size,
  weight,
}: {
  icon: ModuleIconName;
  className?: string;
  size?: number | string;
  weight?: IconWeight;
}) {
  const Icon = ICONS[icon] ?? Containers;
  return <Icon className={className} size={size} weight={weight} aria-hidden="true" />;
}
