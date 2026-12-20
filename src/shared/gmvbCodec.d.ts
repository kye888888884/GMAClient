export const GMVB_STRIDE: 36;
export const GMVB_HEADER: 36;
export interface GmvbBounds {
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
}
export interface GmvbVertex {
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  r: number; g: number; b: number; a: number;
  u: number; v: number;
}
export interface GmvbSubmesh {
  name: string;
  spriteName?: string;
  subimg?: number;
  texRepeat?: boolean | 0 | 1;
  vertexData: Uint8Array;
}
export interface GmvbModel {
  bounds: GmvbBounds;
  submeshes: GmvbSubmesh[];
}
export function packVertices(vertices: GmvbVertex[]): Uint8Array;
export function encodeGmvb(model: GmvbModel): Uint8Array;
export function decodeGmvb(input: Uint8Array | ArrayBuffer): {
  version: 1;
  flags: 0;
  bounds: GmvbBounds;
  submeshes: (Required<GmvbSubmesh> & { texRepeat: boolean; vertexCount: number; vertexByteLength: number })[];
};
