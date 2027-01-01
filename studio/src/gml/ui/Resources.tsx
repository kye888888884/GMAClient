import type { GmlProject } from '../../types/gml'
import type { GmlAssets } from '../resources'
import type { DocumentId, OpenDocument } from './editorModel'

export interface ResourceProps {
  assets: GmlAssets
  project: GmlProject
  doc: OpenDocument
  choose: (id: DocumentId) => void
  commit: (p: GmlProject, id?: DocumentId, editing?: boolean) => boolean
  notice: (message: string) => void
}
