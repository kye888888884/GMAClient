import path from "node:path";
import { canonical, isIncludedModel, ProjectFiles, problem } from "./files.js";
import { excludedFromPreview, ignoredObject } from "./gmlive.js";
import { decodeGmvb } from "../../src/shared/gmvbCodec.js";
import { modelName } from "../models3d/model.js";
import { projectSpeed } from "../studioSettings.js";

const folders = new Set(["objects","scripts","sprites","shaders","rooms","sounds","particles","animcurves","fonts","tilesets",
  "paths","sequences","timelines"]);
const events = ["Create","Destroy","Alarm","Step","Collision","Keyboard","Mouse","Other","Draw","KeyPress","KeyRelease","Trigger","CleanUp"];
const supported = /^(?:(?:Create|Destroy|CleanUp)_0|Step_[0-2]|Draw_(?:0|64|7[2-7])|Other_(?:[0-578]|1\d|2[0-5]|[45][0-7]|72)|Mouse_(?:5[0-8]|6[01])|Alarm_(?:[0-9]|1[01])|(?:KeyPress|KeyRelease|Keyboard)_\d{1,3})$/;
const resources = /^[A-Za-z_][A-Za-z0-9_]{0,95}$/;
const validName = s => typeof s === "string" && resources.test(s) && !/^(?:__proto__|prototype|constructor|nul|prn|con|aux|com\d|lpt\d)$/i.test(s);
export function editableEvent(item, owner) {
  if (item.isDnD) return null;
  // A self-collision may omit collisionObjectId. Its suffix is the owning
  // object name, never the numeric eventNum shared by all collisions.
  if (item.eventType===4) {
    const target=item.collisionObjectId==null ? owner : item.collisionObjectId.name;
    return validName(target) ? "Collision_"+target : null;
  }
  const event=events[item.eventType]+"_"+item.eventNum;
  return supported.test(event) ? event : null;
}
const extent = n => Math.max(1, Math.min(4096, Math.round(n)));
// GameMaker virtual folders come from parent.path, not the asset's physical
// directory or parentObjectId. Match the engine's resourceFolder convention.
function resourceFolder(parentPath) {
  if (typeof parentPath !== "string") return undefined;
  const ref=parentPath.replaceAll("\\","/");
  if (/\.yyp$/i.test(ref)) return "";
  const folder=/^folders\/(.+)\.yy$/i.exec(ref)?.[1];
  if (!folder) return undefined;
  const parts=folder.split("/");
  if (parts.length>64 || parts.some(part=>!part || part==="." || part===".." || /[\0-\x1f\x7f]/.test(part))) return undefined;
  return folder;
}
function picture(w,h,name) {
  if (![w,h].every(n=>Number.isInteger(n) && n > 0 && n <= 16384) || w*h > 16777216) problem("이미지 크기를 확인하세요. " + name);
}
function warn(list,text) { if (list.length < 50) list.push(text); }
function layers(list, depth=0, visible=true, result=[]) {
  if (depth>48) problem("룸 레이어가 너무 깊습니다.");
  for (const layer of list ?? []) {
    if (result.length>=1024) problem("룸 레이어 수 한도를 초과했습니다.");
    const shown=visible && layer.visible!==false;
    result.push({ ...layer, visible:shown, layers:undefined });
    if (layer.layers?.length) layers(layer.layers,depth+1,shown,result);
  }
  return result;
}

