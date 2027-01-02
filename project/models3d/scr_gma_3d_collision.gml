/// @gma_runtime_version 6
/// Static GM-space collision. Build once in Room Start, after prop Create events.
/// world3d = new GmaCollisionWorld(); world3d.register_room_props();
/// GMA_Z_UP selects +Z or legacy -Y. Ray distances are world units, including for non-unit directions.

function __gma_ray_result(_ox,_oy,_oz,_limit) {
    return {hit:false,dist:_limit,x:_ox,y:_oy,z:_oz,nx:0,ny:0,nz:0,owner:noone};
}

// Clip against three slabs. For an interior origin report the first exit surface.
function __gma_ray_box(_box,_origin,_dir,_result,_owner) {
    var _lo = [_box.minX,_box.minY,_box.minZ], _hi = [_box.maxX,_box.maxY,_box.maxZ];
    var _near = -infinity, _far = infinity, _entry = 0, _exit = 0;
    for (var _i=0; _i<3; ++_i) {
        var _d = _dir[_i], _o = _origin[_i];
        if (_d == 0) {
            if (_o < _lo[_i] || _o > _hi[_i]) return;
            continue;
        }
        var _a = (_lo[_i]-_o)/_d, _b = (_hi[_i]-_o)/_d;
        if (min(_a,_b) > _near) { _near = min(_a,_b); _entry = _i; }
        if (max(_a,_b) < _far) { _far = max(_a,_b); _exit = _i; }
        if (_near > _far || _far < 0 || _near > _result.dist) return;
    }
    var _t = _near >= 0 ? _near : _far;
    if (_t > _result.dist) return;
    var _axis = _near >= 0 ? _entry : _exit;
    var _n = sign(_dir[_axis]) * (_near >= 0 ? -1 : 1);
    _result.hit = true;
    _result.dist = _t;
    _result.owner = _owner;
    _result.nx = _axis == 0 ? _n : 0;
    _result.ny = _axis == 1 ? _n : 0;
    _result.nz = _axis == 2 ? _n : 0;
}

function GmaAABB(_minX,_minY,_minZ,_maxX,_maxY,_maxZ) constructor {
    minX = _minX; minY = _minY; minZ = _minZ;
    maxX = _maxX; maxY = _maxY; maxZ = _maxZ;

    static from_instance = function(_inst) {
        if (!is_struct(_inst.gma_model)) return undefined;
        var _b = _inst.gma_model.bounds;
        var _m = gma_3d_matrix_build(_inst.x,_inst.y,_inst.z,_inst.rotX,_inst.rotY,_inst.image_angle,
                              _inst.image_xscale,_inst.image_yscale,_inst.scaleZ);
        var _out = new GmaAABB(infinity,infinity,infinity,-infinity,-infinity,-infinity);
        for (var _i=0; _i<8; ++_i) {
            var _p = matrix_transform_vertex(_m, (_i & 1) != 0 ? _b.maxX : _b.minX,
                (_i & 2) != 0 ? _b.maxY : _b.minY, (_i & 4) != 0 ? _b.maxZ : _b.minZ);
            _out.minX = min(_out.minX,_p[0]); _out.maxX = max(_out.maxX,_p[0]);
            _out.minY = min(_out.minY,_p[1]); _out.maxY = max(_out.maxY,_p[1]);
            _out.minZ = min(_out.minZ,_p[2]); _out.maxZ = max(_out.maxZ,_p[2]);
        }
        return _out;
    };
    static intersects_aabb = function(_other) {
        return minX <= _other.maxX && maxX >= _other.minX &&
               minY <= _other.maxY && maxY >= _other.minY &&
               minZ <= _other.maxZ && maxZ >= _other.minZ;
    };
    static intersects_sphere = function(_cx,_cy,_cz,_r) {
        var _dx = _cx-clamp(_cx,minX,maxX), _dy = _cy-clamp(_cy,minY,maxY), _dz = _cz-clamp(_cz,minZ,maxZ);
        return _dx*_dx + _dy*_dy + _dz*_dz <= _r*_r;
    };
    static raycast = function(_ox,_oy,_oz,_dx,_dy,_dz,_maxDist=10000) {
        var _hit = __gma_ray_result(_ox,_oy,_oz,_maxDist);
        var _len = sqrt(_dx*_dx+_dy*_dy+_dz*_dz);
        if (_len <= 0 || _maxDist < 0) return _hit;
        var _dir = [_dx/_len,_dy/_len,_dz/_len];
        __gma_ray_box(self,[_ox,_oy,_oz],_dir,_hit,noone);
        if (_hit.hit) {
            _hit.x += _dir[0]*_hit.dist;
            _hit.y += _dir[1]*_hit.dist;
            _hit.z += _dir[2]*_hit.dist;
        }
        return _hit;
    };
}

