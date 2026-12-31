import type { GmlObject, PropertyOverride } from '../types/gml.ts'
import type { Vars } from './values.ts'

type Definitions = Map<string,{ type:number; value:string|number }>

// Decode only literal object editor fields. Do not treat arbitrary .yy strings
// as executable code or allow them to replace built-in instance identity.
function literal(type:number, raw:string) {
  if (type===2) return String(raw)
  if (type===3) return Number(/^(?:true|1)$/i.test(String(raw)))
  if (type===0 || type===1) {
    const n=Number(raw)
    if (Number.isFinite(n)) return type===1 ? Math.trunc(n) : n
  }
}
function apply(fields:Definitions, overrides?:PropertyOverride[]) {
  for (const item of overrides??[]) {
    const key=item.propertyId?.name, def=fields.get(key)
    if (!def) continue
    const value=literal(def.type,item.value)
    if (value!==undefined) fields.set(key,{type:def.type,value})
  }
}
export function propertyDefaults(parents:GmlObject[]) {
  const fields:Definitions=new Map()
  for (const obj of parents) {
    for (const {name,varType,value} of obj.properties??[]) {
      if (!/^[a-z_]\w{0,95}$/i.test(name) || /^(?:id|object_index|layer|depth|room|__proto__|constructor|prototype)$/.test(name)) continue
      const initial=literal(varType,value)
      if (initial!==undefined) fields.set(name,{type:varType,value:initial})
    }
    apply(fields,obj.overriddenProperties)
  }
  return fields.size ? fields : undefined
}
export function initProperties(dst:Vars, defaults:Definitions, overrides?:PropertyOverride[]) {
  for (const [key,def] of defaults) dst[key]=def.value
  for (const item of overrides??[]) {
    const key=item.propertyId?.name, def=defaults.get(key)
    if (def) dst[key]=literal(def.type,item.value)??def.value
  }
}
