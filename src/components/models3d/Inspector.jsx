import { useRef, useState } from "react";
import { DeferredInput } from "../DeferredInput";
import ResourceTreePicker from "../ResourceTreePicker";
import { Box, Copy, Eye, EyeOff, ImagePlus, Trash2, TriangleAlert } from "lucide-react";
import { SequenceNumberInput as DeferredNumberInput } from "../SequencePropertyFields";
import { newPart, mapping } from "./geometry";
import { curvedChart, resizePart } from "./editableMesh";

function slotIdsOf(model) {
  const ids = new Set();
  for (const key of Object.keys(model.materials ?? {})) {
    const match = /^slot(\d+)$/.exec(key);
    if (match) ids.add(Number(match[1]));
  }
  for (const part of model.parts ?? []) {
    ids.add(part.materialSlot);
    if (part.editableMesh) {
      for (const face of part.editableMesh.faces) ids.add(face.materialSlot);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

function isSlotOnlyUsedByTarget(model, slotId, targetSet, faceIds, editingPartIndex) {
  for (let i = 0; i < model.parts.length; i++) {
    const item = model.parts[i];
    if (faceIds.length > 0 && i === editingPartIndex && item.editableMesh) {
      const chosen = new Set(faceIds);
      if (item.editableMesh.faces.some((face, id) => !chosen.has(id) && face.materialSlot === slotId)) return false;
      continue;
    }
    if (faceIds.length === 0 && targetSet.has(i)) continue;
    if (item.editableMesh) {
      if (item.editableMesh.faces.some(face => face.materialSlot === slotId)) return false;
    } else if (item.materialSlot === slotId) return false;
  }
  return true;
}

function buildAssignSlotPatch(model, slot, targetIndices, faceIds, editingPartIndex) {
  const targetSet = new Set(targetIndices);
  const parts = model.parts.map((item, i) => {
    if (faceIds.length > 0) {
      if (i !== editingPartIndex || !item.editableMesh) return item;
      const chosen = new Set(faceIds);
      const faces = item.editableMesh.faces.map((face, id) => chosen.has(id) ? { ...face, materialSlot: slot } : face);
      return resizePart(item, { editableMesh: { ...item.editableMesh, faces } });
    }
    if (!targetSet.has(i)) return item;
    return resizePart(item, { materialSlot: slot });
  });
  return { parts };
}

function buildSpritePatch(model, spriteName, { targetIndices, faceIds, editingPartIndex, activeSlot, texRepeat }) {
  const clean = spriteName || "";
  const materials = { ...(model.materials ?? {}) };
  const targetSet = new Set(targetIndices);
  const ids = slotIdsOf(model);
  const activeKey = "slot" + activeSlot;
  let slot;
  const activeSprite = materials[activeKey]?.spriteName || "";
  if (clean && !activeSprite && isSlotOnlyUsedByTarget(model, activeSlot, targetSet, faceIds, editingPartIndex)) {
    slot = activeSlot;
    materials[activeKey] = {
      ...materials[activeKey],
      spriteName: clean,
      subimg: 0,
      texRepeat: Boolean(materials[activeKey]?.texRepeat || texRepeat)
    };
  } else {
    const match = ids.find(id => {
      const mat = materials["slot" + id];
      return (mat?.spriteName || "") === clean && (mat?.subimg ?? 0) === 0;
    });
    if (match !== undefined) {
      slot = match;
      if (texRepeat) {
        const key = "slot" + slot;
        materials[key] = { ...materials[key], spriteName: clean, subimg: materials[key]?.subimg ?? 0, texRepeat: true };
      }
    } else {
      const used = new Set(ids);
      slot = 0;
      while (used.has(slot)) slot++;
      if (slot > 65535) return null;
      materials["slot" + slot] = { spriteName: clean, subimg: 0, texRepeat: Boolean(texRepeat) };
    }
  }
  return { ...buildAssignSlotPatch(model, slot, targetIndices, faceIds, editingPartIndex), materials };
}

function ImageUploadButton({ label = "이미지", title = "이미지 파일로 스프라이트 생성 후 적용", onFile, className = "" }) {
  const inputRef = useRef(null);
  return <>
    <button type="button" title={title} className={className} onClick={() => inputRef.current?.click()}>
      <ImagePlus />{label}
    </button>
    <input ref={inputRef} hidden type="file" accept="image/png,image/jpeg,image/webp,image/bmp,image/gif"
      onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) onFile(file);
      }} />
  </>;
}

