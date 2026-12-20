import {
  applyBlur, applyBrightnessContrast, applyColorize, applyDropShadow, applyGlow, applyGrayscale, applyHsl, applyInvert,
  applyOutline, applyReplaceColor, applySharpenOrDespeckle
} from "./spriteFx";

export const spriteFxGroups = [
  { label: "색상 보정", effects: [
    { id: "hsl", label: "색조 / 채도 / 명도", shortcut: "Ctrl+U", transform: applyHsl,
      initial: { hue: 0, saturation: 0, lightness: 0 } },
    { id: "brightness", label: "밝기 / 대비", transform: applyBrightnessContrast,
      initial: { brightness: 0, contrast: 0 } },
    { id: "tint", label: "색상화 (Tint)", transform: applyColorize,
      initial: { amount: 50, preserveLuminance: false } },
    { id: "replace", label: "색상 교체", shortcut: "Shift+R", transform: applyReplaceColor,
      initial: { tolerance: 0 } },
    { id: "invert", label: "색상 반전", transform: applyInvert, initial: {} },
    { id: "grayscale", label: "흑백화", transform: applyGrayscale, initial: {} }
  ] },
  { label: "필터 & FX", effects: [
    { id: "outline", label: "외곽선", shortcut: "Shift+O", transform: applyOutline,
      initial: { connectivity: "4", position: "outside" } },
    { id: "blur", label: "블러", transform: applyBlur,
      initial: { radius: 1, mode: "gaussian", lockAlpha: false } },
    { id: "sharpen", label: "샤픈 / 점 노이즈 제거", transform: applySharpenOrDespeckle,
      initial: { mode: "sharpen", strength: 50 } },
    { id: "shadow", label: "드롭 섀도우", transform: applyDropShadow,
      initial: { offsetX: 1, offsetY: 2, color: "#000000", opacity: 50, blur: 0 } },
    { id: "glow", label: "발광 (RGBA)", transform: applyGlow,
      initial: { color: "#FFFF80", alpha: 180, radius: 4, intensity: 120, mode: "outer" } }
  ] }
];

export const spriteEffects = new Map(spriteFxGroups.flatMap(({ effects }) => effects.map((effect) => [effect.id, effect])));

export function createFxSession(id, frame, layerId, selectionMask, foreground, background, tiled) {
  const effect = spriteEffects.get(id);
  const options = { ...effect.initial };
  if (id === "outline" || id === "tint") options.color = foreground;
  if (id === "outline") options.tiled = tiled;
  if (id === "replace") {
    options.fromColor = foreground;
    options.toColor = background;
  }
  return {
    id, frameId: frame.frameId, layerId, options, frameScope: "current", layerScope: "current", preview: true,
    selection: selectionMask ? { mask: selectionMask, width: frame.width, height: frame.height } : null
  };
}

export function getFxSourceFrame(frame, session) {
  const edit = session.floatingEdit;
  if (!edit || edit.frameId !== frame.frameId) return frame;
  return { ...frame, layers: frame.layers.map((layer) =>
    layer.id === edit.layerId ? { ...layer, imageData: edit.imageData } : layer) };
}

export function buildFxPatches(frames, session) {
  const patches = [];
  const { selection, frameScope, layerScope, frameId, layerId, options } = session;
  const { transform } = spriteEffects.get(session.id);
  for (const frame of frames) {
    if (frameScope === "current" && frame.frameId !== frameId) continue;
    const { width, height } = frame;
    for (const layer of frame.layers) {
      if (layerScope === "current" && layer.id !== layerId) continue;
      const before = layer.imageData;
      const result = transform(before.data, width, height, options);
      let changed = false;
      for (let i = 0; i < result.length; i += 4) {
        if (selection) {
          const x = i / 4 % width;
          const y = Math.floor(i / 4 / width);
          if (x >= selection.width || y >= selection.height || !selection.mask[y * selection.width + x]) {
            result[i] = before.data[i];
            result[i + 1] = before.data[i + 1];
            result[i + 2] = before.data[i + 2];
            result[i + 3] = before.data[i + 3];
            continue;
          }
        }
        if (!changed && (result[i] !== before.data[i] || result[i + 1] !== before.data[i + 1]
          || result[i + 2] !== before.data[i + 2] || result[i + 3] !== before.data[i + 3])) changed = true;
      }
      if (changed) patches.push({ frameId: frame.frameId, layerId: layer.id, before, after: new ImageData(result, width, height) });
    }
  }
  return patches;
}
