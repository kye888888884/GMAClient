import fs from "node:fs";
import { resolveObjectEventSpec } from "../gmCliBridge.js";

export const version = 6;
export const parent = { name: "GMA_3D", path: "folders/GMA_3D.yy" };
const resource = resourceType => ({ resourceType, resourceVersion: "2.0" });
const marker = "/// @gma_runtime_version " + version;

export function property(name, value, varType = 0) {
  return {
    "$GMObjectProperty": "v2", "%Name": name, filters: [], listItems: [], multiselect: false,
    name, rangeEnabled: false, rangeMax: 10, rangeMin: 0, ...resource("GMObjectProperty"),
    value: String(value), varType
  };
}

function object(name, properties, events) {
  const files = {};
  const eventList = Object.entries(events).map(([label, code]) => {
    const { fileName, collisionObjectId, eventNum, eventType } = resolveObjectEventSpec(label);
    files[fileName] = marker + "\n" + code.trim() + "\n";
    return {
      "$GMEvent": "v1", "%Name": "", collisionObjectId, eventNum, eventType, isDnD: false,
      name: "", ...resource("GMEvent")
    };
  });
  return {
    dir: "objects/" + name, files,
    yy: {
      "$GMObject": "", "%Name": name, eventList, managed: true, name, overriddenProperties: [],
      parent, parentObjectId: null, persistent: false, physicsAngularDamping: 0.1,
      physicsDensity: 0.5, physicsFriction: 0.2, physicsGroup: 1, physicsKinematic: false,
      physicsLinearDamping: 0.1, physicsObject: false, physicsRestitution: 0.1,
      physicsSensor: false, physicsShape: 1, physicsShapePoints: [], physicsStartAwake: true,
      properties, ...resource("GMObject"), solid: false, spriteId: null, spriteMaskId: null, visible: true
    }
  };
}

function scriptTemplate(script) {
  const source = fs.readFileSync(new URL("./" + script + ".gml", import.meta.url), "utf8");
  if (source.split(/\r?\n/,1)[0] !== marker) throw new Error(script + " 런타임 버전이 일치하지 않습니다.");
  return {
    dir: "scripts/" + script, files: { [script + ".gml"]: source },
    yy: {
      "$GMScript": "v1", "%Name": script, isCompatibility: false, isDnD: false, name: script,
      parent, ...resource("GMScript")
    }
  };
}

export function propPropertyDefs(defaultModel = "", defaultCollider = "aabb") {
  return [
    property("model", defaultModel, 2), property("z", 0), property("rotX", 0), property("rotY", 0), property("scaleZ", 1),
    property("collider", defaultCollider, 2)
  ];
}

export const propEventCode = {
  Create: `if (collider != "aabb" && collider != "mesh") collider = "none";
gma_model = model == "" ? undefined : gma_3d_model_get(model, collider == "mesh");
gma_draw_model = function() {
    if (is_struct(gma_model)) {
        gma_model.submit(x, y, z, rotX, rotY, image_angle, image_xscale, image_yscale, scaleZ);
    }
};`,
  Draw: `// The surface camera submits visible props itself.
if (!gma_3d_draw_pass().onSurface) gma_draw_model();`
};

function runtimeTemplates(zUp) {
  const main = scriptTemplate("scr_gma_3d");
  if (!zUp) main.files["scr_gma_3d.gml"] = main.files["scr_gma_3d.gml"].replace("#macro GMA_Z_UP true", "#macro GMA_Z_UP false");
  const prop = object("obj_gma_3d_prop", propPropertyDefs(), propEventCode);
  const camera = object("obj_gma_3d_camera", [
    property("z", zUp ? 256 : -256), property("yaw", zUp ? 0 : 180), property("pitch", zUp ? -45 : 0), property("fov", 60),
    property("znear", 1), property("zfar", 16000), property("autoApply", true, 3),
    property("useSurface", false, 3)
  ], {
    Create: `gma_camera = new GmaCamera3D();
gma_saved_camera = undefined;
gma_surface = -1;
gma_surface_camera = -1;
gma_free_surface = function() {
    if (surface_exists(gma_surface)) surface_free(gma_surface);
    if (gma_surface_camera != -1) camera_destroy(gma_surface_camera);
    gma_surface = -1;
    gma_surface_camera = -1;
};
gma_restore_camera = function() {
    var _pass = gma_3d_draw_pass();
    if (_pass.owner != id) return;
    _pass.owner = noone;
    _pass.onSurface = false;
    if (is_undefined(gma_saved_camera)) return;
    gma_camera.end_draw();
    var _prev = gma_saved_camera;
    gma_saved_camera = undefined;
    if (view_camera[0] == _prev.cam) {
        camera_set_view_mat(_prev.cam, _prev.viewMat);
        camera_set_proj_mat(_prev.cam, _prev.projMat);
        camera_apply(_prev.cam);
    }
};`,
    Step: `gma_camera.set_position(x, y, z);
gma_camera.set_angles(yaw, pitch);
if (!useSurface && gma_surface_camera != -1) gma_free_surface();`,
    DrawBegin: `if (view_current != 0 || (!autoApply && !useSurface)) exit;
var _pass = gma_3d_draw_pass();
if (_pass.owner != noone || (!useSurface && view_camera[0] == -1)) exit;
_pass.owner = id;
_pass.onSurface = useSurface;
if (!useSurface) {
    var _cam = view_camera[0];
    gma_saved_camera = {
        cam:_cam, viewMat:camera_get_view_mat(_cam), projMat:camera_get_proj_mat(_cam)
    };
    gma_camera.set_projection(fov, camera_get_view_width(_cam) / max(1, camera_get_view_height(_cam)), znear, zfar);
    gma_camera.apply(_cam);
}`,
    Draw: `// useSurface takes precedence over autoApply. Only read the 2D view bounds.
var _pass = gma_3d_draw_pass();
if (_pass.owner != id || !_pass.onSurface) exit;
var _view = view_camera[0];
var _w = max(1, ceil(_view == -1 ? room_width : camera_get_view_width(_view)));
var _h = max(1, ceil(_view == -1 ? room_height : camera_get_view_height(_view)));
if (surface_exists(gma_surface) && (surface_get_width(gma_surface) != _w || surface_get_height(gma_surface) != _h)) {
    surface_free(gma_surface);
    gma_surface = -1;
}
if (!surface_exists(gma_surface)) gma_surface = surface_create(_w, _h);
if (gma_surface_camera == -1) gma_surface_camera = camera_create();
gma_camera.set_projection(fov, _w / _h, znear, zfar);
if (gma_camera.begin_surface(gma_surface, gma_surface_camera)) {
    try {
        with (all) {
            if (variable_instance_exists(id, "gma_draw_model") && visible && (layer == -1 || layer_get_visible(layer))) gma_draw_model();
        }
    } finally {
        gma_camera.end_surface();
    }
    // Replace this line to composite the surface elsewhere in your 2D scene.
    var _left = _view == -1 ? 0 : camera_get_view_x(_view);
    var _top = _view == -1 ? 0 : camera_get_view_y(_view);
    draw_surface(gma_surface, _left, _top);
}`,
    DrawEnd: "gma_restore_camera();",
    CleanUp: `gma_restore_camera();
gma_free_surface();
gma_camera = undefined;`
  });
  return [main,prop,camera,scriptTemplate("scr_gma_3d_collision")];
}

export const templates = runtimeTemplates(true);
const legacyTemplates = runtimeTemplates(false);
export const templatesFor = axis => axis === "+Z" ? templates : legacyTemplates;
