import { DeferredInput } from "../DeferredInput";
import ResourceTreePicker from "../ResourceTreePicker";
import { Copy, Eye, EyeOff, Trash2, TriangleAlert } from "lucide-react";
import { SequenceNumberInput as DeferredNumberInput } from "../SequencePropertyFields";
import { newPart, mapping } from "./geometry";
import { curvedChart, resizePart } from "./editableMesh";

function Field({label,value,onCommit,min,max,integer}) {
  return <label className="m3-field">{label}
    <DeferredNumberInput aria-label={label} value={value} onCommit={onCommit}
      min={min} max={max} integer={integer} className="m3-input" />
  </label>;
}

function Toggle({value,onChange,children}) {
  return <label className="m3-check"><input type="checkbox" checked={!!value} onChange={e=>onChange(e.target.checked)} />{children}</label>;
}

function Parts({upAxis,model,change,index,select,selection,objectSelection}) {
  const {parts} = model;
  const part = parts[index];
  const faceIds = selection.editing && selection.kind==="Face" ? selection.items : [];
  const faceSlot = part?.editableMesh?.faces?.[faceIds.at(-1)]?.materialSlot;
  const mixedSlots = faceIds.some(id=>part?.editableMesh?.faces?.[id]?.materialSlot!==faceSlot);
  function assignFaces(materialSlot) {
    const mesh=part.editableMesh;
    const chosen=new Set(faceIds);
    const faces=mesh.faces.map((face,id)=>chosen.has(id) ? {...face,materialSlot} : face);
    update({editableMesh:{...mesh,faces}});
  }
  function update(patch, i = index) {
    const next = parts.map((item,j) => j === i ? resizePart(item,patch) : item);
    if ("texRepeat" in patch) {
      const slots = p=>p.editableMesh ? p.editableMesh.faces.map(f=>f.materialSlot) : [p.materialSlot];
      const repeats = new Set(next.filter(p=>p.visible && p.texRepeat).flatMap(slots));
      const materials = {...model.materials};
      for (const id of new Set(slots(part))) {
        const slot="slot"+id;
        materials[slot]={...materials[slot],texRepeat:repeats.has(id)};
      }
      change({parts:next,materials});
    } else if (patch.visible===false && selection.objects.includes(i)) {
      change({parts:next},objectSelection(selection.objects.filter(id=>id!==i)));
    } else change({parts:next});
  }
  function add(item) {
    change({parts:[...parts,item]},objectSelection([parts.length]));
    requestAnimationFrame(()=>document.querySelector(".m3-parts [aria-current=true]")?.scrollIntoView({block:"nearest",inline:"nearest"}));
  }
  return <>
    <h3>Block Builder <small>{parts.length}</small></h3>
    <div className="m3-line m3-add">
      {["Box","Plane","Ramp","Cylinder","Sphere"].map(type=><button key={type} onClick={()=>add(newPart(type,parts.length,upAxis))}>+ {type}</button>)}
    </div>
    <div className="m3-parts">{parts.map((item,i)=>
      <div key={i} className="m3-line" aria-current={selection.objects.includes(i)}>
        <button title={item.visible ? "숨기기" : "보이기"} onClick={()=>update({visible:!item.visible},i)}>
          {item.visible ? <Eye/> : <EyeOff/>}
        </button>
        <button className="m3-grow" title="Shift+클릭 다중 선택" onClick={e=>select(i,e.shiftKey)}>{item.name || item.type}</button>
        {item.editableMesh && <small title="공유 정점 수">{item.editableMesh.vertices.length} V</small>}
        <small>#{item.materialSlot}</small>
      </div>)}</div>
    {part && <div key={index} className="m3-stack">
      <div className="m3-line">
        <DeferredInput key={index} className="m3-input m3-grow" aria-label="파츠 이름" value={part.name} onCommit={name=>update({name})}/>
        <button title="파츠 복제" onClick={()=>add({...part,name:part.name+" copy"})}><Copy/></button>
        <button title="파츠 삭제" onClick={()=>change({parts:parts.filter((_,i)=>i!==index)},
          objectSelection(parts.length>1?[Math.max(0,index-1)]:[]))}><Trash2/></button>
      </div>
      <div className="m3-fields">
        {["x","y","z","width","depth","height","rotX","rotY","rotZ"].map((key,i)=>
          <Field key={key} label={part.upAxis==="+Z" ? ({width:"Width X",depth:"Depth Y",height:"Height Z"}[key]??key) : key} value={part[key]} onCommit={n=>update({[key]:n})}
            min={i>=3 && i<6 ? 0.01 : undefined}/>)}
        {["Cylinder","Sphere"].includes(part.type) && !part.editableMesh && <Field label="Segments" integer min={part.type==="Sphere"?4:3} max={part.type==="Sphere"?64:256} value={part.segments} onCommit={segments=>update({segments})}/>}
      </div>
      <Toggle value={part.texRepeat} onChange={texRepeat=>update({texRepeat})}>UV 타일링</Toggle>
      {!part.editableMesh && ["Sphere","Cylinder"].includes(part.type) && <small className="m3-muted">
        {part.type==="Sphere" ? "구면" : "원통 측면"} · {part.texRepeat
          ? "둘레 "+curvedChart(part).u+"회 반복 (이음새 맞춤)"
          : "한 바퀴에 텍스처 1장"}
      </small>}
      <div className="m3-fields">
        <Field label="Tex size" min={0.01} value={part.texSize} onCommit={texSize=>update({texSize})}/>
        <Field label="Min T" min={0} max={0.49} value={part.minT} onCommit={minT=>update({minT})}/>
        {faceIds.length ? <Field label="Face Slot" integer min={0} max={65535}
          value={faceSlot} onCommit={assignFaces}/> :
          <Field label="Slot" integer min={0} max={65535} value={part.materialSlot} onCommit={materialSlot=>update({materialSlot})}/>}
      </div>
      {mixedSlots ? <button onClick={()=>assignFaces(faceSlot)}>선택한 {faceIds.length}개 면을 슬롯 {faceSlot}로 통일</button>
        : faceIds.length>0 ? <small>선택한 {faceIds.length}개 면에 적용</small>
        : part.editableMesh?.faces.some(f=>f.materialSlot!==part.materialSlot) &&
          <button onClick={()=>update({materialSlot:part.materialSlot})}>모든 면을 슬롯 {part.materialSlot}로 통일</button>}
    </div>}
  </>;
}

