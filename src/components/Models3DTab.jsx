import { useWorkspaceSave } from "../utils/useAutoSaveResource";
import { useEffect, useRef, useState } from "react";
import { Box, Check, ChevronLeft, ChevronRight, Copy, FileUp, Focus, Globe, Hammer, LayoutGrid, Plus, Redo2, RefreshCw, Save, Trash2, Undo2 } from "lucide-react";
import { DeferredInput } from "./DeferredInput";
import PanelResizeHandle from "./PanelResizeHandle";
import Inspector from "./models3d/Inspector";
import PartBooleanPanel from "./models3d/PartBooleanPanel";
import SimplifyParts from "./models3d/SimplifyParts";
import ModelPreviewThumb from "./models3d/ModelPreviewThumb";
import UvEditorModal from "./models3d/UvEditorModal";
import Viewport from "./models3d/Viewport";
import useModels from "./models3d/useModels";
import "./models3d/studio.css";

const switches = {wireframe:"Wireframe", normals:"Normals", bounds:"Bounds", grid:"Grid", lit:"Lit"};
const labels = {missing:"미빌드",stale:"변경됨",built:"빌드 완료"};
const empty = {};

function Runtime({runtime,install}) {
  const [camera,setCamera] = useState(false);
  const hasCamera = runtime?.resources.find(r=>r.name==="obj_gma_3d_camera")?.installed;
  const includeCamera = !!hasCamera || camera;
  const ready = runtime?.resources.every(r=>r.current || (!includeCamera && r.name==="obj_gma_3d_camera"));
  const target = runtime?.version ?? 5;
  const previous = runtime?.resources.find(r=>r.installed && r.version && r.version<target)?.version;
  return <details className="m3-section" open={!ready}>
    <summary>GMA 3D Runtime <small>{ready ? "설치됨 " : ""}v{target} {runtime?.upAxis} Up</small></summary>
    <div className="m3-stack">
      {previous && <strong className="m3-warning">업데이트 필요 (v{previous} → v{target})</strong>}
      {runtime?.resources.map(item=><div className="m3-line" key={item.name} title={item.error || item.name}>
        <code className="m3-grow !whitespace-normal break-all">{item.name}</code>
        <small className={item.current ? "m3-green" : ""}>{item.error ? "오류" : item.current ? "v"+item.version : item.installed ? "업데이트" : "미설치"}</small>
      </div>)}
      <label className="m3-check"><input type="checkbox" checked={includeCamera} disabled={!!hasCamera} onChange={event=>setCamera(event.target.checked)}/>카메라 오브젝트 포함</label>
      <button disabled={!runtime} onClick={()=>install(includeCamera)}>{previous ? "v"+target+"로 업데이트":"런타임 설치 / 업데이트"}</button>
    </div>
  </details>;
}

function Resize({side,width,change}) {
  const initial = side === "left" ? 236 : 286;
  return <PanelResizeHandle direction={side} width={width} defaultWidth={initial}
    label={side === "left" ? "모델 목록 너비" : "인스펙터 너비"} minWidth={side === "left"?200:245}
    maxWidth={520} onWidthChange={n=>{change(n);try { localStorage.setItem("gm3d."+side,String(n)); } catch {}}}/>;
}

