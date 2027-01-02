import { usePaneSave } from "../editor-shell/usePane";
import { resourceItems } from "../utils/resourceItems";
import { DeferredInput } from "./DeferredInput";
import { watchCanvasContext } from "../utils/canvasContext";
import { useTabEffect } from "../utils/tabActivity";
import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Pause, Play, RotateCcw, WandSparkles, X } from "lucide-react";
import OpenFloatingButton from "../editor-shell/OpenFloatingButton";
import CodeSaveControl from "./CodeSaveControl";
import { GmShaderPreviewEngine, shaderSaveIssue } from "../utils/gmShaderPreview";
import {
  openFloatingCodeWindow,
  publishFloatingCodeSaved,
  setFloatingCodeDrag,
  subscribeFloatingCodeSaved
} from "./floatingCode/floatingCodeStore";
import {
  DEFAULT_SHADER_3D_CAMERA,
  DEFAULT_SHADER_3D_LIGHT,
  GmShaderPreview3DEngine,
  defaultShaderUniformValue,
  detectShader3DSettings,
  shaderUniformRange
} from "../utils/gmShaderPreview3d";
import { convertShadertoyToGm } from "../utils/shadertoyToGm";
import { GmGlslEditor } from "./GmGlslEditor";
import CodeTextarea from "./CodeTextarea";
import GmShaderAiPanel from "./GmShaderAiPanel";
import PanelResizeHandle from "./PanelResizeHandle";
import ResourceTreePicker from "./ResourceTreePicker";
import { useCodeEditorSettings } from "../utils/codeEditorSettings";
import { useAutoSaveResource } from "../utils/useAutoSaveResource";

const VSH_PASSTHROUGH = `attribute vec3 in_Position;
attribute vec4 in_Colour;
attribute vec2 in_TextureCoord;

varying vec2 v_vTexcoord;
varying vec4 v_vColour;

void main()
{
    gl_Position = gm_Matrices[MATRIX_WORLD_VIEW_PROJECTION] * vec4(in_Position, 1.0);
    v_vColour = in_Colour;
    v_vTexcoord = in_TextureCoord;
}
`;

const PRESETS = {
  passthrough: {
    label: "기본 패스스루",
    vsh: VSH_PASSTHROUGH,
    fsh: `varying vec2 v_vTexcoord;
varying vec4 v_vColour;

void main()
{
    gl_FragColor = v_vColour * texture2D(gm_BaseTexture, v_vTexcoord);
}
`
  },
  flash: {
    label: "피격 플래시 (u_flash, u_color)",
    vsh: VSH_PASSTHROUGH,
    fsh: `varying vec2 v_vTexcoord;
varying vec4 v_vColour;

uniform float u_flash;
uniform vec4 u_color;

void main()
{
    vec4 base = v_vColour * texture2D(gm_BaseTexture, v_vTexcoord);
    gl_FragColor = mix(base, u_color * base.a, clamp(u_flash, 0.0, 1.0));
}
`
  },
  outline: {
    label: "1px 외곽선 (u_texel, u_outlineColor)",
    vsh: VSH_PASSTHROUGH,
    fsh: `varying vec2 v_vTexcoord;
varying vec4 v_vColour;

uniform vec2 u_texel;
uniform vec4 u_outlineColor;

void main()
{
    vec4 base = v_vColour * texture2D(gm_BaseTexture, v_vTexcoord);
    float a = base.a;
    a = max(a, texture2D(gm_BaseTexture, v_vTexcoord + vec2(u_texel.x, 0.0)).a);
    a = max(a, texture2D(gm_BaseTexture, v_vTexcoord - vec2(u_texel.x, 0.0)).a);
    a = max(a, texture2D(gm_BaseTexture, v_vTexcoord + vec2(0.0, u_texel.y)).a);
    a = max(a, texture2D(gm_BaseTexture, v_vTexcoord - vec2(0.0, u_texel.y)).a);
    float edge = clamp(a - base.a, 0.0, 1.0);
    gl_FragColor = mix(base, u_outlineColor * edge, edge);
}
`
  },
  wave: {
    label: "물결 왜곡 (u_time, u_amp, u_freq)",
    vsh: VSH_PASSTHROUGH,
    fsh: `varying vec2 v_vTexcoord;
varying vec4 v_vColour;

uniform float u_time;
uniform float u_amp;
uniform float u_freq;

void main()
{
    vec2 uv = v_vTexcoord;
    uv.x += sin((uv.y * u_freq + u_time) * 6.283185) * u_amp;
    gl_FragColor = v_vColour * texture2D(gm_BaseTexture, uv);
}
`
  },
  glitch: {
    label: "색수차/글리치 (u_time, u_intensity)",
    vsh: VSH_PASSTHROUGH,
    fsh: `varying vec2 v_vTexcoord;
varying vec4 v_vColour;

uniform float u_time;
uniform float u_intensity;

void main()
{
    vec2 uv = v_vTexcoord;
    float band = step(0.72, fract(uv.y * 18.0 + u_time * 0.8));
    uv.x += (band * 0.018 - 0.009) * u_intensity;
    vec4 base = texture2D(gm_BaseTexture, uv);
    float r = texture2D(gm_BaseTexture, uv + vec2(0.012 * u_intensity, 0.0)).r;
    float b = texture2D(gm_BaseTexture, uv - vec2(0.012 * u_intensity, 0.0)).b;
    gl_FragColor = v_vColour * vec4(r, base.g, b, base.a);
}
`
  },
  tint: {
    label: "흑백/색상화 (u_amount, u_tint)",
    vsh: VSH_PASSTHROUGH,
    fsh: `varying vec2 v_vTexcoord;
varying vec4 v_vColour;

uniform float u_amount;
uniform vec4 u_tint;

void main()
{
    vec4 base = v_vColour * texture2D(gm_BaseTexture, v_vTexcoord);
    float gray = dot(base.rgb, vec3(0.299, 0.587, 0.114));
    vec3 tinted = mix(vec3(gray), u_tint.rgb * gray, u_tint.a);
    gl_FragColor = vec4(mix(base.rgb, tinted, clamp(u_amount, 0.0, 1.0)), base.a);
}
`
  }
};

function defaultUniformValue(type) {
  if (type === "float") return 0;
  if (type === "int") return 0;
  if (type === "vec2") return [0, 0];
  if (type === "vec3") return [0, 0, 0];
  return [1, 1, 1, 1];
}

function isColorUniform(uniform) {
  return (uniform.type === "vec3" || uniform.type === "vec4") &&
    /(col|color|tint|glow)/i.test(uniform.name);
}

function arrayNumber(value, index, fallback = 0) {
  return Array.isArray(value) ? Number(value[index] ?? fallback) : fallback;
}

function rgbaToHex(value) {
  const toByte = (entry) => Math.round(Math.max(0, Math.min(1, entry)) * 255).toString(16).padStart(2, "0");
  return `#${toByte(arrayNumber(value, 0))}${toByte(arrayNumber(value, 1))}${toByte(arrayNumber(value, 2))}`;
}

function hexToRgb(hex) {
  const normalized = /^#[0-9a-f]{6}$/i.test(hex) ? hex.slice(1) : "ffffff";
  return [
    Number.parseInt(normalized.slice(0, 2), 16) / 255,
    Number.parseInt(normalized.slice(2, 4), 16) / 255,
    Number.parseInt(normalized.slice(4, 6), 16) / 255
  ];
}

const BUILTIN_TEXTURES = [
  { id: "built-in", label: "기본 테스트 카드" },
  { id: "built-in:uv-checker", label: "UV 체커보드 (왜곡·타일)" },
  { id: "built-in:noise", label: "심리스 노이즈 (디졸브·안개)" },
  { id: "built-in:radial", label: "방사형 RGB 링 (블룸·색수차)" }
];

function isBuiltInTexture(choice) {
  return typeof choice === "string" && choice.startsWith("built-in");
}

