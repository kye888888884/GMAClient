export interface VertexField {
  semantic: 'position'|'normal'|'colour'|'texcoord'|'custom'
  components: number
  packed?: boolean
}
export interface MeshLayout {
  stride:number
  attributes:(VertexField & { offset:number; slot:number })[]
}

// The four conventional shader attributes are identified by name. Extra
// attributes use declaration order, even when GLSL optimizes some away.
const slots = {position:0,texcoord:1,colour:2,normal:3,custom:-1}
export function meshLayout(fields: VertexField[]): MeshLayout {
  let stride=0, extra=4
  const used = new Set<number>()
  const attributes=fields.map(field=>{
    const offset=stride
    stride+=field.packed ? 4 : 4*field.components
    let slot=slots[field.semantic]
    if (slot<0 || used.has(slot)) slot=extra++
    used.add(slot)
    return {...field,offset,slot}
  })
  if (!stride || stride>255) throw new Error('정점 형식 크기를 확인하세요.')
  return {stride,attributes}
}
export const gmvbLayout=meshLayout([
  {semantic:'position',components:3},{semantic:'normal',components:3},
  {semantic:'colour',components:4,packed:true},{semantic:'texcoord',components:2},
])
export function attributeNames(source:string) {
  const names=['in_Position','in_TextureCoord','in_Colour','in_Normal']
  const clean=source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,' ')
  for (const [,name] of clean.matchAll(/\battribute\s+(?:(?:highp|mediump|lowp)\s+)?\w+\s+(\w+)/g)) {
    if (!names.includes(name)) names.push(name)
  }
  return names
}
