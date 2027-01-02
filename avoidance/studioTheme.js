import { useSyncExternalStore } from "react";
import { createThemeSettings, darkTokens } from "../src/utils/colorThemes";

export const studioThemes = createThemeSettings("gm.avoidance.colorTheme.v1", darkTokens);

// Redraw both waveform canvases on preview or cancel, even while paused.
export function useWaveformColors() {
  return useSyncExternalStore(studioThemes.subscribe, studioThemes.tokens);
}
