/// @gma_runtime_version 6
#macro GMA_Z_UP true
/// GMVB v1. Z-up: XY floor, -Y front. Legacy: XZ floor, -Z front. Angles in degrees.
function gma_3d_get_vertex_format() {
    if (!variable_global_exists("__gma_3d_vformat")) {
        vertex_format_begin();
        vertex_format_add_position_3d();
        vertex_format_add_normal();
        vertex_format_add_colour();
        vertex_format_add_texcoord();
        global.__gma_3d_vformat = vertex_format_end();
    }
    return global.__gma_3d_vformat;
}

function GmaVec3(_x, _y, _z) constructor {
    x = _x;
    y = _y;
    z = _z;
    static add = function(_v) { return new GmaVec3(x + _v.x, y + _v.y, z + _v.z); };
    static sub = function(_v) { return new GmaVec3(x - _v.x, y - _v.y, z - _v.z); };
    static scale = function(_s) { return new GmaVec3(x * _s, y * _s, z * _s); };
    static length = function() { return sqrt(x*x + y*y + z*z); };
    static normalize = function() {
        var _len = length();
        return scale(_len > 0 ? 1 / _len : 0);
    };
    static dot = function(_v) { return x*_v.x + y*_v.y + z*_v.z; };
    static cross = function(_v) {
        return new GmaVec3(y*_v.z - z*_v.y, z*_v.x - x*_v.z, x*_v.y - y*_v.x);
    };
    // GameMaker image_angle convention (+X turns towards -Y).
    static rotate_z = function(_angle) {
        var _c = dcos(_angle), _s = dsin(_angle);
        return new GmaVec3(x*_c + y*_s, y*_c - x*_s, z);
    };
}

function GmaMeshBuilder(_vformat = undefined) constructor {
    vformat = is_undefined(_vformat) ? gma_3d_get_vertex_format() : _vformat;
    vbuff = -1;
    static begin_mesh = function() {
        if (vbuff != -1) throw "Mesh already open";
        vbuff = vertex_create_buffer();
        vertex_begin(vbuff, vformat);
        return self;
    };
    static add_vertex = function(_p, _n, _u, _v, _color = c_white, _alpha = 1) {
        vertex_position_3d(vbuff, _p.x, _p.y, _p.z);
        vertex_normal(vbuff, _n.x, _n.y, _n.z);
        vertex_colour(vbuff, _color, _alpha);
        vertex_texcoord(vbuff, _u, _v);
    };
    static add_face = function(_nv, _p1, _p2, _p3, _p4, _color = c_white, _alpha = 1,
                              _width = 16, _height = 16, _texSize = 16, _repeat = false, _minT = 0.01, _angle = 0) {
        if (_repeat && _texSize <= 0) throw "Invalid texture size";
        var _u = (_repeat ? _width / _texSize : 1) - _minT;
        var _v = (_repeat ? _height / _texSize : 1) - _minT;
        var _n = new GmaVec3(_nv.x, _nv.y, _nv.z);
        _n = _n.rotate_z(_angle);
        add_vertex(_p1, _n, _minT, _minT, _color, _alpha);
        add_vertex(_p2, _n, _u, _minT, _color, _alpha);
        add_vertex(_p3, _n, _u, _v, _color, _alpha);
        add_vertex(_p1, _n, _minT, _minT, _color, _alpha);
        add_vertex(_p3, _n, _u, _v, _color, _alpha);
        add_vertex(_p4, _n, _minT, _v, _color, _alpha);
    };
    // Opposite corners, minimum first.
    static add_box = function(_x1, _y1, _z1, _x2, _y2, _z2, _color = c_white, _alpha = 1, _texSize = 16, _repeat = false) {
        var _a = new GmaVec3(_x1,_y1,_z1), _b = new GmaVec3(_x2,_y1,_z1);
        var _c = new GmaVec3(_x2,_y2,_z1), _d = new GmaVec3(_x1,_y2,_z1);
        var _e = new GmaVec3(_x1,_y1,_z2), _f = new GmaVec3(_x2,_y1,_z2);
        var _g = new GmaVec3(_x2,_y2,_z2), _h = new GmaVec3(_x1,_y2,_z2);
        var _w = _x2-_x1, _dpt = _y2-_y1, _ht = _z2-_z1;
        add_face(new GmaVec3(0,0,-1), _d,_c,_b,_a, _color,_alpha,_w,_dpt,_texSize,_repeat);
        add_face(new GmaVec3(0,0,1), _e,_f,_g,_h, _color,_alpha,_w,_dpt,_texSize,_repeat);
        add_face(new GmaVec3(0,-1,0), _a,_b,_f,_e, _color,_alpha,_w,_ht,_texSize,_repeat);
        add_face(new GmaVec3(0,1,0), _c,_d,_h,_g, _color,_alpha,_w,_ht,_texSize,_repeat);
        add_face(new GmaVec3(-1,0,0), _d,_a,_e,_h, _color,_alpha,_dpt,_ht,_texSize,_repeat);
        add_face(new GmaVec3(1,0,0), _b,_c,_g,_f, _color,_alpha,_dpt,_ht,_texSize,_repeat);
    };
    // The caller owns the returned vertex buffer.
    static end_mesh = function(_freeze = true) {
        if (vbuff == -1) throw "No open mesh";
        vertex_end(vbuff);
        var _result = vbuff;
        vbuff = -1;
        if (_freeze) vertex_freeze(_result);
        return _result;
    };
}