// Two-sided Möller–Trumbore, with normal facing back towards the ray origin.
function __gma_ray_tri(_tri,_o,_d,_hit,_owner) {
    var _a = _tri.a, _u = _tri.ab, _v = _tri.ac;
    var _px = _d[1]*_v[2]-_d[2]*_v[1], _py = _d[2]*_v[0]-_d[0]*_v[2], _pz = _d[0]*_v[1]-_d[1]*_v[0];
    var _det = _u[0]*_px+_u[1]*_py+_u[2]*_pz;
    if (abs(_det) < 0.0000000001) return;
    var _x = _o[0]-_a[0], _y = _o[1]-_a[1], _z = _o[2]-_a[2];
    var _s = (_x*_px+_y*_py+_z*_pz)/_det;
    if (_s < 0 || _s > 1) return;
    var _qx = _y*_u[2]-_z*_u[1], _qy = _z*_u[0]-_x*_u[2], _qz = _x*_u[1]-_y*_u[0];
    var _t = (_d[0]*_qx+_d[1]*_qy+_d[2]*_qz)/_det;
    if (_t < 0 || _s+_t > 1) return;
    var _dist = (_v[0]*_qx+_v[1]*_qy+_v[2]*_qz)/_det;
    if (_dist < 0 || _dist > _hit.dist) return;
    _hit.hit = true; _hit.owner = _owner; _hit.dist = _dist;
    _hit.nx = _tri.nx*sign(_det); _hit.ny = _tri.ny*sign(_det); _hit.nz = _tri.nz*sign(_det);
}

// Return the vector from the closest point on ABC to the sphere centre.
// Test the three vertex and three edge regions before projecting onto the face.
function __gma_tri_delta(_tri,_x,_y,_z) {
    var _a = _tri.a, _u = _tri.ab, _v = _tri.ac;
    _x -= _a[0]; _y -= _a[1]; _z -= _a[2];
    var _d1 = _u[0]*_x+_u[1]*_y+_u[2]*_z, _d2 = _v[0]*_x+_v[1]*_y+_v[2]*_z;
    var _d3 = _d1-_tri.uu, _d4 = _d2-_tri.uv;
    var _d5 = _d1-_tri.uv, _d6 = _d2-_tri.vv;
    var _s = 0, _t = 0;
    if (_d1 <= 0 && _d2 <= 0) return [_x,_y,_z];
    if (_d3 >= 0 && _d4 <= _d3) _s = 1;
    else if (_d6 >= 0 && _d5 <= _d6) _t = 1;
    else {
        var _vc = _d1*_d4-_d3*_d2, _vb = _d5*_d2-_d1*_d6, _va = _d3*_d6-_d5*_d4;
        if (_vc <= 0 && _d1 >= 0 && _d3 <= 0) _s = _d1/_tri.uu;
        else if (_vb <= 0 && _d2 >= 0 && _d6 <= 0) _t = _d2/_tri.vv;
        else if (_va <= 0 && _d4 >= _d3 && _d5 >= _d6) {
            _t = (_d4-_d3)/((_d4-_d3)+(_d5-_d6));
            _s = 1-_t;
        } else {
            var _h = _x*_tri.nx+_y*_tri.ny+_z*_tri.nz;
            return [_h*_tri.nx,_h*_tri.ny,_h*_tri.nz];
        }
    }
    return [_x-_s*_u[0]-_t*_v[0],_y-_s*_u[1]-_t*_v[1],_z-_s*_u[2]-_t*_v[2]];
}

