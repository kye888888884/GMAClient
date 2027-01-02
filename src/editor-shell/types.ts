import type { ComponentType } from "react";

export type ResourceType = "sprite" | "shader" | "script" | "object" | "timeline" | "animcurve"
  | "particle" | "font" | "path" | "sound" | "room" | "tileset" | "sequence" | "extension";

export type ResourceRef = { type: ResourceType; name: string; subTarget?: string };
export type Size = { width: number; height: number };
export type Bounds = Size & { x: number; y: number };
export type EditorStatus = { saving?: boolean; error?: string | null };
export type EditorHandle = { save: (mode?: "manual") => Promise<boolean>; reload?: () => Promise<void> };

export interface EditorPaneProps {
  resourceName: string;
  subTarget?: string;
  hostMode: "embedded" | "floating";
  isActive: boolean;
  isFocused: boolean;
  workspaceId?: string | null;
  onDirtyChange: (dirty: boolean) => void;
  onStatusChange?: (status: EditorStatus) => void;
  onRegisterHandle?: (handle: EditorHandle | null) => void;
  targetRequest?: object;
  onSubTargetChange?: (target?: string) => void;
  onRequestOpenResource?: (ref: ResourceRef) => void;
}

export interface ResourceEditorDescriptor {
  type: ResourceType;
  label: string;
  presentation: "floating" | "gma-only";
  defaultSize: Size;
  minSize: Size;
  usesWebGL?: boolean;
  loadPane?: () => Promise<{ default: ComponentType<EditorPaneProps> }>;
  buildGmaUrl?: (ref: ResourceRef) => string;
}

export function tabKey({ type, name, subTarget }: ResourceRef) {
  // A frame, emitter, event or moment belongs to its resource's single document.
  if (type === "object" || type === "timeline" || type === "sprite" || type === "particle" || type === "room") return type + ":" + name;
  return [type, name, ...(subTarget ? [subTarget] : [])].join(":");
}