// Length-prefixed UTF-8 has no terminator. Copy only the label, never the vertex payload.
function __gma_3d_label(_buf, _size) {
    if (buffer_tell(_buf) + 2 > _size) throw "Missing GMVB label";
    var _len = buffer_read(_buf, buffer_u16);
    if (!_len) return "";
    var _pos = buffer_tell(_buf);
    if (_pos + _len > _size) throw "Truncated GMVB label";
    var _tmp = buffer_create(_len + 1, buffer_fixed, 1);
    try {
        buffer_copy(_buf, _pos, _len, _tmp, 0);
        buffer_poke(_tmp, _len, buffer_u8, 0);
        buffer_seek(_buf, buffer_seek_start, _pos + _len);
        var _text = buffer_peek(_tmp, 0, buffer_string);
        if (string_byte_length(_text) != _len) throw "Invalid GMVB label";
        return _text;
    } finally {
        buffer_delete(_tmp);
    }
}

// Standard Scale -> Rotate -> Translate matrix (avoids matrix_build world-axis shear).
function gma_3d_matrix_build(_x, _y, _z, _rx = 0, _ry = 0, _rz = 0, _sx = 1, _sy = 1, _sz = 1) {
    return matrix_multiply(
        matrix_build(0, 0, 0, 0, 0, 0, _sx, _sy, _sz),
        matrix_build(_x, _y, _z, _rx, _ry, _rz, 1, 1, 1)
    );
}

