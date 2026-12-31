import test from 'node:test'
import assert from 'node:assert/strict'
import { Playback } from '../src/core.ts'
import { ProjectStream } from '../src/worker/projectStream.ts'
import { sourceDelta, applyDelta } from '../src/worker/sourceDelta.ts'

const engine = {mode:'run',fps:60,width:100,height:80}
const page = (name,code='') => ({
  room:{name,roomSettings:{Width:100,Height:80},layers:[
    {resourceType:'GMRInstanceLayer',name:'Instances',depth:0,visible:true,instances:[]}
  ],instanceCreationOrder:[],creationCodeFile:code ? 'RoomCreationCode.gml' : ''},
  files:code ? {['rooms/'+name+'/RoomCreationCode.gml']:code} : {},
})
const make = (entry=page('start'),others={},tilesets={}) => {
  const requests=[]
  const rooms=[entry.room.name,...Object.keys(others)].map(name=>({name,deferred:true}))
  const assets={rooms,streamed:true,native:true,objects:[],scripts:[],sprites:[],particles:[],shaders:[],
    sounds:[],fonts:[],soundLengths:[]}
  const pack={assets,files:{},stream:{first:entry,tilesets}}
  const stream=new ProjectStream(pack,{},new Map(),async({room})=>{
    requests.push(room)
    return {room:others[room]}
  })
  const player=new Playback(assets,undefined,engine)
  return {player,stream,requests,assets}
}
const code = (body='return 2;',step='global.n+=global.callback();',extra='')=>({
  project:{version:1,room:'start',durationSec:120,scripts:[
    {name:'scrValue',code:'function scrValue(){ '+body+' }'+extra}
  ],shaders:[],objects:[{name:'objTest',events:{
    Create_0:'global.n=0; global.callback=scrValue;',Step_0:step,
  }}],instances:[{object:'objTest',room:'start',layer:'Instances',x:10,y:10}]},
  seed:42,bpm:120,
})
function run(player,frame,load,hot=false) {
  const req={id:frame,frame,load,hot,grace:0,input:{},stopOnDeath:false}
  player.start(req)
  while(!player.done) player.advance(req)
}
test('streamed Studio applies draft placements and creation code just once, including after a seek',()=>{
  const entry=page('start','global.n=999;')
  const name='inst_12345678'
  entry.room.layers[0].instances.push({name,objectId:{name:'objTest'},x:3,y:5,hasCreationCode:true})
  entry.files['rooms/start/InstanceCreationCode_'+name+'.gml']='global.n=777;'
  const {assets}=make(entry)
  const player=new Playback(assets,undefined,{...engine,mode:'preview',fps:50})
  const load=code()
  load.project.roomCodes={start:'global.n+=100;'}
  Object.assign(load.project.instances[0],{nativeId:name,code:'global.n+=10;'})
  run(player,0,load)
  assert.equal(player.rt.state.instances.size,1)
  assert.equal(player.rt.global.n,110)
  run(player,6)
  run(player,1)
  assert.equal(player.rt.global.n,112)
  assert.equal(player.rt.state.instances.size,1)
  const removed=structuredClone(load)
  removed.project.roomCodes={}
  removed.project.instances=[]
  run(player,0,removed)
  assert.equal(player.rt.state.instances.size,0)
  assert.equal(player.rt.global.n,undefined)
})
test('Studio leaves debug globals to the game during playback, grace and timeline seeks',()=>{
  const {assets}=make()
  const player=new Playback(assets,undefined,{...engine,mode:'preview',fps:50})
  const load=code()
  load.project.roomCodes={}
  load.project.objects[0].events={
    Create_0:'global.debugNoDeath=0; global.debugInfJump=1; global.debugShowHitbox=1;',
    Step_0:`
      if (keyboard_check_pressed(vk_home)) global.debugNoDeath = !global.debugNoDeath;
      if (keyboard_check_pressed(vk_end)) global.debugInfJump = !global.debugInfJump;
    `,
  }
  run(player,0,load)
  const flags=()=>{
    const {debugNoDeath,debugInfJump,debugShowHitbox}=player.rt.global
    return [debugNoDeath,debugInfJump,debugShowHitbox]
  }
  function play(frame,pressed=[],grace=0) {
    const req={id:frame,frame,grace,stopOnDeath:false,input:{
      pressed,invincible:false,infiniteJump:false,showHitbox:false,
    }}
    player.start(req)
    while(!player.done) player.advance(req)
  }
  play(1,[36])
  play(10)
  assert.deepEqual(flags(),[1,1,1])
  play(11,[36,35])
  play(14,[],3)
  assert.deepEqual(flags(),[0,0,1])
  play(15,[36,35])
  play(60)
  assert.deepEqual(flags(),[1,1,1])
  player.warmSlice(Infinity)
  run(player,50)
  assert.deepEqual(flags(),[0,1,1])
})
test('GMLive is never executed on boot or hot patch, and live_call guards fall through',()=>{
  for (const mode of ['run','preview']) {
    const {assets}=make()
    const player=new Playback(assets,undefined,{...engine,mode})
    const load=code()
    load.project.scripts.push({name:'gMlIvE',code:'function invalid( ;'})
    load.project.objects[0].events.Create_0='if (live_call()) return live_result; global.n=0; global.callback=scrValue;'
    run(player,2,load)
    const rt=player.rt
    assert.equal(rt.global.n,4)
    assert.deepEqual(rt.assets.scripts.map(s=>s.name),['scrValue'])
    const patch=structuredClone(load)
    patch.project.scripts[1].code='also invalid ('
    patch.project.scripts[0].code='function scrValue(){ return 3; }'
    run(player,3,patch,true)
    assert.equal(player.rt,rt)
    assert.equal(rt.global.n,7)
  }
})
test('streamed function and event patch preserves live instances and stored callbacks atomically',()=>{
  const {player}=make()
  run(player,12,code())
  const vm=player.rt
  const saved=vm.global.callback
  assert.equal(vm.global.n,24)
  run(player,14,code('return 5;','global.n+=global.callback()+1;'),true)
  assert.equal(player.rt,vm)
  assert.equal(vm.global.callback,saved)
  assert.equal(vm.global.n,36)
  // A second pure edit followed by a syntax error must not leak a partial patch.
  assert.throws(()=>run(player,15,code('return (;','global.n=987;'),true))
  run(player,15)
  assert.equal(vm.global.n,42)
  run(player,16,code('return 7;'),true)
  assert.equal(player.rt,vm)
  assert.equal(vm.global.n,49)
})
test('live edits keep a long paused session, patch callbacks and defer unsafe initialization',()=>{
  const {player}=make()
  run(player,0,code())
  run(player,960)
  const rt=player.rt, fn=rt.global.callback
  const edit=load=>player.start({id:2,frame:960,load,hot:true,liveEdit:{paused:true},grace:0,input:{},stopOnDeath:false})
  const next=code('return 5;')
  next.project.objects[0].events.Create_0='global.n=100000;'
  edit(next)
  assert.equal(rt.global.callback,fn)
  assert.equal(rt.global.n,1920)
  assert.equal(player.rt,rt)
  assert.equal(rt.frame,960)
  assert.throws(()=>edit(code('return 10;',undefined,'\nglobal.n=0;')),/초기화/)
  run(player,961)
  assert.equal(rt.global.n,1925)
  rt.create(rt.id('objTest'),0,0,rt.layer('Instances'))
  assert.equal(rt.global.n,100000)
})
test('live child event override and removal retain instance identity and restore inheritance',()=>{
  const {player}=make()
  const base=code()
  base.project.objects.push({name:'objChild',parent:'objTest',events:{}})
  base.project.instances[0].object='objChild'
  run(player,1,base)
  const rt=player.rt, instance=rt.of('objChild')[0]
  const override=structuredClone(base)
  override.project.objects[1].events.Step_0='global.n+=10;'
  override.project.objects[1].events.KeyPress_65='global.n+=5;'
  const edit=load=>{
    const request={id:2,frame:rt.frame,load,hot:true,liveEdit:{},grace:0,input:{pressed:[65]},stopOnDeath:false}
    player.start(request)
    player.advance(request)
  }
  edit(override)
  assert.equal(rt.global.n,17)
  edit(base)
  assert.equal(rt.global.n,19)
  assert.equal(rt.of('objChild')[0],instance)
})
test('room edit merges tile cells and native placements without respawning consumed objects',async()=>{
  const room=page('start')
  const row=(name,x)=>({name,x,y:10,objectId:{name:'objTest'}})
  room.room.layers[0].instances=[row('inst_a',10),row('inst_b',20),row('inst_c',30)]
  const load=code()
  load.project.instances=[]
  load.project.objects[0].events={Create_0:'hp=10;',Step_0:'x+=1; hp-=1;'}
  room.room.layers.push({resourceType:'GMRTileLayer',name:'Tiles',depth:5,visible:true,
    tilesetId:{name:'ts'},tiles:{SerialiseWidth:3,SerialiseHeight:1,TileSerialiseData:[1,1,0]}})
  const tilesets={ts:{sprite:'sheet',width:8,height:8,x:0,y:0,hsep:0,vsep:0}}
  const {player,stream,assets}=make(room,{},tilesets)
  assets.tilesets=['ts']
  run(player,2,load)
  const rt=player.rt
  const [a,b,c]=rt.of('objTest')
  rt.destroy(b)
  const dynamic=rt.create(rt.id('objTest'),90,0,rt.layer('Instances'))
  rt.callBuiltin('tilemap_set',[rt.layer('Tiles').id,0,0,0],a)
  const next=structuredClone(room)
  next.room.layers[0].instances=[{...row('inst_a',10),y:42},row('inst_b',20),row('inst_d',40)]
  next.room.layers[1].tiles.TileSerialiseData=[1,0,2]
  const plan=await stream.planRooms(rt,{first:next,tilesets})
  plan.apply()
  assert.equal(rt.frame,2)
  assert.equal(a.fields.hp,8)
  assert.deepEqual([a.fields.x,a.fields.y],[12,42])
  assert.ok(c.destroyed)
  assert.deepEqual(rt.of('objTest').map(i=>i.fields.x),[12,90,40])
  assert.equal(rt.of('objTest')[1],dynamic)
  assert.deepEqual([...rt.layer('Tiles').map.data],[0,0,2])
  assert.deepEqual([...rt.layer('Tiles').map.chunks],[1])
  assert.deepEqual([...rt.room.scene[1].map.data],[1,0,2])
})
test('reboot on new top-level side effects is bounded after a long streamed run',()=>{
  const {player}=make()
  run(player,0,code())
  run(player,930)
  const vm=player.rt
  run(player,931,code('return 4;'),true)
  assert.equal(player.rt,vm)
  assert.equal(vm.global.n,930*2+4)
  run(player,932,code('return 6;',undefined,'\nglobal.rebooted=12;'),true)
  assert.notEqual(player.rt,vm)
  assert.equal(player.rt.frame,0)
  assert.equal(player.rt.global.rebooted,12)
  assert.equal(player.rt.global.n,0)
})
test('deferred rooms execute once per visit, retain globals and evict old placements and code',async()=>{
  const others={}
  for(let i=1;i<=6;i++) others['r'+i]=page('r'+i,'global.visits+=1;'+(i===6?'':'room_goto_next();'))
  const {player,stream,requests,assets}=make(page('start','global.visits=0; room_goto_next();'),others)
  run(player,0,code())
  const rt=player.rt
  assert.equal(rt.pendingRoom,'r1')
  await stream.settle(rt)
  assert.equal(rt.room.name,'r6')
  assert.equal(rt.global.visits,6)
  assert.equal(assets.rooms.filter(r=>!r.deferred).length,4)
  assert.equal(rt.vm.sources.has('rooms/r1/RoomCreationCode.gml'),false)
  assert.equal(rt.vm.sources.has('rooms/start/RoomCreationCode.gml'),true)
  rt.goto(rt.id('r1'))
  run(player,1)
  await stream.settle(rt)
  assert.equal(rt.global.visits,12)
  assert.equal(rt.frame,1)
  assert.equal(rt.room.name,'r6')
  assert.equal(requests.filter(n=>n==='r1').length,2)
  assert.equal(assets.rooms.filter(r=>!r.deferred).length,4)
})
test('a respawn for another room never runs the old room’s movement or lethal End Step', async()=>{
  for (const dead of [false, true]) {
    const {player,stream,assets}=make(page('start'),{checkpoint:page('checkpoint')})
    assets.sounds=['sndDeath']
    assets.soundLengths=[2]
    const load=code()
    load.project.objects[0].events={
      Create_0:'global.deaths=0; global.sound=-1; global.ends=0;',
      Step_0:`
        if (keyboard_check_pressed(ord("R"))) {
          audio_stop_sound(global.sound);
          with (objRunner) instance_destroy();
          instance_create_layer(40,10,"Instances",objRunner);
          room_goto(checkpoint);
          global.requested=true;
        }
      `,
      Other_5:'global.ends++;',
    }
    load.project.objects.push({name:'objRunner',persistent:true,events:{
      Create_0:'hspeed=1;',
      Step_2:`if (room == start && x >= 40) {
        global.sound=audio_play_sound(sndDeath,0,false);
        global.deaths++;
        instance_destroy();
      }`,
    }})
    load.project.instances.push({object:'objRunner',room:'start',layer:'Instances',x:dead ? 40 : 0,y:10})
    run(player,0,load)
    const rt=player.rt
    rt.tick()
    assert.equal(rt.state.voices.size,Number(dead))
    assert.equal(rt.global.deaths,Number(dead))
    rt.tick({pressed:[82]})
    assert.equal(rt.pendingRoom,'checkpoint')
    assert.equal(rt.global.requested,1)
    assert.equal(rt.state.voices.size,0)
    assert.equal(rt.global.deaths,Number(dead))
    await stream.settle(rt)
    assert.equal(rt.global.ends,1)
    assert.equal(rt.room.name,'checkpoint')
    assert.deepEqual(rt.of('objRunner').map(i=>i.fields.x),[40])
    rt.tick()
    assert.deepEqual(rt.of('objRunner').map(i=>i.fields.x),[41])
    assert.equal(rt.state.voices.size,0)
  }
})
test('only changed code crosses the worker boundary and an unknown base requests full state',()=>{
  const a = code()
  const b = {...a,project:{...a.project, scripts:code('return 7;').project.scripts}}
  const edit = structuredClone(sourceDelta(a,b))
  assert.deepEqual(edit.scripts,[[0,b.project.scripts[0]]])
  assert.equal(edit.objects,undefined)
  assert.equal(edit.shaders,undefined)
  assert.deepEqual(applyDelta(a,edit),b)
  assert.equal(sourceDelta(a,{...b,seed:43}),undefined)
  assert.equal(sourceDelta(a,{...b,project:{...b.project,room:'newRoom'}}),undefined)
  const {player}=make()
  const req={id:1,frame:0,load:a,revision:1,grace:0,input:{},stopOnDeath:false}
  player.start(req)
  assert.ok(!player.expandDelta({delta:edit,revision:3}))
  const next={...req,id:2,load:undefined,delta:edit,revision:2,hot:true,frame:1}
  assert.ok(player.expandDelta(next))
  player.start(next)
  player.advance(next)
  assert.equal(player.rt.global.n,7)
  assert.equal(a.project.scripts[0].code,code().project.scripts[0].code)
})
test('cyclic streamed room creation fails before exhausting the worker',async()=>{
  const {player,stream}=make(page('start','room_goto_next();'),{loop:page('loop','room_goto(start);')})
  run(player,0,code())
  await assert.rejects(stream.settle(player.rt),/룸 전환/)
})
