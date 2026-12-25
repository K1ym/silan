import {
  AlignLeft,
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bell,
  Bold,
  BookOpen,
  Bookmark,
  Calendar,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ChevronsUpDown,
  CircleAlert,
  CircleCheck,
  CircleDot,
  Clock,
  Code,
  Copy,
  Download,
  Ellipsis,
  EllipsisVertical,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileText,
  Flag,
  Folder,
  FolderOpen,
  GitCompare,
  Hash,
  Heart,
  Home,
  Inbox,
  Info,
  Italic,
  Laptop,
  Layers,
  LayoutGrid,
  Link2,
  List,
  ListFilter,
  Lock,
  MessageSquare,
  Mic,
  Minus,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Repeat,
  RotateCcw,
  Search,
  Send,
  Settings,
  Share2,
  Shield,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  Smartphone,
  Square,
  Star,
  Sun,
  Table2,
  Tablet,
  Tag,
  Trash2,
  TriangleAlert,
  Underline,
  Unlock,
  Upload,
  WifiOff,
  X,
  type LucideIcon,
} from "lucide-react";
import type { Ref, SVGProps } from "react";
import { ICON_OPTICAL_SPEC, type IconSizeToken, cx } from "../foundation/index.ts";

const LUCIDE_ICON_MAP = {
  "align-left": AlignLeft,
  archive: Archive,
  "arrow-down": ArrowDown,
  "arrow-left": ArrowLeft,
  "arrow-right": ArrowRight,
  "arrow-up": ArrowUp,
  bell: Bell,
  bold: Bold,
  "book-open": BookOpen,
  bookmark: Bookmark,
  calendar: Calendar,
  check: Check,
  "check-check": CheckCheck,
  "chevron-down": ChevronDown,
  "chevron-right": ChevronRight,
  "chevron-up": ChevronUp,
  "chevrons-up-down": ChevronsUpDown,
  "alert-circle": CircleAlert,
  "check-circle": CircleCheck,
  "circle-dot": CircleDot,
  clock: Clock,
  code: Code,
  copy: Copy,
  download: Download,
  "more-horizontal": Ellipsis,
  "more-vertical": EllipsisVertical,
  "external-link": ExternalLink,
  eye: Eye,
  "eye-off": EyeOff,
  file: File,
  "file-text": FileText,
  flag: Flag,
  folder: Folder,
  "folder-open": FolderOpen,
  "git-compare": GitCompare,
  hash: Hash,
  heart: Heart,
  home: Home,
  inbox: Inbox,
  info: Info,
  italic: Italic,
  laptop: Laptop,
  layers: Layers,
  grid: LayoutGrid,
  link: Link2,
  list: List,
  filter: ListFilter,
  lock: Lock,
  "message-square": MessageSquare,
  mic: Mic,
  minus: Minus,
  monitor: Monitor,
  moon: Moon,
  "panel-left": PanelLeft,
  "panel-right": PanelRight,
  paperclip: Paperclip,
  pencil: Pencil,
  pin: Pin,
  plus: Plus,
  "refresh-cw": RefreshCw,
  repeat: Repeat,
  "rotate-ccw": RotateCcw,
  search: Search,
  send: Send,
  settings: Settings,
  share: Share2,
  shield: Shield,
  "shield-check": ShieldCheck,
  "shield-off": ShieldOff,
  sliders: SlidersHorizontal,
  smartphone: Smartphone,
  square: Square,
  star: Star,
  sun: Sun,
  "table-2": Table2,
  tablet: Tablet,
  tag: Tag,
  "trash-2": Trash2,
  "alert-triangle": TriangleAlert,
  underline: Underline,
  unlock: Unlock,
  upload: Upload,
  "wifi-off": WifiOff,
  x: X,
} as const satisfies Record<string, LucideIcon>;

// High-frequency active navigation & pinned/favorite solid-contour set (iconography.md §4.2)
const SOLID_FILL_ICONS = new Set<IconName>([
  "archive",
  "bell",
  "bookmark",
  "flag",
  "folder",
  "grid",
  "heart",
  "home",
  "layers",
  "message-square",
  "moon",
  "pin",
  "shield",
  "square",
  "star",
  "sun",
  "tag",
]);

export type IconName = keyof typeof LUCIDE_ICON_MAP;
export type IconWeight = "outline" | "solid";

export interface IconPrimitiveProps extends Omit<SVGProps<SVGSVGElement>, "width" | "height" | "strokeWidth"> {
  ref?: Ref<SVGSVGElement>;
  name: IconName;
  size?: IconSizeToken;
  weight?: IconWeight;
  /** Accessible label for standalone meaningful icons; omit for decorative icons beside text. */
  label?: string;
}

export const ICON_NAMES = Object.keys(LUCIDE_ICON_MAP) as readonly IconName[];

export function IconPrimitive({
  ref,
  name,
  size = "sm",
  weight = "outline",
  label,
  className,
  ...rest
}: IconPrimitiveProps) {
  const Component = LUCIDE_ICON_MAP[name];
  const metric = ICON_OPTICAL_SPEC[size];
  const isSolid = weight === "solid" && SOLID_FILL_ICONS.has(name);
  const a11yProps = label
    ? { role: "img" as const, "aria-label": label }
    : { "aria-hidden": true as const };

  return (
    <Component
      ref={ref}
      width={metric.px}
      height={metric.px}
      strokeWidth={metric.viewBoxStrokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill={isSolid ? "currentColor" : "none"}
      focusable="false"
      data-icon-name={name}
      data-icon-size={size}
      data-optical-stroke={metric.targetStrokePx}
      className={cx("silan-icon", className)}
      {...a11yProps}
      {...rest}
    />
  );
}
