/**
 * Semantic icon set (design system v2). Feature code imports icons from here —
 * never from reicon-react or lucide-react directly (lucide stays inside ui/ primitives).
 *
 * Every icon accepts `size` (px number or CSS length, default 24), `weight`
 * ("Outline" default, "Filled" for active nav/dock) and `className`. Icons use
 * `currentColor`, so colour them with text-* utilities.
 *
 * Reicon modules are marked "use client"; they render fine from server components.
 */
import type { ComponentType, CSSProperties } from "react";
import {
  AlertTriangle,
  ArrowLeft as ReArrowLeft,
  ArrowUpRightSquare,
  Activity as ReActivity,
  Bell as ReBell,
  Box,
  Broom3,
  Category,
  Check as ReCheck,
  ChevronDown as ReChevronDown,
  ChevronExpandY,
  ChevronLeft as ReChevronLeft,
  ChevronRight as ReChevronRight,
  ChevronUp as ReChevronUp,
  Clock as ReClock,
  Cloud as ReCloud,
  Code as ReCode,
  Command as ReCommand,
  Copy as ReCopy,
  Cpu as ReCpu,
  Database,
  DocumentText,
  Download2,
  Edit as ReEdit,
  Eye as ReEye,
  EyeSlash,
  Filter as ReFilter,
  Flame,
  Folder as ReFolder,
  Gamepad as ReGamepad,
  Globe,
  HardDrive,
  Hierarchy,
  Home as ReHome,
  House,
  Image as ReImage,
  ImageMountain,
  InfoCircle,
  Key,
  Layer,
  Layers as ReLayers,
  Leaf,
  Link as ReLink,
  Loader as ReLoader,
  Lock as ReLock,
  Logout2,
  Menu as ReMenu,
  Minus as ReMinus,
  Monitor as ReMonitor,
  Moon,
  MoreH,
  Palette2,
  Pause as RePause,
  Play,
  Plug as RePlug,
  Plus as RePlus,
  Power as RePower,
  Ram,
  Refresh,
  Router,
  Search as ReSearch,
  Server as ReServer,
  Server2,
  Settings2,
  Shield as ReShield,
  Sidebar as ReSidebar,
  Sparkles as ReSparkles,
  Stop as ReStop,
  Sun as ReSun,
  TerminalSquare,
  Trash2,
  Upload2,
  User as ReUser,
  X,
} from "reicon-react";
import type { LogoPreset } from "@/lib/constants";

export type IconWeight = "Outline" | "Filled";

export interface IconComponentProps {
  size?: number | string;
  weight?: IconWeight;
  className?: string;
  style?: CSSProperties;
  strokeWidth?: number | string;
  "aria-hidden"?: boolean | "true" | "false";
  "aria-label"?: string;
}

export type IconComponent = ComponentType<IconComponentProps>;

// Navigation / areas
export const Home: IconComponent = ReHome;
export const Projects: IconComponent = ReFolder;
export const Debloat: IconComponent = Broom3;
export const Settings: IconComponent = Settings2;
export const Search: IconComponent = ReSearch;
export const Apps: IconComponent = Category;

// Project detail
export const Logs: IconComponent = DocumentText;
export const Environment: IconComponent = Key;
export const Containers: IconComponent = Box;
export const Compose: IconComponent = Layer;
export const Terminal: IconComponent = TerminalSquare;
export const Code: IconComponent = ReCode;

// Actions
export const Start: IconComponent = Play;
export const Stop: IconComponent = ReStop;
export const Restart: IconComponent = Refresh;
export const Pause: IconComponent = RePause;
export const Power: IconComponent = RePower;
export const Plus: IconComponent = RePlus;
export const Minus: IconComponent = ReMinus;
export const Edit: IconComponent = ReEdit;
export const Trash: IconComponent = Trash2;
export const Copy: IconComponent = ReCopy;
export const Download: IconComponent = Download2;
export const Upload: IconComponent = Upload2;
export const External: IconComponent = ArrowUpRightSquare;
export const Link: IconComponent = ReLink;
export const Filter: IconComponent = ReFilter;
export const Logout: IconComponent = Logout2;

// Feedback / status
export const Warning: IconComponent = AlertTriangle;
export const Check: IconComponent = ReCheck;
export const Info: IconComponent = InfoCircle;
export const Close: IconComponent = X;
export const Loader: IconComponent = ReLoader;
export const Bell: IconComponent = ReBell;
export const Clock: IconComponent = ReClock;
export const Activity: IconComponent = ReActivity;

// Chrome
export const More: IconComponent = MoreH;
export const Menu: IconComponent = ReMenu;
export const ChevronDown: IconComponent = ReChevronDown;
export const ChevronRight: IconComponent = ReChevronRight;
export const ChevronLeft: IconComponent = ReChevronLeft;
export const ChevronUp: IconComponent = ReChevronUp;
/** Up/down chevrons used on menu triggers (account switcher in the sidebar footer). */
export const ChevronsUpDown: IconComponent = ChevronExpandY;
export const ArrowLeft: IconComponent = ReArrowLeft;
export const Sidebar: IconComponent = ReSidebar;
export const Command: IconComponent = ReCommand;
export const Eye: IconComponent = ReEye;
export const EyeOff: IconComponent = EyeSlash;

// Account / settings
export const User: IconComponent = ReUser;
export const Lock: IconComponent = ReLock;
export const Passkey: IconComponent = Key;
export const Palette: IconComponent = Palette2;
export const Shield: IconComponent = ReShield;
export const Sun: IconComponent = ReSun;

// Modules / infrastructure
export const Cloud: IconComponent = ReCloud;
export const Network: IconComponent = Globe;
export const GitBranch: IconComponent = Hierarchy;
export const Gamepad: IconComponent = ReGamepad;
export const Plug: IconComponent = RePlug;
export const Server: IconComponent = ReServer;
export const Monitor: IconComponent = ReMonitor;
export const Sparkles: IconComponent = ReSparkles;

// Resources
export const Cpu: IconComponent = ReCpu;
export const Memory: IconComponent = Ram;
export const Storage: IconComponent = HardDrive;

// Docker objects
export const Image: IconComponent = ReImage;
export const Volume: IconComponent = Database;
export const Layers: IconComponent = ReLayers;
export const Folder: IconComponent = ReFolder;

// Files
export const File: IconComponent = DocumentText;

/** Instance logo presets (instance_settings.logo_preset) → icon. */
export const LOGO_ICONS: Record<LogoPreset, IconComponent> = {
  house: House,
  server: Server2,
  cpu: ReCpu,
  "hard-drive": HardDrive,
  cloud: ReCloud,
  router: Router,
  box: Box,
  flame: Flame,
  leaf: Leaf,
  moon: Moon,
  mountain: ImageMountain,
  sparkles: ReSparkles,
};

/** Look up a logo preset icon, falling back to the house (for non-render code; in JSX use <LogoGlyph>). */
export function logoIcon(preset: string | null | undefined): IconComponent {
  return LOGO_ICONS[(preset ?? "house") as LogoPreset] ?? House;
}

/** Render a logo preset icon by name (falls back to the house). */
export function LogoGlyph({ preset, ...props }: IconComponentProps & { preset: string | null | undefined }) {
  const Icon = LOGO_ICONS[(preset ?? "house") as LogoPreset] ?? House;
  return <Icon {...props} />;
}
