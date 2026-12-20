import { useEffect, useRef } from "react";
import { SpriteEditorIcon } from "./SpriteEditorIcon";
import { spriteEffects, spriteFxGroups } from "./spriteFxSession";

export function SpriteFxMenu({ menuRef, position, onSelect }) {
  useEffect(() => { menuRef.current?.querySelector("button")?.focus(); }, [menuRef]);

  function moveFocus(event) {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    const items = [...event.currentTarget.querySelectorAll("button")];
    const index = items.indexOf(document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    event.preventDefault();
    items[next]?.focus();
  }

  return (
    <div ref={menuRef} id="sprite-effects-menu" role="menu" aria-label="효과" style={position}
      onKeyDown={moveFocus} className="absolute z-50 w-56 overflow-hidden rounded border border-[#4F4F4F] bg-[#282828] p-1 shadow-xl">
      {spriteFxGroups.map(({ label, effects }) => (
        <div key={label} role="group" aria-label={label} className="py-1 [&+&]:mt-1 [&+&]:border-t [&+&]:border-[#464646]">
          <div className="px-2 pb-1 text-[9px] font-semibold text-[#A7A7A7]">{label}</div>
          {effects.map((effect) => (
            <button key={effect.id} role="menuitem" type="button" onClick={() => onSelect(effect.id)}
              className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[11px] text-[#EFEFEF] hover:bg-[#303D36] focus-visible:bg-[#303D36]">
              <span>{effect.label}</span>
              {effect.shortcut && <kbd className="shrink-0 text-[9px] text-[#AFAFAF]">{effect.shortcut}</kbd>}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function Scope({ title, options, value, onChange }) {
  return (
    <fieldset>
      <legend className="mb-1 text-[10px] text-[#B8B8B8]">{title}</legend>
      <div className="grid grid-cols-2 gap-1">
        {options.map(([id, label]) => (
          <label key={id} className="relative cursor-pointer">
            <input type="radio" name={title} checked={value === id} onChange={() => onChange(id)} className="peer sr-only" />
            <span className="block rounded border border-[#484848] px-1 py-1 text-center text-[10px] peer-checked:border-[#5CD68D] peer-checked:bg-[#303D36] peer-focus-visible:outline">
              {label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function FxSettings({ id, options, onOption, picking, onPick }) {
  const slider = (key, label, min, max, unit = "") => (
    <label className="grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-0.5">
      <span>{label}</span>
      <output className="text-right tabular-nums text-[#B8B8B8]">{options[key]}{unit}</output>
      <input type="range" aria-label={label} min={min} max={max} value={options[key]} className="col-span-2 w-full"
        onChange={(event) => onOption(key, event.target.valueAsNumber)} />
    </label>
  );
  const toggle = (key, label) => (
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={Boolean(options[key])} onChange={(event) => onOption(key, event.target.checked)} />
      {label}
    </label>
  );
  const color = (key, label) => (
    <label className="flex items-center justify-between gap-2">
      {label}
      <input type="color" aria-label={label} value={options[key]} onChange={(event) => onOption(key, event.target.value)}
        className="h-6 w-10 cursor-pointer" />
    </label>
  );
  const select = (key, label, choices) => (
    <label className="flex items-center justify-between gap-2">
      {label}
      <select value={options[key]} onChange={(event) => onOption(key, event.target.value)} className="compact-input h-7">
        {choices.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
  );

  switch (id) {
    case "hsl": return <>{slider("hue", "색조", -180, 180, "°")}{slider("saturation", "채도", -100, 100)}{slider("lightness", "명도", -100, 100)}</>;
    case "brightness": return <>{slider("brightness", "밝기", -100, 100)}{slider("contrast", "대비", -100, 100)}</>;
    case "tint": return <>{color("color", "대상 색상")}{slider("amount", "적용량", 0, 100, "%")}{toggle("preserveLuminance", "명도 유지")}</>;
    case "replace": return <>
      {color("fromColor", "찾을 색상")}
      <button type="button" aria-pressed={picking} onClick={onPick}
        className={`flex w-full items-center gap-1.5 rounded border px-2 py-1 text-left ${picking ? "border-[#5CD68D] bg-[#303D36]" : "border-[#494949]"}`}>
        <SpriteEditorIcon name="picker" /> {picking ? "캔버스에서 원본 색상을 클릭하세요" : "캔버스에서 찾을 색상 선택"}
      </button>
      {color("toColor", "교체 색상")}{slider("tolerance", "허용 오차", 0, 100)}
    </>;
    case "outline": return <>{color("color", "외곽선 색상")}
      {select("connectivity", "연결 방식", [["4", "4방향 십자"], ["8", "8방향 대각선 포함"]])}
      {select("position", "위치", [["outside", "바깥쪽"], ["inside", "안쪽"]])}</>;
    case "blur": return <>{slider("radius", "반경", 1, 5, "px")}
      {select("mode", "모드", [["box", "Box"], ["gaussian", "Gaussian"]])}{toggle("lockAlpha", "알파 잠금")}</>;
    case "sharpen": return <>{select("mode", "모드", [["sharpen", "샤픈"], ["despeckle", "점 노이즈 제거"]])}
      {options.mode === "sharpen" && slider("strength", "강도", 10, 100, "%")}</>;
    case "shadow": return <>{slider("offsetX", "X 이동", -16, 16, "px")}{slider("offsetY", "Y 이동", -16, 16, "px")}
      {color("color", "그림자 색상")}{slider("opacity", "불투명도", 0, 100, "%")}{slider("blur", "흐릿함 (Blur)", 0, 16, "px")}</>;
    case "glow": {
      const rgb = options.color.slice(1).match(/../g).map((channel) => Number.parseInt(channel, 16));
      return <>{color("color", "발광 색상")}
        {slider("alpha", "알파", 0, 255)}
        <output className="block tabular-nums text-[#B8B8B8]">RGBA ({[...rgb, options.alpha].join(", ")})</output>
        {slider("radius", "반경", 1, 16, "px")}{slider("intensity", "강도", 10, 300, "%")}
        {select("mode", "방식", [["outer", "바깥쪽 발광"], ["both", "전체 발광"]])}</>;
    }
    default: return null;
  }
}

export function SpriteFxPanel({ session, picking, onPick, onSession, onConfirm, onCancel }) {
  const panel = useRef(null);
  const { id, options, layerScope, frameScope, selection, preview } = session;
  const effect = spriteEffects.get(id);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, [id]);

  return (
    <div ref={panel} tabIndex={-1} role="dialog" aria-label={effect.label}
      className="absolute right-2 top-[116px] z-50 grid max-h-[calc(100%-126px)] w-60 grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden rounded border border-[#505050] bg-[#282828] text-[11px] text-[#ECECEC] shadow-xl outline-none">
      <div className="flex items-center justify-between gap-2 border-b border-[#424242] px-3 py-2">
        <span className="font-semibold">{effect.label}</span>
        <button type="button" data-fx-action onClick={onCancel} title="취소 (Esc)" aria-label="취소 (Esc)"
          className="rounded p-0.5 text-[#B8B8B8] hover:bg-[#444]"><SpriteEditorIcon name="close" /></button>
      </div>
      <div className="min-h-0 space-y-2 overflow-y-auto overscroll-contain px-3 py-2">
        <Scope title="레이어 대상" value={layerScope} onChange={(value) => onSession({ layerScope: value })}
          options={[["current", "선택한 레이어"], ["all", "전체 레이어"]]} />
        <Scope title="프레임 대상" value={frameScope} onChange={(value) => onSession({ frameScope: value })}
          options={[["current", "선택한 프레임"], ["all", "전체 프레임"]]} />
        {selection && <div className="rounded bg-[#303D36] px-2 py-1 text-[10px] text-[#89D9A5]">선택 영역 내부에만 적용됨</div>}
        <FxSettings id={id} options={options} picking={picking} onPick={onPick} onOption={(key, value) =>
          onSession({ options: { [key]: value } })} />
      </div>
      <div className="flex items-center gap-2 border-t border-[#424242] px-3 py-2">
        <label className="mr-auto flex shrink-0 items-center gap-1">
          <input type="checkbox" checked={preview} onChange={(event) => onSession({ preview: event.target.checked })} /> 미리보기
        </label>
        <button type="button" data-fx-action onClick={onCancel} title="취소 (Esc)" className="secondary-button !min-h-7 !px-2">취소</button>
        <button type="button" data-fx-action onClick={onConfirm} title="적용 (Enter)" className="primary-button !min-h-7 !px-2">적용</button>
      </div>
    </div>
  );
}
