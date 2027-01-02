import { useState } from "react";
import { Box, Camera, Check, Copy, Trash2 } from "lucide-react";
import { SequenceNumberInput as DeferredNumberInput } from "../SequencePropertyFields";
import ModelPreviewThumb from "../models3d/ModelPreviewThumb";
import { PROP, CAMERA, valuesOf, isCamera } from "./instances";

export function Palette3D({models, runtime, placement, choose, onOpenModel, search, upAxis}) {
  const installed = name => runtime?.resources.find(r=>r.name===name)?.installed;
  const ready = installed("scr_gma_3d") && installed(PROP);
  const cameraReady = installed("scr_gma_3d") && installed(CAMERA);
  const row = "flex w-full items-center gap-2 rounded border px-2 py-1.5 text-left text-[11px] disabled:opacity-45 hover:bg-[#38443e] ";
  const style = selected => row+(selected?"border-[#53ad81] bg-[#284638] text-[#b6f5ca]":"border-[#454545] bg-[#333] text-[#ddd]");
  return <div className="space-y-1">
    {runtime && (!ready || !cameraReady) && <p className="rounded bg-[#483821] p-2 text-[10px] text-[#ffd499]">
      3D Models 탭에서 {ready ? "카메라 오브젝트 포함을 선택해 업데이트하세요." : "런타임과 프롭을 설치하세요."}
    </p>}
    <button disabled={!cameraReady} className={style(placement?.camera)}
      onClick={()=>choose(placement?.camera ? null : {camera:true})}><Camera size={14}/>+ Place 3D Camera</button>
    <p className="py-1 text-[10px] text-[#aaa]">{placement ? "클릭으로 배치 · Esc 해제" : "컴파일된 모델"}</p>
    {!models.size && <p className="text-[11px] text-[#ccc]">3D Models 탭에서 .gmvb를 컴파일하세요.</p>}
    {[...models.values()].filter(m=>m.name.toLowerCase().includes(search.trim().toLowerCase())).map(m=>
      <button key={m.name} className={style(placement?.model===m.name)} disabled={!ready}
        title="클릭: 배치 선택 · 더블클릭: 3D Models 탭에서 열기"
        onClick={()=>choose(placement?.model===m.name ? null : {model:m.name})}
        onDoubleClick={()=>onOpenModel?.(m.name)}>
        <ModelPreviewThumb name={m.name} model={m} upAxis={upAxis || runtime?.upAxis || "+Z"} size={28} />
        <span className="min-w-0 flex-1 truncate">{m.name}</span>
        {(!m.registered || m.state==="stale") && <small className="text-amber-300">{!m.registered?"미등록":"변경됨"}</small>}
      </button>)}
  </div>;
}

