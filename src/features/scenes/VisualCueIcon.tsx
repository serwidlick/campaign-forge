import {
  Bell,
  CircleDot,
  CloudFog,
  CloudRain,
  CloudLightning,
  Image,
  MapPin,
  Sparkles,
  Type,
  UserRound,
  Waves,
  type LucideIcon,
} from "lucide-react";
import type { VisualKind } from "./visual-presets";
import type { VisualCue } from "@/lib/types";

const visualCueIcons = {
  title: Type,
  edge: Bell,
  focus: CircleDot,
  image: Image,
  portrait: UserRound,
  highlight: MapPin,
  rain: CloudRain,
  mist: CloudFog,
  thunder: CloudLightning,
  waves: Waves,
  atmosphere: Sparkles,
} satisfies Record<VisualKind, LucideIcon>;

export function VisualCueIcon({
  cue,
  size = 16,
}: {
  cue: Pick<VisualCue, "kind" | "color">;
  size?: number;
}) {
  const Icon = Object.hasOwn(visualCueIcons, cue.kind)
    ? visualCueIcons[cue.kind]
    : Sparkles;
  return (
    <Icon aria-hidden size={size} color={cue.color} className="shrink-0" />
  );
}
