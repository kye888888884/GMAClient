import { walk } from '@bscotch/gml-syntax'
import { branchAliases, parseSource } from './syntax.ts'
import type { Expression, Literal, Statement, Argument } from '@bscotch/gml-syntax'
import {
  checkedText, GLOBAL, GmlFault, MissingSymbol, mapKey, int, lengthOfArray, MAX_ARRAY, Method, NOONE, num, Source,
  str, Struct, truth, vars,
} from './values.ts'
import type { Value, Vars } from './values.ts'

export interface VmHost {
  placementId?(name: string): number | undefined
  persistentObject?(id: number): string | undefined
  targets(target: Value): readonly Struct[]
  readField(target: Struct, name: string): Value
  writeField(target: Struct, name: string, value: Value): void
  callBuiltin(name: string, args: Value[], self: Struct, other?: Struct): Value
  accessor(target: Value, kind: 'map' | 'list' | 'grid'): Value
}
export class ParseCache {
  private cache = new Map<string, Source>()
  private bytes = 0
  private aliases?: ReadonlySet<string>
  load(path: string, text: string, aliases?: ReadonlySet<string>): Source {
    if (aliases !== this.aliases) {
      if (aliases?.size !== this.aliases?.size || [...aliases??[]].some(name=>!this.aliases?.has(name))) {
        this.cache.clear()
        this.bytes = 0
      }
      this.aliases = aliases
    }
    const prev = this.cache.get(path)
    if (prev && prev.text === text) return prev
    let source
    try {
      source = parseSource(path, text, aliases)
    } catch (error) {
      if (error instanceof GmlFault) throw error
      throw new GmlFault({ path, text }, 0, String(error))
    }
    this.bytes += text.length - (prev?.text.length ?? 0)
    if (this.bytes > 4_000_000 || this.cache.size > 6000) {
      this.cache.clear()
      this.bytes = text.length
    }
    this.cache.set(path, source)
    return source
  }
}

interface Frame {
  source: Source
  self: Struct
  other?: Struct
  locals: Vars
  statics?: Vars
  constructing?: boolean
  args: Value[]
  scope: string
  offset: number
  result?: Value
}
interface Reference {
  get(): Value
  set(value: Value): void
}
type Flow = 'return' | 'break' | 'continue' | void
class UserThrow extends Error {
  value: Value
  constructor(value: Value) { super(str(value)); this.value = value }
}
function unescapeString(raw: string) {
  return raw.replace(/\\(x[\da-fA-F]{2}|u[\da-fA-F]{4}|[0-7]{1,3}|.)/g, (_, esc: string) => {
    if (esc.length > 1 && /^[xu]/.test(esc)) return String.fromCharCode(parseInt(esc.slice(1), 16))
    if (/^[0-7]/.test(esc)) return String.fromCharCode(parseInt(esc, 8))
    const special: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' }
    return special[esc] ?? esc
  })
}
function literal(e: Literal): Value {
  switch (e.literalKind) {
    case 'number': {
      if (e.raw.startsWith('#')) {
        const c = parseInt(e.raw.slice(1),16)
        return ((c & 255) << 16) | (c & 65280) | (c >>> 16)
      }
      return Number(e.raw.replace(/^\$/, '0x').replaceAll('_', ''))
    }
    case 'rawString': return e.raw.slice(2, -1)
    case 'string': return unescapeString(e.raw.slice(1, -1))
    case 'boolean': return Number(e.raw === 'true')
    case 'undefined': return undefined
  }
}
function operate(op: string, a: Value, b: Value): Value {
  // Resource loaders often return a struct on success and a negative
  // sentinel on failure. A reference sorts above a non-positive sentinel.
  if ((a instanceof Struct && typeof b==='number' && b<=0) ||
      (b instanceof Struct && typeof a==='number' && a<=0)) {
    if (op==='<' || op==='<=') return Number(b instanceof Struct)
    if (op==='>' || op==='>=') return Number(a instanceof Struct)
  }
  // Treat accumulated floating-point drift as equality in GML comparisons.
  // Otherwise a 360-degree loop can produce an extra point after the last turn.
  if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-5) {
    switch (op) {
      case '=': case '==': case '<=': case '>=': return 1
      case '!=': case '<': case '>': return 0
    }
  }
  switch (op) {
    case '=': case '==': return Number(a === b)
    case '!=': return Number(a !== b)
    case '^^': return Number(truth(a) !== truth(b))
    case '+': return typeof a === 'string' && typeof b === 'string' ? checkedText(a + b) : num(a) + num(b)
    case '-': return num(a) - num(b)
    case '*': return num(a) * num(b)
    case '/': return num(a) / num(b)
    case 'div': return Math.trunc(num(a) / num(b))
    case '%': return num(a) % num(b)
    case '&': return num(a) & num(b)
    case '|': return num(a) | num(b)
    case '^': return num(a) ^ num(b)
    case '<<': return num(a) << num(b)
    case '>>': return num(a) >> num(b)
    case '<': return Number(typeof a === 'string' && typeof b === 'string' ? a < b : num(a) < num(b))
    case '<=': return Number(typeof a === 'string' && typeof b === 'string' ? a <= b : num(a) <= num(b))
    case '>': return Number(typeof a === 'string' && typeof b === 'string' ? a > b : num(a) > num(b))
    case '>=': return Number(typeof a === 'string' && typeof b === 'string' ? a >= b : num(a) >= num(b))
    default: throw new Error(`지원하지 않는 연산자 ${op}`)
  }
}

