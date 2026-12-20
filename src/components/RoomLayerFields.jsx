import { Trash2, Plus } from "lucide-react";
import { SequenceNumberInput as DeferredNumberInput, SequenceColourPicker } from "./SequencePropertyFields";
import { abgrUint32ToRgba, rgbaToAbgrUint32 } from "../utils/particleColors";
import { roomEffects, customEffects, previewEffects } from "../utils/roomEffects";

const field = "field !h-7 w-full min-w-0 !px-1.5 !text-[10px]";
const label = "grid min-w-0 gap-1 text-[10px] text-[#bbb]";

export function RoomText({ value, onCommit, ...props }) {
  return <input key={value} className={field} {...props} defaultValue={value}
    onKeyDown={event => {
      if (event.key !== "Enter" && event.key !== "Escape") return;
      event.preventDefault();
      if (event.key === "Escape") event.currentTarget.value = value;
      event.currentTarget.blur();
    }}
    onBlur={event => {
      const next = event.currentTarget.value;
      event.currentTarget.value = value;
      if (next !== value) onCommit(next);
    }}/>;
}

function Colour({ value, onCommit }) {
  return <SequenceColourPicker compact value={abgrUint32ToRgba(value)} onOpen={() => {}}
    onCommit={rgba => onCommit(rgbaToAbgrUint32(rgba))}/>;
}

