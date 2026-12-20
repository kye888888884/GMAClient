import type { ComponentType, CSSProperties } from "react";
import {
  AlarmClock,
  Bomb,
  Broom,
  Crosshair,
  Footprints,
  Keyboard,
  Lightbulb,
  MousePointer2,
  Paintbrush,
  Puzzle
} from "lucide-react";

type IconProps = { size?: number; strokeWidth?: number; className?: string; style?: CSSProperties };

const eventIconMap: Record<number, {
  Icon: ComponentType<IconProps>;
  color: string;
  label: string;
}> = {
  0: { Icon: Lightbulb, color: "#75D69C", label: "Create" },
  1: { Icon: Bomb, color: "#F28B82", label: "Destroy" },
  2: { Icon: AlarmClock, color: "#EBCB6A", label: "Alarm" },
  3: { Icon: Footprints, color: "#75B7E8", label: "Step" },
  4: { Icon: Crosshair, color: "#F2A36B", label: "Collision" },
  5: { Icon: Keyboard, color: "#B89AF0", label: "Key Down" },
  6: { Icon: MousePointer2, color: "#63CFC1", label: "Mouse" },
  7: { Icon: Puzzle, color: "#AEB9C7", label: "Other" },
  8: { Icon: Paintbrush, color: "#E58CC7", label: "Draw" },
  9: { Icon: Keyboard, color: "#B89AF0", label: "Key Press" },
  10: { Icon: Keyboard, color: "#B89AF0", label: "Key Release" },
  12: { Icon: Broom, color: "#72D6C3", label: "Clean Up" }
};

export function getGmObjectEventMeta(eventType: number) {
  return eventIconMap[eventType] || eventIconMap[7];
}

export default function GmObjectEventIcon({
  eventType,
  size = 16,
  className = "",
  title
}: {
  eventType: number;
  size?: number;
  className?: string;
  title?: string;
}) {
  const meta = getGmObjectEventMeta(eventType);
  const Icon = meta.Icon;
  return (
    <span
      className={`inline-grid shrink-0 place-items-center ${className}`}
      style={{ color: meta.color, width: size, height: size }}
      title={title || meta.label}
    >
      <Icon size={size} strokeWidth={1.8} aria-hidden="true" />
    </span>
  );
}