function createBuiltInCanvas(kind = "built-in") {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext("2d");
  if (!context) return canvas;

  if (kind === "built-in:uv-checker") {
    const cell = 32;
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const dark = (x + y) % 2 === 0;
        const r = Math.round((x / 7) * 200) + (dark ? 20 : 55);
        const g = Math.round(((7 - y) / 7) * 200) + (dark ? 20 : 55);
        const b = dark ? 48 : 210;
        context.fillStyle = `rgb(${Math.min(255, r)}, ${Math.min(255, g)}, ${b})`;
        context.fillRect(x * cell, y * cell, cell, cell);
      }
    }
    context.strokeStyle = "rgba(255,255,255,0.65)";
    context.lineWidth = 2;
    context.strokeRect(1, 1, 254, 254);
    context.fillStyle = "rgba(0,0,0,0.55)";
    context.font = "bold 16px monospace";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText("UV (0..1)", 128, 128);
    return canvas;
  }

  if (kind === "built-in:noise") {
    const image = context.createImageData(256, 256);
    const data = image.data;
    const hash = (ix, iy, p) => {
      const x = ((ix % p) + p) % p;
      const y = ((iy % p) + p) % p;
      const n = Math.sin(x * 127.1 + y * 311.7 + p * 19.19) * 43758.5453123;
      return n - Math.floor(n);
    };
    const valueNoise = (u, v, period) => {
      const x = u * period;
      const y = v * period;
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      const sx = fx * fx * (3 - 2 * fx);
      const sy = fy * fy * (3 - 2 * fy);
      const a = hash(ix, iy, period);
      const b = hash(ix + 1, iy, period);
      const c = hash(ix, iy + 1, period);
      const d = hash(ix + 1, iy + 1, period);
      return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
    };
    for (let y = 0; y < 256; y += 1) {
      for (let x = 0; x < 256; x += 1) {
        const u = x / 256;
        const v = y / 256;
        const n = valueNoise(u, v, 4) * 0.5 + valueNoise(u, v, 8) * 0.28 +
          valueNoise(u, v, 16) * 0.14 + valueNoise(u, v, 32) * 0.08;
        const byte = Math.max(0, Math.min(255, Math.round(n * 255)));
        const idx = (y * 256 + x) * 4;
        data[idx] = byte;
        data[idx + 1] = byte;
        data[idx + 2] = byte;
        data[idx + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    return canvas;
  }

  if (kind === "built-in:radial") {
    context.fillStyle = "#10141E";
    context.fillRect(0, 0, 256, 256);
    const glow = context.createRadialGradient(128, 128, 8, 128, 128, 120);
    glow.addColorStop(0, "#FFFFFF");
    glow.addColorStop(0.25, "#FFE066");
    glow.addColorStop(0.55, "#FF5D8F");
    glow.addColorStop(0.82, "#4CC9F0");
    glow.addColorStop(1, "rgba(16,20,30,0)");
    context.fillStyle = glow;
    context.beginPath();
    context.arc(128, 128, 120, 0, Math.PI * 2);
    context.fill();
    for (const [radius, color] of [[36, "#FFFFFF"], [68, "#4CC9F0"], [98, "#FF5D8F"]]) {
      context.strokeStyle = color;
      context.lineWidth = 4;
      context.beginPath();
      context.arc(128, 128, radius, 0, Math.PI * 2);
      context.stroke();
    }
    return canvas;
  }

  const gradient = context.createLinearGradient(0, 0, 256, 256);
  gradient.addColorStop(0, "#182033");
  gradient.addColorStop(0.35, "#43A7A0");
  gradient.addColorStop(0.7, "#F2C14E");
  gradient.addColorStop(1, "#C65B87");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 256, 256);
  context.fillStyle = "rgba(255,255,255,.9)";
  context.fillRect(28, 28, 200, 200);
  context.fillStyle = "#23252B";
  context.fillRect(48, 48, 160, 160);
  context.fillStyle = "#E86A92";
  context.beginPath();
  context.arc(128, 128, 58, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "#78D4FF";
  context.fillRect(112, 112, 32, 32);
  return canvas;
}

const ASPECT_STORAGE_KEY = "gm_shader_preview_aspect";
const PREVIEW_MODE_STORAGE_KEY = "gm_shader_preview_mode";
const SETTINGS_WIDTH_STORAGE_KEY = "gm_shader_settings_panel_width";
const PREVIEW_SPLIT_STORAGE_KEY = "gm_shader_preview_split_pct";
const DEFAULT_SETTINGS_PANEL_WIDTH = 248;
const DEFAULT_PREVIEW_SPLIT_PCT = 54;

function readSettingsPanelWidth() {
  try {
    const saved = Number(localStorage.getItem(SETTINGS_WIDTH_STORAGE_KEY));
    return Number.isFinite(saved) ? Math.min(440, Math.max(190, Math.round(saved))) : DEFAULT_SETTINGS_PANEL_WIDTH;
  } catch {
    return DEFAULT_SETTINGS_PANEL_WIDTH;
  }
}

function readPreviewSplitPct() {
  try {
    const saved = Number(localStorage.getItem(PREVIEW_SPLIT_STORAGE_KEY));
    return Number.isFinite(saved) ? Math.min(78, Math.max(22, saved)) : DEFAULT_PREVIEW_SPLIT_PCT;
  } catch {
    return DEFAULT_PREVIEW_SPLIT_PCT;
  }
}

function readPreviewMode() {
  try {
    return localStorage.getItem(PREVIEW_MODE_STORAGE_KEY) === "3d" ? "3d" : "2d";
  } catch {
    return "2d";
  }
}

function readPreviewAspectSettings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ASPECT_STORAGE_KEY) || "null");
    if (parsed && typeof parsed === "object") {
      return {
        preset: typeof parsed.preset === "string" ? parsed.preset : "800:608",
        customW: Number.isFinite(Number(parsed.customW)) ? Math.min(4096, Math.max(16, Number(parsed.customW))) : 800,
        customH: Number.isFinite(Number(parsed.customH)) ? Math.min(4096, Math.max(16, Number(parsed.customH))) : 608
      };
    }
  } catch {}
  return { preset: "800:608", customW: 800, customH: 608 };
}

function clampPreviewDimension(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(4096, Math.max(16, Math.round(number))) : fallback;
}