function Reference({ title, items, current, directory, clearable, onChange }) {
  const name = current?.name || "";
  return <label className={label}>{title}
    <select className={field} value={name} onChange={event => {
      const name = event.target.value;
      onChange(name ? { ...current, name, path: directory + "/" + name + "/" + name + ".yy" } : null);
    }}>
      {(clearable || !name) && <option value="" disabled={!clearable}>없음</option>}
      {name && !items.some(item => item.name === name) && <option value={name}>{name} · 누락</option>}
      {items.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
    </select>
  </label>;
}

export function PathFields({ layer, items, path, update }) {
  return <fieldset disabled={layer.hierarchyFrozen} className="grid min-w-0 gap-3 text-[10px] text-[#ddd]">
    <Reference title="Path" directory="paths" clearable items={items} current={layer.pathId} onChange={pathId => update({ pathId })}/>
    <div className="flex flex-wrap items-center justify-between gap-1">Path Colour
      <Colour value={layer.colour ?? 4278190335} onCommit={colour => update({ colour })}/>
    </div>
    {layer.pathId && <p className="text-[#aacdb7]">{path ? [
      "점 " + path.points.length + "개", path.closed ? "닫힘" : "열림", path.kind === 1 ? "스무스" : "직선"
    ].join(" · ") : path === null ? "패스를 찾을 수 없습니다." : "패스 불러오는 중…"}</p>}
  </fieldset>;
}

export function AssetFields({ asset, locked, sprites, sequences, update, remove }) {
  const sequence = asset.resourceType === "GMRSequenceGraphic";
  const ref = sequence ? "sequenceId" : "spriteId";
  return <fieldset disabled={locked} className="grid min-w-0 gap-2 text-[10px] text-[#ddd]">
    <div className="flex flex-wrap items-center gap-2">
      <strong className="mr-auto">{sequence ? "Sequence" : "Sprite"}</strong>
      {["frozen", "ignore"].map(key => <label key={key} className="flex items-center gap-1">
        <input type="checkbox" checked={!!asset[key]} onChange={event => update({ [key]: event.target.checked })}/>{key}
      </label>)}
      <button className="danger-button !h-6 !min-h-6 !px-1" title="에셋 삭제" onClick={remove}><Trash2 size={12}/></button>
    </div>
    <label className={label}>Name<RoomText value={asset.name} onCommit={name => update({ name: name.trim() })}/></label>
    <Reference title={ref} directory={sequence ? "sequences" : "sprites"} items={sequence ? sequences : sprites}
      current={asset[ref]} onChange={id => update({ [ref]: id })}/>
    <fieldset className="grid min-w-0 grid-cols-2 gap-1.5 disabled:opacity-60">
      {["x", "y", "scaleX", "scaleY", "rotation", "animationSpeed", "headPosition"].map((key, index) =>
        <label key={key} className={label}>{key}
          <DeferredNumberInput className={field} value={asset[key]} disabled={asset.frozen && index < 5}
            onCommit={value => update({ [key]: value })}/>
        </label>)}
      <div className={label}>Colour · Alpha
        <Colour value={asset.colour ?? 0xffffffff} onCommit={colour => update({ colour })}/>
      </div>
    </fieldset>
  </fieldset>;
}

export function EffectFields({ layer, update }) {
  const { properties = [], effectType } = layer;
  const preset = Object.hasOwn(roomEffects, effectType) || Object.hasOwn(customEffects, effectType);
  const change = (index, patch) => update({ properties: properties.map((p, i) => i === index ? { ...p, ...patch } : p) });
  let component = 0;
  return <fieldset disabled={layer.hierarchyFrozen} className="grid min-w-0 gap-2 text-[10px] text-[#ddd]">
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={!!layer.effectEnabled} onChange={event => update({ effectEnabled: event.target.checked })}/>
      이펙트 활성화
      {effectType && <span className="ml-auto text-[#aaa]">{previewEffects.has(effectType) ? "근사 미리보기 지원" : "배지만 표시"}</span>}
    </label>
    <label className={label}>프리셋 · 선택 시 속성 교체
      <select className={field} value={preset ? effectType : effectType ? "custom" : ""}
        onChange={event => {
          const type = event.target.value;
          const defaults = roomEffects[type] ?? customEffects[type] ?? [];
          update({ effectType: type || null, properties: defaults.map(p => ({ ...p })) });
        }}>
        <option value="">없음</option>
        <option value="custom" disabled>직접 입력</option>
        {[[roomEffects, "GameMaker FX"], [customEffects, "커스텀 · 프로젝트 정의 필요"]].map(([list, group]) =>
          <optgroup key={group} label={group}>{Object.keys(list).map(type => <option key={type}>{type}</option>)}</optgroup>)}
      </select>
    </label>
    <label className={label}>effectType · 속성 유지
      <RoomText value={effectType ?? ""} placeholder="직접 입력" onCommit={type => update({ effectType: type.trim() || null })}/>
    </label>
    {properties.map((p, i) => {
      component = properties[i - 1]?.name === p.name ? component + 1 : 0;
      const title = p.name + (component || properties[i + 1]?.name === p.name ? " [" + component + "]" : "");
      return <div key={i} className="grid min-w-0 gap-1 border-t border-[#484848] pt-2">
        <div className="flex items-center gap-1">
          <RoomText aria-label={"속성 이름 " + i} value={p.name} onCommit={name => change(i, { name })}/>
          <select aria-label={title + " 타입"} className={field + " !w-[74px] shrink-0"} value={p.type}
            onChange={event => {
              const type = Number(event.target.value);
              change(i, { type, value: type === 1 ? "4294967295" : type === 0 ? "0" : "" });
            }}>
            {![0, 1, 2].includes(p.type) && <option value={p.type}>{p.type}</option>}
            <option value={0}>Real</option><option value={1}>Colour</option><option value={2}>Sampler</option>
          </select>
          <button type="button" className="p-1 text-[#de9898]" title={title + " 삭제"}
            onClick={() => update({ properties: properties.filter((_, index) => index !== i) })}><Trash2 size={12}/></button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className="min-w-0 break-all text-[#b7cebc]">{title}</span>
          {p.type === 0 && Number.isFinite(Number(p.value)) ?
            <DeferredNumberInput aria-label={title} className={field + " !w-20"} value={Number(p.value)}
              onCommit={value => change(i, { value: String(value) })}/> :
            p.type === 1 ? <Colour value={p.value} onCommit={value => change(i, { value: String(value) })}/> :
            <RoomText aria-label={title} value={p.value} onCommit={value => change(i, { value })}/>}
        </div>
      </div>;
    })}
    <button type="button" className="secondary-button !h-7" onClick={() =>
      update({ properties: [...properties, { name: "g_Param", type: 0, value: "0" }] })}>
      <Plus size={12}/> Add Property
    </button>
  </fieldset>;
}