export default function Models3DTab({active,flushRef,openRequest}) {
  const toolRef = useRef(null);
  const resetRef = useRef(null), file = useRef(null), dialog = useRef(null);
  const editor = useModels(active,flushRef,resetRef);
  useWorkspaceSave(() => flushRef?.current?.() ?? editor.flush(), !editor.model ? "idle" :
    editor.status.endsWith("실패") ? "error" : editor.status === "빌드 중..." ? "saving" :
    editor.status === "저장 및 빌드됨" ? "saved" : "dirty");
  const {model,models,meshes,sprites,busy,error,message,selection} = editor;
  const block = model?.mode==="block";
  const {editing,kind,items,objects} = selection;
  const [left,setLeft] = useState(()=>{ try { return Math.min(520,Math.max(200,Number(localStorage.getItem("gm3d.left")) || 236)); } catch { return 236; } });
  const [right,setRight] = useState(()=>{ try { return Math.min(520,Math.max(245,Number(localStorage.getItem("gm3d.right")) || 286)); } catch { return 286; } });
  const [library,showLibrary] = useState(true), [inspector,showInspector] = useState(true);
  const [options,setOptions] = useState({wireframe:false,normals:false,bounds:false,grid:true,lit:true});
  const [space,setSpace] = useState(()=>{
    try { return localStorage.getItem("gm3d.space")==="local" ? "local" : "world"; }
    catch { return "world"; }
  });
  const toggleSpace = () => setSpace(prev=>{
    const next=prev==="local" ? "world" : "local";
    try { localStorage.setItem("gm3d.space",next); } catch {}
    return next;
  });
  const [uvOpen,setUvOpen] = useState(false);
  const [draft,setDraft] = useState({});
  const [filter,setFilter] = useState("");
  const [dragging,setDragging] = useState(false);
  const vertices = meshes.reduce((n,m)=>n+m.geometry.attributes.position.count,0);
  const handledOpenNonceRef = useRef(null);
  useEffect(()=>{
    if (!openRequest?.name || !openRequest?.nonce) return;
    if (handledOpenNonceRef.current === openRequest.nonce) return;
    if (busy) return;
    if (!models.some(m=>m.name===openRequest.name)) return;
    handledOpenNonceRef.current = openRequest.nonce;
    void editor.open(openRequest.name);
  },[openRequest,models,busy,editor]);

  useEffect(()=>{
    if (!active || !library || !model?.name) return;
    const list = document.querySelector(".m3-list [aria-current=true]");
    if (list) list.scrollIntoView({block:"nearest",inline:"nearest"});
  },[active,library,model?.name,models.length]);

  function begin(files,copyFrom) {
    if (busy || dialog.current.open || (files && !files.length)) return;
    const primary = files && [...files].find(f=>/\.(glb|gltf|obj|fbx|smf|blend)$/i.test(f.name));
    const name = copyFrom ? copyFrom+"_copy" : primary?.name.replace(/\.[^.]+$/,"").replace(/[^\p{L}\d_ -]/gu,"_") || "model_"+(models.length+1);
    setDraft({name,files:files && [...files],copyFrom});
    dialog.current.showModal();
    requestAnimationFrame(()=>dialog.current?.querySelector("input")?.select());
  }
  async function create(event) {
    event.preventDefault();
    if (await editor.create(draft.name.trim(),draft.files,draft.copyFrom)) {
      dialog.current.close();
      setFilter("");
      showInspector(true);
    }
  }

  return <div className="m3" onDragOver={event=>{
    if (event.target.closest?.(".m3-texbox,.m3-slot")) {setDragging(false);return;}
    if (event.dataTransfer.types.includes("Files")) {event.preventDefault();setDragging(true);}
  }} onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget))setDragging(false);}}
    onDrop={event=>{event.preventDefault();setDragging(false);begin(event.dataTransfer.files);}}>
    <div className="m3-top m3-line">
      <button title="모델 목록" aria-pressed={library} onClick={()=>showLibrary(!library)}><ChevronLeft/> Models</button>
      {model ? (
        <DeferredInput
          key={model.name}
          className="m3-title-input m3-grow"
          aria-label="모델 이름"
          title={model.name+".gmvb · 클릭해서 이름 수정 (Enter 확정, Esc 취소)"}
          maxLength={80}
          disabled={busy}
          value={model.name}
          onCommit={nextName=>editor.rename(nextName)}
        />
      ) : (
        <strong className="m3-grow" title="3D Models">3D Models</strong>
      )}
      <small role="status" className={editor.status==="저장 및 빌드됨"?"m3-green":editor.status.endsWith("실패")?"m3-warning":""}>
        {busy && editor.status!=="빌드 중..." ? "처리 중…" : editor.status}
      </small>
      <button title="저장 및 빌드 (Ctrl+S)" disabled={!model || busy} onClick={()=>editor.flush()}><Save/></button>
      <button title=".gmvb 재빌드" aria-label=".gmvb 재빌드" disabled={!vertices || busy || editor.status==="빌드 중..."} onClick={editor.compile}><Hammer/></button>
      <button title="실행 취소 (Ctrl+Z)" disabled={!editor.undo || busy} onClick={()=>editor.history(false)}><Undo2/></button>
      <button title="다시 실행 (Ctrl+Y)" disabled={!editor.redo || busy} onClick={()=>editor.history(true)}><Redo2/></button>
      <button title="인스펙터" aria-pressed={inspector} onClick={()=>showInspector(!inspector)}>Inspector <ChevronRight/></button>
    </div>
    {error || message ? <div role={error?"alert":"status"} className={error?"m3-error":"m3-success"}>{error || message}</div> : null}
    <div className="m3-scroll">
      <div className="m3-layout" style={{minWidth: 300+(library?left+6:0)+(inspector?right+6:0)}}>
        {library && <>
          <fieldset className="m3-side" style={{width:left}} disabled={busy}>
            <Runtime runtime={editor.runtime} install={editor.install}/>
            <section className="m3-section m3-stack">
              <div className="m3-line"><h3 className="m3-grow">3D Models <small>{models.length}</small></h3>
                <button title="목록 새로고침" onClick={editor.reload}><RefreshCw/></button></div>
              <button onClick={()=>begin()}><Plus/>New Block Model</button>
              <button onClick={()=>file.current.click()}><FileUp/>Import 3D File</button>
              <input ref={file} hidden type="file" multiple accept=".glb,.gltf,.bin,.obj,.mtl,.fbx,.smf,.blend,image/*"
                onChange={e=>{begin(e.target.files);e.target.value="";}}/>
              <input className="m3-input" type="search" placeholder="모델 검색" value={filter} onChange={e=>setFilter(e.target.value)}/>
              <div className="m3-list">
                {models.filter(m=>m.name.toLowerCase().includes(filter.toLowerCase())).map(row=>
                  <div className="m3-line" key={row.name} aria-current={row.name===model?.name}>
                    <button className="m3-grow !flex !items-center !justify-start !gap-2" title={row.name} disabled={!row.source}
                      onClick={()=>editor.open(row.name)}>
                      <ModelPreviewThumb name={row.name} model={row} upAxis={editor.runtime?.upAxis || "+Z"} size={28} />
                      <div className="min-w-0 flex-1 text-left">
                        <span>{row.name}</span>
                        <small className={row.state==="built" && row.registered ? "m3-green" : ""}>
                          {!row.source ? "바이너리만 있음" : row.state==="built" && !row.registered ? "미등록" : labels[row.state]}
                        </small>
                      </div>
                    </button>
                    <button title="모델 복제" disabled={!row.source} onClick={()=>begin(null,row.name)}><Copy/></button>
                    <button title="모델 삭제" onClick={()=>editor.remove(row.name)}><Trash2/></button>
                  </div>)}
              </div>
              {!models.some(m=>m.name==="unit_cube") && <button onClick={editor.sample}><Box/>샘플 큐브 생성</button>}
            </section>
          </fieldset>
          <Resize side="left" width={left} change={setLeft}/>
        </>}
        <section className="m3-center">
          <div className="m3-tools m3-line">
            {block && <div className="m3-segment" role="group" aria-label="모델 편집 모드">
              <button disabled={busy} title="Object Mode (Tab)" aria-pressed={!editing}
                onClick={()=>editor.mode(false)}>Object</button>
              <button disabled={busy || !model.parts[editor.part]?.visible} title="Edit Mode (Tab) · 선택 파츠를 공유 정점으로 변환"
                aria-pressed={editing} onClick={()=>editor.mode(true)}>Edit</button>
            </div>}
            {editing && <div className="m3-segment" role="group" aria-label="요소 선택">
              {["Vertex","Edge","Face"].map((name,i)=><button key={name} title={name+" ("+(i+1)+")"}
                aria-pressed={kind===name} disabled={busy}
                onClick={()=>{if(kind!==name) editor.setSelection({...selection,kind:name,items:[]});}}>
                <small>{i+1}</small>{name}</button>)}
            </div>}
            {editing && <div className="m3-segment">
              {[["e","Extrude"],["i","Inset"],["b","Bevel"]].map(([k,title])=>
                <button key={k} disabled={busy || !items.length || (k==="i" && kind!=="Face")}
                  title={title+" ("+k.toUpperCase()+")"} onClick={()=>toolRef.current?.(k)}>
                  <small>{k.toUpperCase()}</small>{title}
                </button>)}
            </div>}
            {editing && <div className="m3-segment" role="group" aria-label="정점·선·면 추가 및 분할">
              <button disabled={busy} title="정점 추가 (Shift+A · 뷰포트에서 Ctrl+우클릭으로 커서 위치에 추가)"
                onClick={()=>toolRef.current?.("add_vertex")}><small>+V</small>정점</button>
              <button disabled={busy || !items.length}
                title="선/면 생성 (F) · 정점 2개=선, 3개+=면, 1선=주변 채우기, 면 2개+=합치기"
                onClick={()=>toolRef.current?.("make_edge_face")}><small>F</small>선/면</button>
              <button disabled={busy || !items.length}
                title="정점 연결(면 분할) / 선 세분화 (J)"
                onClick={()=>toolRef.current?.("connect_or_subdivide")}><small>J</small>분할</button>
            </div>}
            {editing && <div className="m3-segment" role="group" aria-label="합치기·디졸브·삭제">
              <button disabled={busy} title="정점 합치기 메뉴 (M · 중앙/첫점/끝점/축소/거리)"
                onClick={()=>toolRef.current?.("open_merge_menu",{anchor:"toolbar"})}><small>M</small>합치기</button>
              <button disabled={busy || !items.length}
                title="선택 요소 디졸브 (Ctrl+X · 정점/선/면 합치기)"
                onClick={()=>toolRef.current?.("dissolve_context")}><small>^X</small>디졸브</button>
              <button disabled={busy} title="삭제 및 디졸브 메뉴 (X) · Delete: 현재 요소(점/선만/면만) 즉시 삭제"
                onClick={()=>toolRef.current?.("open_delete_menu",{anchor:"toolbar"})}><small>X</small>삭제</button>
            </div>}
            {block && <button
              type="button"
              aria-pressed={space==="local"}
              title={space==="local" ? "로컬 축 기준 (클릭 시 글로벌 전환 · 변환 중 축 키 두 번으로 전환)" : "글로벌 축 기준 (클릭 시 로컬 전환 · 변환 중 축 키 두 번으로 전환)"}
              onClick={toggleSpace}
            ><Globe/> {space==="local" ? "Local" : "Global"}</button>}
            <button title={editing ? "카메라 리셋 (선택 없을 때 F)" : "카메라 리셋 (F)"} onClick={()=>resetRef.current?.()}><Focus/> F</button>
            {active && block && <SimplifyParts editor={editor}/>}
            <button title="UV Map 에디터 열기" aria-pressed={uvOpen} disabled={!model} onClick={()=>setUvOpen(true)}><LayoutGrid/> UV Map</button>
            {Object.entries(switches).map(([key,label])=><button key={key} aria-pressed={options[key]}
              onClick={()=>setOptions({...options,[key]:!options[key]})}>{key==="lit" && !options.lit?"Unlit":label}</button>)}
          </div>
          <div className="m3-stage">
            <Viewport {...{active,meshes,resetRef,options,editor,toolRef,space}} controlsPaused={uvOpen} name={model?.name} materials={model?.materials ?? empty} spriteVersions={sprites}/>
            {block && <div className="m3-context">
              <strong>{editing ? kind+" · "+items.length : "Object · "+objects.length}</strong>
              <span>{editing
                ? "Tab 모드 · 1/2/3 요소 · F 선/면 · Ctrl+우클릭 정점추가 · J 분할 · M 합치기 · Del 즉시삭제 · X 메뉴 · Ctrl+X 디졸브 · E/I/B · G/R/S"
                : "Tab 모드 · A 전체 · G 이동 · R 회전 · S 크기 · V 정점 스냅 (축 두 번: Global↔Local)"}</span>
            </div>}
            {active && block && !uvOpen && <PartBooleanPanel editor={editor}/>}
            {!model && <div className="m3-empty">
              <Box size={32}/><strong>모델을 선택하거나 파일을 놓으세요</strong>
              <small>GLB · GLTF · OBJ · FBX · SMF · BLEND</small>
              <small>MTL, BIN, 텍스처는 모델과 함께 선택하세요.</small>
              <button className="m3-primary" onClick={()=>begin()}><Plus/>블록으로 시작</button>
            </div>}
          </div>
          <footer>{(vertices/3).toLocaleString()} tris · {vertices.toLocaleString()} verts · {meshes.length} submeshes
            <span>{block && (editing ? "드래그 영역 선택(우하: 포함 / 좌상: 걸침) · Shift 다중 · " : "좌클릭 선택 · Shift 다중 · ")}휠클릭 회전 · Shift+휠 / 우클릭 이동 · 휠 줌</span></footer>
        </section>
        {inspector && <>
          <Resize side="right" width={right} change={setRight}/>
          <fieldset className="m3-side" style={{width:right}} disabled={busy}>
            <Inspector upAxis={editor.runtime?.upAxis} key={model?.name} {...{model,meshes,sprites}} spriteFolders={editor.spriteFolders} index={editor.part} select={editor.setPart}
              selection={selection} objectSelection={editor.objectSelection}
              canApplySmfTextures={editor.canApplySmfTextures} applySmfTextures={editor.applySmfTextures}
              enable={editor.enable} ensure3dTexture={editor.ensure3dTexture} change={editor.change} uploadTexture={editor.uploadTexture} convertToBlock={editor.convertToBlock}/>
          </fieldset>
        </>}
      </div>
    </div>
    {dragging && <div className="m3-drop">놓아서 3D 파일 가져오기</div>}
    <UvEditorModal
      open={uvOpen && !!model}
      onClose={()=>setUvOpen(false)}
      model={model}
      meshes={meshes}
      sprites={sprites}
      spriteFolders={editor.spriteFolders}
      partIndex={editor.part}
      onSelectPart={editor.setPart}
      onChange={editor.change}
      onUndo={()=>editor.history(false)}
      onRedo={()=>editor.history(true)}
      onSave={()=>editor.flush()}
      uploadTexture={editor.uploadTexture}
    />
    <dialog ref={dialog} onClose={()=>setDraft({})} onCancel={e=>{if(busy)e.preventDefault();}}>
      <form onSubmit={create} className="m3-stack">
        <h3>{draft.files?"Import 3D File":draft.copyFrom?"모델 복제":"New Block Model"}</h3>
        {draft.files && <small className="break-all">{draft.files.map(f=>f.name).join(", ")}</small>}
        <label className="m3-field">모델 이름<input required maxLength={80} value={draft.name??""} disabled={busy} className="m3-input"
          onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
        {error && <p className="m3-error">{error}</p>}
        <div className="m3-line justify-end"><button type="button" disabled={busy} onClick={()=>dialog.current.close()}>취소</button>
          <button className="m3-primary" disabled={busy || !draft.name?.trim()}><Check/>{busy?"처리 중…":"생성"}</button></div>
      </form>
    </dialog>
  </div>;
}
