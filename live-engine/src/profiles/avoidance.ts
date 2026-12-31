import type { GmlInput, GmlRuntime } from '../gml/runtime.ts'
import type { Instance } from '../gml/geometry.ts'
import { ROOM } from '../gml/geometry.ts'

export const avoidance = {
  player:'objPlayer', hazard:'objPlayerKiller', world:'objWorld', gameOver:'objGameOver',
  blood:'objBlood', watch:'objPattern', music:'musGuyRock', deathSound:'musOnDeath',
  tileSprite:'sprAllTiles', tileSize:32,
} as const

export function initializeSampleArena(rt: GmlRuntime, selected: number, setupLayers: () => void) {
  const initialize = selected !== ROOM && rt.id('objWorld') >= 0 &&
    rt.vm.names.scrInitGlobals && rt.vm.names.scrLoadConfig &&
    !rt.project.instances.some(i => i.room === rt.project.room && i.object === 'objWorld')
  if (initialize) {
    // The browser library ZIP starts at a synthetic arena without a title screen.
    setupLayers()
    const world = rt.create(rt.id('objWorld'), 0, 0, rt.layer('World') ?? rt.addLayer(0, 'World'))
    rt.vm.call('scrInitGlobals', world)
    rt.vm.call('scrLoadConfig', world)
    if (!['rTitle', 'rMenu', 'rOptions', 'rDifficultySelect'].includes(rt.project.room)) {
      Object.assign(rt.global, { gameStarted: 1, difficulty: 1, autosave: 1, startRoom: selected })
    }
  }
  return !!initialize
}

export function startMusic(rt: GmlRuntime,i: Instance) {
  if (rt.vm.names.scrPlayMusic && rt.id(avoidance.music) >= 0 && i.fields.object_index === rt.id('objWorld')) {
    rt.vm.call('scrPlayMusic', i, [rt.id('musGuyRock'), 0])
  }
}

export function rememberPlayer(rt: GmlRuntime, i: Instance, firstId: number) {
  const { object_index:object, x, y, layer } = i.fields
  // The sample death script creates the emitter immediately before
  // destroying the player. Its settled drops normally live until restart.
  const emitter = rt.bundledTemplate && rt.of('objBloodEmitter').findLast(e => e.id >= firstId &&
    e.fields.layer === layer && e.fields.xstart === x && e.fields.ystart === y)
  rt.state.lastPlayer = { x, y, object, layer, effects: emitter ? new Set([emitter.id]) : undefined }
}

// Studio's T command keeps the current simulation, including custom
// Step counters, bullets, surfaces and the exact point of death.
function revive(rt: GmlRuntime, purge: () => void) {
  const s = rt.state, last = s.lastPlayer
  if (!last || !rt.dead) return
  const layer = rt.layer(last.layer) ?? (rt.bundledTemplate && (rt.layer('Player') ?? rt.layer('World')))
  if (!layer) throw new Error('플레이어를 복원할 레이어가 없습니다.')
  for (const over of rt.gameOver) rt.destroy(over)
  if (last.effects) for (const id of last.effects) {
    const effect = s.instances.get(id)
    if (effect) rt.destroy(effect)
  }
  purge()
  s.lastPlayer = undefined
  if (rt.bundledTemplate) resumeMusic(rt)
  // A project's Destroy event can already have recreated the player.
  if (!rt.player) rt.create(last.object,last.x,last.y,layer)
}

function resumeMusic(rt: GmlRuntime) {
  const s = rt.state
  for (const id of [rt.global.gameOverMusic, rt.global.deathSound]) {
    if (typeof id === 'number') s.voices.delete(id)
  }
  const music = rt.global.currentMusic
  if (typeof music === 'number') {
    const voice = s.voices.get(music)
    if (voice) {
      voice.paused = false
      if (rt.global.musicFading && typeof rt.global.currentGain === 'number') {
        voice.fade = undefined
        voice.gain = rt.global.currentGain
      }
    }
  }
  if (rt.global.musicFading) {
    rt.global.musicFading = 0
    for (const world of rt.of('objWorld')) world.fields.alarm[0] = -1
  }
}
export function applyDebugInput(rt: GmlRuntime, input: GmlInput, purge: () => void) {
  // Only the bundled template uses Studio's debug overrides. Native projects
  // own these globals, including during seeks, checkpoint warm-up and revival.
  if (rt.bundledTemplate) {
    if (input.invincible !== undefined) rt.global.debugNoDeath = Number(input.invincible)
    if (input.showHitbox !== undefined) rt.global.debugShowHitbox = Number(input.showHitbox)
    if (input.infiniteJump !== undefined) rt.global.debugInfJump = Number(input.infiniteJump)
  }
  if (input.revive && (rt.config.studio?.revive ?? rt.bundledTemplate)) revive(rt,purge)
  if (input.teleport && (rt.config.studio?.teleport ?? rt.bundledTemplate) && rt.player) {
    const p = rt.player
    p.fields.x = rt.mouseX
    p.fields.y = rt.mouseY
    p.box = undefined
  }
}
