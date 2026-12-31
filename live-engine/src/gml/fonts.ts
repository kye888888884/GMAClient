import { constants, type Registry } from './builtins.ts'
import { FONT } from './geometry.ts'
import type { GmlRuntime } from './runtime.ts'
import { int, Struct, type Value } from './values.ts'

export function fontBuiltins(rt: GmlRuntime, texture: (path: string) => number): Registry {
  const fonts = rt.assets.fontInfo ?? []
  const get = (id: Value) => fonts[int(id) - FONT]
  const groups = new Map<string, number[]>()
  fonts.forEach((font, i) => {
    const group = font.textureGroupId?.name ?? 'Default'
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(FONT + i)
  })
  return {
    font_exists: a => +!!get(a[0]),
    font_get_name: a => get(a[0])?.name,
    font_get_uvs: a => get(a[0]) ? [0,0,1,1] : [],
    font_get_info: a => {
      const font = get(a[0])
      if (!font) return undefined
      const info = new Struct(), glyphs = new Struct()
      for (const [key, g] of Object.entries(font.glyphs ?? {})) {
        rt.vm.spend(8)
        const glyph = new Struct()
        Object.assign(glyph.fields, { char: g.character, x: g.x, y: g.y, w: g.w, h: g.h, offset: g.offset, shift: g.shift })
        glyphs.fields[key] = glyph
      }
      Object.assign(info.fields, {
        name: font.fontName, size: font.size, ascenderOffset: font.ascenderOffset ?? 0, glyphs,
        sdfEnabled: +!!font.usesSDF, sdfSpread: font.sdfSpread ?? 0,
        texture: font.bitmap ? texture(font.bitmap.path) : -1,
      })
      return info
    },
    asset_get_ids: a => {
      if (a[0] !== constants.asset_font) throw new Error('폰트 외의 리소스 목록은 지원하지 않습니다.')
      return fonts.map((_,i) => FONT + i)
    },
    asset_get_tags: a => [...(get(a[0])?.tags ?? [])],
    texturegroup_get_names: () => [...groups.keys()],
    texturegroup_get_fonts: a => [...(groups.get(String(a[0])) ?? [])],
    texturegroup_get_status: a => groups.has(String(a[0])) ? constants.texturegroup_status_loaded : -1,
  }
}
