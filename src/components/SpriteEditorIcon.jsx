const paths = {
  eye: "M1 8s2.5-4 7-4 7 4 7 4-2.5 4-7 4-7-4-7-4zm7-2a2 2 0 100 4 2 2 0 000-4z",
  eyeOff: "M2 2l12 12m-4.5-3A8 8 0 011 8a13 13 0 013-2.8m2-1A9 9 0 018 4c4.5 0 7 4 7 4a13 13 0 01-2.5 2.5",

  download: "M8 2v8m-3-3l3 3 3-3M3 11v3h10v-3",
  upload: "M8 10V2m-3 3l3-3 3 3M3 11v3h10v-3",
  text: "M3 3h10M8 3v10M5.5 13h5",

  lasso: "M5 11c-3-.4-4.5-2.1-3.3-4.4C3.3 3.4 9 2 12.3 4c3.5 2.2 1.3 6.8-3.2 7.3C5 11.8 3 9.6 4.6 8.8c2.5-1.3 4 4.1-.9 5.2",
  gradient: "M2 3h12v10H2zm2 2v6m2-6v6m2-6v3m2-3v1m2 5v.3",
  contour: "M2 10L4 4l4 1 3-3 3 5-1 5-6 2-5-4zm4 0l2 2 3-4",
  spray: "M2 7h6v7H2zm1-2h4v2m-1-2V3h3m2 1h.1m2 1h.1m-2 3h.1m2 1h.1m1-5h.1",
  tiling: "M1.5 1.5h5v5h-5zm8 0h5v5h-5zm-8 8h5v5h-5zm8 0h5v5h-5zM5 13l6-10",
  effects: "M8 1l1.5 4.5L14 7l-4.5 1.5L8 13 6.5 8.5 2 7l4.5-1.5L8 1zm5 10v4m-2-2h4",
  customBrush: "M2 2h3v3H2zm5 0h3v3H7zm0 5h3v3H7zm5 0h2v3h-2zm-5 5h3v2H7z",

  pencil: "M2 14l1-4L11.5 1.5l3 3L6 13l-4 1zm7.5-10.5l3 3M3 10l3 3",
  eraser: "M2 10l6.8-7a1 1 0 011.4 0l3.6 3.6a1 1 0 010 1.4l-5 5H5l-3-3zm3.2-3.2l5.1 5.1M8.5 13H14",
  fill: "M2 8l5-5 5 5-5 5-5-5zM5 2l3 3M3 8h8m3 1c-1 1.4-2 2.3-2 3.3a2 2 0 004 0c0-1-1-1.9-2-3.3z",
  picker: "M9 3l4 4M8 4l3-3.1a1.5 1.5 0 012 0l1.1 1.1a1.5 1.5 0 010 2L11 7m-2.5-3L3 9.5v2l-1 2 2-1h2L11.5 7",
  wand: "M2 14l7-7 2 2-7 7m4-8l2 2m2-9v4m-2-2h4M5 1v3M3.5 2.5h3M14 10v4m-2-2h4",
  line: "M3 13L13 3M2 13a1 1 0 002 0 1 1 0 10-2 0zm10-10a1 1 0 102 0 1 1 0 00-2 0z",
  rect: "M2 4h12v8H2z",
  ellipse: "M14 8a6 4.5 0 11-12 0 6 4.5 0 0112 0z",
  marquee: "M2 5V2h3m6 0h3v3m0 6v3h-3m-6 0H2v-3m5-9h2m5 5v2m-5 5H7M2 9V7",
  move: "M8 1v14M1 8h14M6 3l2-2 2 2M6 13l2 2 2-2M3 6L1 8l2 2m10-4l2 2-2 2",
  pixelPerfect: "M1.5 10.5h4v4h-4zM6 6h4v4H6zm4.5-4.5h4v4h-4z",
  lockAlpha: "M3 7h10v7H3zm2 0V4a3 3 0 016 0v3m-3 3v2",
  symmetryOff: "M2 3h4v10H2zm8 0h4v10h-4zM2 14L14 2",
  symmetryX: "M8 1v14M6 4L2 8l4 4m4-8l4 4-4 4",
  symmetryY: "M1 8h14M4 6l4-4 4 4m-8 4l4 4 4-4",
  symmetryBoth: "M8 1v14M1 8h14M2 2h3v3H2zm9 0h3v3h-3zM2 11h3v3H2zm9 0h3v3h-3z",
  contiguous: "M1.5 2h4v4h-4zM5.5 6h4v4h-4zM9.5 10h4v4h-4z",
  filled: "M2 3h12v10H2zm2 2h8m-8 3h8m-8 3h8",
  origin: "M8 1v4m0 6v4M1 8h4m6 0h4M8 5a3 3 0 100 6 3 3 0 000-6z",
  bounds: "M1.5 5V2h3m7 0h3v3m0 6v3h-3m-7 0h-3v-3M4 5h8v6H4z",
  circleBrush: "M8 2a6 6 0 100 12 6 6 0 000-12zM8 7v2m-1-1h2",
  squareBrush: "M2 2h12v12H2zm6 5v2M7 8h2",
  minus: "M3 8h10",
  plus: "M3 8h10M8 3v10",
  undo: "M6 2L2 6l4 4M2 6h7a4 4 0 010 8H6",
  redo: "M10 2l4 4-4 4m4-4H7a4 4 0 000 8h3",
  grid: "M2 2h12v12H2zm4 0v12m4-12v12M2 6h12M2 10h12",
  gridSettings: "M3 1v14M8 1v14m5-14v14M1 5h4m1 6h4m1-7h4",
  fit: "M1.5 6V1.5H6m4 0h4.5V6m0 4v4.5H10m-4 0H1.5V10M5 5h6v6H5z",
  save: "M2 2h10l2 2v10H2zm3 0v4h6V2M5 14V9h6v5",
  minimize: "M2 11h12",
  maximize: "M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4",
  restore: "M5 5V2h9v9h-3M2 5h9v9H2z",
  close: "M3 3l10 10M13 3L3 13",
  copy: "M5 5h9v9H5zm-3 6V2h9",
  trash: "M2 4h12M6 4V2h4v2m2 0l-1 10H5L4 4m3 3v4m2-4v4",
  left: "M10.5 3L5.5 8l5 5",
  right: "M5.5 3l5 5-5 5",
  play: "M5 2l9 6-9 6z",
  pause: "M5 3h2v10H5zm4 0h2v10H9z"
};

