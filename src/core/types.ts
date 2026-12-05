export type InputValue = string | number
export type Field = { key: string; label: string; type: 'number' | 'text' | 'select'; unit?: string; min?: number; max?: number; step?: number; options?: string[] }
export type Item = { id: string; name: string; group: string; values: Record<string, InputValue>; note: string }
export type Scenario = { name: string; description: string; values: Record<string, InputValue> }
export type Tone = 'good' | 'warn' | 'neutral'
export type Finding = { id: string; title: string; detail: string; value: string; tone: Tone }
export type Metric = { label: string; value: string; detail: string }
export type Mark = { label: string; value: number; limit?: number; group?: string }
export type PlotBlock = { x: number; y: number; width: number; height: number; label?: string; tone?: Tone }
export type PlotPath = { points: [number, number][]; tone?: Tone }
export type PlotLayout = { width: number; height: number; blocks?: PlotBlock[]; paths?: PlotPath[] }
export type Plot = { title: string; unit: string; marks: Mark[]; variant: 'bars' | 'line' | 'range' | 'matrix' | 'stack'; layout?: PlotLayout }
export type Result = { headline: string; summary: string; metrics: Metric[]; findings: Finding[]; plot: Plot }
export type Parameters = Record<string, InputValue>

export type Role = 'operator' | 'reviewer' | 'reader'
export type Snapshot = { id: string; at: string; scenario: string; parameters: Parameters; inputs: string[]; result: Result; mergeBatchId?: string; mergePhase?: 'partial' | 'resolved' }
export type Handoff = { runId: string; at: string; note: string }

export type GroupSide = 'A' | 'B'
export type WorksheetFile = {
  format: string
  sheetId: string
  group: string
  label: string
  exportedAt?: string
  conditions?: Parameters
  /** 两组带走的同一份共同底稿快照；回传文件可携带，保证重试时基线一致。 */
  originBaseline?: Item[]
  records: Item[]
}
export type DisputeStatus = 'open' | 'resolved'
export type StageDispute = {
  id: string
  batchId: string
  itemId: string
  itemName: string
  minute: number
  baselineStage: number | null
  candidateA: number
  candidateB: number
  labelA: string
  labelB: string
  status: DisputeStatus
  choice?: GroupSide
  resolvedStage?: number
  resolvedAt?: string
  resolvedBy?: string
}
export type MergeRowState = 'baseline' | 'single' | 'agreed' | 'disputed' | 'resolved'
export type MergeRow = {
  itemId: string
  name: string
  group: string
  minute: number
  /** 合并采用的水位；争议未裁定时为 null（该点是积分断点）。 */
  stage: number | null
  /** 甲、乙两份回传底稿中该笔的实际水位（缺记录为 null）。 */
  stageA: number | null
  stageB: number | null
  flag: string
  state: MergeRowState
  changedBy: GroupSide | 'both' | null
  adoptedStage: number | null
  baselineStage: number | null
  candidateA?: number
  candidateB?: number
  disputeId?: string
  source: 'baseline' | GroupSide | 'both' | 'dispute'
  detail: string
  /** 写入演算与记录页的规范记录；未裁定争议行始终会被 blockedIds 截断。 */
  item: Item
}
export type SegmentStatus = 'counted' | 'dispute-hold' | 'invalid' | 'range' | 'gap'
export type MergeSegment = {
  id: string
  fromId: string
  toId: string
  fromName: string
  toName: string
  fromMinute: number
  toMinute: number
  gap: number
  status: SegmentStatus
  reason: string
  seconds: number
  flowFrom: number
  flowTo: number
  volumeL: number
  lowL: number
  highL: number
}
export type MergeBatchStatus = 'open' | 'resolved'
export type MergeBatch = {
  id: string
  sheetId: string
  /** 两份回传底稿加共同基线的内容指纹，相同旧底稿重试命中同一批次。 */
  fingerprint: string
  createdAt: string
  updatedAt: string
  mergeCount: number
  labelA: string
  labelB: string
  baseline: Item[]
  sheetA: WorksheetFile
  sheetB: WorksheetFile
  conditions: Parameters
  rows: MergeRow[]
  disputes: StageDispute[]
  segments: MergeSegment[]
  totalVolumeL: number
  lowVolumeL: number
  highVolumeL: number
  countedSegments: number
  heldSegments: number
  status: MergeBatchStatus
  lastRunId?: string
}
export type State = { items: Item[]; runs: Snapshot[]; handoffs: Handoff[]; role: Role; merges: MergeBatch[] }
