export type AudioLoadPhase = 'idle' | 'decoding' | 'analyzing' | 'ready'
export interface AudioLoadStatus {
  loadPhase: AudioLoadPhase
  analyzeProgress: number
  analyzeStage: string
}
