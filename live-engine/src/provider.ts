import type { PreviewBase, PreviewCode } from './worker/messages.ts'
import type { RoomPage, SourceFiles } from './gml/resources.ts'

/** A snapshot belongs to a single project revision. Return fresh transferable
 * ZIP buffers, or a normalized pack (copied by the worker). Hosts own I/O and auth. */
export interface AssetProvider {
  readBase(signal: AbortSignal): Promise<PreviewBase>
  writeSaves?(changes: import('./gml/virtualData.ts').SaveEntry[]): void
  /** Streamed projects keep paths private to the host. A page is the complete
   * room document and its creation code at the active revision. */
  readRoom?(name: string, signal: AbortSignal): Promise<RoomPage>
  /** Registered GMVB name or included model token. Ownership transfers to the worker. */
  readModel?(name: string, signal: AbortSignal): Promise<ArrayBuffer>
  readImages?(paths: string[], signal: AbortSignal): Promise<SourceFiles>
  /** Emit committed snapshots only. Missing or uncertain paths require a full reload. */
  subscribe?(notify: (change: ProjectChange) => void): () => void
}

/** Optional monotonic version per session, including code saves. A gap
 * requests the complete base. Open a fresh session on workspace change. */
export type ProjectChange = (
  | { kind: 'code'; code: PreviewCode }
  | { kind: 'resources'; code?: PreviewCode }
) & { version?: number }

export type ReadBase = AssetProvider['readBase']
