export const TILE_DRAW_TOOLS = [
  { id: "brush", label: "브러시", shortLabel: "Brush", key: "B" },
  { id: "eraser", label: "지우개", shortLabel: "Erase", key: "E" },
  { id: "fill", label: "채우기", shortLabel: "Fill", key: "F" },
  { id: "line", label: "직선", shortLabel: "Line", key: "L" },
  { id: "rectangle", label: "사각형", shortLabel: "Rect", key: "R" },
  { id: "select", label: "영역 선택", shortLabel: "Select", key: "S" },
  { id: "picker", label: "스포이드", shortLabel: "Picker", key: "I" },
  { id: "autotile", label: "오토타일", shortLabel: "Auto", key: "A" }
];

export default function TileDrawToolsPanel({
  activeTool,
  onToolChange,
  includeExtraTools = false,
  mirror = false,
  flip = false,
  rotate = false,
  onToggleMirror,
  onToggleFlip,
  onToggleRotate,
  compact = false
}) {
  const baseTools = includeExtraTools
    ? TILE_DRAW_TOOLS
    : TILE_DRAW_TOOLS.filter((tool) => ["brush", "eraser", "fill", "rectangle", "picker"].includes(tool.id));

  return (
    <div className="shrink-0 space-y-1 whitespace-nowrap">
      <div className={`grid gap-1 ${includeExtraTools ? "grid-cols-4" : "grid-cols-5"}`}>
        {baseTools.map((tool) => (
          <button
            key={tool.id}
            type="button"
            title={`${tool.label} (${tool.key})`}
            className={`secondary-button min-h-7 h-7 whitespace-nowrap ${compact ? "px-0 text-[8px]" : "!px-1 text-[9px]"} ${activeTool === tool.id ? "!border-[#65A879] !bg-[#365942] !text-[#CDEBD5]" : ""}`}
            onClick={() => onToolChange(tool.id)}
          >
            {compact ? tool.shortLabel : tool.label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-1 whitespace-nowrap">
        {[
          { id: "mirror", label: "좌우 반전", key: "X", active: mirror, toggle: onToggleMirror },
          { id: "flip", label: "상하 반전", key: "Y", active: flip, toggle: onToggleFlip },
          { id: "rotate", label: "90° 회전", key: "Z", active: rotate, toggle: onToggleRotate }
        ].map((transform) => (
          <button
            key={transform.id}
            type="button"
            title={`${transform.label} (${transform.key})`}
            className={`secondary-button h-7 min-h-7 whitespace-nowrap ${compact ? "px-0 text-[8px]" : "!px-1 text-[9px]"} ${transform.active ? "!border-[#65A879] !bg-[#365942] !text-[#CDEBD5]" : ""}`}
            onClick={() => transform.toggle?.()}
          >
            {transform.label}
          </button>
        ))}
      </div>
    </div>
  );
}