function Field({label,value,onCommit,min,max,integer}) {
  return <label className="m3-field">{label}
    <DeferredNumberInput aria-label={label} value={value} onCommit={onCommit}
      min={min} max={max} integer={integer} className="m3-input" />
  </label>;
}

function Toggle({value,onChange,children}) {
  return <label className="m3-check"><input type="checkbox" checked={!!value} onChange={e=>onChange(e.target.checked)} />{children}</label>;
}

function Parts({upAxis,model,change,index,select,selection,objectSelection,sprites,spriteFolders,uploadTexture,ensure3dTexture}) {
  const {parts} = model;
  const part = parts[index];
  const [texDrag,setTexDrag] = useState(false);
  const faceIds = selection.editing && selection.kind==="Face" ? selection.items : [];
  const faceSlot = part?.editableMesh?.faces?.[faceIds.at(-1)]?.materialSlot;
  const mixedSlots = faceIds.some(id=>part?.editableMesh?.faces?.[id]?.materialSlot!==faceSlot);
  const targetIndices = faceIds.length ? [index] : (selection.objects.length ? selection.objects : (index >= 0 ? [index] : []));
  const activeSlot = faceIds.length ? (faceSlot ?? part?.materialSlot ?? 0) : (part?.materialSlot ?? 0);
  const activeMat = model.materials?.["slot"+activeSlot];
  const activeSpriteName = activeMat?.spriteName || "";
  const activeSprite = sprites.get(activeSpriteName);
  const spriteList = [...sprites.values()];
  const slotIds = slotIdsOf(model);
  const targetRepeat = faceIds.length ? !!part?.texRepeat : targetIndices.some(i => parts[i]?.texRepeat);
  const targetLabel = faceIds.length
    ? `선택한 면 ${faceIds.length}개`
    : targetIndices.length > 1
      ? `선택한 파츠 ${targetIndices.length}개`
      : "현재 파츠";
  function assignFaces(materialSlot) {
    const mesh=part.editableMesh;
    const chosen=new Set(faceIds);
    const faces=mesh.faces.map((face,id)=>chosen.has(id) ? {...face,materialSlot} : face);
    update({editableMesh:{...mesh,faces}});
  }
  function applySprite(spriteName) {
    if (!part) return;
    const patch = buildSpritePatch(model, spriteName, {
      targetIndices, faceIds, editingPartIndex: index, activeSlot, texRepeat: targetRepeat
    });
    if (patch) change(patch);
    if (spriteName) void ensure3dTexture?.(spriteName);
  }
  function assignSlot(slot) {
    if (!part) return;
    change(buildAssignSlotPatch(model, slot, targetIndices, faceIds, index));
  }
  function handleTextureDrop(event) {
    const file = event.dataTransfer?.files?.[0];
    setTexDrag(false);
    if (!file) return;
    event.preventDefault();
    event.stopPropagation();
    uploadTexture?.(file, (current, spriteName) => buildSpritePatch(current, spriteName, {
      targetIndices, faceIds, editingPartIndex: index, activeSlot, texRepeat: targetRepeat
    }));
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
    <div className="m3-parts">{parts.map((item,i)=>{
      const slotMat = model.materials?.["slot"+item.materialSlot];
      const slotSprite = slotMat?.spriteName ? sprites.get(slotMat.spriteName) : null;
      return <div key={i} className="m3-line" aria-current={selection.objects.includes(i)}>
        <button title={item.visible ? "숨기기" : "보이기"} onClick={()=>update({visible:!item.visible},i)}>
          {item.visible ? <Eye/> : <EyeOff/>}
        </button>
        <button className="m3-grow" title="Shift+클릭 다중 선택" onClick={e=>select(i,e.shiftKey)}>{item.name || item.type}</button>
        {item.editableMesh && <small title="공유 정점 수">{item.editableMesh.vertices.length} V</small>}
        <span className="m3-part-slot" title={slotSprite ? `#${item.materialSlot} · ${slotSprite.name}` : `슬롯 #${item.materialSlot}`}>
          {slotSprite && <img alt="" width="14" height="14" src={"/local/sprites/"+encodeURIComponent(slotSprite.name)+"/frame/"+(slotMat?.subimg??0)+"?v="+slotSprite.mtime}/>}
          <small>#{item.materialSlot}</small>
        </span>
      </div>;
    })}</div>
    {part && <div key={index} className="m3-stack">
      <div className="m3-line">
        <DeferredInput key={index} className="m3-input m3-grow" aria-label="파츠 이름" value={part.name} onCommit={name=>update({name})}/>
        <button title="파츠 복제" onClick={()=>add({...part,name:part.name+" copy"})}><Copy/></button>
        <button title="파츠 삭제" onClick={()=>change({parts:parts.filter((_,i)=>i!==index)},
          objectSelection(parts.length>1?[Math.max(0,index-1)]:[]))}><Trash2/></button>
      </div>
      <div className={"m3-texbox m3-stack" + (texDrag ? " is-drag" : "")}
        onDragOver={e=>{if(e.dataTransfer?.types?.includes("Files")){e.preventDefault();e.stopPropagation();setTexDrag(true);}}}
        onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget))setTexDrag(false);}}
        onDrop={handleTextureDrop}>
        <div className="m3-line">
          <small className="m3-grow">텍스처 · {targetLabel}</small>
          <ImageUploadButton label="이미지" title="PNG/JPG 이미지를 스프라이트로 만들어 바로 입히기 (드래그&드롭 가능)"
            className="m3-mini-btn"
            onFile={file=>uploadTexture?.(file, (current, spriteName) => buildSpritePatch(current, spriteName, {
              targetIndices, faceIds, editingPartIndex: index, activeSlot, texRepeat: targetRepeat
            }))}/>
        </div>
        <div className="m3-line">
          <div className="m3-grow min-w-0">
            <ResourceTreePicker
              kind="sprite"
              items={spriteList}
              folders={spriteFolders}
              selectedName={activeSpriteName || null}
              defaultLabel="단색 · Sprite 없음"
              placeholder="스프라이트 선택 (슬롯 자동 지정)"
              onChange={name => applySprite(name || "")}
            />
          </div>
        </div>
        {slotIds.length > 0 && <div className="m3-swatches" role="group" aria-label="기존 텍스처 슬롯 빠른 선택">
          {slotIds.map(id=>{
            const mat = model.materials?.["slot"+id];
            const sp = mat?.spriteName ? sprites.get(mat.spriteName) : null;
            return <button key={id} type="button" className="m3-swatch" aria-pressed={activeSlot===id && !mixedSlots}
              title={sp ? `슬롯 #${id} · ${sp.name}` : `슬롯 #${id} · 단색`}
              onClick={()=>assignSlot(id)}>
              {sp
                ? <img alt="" width="18" height="18" src={"/local/sprites/"+encodeURIComponent(sp.name)+"/frame/"+(mat?.subimg??0)+"?v="+sp.mtime}/>
                : <span className="m3-swatch-blank"/>}
              <span>#{id}</span>
            </button>;
          })}
        </div>}
        <small className="m3-muted">{texDrag ? "여기에 놓아서 텍스처로 바로 입히기" : "스프라이트 선택 시 슬롯이 자동 분리·재사용됩니다."}</small>
      </div>
      <div className="m3-fields">
        {["x","y","z","width","depth","height","rotX","rotY","rotZ"].map((key,i)=>
          <Field key={key} label={part.upAxis==="+Z" ? ({width:"Width X",depth:"Depth Y",height:"Height Z"}[key]??key) : key} value={part[key]} onCommit={n=>update({[key]:n})}
            min={i>=3 && i<6 ? 0.01 : undefined}/>)}
        {["Cylinder","Sphere"].includes(part.type) && !part.editableMesh && <Field label="Segments" integer min={part.type==="Sphere"?4:3} max={part.type==="Sphere"?64:256} value={part.segments} onCommit={segments=>update({segments})}/>}
      </div>
      <div className="m3-line">
        <Toggle value={part.texRepeat} onChange={texRepeat=>update({texRepeat})}>UV 타일링</Toggle>
        {part.texRepeat && activeSprite?.width > 0 && part.texSize !== activeSprite.width && (
          <button type="button" className="m3-mini-btn ml-auto" title="Tex size를 현재 스프라이트 너비(px)에 맞춤"
            onClick={()=>update({texSize:activeSprite.width})}>
            {activeSprite.width}px 맞춤
          </button>
        )}
      </div>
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

