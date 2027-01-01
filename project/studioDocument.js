// A document holds only the resources the Studio can edit. Preview-only
// data, playhead state and room timeline settings never belong in a .yy.
export function documentOf(gml) {
  const {objects,scripts,shaders,instances,roomCodes} = gml;
  return {objects,scripts,shaders,instances,roomCodes:roomCodes ?? {}};
}

export function sources(doc) {
  const files = new Map();
  const add = (path, target, field) => {
    if (typeof target[field] === "string") files.set(path, {text:target[field], set:text=>{ target[field]=text; }});
  };
  for (const script of doc.scripts) add("scripts/"+script.name+"/"+script.name+".gml",script,"code");
  for (const object of doc.objects) for (const event of Object.keys(object.events)) {
    add("objects/"+object.name+"/"+event+".gml",object.events,event);
  }
  for (const shader of doc.shaders) {
    const path = "shaders/"+shader.name+"/"+shader.name;
    add(path+".vsh",shader,"vertex");
    add(path+".fsh",shader,"fragment");
  }
  for (const name of Object.keys(doc.roomCodes)) add("rooms/"+name+"/RoomCreationCode.gml",doc.roomCodes,name);
  for (const item of doc.instances) add("rooms/"+item.room+"/InstanceCreationCode_"+item.nativeId+".gml",item,"code");
  return files;
}

export const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);

// Also detect additions/removals of empty files, e.g. an empty Create event.
export function diff(before, after) {
  if (same(before,after)) return {};
  const target = structuredClone(before);
  const files = sources(target);
  const edits = [];
  for (const [path,entry] of sources(after)) {
    const prev = files.get(path);
    if (!prev || prev.text === entry.text) continue;
    edits.push({path,before:prev.text,after:entry.text});
    prev.set(entry.text);
  }
  return same(target,after) ? {edits} : {structure:{before,after}};
}

// Replay local changes on the new on-disk document. A concurrent edit or
// removal of the same file must be resolved explicitly by the user.
export function merge(before,local,remote) {
  if (same(local,before) || same(local,remote)) return remote;
  if (same(remote,before)) return local;
  const changes = diff(before,local);
  if (changes.structure) {
    const other = diff(before,remote);
    if (other.structure) throw new Error("프로젝트 구조");
    return applyEdits(local,other.edits);
  }
  return applyEdits(remote,changes.edits);
}

function applyEdits(document,edits) {
  const draft = structuredClone(document);
  const files = sources(draft);
  for (const {path,before,after} of edits) {
    const file = files.get(path);
    if (file?.text === after) continue;
    if (file?.text !== before) throw new Error(path);
    file.set(after);
  }
  return draft;
}
