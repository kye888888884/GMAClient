// The preview VM supplies live_call(). These resources still belong to the
// editable GameMaker project, but should neither run nor restart a preview.
const scripts = /^(?:gmlive|gmliveapi|gmliveapi_js|gmlive_nodeactivate|gmlive_notonce)$/i;
export const ignoredObject = name => /^obj_gmlive$/i.test(name);
export function excludedFromPreview(folder, name) {
  return (folder === "objects" && ignoredObject(name)) || (folder === "scripts" && scripts.test(name));
}

// Only the generated runtime needs declaration-only analysis in the editor.
export const isGmliveRuntime = id => /^scripts\/gmlive\/gmlive\.gml$/i.test(id);
