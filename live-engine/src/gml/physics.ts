import { Box, Circle, Vec2, World, type Body } from 'planck'
import type { Registry } from './builtins.ts'
import { Instance } from './geometry.ts'
import type { GmlRuntime } from './runtime.ts'
import { DEG, int, num, truth, type Value } from './values.ts'

interface Shape {
  box?:[number,number]
  radius?:number
  density:number
  friction:number
  restitution:number
  group:number
  linearDamping:number
  angularDamping:number
  sensor:boolean
}
interface Binding { body:Body; enabled:boolean; fixtures:number }
function finite(v:Value) {
  const n=num(v)
  if (!Number.isFinite(n) || Math.abs(n)>1e8) throw new Error('유효한 물리 수치가 필요합니다.')
  return n
}

// Physics objects are created from the project's own fixture declarations.
// Keep world objects private to one runtime and expose only numeric IDs to GML.
export class RoomPhysics {
  private rt:GmlRuntime
  private world?:World
  private scale=0.1
  private serial=0
  private definitions=new Map<number,Shape>()
  private bindings=new Map<Instance,Binding>()
  private fixtureCount=0
  private contacts=new Map<Instance,Set<Instance>>()
  constructor(rt:GmlRuntime) { this.rt=rt }
  get active() { return !!this.world || !!this.definitions.size }
  has(i:Instance) { return this.bindings.has(i) }
  reset() {
    this.world=undefined
    this.bindings.clear()
    this.definitions.clear()
    this.contacts.clear()
    this.fixtureCount=0
  }
  destroy(i:Instance) {
    const binding=this.bindings.get(i)
    if (!binding) return
    this.world?.destroyBody(binding.body)
    this.fixtureCount-=binding.fixtures
    this.bindings.delete(i)
    this.contacts.delete(i)
  }
  private create(scale:number) {
    if (scale<=0 || scale>100) throw new Error('픽셀당 미터 단위를 확인하세요.')
    if (this.bindings.size) throw new Error('이미 물리 인스턴스가 있는 룸입니다.')
    this.world=new World(new Vec2(0,0))
    this.scale=scale
  }
  private requireWorld() {
    if (!this.world) throw new Error('먼저 물리 월드를 생성하세요.')
    return this.world
  }
  private wantsCollision(a:Instance,b:Instance) {
    const events=this.rt.classes.get(a.fields.object_index)?.collisions
    return events?.size && this.rt.classes.get(b.fields.object_index)?.ancestry.some(id=>events.has(id))
  }
  private bind(target:Instance,def:Shape,x:number,y:number) {
    const world=this.requireWorld(), k=this.scale
    if (++this.fixtureCount>8192) throw new Error('룸의 물리 고정 장치 한도를 넘었습니다.')
    if (!def.box && !def.radius) throw new Error('물리 형상을 먼저 지정하세요.')
    let bound=this.bindings.get(target)
    const f=target.fields
    if (!bound) {
      if (this.bindings.size>=2048) throw new Error('룸의 물리 인스턴스 한도를 넘었습니다.')
      const body=world.createBody({type:def.density>0?'dynamic':'static',position:new Vec2(f.x*k,f.y*k),
        angle:-f.image_angle*DEG,linearDamping:def.linearDamping,angularDamping:def.angularDamping,userData:target})
      this.bindings.set(target,bound={body,fixtures:0,enabled:true})
    } else if (def.density>0 && bound.body.isStatic()) bound.body.setDynamic()
    this.rt.vm.spend(8+bound.fixtures++)
    const offset=new Vec2(x*k,y*k)
    const shape=def.box ? new Box(def.box[0]*k,def.box[1]*k,offset,0) : new Circle(offset,def.radius!*k)
    const fixture=bound.body.createFixture(shape,{density:def.density,friction:def.friction,
      restitution:def.restitution,isSensor:def.sensor,filterGroupIndex:def.group})
    // GameMaker uses Collision events (including inherited and empty events)
    // as its default filter. Explicit equal nonzero groups override that rule.
    fixture.shouldCollide=other=>{
      const g=fixture.getFilterGroupIndex()
      if (g && g===other.getFilterGroupIndex()) return g>0
      const b=other.getBody().getUserData() as Instance
      return !!(this.wantsCollision(target,b) || this.wantsCollision(b,target))
    }
    return ++this.serial
  }
  private sync(i:Instance,body:Body) {
    const pos=body.getPosition(), f=i.fields
    f.x=pos.x/this.scale
    f.y=pos.y/this.scale
    f.image_angle=-body.getAngle()/DEG
    i.box=undefined
  }
  touching(a:Instance,b:Instance) { return this.contacts.get(a)?.has(b)??false }
  step() {
    if (!this.world) return
    this.rt.vm.spend(this.bindings.size+this.fixtureCount)
    for (const [i,{body,enabled}] of this.bindings) {
      const active=enabled && i.active && !i.destroyed
      if (body.isActive()!==active) body.setActive(active)
    }
    this.world.step(1/this.rt.gameSpeed)
    this.contacts.clear()
    for (let c=this.world.getContactList();c;c=c.getNext()) {
      this.rt.vm.spend()
      if (!c.isTouching() || !c.isEnabled()) continue
      const a=c.getFixtureA().getBody().getUserData() as Instance
      const b=c.getFixtureB().getBody().getUserData() as Instance
      if (!this.contacts.has(a)) this.contacts.set(a,new Set())
      if (!this.contacts.has(b)) this.contacts.set(b,new Set())
      this.contacts.get(a)!.add(b)
      this.contacts.get(b)!.add(a)
    }
    for (const [i,{body}] of this.bindings) if (body.isActive()) this.sync(i,body)
  }
  read(i:Instance,key:string) {
    const binding=this.bindings.get(i)
    if (!binding) return undefined
    const {body}=binding,k=this.scale,fps=this.rt.gameSpeed
    const v=body.getLinearVelocity()
    switch (key) {
      case 'phy_active': return +binding.enabled
      case 'phy_fixed_rotation': return +body.isFixedRotation()
      case 'phy_sleeping': return +!body.isAwake()
      case 'phy_mass': return body.getMass()
      case 'phy_position_x': return body.getPosition().x/k
      case 'phy_position_y': return body.getPosition().y/k
      case 'phy_rotation': return body.getAngle()/DEG
      case 'phy_angular_velocity': return body.getAngularVelocity()/DEG
      case 'phy_speed': return Math.hypot(v.x,v.y)/k/fps
      case 'phy_speed_x': return v.x/k/fps
      case 'phy_speed_y': return v.y/k/fps
      case 'phy_linear_velocity_x': return v.x/k
      case 'phy_linear_velocity_y': return v.y/k
    }
  }
  write(i:Instance,key:string,value:Value) {
    const binding=this.bindings.get(i)
    if (!binding) return false
    const {body}=binding, k=this.scale, fps=this.rt.gameSpeed
    const p=body.getPosition(),v=body.getLinearVelocity()
    const n=finite(value)
    switch (key) {
      case 'phy_active': binding.enabled=truth(value); body.setActive(i.active && binding.enabled); break
      case 'phy_fixed_rotation': body.setFixedRotation(truth(value)); break
      case 'phy_position_x': body.setPosition(new Vec2(n*k,p.y)); break
      case 'phy_position_y': body.setPosition(new Vec2(p.x,n*k)); break
      case 'phy_rotation': body.setAngle(n*DEG); break
      case 'phy_angular_velocity': body.setAngularVelocity(n*DEG); break
      case 'phy_speed_x': body.setLinearVelocity(new Vec2(n*k*fps,v.y)); break
      case 'phy_speed_y': body.setLinearVelocity(new Vec2(v.x,n*k*fps)); break
      case 'phy_linear_velocity_x': body.setLinearVelocity(new Vec2(n*k,v.y)); break
      case 'phy_linear_velocity_y': body.setLinearVelocity(new Vec2(v.x,n*k)); break
      default:return false
    }
    body.setAwake(true)
    this.sync(i,body)
    return true
  }
  builtins():Registry {
    const get=(id:Value)=>{
      const d=this.definitions.get(int(id))
      if (!d) throw new Error('물리 형상 ID가 올바르지 않습니다.')
      return d
    }
    const set=(key:'density'|'friction'|'restitution'|'linearDamping'|'angularDamping')=>(a:Value[])=>{
      get(a[0])[key]=Math.max(0,finite(a[1]))
      return undefined
    }
    const bind=(a:Value[])=>{
      const def=get(a[0])
      let id=-1
      for (const target of this.rt.targets(a[1])) id=this.bind(target,def,finite(a[2]??0),finite(a[3]??0))
      return id
    }
    const force=(impulse:boolean)=>(a:Value[],self:import('./values.ts').Struct)=>{
      const body=self instanceof Instance && this.bindings.get(self)?.body
      if (!body) throw new Error('힘을 적용할 물리 인스턴스가 없습니다.')
      const point=new Vec2(finite(a[0])*this.scale,finite(a[1])*this.scale)
      const vector=new Vec2(finite(a[2]),finite(a[3]))
      if (impulse) body.applyLinearImpulse(vector,point,true)
      else body.applyForce(vector,point,true)
      return undefined
    }
    return {
      physics_world_create:a=>{this.create(finite(a[0]));return undefined},
      physics_world_gravity:a=>{this.requireWorld().setGravity(new Vec2(finite(a[0]),finite(a[1])));return undefined},
      physics_fixture_create:()=>{
        if (this.definitions.size>=2048) throw new Error('사용하지 않는 물리 형상을 해제하세요.')
        this.definitions.set(++this.serial,{density:0,friction:.2,restitution:0,linearDamping:0,angularDamping:0,group:0,sensor:false})
        return this.serial
      },
      physics_fixture_delete:a=>{this.definitions.delete(int(a[0]));return undefined},
      physics_fixture_set_density:set('density'),physics_fixture_set_friction:set('friction'),
      physics_fixture_set_restitution:set('restitution'),physics_fixture_set_linear_damping:set('linearDamping'),
      physics_fixture_set_angular_damping:set('angularDamping'),
      physics_fixture_set_sensor:a=>{get(a[0]).sensor=truth(a[1]);return undefined},
      physics_fixture_set_collision_group:a=>{get(a[0]).group=int(a[1]);return undefined},
      physics_fixture_set_box_shape:a=>{
        const d=get(a[0]),w=Math.abs(finite(a[1])),h=Math.abs(finite(a[2]))
        if (!w || !h) throw new Error('물리 상자 크기는 0보다 커야 합니다.')
        d.box=[w,h];d.radius=undefined;return undefined
      },
      physics_fixture_set_circle_shape:a=>{
        const d=get(a[0]),r=finite(a[1])
        if (r<=0) throw new Error('물리 원 반지름은 0보다 커야 합니다.')
        d.radius=r;d.box=undefined;return undefined
      },
      physics_fixture_bind:bind, physics_fixture_bind_ext:bind,
      physics_apply_force:force(false),physics_apply_impulse:force(true),
    }
  }
}
