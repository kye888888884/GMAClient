import type { Bounds, Instance } from './geometry.ts'

// R-tree traversal is observable in GML: two colliders can both destroy the
// same projectile. Keep the runner's compact branches and deterministic ties
// rather than ordering contacts by object id, layer depth or distance.
const capacity = 6, minimum = 2
type Leaf = Bounds & { parent?: Branch; level: 0; instance: Instance }
type Branch = Bounds & { parent?: Branch; level: number; children: Entry[] }
type Entry = Branch | Leaf

function branch(level:number):Branch {
  return {level,children:[],left:Infinity,top:Infinity,right:-Infinity,bottom:-Infinity}
}
function extend(a:Bounds,b:Bounds) {
  a.left=Math.min(a.left,b.left)
  a.top=Math.min(a.top,b.top)
  a.right=Math.max(a.right,b.right)
  a.bottom=Math.max(a.bottom,b.bottom)
}
function refit(b:Branch) {
  b.left=b.top=Infinity
  b.right=b.bottom=-Infinity
  for (const child of b.children) extend(b,child)
}
function attach(parent:Branch,child:Entry) {
  child.parent=parent
  parent.children.push(child)
  extend(parent,child)
}
function detach(parent:Branch,child:Entry) {
  const at=parent.children.indexOf(child)
  const last=parent.children.pop()!
  if (last!==child) parent.children[at]=last
  child.parent=undefined
}
function area(a:Bounds,b:Bounds=a) {
  const w=Math.max(a.right,b.right)-Math.min(a.left,b.left)
  const h=Math.max(a.bottom,b.bottom)-Math.min(a.top,b.top)
  return w*h
}
function choose(parent:Branch,entry:Entry) {
  let best:Branch|undefined, growth=Infinity, size=Infinity
  for (const child of parent.children as Branch[]) {
    const before=area(child), delta=area(child,entry)-before
    if (delta<growth || (delta===growth && before<size)) {
      best=child
      growth=delta
      size=before
    }
  }
  return best!
}

// Quadratic split. Select the two seeds with the most wasted space, then
// assign the most strongly preferred remaining entry before weaker ties.
function split(node:Branch) {
  const entries=node.children
  const sibling=branch(node.level)
  const groups=[node,sibling]
  let a=0, b=1, worst=-Infinity
  for (let i=0;i<entries.length-1;i++) for (let j=i+1;j<entries.length;j++) {
    const waste=area(entries[i],entries[j])-area(entries[i])-area(entries[j])
    if (waste>worst) { worst=waste; a=i; b=j }
  }
  const assigned=Array<number>(entries.length).fill(-1)
  function assign(i:number,side:number) {
    assigned[i]=side
    attach(groups[side],entries[i])
  }
  node.children=[]
  refit(node)
  assign(a,0)
  assign(b,1)
  while (node.children.length+sibling.children.length<entries.length) {
    const full=entries.length-minimum
    if (node.children.length===full || sibling.children.length===full) {
      const side=node.children.length===full ? 1 : 0
      for (let i=0;i<entries.length;i++) if (assigned[i]<0) assign(i,side)
      break
    }
    let at=0, diff=-Infinity, target=0
    const left=area(node), right=area(sibling)
    for (let i=0;i<entries.length;i++) if (assigned[i]<0) {
      const delta=(area(node,entries[i])-left)-(area(sibling,entries[i])-right)
      const preference=Math.abs(delta)
      const side=delta<=0 ? 0 : 1
      if (preference>diff || (preference===diff && groups[side].children.length<groups[target].children.length)) {
        at=i
        diff=preference
        target=side
      }
    }
    assign(at,target)
  }
  // Keep the original order within each group, independently of pick order.
  node.children=[]
  sibling.children=[]
  for (let i=0;i<entries.length;i++) groups[assigned[i]].children.push(entries[i])
  return sibling
}

export class CollisionIndex {
  private root=branch(1)
  // Checkpoints copy Map values and retain keys, so key by stable numeric IDs.
  private leaves=new Map<number,Leaf>()

  add(instance:Instance,{left,top,right,bottom}:Bounds) {
    const entry:Leaf={instance,level:0,left,top,right,bottom}
    this.leaves.set(instance.id,entry)
    this.insert(entry)
  }

  // A direct scan of a short class list is cheaper than walking the tree.
  // Physics contacts are not limited by the sprite mask and bypass this.
  candidates(i:Instance,all:readonly Instance[],types:Set<number>,result:Instance[]) {
    if (all.length<=capacity) return all
    const box=this.leaves.get(i.id)!
    result.length=0
    const visit=(node:Branch)=>{
      for (const child of node.children) {
        if (child.right<=box.left || child.bottom<=box.top || child.left>=box.right || child.top>=box.bottom) continue
        if ('children' in child) visit(child)
        else if (types.has(child.instance.fields.object_index)) result.push(child.instance)
      }
    }
    visit(this.root)
    return result
  }
  private insert(entry:Entry) {
    let node=this.root
    while (node.level>entry.level+1) node=choose(node,entry)
    attach(node,entry)
    for (;;) {
      const parent=node.parent
      if (node.children.length>capacity) {
        const sibling=split(node)
        if (!parent) {
          this.root=branch(node.level+1)
          attach(this.root,node)
          attach(this.root,sibling)
          return
        }
        refit(parent)
        attach(parent,sibling)
      } else if (parent) extend(parent,node)
      if (!parent) return
      node=parent
    }
  }

  private remove(entry:Leaf) {
    let node=entry.parent!
    detach(node,entry)
    let orphans:Branch[]|undefined
    while (node.parent) {
      const parent=node.parent
      if (node.children.length<minimum) {
        detach(parent,node)
        orphans ??= []
        orphans.push(node)
      } else refit(node)
      node=parent
    }
    refit(node)
    if (orphans) for (const orphan of orphans.reverse())
      for (const child of orphan.children) this.insert(child)
    while (this.root.level>1 && this.root.children.length===1) {
      this.root=this.root.children[0] as Branch
      this.root.parent=undefined
    }
  }

  // The motion list is independent of the order used to query neighbours.
  // The runner processes new/moved bodies most recent first, then reverses
  // stationary contacts on the following tick.
  update(items:Instance[],types:Set<number>,box:(i:Instance)=>Bounds) {
    for (const [id,entry] of this.leaves) {
      const i=entry.instance
      if (!i.destroyed && i.active && types.has(i.fields.object_index)) continue
      this.remove(entry)
      this.leaves.delete(id)
    }
    for (const i of items) {
      const entry=this.leaves.get(i.id)
      if (!entry) this.add(i,box(i))
      else if (!i.motionStamp) {
        const b=box(i)
        if (entry.left!==b.left || entry.top!==b.top || entry.right!==b.right || entry.bottom!==b.bottom)
          i.motionStamp=1
      }
    }
    items.sort((a,b) => b.motionStamp-a.motionStamp || b.collisionRank-a.collisionRank)
    for (let n=0;n<items.length;n++) {
      const i=items[n]
      i.collisionRank=n
      if (!i.motionStamp) continue
      const entry=this.leaves.get(i.id)!
      this.remove(entry)
      const {left,top,right,bottom}=box(i)
      entry.left=left
      entry.top=top
      entry.right=right
      entry.bottom=bottom
      this.insert(entry)
      i.motionStamp=0
    }
    const slots:Instance[]=[]
    const visit=(node:Branch)=>{
      for (const child of node.children) {
        if ('children' in child) visit(child)
        else {
          child.instance.collisionSlot=slots.length
          slots.push(child.instance)
        }
      }
    }
    visit(this.root)
    return slots
  }
}
