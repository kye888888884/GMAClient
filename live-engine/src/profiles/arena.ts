import type { RoomYY, appendRoomInstance as add } from '../gml/resources.ts'

export const TEMPLATE = 'YoYoYo_test'
export const TEMPLATE_ROOM = 'rooms/rTemplate/rTemplate.yy'

// Use a duplicate of the supplied empty room. Keep the ten engine rooms intact.
export function buildArena(arena: RoomYY, appendRoomInstance: typeof add) {
  arena.name = arena['%Name'] = 'rAvoidance'
  const tiles: number[] = []
  let i = 0
  for (let row = 0; row < 19; row++) for (let col = 0; col < 25; col++) {
    const border = row === 0 || row === 18 || col === 0 || col === 24
    tiles.push(border ? (row + col) % 2 + 3 : 0)
    if (border) appendRoomInstance(arena, {
      object: 'objBlock', x: col * 32, y: row * 32, room: arena.name, layer: 'Below_player',
    }, i++)
  }
  appendRoomInstance(arena, { object: 'objPlayerStart', x: 383, y: 544, room: arena.name, layer: 'Player' }, i++)
  for (const layer of arena.layers) {
    if (layer.tiles) layer.tiles.TileCompressedData = [tiles.length, ...tiles]
    if (layer.resourceType === 'GMRBackgroundLayer') layer.colour = 0xff21160e
  }
  return arena
}