function GmaModel(_name = "") constructor {
    name = _name;
    collisionTris = undefined;
    submeshes = [];
    bounds = { minX:0, minY:0, minZ:0, maxX:0, maxY:0, maxZ:0 };

    static destroy = function() {
        for (var _i = 0; _i < array_length(submeshes); ++_i) {
            vertex_delete_buffer(submeshes[_i].vbuff);
        }
        submeshes = [];
        collisionTris = undefined;
    };

    // Keep the previous mesh alive until the entire replacement has loaded.
    static load_gmvb = function(_relPath, _keepCollisionTris = false) {
        var _path = working_directory + _relPath;
        if (!file_exists(_path)) return false;
        var _buf = buffer_load(_path);
        if (_buf == -1) return false;
        var _pending = [];
        var _tris = _keepCollisionTris ? [] : undefined;
        try {
            var _size = buffer_get_size(_buf);
            if (_size < 36 || buffer_read(_buf, buffer_u32) != $42564D47 ||
                buffer_read(_buf, buffer_u16) != 1 || buffer_read(_buf, buffer_u16) != 0) throw "Invalid GMVB header";
            var _count = buffer_read(_buf, buffer_u32);
            var _bb = array_create(6);
            for (var _j = 0; _j < 6; ++_j) {
                _bb[_j] = buffer_read(_buf, buffer_f32);
                if (is_nan(_bb[_j]) || is_infinity(_bb[_j])) throw "Invalid GMVB bounds";
            }
            if (_bb[0] > _bb[3] || _bb[1] > _bb[4] || _bb[2] > _bb[5]) throw "Inverted GMVB bounds";
            var _fmt = gma_3d_get_vertex_format();
            for (var _i = 0; _i < _count; ++_i) {
                var _label = __gma_3d_label(_buf, _size);
                var _sprite = __gma_3d_label(_buf, _size);
                if (buffer_tell(_buf) + 12 > _size) throw "Missing GMVB submesh";
                var _frame = buffer_read(_buf, buffer_u16);
                var _tile = buffer_read(_buf, buffer_u8);
                var _reserved = buffer_read(_buf, buffer_u8);
                var _vertices = buffer_read(_buf, buffer_u32);
                var _bytes = buffer_read(_buf, buffer_u32);
                var _offset = buffer_tell(_buf);
                if (_tile > 1 || _reserved != 0 || _vertices <= 0 || _vertices mod 3 != 0 ||
                    _bytes != _vertices * 36 || _bytes > _size - _offset) throw "Invalid GMVB submesh";
                var _index = _sprite == "" ? -1 : asset_get_index(_sprite);
                var _texture = -1;
                if (_index != -1 && sprite_exists(_index) && _frame < sprite_get_number(_index)) {
                    _texture = sprite_get_texture(_index, _frame);
                }
                var _vb = vertex_create_buffer_from_buffer_ext(_buf, _fmt, _offset, _vertices);
                if (_vb == -1) throw "GMVB upload failed";
                array_push(_pending, { name:_label, vbuff:_vb, spriteName:_sprite, spriteIndex:_index,
                    subimg:_frame, texRepeat:(_tile == 1), texture:_texture });
                vertex_freeze(_vb);
                if (_keepCollisionTris) {
                    for (var _p = _offset; _p < _offset + _bytes; _p += 36) {
                        array_push(_tris, buffer_peek(_buf,_p,buffer_f32),
                            buffer_peek(_buf,_p+4,buffer_f32), buffer_peek(_buf,_p+8,buffer_f32));
                    }
                }
                buffer_seek(_buf, buffer_seek_start, _offset + _bytes);
            }
            if (buffer_tell(_buf) != _size) throw "Trailing GMVB data";
            destroy();
            bounds = { minX:_bb[0], minY:_bb[1], minZ:_bb[2], maxX:_bb[3], maxY:_bb[4], maxZ:_bb[5] };
            submeshes = _pending;
            collisionTris = _tris;
            return true;
        } catch (_error) {
            for (var _k = 0; _k < array_length(_pending); ++_k) vertex_delete_buffer(_pending[_k].vbuff);
            show_debug_message(_relPath + ": " + string(_error));
            return false;
        } finally {
            buffer_delete(_buf);
        }
    };

    static submit = function(_x, _y, _z, _rx = 0, _ry = 0, _rz = 0, _sx = 1, _sy = 1, _sz = 1) {
        var _world = matrix_get(matrix_world);
        var _tile = gpu_get_tex_repeat();
        try {
            matrix_set(matrix_world, gma_3d_matrix_build(_x, _y, _z, _rx, _ry, _rz, _sx, _sy, _sz));
            for (var _i = 0; _i < array_length(submeshes); ++_i) {
                var _sm = submeshes[_i];
                gpu_set_tex_repeat(_sm.texRepeat);
                vertex_submit(_sm.vbuff, pr_trianglelist, _sm.texture);
            }
        } finally {
            gpu_set_tex_repeat(_tile);
            matrix_set(matrix_world, _world);
        }
    };
}

function GmaModelCache() constructor {
    models = {};
    static get_model = function(_modelName, _keepCollisionTris = false) {
        if (!is_string(_modelName) || _modelName == "" || string_pos("/", _modelName) ||
            string_pos(chr(92), _modelName) || string_pos(":", _modelName) || string_pos("..", _modelName)) return undefined;
        var _key = "mesh_" + _modelName;
        // Upgrade in place when a mesh collider borrows a previously render-only model.
        var _model = models[$ _key];
        if (is_struct(_model)) {
            if (!_keepCollisionTris || is_array(_model.collisionTris)) return _model;
        } else _model = new GmaModel(_modelName);
        if (!_model.load_gmvb("gma_3d/" + _modelName + ".gmvb", _keepCollisionTris)) return undefined;
        models[$ _key] = _model;
        return _model;
    };
    static clear = function() {
        var _keys = variable_struct_get_names(models);
        for (var _i = 0; _i < array_length(_keys); ++_i) {
            var _model = models[$ _keys[_i]];
            _model.destroy();
        }
        models = {};
    };
}