export default function ShaderStudioTab({
  pane,
  loadError,
  pendingRef,
  selected,
  detail,
  active = true,
  onSaved,
  showNotice,
  aiPanelOpen,
  onAiPanelOpenChange,
  aiPanelWidth,
  onAiPanelWidthChange
}) {
  const [canvasEl, setCanvasEl] = useState(null);
  const engineRef = useRef(null);
  const renderAnimationRef = useRef(0);
  const requestPreview = useRef(/** @type {((force?: boolean) => void) | null} */ (null));
  const [engineReady, setEngineReady] = useState(false);
  const [vsh, setVsh] = useState("");
  const [fsh, setFsh] = useState("");
  const [originalVsh, setOriginalVsh] = useState("");
  const [originalFsh, setOriginalFsh] = useState("");
  const [activeCodeTab, setActiveCodeTab] = useState(pane.subTarget === "vsh" ? "vsh" : "fsh");
  useEffect(() => { pane.onSubTargetChange?.(activeCodeTab); }, [activeCodeTab, pane.onSubTargetChange]);
  const [inlineSuggestState, setInlineSuggestState] = useState(null);
  const [compileError, setCompileError] = useState(null);
  const lastCompile = useRef(null);
  const [uniformSpecs, setUniformSpecs] = useState([]);
  const [uniformValues, setUniformValues] = useState({});
  const uniformValuesRef = useRef({});
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState("nearest");
  const [background, setBackground] = useState("checker");
  const [previewMode, setPreviewMode] = useState(readPreviewMode);
  const [passMode3D, setPassMode3D] = useState("auto");
  const [baseBuffer3D, setBaseBuffer3D] = useState("auto");
  const [composite3D, setComposite3D] = useState("auto");
  const [camera3D, setCamera3D] = useState(DEFAULT_SHADER_3D_CAMERA);
  const [light3D, setLight3D] = useState(DEFAULT_SHADER_3D_LIGHT);
  const camera3DRef = useRef(DEFAULT_SHADER_3D_CAMERA);
  const light3DRef = useRef(DEFAULT_SHADER_3D_LIGHT);
  const options3DRef = useRef({ passMode: "auto", baseBuffer: "auto", composite: "auto" });
  const orbitDragRef = useRef(null);
  const bodyLayoutRef = useRef(null);
  const leftColumnRef = useRef(null);
  const splitDragRef = useRef(null);
  const [splitDragging, setSplitDragging] = useState(false);
  const [settingsPanelWidth, setSettingsPanelWidth] = useState(readSettingsPanelWidth);
  const [previewSplitPct, setPreviewSplitPct] = useState(readPreviewSplitPct);

  const changeSettingsPanelWidth = (nextWidth) => {
    const clamped = Math.min(440, Math.max(190, Math.round(nextWidth)));
    setSettingsPanelWidth(clamped);
    try { localStorage.setItem(SETTINGS_WIDTH_STORAGE_KEY, String(clamped)); } catch {}
  };

  const changePreviewSplitPct = (nextPct) => {
    const clamped = Math.min(78, Math.max(22, Math.round(nextPct * 10) / 10));
    setPreviewSplitPct(clamped);
    try { localStorage.setItem(PREVIEW_SPLIT_STORAGE_KEY, String(clamped)); } catch {}
  };

  const startSplitDrag = (event) => {
    if (event.button !== 0 || !leftColumnRef.current) return;
    event.preventDefault();
    const containerHeight = Math.max(1, leftColumnRef.current.clientHeight);
    splitDragRef.current = { startY: event.clientY, startPct: previewSplitPct, containerHeight };
    const prevSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "row-resize";
    setSplitDragging(true);
    const onMove = (nativeEvent) => {
      const drag = splitDragRef.current;
      if (!drag) return;
      const deltaPct = ((nativeEvent.clientY - drag.startY) / drag.containerHeight) * 100;
      changePreviewSplitPct(drag.startPct + deltaPct);
    };
    const onFinish = () => {
      if (!splitDragRef.current) return;
      splitDragRef.current = null;
      setSplitDragging(false);
      document.body.style.userSelect = prevSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onFinish);
      window.removeEventListener("pointercancel", onFinish);
      window.removeEventListener("blur", onFinish);
      window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onFinish);
    window.addEventListener("pointercancel", onFinish);
    window.addEventListener("blur", onFinish);
  };
  const [timePlaying, setTimePlaying] = useState(true);
  const elapsedRef = useRef(0);
  const [elapsedText, setElapsedText] = useState("0.00");
  const [spriteItems, setSpriteItems] = useState([]);
  const [spriteFolders, setSpriteFolders] = useState([]);
  const [builtInChoice, setBuiltInChoice] = useState("built-in");
  const [textureChoice, setTextureChoice] = useState("built-in");
  const [spriteDetail, setSpriteDetail] = useState(null);
  const [frameIndex, setFrameIndex] = useState(0);
  const [spritePlaying, setSpritePlaying] = useState(true);
  const [preset, setPreset] = useState("");
  const [aspectPreset, setAspectPreset] = useState(() => readPreviewAspectSettings().preset);
  const [customPreviewWidth, setCustomPreviewWidth] = useState(() => readPreviewAspectSettings().customW);
  const [customPreviewHeight, setCustomPreviewHeight] = useState(() => readPreviewAspectSettings().customH);
  const [previewStageEl, setPreviewStageEl] = useState(null);
  const [previewDisplaySize, setPreviewDisplaySize] = useState({ width: 0, height: 0 });
  const [previewRenderResolution, setPreviewRenderResolution] = useState({ width: 800, height: 608 });
  const [convertOpen, setConvertOpen] = useState(false);
  const [shadertoySource, setShadertoySource] = useState(`void mainImage(out vec4 fragColor, in vec2 fragCoord)
{
    vec2 uv = fragCoord / iResolution.xy;
    vec3 col = 0.5 + 0.5 * cos(iTime + uv.xyx + vec3(0.0, 2.0, 4.0));
    fragColor = vec4(col, 1.0);
}`);
  const [flipY, setFlipY] = useState(true);
  const [multiplyVertexColor, setMultiplyVertexColor] = useState(true);
  const [forceOpaqueAlpha, setForceOpaqueAlpha] = useState(false);
  const [converted, setConverted] = useState(() => convertShadertoyToGm(shadertoySource, {
    flipY: true,
    multiplyVertexColor: true,
    forceOpaqueAlpha: false
  }));
  const mouseClickRef = useRef([0, 0]);
  const codeEditorRef = useRef(null);
  const studioLayoutRef = useRef(null);
  const codeEditorSettings = useCodeEditorSettings();

  const shaderName = selected?.name || detail?.name || "";
  const shaderNameRef = useRef(shaderName);
  shaderNameRef.current = shaderName;
  const rawShaderType = detail?.shaderType;
  const normalizedShaderType = rawShaderType == null ? null : Number(rawShaderType);
  const isGlslEs = normalizedShaderType == null || normalizedShaderType === 1;
  const isNonGlsl = normalizedShaderType != null && normalizedShaderType !== 1;
  const dirty = vsh !== originalVsh || fsh !== originalFsh;
  if (pendingRef) pendingRef.current = dirty || saving;
  const targetResolution = useMemo(() => {
    if (aspectPreset === "free") return null;
    if (aspectPreset === "800:608") return { width: 800, height: 608 };
    if (aspectPreset === "sprite") {
      if (!isBuiltInTexture(textureChoice) && spriteDetail?.width && spriteDetail?.height) {
        return { width: Math.max(16, Math.round(spriteDetail.width)), height: Math.max(16, Math.round(spriteDetail.height)) };
      }
      return { width: 512, height: 512 };
    }
    if (aspectPreset === "1:1") return { width: 512, height: 512 };
    if (aspectPreset === "16:9") return { width: 1280, height: 720 };
    if (aspectPreset === "4:3") return { width: 640, height: 480 };
    if (aspectPreset === "9:16") return { width: 360, height: 640 };
    if (aspectPreset === "custom") return {
      width: clampPreviewDimension(customPreviewWidth, 800),
      height: clampPreviewDimension(customPreviewHeight, 608)
    };
    return { width: 800, height: 608 };
  }, [aspectPreset, customPreviewWidth, customPreviewHeight, spriteDetail, textureChoice]);

  useEffect(() => {
    uniformValuesRef.current = uniformValues;
    requestPreview.current?.();
  }, [uniformValues]);

  useEffect(() => {
    if (!detail) return;
    setVsh(detail.vsh || "");
    setFsh(detail.fsh || "");
    setOriginalVsh(detail.vsh || "");
    setOriginalFsh(detail.fsh || "");
    setCompileError(null);
  }, [detail]);

  useEffect(() => {
    if (/\biChannel0\b/.test(shadertoySource)) setFlipY(false);
    else setFlipY(true);
  }, [shadertoySource]);

  useEffect(() => {
    setConverted(convertShadertoyToGm(shadertoySource, {
      flipY,
      multiplyVertexColor,
      forceOpaqueAlpha
    }));
  }, [shadertoySource, flipY, multiplyVertexColor, forceOpaqueAlpha]);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/local/sprites?limit=500", { cache: "no-store", signal: controller.signal })
      .then((response) => response.json())
      .then(data => {
        if (!controller.signal.aborted) {
          setSpriteItems(resourceItems(data.items));
          setSpriteFolders(Array.isArray(data.folders) ? data.folders : Array.isArray(data.virtualFolders) ? data.virtualFolders : []);
        }
      })
      .catch(() => { if (!controller.signal.aborted) { setSpriteItems([]); setSpriteFolders([]); } });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    try { localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, previewMode); } catch {}
  }, [previewMode]);

  useEffect(() => {
    camera3DRef.current = camera3D;
    light3DRef.current = light3D;
    options3DRef.current = { passMode: passMode3D, baseBuffer: baseBuffer3D, composite: composite3D };
    requestPreview.current?.();
  }, [camera3D, light3D, passMode3D, baseBuffer3D, composite3D]);

  useEffect(() => {
    if (!canvasEl || previewMode !== "3d") return undefined;
    const onWheel = (event) => {
      event.preventDefault();
      const delta = event.deltaY * 0.18;
      setCamera3D((current) => ({
        ...current,
        distance: Math.max(60, Math.min(420, Math.round(current.distance + delta)))
      }));
    };
    canvasEl.addEventListener("wheel", onWheel, { passive: false });
    return () => canvasEl.removeEventListener("wheel", onWheel);
  }, [canvasEl, previewMode]);

  const [contextVersion, setContextVersion] = useState(0);
  useEffect(() => {
    if (!canvasEl?.isConnected) return;
    const context = watchCanvasContext(canvasEl, () => setContextVersion(n => n + 1), () => {
      cancelAnimationFrame(renderAnimationRef.current);
      renderAnimationRef.current = 0;
      engineRef.current?.destroy();
      engineRef.current = null;
      setEngineReady(false);
      setCompileError({ stage: "vsh", line: null, message: "GPU 연결 복구 대기 중" });
    });
    try {
      const engine = previewMode === "3d"
        ? new GmShaderPreview3DEngine(canvasEl)
        : new GmShaderPreviewEngine(canvasEl);
      engineRef.current = engine;
      engine.syncCanvasSize();
      setEngineReady(true);
    } catch (error) {
      setCompileError({ stage: "vsh", line: null, message: error.message });
    }
    return () => {
      context.dispose();
      if (renderAnimationRef.current) cancelAnimationFrame(renderAnimationRef.current);
      renderAnimationRef.current = 0;
      engineRef.current?.destroy();
      engineRef.current = null;
      setEngineReady(false);
    };
  }, [canvasEl, contextVersion, previewMode]);

  useEffect(() => {
    try {
      localStorage.setItem(ASPECT_STORAGE_KEY, JSON.stringify({
        preset: aspectPreset,
        customW: clampPreviewDimension(customPreviewWidth, 800),
        customH: clampPreviewDimension(customPreviewHeight, 608)
      }));
    } catch {}
  }, [aspectPreset, customPreviewWidth, customPreviewHeight]);

  useTabEffect(() => {
    if (!previewStageEl || typeof ResizeObserver === "undefined") return undefined;
    let resizeFrame;
    const updateSize = () => {
      const availW = Math.max(1, previewStageEl.clientWidth);
      const availH = Math.max(1, previewStageEl.clientHeight);
      if (!targetResolution) {
        setPreviewDisplaySize({ width: availW, height: availH });
        window.cancelAnimationFrame(resizeFrame);
        resizeFrame = window.requestAnimationFrame(() => {
          if (!engineRef.current) return;
          engineRef.current.setFixedRenderResolution(null, null);
          setPreviewRenderResolution(engineRef.current.getRenderResolution());
          requestPreview.current?.();
        });
        return;
      }
      const scale = Math.min(availW / targetResolution.width, availH / targetResolution.height);
      setPreviewDisplaySize({
        width: Math.max(1, Math.floor(targetResolution.width * scale)),
        height: Math.max(1, Math.floor(targetResolution.height * scale))
      });
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(previewStageEl);
    return () => { observer.disconnect(); window.cancelAnimationFrame(resizeFrame); };
  }, [previewStageEl, targetResolution]);

  useEffect(() => {
    if (!engineReady || !engineRef.current) return;
    engineRef.current.setFixedRenderResolution(
      targetResolution?.width ?? null,
      targetResolution?.height ?? null
    );
    setPreviewRenderResolution(engineRef.current.getRenderResolution());
    requestPreview.current?.();
  }, [engineReady, targetResolution]);

  useTabEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [previewDisplaySize.width, previewDisplaySize.height]);

  useTabEffect(() => {
    if (!engineReady || isNonGlsl || !vsh || !fsh) return;
    const timer = window.setTimeout(() => {
      const engine = engineRef.current;
      if (!engine) return;
      const result = previewMode === "3d"
        ? engine.recompile(vsh, fsh, shaderName)
        : engine.recompile(vsh, fsh);
      lastCompile.current = { engine, shaderName, vsh, fsh, issue: shaderSaveIssue(result) };
      requestPreview.current?.();
      if (result.success) {
        setCompileError(null);
        setUniformSpecs(result.uniforms);
        setUniformValues((current) => {
          const next = { ...current };
          for (const uniform of result.uniforms) {
            if (uniform.category !== "custom") continue;
            if (!(uniform.name in next)) next[uniform.name] = defaultShaderUniformValue(uniform);
          }
          return next;
        });
      } else {
        setCompileError(result.error);
        setUniformSpecs(result.uniforms);
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [vsh, fsh, shaderName, isGlslEs, isNonGlsl, engineReady, previewMode]);

  useEffect(() => {
    if (engineReady) engineRef.current?.setFilter(filter);
    requestPreview.current?.();
  }, [filter, engineReady]);

  useEffect(() => {
    if (!engineReady || !engineRef.current) return;
    if (isBuiltInTexture(textureChoice)) {
      const image = createBuiltInCanvas(textureChoice);
      engineRef.current.setTexture(image, 256, 256);
      requestPreview.current?.();
      setSpriteDetail(null);
      return;
    }
    let cancelled = false;
    setSpriteDetail(null);
    fetch(`/local/sprites/${encodeURIComponent(textureChoice)}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((data) => {
        if (cancelled) return;
        setSpriteDetail(data);
        setFrameIndex(0);
      })
      .catch(() => { if (!cancelled) setSpriteDetail(null); });
    return () => { cancelled = true; };
  }, [textureChoice, engineReady]);

  useEffect(() => {
    if (!engineReady || !spriteDetail || isBuiltInTexture(textureChoice)) return;
    let cancelled = false;
    const count = Math.max(0, Number(spriteDetail.frameCount || spriteDetail.frameIds?.length || 0));
    const index = count ? frameIndex % count : 0;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      engineRef.current?.setTexture(image, spriteDetail.width, spriteDetail.height);
      requestPreview.current?.();
    };
    image.onerror = () => {
      if (cancelled) return;
      engineRef.current?.clearTexture();
      requestPreview.current?.();
    };
    image.src = `/local/sprites/${encodeURIComponent(textureChoice)}/frame/${index}?mtime=${spriteDetail.mtime || 0}`;
    return () => { cancelled = true; image.onload = image.onerror = null; };
  }, [spriteDetail, frameIndex, textureChoice, engineReady]);

  useTabEffect(() => {
    if (!spriteDetail || isBuiltInTexture(textureChoice) || !spritePlaying) return;
    const count = Math.max(0, Number(spriteDetail.frameCount || spriteDetail.frameIds?.length || 0));
    if (count < 2) return;
    const fps = spriteDetail.playbackSpeedType === 1
      ? 60 * Math.max(spriteDetail.playbackSpeed, 0.01)
      : Math.max(spriteDetail.playbackSpeed, 1);
    const timer = window.setInterval(() => setFrameIndex((current) => (current + 1) % count), 1000 / fps);
    return () => window.clearInterval(timer);
  }, [spriteDetail, textureChoice, spritePlaying]);

  const detected3DSettings = useMemo(
    () => (previewMode === "3d" ? detectShader3DSettings(shaderName, vsh, fsh) : null),
    [previewMode, shaderName, vsh, fsh]
  );

  useTabEffect(() => {
    if (!canvasEl || !engineReady) return;
    let previous = performance.now();
    let lastLabel = -Infinity;
    const draw = (now) => {
      renderAnimationRef.current = 0;
      if (!engineRef.current) return;
      const delta = Math.min(0.05, (now - previous) / 1000);
      previous = now;
      if (timePlaying) elapsedRef.current += delta;
      if (previewMode === "3d" && detected3DSettings) {
        const opts = options3DRef.current;
        engineRef.current?.render(uniformValuesRef.current, elapsedRef.current, {
          passMode: opts.passMode,
          baseBuffer: opts.baseBuffer === "auto" ? detected3DSettings.baseBuffer : opts.baseBuffer,
          composite: opts.composite === "auto" ? detected3DSettings.composite : opts.composite,
          camera: camera3DRef.current,
          light: light3DRef.current
        });
      } else {
        engineRef.current?.render(uniformValuesRef.current, elapsedRef.current);
      }
      if (now - lastLabel >= 150) {
        setElapsedText(elapsedRef.current.toFixed(2));
        lastLabel = now;
      }
      if (timePlaying) renderAnimationRef.current = requestAnimationFrame(draw);
    };
    requestPreview.current = () => {
      if (!renderAnimationRef.current) renderAnimationRef.current = requestAnimationFrame(draw);
    };
    requestPreview.current();
    return () => {
      requestPreview.current = null;
      if (renderAnimationRef.current) cancelAnimationFrame(renderAnimationRef.current);
      renderAnimationRef.current = 0;
    };
  }, [canvasEl, timePlaying, engineReady, previewMode, detected3DSettings]);

  const save = async ({ silent = false } = {}) => {
    const targetName = shaderName;
    const snapVsh = vsh;
    const snapFsh = fsh;
    if (!targetName || detail?.name !== targetName) return false;
    setSaving(true);
    try {
      const response = await fetch("/local/shaders/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: targetName, vsh: snapVsh, fsh: snapFsh, expectedVsh: originalVsh, expectedFsh: originalFsh })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "쉐이더 저장에 실패했습니다.");
      if (shaderNameRef.current === targetName) {
        setOriginalVsh(snapVsh);
        setOriginalFsh(snapFsh);
      }
      publishFloatingCodeSaved({ kind: "shader", shaderName: targetName, stage: activeCodeTab }, "docked");
      onSaved?.(data);
      if (!silent) showNotice?.(`"${targetName}" 셰이더를 저장했습니다.`);
    } catch (error) {
      if (!silent) showNotice?.(error.message);
      throw error;
    } finally {
      setSaving(false);
    }
  };

  const shaderRevision = useMemo(() => [vsh, fsh], [vsh, fsh]);
  const { status: autoSaveStatus, flush: flushCode, blocked } = useAutoSaveResource({
    standalone: pane.hostMode === "floating",
    enabled: codeEditorSettings.autoSave,
    intervalSec: codeEditorSettings.autoSaveIntervalSec,
    active,
    resourceKey: shaderName,
    isDirty: dirty && detail?.name === shaderName,
    revision: shaderRevision,
    checkAutoSave: isNonGlsl ? undefined : () => {
      const engine = engineRef.current;
      if (!engine) return "셰이더 컴파일을 확인하지 못했습니다.";
      if (!vsh.trim() || !fsh.trim()) return "셰이더 코드가 비어 있습니다.";
      const last = lastCompile.current;
      if (last?.engine === engine && last.shaderName === shaderName && last.vsh === vsh && last.fsh === fsh) return last.issue;
      return shaderSaveIssue(engine.recompile(vsh, fsh, shaderName));
    },
    onError: showNotice,
    save: () => save({ silent: true }),
    keepaliveSave: () => {
      if (!shaderName) return true;
      const payload = JSON.stringify({ name: shaderName, vsh, fsh, expectedVsh: originalVsh, expectedFsh: originalFsh });
      if (new Blob([payload]).size > 60_000) return false;
      void fetch("/local/shaders/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true
      }).catch(() => {});
      return true;
    }
  });


  const applyPreset = (key) => {
    setPreset(key);
    if (!key || !PRESETS[key]) return;
    setVsh(PRESETS[key].vsh);
    setFsh(PRESETS[key].fsh);
  };

  const setCustomValue = (name, value) => {
    setUniformValues((current) => ({ ...current, [name]: value }));
  };

  const applyConvertedShader = () => {
    setFsh(converted.fsh);
    setPreset("");
    setActiveCodeTab("fsh");
    setConvertOpen(false);
  };

  const copyConvertedShader = async () => {
    try {
      await navigator.clipboard.writeText(converted.fsh);
      showNotice?.("변환된 .fsh 코드를 클립보드에 복사했습니다.");
    } catch {
      showNotice?.("클립보드 복사에 실패했습니다.");
    }
  };

  const loadShadertoySample = () => {
    setShadertoySource(`void mainImage(out vec4 fragColor, in vec2 fragCoord)
{
    vec2 uv = fragCoord / iResolution.xy;
    vec3 base = texture2D(iChannel0, uv).rgb;
    float wave = sin((uv.y + iTime * 0.1) * 24.0);
    fragColor = vec4(base + wave * 0.08, 1.0);
}`);
  };

  const copyGml = async () => {
    if (!shaderName) return;
    const custom = uniformSpecs.filter((uniform) => uniform.category === "custom");
    const lines = [
      "/// Draw",
      `shader_set(${shaderName});`
    ];
    for (const uniform of custom) {
      const value = uniformValues[uniform.name] ?? defaultUniformValue(uniform.type);
      lines.push(`var _${uniform.name} = shader_get_uniform(${shaderName}, "${uniform.name}");`);
      if (uniform.type === "float" || uniform.type === "int") {
        lines.push(`shader_set_uniform_f(_${uniform.name}, ${Number(value)});`);
      } else if (uniform.type === "vec2") {
        lines.push(`shader_set_uniform_f(_${uniform.name}, ${arrayNumber(value, 0)}, ${arrayNumber(value, 1)});`);
      } else if (uniform.type === "vec3") {
        lines.push(`shader_set_uniform_f(_${uniform.name}, ${arrayNumber(value, 0)}, ${arrayNumber(value, 1)}, ${arrayNumber(value, 2)});`);
      } else {
        lines.push(`shader_set_uniform_f(_${uniform.name}, ${arrayNumber(value, 0)}, ${arrayNumber(value, 1)}, ${arrayNumber(value, 2)}, ${arrayNumber(value, 3, 1)});`);
      }
    }
    lines.push("draw_self();", "shader_reset();");
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      showNotice?.("GML 사용법을 클립보드에 복사했습니다.");
    } catch {
      showNotice?.("클립보드 복사에 실패했습니다.");
    }
  };

  const detected3D = useMemo(() => detectShader3DSettings(shaderName, vsh, fsh), [shaderName, vsh, fsh]);
  const resolvedPass3D = passMode3D === "auto" ? detected3D.passMode : passMode3D;
  const customUniforms = uniformSpecs.filter((uniform) => uniform.category === "custom");
  const autoUniforms = uniformSpecs.filter((uniform) => uniform.category !== "custom");
  usePaneSave(pane, dirty, autoSaveStatus, flushCode);
  const codeSource = activeCodeTab === "fsh" ? fsh : vsh;

  const setCodeSource = (value) => {
    if (activeCodeTab === "fsh") setFsh(value);
    else setVsh(value);
  };

  const backgroundClass = background === "checker"
    ? "preview-grid"
    : background === "light"
      ? "bg-[#D9D9D9]"
      : "bg-[#161616]";

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => subscribeFloatingCodeSaved(({ target }) => {
    if (target.kind !== "shader" || target.shaderName !== shaderNameRef.current) return;
    if (dirtyRef.current) return;
    const expected = target.shaderName;
    fetch(`/local/shaders/detail?name=${encodeURIComponent(expected)}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && shaderNameRef.current === expected && !dirtyRef.current) {
          setVsh(data.vsh || "");
          setOriginalVsh(data.vsh || "");
          setFsh(data.fsh || "");
          setOriginalFsh(data.fsh || "");
        }
      })
      .catch(() => {});
  }), []);

  const floatCurrentShader = async () => {
    if (!shaderName) return;
    if (!await flushCode()) return;
    openFloatingCodeWindow({ kind: "shader", shaderName, stage: activeCodeTab });
  };

  if (!selected) {
    return <aside className="ml-2 hidden min-h-0 w-[520px] shrink-0 items-center justify-center rounded-[4px] border border-[#424242] bg-[#282828] text-xs text-[#777] xl:flex">쉐이더를 선택하세요.</aside>;
  }

  if (loadError) return <p className="m-auto text-xs text-[#ff9999]" role="alert">{loadError}</p>;
  if (!detail) return <p className="m-auto text-xs text-[#aaa]">셰이더 소스를 확인하고 있습니다.</p>;

  return (
    <div ref={studioLayoutRef} className="ml-2 flex min-h-0 flex-1 min-w-0">
    <aside
      className="flex min-h-0 flex-1 min-w-0 flex-col overflow-hidden rounded-[4px] border border-[#424242] bg-[#282828]"
      style={{ overscrollBehavior: "contain" }}
    >
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-[#141414] px-3 py-2">
        <span
          draggable={pane.hostMode === "embedded"}
          onDragStart={(dragEvent) => {
            dragEvent.dataTransfer.setData("text/plain", shaderName);
            setFloatingCodeDrag({
              target: { kind: "shader", shaderName, stage: activeCodeTab },
              source: "header",
              title: shaderName,
              subtitle: `.${activeCodeTab}`
            });
          }}
          onDragEnd={() => setFloatingCodeDrag(null)}
          className="max-w-[180px] cursor-grab truncate rounded-[3px] px-1 py-0.5 text-xs font-bold text-[#EFEFEF] hover:bg-[#333333] active:cursor-grabbing"
          title={pane.hostMode === "embedded" ? "드래그하여 플로팅 창으로 띄우기" : shaderName}
        >
          {shaderName}{dirty ? "*" : ""}
        </span>
        {isGlslEs
          ? <span className="rounded-[2px] border border-[#3E8061] bg-[#244D39] px-1.5 py-0.5 text-[9px] font-bold text-[#75D69C]">GLSL ES</span>
          : <span className="max-w-[320px] text-[10px] text-[#F0B267]">WebGL 프리뷰는 GLSL ES 셰이더만 지원합니다</span>}
        <select className="field h-8 max-w-[260px] flex-1 !py-1 text-[10px]" value={preset} onChange={(event) => applyPreset(event.target.value)}>
          <option value="">프리셋 불러오기</option>
          {Object.entries(PRESETS).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
        </select>
        <button type="button" onClick={() => setConvertOpen(true)} className="secondary-button !h-8 !min-h-8 !px-2 text-[10px]"><WandSparkles size={13} /> GLSL 변환</button>
        <button type="button" onClick={copyGml} className="secondary-button !h-8 !min-h-8 !px-2 text-[10px]"><Copy size={13} /> GML 사용법 복사</button>
        {pane.hostMode === "embedded" && <>
          <OpenFloatingButton onClick={async () => {
            if (await flushCode()) pane.onRequestOpenResource?.({ type: "shader", name: shaderName });
          }}/>
          <OpenFloatingButton codeOnly title="셰이더 코드만 플로팅 창으로 띄우기" onClick={floatCurrentShader}/>
        </>}
        <CodeSaveControl
          blocked={blocked}
          autoSave={codeEditorSettings.autoSave}
          autoSaveIntervalSec={codeEditorSettings.autoSaveIntervalSec}
          dirty={dirty}
          saving={saving}
          status={autoSaveStatus}
          loading={!detail || detail?.name !== shaderName}
          onSave={() => { void flushCode("manual"); }}
        />
      </header>

      <div ref={bodyLayoutRef} className="flex min-h-0 flex-1 overflow-hidden">
        <div ref={leftColumnRef} className="flex min-h-0 min-w-[260px] flex-1 flex-col overflow-hidden">
        <section
          className="flex min-h-[150px] min-w-0 shrink-0 flex-col p-2 pb-1"
          style={{ height: `${previewSplitPct}%` }}
        >
          <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2">
            <div className="flex h-8 shrink-0 items-center rounded-[4px] border border-[#454545] bg-[#1D1D1D] p-0.5" role="group" aria-label="셰이더 프리뷰 뷰 모드">
              {(["2d", "3d"]).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={previewMode === m}
                  onClick={() => setPreviewMode(m)}
                  className={`h-7 rounded-[3px] px-2.5 text-[10px] font-semibold ${previewMode === m ? "bg-[#4FAE74] text-[#102016]" : "text-[#AFAFAF] hover:text-[#EFEFEF]"}`}
                >
                  {m.toUpperCase()}
                </button>
              ))}
            </div>
            <select
              aria-label="내장 테스트 이미지"
              className="field h-8 min-w-[150px] flex-1 !py-1 text-[10px]"
              value={builtInChoice}
              onChange={(event) => {
                const next = event.target.value;
                setBuiltInChoice(next);
                setTextureChoice(next);
              }}
            >
              {BUILTIN_TEXTURES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            <div className="min-w-[160px] flex-1">
              <ResourceTreePicker
                kind="sprite"
                items={spriteItems}
                folders={spriteFolders}
                selectedName={isBuiltInTexture(textureChoice) ? null : textureChoice}
                defaultLabel="내장 이미지 사용"
                placeholder="테스트 스프라이트 검색..."
                onChange={(name) => setTextureChoice(name || builtInChoice)}
              />
            </div>
            {!isBuiltInTexture(textureChoice) && spriteDetail?.frameIds?.length > 1 && (
              <button type="button" onClick={() => setSpritePlaying((current) => !current)} className="secondary-button !h-8 !min-h-8 !px-2 text-[10px]" title={spritePlaying ? "스프라이트 프레임 정지" : "스프라이트 프레임 재생"}>
                {spritePlaying ? <Pause size={12} /> : <Play size={12} />}
              </button>
            )}
          </div>
          <div
            ref={setPreviewStageEl}
            className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-[4px] border border-[#424242] bg-[#101215]"
          >
            <div
              className={`relative overflow-hidden ${backgroundClass}`}
              style={{
                width: previewDisplaySize.width ? `${previewDisplaySize.width}px` : "100%",
                height: previewDisplaySize.height ? `${previewDisplaySize.height}px` : "100%"
              }}
            >
              {/* destroy() loses the WebGL context. Resume with a fresh canvas and callback ref. */}
              {active && <canvas
                key={previewMode}
                ref={setCanvasEl}
                className={`block h-full w-full ${previewMode === "3d" ? "cursor-grab active:cursor-grabbing" : ""}`}
                style={{ imageRendering: previewMode === "2d" && filter === "nearest" ? "pixelated" : "auto" }}
                onPointerDown={(event) => {
                  if (previewMode === "3d") {
                    orbitDragRef.current = {
                      x: event.clientX,
                      y: event.clientY,
                      yaw: camera3DRef.current.yaw,
                      pitch: camera3DRef.current.pitch
                    };
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                    return;
                  }
                  const rect = event.currentTarget.getBoundingClientRect();
                  const resolution = engineRef.current?.getRenderResolution();
                  const x = resolution ? ((event.clientX - rect.left) / Math.max(1, rect.width)) * resolution.width : 0;
                  const y = resolution ? (1 - (event.clientY - rect.top) / Math.max(1, rect.height)) * resolution.height : 0;
                  mouseClickRef.current = [x, y];
                  engineRef.current?.setMouse([x, y, x, y]);
                  requestPreview.current?.();
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                }}
                onPointerMove={(event) => {
                  if (previewMode === "3d") {
                    const drag = orbitDragRef.current;
                    if (!drag) return;
                    const dx = event.clientX - drag.x;
                    const dy = event.clientY - drag.y;
                    setCamera3D((current) => ({
                      ...current,
                      yaw: drag.yaw + dx * 0.45,
                      pitch: Math.max(-5, Math.min(82, drag.pitch + dy * 0.35))
                    }));
                    return;
                  }
                  const rect = event.currentTarget.getBoundingClientRect();
                  const resolution = engineRef.current?.getRenderResolution();
                  const x = resolution ? ((event.clientX - rect.left) / Math.max(1, rect.width)) * resolution.width : 0;
                  const y = resolution ? (1 - (event.clientY - rect.top) / Math.max(1, rect.height)) * resolution.height : 0;
                  engineRef.current?.setMouse([x, y, mouseClickRef.current[0], mouseClickRef.current[1]]);
                  requestPreview.current?.();
                }}
                onPointerUp={(event) => {
                  orbitDragRef.current = null;
                  if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                }}
              />}
              {previewMode === "3d" && (
                <div className="pointer-events-none absolute left-2 top-2 flex items-center gap-1.5 rounded-[3px] border border-black/30 bg-black/65 px-2 py-1 text-[9px] text-[#DCE6DF]">
                  <span>가상 3D · {resolvedPass3D === "post" ? `후처리(${baseBuffer3D === "auto" ? detected3D.baseBuffer : baseBuffer3D})` : "메시"}</span>
                  <span className="text-[#8FA396]">드래그 회전 · 휠 줌</span>
                </div>
              )}
              {!isBuiltInTexture(textureChoice) && spriteDetail?.frameIds?.length > 1 && (
                <span className="absolute bottom-2 left-2 rounded-[2px] bg-black/70 px-1.5 py-1 text-[9px] text-white">{frameIndex + 1}/{spriteDetail.frameIds.length}</span>
              )}
              <div className="absolute bottom-2 right-2 flex items-center gap-1 rounded-[3px] border border-black/30 bg-black/70 p-1">
                <button type="button" onClick={() => setTimePlaying((current) => !current)} className="grid h-6 w-6 place-items-center text-[#E4E4E4]" title={timePlaying ? "일시정지" : "재생"}>
                  {timePlaying ? <Pause size={12} /> : <Play size={12} />}
                </button>
                <button type="button" onClick={() => { elapsedRef.current = 0; setElapsedText("0.00"); requestPreview.current?.(); }} className="grid h-6 w-6 place-items-center text-[#E4E4E4]" title="시간 리셋"><RotateCcw size={12} /></button>
                <span className="min-w-10 px-1 text-right font-mono text-[9px] text-[#BDBDBD]">{elapsedText}s</span>
                <span className="rounded-[2px] border border-[#4A4A4A] px-1 py-0.5 font-mono text-[8px] text-[#AEB4BC]">{previewRenderResolution.width}×{previewRenderResolution.height}</span>
              </div>
            </div>
          </div>
        </section>

        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="프리뷰와 코드 영역 높이 조절"
          tabIndex={0}
          onPointerDown={startSplitDrag}
          onDoubleClick={() => {
            changePreviewSplitPct(DEFAULT_PREVIEW_SPLIT_PCT);
            window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              const step = event.shiftKey ? 5 : 2;
              changePreviewSplitPct(previewSplitPct + (event.key === "ArrowDown" ? step : -step));
              window.dispatchEvent(new CustomEvent("gm-code-editor-resize"));
            }
          }}
          className={`group relative z-10 h-[6px] shrink-0 cursor-row-resize touch-none ${splitDragging ? "bg-[#36A364]/35" : "bg-transparent"}`}
        >
          <div className={`absolute inset-x-0 top-1/2 h-px -translate-y-1/2 transition-colors ${splitDragging ? "bg-[#36A364]" : "bg-[#454545] group-hover:bg-[#36A364]"}`} />
        </div>

        <section className="flex min-h-[150px] flex-1 flex-col p-2 pt-1">
          <div className="mb-1 flex h-8 shrink-0 items-center gap-1">
            <button type="button" onClick={() => setActiveCodeTab("fsh")} className={`h-8 rounded-t-[3px] border px-3 text-[10px] ${activeCodeTab === "fsh" ? "border-[#4A4A4A] border-b-[#242424] bg-[#242424] text-[#EFEFEF]" : "border-transparent text-[#9E9E9E]"}`}>.fsh (Fragment)</button>
            <button type="button" onClick={() => setActiveCodeTab("vsh")} className={`h-8 rounded-t-[3px] border px-3 text-[10px] ${activeCodeTab === "vsh" ? "border-[#4A4A4A] border-b-[#242424] bg-[#242424] text-[#EFEFEF]" : "border-transparent text-[#9E9E9E]"}`}>.vsh (Vertex)</button>
            <span className="ml-2 truncate text-[9px] text-[#929292]" aria-live="polite">
              {inlineSuggestState?.mode === "fix"
                ? "Tab 수정 적용 · Esc 취소"
                : inlineSuggestState?.loading
                  ? "AI 제안 중..."
                  : inlineSuggestState?.text
                    ? "Tab 전체 수락 · Ctrl+→ 단어 수락 · Esc 취소"
                    : "Ctrl+Shift+Space AI 제안 (선택 시 자동 수정)"}
            </span>
            <button
              type="button"
              onClick={() => onAiPanelOpenChange(!aiPanelOpen)}
              aria-pressed={aiPanelOpen}
              className={`ml-auto h-8 rounded-[3px] border px-2.5 text-[10px] ${aiPanelOpen ? "border-[#36A364] bg-[#244D39] text-[#A6E3B9]" : "border-[#454545] bg-[#303030] text-[#CFCFCF] hover:border-[#56B67B] hover:text-[#A6E3B9]"}`}
            >
              <WandSparkles size={12} className="mr-1 inline" /> AI 생성
            </button>
          </div>
          <div className="relative flex h-full min-h-[120px] min-w-0 flex-1 overflow-hidden rounded-[3px] border border-[#3A3A3A] bg-[#1D1D1D]">
            <GmGlslEditor
              ref={codeEditorRef}
              value={codeSource}
              stage={activeCodeTab}
              fileName={shaderName}
              onChange={setCodeSource}
              onSave={() => { void flushCode("manual"); }}
              compileError={compileError?.stage === activeCodeTab ? compileError : null}
              onInlineSuggestStateChange={setInlineSuggestState}
            />
          </div>
          {compileError && (
            <button type="button" onClick={() => {
              setActiveCodeTab(compileError.stage);
              window.requestAnimationFrame(() => codeEditorRef.current?.jumpToLine(compileError.line || 1));
            }} className="mt-1 shrink-0 rounded-[3px] border border-[#774040] bg-[#4A2424] px-3 py-2 text-left text-[10px] text-[#FFAAAA]" role="alert">
              [{compileError.stage === "fsh" ? ".fsh" : ".vsh"} Line {compileError.line ?? "?"}] {compileError.message}
            </button>
          )}
        </section>
        </div>

        <PanelResizeHandle
          width={settingsPanelWidth}
          defaultWidth={DEFAULT_SETTINGS_PANEL_WIDTH}
          minWidth={190}
          maxWidth={() => Math.min(440, Math.max(190, (bodyLayoutRef.current?.clientWidth ?? 800) - 280))}
          direction="right"
          label="프리뷰 설정 패널 너비 조절"
          onWidthChange={changeSettingsPanelWidth}
          onResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
        />

        <aside
          className="flex min-h-0 shrink-0 flex-col overflow-hidden border-l border-[#3A3A3A] bg-[#242424]"
          style={{ width: `${settingsPanelWidth}px` }}
        >
          <section className="shrink-0 border-b border-[#3A3A3A] p-2">
            <h3 className="mb-2 text-[10px] font-bold tracking-[0.08em] text-[#AFAFAF]">프리뷰 설정</h3>
            <div className="grid grid-cols-2 gap-[6px]">
              <label className="min-w-0 text-[9px] text-[#9E9E9E]">
                필터
                <select className="field mt-1 h-7 w-full !py-1 text-[9px]" value={filter} onChange={(event) => setFilter(event.target.value)}>
                  <option value="nearest">Nearest</option>
                  <option value="linear">Linear</option>
                </select>
              </label>
              <label className="min-w-0 text-[9px] text-[#9E9E9E]">
                배경
                <select className="field mt-1 h-7 w-full !py-1 text-[9px]" value={background} onChange={(event) => setBackground(event.target.value)}>
                  <option value="checker">체커보드</option>
                  <option value="dark">어두움</option>
                  <option value="light">밝음</option>
                </select>
              </label>
            </div>
            <label className="mt-2 block text-[9px] text-[#9E9E9E]">
              비율
              <select className="field mt-1 h-7 w-full !py-1 text-[9px]" value={aspectPreset} onChange={(event) => setAspectPreset(event.target.value)}>
                <option value="800:608">800:608</option>
                <option value="sprite">스프라이트 원본</option>
                <option value="1:1">1:1</option>
                <option value="16:9">16:9</option>
                <option value="4:3">4:3</option>
                <option value="9:16">9:16</option>
                <option value="free">자유 (영역 맞춤)</option>
                <option value="custom">직접 입력</option>
              </select>
            </label>
            {aspectPreset === "custom" && (
              <div className="mt-1.5 grid grid-cols-[1fr_auto_1fr] items-center gap-1">
                <DeferredInput
                  numeric
                  min="16"
                  max="4096"
                  className="field h-7 w-full !px-1 text-right text-[9px]"
                  value={customPreviewWidth}
                  aria-label="캔버스 너비"
                  onCommit={(rawValue) => setCustomPreviewWidth(clampPreviewDimension(rawValue, 800))}
                />
                <span className="text-[9px] text-[#777]">×</span>
                <DeferredInput
                  numeric
                  min="16"
                  max="4096"
                  className="field h-7 w-full !px-1 text-right text-[9px]"
                  value={customPreviewHeight}
                  aria-label="캔버스 높이"
                  onCommit={(rawValue) => setCustomPreviewHeight(clampPreviewDimension(rawValue, 608))}
                />
              </div>
            )}
            {previewMode === "3d" && (
              <div className="mt-2 space-y-1.5 border-t border-[#3A3A3A] pt-2">
                <div className="flex items-center justify-between">
                  <span className="text-[9px] font-bold text-[#9BD8B2]">3D 씬 설정</span>
                  <button
                    type="button"
                    onClick={() => { setCamera3D(DEFAULT_SHADER_3D_CAMERA); setLight3D(DEFAULT_SHADER_3D_LIGHT); }}
                    className="rounded-[2px] border border-[#454545] px-1.5 py-0.5 text-[8px] text-[#BDBDBD] hover:text-white"
                  >
                    시점 초기화
                  </button>
                </div>
                <label className="block text-[9px] text-[#9E9E9E]">
                  적용 방식
                  <select className="field mt-0.5 h-7 w-full !py-0.5 text-[9px]" value={passMode3D} onChange={(e) => setPassMode3D(e.target.value)}>
                    <option value="auto">자동 ({detected3D.passMode === "post" ? "화면 전체" : "3D 메시"})</option>
                    <option value="post">화면 전체 (후처리)</option>
                    <option value="mesh">3D 메시 직접</option>
                  </select>
                </label>
                {resolvedPass3D === "post" && (
                  <div className="grid grid-cols-2 gap-[6px]">
                    <label className="min-w-0 text-[9px] text-[#9E9E9E]">
                      입력 버퍼
                      <select className="field mt-0.5 h-7 w-full !py-0.5 text-[9px]" value={baseBuffer3D} onChange={(e) => setBaseBuffer3D(e.target.value)}>
                        <option value="auto">자동</option>
                        <option value="color">컬러 화면</option>
                        <option value="gbuffer">G-Buffer</option>
                        <option value="shadow">그림자 맵</option>
                      </select>
                    </label>
                    <label className="min-w-0 text-[9px] text-[#9E9E9E]">
                      합성
                      <select className="field mt-0.5 h-7 w-full !py-0.5 text-[9px]" value={composite3D} onChange={(e) => setComposite3D(e.target.value)}>
                        <option value="auto">자동</option>
                        <option value="raw">단독 출력</option>
                        <option value="multiply">곱하기</option>
                        <option value="add">더하기</option>
                      </select>
                    </label>
                  </div>
                )}
                <label className="block text-[9px] text-[#9E9E9E]">
                  <span className="flex justify-between"><span>조명 방위각</span><span className="font-mono">{Math.round(light3D.azimuth)}°</span></span>
                  <input className="w-full" type="range" min="-180" max="180" step="1" value={light3D.azimuth} onChange={(e) => setLight3D((c) => ({ ...c, azimuth: Number(e.target.value) }))} />
                </label>
                <label className="block text-[9px] text-[#9E9E9E]">
                  <span className="flex justify-between"><span>조명 고도</span><span className="font-mono">{Math.round(light3D.elevation)}°</span></span>
                  <input className="w-full" type="range" min="10" max="85" step="1" value={light3D.elevation} onChange={(e) => setLight3D((c) => ({ ...c, elevation: Number(e.target.value) }))} />
                </label>
              </div>
            )}
          </section>
          <section className="flex min-h-0 flex-1 flex-col p-2">
            <h3 className="mb-2 shrink-0 text-[10px] font-bold tracking-[0.08em] text-[#AFAFAF]">유니폼</h3>
            <div className="shader-uniform-scroll min-h-0 flex-1 overflow-y-auto pr-1" style={{ overscrollBehavior: "contain" }}>
          {autoUniforms.length > 0 && (
            <div className="mb-3 space-y-1.5 border-b border-[#3A3A3A] pb-2">
              {autoUniforms.map((uniform) => (
                <div key={uniform.name} className="rounded-[2px] border border-[#3A3A3A] bg-[#2B2B2B] px-2 py-1.5">
                  <div className="text-[9px] text-[#9E9E9E]">{uniform.name}</div>
                  <div className="mt-0.5 font-mono text-[10px] text-[#72C891]">
                    {uniform.category === "time" ? `${elapsedText} s` :
                    uniform.category === "resolution" ? `${previewRenderResolution.width}, ${previewRenderResolution.height}` :
                        uniform.category === "mouse" ? "xy: current · zw: click" :
                        uniform.category === "auto3d" ? (uniform.type === "sampler2D" ? "자동 텍스처 (3D)" : uniform.type === "mat4" ? "자동 행렬 (3D)" : "자동 3D 바인딩") :
                          "1 / texture (w, h)"}
                  </div>
                </div>
              ))}
            </div>
          )}
          {customUniforms.length === 0 ? (
            <p className="text-[10px] text-[#777]">커스텀 유니폼이 없습니다.</p>
          ) : (
            <div className="space-y-3">
              {customUniforms.map((uniform) => {
                const value = uniformValues[uniform.name] ?? defaultShaderUniformValue(uniform);
                const color = isColorUniform(uniform);
                if (uniform.type === "float") {
                  const range = shaderUniformRange(uniform);
                  return (
                    <label key={uniform.name} className="block">
                      <span className="mb-1 flex justify-between text-[10px] text-[#DCDCDC]"><span>{uniform.name}</span><DeferredInput className="field h-6 w-16 !px-1 text-right font-mono text-[9px]" numeric step={String(range.step)} value={Number(value)} onCommit={(rawValue) => setCustomValue(uniform.name, Number(rawValue))} /></span>
                      <input className="w-full" type="range" min={range.min} max={range.max} step={range.step} value={Number(value)} onChange={(event) => setCustomValue(uniform.name, Number(event.target.value))} />
                    </label>
                  );
                }
                if (uniform.type === "int") return (
                  <label key={uniform.name} className="flex items-center justify-between text-[10px] text-[#DCDCDC]"><span>{uniform.name}</span><DeferredInput className="field h-7 w-20 !px-1 text-right" numeric step="1" value={Number(value)} onCommit={(rawValue) => setCustomValue(uniform.name, Number.parseInt(rawValue, 10) || 0)} /></label>
                );
                if (color) return (
                  <div key={uniform.name} className="space-y-1.5">
                    <div className="text-[10px] text-[#DCDCDC]">{uniform.name}</div>
                    <input type="color" value={rgbaToHex(value)} onChange={(event) => {
                      const rgb = hexToRgb(event.target.value);
                      setCustomValue(uniform.name, uniform.type === "vec4"
                        ? [rgb[0], rgb[1], rgb[2], arrayNumber(value, 3, 1)]
                        : rgb);
                    }} className="h-8 w-full cursor-pointer rounded-[3px] border border-[#4A4A4A] bg-[#1E1E1E]" />
                    {uniform.type === "vec4" && (
                      <label className="block text-[9px] text-[#AFAFAF]">알파
                        <input type="range" min="0" max="1" step="0.01" className="mt-1 w-full" value={arrayNumber(value, 3, 1)} onChange={(event) => setCustomValue(uniform.name, [arrayNumber(value, 0), arrayNumber(value, 1), arrayNumber(value, 2), Number(event.target.value)])} />
                      </label>
                    )}
                  </div>
                );
                const components = uniform.type === "vec2" ? ["X", "Y"] : uniform.type === "vec3" ? ["X", "Y", "Z"] : ["X", "Y", "Z", "W"];
                return (
                  <div key={uniform.name} className="space-y-1">
                    <div className="text-[10px] text-[#DCDCDC]">{uniform.name}</div>
                    <div className="grid grid-cols-2 gap-1">
                      {components.map((component, index) => (
                        <label key={component} className="flex items-center gap-1 text-[9px] text-[#9E9E9E]">{component}<DeferredInput numeric step="0.01" className="field h-7 min-w-0 flex-1 !px-1 text-right" value={arrayNumber(value, index)} onCommit={(rawValue) => {
                          const next = [...(Array.isArray(value) ? value : [])];
                          while (next.length < components.length) next.push(index === 3 ? 1 : 0);
                          next[index] = Number(rawValue);
                          setCustomValue(uniform.name, next);
                        }} /></label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
            </div>
          </section>
        </aside>
      </div>

      {convertOpen && (
        <div className="fixed inset-0 z-[10070] flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label="Shadertoy 변환">
          <div className="flex h-[min(760px,calc(100vh-32px))] w-[min(1180px,calc(100vw-32px))] flex-col overflow-hidden rounded-[6px] border border-[#555] bg-[#292929] shadow-2xl">
            <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#171717] px-4">
              <WandSparkles size={17} className="text-[#75D69C]" />
              <h3 className="text-[13px] font-bold text-[#EFEFEF]">Shadertoy → GameMaker GLSL ES 변환</h3>
              <button type="button" onClick={() => setConvertOpen(false)} className="ml-auto grid h-7 w-7 place-items-center rounded-[3px] text-[#AFAFAF] hover:bg-[#3A3A3A]" aria-label="닫기"><X size={16} /></button>
            </header>

            <div className="flex min-h-0 flex-1">
              <section className="flex w-[48%] min-w-0 flex-col border-r border-[#171717] p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[10px] font-bold text-[#AFAFAF]">Shadertoy 코드</span>
                  <button type="button" onClick={loadShadertoySample} className="secondary-button !h-7 !min-h-7 !px-2 text-[10px]">샘플 불러오기</button>
                </div>
                <CodeTextarea
                  value={shadertoySource}
                  onChange={(event) => setShadertoySource(event.target.value)}
                  spellCheck="false"
                  placeholder={"void mainImage(out vec4 fragColor, in vec2 fragCoord)\n{\n    // Shadertoy code\n}"}
                  className="min-h-0 flex-1 resize-none rounded-[3px] border border-[#3A3A3A] bg-[#1D1D1D] p-3 font-mono text-[11px] leading-[18px] text-[#DADADA] outline-none"
                />
              </section>

              <section className="flex min-w-0 flex-1 flex-col p-3">
                <div className="mb-2 flex flex-wrap items-center gap-3 rounded-[3px] border border-[#3A3A3A] bg-[#242424] px-2 py-2">
                  <label className="flex items-center gap-1.5 text-[10px] text-[#DCDCDC]"><input type="checkbox" checked={flipY} onChange={(event) => setFlipY(event.target.checked)} /> Y축 반전 보정</label>
                  <label className="flex items-center gap-1.5 text-[10px] text-[#DCDCDC]"><input type="checkbox" checked={multiplyVertexColor} onChange={(event) => setMultiplyVertexColor(event.target.checked)} /> 버텍스 컬러 곱하기</label>
                  <label className="flex items-center gap-1.5 text-[10px] text-[#DCDCDC]"><input type="checkbox" checked={forceOpaqueAlpha} onChange={(event) => setForceOpaqueAlpha(event.target.checked)} /> 알파 1.0 강제 (불투명)</label>
                </div>

                <div className="mb-2 flex min-h-8 flex-wrap items-center gap-1">
                  <span className="mr-1 text-[9px] font-bold text-[#777]">유니폼</span>
                  {converted.uniforms.map((uniform) => (
                    <span key={uniform} className="rounded-[2px] border border-[#4B505E] bg-[#303440] px-1.5 py-0.5 font-mono text-[9px] text-[#C3C9DC]">{uniform}</span>
                  ))}
                  {converted.uniforms.length === 0 && <span className="text-[9px] text-[#777]">감지된 유니폼 없음</span>}
                </div>

                {converted.warnings.length > 0 && (
                  <div className="mb-2 max-h-24 overflow-y-auto rounded-[3px] border border-[#745B38] bg-[#463924] px-2 py-1.5 text-[9px] leading-4 text-[#F0C27A]">
                    {converted.warnings.map((warning) => <div key={warning}>• {warning}</div>)}
                  </div>
                )}

                <div className="mb-1 text-[10px] font-bold text-[#AFAFAF]">변환된 GameMaker .fsh</div>
                <CodeTextarea
                  value={converted.fsh}
                  readOnly
                  spellCheck="false"
                  className="min-h-0 flex-1 resize-none rounded-[3px] border border-[#3A3A3A] bg-[#1D1D1D] p-3 font-mono text-[11px] leading-[18px] text-[#CFCFCF] outline-none"
                />
              </section>
            </div>

            <footer className="flex h-14 shrink-0 items-center justify-end gap-2 border-t border-[#171717] px-4">
              <button type="button" onClick={copyConvertedShader} className="secondary-button !h-9 !min-h-9 !px-4"><Copy size={14} /> 코드 복사</button>
              <button type="button" onClick={applyConvertedShader} className="primary-button !h-9 !min-h-9 !px-4"><WandSparkles size={14} /> 현재 쉐이더에 적용</button>
            </footer>
          </div>
        </div>
      )}
    </aside>
    {aiPanelOpen && (
      <PanelResizeHandle
        width={aiPanelWidth}
        defaultWidth={350}
        minWidth={260}
        maxWidth={() => {
          const available = (studioLayoutRef.current?.clientWidth ?? 0) - 400 - 6;
          return Math.min(560, Math.max(260, available));
        }}
        direction="right"
        label="AI 에이전트 패널 너비 조절"
        onWidthChange={onAiPanelWidthChange}
        onResizeEnd={() => window.dispatchEvent(new CustomEvent("gm-code-editor-resize"))}
      />
    )}
    <GmShaderAiPanel
      open={aiPanelOpen}
      onClose={() => onAiPanelOpenChange(false)}
      shaderName={shaderName}
      vsh={vsh}
      fsh={fsh}
      compileError={compileError}
      width={aiPanelWidth}
      onApply={(nextVsh, nextFsh) => {
        setVsh(nextVsh);
        setFsh(nextFsh);
      }}
      showNotice={showNotice}
    />
    </div>
  );
}
