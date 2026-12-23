import * as THREE from "three";

// This conversion is its own inverse. GameMaker always keeps +Y down in XY.
// The legacy convention additionally reverses Z for the Three.js viewport.
export function displayPoint(v,zUp=false) {
  return v.set(v.x,-v.y,zUp?v.z:-v.z);
}

export function gmSpace(scene,zUp=false) {
  const root=new THREE.Group();
  if (zUp) root.scale.y=-1;
  else root.quaternion.set(1,0,0,0);
  scene.add(root);
  root.updateMatrixWorld();
  return root;
}