export function SpriteEditorIcon({ name, filled = false }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" stroke="currentColor"
      fill={filled ? "currentColor" : "none"} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}

export const spriteEditorTools = [
  ["pencil", "연필", "B"], ["eraser", "지우개", "E"], ["fill", "페인트 통", "G"],
  ["picker", "스포이드", "I"], ["wand", "마법봉", "W"], ["line", "직선", "L"],
  ["rect", "사각형", "U"], ["ellipse", "타원", "Shift+U"], ["marquee", "사각 선택", "M"], ["move", "이동", "V"],
  ["lasso", "올가미", "Q"], ["gradient", "디더 그라디언트", "Shift+G"],
  ["contour", "자유 채우기", "D"], ["spray", "스프레이", "Shift+B"],
  ["text", "텍스트", "T"]
];

export function EditorOption({ icon, label, active, onClick, disabled, children, buttonRef }) {
  return (
    <button ref={buttonRef} type="button" title={label} aria-label={label} aria-pressed={active} onClick={onClick} disabled={disabled}
      className={`flex h-7 shrink-0 items-center justify-center gap-1 rounded border px-1.5 text-[9px] disabled:opacity-40 ${active
        ? "border-[#36A364] bg-[#303D36] text-[#EFEFEF]" : "border-[#424242] bg-[#303030] text-[#B8B8B8] hover:bg-[#3D3D3D]"}`}>
      <SpriteEditorIcon name={icon} />
      {children}
    </button>
  );
}