export interface VmState {
  global: Struct
  globals: Set<string>
  statics: Map<string, Vars>
}

export class GmlVM {
  readonly host: VmHost
  readonly names: Vars = vars()
  readonly macros = new Map<string, { source: Source; expression: Expression }>()
  private blocks = new Map<string, { source: Source; body: Statement[] }>()
  readonly sources = new Map<string, Source>()
  readonly scripts: Source[] = []
  private cache: ParseCache
  state: VmState = { global: new Struct(), globals: new Set(), statics: new Map() }
  private remaining = 0
  private memory = 0
  private depth = 0
  private expanding = new Set<string>()
  private literals = new WeakMap<Literal, Value>()
  private globalInitializers: Source[] = []
  private declarations = new WeakMap<Statement[], Extract<Statement,{kind:'FunctionDeclaration'|'VariableDeclaration'}>[]>()
  constructor(host: VmHost, cache = new ParseCache()) {
    this.host = host
    this.cache = cache
    this.state.global.id = GLOBAL
    this.resetBudget()
  }
  get global() { return this.state.global.fields }
  private enums = new Map<string, { source: Source; declaration: Extract<Statement, { kind: 'EnumDeclaration' }> }>()
  private aliases?: ReadonlySet<string>
  collectAliases(scripts: {code:string}[]) {
    this.aliases = branchAliases(scripts)
  }
  resetBudget(initializing = false, credit = 0) {
    this.remaining = initializing ? 10_000_000 : 1_500_000 + credit
    this.memory = 1_000_000
  }
  carryBudget(limit:number) { return Math.min(limit,this.remaining) }
  reserve(count: number) {
    if ((this.memory -= count) < 0) throw new Error('한 프레임의 배열 및 문자열 생성 한도를 넘었습니다.')
  }
  spend(amount = 1) {
    if ((this.remaining -= amount) < 0) throw new Error('한 프레임의 실행 한도를 넘었습니다. 반복문과 생성 수를 확인하세요.')
  }
  // Parse and validate the entire batch before exposing one new handler.
  // Pure script declarations can keep their Method identities (including
  // references held by instances). Top-level side effects need a new VM.
  replaceEventSources(edits: {path: string; text: string}[], scripts: {path:string;text:string}[] = [],beforeCommit?:()=>void) {
    const ready = edits.map(({path,text}) => this.cache.load(path,text,this.aliases))
    const commit: Array<()=>void> = []
    for (const {path,text} of scripts) {
      const old = this.sources.get(path)
      if (!old || /#macro|\b(?:enum|static|constructor|gml_pragma)\b/.test(old.text+'\n'+text)) return
      const next = this.cache.load(path,text,this.aliases)
      const index = this.scripts.indexOf(old)
      if (index < 0 || old.ast.body.length !== next.ast.body.length) return
      for (const [i,node] of next.ast.body.entries()) {
        const prior: Statement = old.ast.body[i]
        if (prior.kind !== 'FunctionDeclaration' || node.kind !== 'FunctionDeclaration' ||
          prior.name.name !== node.name.name) return
        const method: Value = this.names[node.name.name]
        // A restored checkpoint may own an earlier parse of the same source.
        // Still require the original declaration, never a reassigned function.
        if (!(method instanceof Method) || method.source.path !== old.path ||
            method.source.text !== old.text || method.node !== method.source.ast.body[i]) return
        commit.push(()=>{ method.node = node; method.source = next })
      }
      commit.push(()=>{ this.sources.set(path,next); this.scripts[index] = next })
    }
    beforeCommit?.()
    for (const apply of commit) apply()
    for (const source of ready) this.sources.set(source.path,source)
    return ready
  }
  register(path: string, text: string, script = false) {
    const source = this.cache.load(path, text, this.aliases)
    this.sources.set(path, source)
    if (script) this.scripts.push(source)
    source.macros?.forEach((body,name) => {
      if (body.length === 1 && body[0].kind === 'ExpressionStatement') {
        this.macros.set(name, { source, expression: body[0].expression })
      } else this.blocks.set(name, {source,body})
    })
    walk(source.ast, (node, parent) => {
      // A global pragma is a compile-time directive, even inside a function
      // that is never called. Compile its literal in the same bounded VM.
      if (script && node.kind==='CallExpression' && node.callee.kind==='Identifier' && node.callee.name==='gml_pragma') {
        const [directive,body]=node.args
        if (directive?.kind==='Literal' && literal(directive)==='global' && body?.kind==='Literal') {
          const code=literal(body)
          if (typeof code==='string') this.globalInitializers.push(this.cache.load(path+'#global_'+node.start,code,this.aliases))
        }
      }
      if (node.kind === 'EnumDeclaration') this.enums.set(node.name.name, {source, declaration:node})
      if (node.kind === 'MacroDeclaration' && !node.config && node.body) {
        this.macros.set(node.name.name, { source, expression: node.body })
      }
      if (node.kind === 'FunctionDeclaration' && script && parent?.kind === 'Program') {
        const name = node.name.name
        if (this.names[name] instanceof Method) throw new GmlFault(source, node.start, `함수 이름이 중복되었습니다. ${name}`)
        this.names[name] = new Method(source, node)
      }
    })
    return source
  }
  initialize(self: Struct) {
    for (const source of this.scripts) this.execute(source, self)
    for (const source of this.globalInitializers) this.execute(source,self)
  }
  execute(source: Source, self: Struct, other?: Struct, args: Value[] = []) {
    return this.run({ source, self, other, locals: vars(), args, scope: source.path, offset: 0 })
  }
  call(name: string, self: Struct, args: Value[] = [], other?: Struct): Value {
    const method = this.names[name]
    return method instanceof Method ? this.invoke(method, self, args, other) : this.host.callBuiltin(name, args, self, other)
  }
  invoke(method: Method, self: Struct, args: Value[], other?: Struct, constructing = false): Value {
    const { source, node, bound } = method
    const target = constructing ? self : bound ?? self
    const frame: Frame = {
      source, self: target, other: target === self ? other : self, locals: vars(), args,
      scope: source.path + ':' + node.start, offset: node.start,
    }
    return this.run(frame, method, constructing)
  }
  private run(f: Frame, method?: Method, constructing = false): Value {
    if (++this.depth > 64) { this.depth--; throw new Error('이벤트와 함수 호출 깊이가 64를 넘었습니다.') }
    try {
      f.statics = this.state.statics.get(f.scope)
      if (method) {
        const { params, parent } = method.node
        for (let i = 0; i < params.length; i++) {
          const p = params[i]
          f.locals[p.name.name] = f.args[i] === undefined && p.defaultValue ? this.expression(f, p.defaultValue) : f.args[i]
        }
        if (parent) {
          const base = this.lookup(f, parent.name.name)
          if (!(base instanceof Method)) throw new Error(`생성자를 찾을 수 없습니다. ${parent.name.name}`)
          this.invoke(base, f.self, this.arguments(f, parent.args), f.other, true)
        }
        // A constructor can call its static methods before the declaration.
        // Bind each one to this instance, never to the first constructed object.
        if (constructing) {
          f.constructing = true
          // Static constructor data belongs to the constructor, but methods
          // and member access see it through the instance (derived first).
          if (!f.statics) this.state.statics.set(f.scope,f.statics=vars())
          ;(f.self.staticFields??=[]).unshift(f.statics)
          for (const s of method.node.body.body) {
            if (s.kind !== 'VariableDeclaration' || s.keyword !== 'static') continue
            for (const d of s.declarators) {
              if (d.init?.kind !== 'FunctionExpression') continue
              f.self.fields[d.name.name] = new Method(method.source, d.init, f.self)
            }
          }
        }
      }
      this.block(f, method ? method.node.body.body : f.source.ast.body)
      return constructing ? f.self : f.result
    } catch (error) {
      if (error instanceof GmlFault || (error instanceof UserThrow && this.depth > 1)) throw error
      throw new GmlFault(f.source, f.offset, error instanceof Error ? error.message : String(error))
    } finally {
      this.depth--
    }
  }

  private get(target: Struct, key: string): Value {
    if (Object.hasOwn(target.fields, key)) return target.fields[key]
    if (target.staticFields) for (const fields of target.staticFields) if (Object.hasOwn(fields,key)) return fields[key]
    if (target.id !== undefined && target.id >= 0) return this.host.readField(target, key)
    return undefined
  }
  private set(target: Struct, key: string, value: Value) {
    if (target.id !== undefined && target.id >= 0) this.host.writeField(target, key, value)
    else target.fields[key] = value
  }
  private lookup(f: Frame, name: string, optional = false): Value {
    if (Object.hasOwn(f.locals, name)) return f.locals[name]
    if (f.statics && Object.hasOwn(f.statics, name)) return f.statics[name]
    if (name === 'self') return f.self.id ?? f.self
    if (name === 'other') return f.other?.id ?? f.other ?? NOONE
    if (name === 'global') return GLOBAL
    if (name === 'argument_count') return f.args.length
    if (name === 'argument') return f.args
    if (name.startsWith('argument') && /^argument\d+$/.test(name)) return f.args[Number(name.slice(8))]
    if (this.state.globals.has(name)) return this.global[name]
    const enumeration = this.enums.get(name)
    if (enumeration && !Object.hasOwn(this.names, name)) {
      this.statement({ ...f, source: enumeration.source }, enumeration.declaration)
    }
    if (Object.hasOwn(this.names, name)) return this.names[name]
    if (Object.hasOwn(f.self.fields, name)) return f.self.fields[name]
    if (f.self.staticFields) for (const fields of f.self.staticFields) if (Object.hasOwn(fields,name)) return fields[name]
    const macro = this.macros.get(name)
    if (macro) {
      if (this.expanding.has(name) || this.expanding.size >= 32) throw new Error(`매크로 순환 참조입니다. ${name}`)
      this.expanding.add(name)
      try { return this.expression({ ...f, source: macro.source }, macro.expression) } finally { this.expanding.delete(name) }
    }
    // Scripts, constructors and room code can read dynamic globals too.
    // Keep explicit struct.member lookups isolated from world variables.
    const value = this.host.placementId?.(name) ?? this.host.readField(f.self, name)
    if (value === undefined && !optional) throw new MissingSymbol(`초기화되지 않은 변수 또는 알 수 없는 리소스입니다. ${name}`)
    return value
  }
  targets(value: Value): readonly Struct[] {
    if (value instanceof Struct) return [value]
    if (value === GLOBAL) return [this.state.global]
    if (value === NOONE || value === undefined) return []
    return this.host.targets(value)
  }
  private reference(f: Frame, e: Expression): Reference {
    if (e.kind === 'ParenthesizedExpression') return this.reference(f, e.expression)
    if (e.kind === 'Identifier') {
      const name = e.name
      const data = Object.hasOwn(f.locals, name) ? f.locals
        : f.statics && Object.hasOwn(f.statics, name) ? f.statics
        : this.state.globals.has(name) ? this.global : undefined
      return data ? {
        get: () => data[name],
        set: value => { data[name] = value },
      } : {
        get: () => this.lookup(f, name, true),
        set: value => this.set(f.self, name, value),
      }
    }
    if (e.kind === 'MemberExpression') {
      // Destruction removes an instance from searches immediately, but an
      // active event still owns its self/other until it returns.
      if (e.object.kind==='Identifier') {
        if (e.object.name==='self') return this.member(f.self,e.property.name)
        if (e.object.name==='other' && f.other) return this.member(f.other,e.property.name)
      }
      return this.member(this.expression(f, e.object), e.property.name, f)
    }
    if (e.kind === 'IndexExpression') {
      const obj = e.object
      const ref = obj.kind === 'Identifier' || obj.kind === 'MemberExpression' || obj.kind === 'IndexExpression'
        ? this.reference(f, obj) : undefined
      let value = ref ? ref.get() : this.expression(f, obj)
      if (e.accessor === 'struct') return this.member(value, str(this.expression(f, e.indices[0])))
      if (e.accessor === 'map' || e.accessor === 'list' || e.accessor === 'grid') {
        value = this.host.accessor(value, e.accessor)
        if (e.accessor === 'map') return this.member(value, mapKey(this.expression(f, e.indices[0])))
        if (e.accessor==='list') {
          if (!Array.isArray(value)) throw new Error('유효한 DS 목록이 필요합니다.')
          const list=value, index=int(this.expression(f,e.indices[0]))
          return {get:()=>list[index],set:item=>{
            const i=lengthOfArray(index,MAX_ARRAY-1)
            if (i>=list.length) {
              this.reserve(i+1-list.length)
              while (list.length<i) list.push(0)
            }
            list[i]=item
          }}
        }
      }
      if (value === undefined && ref) {
        value = []
        ref.set(value)
      }
      for (let n = 0; n < e.indices.length; n++) {
        if (!Array.isArray(value)) throw new Error('배열이 아닌 값에 인덱스를 사용했습니다.')
        const list: Value[] = value
        const i = lengthOfArray(this.expression(f, e.indices[n]), MAX_ARRAY - 1)
        const set = (item: Value) => {
          if (i >= list.length) {
            this.reserve(i + 1 - list.length)
            while (list.length < i) list.push(0)
          }
          list[i] = item
        }
        if (n === e.indices.length - 1) return { get: () => list[i], set }
        if (list[i] === undefined || list[i] === 0) set([])
        value = list[i]
      }
    }
    throw new Error('대입할 수 없는 식입니다.')
  }
  private member(value: Value, key: string, frame?: Frame): Reference {
    const targets = this.targets(value)
    if (!targets.length) {
      const missing = typeof value === 'number' && this.host.persistentObject?.(value)
      if (missing && frame) {
        const fault = new GmlFault(frame.source,frame.offset,`이전 룸의 지속 인스턴스가 필요합니다. ${missing}.${key}`)
        fault.missingPersistent = missing
        throw fault
      }
      throw new Error(`${str(value)}에서 ${key}을(를) 찾을 수 없습니다.`)
    }
    return {
      get: () => this.get(targets[0], key),
      set: item => {
        this.spend(targets.length)
        for (const t of targets) this.set(t, key, item)
      },
    }
  }
  private arguments(f: Frame, args: Argument[]): Value[] {
    if (args.length > 1024) throw new Error('함수 인수는 1024개 이하여야 합니다.')
    const result: Value[] = []
    for (const arg of args) result.push(arg.kind === 'OmittedArgument' ? undefined : this.expression(f, arg))
    return result
  }
  private expression(f: Frame, e: Expression): Value {
    this.spend()
    f.offset = e.start
    switch (e.kind) {
      case 'Literal': {
        if (!this.literals.has(e)) this.literals.set(e, literal(e))
        return this.literals.get(e)
      }
      case 'Identifier': return this.lookup(f, e.name)
      case 'ParenthesizedExpression': return this.expression(f, e.expression)
      case 'TemplateString': {
        let s = ''
        for (const p of e.parts) s = checkedText(s + (p.kind === 'TemplateText' ? unescapeString(p.raw) : str(this.expression(f, p))))
        this.reserve(s.length)
        return s
      }
      case 'ArrayLiteral': {
        this.reserve(lengthOfArray(e.elements.length))
        return e.elements.map(elem => this.expression(f, elem))
      }
      case 'StructLiteral': {
        const obj = new Struct()
        this.reserve(e.properties.length)
        for (const p of e.properties) {
          const key = p.key.kind === 'Literal' ? str(literal(p.key)) : p.key.name
          const val = p.value ? this.expression(f, p.value) : this.lookup(f, key)
          if (val instanceof Method && p.value?.kind === 'FunctionExpression') val.bound = obj
          obj.fields[key] = val
        }
        return obj
      }
      case 'MemberExpression': case 'IndexExpression': return this.reference(f, e).get()
      case 'UnaryExpression': {
        if (e.operator === 'delete') {
          this.reference(f, e.argument).set(undefined)
          return undefined
        }
        const value = this.expression(f, e.argument)
        if (e.operator === '!') return Number(!truth(value))
        if (e.operator === '~') return ~int(value)
        if (e.operator === '-') return -num(value)
        return num(value)
      }
      case 'UpdateExpression': {
        const ref = this.reference(f, e.argument)
        const previous = num(ref.get())
        const next = previous + (e.operator === '++' ? 1 : -1)
        ref.set(next)
        return e.prefix ? next : previous
      }
      case 'BinaryExpression': {
        const left = this.expression(f, e.left)
        if (e.operator === '&&') return Number(truth(left) && truth(this.expression(f, e.right)))
        if (e.operator === '||') return Number(truth(left) || truth(this.expression(f, e.right)))
        if (e.operator === '??') return left ?? this.expression(f, e.right)
        const result = operate(e.operator, left, this.expression(f, e.right))
        if (typeof result === 'string') this.reserve(result.length)
        return result
      }
      case 'ConditionalExpression': return this.expression(f, truth(this.expression(f, e.test)) ? e.consequent : e.alternate)
      case 'FunctionExpression': return new Method(f.source, e, f.self)
      case 'CallExpression': case 'NewExpression': {
        const name = e.callee.kind === 'Identifier' ? e.callee.name : ''
        const method = name ? this.lookup(f, name, true) : this.expression(f, e.callee)
        const args = this.arguments(f, e.args)
        f.offset = e.start
        if (method instanceof Method) {
          if (e.kind === 'NewExpression') return this.invoke(method, new Struct(), args, f.self, true)
          return this.invoke(method, f.self, args, f.other)
        }
        if (name && e.kind === 'CallExpression') return this.host.callBuiltin(name, args, f.self, f.other)
        throw new Error('함수 또는 생성자가 필요합니다.')
      }
      case 'MissingExpression': throw new Error('식이 비어 있습니다.')
    }
  }

  private block(f: Frame, body: Statement[]): Flow {
    // Event methods are visible before their declaration, including in an
    // inherited Create event. Cache the syntax, never the bound instance.
    let declarations=this.declarations.get(body)
    if (!declarations) {
      declarations=body.filter((s):s is Extract<Statement,{kind:'FunctionDeclaration'|'VariableDeclaration'}>=>
        s.kind==='FunctionDeclaration' || s.kind==='VariableDeclaration' && s.keyword==='globalvar')
      this.declarations.set(body,declarations)
    }
    for (const s of declarations) {
      if (s.kind==='VariableDeclaration') {
        for (const d of s.declarators) this.state.globals.add(d.name.name)
      } else this.statement(f,s)
    }
    for (const s of body) {
      if (s.kind==='FunctionDeclaration') continue
      const flow = this.statement(f, s)
      if (flow) return flow
    }
  }
  private statement(f: Frame, s: Statement): Flow {
    this.spend()
    f.offset = s.start
    switch (s.kind) {
      case 'Block': return this.block(f, s.body)
      case 'VariableDeclaration':
        for (const d of s.declarators) {
          const name = d.name.name
          if (s.keyword === 'globalvar') {
            this.state.globals.add(name)
            if (d.init) this.global[name] = this.expression(f, d.init)
          } else if (s.keyword === 'static') {
            if (f.constructing && d.init?.kind === 'FunctionExpression') continue
            if (!f.statics) {
              f.statics = vars()
              this.state.statics.set(f.scope, f.statics)
            }
            if (!Object.hasOwn(f.statics, name)) f.statics[name] = d.init ? this.expression(f, d.init) : undefined
          } else f.locals[name] = d.init ? this.expression(f, d.init) : undefined
        }
        return
      case 'Assignment': {
        const ref = this.reference(f, s.target)
        if (s.operator === '=') ref.set(this.expression(f, s.value))
        else {
          const prev = ref.get()
          if (s.operator === '??=') {
            if (prev === undefined) ref.set(this.expression(f, s.value))
          } else {
            const value = operate(s.operator.slice(0, -1), prev, this.expression(f, s.value))
            if (typeof value === 'string') this.reserve(value.length)
            ref.set(value)
          }
        }
        return
      }
      case 'ExpressionStatement': {
        if (s.expression.kind === 'Identifier') {
          const name = s.expression.name
          const macro = this.blocks.get(name)
          if (macro) {
            if (this.expanding.has(name) || this.expanding.size >= 32) throw new Error('매크로 순환 참조입니다. ' + name)
            this.expanding.add(name)
            const caller = f.source
            try {
              f.source = macro.source
              return this.block(f, macro.body)
            } catch (error) {
              if (error instanceof GmlFault || error instanceof UserThrow) throw error
              throw new GmlFault(f.source, f.offset, error instanceof Error ? error.message : String(error))
            } finally {
              f.source = caller
              this.expanding.delete(name)
            }
          }
        }
        this.expression(f, s.expression)
        return
      }
      case 'IfStatement': {
        const branch = truth(this.expression(f, s.test)) ? s.consequent : s.alternate
        if (branch) return this.statement(f, branch)
        return
      }
      case 'WhileStatement':
      case 'ForStatement':
      case 'DoUntilStatement':
      case 'RepeatStatement': {
        if (s.kind === 'ForStatement' && s.init) this.statement(f, s.init)
        let count = s.kind === 'RepeatStatement' ? int(this.expression(f, s.count)) : Infinity
        while (count-- > 0) {
          if ((s.kind === 'ForStatement' || s.kind === 'WhileStatement') && s.test && !truth(this.expression(f, s.test))) break
          const flow = this.statement(f, s.body)
          if (flow === 'return') return flow
          if (flow === 'break') break
          if (s.kind === 'ForStatement' && s.update) this.statement(f, s.update)
          if (s.kind === 'DoUntilStatement' && truth(this.expression(f, s.test))) break
        }
        return
      }
      case 'WithStatement': {
        const self = f.self, other = f.other
        const targets = this.targets(this.expression(f, s.target))
        try {
          f.other = self
          for (const target of targets) {
            f.self = target
            const flow = this.statement(f, s.body)
            if (flow === 'return') return flow
            if (flow === 'break') break
          }
        } finally { f.self = self; f.other = other }
        return
      }
      case 'SwitchStatement': {
        const value = this.expression(f, s.discriminant)
        let start = -1
        for (let i = 0; i < s.cases.length; i++) {
          const test = s.cases[i].test
          if (test === null) start = i
          else if (this.expression(f, test) === value) { start = i; break }
        }
        if (start >= 0) {
          for (let i = start; i < s.cases.length; i++) {
            const flow = this.block(f, s.cases[i].body)
            if (flow) return flow === 'break' ? undefined : flow
          }
        }
        return
      }
      case 'TryStatement': {
        let flow: Flow
        try {
          flow = this.statement(f, s.block)
        } catch (err) {
          if (!s.handler || !(err instanceof UserThrow || err instanceof MissingSymbol)) throw err
          if (s.handler.param) {
            const value = err instanceof UserThrow ? err.value : new Struct()
            if (err instanceof MissingSymbol && value instanceof Struct) value.fields.message = err.message
            f.locals[s.handler.param.name] = value
          }
          flow = this.statement(f, s.handler.body)
        } finally {
          if (s.finalizer) this.statement(f, s.finalizer)
        }
        return flow
      }
      case 'ThrowStatement': throw new UserThrow(this.expression(f, s.argument))
      case 'BreakStatement': return 'break'
      case 'ContinueStatement': return 'continue'
      case 'ExitStatement': return 'return'
      case 'ReturnStatement':
        if (s.argument) f.result = this.expression(f, s.argument)
        return 'return'
      case 'EnumDeclaration': {
        if (this.names[s.name.name] instanceof Struct) return
        const obj = new Struct()
        this.names[s.name.name] = obj
        let n = 0
        for (const member of s.members) {
          if (member.init) n = int(this.expression(f, member.init))
          obj.fields[member.name.name] = n++
        }
        return
      }
      case 'FunctionDeclaration': {
        const name = s.name.name
        const declared = this.names[name]
        if (!(declared instanceof Method && declared.node === s)) this.set(f.self, name, new Method(f.source, s, f.self))
        return
      }
      case 'EmptyStatement': case 'MacroDeclaration': return
      case 'ErrorStatement': throw new Error('문장을 해석하지 못했습니다.')
    }
  }
}
