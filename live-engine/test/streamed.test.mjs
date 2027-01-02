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
test('asset_get_type distinguishes sound tags from unknown markup and other project assets',()=>{
  const {player,assets}=make()
  assets.sounds=['sndTalk']
  assets.fonts=['ftMain']
  assets.sprites=[{name:'sprKey',frames:[]}]
  const load=code()
  load.project.objects[0].events={Create_0:`
    global.result=[
      asset_get_type("sacle")==asset_unknown, asset_get_type("toString")==asset_unknown,
      asset_get_type("sndTalk")==asset_sound, asset_get_type("sprKey")==asset_sprite,
      asset_get_type("ftMain")==asset_font, asset_get_type("objTest")==asset_object,
      asset_get_type("start")==asset_room, asset_get_type("scrValue")==asset_script,
      scrValue()
    ];`}
  run(player,1,load)
  assert.deepEqual(player.rt.global.result,[1,1,1,1,1,1,1,1,2])
})

test('an inherited Create can call its own later declaration on each instance',()=>{
  const {player}=make()
  const load=code()
  load.project.objects=[
    {name:'objBase',events:{Create_0:`
      value=-1;
      get_ins();
      function get_ins() { value=x+7; }
    `}},
    {name:'objTest',parent:'objBase',events:{Create_0:'event_inherited();',Step_0:'x++; get_ins();'}},
  ]
  load.project.instances.push({...load.project.instances[0],x:40})
  run(player,0,load)
  const values=()=>player.rt.of('objTest').map(i=>i.fields.value)
  assert.deepEqual(values(),[17,47])
  run(player,2)
  assert.deepEqual(values(),[19,49])
})

test('script initialization runs once and constructor statics use the calling struct',()=>{
  const {player}=make()
  const load=code()
  load.project.scripts=[{name:'scrBoot',code:`
    function setup() { global.boots+=1; }
    function unused() { gml_pragma("global","setup()"); }
    global.boots=0;
    function Counter(n) constructor {
      value=n;
      static read_value=function(){return value;};
    }
  `}]
  load.project.objects[0].events={Create_0:`
    var first=new Counter(8),second=new Counter(12);
    global.result=[global.boots,first.read_value(),second.read_value()];
  `}
  run(player,2,load)
  assert.deepEqual(player.rt.global.result,[1,8,12])
})

test('an alarm-created instance joins Step immediately, before its first alarm pass',()=>{
  const {player}=make()
  const load=code()
  load.project.objects[0].events={Create_0:'alarm[0]=1; global.log="";',
    Alarm_0:'instance_create_depth(0,0,0,objChild);'}
  load.project.objects.push({name:'objChild',events:{
    Create_0:'alarm[0]=1;',Alarm_0:'global.log+="a";',Step_0:'global.log+="s"; instance_destroy(); global.where=self.x;',
  }})
  run(player,1,load)
  assert.deepEqual([player.rt.global.log,player.rt.global.where],['s',0])
  run(player,2)
  assert.deepEqual([player.rt.global.log,player.rt.global.where],['s',0])
})

test('registered model files load into a growing buffer and signal completion on the next step',()=>{
  const {player,assets}=make()
  assets.includedModels=['Models/Sample.smf']
  assets.modelFiles=new Map([['Models/Sample.smf',new Uint8Array([17,2,3,4])]])
  const load=code()
  load.project.objects[0].events={Create_0:`
    b=buffer_create(1,buffer_grow,1);
    ticket=buffer_load_async(b,"models/sample.smf",2,-1);
    global.result=0;
  `,Other_72:`
    if (async_load[? "id"]==ticket) {
      global.result=[async_load[? "status"],async_load[? "size"],buffer_peek(b,2,buffer_u16)];
    }
  `}
  run(player,0,load)
  assert.equal(player.rt.global.result,0)
  run(player,1)
  assert.deepEqual(player.rt.global.result,[1,4,529])
  assert.equal(player.rt.vm.names.async_load,undefined)
})