function Transform({model,change,convertToBlock}) {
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
    {convertToBlock && <div className="m3-stack">
      <button type="button" className="m3-primary" onClick={convertToBlock}>
        <Box />게임메이커 모델로 변환
      </button>
      <small className="m3-muted">현재 변환·텍스처를 유지한 새 편집 가능(Object/Edit/UV Map) 사본을 만듭니다.</small>
    </div>}
  </>;
}

export default function Inspector({ upAxis, model, change, meshes, sprites, spriteFolders = [], enable, ensure3dTexture, index, select, selection, objectSelection, canApplySmfTextures, applySmfTextures, uploadTexture, convertToBlock }) {
  if (!model) return <div className="m3-section m3-muted">모델을 선택하면 속성을 편집할 수 있습니다.</div>;
  const spriteList = [...sprites.values()];
  const collision = model.collision ?? { enabled: true, mode: "aabb" };
  const updateCollision = patch => change({ collision: { enabled: collision.enabled !== false, mode: collision.mode === "mesh" ? "mesh" : "aabb", ...patch } });
  return <>
    <section className="m3-section m3-stack">
      {model.mode === "block" ? <Parts {...{upAxis,model,change,index,select,selection,objectSelection,sprites,spriteFolders,uploadTexture,ensure3dTexture}}/> : <Transform {...{model,change,convertToBlock}}/>}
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
        return <div key={mesh.key} className="m3-slot m3-stack"
          onDragOver={e=>{if(e.dataTransfer?.types?.includes("Files")){e.preventDefault();e.stopPropagation();}}}
          onDrop={e=>{
            const file = e.dataTransfer?.files?.[0];
            if (!file) return;
            e.preventDefault(); e.stopPropagation();
            uploadTexture?.(file, (current, spriteName) => ({
              materials: { ...current.materials, [mesh.key]: { ...mapping(current.materials, mesh), spriteName, subimg: 0 } }
            }));
          }}>
          <div className="m3-line">
            <strong className="m3-grow break-all">{mesh.name}</strong>
            <ImageUploadButton label="" title="이미지 파일로 스프라이트 생성 후 이 슬롯에 적용 (드래그&드롭 가능)"
              className="m3-mini-btn"
              onFile={file=>uploadTexture?.(file, (current, spriteName) => ({
                materials: { ...current.materials, [mesh.key]: { ...mapping(current.materials, mesh), spriteName, subimg: 0 } }
              }))}/>
          </div>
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
                onChange={name => {
                  update({spriteName: name || "", subimg: 0});
                  if (name) void ensure3dTexture?.(name);
                }}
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
            <button onClick={()=>enable(sprite.name)}>Separate Texture Page + Textures3D 적용</button>
          </div>}
          {sprite && sprite.For3D && (sprite.textureGroupId?.name || "Default") === "Default" && <div className="m3-warning">
            <span><TriangleAlert/>현재 Default 그룹에 있습니다. 3D 전용 Textures3D 그룹으로 분리하면 mipmap/autocrop 설정을 따로 관리할 수 있습니다.</span>
            <button onClick={()=>enable(sprite.name)}>Textures3D 그룹으로 이동</button>
          </div>}
        </div>;
      })}
    </section>
  </>;
}