export function SpatialInspector({zUp,instance,models,objectMap,update,disabled,room,view,surfaceReady,colliderReady}) {
  const camera = isCamera(instance);
  const values = {...instance,...valuesOf(instance,zUp,objectMap)};
  const objMeta = instance?.objectId?.name && objectMap
    ? (typeof objectMap.get === "function" ? objectMap.get(instance.objectId.name) : objectMap[instance.objectId.name])
    : null;
  const isCustom3d = !camera && instance.objectId?.name !== PROP;
  const hasCollider = instance.objectId?.name === PROP || Boolean(objMeta?.model3dDefaults?.propertyOwners?.collider);
  const effectiveColliderReady = isCustom3d ? hasCollider : colliderReady;
  const fields = camera ? ["x","y","z","yaw","pitch","fov","znear","zfar"] :
    ["x","y","z","rotX","rotY","rotation","scaleX","scaleY","scaleZ"];
  const names = {x:"X",y:"Y",z:"Z",rotX:"Rot X",rotY:"Rot Y",rotation:"Rot Z",scaleX:"Scale X",scaleY:"Scale Y",scaleZ:"Scale Z"};
  const ranges = {pitch:[-89.99,89.99],fov:[1,179],znear:[0.001],zfar:[0.002]};
  function frameRoom() {
    const {Width:w,Height:h}=room;
    const aspect=view?.visible && view.wview>0 && view.hview>0 ? view.wview/view.hview : w/h;
    const halfFov=Math.max(1,Math.min(179,values.fov))*Math.PI/360;
    const distance=Math.ceil(Math.max(values.znear+1,Math.max(h,w/aspect)*0.525/Math.tan(halfFov)));
    update({x:w/2,y:h/2,z:zUp?distance:-distance,yaw:zUp?0:180,pitch:zUp?-89.99:0,zfar:Math.max(values.zfar,distance+1)});
  }
  return <fieldset className="space-y-1.5" disabled={disabled}>
    <legend className="text-[11px] font-bold text-[#a5dfcd]">{camera?"3D Camera":(isCustom3d?"3D 오브젝트 인스턴스":"3D Transform & Model")}</legend>
    {camera && <button type="button" className="secondary-button !h-7 !min-h-7 w-full justify-center !px-2 !text-[11px]"
      title={zUp?"카메라를 룸 중앙 위쪽(+Z)으로 이동해 전체 룸을 봅니다":"카메라를 룸 중앙 앞쪽(-Z)으로 이동해 전체 룸을 봅니다"} onClick={frameRoom}>{zUp?"룸 위에서 맞춤":"룸 정면 맞춤"}</button>}
    {!camera && <label className="flex items-center gap-2 text-[10px] text-[#bbb]">
      <span className="shrink-0">Model</span>
      <select className="field !h-7 min-w-0 flex-1 !px-1.5 !text-[11px]" value={values.model} onChange={e=>update({model:e.target.value})}>
        <option value="">없음 (w×h×32 블럭)</option>
        {values.model && !models.has(values.model) && <option value={values.model}>{values.model} (미빌드)</option>}
        {[...models.keys()].map(name=><option key={name}>{name}</option>)}
      </select></label>}
    {hasCollider && <div className="space-y-1.5">
      <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-[#ddd]">
        <input className="accent-[#479e71]" type="checkbox" disabled={!effectiveColliderReady}
          checked={values.collider !== "none"}
          onChange={e=>update({collider: e.target.checked ? (models.get(values.model)?.collision?.mode === "mesh" ? "mesh" : "aabb") : "none"})}/>
        충돌 사용
      </label>
      <label className="flex items-center gap-2 text-[10px] text-[#bbb]">
        <span className="shrink-0">Collider</span>
        <select className="field !h-7 min-w-0 flex-1 !px-1.5 !text-[11px]" disabled={!effectiveColliderReady || values.collider === "none"}
          value={values.collider === "none" ? (models.get(values.model)?.collision?.mode === "mesh" ? "mesh" : "aabb") : values.collider}
          onChange={e=>update({collider:e.target.value})}>
          <option value="aabb">AABB</option>
          <option value="mesh">Mesh</option>
        </select></label>
    </div>}
    {instance.objectId?.name===PROP && !colliderReady &&
      <p className="text-[10px] text-amber-300">3D Models에서 런타임을 최신 버전으로 업데이트하세요.</p>}
    <div className="grid grid-cols-3 gap-1.5">
      {fields.map(key=><label key={key} className="min-w-0 text-[10px] text-[#bbb]">{names[key]??key}
        <DeferredNumberInput className="field mt-0.5 !h-7 !w-full !px-1.5 !text-[11px]" aria-label={names[key]??key}
          value={values[key]} min={ranges[key]?.[0]} max={ranges[key]?.[1]} onCommit={v=>update({[key]:v})}/>
      </label>)}
    </div>
    {camera && <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[#ddd]">
      <label className="flex cursor-pointer items-center gap-1"><input className="accent-[#479e71]" type="checkbox" checked={values.autoApply} disabled={values.useSurface}
        onChange={e=>update({autoApply:e.target.checked})}/>autoApply</label>
      <label className="flex cursor-pointer items-center gap-1"><input className="accent-[#479e71]" type="checkbox" checked={values.useSurface} disabled={!surfaceReady}
        onChange={e=>update({useSurface:e.target.checked})}/>useSurface</label>
      {!surfaceReady ? <span className="text-amber-300">서피스는 3D Models에서 카메라 포함 v3 업데이트 후 사용할 수 있습니다.</span>
        : values.useSurface && <span className="text-[#a5dfcd]">2D 뷰를 유지하고 별도 서피스에 렌더링합니다.</span>}
    </div>}
  </fieldset>;
}

const DEFAULT_OBJECT_MAPPING = {
  model: "",
  offsetX: 0, offsetY: 0, offsetZ: 0,
  rotX: 0, rotY: 0, rotZ: 0,
  scaleX: 1, scaleY: 1, scaleZ: 1,
  showBounds: true,
  tileRepeat: false,
  tileSize: 16
};

export function ObjectModelMappingInspector({ objectName, mapping, models, onSave, disabled }) {
  const [copied, setCopied] = useState(false);
  if (!objectName) return null;
  const active = mapping?.model ? { ...DEFAULT_OBJECT_MAPPING, ...mapping } : null;

  const update = patch => {
    const next = { ...(active ?? DEFAULT_OBJECT_MAPPING), ...patch };
    if (!next.model) onSave(objectName, null);
    else onSave(objectName, next);
  };

  const copySnippet = async () => {
    if (!active?.model) return;
    const snippet = [
      `// Create Event (${objectName})`,
      `gma_model = gma_3d_model_get("${active.model}", false);`,
      ``,
      `// Draw Event (${objectName})`,
      `if (is_struct(gma_model)) {`,
      `    gma_model.submit(x + (${active.offsetX}), y + (${active.offsetY}), ${active.offsetZ}, ${active.rotX}, ${active.rotY}, image_angle + (${active.rotZ}), image_xscale * (${active.scaleX}), image_yscale * (${active.scaleY}), ${active.scaleZ});`,
      `}`
    ].join("\n");
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context.
    }
  };

  return <fieldset className="mt-2 space-y-1.5 border-t border-[#404040] pt-2" disabled={disabled}>
    <legend className="px-0.5 text-[10px] font-bold text-[#9de6bb]">3D 모델 미리보기 매핑</legend>
    <p className="text-[9px] leading-snug text-[#9e9e9e]">
      <code>{objectName}</code>의 자체 충돌·<code>.yy</code>/<code>.gml</code>은 보존하고 룸 3D 뷰포트에만 모델을 연결합니다.
    </p>
    <div className="flex items-center gap-1">
      <select aria-label="매핑할 3D 모델" className="field !h-7 min-w-0 flex-1 !px-1.5 !text-[10px]"
        value={active?.model ?? ""} onChange={e => update({ model: e.target.value })}>
        <option value="">매핑 없음</option>
        {active?.model && !models.has(active.model) && <option value={active.model}>{active.model} (미빌드)</option>}
        {[...models.keys()].map(name => <option key={name} value={name}>{name}</option>)}
      </select>
      {active && <button type="button" onClick={() => onSave(objectName, null)}
        title="매핑 해제" aria-label="매핑 해제"
        className="secondary-button !h-7 !min-h-7 !w-7 shrink-0 !px-0">
        <Trash2 size={12} />
      </button>}
    </div>
    {active && <>
      <label className="flex cursor-pointer items-center gap-1.5 text-[9px] text-[#cfcfcf]">
        <input className="accent-[#479e71]" type="checkbox" checked={active.showBounds !== false} onChange={e => update({ showBounds: e.target.checked })} />
        원본 박스 와이어프레임 함께 보기
      </label>
      <div className="flex items-center gap-2 text-[9px] text-[#cfcfcf]">
        <label className="flex cursor-pointer items-center gap-1.5">
          <input className="accent-[#479e71]" type="checkbox" checked={active.tileRepeat === true} onChange={e => update({ tileRepeat: e.target.checked })} />
          텍스처 타일 반복 (World UV)
        </label>
        {active.tileRepeat === true && (
          <label className="ml-auto flex items-center gap-1 text-[9px] text-[#aaa]">
            <span>Tile</span>
            <DeferredNumberInput min={1} className="field !h-5 !w-12 !px-1 !text-[10px]"
              aria-label="Tile Size" value={active.tileSize ?? 16} onCommit={v => update({ tileSize: Math.max(1, v) })} />
          </label>
        )}
      </div>
      <div className="grid grid-cols-3 gap-1">
        {[
          ["offsetX", "Off X"], ["offsetY", "Off Y"], ["offsetZ", "Off Z"],
          ["rotX", "Rot X"], ["rotY", "Rot Y"], ["rotZ", "Rot Z"],
          ["scaleX", "Scl X"], ["scaleY", "Scl Y"], ["scaleZ", "Scl Z"]
        ].map(([key, label]) => (
          <label key={key} className="min-w-0 text-[9px] text-[#aaa]">{label}
            <DeferredNumberInput className="field mt-0.5 !h-6 !w-full !px-1 !text-[10px]"
              aria-label={label} value={active[key]} onCommit={v => update({ [key]: v })} />
          </label>
        ))}
      </div>
      <button type="button" onClick={copySnippet}
        className="secondary-button !h-7 !min-h-7 w-full justify-center text-[10px]">
        {copied ? <><Check size={12} /> GML 스니펫 복사됨</> : <><Copy size={12} /> Draw GML 스니펫 복사</>}
      </button>
    </>}
  </fieldset>;
}
