// A build can finish while Rooms is hidden, or produce identical bytes and mtime.
export const modelBuiltEvent = "gma:model-built";
const revisions = new Map();

export function notifyModelBuilt(name) {
  revisions.set(name,(revisions.get(name)??0)+1);
  window.dispatchEvent(new CustomEvent(modelBuiltEvent,{detail:name}));
}

export function modelVersion(model) {
  return model.build.mtimeMs+"-"+(revisions.get(model.name)??0);
}