function __gma_contact(_item,_state,_y,_z,_r,_best) {
    var _b = _item.box, _tri = _item.tri, _x = _state.x;
    if (!_b.intersects_sphere(_x,_y,_z,_r)) return;
    var _nx, _ny, _nz;
    if (is_struct(_tri)) {
        var _delta = __gma_tri_delta(_tri,_x,_y,_z);
        _nx = _delta[0]; _ny = _delta[1]; _nz = _delta[2];
    } else {
        _nx = _x-clamp(_x,_b.minX,_b.maxX);
        _ny = _y-clamp(_y,_b.minY,_b.maxY);
        _nz = _z-clamp(_z,_b.minZ,_b.maxZ);
    }
    var _len = sqrt(_nx*_nx+_ny*_ny+_nz*_nz);
    if (_len > _r) return;
    var _push = _r-_len;
    if (_len > 0.000000001) {
        _nx /= _len; _ny /= _len; _nz /= _len;
    } else if (is_struct(_tri)) {
        var _side = (_tri.nx*_state.vx+_tri.ny*_state.vy+_tri.nz*_state.vz > 0) ? -1 : 1;
        _nx = _side*_tri.nx; _ny = _side*_tri.ny; _nz = _side*_tri.nz;
    } else {
        // Centre inside a solid box: escape by the nearest face, including the radius.
        var _gap = min(_x-_b.minX,_b.maxX-_x,_y-_b.minY,_b.maxY-_y,_z-_b.minZ,_b.maxZ-_z);
        _push += _gap;
        _nx = 0; _ny = 0; _nz = 0;
        if (_gap == _y-_b.minY) _ny = -1;
        else if (_gap == _b.maxY-_y) _ny = 1;
        else if (_gap == _x-_b.minX) _nx = -1;
        else if (_gap == _b.maxX-_x) _nx = 1;
        else if (_gap == _z-_b.minZ) _nz = -1;
        else _nz = 1;
    }
    if (GMA_Z_UP ? _nz > 0.5 : _ny < -0.5) _state.on_ground = true;
    if (_push <= _best.push) return;
    _best.push = _push; _best.nx = _nx; _best.ny = _ny; _best.nz = _nz;
}

function __gma_cell(_i,_j,_k) {
    return string(_i) + ":" + string(_j) + ":" + string(_k);
}

