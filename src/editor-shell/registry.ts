import type { ResourceEditorDescriptor, ResourceType } from "./types";

// These plural IDs are also the resource directories used by the explorer.
export const gmaTabs: Record<ResourceType, string> = {
  sprite: "sprites", shader: "shaders", script: "scripts", object: "objects",
  timeline: "timelines", animcurve: "animcurves", particle: "particles", font: "fonts",
  path: "paths", sound: "sounds", room: "rooms", tileset: "tilesets",
  sequence: "sequences", extension: "extensions"
};

function descriptor(type: ResourceType, label: string,
  options: Partial<ResourceEditorDescriptor> = {}): ResourceEditorDescriptor {
  return {
    type, label, presentation: "floating",
    defaultSize: { width: 1060, height: 700 }, minSize: { width: 680, height: 440 },
    buildGmaUrl: ref => {
      const query = new URLSearchParams({ tab: gmaTabs[type], open: ref.name });
      if (ref.subTarget != null) query.set("subTarget", ref.subTarget);
      return "/?" + query;
    },
    ...options
  };
}

// The main workspace already owns its embedded room document. Studio has no
// embedded Rooms tab, so use its floating host for both the tree and Ctrl+P.
const studio = typeof location !== "undefined" && location.pathname.startsWith("/avoidance");
export const registry: Record<ResourceType, ResourceEditorDescriptor> = {
  sprite: descriptor("sprite", "스프라이트", {
    loadPane: () => import("./SpriteEditorPane"),
    defaultSize: { width: 1320, height: 760 }, minSize: { width: 960, height: 620 }
  }),
  shader: descriptor("shader", "셰이더", {
    usesWebGL: true, defaultSize: { width: 1260, height: 800 }, minSize: { width: 900, height: 580 },
    loadPane: () => import("./ShaderEditorPane")
  }),
  script: descriptor("script", "스크립트", { loadPane: () => import("./ScriptEditorPane") }),
  object: descriptor("object", "오브젝트", {
    loadPane: () => import("./ObjectEditorPane"), defaultSize: { width: 1240, height: 780 }
  }),
  timeline: descriptor("timeline", "타임라인", {
    loadPane: () => import("./TimelineEditorPane"), defaultSize: { width: 1160, height: 720 }
  }),
  animcurve: descriptor("animcurve", "애니메이션 커브", { loadPane: () => import("./AnimCurveEditorPane") }),
  particle: descriptor("particle", "파티클", {
    usesWebGL: true, loadPane: () => import("./ParticleEditorPane"),
    defaultSize: { width: 1230, height: 760 }
  }),
  font: descriptor("font", "폰트", { loadPane: () => import("./FontEditorPane") }),
  path: descriptor("path", "패스", { loadPane: () => import("./PathEditorPane") }),
  sound: descriptor("sound", "사운드", { loadPane: () => import("./SoundEditorPane") }),
  room: descriptor("room", "룸", studio ? {
    loadPane: () => import("./RoomEditorPane"),
    defaultSize: { width: 1360, height: 800 }, minSize: { width: 980, height: 600 }
  } : { presentation: "gma-only" }),
  tileset: descriptor("tileset", "타일셋", { presentation: "gma-only" }),
  sequence: descriptor("sequence", "시퀀스", { presentation: "gma-only" }),
  extension: descriptor("extension", "익스텐션", { presentation: "gma-only" })
};

export function parseGmaLink(url: URL) {
  const name = url.searchParams.get("open");
  const type = (Object.keys(gmaTabs) as ResourceType[]).find(key => gmaTabs[key] === url.searchParams.get("tab"));
  const subTarget = url.searchParams.get("subTarget");
  return type && name ? { type, name, ...(subTarget && { subTarget }) } : null;
}
