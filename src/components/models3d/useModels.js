import { useAgentChanges } from "../../utils/agentChanges";
import { resourceItems } from "../../utils/resourceItems";
import { hasEditingFocus } from "../../utils/editorKeys";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { buildMeshes, compileMeshes, editable, hasWrappedUv, mapping, newPart } from "./geometry";
import { extractSmfTextures, importMeshes, prepareFiles, readArchive, smfTextureToPng } from "./importer";
import { smfSpriteName } from "./smfParser.ts";
import { toEditable } from "./editableMesh.js";
import { notifyModelBuilt } from "./buildEvents";
import { forgetModelPreview, regenerateModelPreview } from "./modelPreview";
import { buildConvertedBlockModel, suggestConvertedName } from "./convertToBlock";

const objectSelection = objects => ({objects,editing:false,kind:"Vertex",items:[]});

const base = "/local/models3d";
const pathFor = name => base + "/" + encodeURIComponent(name);
const builtStatus = "저장 및 빌드됨";

// A blur or a newly created model can flush before React commits its preview.
// Only reuse geometry belonging to the exact snapshot being written.
function compileSnapshot(snapshot,doc) {
  const preview = doc.preview;
  const reuse = preview.model===snapshot;
  const meshes = reuse ? preview.meshes : buildMeshes(snapshot,doc.imported);
  try {
    if (!meshes.length) throw new Error("빌드할 면이 없습니다. 파츠를 추가하거나 표시하세요.");
    for (const mesh of meshes) {
      const {spriteName,subimg} = mapping(snapshot.materials,mesh);
      if (spriteName && !(preview.sprites.get(spriteName)?.frameCount > subimg)) {
        throw new Error("Sprite와 프레임을 확인하세요 · "+spriteName);
      }
    }
    return compileMeshes(meshes,snapshot.materials);
  } finally {
    if (!reuse) meshes.forEach(m=>m.geometry.dispose());
  }
}
async function request(path,method = "GET",data) {
  const form = data instanceof FormData, binary = data instanceof Uint8Array;
  const response = await fetch(path, {
    method, cache:"no-store",
    headers: form || !data ? {} : {"Content-Type":binary ? "application/octet-stream" : "application/json"},
    body: form || binary ? data : JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) {
    const err = new Error(result.error || "3D 요청 실패");
    err.status = response.status;
    throw err;
  }
  return result;
}
async function loadSprites() {
  const sprites = new Map();
  let folders = [];
  let offset = 0;
  while (true) {
    const page = await request("/local/sprites?limit=120&offset="+offset);
    if (offset === 0 && Array.isArray(page.folders)) folders = page.folders;
    for (const sprite of resourceItems(page.items)) sprites.set(sprite.name,sprite);
    if (!page.hasMore || !page.items.length) return { sprites, folders };
    offset += page.items.length;
  }
}

export default function useModels(active,flushRef,resetRef) {
  const [models,setModels] = useState([]);
  const [runtime,setRuntime] = useState(null);
  const [sprites,setSprites] = useState(new Map());
  const [spriteFolders,setSpriteFolders] = useState([]);
  const [model,setModel] = useState(null);
  const [imported,setImported] = useState([]);
  const [selection,renderSelection] = useState(()=>objectSelection([]));
  const part = selection.objects.at(-1) ?? -1;
  const [status,setStatus] = useState("");
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [error,setError] = useState("");
  const runtimeRef = useRef(null);
  runtimeRef.current = runtime;
  const doc = useRef({ current:null, saved:null, built:null, selection, timer:0, saving:null, locked:false, undo:[], redo:[] }).current;
  const geometryModel = useMemo(()=>model && {mode:model.mode,parts:model.parts,transform:model.transform},
    [model?.mode,model?.parts,model?.transform]);
  const meshes = useMemo(()=>buildMeshes(geometryModel,imported),[geometryModel,imported]);
  useLayoutEffect(()=>{ doc.preview={model,meshes,sprites}; },[doc,model,meshes,sprites]);
  useEffect(()=>()=>meshes.forEach(m=>m.geometry.dispose()),[meshes]);
  useEffect(()=>()=>imported.forEach(m=>m.geometry.dispose()),[imported]);

  const revision = useRef(0);
  const list = useCallback(async () => {
    const ticket = ++revision.current;
    const result = await request(base);
    const rows = resourceItems(result.models);
    if (ticket === revision.current) setModels(rows);
    return rows;
  },[]);
  const applySpriteData = useCallback(({ sprites: nextSprites, folders }) => {
    setSprites(nextSprites);
    setSpriteFolders(folders);
  },[]);
  const reload = useCallback(async () => {
    await Promise.all([list(),request(base+"/runtime-status").then(setRuntime),loadSprites().then(applySpriteData)]);
  },[list,applySpriteData]);
  const flush = useCallback(async (force=false) => {
    clearTimeout(doc.timer);
    if (doc.saving) return doc.saving;
    if (!doc.current) return true;
    if (force) doc.built=null;
    if (doc.saved===doc.current && doc.built===doc.current) return true;
    // Serialize writes. Edits arriving during either request replace the queued snapshot.
    doc.saving = Promise.resolve().then(async () => {
      let savingJson=false;
      try {
        setStatus("빌드 중...");
        setError("");
        while (doc.saved!==doc.current || doc.built!==doc.current) {
          const snapshot = doc.current;
          const path = pathFor(snapshot.name);
          if (doc.saved!==snapshot) {
            savingJson=true;
            await request(path,"PUT",snapshot);
            doc.saved=snapshot;
            doc.built=null;
            savingJson=false;
            setModels(rows=>rows.map(row=>row.name===snapshot.name && row.build ? {...row,state:"stale"} : row));
            if (doc.current!==snapshot) continue;
          }
          const bytes=compileSnapshot(snapshot,doc);
          const result=await request(path+"/compile","POST",bytes);
          doc.built=snapshot;
          notifyModelBuilt(snapshot.name);
          regenerateModelPreview(snapshot.name, Date.now(), runtimeRef.current?.upAxis || "+Z");
          if (force && doc.current===snapshot) {
            setMessage(snapshot.name+".gmvb · "+result.vertexCount.toLocaleString()+" 정점 · "+result.size.toLocaleString()+" B");
          }
        }
        clearTimeout(doc.timer);
        setStatus(builtStatus);
        void list().catch(err=>setError("모델 목록 갱신 실패 · "+err.message));
        return true;
      } catch (err) {
        setError((savingJson?"저장 실패 · ":"빌드 실패 · ")+err.message);
        setStatus(savingJson?"저장 실패":"빌드 실패");
        return false;
      } finally { doc.saving = null; }
    });
    return doc.saving;
  },[doc,list]);

  function apply(next) {
    doc.current = next;
    setModel(next);
    const dirty = doc.saved!==next || doc.built!==next || !!doc.saving;
    setStatus(doc.saving ? "빌드 중..." : dirty ? "변경됨" : builtStatus);
    if (!dirty) setError("");
    setMessage("");
    clearTimeout(doc.timer);
    if (dirty) doc.timer = setTimeout(flush,700);
  }
  function setSelection(next) {
    doc.selection = next;
    renderSelection(next);
  }
  function setPart(index,toggle=false) {
    const objects = doc.selection.objects;
    setSelection(objectSelection(!toggle ? [index] : objects.includes(index)
      ? objects.filter(i=>i!==index) : [...objects,index]));
  }
  function change(patch, nextSelection=doc.selection) {
    if (doc.locked || !doc.current) return;
    doc.undo.push({model:doc.current,selection:doc.selection});
    if (doc.undo.length > 50) doc.undo.shift();
    doc.redo = [];
    setSelection(nextSelection);
    if (patch) apply({...doc.current,...patch});
  }
  function mode(editing) {
    if (selection.editing===editing || model?.mode!=="block") return;
    if (!editing) return change(null,objectSelection([part]));
    const current = model.parts[part];
    if (!current?.visible) return;
    const patch = current.editableMesh ? null : {
      parts:model.parts.map((p,i)=>i===part ? {...p,editableMesh:toEditable(p)} : p)
    };
    change(patch,{objects:[part],editing:true,kind:"Vertex",items:[]});
  }
  const history = useCallback(redo => {
    const from = redo ? doc.redo : doc.undo;
    if (!from.length || doc.locked) return;
    (redo ? doc.undo : doc.redo).push({model:doc.current,selection:doc.selection});
    const next = from.pop();
    setSelection(next.selection);
    if (next.model!==doc.current) apply(next.model);
  },[doc,flush]);

  useEffect(()=>{
    if (!active) return;
    let cancelled = false;
    reload().catch(err=>{if (!cancelled) setError(err.message);});
    const leave = async () => {
      if (doc.locked) return false;
      document.activeElement?.blur();
      return flush();
    };
    flushRef.current = leave;
    function key(event) {
      if (hasEditingFocus(event)) return;
      if (event.defaultPrevented ||
          document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') ||
          event.target.closest?.("[role=dialog]")) return;
      const key = event.code?.startsWith("Key") ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
      const ctrl = event.ctrlKey || event.metaKey;
      if (key === "s" && ctrl) {
        event.preventDefault();
        document.activeElement?.blur();
        void flush();
        return;
      }
      if (event.target.closest?.("input,textarea,select,[contenteditable=true]")) return;
      if (key === "f" && !ctrl && !event.altKey) resetRef.current?.();
      if (ctrl && ["z","y"].includes(key)) {
        event.preventDefault();
        history(key === "y" || event.shiftKey);
      }
    }
    function unload(event) {
      if (doc.current !== doc.saved || doc.current !== doc.built || doc.saving) {
        void flush();
        event.preventDefault();
        event.returnValue = "";
      }
    }
    window.addEventListener("beforeunload",unload);
    window.addEventListener("keydown",key);
    return ()=>{
      cancelled = true;
      flushRef.current = null;
      window.removeEventListener("keydown",key);
      window.removeEventListener("beforeunload",unload);
      void flush();
    };
  },[active,doc,flush,flushRef,resetRef,reload,history]);

  async function perform(task) {
    if (doc.locked) return false;
    doc.locked = true;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      if (!await flush()) return false;
      await task();
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      doc.locked = false;
      setBusy(false);
    }
  }
  function select(next,geometry = [],built=false) {
    doc.current = doc.saved = next;
    doc.built = built ? next : null;
    doc.imported = geometry;
    doc.undo = [];
    doc.redo = [];
    setModel(next);
    setImported(geometry);
    const first=next?.parts.findIndex(p=>p.visible) ?? -1;
    setSelection(objectSelection(first<0 ? [] : [first]));
    setStatus(next ? built ? builtStatus : "빌드 필요" : "");
  }
  // Do not use open()/perform() for external updates: they flush the prior document.
  const externalChange = useRef(0);
  useAgentChanges(({ paths }) => {
    if (paths.some(path => path.startsWith("sprites/"))) loadSprites().then(applySpriteData).catch(err=>setError(err.message));
    if (paths.some(path => /^(scripts|objects)\/(scr|obj)_gma_3d/.test(path))) {
      request(base+"/runtime-status").then(setRuntime).catch(err=>setError(err.message));
    }
    const changed = paths.map(path => /^(?:\.gm_cache\/3d_models|datafiles\/gma_3d)\/([^/]+)\.(?:json|gmvb)$/.exec(path)?.[1]).filter(Boolean);
    if (!changed.length) return;
    const ticket = ++externalChange.current;
    const current = doc.current;
    const canUpdate = () => ticket === externalChange.current && doc.current === current &&
      !doc.locked && !doc.saving && doc.saved === current;
    list().then(async rows => {
      if (ticket !== externalChange.current || (current && !changed.includes(current.name))) return;
      if (!canUpdate()) {
        setMessage("에이전트가 모델을 변경했습니다. 편집 중인 초안을 유지합니다.");
        return;
      }
      const row = current ? rows.find(item => item.name === current.name)
        : rows.find(item => changed.includes(item.name) && item.source && item.state === "built" && item.registered);
      if (!row) {
        if (current) select(null);
        return;
      }
      const next = editable(await request(pathFor(row.name)));
      if (!canUpdate() || (!current && next.mode === "import")) return;
      select(next, next.mode === "import" ? doc.imported : [], row.state === "built" && row.registered);
      if (current && part >= 0 && next.parts[part]?.visible) setPart(part);
      setError("");
      setMessage(row.name + " · 에이전트 변경 반영");
    }).catch(err => { if (ticket === externalChange.current) setError(err.message); });
  });
  const open = name => perform(async()=>{
    const next = editable(await request(pathFor(name)));
    const geometry = next.mode === "import" ? await importMeshes(await readArchive(next)) : [];
    const row=models.find(m=>m.name===name);
    select(next,geometry,row?.state==="built" && row.registered);
  });
async function ensure3dGroup() {
  const result = await request("/local/texture-groups/ensure-3d", "POST", {});
  if (result?.created) window.dispatchEvent(new CustomEvent("gma-texture-groups-changed"));
  return {
    groupName: result?.group?.name || "Textures3D",
    createdGroup: Boolean(result?.created)
  };
}

async function apply3dSpriteSettings(spriteName, currentSprite, { groupName } = {}) {
  const ensured = groupName ? { groupName, createdGroup: false } : await ensure3dGroup();
  const targetGroup = ensured.groupName;
  const currentGroup = currentSprite?.textureGroupId?.name || "Default";
  const patch = {};
  if (!currentSprite || currentSprite.For3D !== true) patch.For3D = true;
  if (!currentSprite || currentGroup === "Default") {
    if (!currentSprite || currentGroup !== targetGroup) {
      patch.textureGroupId = { name: targetGroup, path: `texturegroups/${targetGroup}` };
    }
  }
  if (!Object.keys(patch).length) {
    return { item: currentSprite, groupName: currentGroup, createdGroup: ensured.createdGroup, movedGroup: false, enabledFor3D: false };
  }
  const item = await request("/local/sprites/" + encodeURIComponent(spriteName), "PATCH", patch);
  if (patch.textureGroupId) window.dispatchEvent(new CustomEvent("gma-texture-groups-changed"));
  return {
    item,
    groupName: targetGroup,
    createdGroup: ensured.createdGroup,
    movedGroup: Boolean(patch.textureGroupId),
    enabledFor3D: Boolean(patch.For3D)
  };
}

async function syncSmfTextures(modelName, files, importedMeshes, existingMaterials, existingSprites) {
  const textures = await extractSmfTextures(files);
  if (!textures.length) return null;
  const byName = new Map(textures.map(t => [t.name, t]));
  const byLower = new Map(textures.map(t => [t.name.toLowerCase(), t]));
  const usedNames = new Set();
  const spriteByTexture = new Map();
  const materials = { ...(existingMaterials || {}) };
  let ensuredGroupName = null;
  const get3dGroupName = async () => {
    if (!ensuredGroupName) ensuredGroupName = (await ensure3dGroup()).groupName;
    return ensuredGroupName;
  };
  let createdCount = 0;
  let mappedCount = 0;
  for (let i = 0; i < importedMeshes.length; i++) {
    const texName = importedMeshes[i]?.texture;
    if (!texName) continue;
    const key = "mesh" + i;
    if (mapping(materials, { key }).spriteName) continue;
    const tex = byName.get(texName) ?? byLower.get(texName.toLowerCase());
    if (!tex) continue;
    let spriteName = spriteByTexture.get(tex);
    if (!spriteName) {
      spriteName = smfSpriteName(modelName, tex.name, usedNames);
      const uploadFrame = async () => {
        const { dataUrl } = smfTextureToPng(tex, 2048);
        await request("/local/sprites/" + encodeURIComponent(spriteName) + "/frames", "PUT", {
          frames: [{ index: 0, flattenedPng: dataUrl }]
        });
        await apply3dSpriteSettings(spriteName, null, { groupName: await get3dGroupName() });
        createdCount++;
      };
      const isBrokenOrBlank = async () => {
        const probe = await fetch("/local/sprites/" + encodeURIComponent(spriteName) + "/frame/0", { cache: "no-store" });
        if (!probe.ok) return true;
        try {
          const bmp = await createImageBitmap(await probe.blob());
          const sample = document.createElement("canvas");
          sample.width = Math.min(64, bmp.width);
          sample.height = Math.min(64, bmp.height);
          const sctx = sample.getContext("2d");
          sctx.drawImage(bmp, 0, 0, sample.width, sample.height);
          bmp.close?.();
          const data = sctx.getImageData(0, 0, sample.width, sample.height).data;
          for (let p = 3; p < data.length; p += 4) if (data[p] > 0) return false;
          return true;
        } catch {
          return false;
        }
      };
      if (!existingSprites.has(spriteName)) {
        const { width, height } = smfTextureToPng(tex, 2048);
        let needsUpload = true;
        try {
          await request("/local/sprites/create", "POST", { name: spriteName, width, height });
        } catch (err) {
          if (err?.status !== 409) throw err;
          needsUpload = await isBrokenOrBlank();
        }
        if (needsUpload) await uploadFrame();
      } else if (await isBrokenOrBlank()) {
        await uploadFrame();
      }
      spriteByTexture.set(tex, spriteName);
    }
    const texRepeat = materials[key]?.texRepeat ?? hasWrappedUv(importedMeshes[i]?.geometry);
    materials[key] = { ...mapping(materials, { key }), spriteName, subimg: 0, texRepeat };
    mappedCount++;
  }
  if (!mappedCount && !createdCount) return null;
  const nextSprites = createdCount > 0 ? (await loadSprites()).sprites : existingSprites;
  return { materials, nextSprites, createdCount, mappedCount };
}

  const create = (name,files,copyFrom) => perform(async()=>{
    let data, geometry, ordered;
    if (files) {
      ordered = await prepareFiles(files);
      geometry = await importMeshes(ordered);
      const input = {name,mode:"import",files:ordered.map(({name,size})=>({name,size})),
        transform:{upAxis:runtime?.upAxis,scale:1,yUp:!ordered[0].name.toLowerCase().endsWith(".smf"),flipV:false,normals:"original"}};
      data = new FormData();
      data.append("model",JSON.stringify(input));
      data.append("source",new Blob(ordered),"model.source");
    } else data = copyFrom ? {name,copyFrom} : {name,mode:"block",parts:[newPart("Box",0,runtime?.upAxis)]};
    let next;
    try { next = editable((await request(base,"POST",data)).model); }
    catch (err) { geometry?.forEach(m=>m.geometry.dispose()); throw err; }
    if (!geometry && next.mode === "import") geometry = await importMeshes(await readArchive(next));
    let textureNotice = "";
    let textureWarning = "";
    if (ordered && ordered[0].name.toLowerCase().endsWith(".smf") && geometry.some(m => m.embeddedTexture)) {
      try {
        const synced = await syncSmfTextures(next.name, ordered, geometry, next.materials, sprites);
        if (synced) {
          setSprites(synced.nextSprites);
          doc.preview = { ...doc.preview, sprites: synced.nextSprites };
          const saved = next;
          next = { ...next, materials: synced.materials };
          select(next, geometry);
          doc.saved = saved;
          doc.built = null;
          textureNotice = ` · 내장 텍스처 ${synced.createdCount ? synced.createdCount + "장 생성, " : ""}${synced.mappedCount}개 매핑`;
          if (await flush()) {
            setMessage(next.name + ".gmvb 빌드 완료" + textureNotice);
          } else {
            await list();
          }
          return;
        }
      } catch (err) {
        textureWarning = "내장 텍스처 자동 적용 실패 · " + err.message;
      }
    }
    select(next,geometry);
    // Creation already saved the JSON. Keep the new editor open for repairs on failure.
    if (!await flush()) await list();
    if (textureWarning) setError(textureWarning);
  });
  const canApplySmfTextures = !!(model?.mode === "import" &&
    meshes.some((mesh, i) => imported[i]?.embeddedTexture && !mapping(model.materials, mesh).spriteName));
  const applySmfTextures = () => perform(async () => {
    const current = doc.current;
    if (!current || current.mode !== "import") return;
    const files = await readArchive(current);
    const synced = await syncSmfTextures(current.name, files, doc.imported, current.materials, sprites);
    if (!synced) {
      setMessage("자동 적용할 내장 텍스처가 없습니다.");
      return;
    }
    setSprites(synced.nextSprites);
    doc.preview = { ...doc.preview, sprites: synced.nextSprites };
    doc.undo.push({ model: current, selection: doc.selection });
    if (doc.undo.length > 50) doc.undo.shift();
    doc.redo = [];
    const next = { ...current, materials: synced.materials };
    apply(next);
    if (await flush()) {
      setMessage(`내장 텍스처 ${synced.createdCount ? synced.createdCount + "장 생성 · " : ""}서브메시 ${synced.mappedCount}개 자동 매핑`);
    }
  });
async function imageFileToPng(file, maxSize = 2048) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("이미지 파일을 읽을 수 없습니다."));
      el.src = url;
    });
    const w0 = img.naturalWidth || img.width;
    const h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) throw new Error("유효한 이미지 크기가 아닙니다.");
    const scale = Math.max(w0, h0) > maxSize ? maxSize / Math.max(w0, h0) : 1;
    const width = Math.max(1, Math.round(w0 * scale));
    const height = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D 캔버스를 생성할 수 없습니다.");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, width, height);
    return { width, height, dataUrl: canvas.toDataURL("image/png") };
  } finally {
    URL.revokeObjectURL(url);
  }
}

  const uploadTexture = (file, buildPatch) => perform(async () => {
    const current = doc.current;
    if (!current || !file) return;
    if (!file.type.startsWith("image/") && !/\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name)) {
      throw new Error("PNG, JPG, WebP, BMP, GIF 이미지 파일을 선택하세요.");
    }
    const { width, height, dataUrl } = await imageFileToPng(file, 2048);
    const used = new Set([...sprites.keys()].map(name => name.toLowerCase()));
    const spriteName = smfSpriteName(current.name, file.name, used);
    await request("/local/sprites/create", "POST", { name: spriteName, width, height });
    await request("/local/sprites/" + encodeURIComponent(spriteName) + "/frames", "PUT", {
      frames: [{ index: 0, flattenedPng: dataUrl }]
    });
    const { groupName } = await apply3dSpriteSettings(spriteName, null);
    const loaded = await loadSprites();
    applySpriteData(loaded);
    doc.preview = { ...doc.preview, sprites: loaded.sprites };
    const patch = buildPatch?.(current, spriteName);
    if (patch) {
      doc.undo.push({ model: current, selection: doc.selection });
      if (doc.undo.length > 50) doc.undo.shift();
      doc.redo = [];
      apply({ ...current, ...patch });
    }
    setMessage(`${spriteName} (${width}×${height}) 생성 · Separate Texture Page · ${groupName} 그룹 적용 완료`);
  });
  const convertToBlock = () => perform(async () => {
    const current = doc.current;
    if (!current || current.mode !== "import") return;
    const previewMeshes = doc.preview?.model === current ? doc.preview.meshes : buildMeshes(current, doc.imported);
    const totalTris = previewMeshes.reduce((n, m) => n + Math.floor((m.geometry?.attributes?.position?.count ?? 0) / 3), 0);
    if (totalTris > 20000 && !window.confirm(`삼각형이 ${totalTris.toLocaleString()}개입니다. 편집 가능한 모델로 변환하면 편집 속도가 느려질 수 있습니다. 계속할까요?`)) {
      return;
    }
    const suggested = suggestConvertedName(current.name, models);
    const entered = window.prompt("변환할 게임메이커 모델 이름 (원본 파일은 유지됩니다):", suggested);
    if (entered === null) return;
    const targetName = entered.trim();
    if (!targetName) return;
    const { payload, partCount, triCount } = buildConvertedBlockModel(
      current, previewMeshes, targetName, runtimeRef.current?.upAxis || "+Z"
    );
    const next = editable((await request(base, "POST", payload)).model);
    select(next, [], false);
    if (await flush()) {
      setMessage(`${current.name} → ${next.name} 변환 완료 (${partCount}개 파츠 · ${triCount.toLocaleString()}개 삼각형)`);
    } else {
      await list();
    }
  });
  const rename = newName => perform(async () => {
    const current = doc.current;
    if (!current) return;
    const oldName = current.name;
    const nextName = String(newName ?? "").trim();
    if (!nextName || nextName === oldName) return;
    const result = await request(pathFor(oldName) + "/rename", "POST", { name: nextName });
    const renamed = editable(result.model);
    const wasBuilt = doc.built === current;
    const prevSelection = doc.selection;
    const prevUndo = doc.undo.map(item =>
      item.model?.name === oldName ? { ...item, model: { ...item.model, name: renamed.name } } : item
    );
    const prevRedo = doc.redo.map(item =>
      item.model?.name === oldName ? { ...item, model: { ...item.model, name: renamed.name } } : item
    );
    select(renamed, doc.imported, wasBuilt);
    doc.undo = prevUndo;
    doc.redo = prevRedo;
    setSelection(prevSelection);
    forgetModelPreview(oldName);
    notifyModelBuilt(oldName);
    notifyModelBuilt(renamed.name);
    await list();
    const extras = [];
    if (result.updatedMappings > 0) extras.push(`오브젝트 매핑 ${result.updatedMappings}개 갱신`);
    const warning = result.affectedRooms?.length
      ? ` · 룸 참조 확인 필요: ${result.affectedRooms.join(", ")}`
      : "";
    setMessage(
      `${oldName} → ${renamed.name} 이름 변경 완료` +
      (extras.length ? ` (${extras.join(", ")})` : "") +
      warning
    );
  });
  const remove = name => perform(async()=>{
    if (!window.confirm(name+" 모델과 원본, 컴파일 파일을 삭제할까요?")) return;
    await request(pathFor(name),"DELETE");
    forgetModelPreview(name);
    notifyModelBuilt(name);
    if (doc.current?.name === name) select(null);
    await list();
  });
  const compile = () => flush(true);
  const pending3dSprites = useRef(new Set());
  const format3dNotice = (name, result) => {
    const notes = [];
    if (result.enabledFor3D) notes.push("Separate Texture Page 활성화");
    if (result.movedGroup) notes.push(`${result.groupName} 그룹${result.createdGroup ? " 생성 및 " : " "}이동`);
    return notes.length ? `${name} · ${notes.join(" · ")}` : `${name} · 이미 3D 텍스처 설정됨`;
  };
  const ensure3dTexture = useCallback(async (name) => {
    if (!name || pending3dSprites.current.has(name)) return;
    const currentSprite = doc.preview?.sprites?.get(name) ?? sprites.get(name);
    if (!currentSprite) return;
    const currentGroup = currentSprite.textureGroupId?.name || "Default";
    if (currentSprite.For3D === true && currentGroup !== "Default") return;
    pending3dSprites.current.add(name);
    try {
      const result = await apply3dSpriteSettings(name, currentSprite);
      if (result.enabledFor3D || result.movedGroup) {
        setSprites(prev => {
          const next = new Map(prev).set(name, result.item);
          if (doc.preview) doc.preview = { ...doc.preview, sprites: next };
          return next;
        });
        setMessage(format3dNotice(name, result));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      pending3dSprites.current.delete(name);
    }
  }, [doc, sprites]);
  const enable = name => perform(async()=>{
    const currentSprite = doc.preview?.sprites?.get(name) ?? sprites.get(name);
    const result = await apply3dSpriteSettings(name, currentSprite);
    setSprites(prev => {
      const next = new Map(prev).set(name, result.item);
      if (doc.preview) doc.preview = { ...doc.preview, sprites: next };
      return next;
    });
    setMessage(format3dNotice(name, result));
  });
  const install = includeCamera => perform(async()=>{
    const conflicts = runtime.resources.filter(r=>r.overwriteRequired && (includeCamera || r.name!=="obj_gma_3d_camera"));
    if (conflicts.length && !window.confirm("백업 후 덮어쓸까요?\n"+conflicts.map(r=>r.name).join("\n"))) return;
    await request(base+"/install-runtime","POST",{includeCamera,overwrite:!!conflicts.length});
    await reload();
    setMessage("런타임 설치 완료");
  });
  const sample = () => perform(async()=>{
    await request(base+"/compile-sample","POST",{});
    notifyModelBuilt("unit_cube");
    select(editable(await request(base+"/unit_cube")),[],true);
    await list();
  });
  return { model,models,meshes,open,create,rename,remove,compile,enable,ensure3dTexture,install,sample,change,sprites,spriteFolders,runtime,
    canApplySmfTextures,applySmfTextures,uploadTexture,convertToBlock,
    selection,setSelection,mode,objectSelection,
    status,busy,message,error,part,setPart,flush,history,undo:doc.undo.length,redo:doc.redo.length,reload:()=>perform(reload) };
}