function gma_3d_model_get(_modelName, _keepCollisionTris = false) {
    if (!variable_global_exists("__gma_3d_cache")) global.__gma_3d_cache = new GmaModelCache();
    return global.__gma_3d_cache.get_model(_modelName, _keepCollisionTris);
}

// Call after all borrowers have finished drawing.
function gma_3d_model_clear_cache() {
    if (variable_global_exists("__gma_3d_cache")) global.__gma_3d_cache.clear();
}

// The first enabled camera in Draw Begin owns this view's pass until Draw End.
function gma_3d_draw_pass() {
    static _pass = { owner:noone, onSurface:false };
    return _pass;
}

// Yaw zero faces forward. Positive pitch looks up.
function GmaCamera3D() constructor {
    x = 0; y = 0; z = GMA_Z_UP ? 256 : -256;
    yaw = 0; pitch = 0; roll = 0;
    fov = 60; aspect = 1; znear = 1; zfar = 16000;
    surface_open = false;
    static set_position = function(_x, _y, _z) {
        x = _x; y = _y; z = _z;
    };
    static set_angles = function(_yaw, _pitch, _roll = 0) {
        yaw = _yaw; pitch = clamp(_pitch, -89.99, 89.99); roll = _roll;
    };
    static set_target = function(_x, _y, _z) {
        var _dx = _x - x, _dy = _y - y, _dz = _z - z;
        var _forward = GMA_Z_UP ? -_dy : -_dz, _up = GMA_Z_UP ? _dz : -_dy;
        var _dist = sqrt(_dx*_dx + _forward*_forward);
        if (_dist > 0 || _up != 0) set_angles(_dist > 0 ? darctan2(_dx, _forward) : yaw, darctan2(_up, _dist), roll);
    };
    static set_projection = function(_fov, _aspect, _znear, _zfar) {
        fov = clamp(_fov, 1, 179);
        aspect = max(0.001, _aspect);
        znear = max(0.001, _znear);
        zfar = max(znear + 0.001, _zfar);
    };
    static get_view_matrix = function() {
        var _sy = dsin(yaw), _cy = dcos(yaw), _sp = dsin(pitch), _cp = dcos(pitch);
        var _tx = x + _sy*_cp, _ty = y + (GMA_Z_UP ? -_cy*_cp : -_sp), _tz = z + (GMA_Z_UP ? _sp : -_cy*_cp);
        var _cr = dcos(roll), _sr = dsin(roll);
        var _back = -_sy*_sr + _cy*_sp*_cr, _vertical = _cp*_cr;
        return matrix_build_lookat(x, y, z, _tx, _ty, _tz,
            -_cy*_sr - _sy*_sp*_cr, GMA_Z_UP ? _back : -_vertical, GMA_Z_UP ? _vertical : _back);
    };
    static get_proj_matrix = function() {
        return matrix_build_projection_perspective_fov(fov, aspect, znear, zfar);
    };
    static apply = function(_camId) {
        camera_set_view_mat(_camId, get_view_matrix());
        camera_set_proj_mat(_camId, get_proj_matrix());
        camera_apply(_camId);
        gpu_set_ztestenable(true);
        gpu_set_zwriteenable(true);
    };
    static end_draw = function() {
        gpu_set_ztestenable(false);
        gpu_set_zwriteenable(false);
    };
    static end_surface = function() {
        if (!surface_open) return false;
        end_draw();
        surface_open = false;
        return surface_reset_target();
    };
    // Use a dedicated camera_create() ID. Pair a successful begin with end_surface().
    static begin_surface = function(_surf, _camId, _clearColor = c_black, _clearAlpha = 0) {
        if (surface_open || _camId == -1 || !surface_exists(_surf)) return false;
        if (!surface_set_target(_surf)) return false;
        surface_open = true;
        try {
            draw_clear_alpha(_clearColor, _clearAlpha);
            apply(_camId);
            draw_clear_depth(1);
        } catch (_error) {
            end_surface();
            throw _error;
        }
        return true;
    };
}