// Only global symbols and source bodies are indexed initially. Room documents,
// composite PNGs and audio payloads are requested separately by the consuming VM.
export class LiveCatalog {
  revision = 0;
  stamps = new Map();
  epoch = 0;
  constructor(project, trackEarly = false) {
    this.disk = new ProjectFiles(project.rootPath,trackEarly);
    this.yyp = path.basename(project.yypPath);
  }
  invalidate({ revision, paths }) {
    this.revision = revision;
    this.disk.invalidate(paths);
    if (!paths || this.stamps.size > 16384) {
      this.epoch = revision;
      this.stamps.clear();
    } else for (const p of paths) this.stamps.set(canonical(p),revision);
    this.cached = false;
    if (!paths || paths.some(p=>!this.index?.sources.has(canonical(p)) && !this.index?.composites.has(canonical(p)))) this.canPatch=false;
    if (!paths) this.index = undefined;
  }
  stamp(file) { return this.stamps.get(canonical(file)) ?? this.epoch; }
  build() {
    const {disk} = this;
    const yyp = disk.yy(this.yyp);
    if (yyp?.resourceType !== "GMProject" || !Array.isArray(yyp.resources) || yyp.resources.length > 65536) {
      problem("프로젝트의 리소스 목록을 확인하세요.");
    }
    const main = disk.yy("options/main/options_main.yy", true);
    const speed = projectSpeed(main);
    const assets = { native:true, streamed:true, rooms:[], sprites:[], objects:[], scripts:[], shaders:[],
      audioGroups:yyp.AudioGroups?.map(group=>group.name).filter(validName),soundGroups:[],
      sounds:[], soundLengths:[], musicFiles:[], fonts:[], fontInfo:[], particles:[], curves:[],
      paths:[], sequences:[], tilesets:[] };
    const project = { version:1, room:"", durationSec:7200, objects:[], scripts:[], shaders:[], instances:[], timelines:[] };
    const sources = new Map(), images=[], sounds=new Map(), rooms=new Map(), names=new Set();
    const models=new Map(), included=new Map();
    for (const entry of yyp.IncludedFiles??[]) {
      if (typeof entry?.filePath!=="string" || typeof entry.name!=="string") continue;
      const directory=entry.filePath.replaceAll("\\","/");
      const key=directory.slice("datafiles/".length)+"/"+entry.name;
      if (directory.startsWith("datafiles/") && isIncludedModel(key)) {
        if (included.size>=1024 || included.has(key)) problem("포함된 모델 등록 목록을 확인하세요.");
        included.set(key,directory+"/"+entry.name);
        continue;
      }
      if (directory.toLowerCase()!=="datafiles/gma_3d" || !/\.gmvb$/i.test(entry.name)) continue;
      let name;
      try { name=modelName(entry.name.slice(0,-5)); } catch { continue; }
      if (models.size>=8192 || models.has(name)) problem("GMVB 등록 목록을 확인하세요.");
      models.set(name,"datafiles/gma_3d/"+entry.name);
    }
    if (models.size) assets.modelNames=[...models.keys()];
    if (included.size) {
      assets.includedModels=[...included.keys()];
      for (const [key,file] of included) models.set(key,file);
    }
    const tilesets = Object.create(null), resourceFolders = Object.create(null), warnings=[], skipped=new Map();
    let sourceLength=0, totalKeys=0, totalPoints=0, totalMoments=0;
    const source = (file, kind, name, field, optional=false) => {
      const text=disk.text(file,optional);
      if (text===undefined) return;
      sourceLength+=text.length;
      if (sourceLength>16_000_000 || text.length>1_000_000) problem("미리보기 GML 용량을 초과했습니다. " + file);
      sources.set(canonical(file),{file,kind,name,field});
      return text;
    };
    const picturePath = file => {
      if (images.length>=131072) problem("미리보기 이미지 개수를 초과했습니다.");
      images.push({path:file,stamp:this.stamp(file)});
      return file;
    };
    for (const {id} of yyp.resources) {
      const file=String(id?.path ?? "").replaceAll("\\","/");
      const folder=file.split("/")[0];
      if (!folders.has(folder)) {
        skipped.set(folder,(skipped.get(folder) ?? 0)+1);
        continue;
      }
      const name=id.name;
      if (!validName(name) || file!==folder+"/"+name+"/"+name+".yy" || names.has(name.toLowerCase())) {
        problem("등록된 리소스의 이름 또는 경로를 확인하세요. " + file);
      }
      names.add(name.toLowerCase());
      if (folder==="rooms") { rooms.set(name,file); continue; }
      if (excludedFromPreview(folder,name)) {
        assets.gmliveDisabled=true;
        continue;
      }
      const yy=disk.yy(file);
      if ((yy?.name ?? yy?.["%Name"])!==name) problem("등록된 이름과 파일이 일치하지 않습니다. "+file);
      const group=resourceFolder(yy.parent?.path);
      if (group!==undefined) resourceFolders[name]=group;
      const dir=folder+"/"+name+"/";
      switch(folder) {
        case "objects": {
          const bodies=Object.create(null);
          for (const item of yy.eventList ?? []) {
            const event=editableEvent(item,name);
            if (!event) {
              warn(warnings,name+" · "+events[item.eventType]+"_"+item.eventNum+" 이벤트는 아직 실행하지 않습니다.");
              continue;
            }
            if (Object.hasOwn(bodies,event)) problem("중복 이벤트가 있습니다. "+name+"."+event);
            const implicit=item.eventType===4 && item.collisionObjectId==null;
            const body=source(dir+event+".gml","objects",name,event,implicit);
            if (body===undefined) warn(warnings,name+" · 충돌 대상과 자기 충돌 파일이 없어 이벤트를 건너뜁니다.");
            else bodies[event]=body;
          }
          project.objects.push({ name, events:bodies, sprite:yy.spriteId?.name, mask:yy.spriteMaskId?.name,
            properties:yy.properties?.length ? yy.properties.map(p=>({name:p.name,varType:p.varType,value:p.value})) : undefined,
            overriddenProperties:yy.overriddenProperties?.length ? yy.overriddenProperties.map(p=>({propertyId:p.propertyId,value:p.value})) : undefined,
            parent:yy.parentObjectId?.name, visible:yy.visible!==false, persistent:!!yy.persistent, solid:!!yy.solid });
          break;
        }
        case "scripts":
          if (yy.isDnD) warn(warnings,name+" · DnD 스크립트는 아직 실행하지 않습니다.");
          else project.scripts.push({name,code:source(dir+name+".gml","scripts",name,"code")});
          break;
        case "shaders":
          project.shaders.push({ name,vertex:source(dir+name+".vsh","shaders",name,"vertex"),
            fragment:source(dir+name+".fsh","shaders",name,"fragment") });
          break;
        case "sprites": {
          picture(yy.width,yy.height,name);
          const seq=yy.sequence ?? {};
          const frames=(yy.frames ?? []).map(f=>{
            if (!/^[\w-]{1,128}$/.test(f?.name ?? "")) problem("프레임 이름을 확인하세요. "+name);
            return picturePath(dir+f.name+".png");
          });
          if (!frames.length) warn(warnings,name+" · 프레임이 없는 스프라이트입니다.");
          assets.sprites.push({name,width:yy.width,height:yy.height,frames,
            ox:seq.xorigin??0,oy:seq.yorigin??0,left:yy.bbox_left??0,top:yy.bbox_top??0,
            right:yy.bbox_right??yy.width-1,bottom:yy.bbox_bottom??yy.height-1,
            kind:yy.collisionKind??1,tolerance:yy.collisionTolerance??0,
            speedType:seq.playbackSpeedType,playbackSpeed:seq.playbackSpeed??0,
            speed:(seq.playbackSpeed??0)/(seq.playbackSpeedType===0?speed:1)});
          break;
        }
        case "paths": {
          const points=yy.points;
          if (!Array.isArray(points)) problem("패스 포인트 목록을 확인하세요. "+file);
          const precision=Math.trunc(yy.precision??4);
          totalPoints+=points.length*(yy.kind===1?8+precision*8:1);
          if (!Number.isFinite(precision) || precision<0 || precision>8 || totalPoints>1000000 ||
              !points.every(p=>[p.x,p.y,p.speed??100].every(Number.isFinite)))
            problem("패스 좌표 또는 개수를 확인하세요. "+file);
          assets.paths.push({name,closed:!!yy.closed,kind:yy.kind??0,precision,
            points:points.map(p=>({x:p.x,y:p.y,speed:p.speed??100}))});
          break;
        }
        case "timelines": {
          const moments=Object.create(null);
          if (!Array.isArray(yy.momentList)) problem("타임라인 모멘트 목록을 확인하세요. "+file);
          for (const item of yy.momentList) {
            const n=item.moment;
            if (!Number.isSafeInteger(n) || n<0 || n>2147483647 || Object.hasOwn(moments,n) || ++totalMoments>32768)
              problem("타임라인 모멘트를 확인하세요. "+file);
            if (item.evnt?.isDnD) { warn(warnings,name+" · DnD 모멘트는 실행하지 않습니다."); continue; }
            moments[n]=source(dir+"moment_"+n+".gml","timelines",name,String(n));
          }
          project.timelines.push({name,moments});
          break;
        }
        case "sequences": {
          if (!Array.isArray(yy.tracks) || !Number.isFinite(yy.length) || yy.length<0 ||
              !Number.isFinite(yy.playbackSpeed??speed)) problem("시퀀스 길이·속도·트랙을 확인하세요. "+file);
          const unsupported=new Set();
          const tracks=(list,level=0)=>{
            if (level>32 || !Array.isArray(list)) problem("시퀀스 트랙 구조를 확인하세요. "+file);
            return list.flatMap(track=>{
              const type=track.resourceType;
              if (!["GMGraphicTrack","GMGroupTrack","GMRealTrack","GMColourTrack","GMInstanceTrack","GMAudioTrack","GMSequenceTrack"].includes(type)) {
                unsupported.add(type); return [];
              }
              const keys=track.keyframes?.Keyframes??[];
              totalKeys+=1+keys.length;
              if (!Array.isArray(keys) || totalKeys>200000 || !keys.every(k=>Number.isFinite(k.Key)&&Number.isFinite(k.Length)))
                problem("시퀀스 키프레임을 확인하세요. "+file);
              return [{type,name:track.name??track["%Name"],builtin:track.builtinName,linear:track.interpolation!==0,
                keys:keys.filter(k=>!k.Disabled).map(k=>({key:k.Key,length:k.Length,stretch:!!k.Stretch,channels:k.Channels??{}}))
                  .sort((a,b)=>a.key-b.key),children:tracks(track.tracks??[],level+1)}];
            });
          };
          if (yy.events?.Keyframes?.length || yy.moments?.Keyframes?.length) unsupported.add("이벤트·모멘트");
          assets.sequences.push({name,length:yy.length,playback:yy.playback??0,
            speed:(yy.playbackSpeed??speed)/(yy.playbackSpeedType===1?1:speed),
            ox:yy.xorigin??0,oy:yy.yorigin??0,tracks:tracks(yy.tracks)});
          if (unsupported.size) warn(warnings,name+" · 미지원 시퀀스 트랙 "+[...unsupported].join(", "));
          break;
        }
        case "tilesets":
          assets.tilesets.push(name);
          tilesets[name]={sprite:yy.spriteId?.name,width:yy.tileWidth,height:yy.tileHeight,
            x:yy.tilexoff??0,y:yy.tileyoff??0,hsep:yy.tilehsep??0,vsep:yy.tilevsep??0};
          break;
        case "particles": assets.particles.push(yy); break;
        case "animcurves": assets.curves.push(yy); break;
        case "fonts": {
          const bitmap=disk.fontImage(dir+name+".png");
          if (bitmap) { picture(bitmap.w,bitmap.h,name); picturePath(bitmap.path); }
          if (yy.usesSDF) warn(warnings,name+" · SDF 폰트는 일반 텍스트로 표시합니다.");
          assets.fonts.push(name);
          assets.fontInfo.push({ ...yy, bitmap });
          break;
        }
        case "sounds": {
          const sound=yy.soundFile;
          let duration=Number(yy.duration)||0;
          if (sound && !/[\\/:\0]/.test(sound) && (sound===name || /\.(wav|ogg|mp3|flac|aac|m4a)$/i.test(sound))) {
            sounds.set(name,dir+sound);
            if (duration<=0) duration=disk.duration(dir+sound);
          } else warn(warnings,name+" · 지원하는 음원 파일을 찾지 못했습니다.");
          assets.sounds.push(name);
          assets.soundGroups.push(assets.audioGroups?.indexOf(yy.audioGroupId?.name)??-1);
          assets.soundLengths.push(duration);
          assets.musicFiles.push(/^(mus|bgm|song)/i.test(name) || yy.compression===3 || duration>=10 ? name : null);
          break;
        }
      }
    }
    if (!rooms.size) problem("프로젝트에 등록된 룸이 없습니다.");
    const order=Array.from(new Set([...(yyp.RoomOrderNodes??[]).map(i=>i.roomId?.name).filter(n=>rooms.has(n)), ...rooms.keys()]));
    if (order.length>=10000 || assets.sprites.length>=10000) problem("룸 또는 스프라이트 ID 범위를 초과했습니다.");
    if ([assets.paths,assets.sequences,assets.tilesets,project.timelines].some(a=>a.length>5000) ||
      [assets.fonts,assets.sounds,assets.particles,assets.curves].some(a=>a.length>10000))
      problem("라이브 리소스 ID 범위를 초과했습니다.");
    if (skipped.has("extensions")) warn(warnings,"확장 JS·네이티브 코드는 실행하지 않습니다. 미지원 함수 호출 시 실행 위치를 표시합니다.");
    if (skipped.size) warn(warnings,"변경 감지만 지원하는 리소스 · "+Array.from(skipped,([k,n])=>k+" "+n).join(", "));
    project.room=order[0];
    const code={project,bpm:120,seed:42};
    const composites=new Map(images.filter(i=>i.path.startsWith("sprites/")).map(i=>[canonical(i.path),i.path]));
    return {assets,code,speed,images,rooms,order,sources,tilesets,sounds,models,warnings,composites,resourceFolders};
  }

