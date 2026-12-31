// Use the supplied GMA alpha masks in both renderers. Inline the small PNGs
// in the worker so opening a project does not require 13 extra requests.
// pt_shape_pixel uses a unit white quad, avoiding a mostly empty 64px image.
export async function loadParticleTextures(images: Map<string, ImageBitmap | OffscreenCanvas>) {
  const urls = import.meta.glob<string>('./assets/particle_shapes/*.png', {
    eager:true, query:'?inline', import:'default',
  })
  const result = await Promise.allSettled(Object.entries(urls).map(async ([path,url]) => {
    const id = path.slice(path.lastIndexOf('/')+1,-4)
    const binary = atob(url.slice(url.indexOf(',')+1))
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes],{type:'image/png'}), {
      premultiplyAlpha:'none',colorSpaceConversion:'none',
    })
    images.set('particle:'+id,bitmap)
  }))
  const error = result.find(r => r.status === 'rejected')
  if (error) throw error.reason
}
