import assert from "node:assert/strict";
import {
  PROP, CAMERA, projectPoint, placementOnPlane, planePose, patchPlane,
  valuesOf, patchSpatial, visitBounds, footprint
} from "../src/components/room3d/instances.js";

const base = {
  objectId:{name:PROP}, x:31, y:-17, rotation:13, scaleX:-2, scaleY:3,
  properties:[{propertyId:{name:"custom"},value:"unchanged"}]
};
const prop = patchSpatial(base,{model:"test",z:-91,scaleZ:4,rotX:23,rotY:-35});
const camera = patchSpatial({...base,objectId:{name:CAMERA}},{yaw:42,pitch:21});
const models = new Map([["test",{bounds:[-11,-13,-17,22,27,36]}]]);
const snapshot = structuredClone(prop);
const position = i => [i.x,i.y,valuesOf(i).z];
const transform = i => {
  const v=valuesOf(i);
  return [i.scaleX,i.scaleY,v.scaleZ,v.rotX,v.rotY,i.rotation];
};
for (const [plane,x,y,placed,moved,scaled] of [
  ["XY",31,-17,[31,-17,0],[10,20,-91],[5,6,4,23,-35,7]],
  ["XZ",31,91,[31,0,-91],[10,-17,-20],[5,3,6,23,7,13]],
  ["YZ",91,-17,[0,-17,-91],[31,20,-10],[-2,6,5,7,-35,13]]
]) {
  assert.deepEqual(projectPoint(...position(prop),plane),{x,y});
  assert.deepEqual(placementOnPlane({x,y},plane),{x:placed[0],y:placed[1],z:placed[2]});
  const pose=planePose(prop,plane);
  assert.deepEqual([pose.x,pose.y],[x,y]);
  const result=patchPlane(prop,{x:10,y:20,scaleX:5,scaleY:6,rotation:7},plane);
  assert.deepEqual(position(result),moved);
  assert.deepEqual(transform(result),scaled);
  assert.deepEqual(result.properties[0],base.properties[0]);
  assert.deepEqual(prop,snapshot);

  // All eight transformed corners must remain selectable, including mirrored meshes.
  const box=footprint(prop,models,plane);
  const a=pose.rotation*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
  let count=0;
  visitBounds(prop,models,(wx,wy,wz)=>{
    const pt=projectPoint(wx,wy,wz,plane);
    const dx=pt.x-x,dy=pt.y-y;
    const u=(dx*c-dy*s)/pose.scaleX+box.xorigin;
    const v=(dx*s+dy*c)/pose.scaleY+box.yorigin;
    assert.ok(u>=-1e-8 && u<=box.width+1e-8 && v>=-1e-8 && v<=box.height+1e-8);
    count++;
  });
  assert.equal(count,8);
}
assert.equal(placementOnPlane({x:2,y:9},"XY",true).z,-256);
for (const [plane,yaw,pitch] of [["XZ",11,21],["YZ",42,11]]) {
  const edited=patchPlane(camera,{rotation:11},plane);
  const v=valuesOf(edited);
  assert.deepEqual([v.yaw,v.pitch,planePose(edited,plane).rotation],[yaw,pitch,11]);
}
const sprite={x:10,y:20,objectId:{name:"obj_sprite"}};
assert.equal(planePose(sprite,"YZ"),sprite);
assert.deepEqual(patchPlane(sprite,{y:30},"XY"),{...sprite,y:30});
for (const [plane,screen,moved,scaled] of [
  ["XY",[31,-17],[10,20,-91],[5,6,4,23,-35,7]],
  ["XZ",[31,91],[10,-17,-20],[5,3,6,23,7,13]],
  ["YZ",[-17,91],[31,10,-20],[-2,5,6,-7,-35,13]]
]) {
  const pose=planePose(prop,plane,true);
  assert.deepEqual([pose.x,pose.y],screen);
  const point=placementOnPlane({x:pose.x,y:pose.y},plane,false,true);
  assert.deepEqual(projectPoint(point.x,point.y,point.z,plane,true),{x:pose.x,y:pose.y});
  const result=patchPlane(prop,{x:10,y:20,scaleX:5,scaleY:6,rotation:7},plane,true);
  assert.deepEqual(position(result),moved);
  assert.deepEqual(transform(result),scaled);
  const after=planePose(result,plane,true);
  assert.deepEqual([after.x,after.y,after.scaleX,after.scaleY,after.rotation],[10,20,5,6,7]);
}
assert.equal(placementOnPlane({x:1,y:2},"XY",true,true).z,256);
assert.equal(valuesOf(patchPlane(camera,{rotation:-60},"XY",true),true).yaw,60);
console.log("Room XY/XZ/YZ placement, edits, projected bounds and camera angles passed");