  room(name) {
    const file=this.index.rooms.get(name);
    if (!file) problem("등록된 룸을 찾을 수 없습니다.",404);
    const doc=this.disk.yy(file);
    if ((doc.name??doc["%Name"])!==name || !doc.roomSettings) problem("룸 정보를 확인하세요. "+file);
    const dir="rooms/"+name+"/";
    const files=Object.create(null), seen=new Set();
    const items=layers(doc.layers);
    for (const layer of items) {
      if (!layer.instances) continue;
      layer.instances=layer.instances.filter(i=>!i.ignore && !ignoredObject(i.objectId?.name));
      for (const i of layer.instances) {
        if (!validName(i.name) || !validName(i.objectId?.name) || seen.has(i.name)) problem("배치 정보를 확인하세요. "+file);
        seen.add(i.name);
        if (i.hasCreationCode) {
          const key=dir+"InstanceCreationCode_"+i.name+".gml";
          files[key]=this.disk.text(key);
        }
      }
    }
    let creationCodeFile,warning;
    if (doc.creationCodeFile) {
      const key=dir+"RoomCreationCode.gml";
      if (!["RoomCreationCode.gml",key].includes(doc.creationCodeFile.replaceAll("\\","/"))) problem("룸 생성 코드의 경로를 확인하세요. "+file);
      const body=this.disk.text(key,true);
      if (body===undefined) warning=key+" 파일이 없어 룸 생성 코드 없이 미리봅니다.";
      else {
        creationCodeFile="RoomCreationCode.gml";
        files[key]=body;
      }
    }
    const viewIndex=doc.viewSettings?.enableViews ? doc.views?.findIndex(v=>v?.visible) ?? -1 : -1;
    const view=viewIndex>=0 ? doc.views[viewIndex] : undefined;
    const worldWidth=view?.wview || doc.roomSettings.Width;
    const worldHeight=view?.hview || doc.roomSettings.Height;
    const displayWidth=view?.wport || worldWidth;
    const displayHeight=view?.hport || worldHeight;
    if (![worldWidth,worldHeight,displayWidth,displayHeight].every(n=>Number.isFinite(n) && n>0))
      problem("룸 크기와 뷰포트 설정을 확인하세요. "+file);
    // A camera's world rectangle can differ from its output resolution.
    // Limit large previews uniformly, preserving both aspect and coordinates.
    const scale=Math.min(1,4096/Math.max(displayWidth,displayHeight));
    const output={width:extent(displayWidth*scale),height:extent(displayHeight*scale)};
    const width=extent(worldWidth), height=extent(worldHeight);
    // A room's Create code may switch to a viewport initially marked hidden.
    const viewSlots=doc.viewSettings?.enableViews ? doc.views?.slice(0,8).map((v,index)=>{
      if (!v || ![v.wview,v.hview,v.wport,v.hport].every(n=>Number.isFinite(n) && n>0)) return null;
      const scale=Math.min(1,4096/Math.max(v.wport,v.hport));
      return {index,visible:!!v.visible,x:v.xview??0,y:v.yview??0,width:v.wview,height:v.hview,
        xport:v.xport??0,yport:v.yport??0,wport:extent(v.wport*scale),hport:extent(v.hport*scale),
        target:v.objectId?.name,hborder:v.hborder??32,vborder:v.vborder??32,hspeed:v.hspeed??-1,vspeed:v.vspeed??-1};
    }) : undefined;
    return { width,height,files, room:{name,layers:items,roomSettings:doc.roomSettings,viewSlots,
      output, view:view ? {
        index:viewIndex,x:view.xview??0,y:view.yview??0,width:worldWidth,height:worldHeight,
        xport:view.xport??0,yport:view.yport??0,target:view.objectId?.name,
        hborder:view.hborder??32,vborder:view.vborder??32,hspeed:view.hspeed??-1,vspeed:view.vspeed??-1
      } : undefined,
      creationCodeFile,warning,instanceCreationOrder:doc.instanceCreationOrder??[]} };
  }
  // The Studio edits placements and creation code across rooms. Keep the
  // large tile grids, textures, sounds and models on the live paging path.
  studio() {
    const raw=this.disk.read(".gm_cache/avoidance/studio.json",{optional:true,limit:4*1024**2});
    const settings=raw ? JSON.parse(raw.toString("utf8")) : null;
    const data=this.snapshot({room:settings?.room});
    const project=data.code.project;
    project.durationSec=90;
    project.instances=[];
    project.roomCodes=Object.create(null);
    const rooms=data.order.map(name=>{
      const {room,files}=data.first.room.name===name ? data.first : this.room(name);
      if (room.warning && !data.warnings.includes(room.warning)) warn(data.warnings,room.warning);
      const group=resourceFolder(this.disk.yy(this.index.rooms.get(name)).parent?.path);
      if (group!==undefined) this.index.resourceFolders[name]=group;
      const dir="rooms/"+name+"/";
      if (room.creationCodeFile) project.roomCodes[name]=files[dir+room.creationCodeFile];
      const order=new Map(room.instanceCreationOrder.map((i,n)=>[i.name,n]));
      const layers=room.layers.filter(l=>Array.isArray(l.instances));
      const placements=layers.flatMap(layer=>layer.instances.map(i=>({
        nativeId:i.name,room:name,object:i.objectId.name,layer:layer.name,x:i.x,y:i.y,
        code:files[dir+"InstanceCreationCode_"+i.name+".gml"]
      })));
      placements.sort((a,b)=>(order.get(a.nativeId)??Infinity)-(order.get(b.nativeId)??Infinity));
      for (const item of placements) project.instances.push(item);
      return {name,width:room.roomSettings.Width,height:room.roomSettings.Height,view:room.view,output:room.output,
        deferred:true,colour:0xff000000,
        layers:layers.map(({name,depth,visible})=>({name,depth,visible})),instances:[],tiles:[],tileDepths:[]};
    });
    return {...data,settings,config:{...data.config,mode:"preview"},
      assets:{...data.assets,rooms,resourceFolders:this.index.resourceFolders,
        virtualFolders:(this.disk.yy(this.yyp).Folders ?? []).map(f=>resourceFolder(f?.folderPath)).filter(Boolean)}};
  }
  snapshot({ room, paths, sizes }) {
    // A save can include both source and composite PNGs. Keep a single revision
    // through the worker transaction even when the OS repeats an earlier event.
    if (paths?.length && this.index && this.canPatch) {
      const keys=[...new Set(paths.map(canonical))];
      const images=keys.map(p=>this.index.composites.get(p)).filter(Boolean);
      const edits=keys.map(p=>this.index.sources.get(p)).filter(Boolean);
      if (edits.length+images.length===keys.length) {
        const changed=images.length ? images.map(path=>({path,stamp:this.stamp(path)})) : undefined;
        const patch=edits.length ? edits.map(({file,kind,name,field})=>({kind,name,field,text:this.disk.text(file)})) : undefined;
        return {type:edits.length?"code":"images",patch,changed};
      }
    }
    if (!this.cached) {
      this.index=this.build();
      this.cached=true;
      this.canPatch=true;
    }
    const {assets,code,speed,order,images,tilesets,warnings}=this.index;
    const entry=this.index.rooms.has(room) ? room : order[0];
    const first=this.room(entry);
    const roomSizes=sizes && order.map(name=>[sizes[name]?.width,sizes[name]?.height]);
    return {type:"snapshot",assets,code:{...code,project:{...code.project,room:entry}},order,roomSizes,images,tilesets,
      warnings:first.room.warning ? [...warnings,first.room.warning] : [...warnings],
      first,config:{...first.room.output,roomViewport:true,fps:speed,mode:"run"}};
  }
  media(ids) {
    if (!Array.isArray(ids)||ids.length<1||ids.length>48) problem("이미지 요청 개수를 확인하세요.",400);
    const frames=[];
    let size=0;
    for (const i of ids) {
      const file=Number.isSafeInteger(i) && this.index.images[i]?.path;
      if (!file) problem("등록된 이미지가 없습니다.",404);
      const data=this.disk.read(file,{limit:32*1024**2});
      if (data.length<24 || data.readUInt32BE(0)!==0x89504e47 || data.readUInt32BE(4)!==0x0d0a1a0a) problem("PNG를 확인하세요. "+file);
      picture(data.readUInt32BE(16),data.readUInt32BE(20),file);
      const length=Buffer.alloc(4);
      length.writeUInt32LE(data.length);
      size+=data.length+4;
      if (size>48*1024**2) problem("이미지 묶음의 크기를 초과했습니다.",413);
      frames.push(length,data);
    }
    return Buffer.concat(frames,size);
  }
  read(query) {
    const {disk}=this;
    const start=disk.opened, bytes=disk.readBytes;
    if (query.op!=="snapshot" && query.op!=="studio" && !this.index) problem("프로젝트를 다시 열어 주세요.",409);
    switch (query.op) {
      case "studio": {
        // Reuse the same code delta as the game preview. A missed revision,
        // room edit or asset change always rebuilds the native editor view.
        if (query.paths?.length && this.canPatch && this.index &&
            query.paths.every(file=>this.index.sources.has(canonical(file)))) {
          return {...this.snapshot(query),revision:this.revision};
        }
        return {...this.studio(),revision:this.revision};
      }
      case "snapshot": {
        const data=this.snapshot(query);
        return {...data,revision:this.revision,stats:{reads:disk.opened-start,bytes:disk.readBytes-bytes}};
      }
      case "room": return this.room(query.name);
      case "images": return this.media(query.ids);
      case "model": {
        const file=this.index.models.get(query.name);
        if (!file) problem("등록된 모델이 없습니다.",404);
        if (/\.obj$/i.test(query.name)) {
          const obj=disk.read(file,{limit:4*1024**2}).toString("utf8");
          if (obj.includes("\0") || !/^v[ \t]+[+.\d-]/m.test(obj) || !/^f[ \t]+-?\d/m.test(obj))
            problem("OBJ 정점과 면을 확인하세요. "+file);
          // Windows OBJ readers commonly strip CR after splitting on LF.
          // Convert the preview copy only, never the authored model.
          return Buffer.from(obj.replace(/\r?\n/g,"\r\n"));
        }
        const bytes=disk.read(file,{limit:32*1024**2});
        if (/\.smf$/i.test(query.name)) {
          const end=bytes.subarray(0,32).indexOf(0);
          if (bytes.length<36 || end<1 || !/^(?:SMF_v1[012]_by_Snidr_and_Bart|SnidrsModelFormat)$/.test(bytes.toString("latin1",0,end)))
            problem("SMF 모델 헤더를 확인하세요. "+file);
          return bytes;
        }
        // Reject partial saves before replacing the last presented frame.
        if (bytes.length<36 || bytes.readUInt32LE(8)>4096) problem("GMVB 헤더와 서브메시 개수를 확인하세요. "+file);
        try { decodeGmvb(bytes); }
        catch { problem("GMVB 형식 또는 정점 데이터를 확인하세요. "+file); }
        return bytes;
      }
      case "sound": {
        const file=this.index.sounds.get(query.name);
        if (!file) problem("등록된 음원이 없습니다.",404);
        return disk.read(file,{limit:96*1024**2});
      }
      default: problem("지원하지 않는 요청입니다.",400);
    }
  }
}