test('physics fixtures support gravity, impulses and frame-relative speed',()=>{
  const {player}=make()
  const load=code()
  load.project.objects[0].events={Create_0:`
    physics_world_create(0.1);
    physics_world_gravity(0,10);
    var f=physics_fixture_create();
    physics_fixture_set_box_shape(f,5,5);
    physics_fixture_set_density(f,2);
    physics_fixture_bind(f,id);
    physics_fixture_delete(f);
    phy_speed_x=1;
    physics_apply_impulse(x,y,2,0);
  `,Step_0:'global.body=[phy_mass,phy_speed_x,phy_position_x,phy_position_y];'}
  run(player,12,load)
  const [mass,vx,x,y]=player.rt.global.body
  assert.equal(mass,2)
  assert.ok(Math.abs(vx-7/6)<1e-6)
  assert.ok(x>20 && y>10)
})

test('streamed launch handles branch macros, large shader lists and isolated save buffers',()=>{
  const {player,assets}=make()
  assets.audioGroups=['audiogroup_default','sfx']
  const load=code()
  load.project.shaders=Array.from({length:110},(_,i)=>({name:'sh'+i,vertex:'',fragment:''}))
  load.project.scripts.push({name:'init',code:'#macro elif else if\n'})
  load.project.objects[0].events={Create_0:`
    var q=ds_queue_create(),
    ds_queue_enqueue(q,2,3);
    if (ds_queue_empty(q)) { global.result=0; }
    elif audio_group_load(sfx) { global.result=ds_queue_dequeue(q); }
    else { global.result=1; }
    var m=ds_map_create();
    ds_map_set(m,"text","한글 elif");
    var text=json_encode(m), b=buffer_create(string_byte_length(text)+1,buffer_fixed,1);
    buffer_write(b,buffer_string,text);
    buffer_save(b,"preview.sav");
    buffer_delete(b);
    b=buffer_load("preview.sav");
    global.text=ds_map_find_value(json_decode(buffer_read(b,buffer_string)),"text");
    global.download=http_get_file("https://invalid.invalid/","remote.ini");
    global.remote=file_exists("remote.ini");
  `}
  run(player,1,load)
  const {result,text,download,remote}=player.rt.global
  assert.deepEqual([result,text,download,remote],[2,"한글 elif",-1,0])
})
test('selecting a late room runs the authored bootstrap and recovers a missing persistent actor once', async()=>{
  const boot=page('boot'), stage=page('stage'), entrance=page('entrance')
  const place=(p,name,x)=>p.room.layers[0].instances.push({name:'inst_'+name,objectId:{name},x,y:10})
  place(boot,'controller',0)
  place(entrance,'spawner',42)
  place(stage,'consumer',0)
  const {assets,player}=make()
  assets.rooms=['boot','entrance','stage'].map(name=>({name,deferred:true}))
  const pack={assets,files:{},stream:{first:stage,tilesets:{}}}
  const reads=[]
  const stream=new ProjectStream(pack,{},new Map(),async({room})=>{
    reads.push(room)
    return {room:{boot,entrance}[room]}
  })
  const load=code()
  Object.assign(load.project,{room:'stage',scripts:[],instances:[],objects:[
    {name:'controller',persistent:true,events:{
      Create_0:'global.starts=0; global.steps=0;', Other_2:'global.starts++; room_goto_next();',
      Step_0:'global.steps++;',
    }},
    {name:'actor',persistent:true,events:{Create_0:'hspeed=3;'}},
    {name:'spawner',events:{Other_4:'instance_create_layer(x,y,"Instances",actor);'}},
    {name:'consumer',events:{Create_0:'global.result=actor.x+actor.hspeed;'}},
  ]})
  await stream.prepareStart(load.project)
  const start=()=>run(player,0,load)
  let fault
  try { start() } catch (e) { fault=e }
  assert.equal(fault?.missingPersistent,'actor')
  await stream.recoverStart(load.project,fault,start,()=>true)
  assert.deepEqual(reads,['boot','entrance'])
  assert.deepEqual([player.rt.room.name,player.rt.global.starts,player.rt.global.steps,player.rt.global.result],['stage',1,0,45])
  player.rt.tick()
  assert.equal(player.rt.global.steps,1)
  await assert.rejects(stream.recoverStart(load.project,fault,start,()=>true),e=>e===fault)
})

