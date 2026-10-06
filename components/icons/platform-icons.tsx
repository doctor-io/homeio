// Small UI glyphs: 2px rounded strokes, as drawn on the redesign canvas.
// The names were already Lucide names when these pointed at Kora images, so
// every import keeps working. House-style app and place icons are not here:
// see components/icons/homeio-icon.tsx.
import type { ComponentProps, ImgHTMLAttributes } from "react";
import { Star } from "lucide-react";

export type { LucideIcon } from "lucide-react";

export {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpCircle,
  BarChart3,
  BatteryCharging,
  BatteryFull,
  Bell,
  BookOpen,
  CalendarClock,
  Camera,
  Check,
  CheckCircle2,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeft,
  ChevronLeftIcon,
  ChevronRight,
  ChevronRightIcon,
  ChevronUpIcon,
  CircleIcon,
  ClipboardPaste,
  Clock,
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Code,
  Container,
  Copy,
  Cpu,
  Database,
  Download,
  Droplets,
  EjectIcon,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileArchive,
  FileCode,
  FileCog,
  FileImage,
  FileText,
  FileVideo,
  Film,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  Gauge,
  Globe,
  GripVerticalIcon,
  HardDrive,
  Home,
  Info,
  LayoutGrid,
  Menu,
  Link2,
  List,
  Loader2,
  Loader2Icon,
  Lock,
  LockKeyhole,
  LogOut,
  Mail,
  Maximize2,
  MemoryStick,
  MessageSquare,
  Minimize2,
  Minus,
  MinusIcon,
  MonitorSpeaker,
  MoreHorizontal,
  MoreHorizontalIcon,
  Music,
  Network,
  Package,
  Paintbrush,
  PanelLeftIcon,
  Pause,
  Pencil,
  Play,
  Plug,
  PlugZap,
  Plus,
  Power,
  Redo2,
  RefreshCw,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  Router,
  Rss,
  Save,
  Scissors,
  ScrollText,
  Search,
  SearchIcon,
  Server,
  Settings,
  Settings2,
  Shield,
  ShieldAlert,
  ShoppingBag,
  Shuffle,
  SignalHigh,
  SignalLow,
  SignalMedium,
  SkipBack,
  SkipForward,
  SortAsc,
  SortDesc,
  Sparkles,
  Square,
  Star,
  Sun,
  TerminalSquare,
  Thermometer,
  ToggleLeft,
  ToggleRight,
  Trash2,
  Undo2,
  Upload,
  Usb,
  UserRound,
  Users,
  Wifi,
  WifiOff,
  Wind,
  Wrench,
  X,
  XIcon,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

export function StarFilled(props: ComponentProps<typeof Star>) {
  return <Star fill="currentColor" {...props} />;
}

type BrandIconProps = Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & {
  size?: number | string;
};

/** Tailscale is a brand mark, not a glyph, so it stays an image. */
export function Tailscale({ size, style, alt = "", ...props }: BrandIconProps) {
  const inline = typeof size === "number" ? `${size}px` : size;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/integrations/tailscale-light.svg"
      alt={alt}
      aria-hidden={alt ? undefined : true}
      draggable={false}
      style={inline ? { width: inline, height: inline, ...style } : style}
      {...props}
    />
  );
}
