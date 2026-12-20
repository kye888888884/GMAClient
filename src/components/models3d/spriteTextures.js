import * as THREE from "three";

export function spriteTexture(cache, spriteName, subimg, repeat, mtime, draw, report) {
  const url = "/local/sprites/"+encodeURIComponent(spriteName)+"/frame/"+subimg+"?v="+(mtime??0);
  const key = url+":"+repeat;
  if (!cache.has(key)) {
    const texture = new THREE.TextureLoader().load(url,draw,undefined,()=>{
      if (cache.get(key) !== texture) return;
      cache.delete(key);
      texture.dispose();
      report(spriteName+" 프레임을 불러오지 못했습니다.");
    });
    texture.flipY = false;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;
    texture.wrapS = texture.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    cache.set(key,texture);
  }
  return {key,texture:cache.get(key)};
}