function Transform({model,change}) {
  const options = model.transform;
  const update = patch => change({transform:{...options,...patch}});
  return <>
    <h3>Import Transform</h3>
    <small className="break-all">{model.files.map(f=>f.name).join(" · ")}</small>
    <Field label="Scale" value={options.scale ?? 1} min={0.000001} onCommit={scale=>update({scale})}/>
    <Toggle value={options.yUp} onChange={yUp=>update({yUp})}>Y-up → GM ({options.upAxis==="+Z"?"+Z Up, −Y Front":"−Y Up, −Z Front"})</Toggle>
    <Toggle value={options.flipV} onChange={flipV=>update({flipV})}>Flip V</Toggle>
    <small>노멀 재계산</small>
    <div className="m3-line">{["original","flat","smooth"].map((normals,i) =>
      <button key={normals} aria-pressed={(options.normals??"original")===normals}
        onClick={()=>update({normals})}>{["Original","Flat","Smooth"][i]}</button>)}</div>
  </>;
}

export default function Inspector({ upAxis, model, change, meshes, sprites, spriteFolders = [], enable, index, select, selection, objectSelection, canApplySmfTextures, applySmfTextures }) {
  if (!model) return <div className="m3-section m3-muted">모델을 선택하면 속성을 편집할 수 있습니다.</div>;
  const spriteList = [...sprites.values()];
  const collision = model.collision ?? { enabled: true, mode: "aabb" };
  const updateCollision = patch => change({ collision: { enabled: collision.enabled !== false, mode: collision.mode === "mesh" ? "mesh" : "aabb", ...patch } });
  return <>
    <section className="m3-section m3-stack">
      {model.mode === "block" ? <Parts {...{upAxis,model,change,index,select,selection,objectSelection}}/> : <Transform {...{model,change}}/>}
    </section>
    <section className="m3-section m3-stack">
      <h3>Collision</h3>
      <Toggle value={collision.enabled !== false} onChange={enabled=>updateCollision({enabled})}>충돌 사용 (기본값)</Toggle>
      <label className="m3-field">충돌 형태
        <select aria-label="충돌 형태" className="m3-input" disabled={collision.enabled === false}
          value={collision.mode === "mesh" ? "mesh" : "aabb"}
          onChange={e=>updateCollision({mode:e.target.value})}>
          <option value="aabb">AABB (박스)</option>
          <option value="mesh">Mesh (정밀)</option>
        </select>
      </label>
      <small className="m3-muted">룸 3D 배치 시 기본 충돌 값으로 적용됩니다. 자체 충돌 로직 사용 시 끄세요.</small>
    </section>
    <section className="m3-section m3-stack">
      <h3>Submeshes &amp; GM Sprite <small>{meshes.length}</small></h3>
      {canApplySmfTextures && <button onClick={applySmfTextures}>내장 텍스처 자동 적용</button>}
      {meshes.map(mesh=>{
        const props = mapping(model.materials,mesh);
        const sprite = sprites.get(props.spriteName);
        const update = patch => change({materials:{...model.materials,[mesh.key]:{...props,...patch}}});
        return <div key={mesh.key} className="m3-slot m3-stack">
          <strong className="break-all">{mesh.name}</strong>
          <div className="m3-line">
            {sprite && <img alt="" width="28" height="28" style={{imageRendering:"pixelated",objectFit:"contain"}} className="shrink-0 rounded-[2px] border border-[#454545] bg-[#171717]" src={"/local/sprites/"+encodeURIComponent(sprite.name)+"/frame/"+props.subimg+"?v="+sprite.mtime}/>}
            <div className="m3-grow min-w-0">
              <ResourceTreePicker
                kind="sprite"
                items={spriteList}
                folders={spriteFolders}
                selectedName={props.spriteName || null}
                defaultLabel="단색 · Sprite 없음"
                placeholder="스프라이트 또는 폴더 검색"
                onChange={name => update({spriteName: name || "", subimg: 0})}
              />
            </div>
          </div>
          <div className="m3-line">
            <Field label="Subimg" integer min={0} max={Math.max(0,(sprite?.frameCount??1)-1)} value={props.subimg} onCommit={subimg=>update({subimg})}/>
            <Toggle value={props.texRepeat} onChange={texRepeat=>update({texRepeat})}>Texture Repeat</Toggle>
          </div>
          {mesh.repeat && !props.texRepeat && <div className="m3-warning">
            <span><TriangleAlert/>{model.mode === "import" ? "UV가 0~1 범위를 벗어납니다. 반복하려면 Texture Repeat도 켜세요." : "파츠에 UV 타일링이 켜져 있습니다. 반복하려면 Texture Repeat도 켜세요."}</span>
          </div>}
          {sprite && !sprite.For3D && <div className="m3-warning">
            <span><TriangleAlert/>{props.texRepeat ? "반복 사용 시 텍스처가 섞일 수 있습니다." : "아틀라스 UV가 다를 수 있습니다."}</span>
            <button onClick={()=>enable(sprite.name)}>Separate Texture Page 활성화</button>
          </div>}
        </div>;
      })}
    </section>
  </>;
}
