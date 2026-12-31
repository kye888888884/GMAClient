import type { FontAsset } from '../gml/resources.ts'
import type { DrawSystem } from './drawing.ts'

type Glyph=NonNullable<FontAsset['glyphs']>[string]
interface Metrics {height:number; kerning:Map<number,number>}
const metrics=new WeakMap<FontAsset,Metrics>()

// Use atlas rectangles and advances for both measurement and display. Keep
// the browser fallback for missing glyphs, SDF-only faces and editor drafts.
export function bitmapText(font:FontAsset|undefined,text:string) {
  if (!font?.bitmap || !font.glyphs || font.usesSDF || !text) return
  let info=metrics.get(font)
  if (!info) {
    let height=0
    for (const g of Object.values(font.glyphs)) height=Math.max(height,g.h)
    const kerning=new Map<number,number>()
    for (const pair of font.kerningPairs??[]) kerning.set(pair.first*0x110000+pair.second,pair.amount)
    info={height:font.lineHeight||height,kerning}
    metrics.set(font,info)
  }
  if (!(info.height>0)) return
  const bitmap=font.bitmap
  let width=0
  const lines:{chars:{g:Glyph;x:number}[];width:number}[]=[]
  for (const line of text.slice(0,8192).split(/\r?\n/)) {
    const chars:{g:Glyph;x:number}[]=[]
    let prev=-1,pen=0
    for (const ch of line) {
      const code=ch.codePointAt(0)!
      const g=font.glyphs[code]
      if (!g || g.x<0 || g.y<0 || g.x+g.w>bitmap.w || g.y+g.h>bitmap.h || !Number.isFinite(g.shift)) return
      pen+=info.kerning.get(prev*0x110000+code)??0
      if (g.w && g.h) chars.push({g,x:pen+(g.offset??0)})
      prev=code
      pen+=g.shift
    }
    lines.push({chars,width:pen})
    width=Math.max(width,pen)
  }
  const lineHeight=info.height, height=lines.length*lineHeight
  return {width,height,draw(draw:DrawSystem,x:number,y:number,sx:number,sy:number,angle:number) {
    const s=draw.state
    for (const [row,line] of lines.entries()) {
      for (const {g,x:offset} of line.chars) {
        draw.quad(bitmap.path,x,y,g.w*sx,g.h*sy,(line.width*s.halign/2-offset)*sx,
          (height*s.valign/2-row*lineHeight)*sy,angle,s.colour,s.alpha,
          g.x/bitmap.w,g.y/bitmap.h,(g.x+g.w)/bitmap.w,(g.y+g.h)/bitmap.h)
      }
    }
  }}
}