test('only an active controller primes a composed folder of registered models',async()=>{
  const {assets}=make()
  assets.includedModels=['Models/Tree.smf','Models/Bench.smf']
  const reads=[]
  const start=page('start')
  const stream=new ProjectStream({assets,files:{},stream:{first:start,tilesets:{}}},{},new Map(),async({model})=>{
    reads.push(model)
    return {model:new Uint8Array([1,2,3]).buffer}
  })
  const load=code()
  load.project.scripts=[{name:'test',code:'function test(){return instance_exists(loader);}'}]
  load.project.objects.push({name:'loader',events:{
    Create_0:'var path="Models/", names=["Tree","Bench"]; buffer_load(path+names[0]+".smf");'
  }})
  await stream.prepareStart(load.project)
  assert.deepEqual(reads,[])
  await stream.prime(load.project,assets.rooms[0],['loader'])
  assert.deepEqual(reads.sort(),['Models/Bench.smf','Models/Tree.smf'])
  await stream.prime(load.project,assets.rooms[0])
  assert.equal(assets.modelFiles.size,0)
})

test('global mouse edges, wheel, and outside-view events survive shared input frames',()=>{
  const {player}=make()
  const load=code()
  load.project.objects[0].events={
    Create_0:'x=120;global.log="";', Mouse_53:'global.log+="p";',Mouse_56:'global.log+="r";',
    Mouse_60:'global.log+="w";',Other_40:'global.log+="v";',
  }
  run(player,0,load)
  const mouse={x:1,y:1,buttons:1}
  player.rt.tick({mouse,wheel:-1})
  player.rt.tick({mouse})
  player.rt.tick()
  assert.equal(player.rt.global.log,'pwvvrv')
})

test('live text uses the font reference name and cancels modal input to the supplied defaults',()=>{
  const {player,assets}=make()
  assets.fonts=['ftMain']
  const load=code()
  load.project.objects[0].events={Create_0:`
    global.result=[string_delete(string(ftMain),1,9),string(1234),get_string("prompt",""),get_integer("score",5)];
  `}
  run(player,1,load)
  assert.deepEqual(player.rt.global.result,['ftMain','1234','',5])
})

test('game_restart reloads virtual settings without changing the browser display',()=>{
  const {player,stream}=make()
  const load=code()
  load.project.objects[0].events={Create_0:`
    loaded=file_exists("config");
    if (loaded) {
      var handle=file_text_open_read("config");
      global.result=file_text_read_string(handle);
      file_text_close(handle);
      display_reset(0,true);
    } else {
      var handle=file_text_open_append("config");
      file_text_write_string(handle,"vsync");
      file_text_writeln(handle);
      file_text_close(handle);
      handle=file_text_open_append("config");
      file_text_write_string(handle,"1");
      file_text_close(handle);
    }
  `,Step_0:'if (!loaded) game_restart();'}
  run(player,1,load)
  assert.equal(player.rt.pendingRoom,'start')
  player.rt.resumeRoom(stream.unpack(page('start')))
  run(player,3)
  assert.equal(player.rt.global.result,'vsync\r\n1')
  assert.equal(player.rt.of('objTest').length,1)
  assert.ok(player.rt.state.logs.some(line=>line.includes('display_reset')))
})

test('preview debug controls and dialog interactions stay local to each playback',()=>{
  const {player}=make()
  const load=code()
  load.project.objects[0].events={Create_0:`
    var view=dbg_view("controls",true);
    global.n=3;
    dbg_section("preview");
    dbg_slider(ref_create(global,"n"),0,10,"n",1);
    global.checks=[dbg_view_exists(undefined),dbg_view_exists(view),global.n,
      point_in_rectangle(2,3,10,10,0,0),point_in_rectangle(11,3,0,0,10,10),
      clipboard_has_text(),clipboard_get_text()];
    clipboard_set_text("local");
    dbg_view_delete(view);
    array_push(global.checks,dbg_view_exists(view),clipboard_get_text());
  `}
  run(player,1,load)
  const expected=[0,1,3,1,0,0,'',0,'local']
  assert.deepEqual(player.rt.global.checks,expected)
  const second=make().player
  run(second,1,load)
  assert.deepEqual(second.rt.global.checks,expected)
})

test('a rectangular line mask retains its full horizontal span as a floor',()=>{
  const {player,assets}=make()
  assets.sprites=[{name:'tile',frames:['block.png'],kind:1,speed:0,width:32,height:32,ox:0,oy:0,
    left:0,right:31,top:0,bottom:31}]
  const load=code()
  load.project.objects=[{name:'floorObj',sprite:'tile',solid:true,events:{Create_0:'image_yscale=0;'}},
    {name:'objTest',sprite:'tile',events:{Create_0:`
      instance_create_depth(0,42,0,floorObj);
      global.probe=[place_free(x,y),place_free(x,y+1),place_free(32,y+1)];
    `}}]
  run(player,0,load)
  assert.deepEqual(player.rt.global.probe,[1,0,1])
})

