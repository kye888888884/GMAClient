import * as THREE from "three";

// A half turn about X is its own inverse. Keep source buffers, normals and
// transforms in GM coordinates and cross this boundary only for display.
export function flipYZ(v) {
  return v.set(v.x,-v.y,-v.z);
}

export function gmSpace(scene) {
  const root=new THREE.Group();
  root.quaternion.set(1,0,0,0);
  scene.add(root);
  root.updateMatrixWorld();
  return root;
}
