import type { GmlObject, PropertyOverride } from '../types/gml.ts'
import { NOONE, type Vars } from './values.ts'

type Definitions = Map<string,{ type:number; value:string|number }>

// Decode only literal object editor fields. Do not treat arbitrary .yy strings
// as executable code or allow them to replace built-in instance identity.
function literal(type:number, raw:string) {
  if (type===2) return String(raw)
  if (type===3) return Number(/^(?:true|1)$/i.test(String(raw)))
  // Asset references use the same ID table as resource names in GML.
  if (type===5) return String(raw)
  if (type===6) {
    const value=String(raw).trim()
    if (/^"(?:[^"\\]|\\.)*"$/.test(value)) {
      try { return JSON.parse(value) as string } catch { return }
    }
    if (Number.isFinite(Number(value))) return Number(value)
  }
  if (type===7 && /^\$[\da-f]{6,8}$/i.test(raw)) return parseInt(raw.slice(1),16)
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
export function initProperties(dst:Vars, defaults:Definitions, ids:ReadonlyMap<string,number>, overrides?:PropertyOverride[]) {
  const resolve=(type:number,value:string|number)=>type===5 ? ids.get(String(value))??NOONE : value
  for (const [key,def] of defaults) dst[key]=resolve(def.type,def.value)
  for (const item of overrides??[]) {
    const key=item.propertyId?.name, def=defaults.get(key)
    if (def) dst[key]=resolve(def.type,literal(def.type,item.value)??def.value)
  }
}