function GmaCollisionWorld(_cellSize=128) constructor {
    cellSize = _cellSize > 0 ? _cellSize : 128;
    cells = {};
    queryId = 0;

    static _insert = function(_b,_tri,_owner) {
        var _item = {box:_b,tri:_tri,owner:_owner,seen:0};
        var _x1 = floor(_b.maxX/cellSize), _y1 = floor(_b.maxY/cellSize), _z1 = floor(_b.maxZ/cellSize);
        for (var _i=floor(_b.minX/cellSize); _i<=_x1; ++_i)
        for (var _j=floor(_b.minY/cellSize); _j<=_y1; ++_j)
        for (var _k=floor(_b.minZ/cellSize); _k<=_z1; ++_k) {
            var _key = __gma_cell(_i,_j,_k);
            var _bucket = cells[$ _key];
            if (is_undefined(_bucket)) {
                _bucket = {items:[]};
                cells[$ _key] = _bucket;
            }
            array_push(_bucket.items,_item);
        }
    };
    static add_aabb = function(_aabb,_owner=noone) {
        _insert(_aabb,undefined,_owner);
    };

    static add_model_mesh = function(_model,_x,_y,_z,_rx,_ry,_rz,_sx,_sy,_sz,_owner=noone) {
        var _verts = _model.collisionTris;
        if (!is_array(_verts)) return 0;
        var _m = gma_3d_matrix_build(_x,_y,_z,_rx,_ry,_rz,_sx,_sy,_sz);
        var _count = 0;
        for (var _i=0; _i+8<array_length(_verts); _i+=9) {
            var _a = matrix_transform_vertex(_m,_verts[_i],_verts[_i+1],_verts[_i+2]);
            var _b = matrix_transform_vertex(_m,_verts[_i+3],_verts[_i+4],_verts[_i+5]);
            var _c = matrix_transform_vertex(_m,_verts[_i+6],_verts[_i+7],_verts[_i+8]);
            var _u = [_b[0]-_a[0],_b[1]-_a[1],_b[2]-_a[2]];
            var _v = [_c[0]-_a[0],_c[1]-_a[1],_c[2]-_a[2]];
            var _nx = _u[1]*_v[2]-_u[2]*_v[1], _ny = _u[2]*_v[0]-_u[0]*_v[2], _nz = _u[0]*_v[1]-_u[1]*_v[0];
            var _len = sqrt(_nx*_nx+_ny*_ny+_nz*_nz);
            if (_len <= 0.0000000001) continue;
            var _box = new GmaAABB(min(_a[0],_b[0],_c[0]),min(_a[1],_b[1],_c[1]),min(_a[2],_b[2],_c[2]),
                max(_a[0],_b[0],_c[0]),max(_a[1],_b[1],_c[1]),max(_a[2],_b[2],_c[2]));
            var _tri = {a:_a,ab:_u,ac:_v,nx:_nx/_len,ny:_ny/_len,nz:_nz/_len,
                uu:_u[0]*_u[0]+_u[1]*_u[1]+_u[2]*_u[2], uv:_u[0]*_v[0]+_u[1]*_v[1]+_u[2]*_v[2],
                vv:_v[0]*_v[0]+_v[1]*_v[1]+_v[2]*_v[2]};
            _insert(_box,_tri,_owner);
            ++_count;
        }
        return _count;
    };

    static register_room_props = function() {
        var _factory = new GmaAABB(0,0,0,0,0,0);
        var _world = self;
        with (all) {
            if (!variable_instance_exists(id, "gma_model") || !is_struct(gma_model)) continue;
            var _col = variable_instance_exists(id, "collider") ? collider : "none";
            if (_col == "aabb") {
                _world.add_aabb(_factory.from_instance(id), id);
            } else if (_col == "mesh") {
                _world.add_model_mesh(gma_model, x, y, z, rotX, rotY, image_angle,
                    image_xscale, image_yscale, scaleZ, id);
            }
        }
    };

    // Traverse cells in distance order (3D DDA). Test a spanning primitive once per ray.
    static raycast = function(_ox,_oy,_oz,_dx,_dy,_dz,_maxDist=10000) {
        var _hit = __gma_ray_result(_ox,_oy,_oz,_maxDist);
        var _len = sqrt(_dx*_dx+_dy*_dy+_dz*_dz);
        if (_len <= 0 || _maxDist < 0) return _hit;
        var _o = [_ox,_oy,_oz], _d = [_dx/_len,_dy/_len,_dz/_len];
        var _cell = [], _step = [], _next = [], _delta = [];
        for (var _i=0; _i<3; ++_i) {
            _cell[_i] = floor(_o[_i]/cellSize);
            _step[_i] = sign(_d[_i]);
            var _wall = (_cell[_i]+(_d[_i]>0 ? 1 : 0))*cellSize;
            _next[_i] = _d[_i]==0 ? infinity : (_wall-_o[_i])/_d[_i];
            _delta[_i] = _d[_i]==0 ? infinity : cellSize/abs(_d[_i]);
        }
        ++queryId;
        while (true) {
            var _bucket = cells[$ __gma_cell(_cell[0],_cell[1],_cell[2])];
            if (is_struct(_bucket)) {
                for (var _j=0; _j<array_length(_bucket.items); ++_j) {
                    var _item = _bucket.items[_j];
                    if (_item.seen == queryId) continue;
                    _item.seen = queryId;
                    if (is_struct(_item.tri)) __gma_ray_tri(_item.tri,_o,_d,_hit,_item.owner);
                    else __gma_ray_box(_item.box,_o,_d,_hit,_item.owner);
                }
            }
            var _axis = _next[0] < _next[1] ? 0 : 1;
            if (_next[2] < _next[_axis]) _axis = 2;
            if (_next[_axis] > _hit.dist) break;
            _cell[_axis] += _step[_axis];
            _next[_axis] += _delta[_axis];
        }
        if (_hit.hit) {
            _hit.x += _d[0]*_hit.dist;
            _hit.y += _d[1]*_hit.dist;
            _hit.z += _d[2]*_hit.dist;
        }
        return _hit;
    };

    static _sphere_contacts = function(_state,_cy,_cz,_r,_best) {
        ++queryId;
        var _x1 = floor((_state.x+_r)/cellSize), _y1 = floor((_cy+_r)/cellSize), _z1 = floor((_cz+_r)/cellSize);
        for (var _i=floor((_state.x-_r)/cellSize); _i<=_x1; ++_i)
        for (var _j=floor((_cy-_r)/cellSize); _j<=_y1; ++_j)
        for (var _k=floor((_cz-_r)/cellSize); _k<=_z1; ++_k) {
            var _bucket = cells[$ __gma_cell(_i,_j,_k)];
            if (is_undefined(_bucket)) continue;
            for (var _n=0; _n<array_length(_bucket.items); ++_n) {
                var _item = _bucket.items[_n];
                if (_item.seen == queryId) continue;
                _item.seen = queryId;
                __gma_contact(_item,_state,_cy,_cz,_r,_best);
            }
        }
    };

    // Position is the lower sphere centre. Height is total capsule height (0 = sphere).
    // Substep the displacement to prevent jumping across thin faces, then slide tangentially.
    static move_and_slide = function(_x,_y,_z,_vx,_vy,_vz,_radius,_height=0,_maxSlides=3) {
        var _s = {x:_x,y:_y,z:_z,vx:_vx,vy:_vy,vz:_vz,hit:false,on_ground:false,
                  hit_normal_x:0,hit_normal_y:0,hit_normal_z:0};
        if (_radius <= 0) {
            _s.x += _vx; _s.y += _vy; _s.z += _vz;
            return _s;
        }
        var _span = max(0,_height-2*_radius);
        var _steps = max(1,ceil(2*sqrt(_vx*_vx+_vy*_vy+_vz*_vz)/_radius));
        var _best = {push:-1,nx:0,ny:0,nz:0};
        repeat (_steps) {
            _s.x += _s.vx/_steps; _s.y += _s.vy/_steps; _s.z += _s.vz/_steps;
            _s.on_ground = false;
            repeat (_maxSlides) {
                _best.push = -1;
                _sphere_contacts(_s,_s.y,_s.z,_radius,_best);
                if (_span > 0) _sphere_contacts(_s,_s.y-(GMA_Z_UP ? 0 : _span),_s.z+(GMA_Z_UP ? _span : 0),_radius,_best);
                if (_best.push < 0) break;
                var _nx = _best.nx, _ny = _best.ny, _nz = _best.nz;
                _s.hit = true;
                _s.hit_normal_x = _nx; _s.hit_normal_y = _ny; _s.hit_normal_z = _nz;
                _s.x += _nx*_best.push; _s.y += _ny*_best.push; _s.z += _nz*_best.push;
                var _into = min(0,_nx*_s.vx+_ny*_s.vy+_nz*_s.vz);
                _s.vx -= _nx*_into; _s.vy -= _ny*_into; _s.vz -= _nz*_into;
                if (_best.push == 0) break;
            }
        }
        return _s;
    };
}