test('late run-clock samples never rewind a playing room, while explicit seeks still work',()=>{
  const {player}=make()
  run(player,15,code())
  run(player,12)
  assert.equal(player.rt.frame,15)
  const req={id:3,frame:3,seek:true,grace:0,input:{},stopOnDeath:false}
  player.start(req)
  while(!player.done) player.advance(req)
  assert.equal(player.rt.frame,3)
})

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
test('room revisits reclaim orphaned surfaces and buffers while keeping shared cyclic data and saved files',async()=>{
  const {player,stream}=make(page('start'),{other:page('other',`
    var resource=global.shared[? "nested"];
    global.result=[buffer_exists(resource.b),surface_exists(resource.s),sprite_exists(resource.spr),
      texture_is_ready(resource.tex),vertex_get_number(resource.mesh),file_exists("saved.bin")];
  `)})
  const load=code()
  load.project.objects[0].events={Create_0:`
    global.shared=ds_map_create();
    var saved=buffer_create(4,buffer_fixed,1),surf=surface_create(8,8);
    var spr=sprite_create_from_surface(surf,0,0,8,8,0,0,0,0);
    var rec={b:saved,s:surf,spr:spr,tex:sprite_get_texture(spr,0),mesh:vertex_create_buffer()};
    rec.loop=rec;
    global.shared[? "nested"]=rec;
    buffer_save(saved,"saved.bin");
    local_b=buffer_create(128,buffer_fixed,1);
    local_s=surface_create(32,32);
    local_spr=sprite_create_from_surface(local_s,0,0,32,32,0,0,0,0);
    local_v=vertex_create_buffer();
    local_map=ds_map_create();
  `}
  run(player,0,load)
  const rt=player.rt
  for(let i=0;i<4;i++){
    const {local_s,local_spr,local_b,local_map}=rt.of('objTest')[0].fields
    rt.goto(rt.id('other'))
    rt.tick()
    await stream.settle(rt)
    assert.deepEqual(rt.global.result,[1,1,1,1,0,1])
    assert.equal(rt.draw.state.dynamic.has(local_spr),false)
    assert.equal(rt.draw.state.surfaces.has(local_s),false)
    assert.throws(()=>rt.state.data.buffer(local_b))
    assert.equal(rt.state.data.resourceReference(local_map),undefined)
    assert.equal(rt.draw.state.surfaces.size,3)
    rt.goto(rt.id('start'))
    rt.tick()
    await stream.settle(rt)
  }
})

test('manual room jump keeps the running game and respects a destination redirect only once',async()=>{
  const {player,stream,requests}=make(page('start'),{
    gateway:page('gateway','global.visits++; room_goto(stage);'),
    stage:page('stage','global.entered=global.steps;'),
  })
  const load=code()
  load.project.objects[0].persistent=true
  load.project.objects[0].events={
    Create_0:'global.steps=0; global.visits=0; global.ends=0;',
    Step_0:'global.steps++;',
    Other_5:'global.ends++;',
  }
  run(player,5,load)
  const actor=player.rt.of('objTest')[0]
  const req={id:6,frame:7,grace:0,input:{roomGoto:'gateway'},stopOnDeath:false}
  player.start(req)
  while (!player.done) {
    player.advance(req)
    if (player.rt.pendingRoom) await stream.settle(player.rt)
  }
  assert.deepEqual(requests,['gateway','stage'])
  assert.equal(player.rt.room.name,'stage')
  assert.equal(player.rt.of('objTest')[0],actor)
  assert.equal(player.rt.global.visits,1)
  assert.equal(player.rt.global.ends,2)
  assert.equal(player.rt.global.entered,5)
  assert.equal(player.rt.global.steps,6)
  assert.equal(player.rt.frame,7)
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
  const tracks={roomTempos:[],studioTimelines:[{room:a.project.room,durationSec:120}]}
  assert.deepEqual(sourceDelta({...a,...tracks},{...b,...structuredClone(tracks)}),edit)
  assert.equal(sourceDelta({...a,...tracks},{...b,...tracks,studioTimelines:[]}),undefined)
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
