import type {
  GroupSide,
  Item,
  MergeBatch,
  MergeRow,
  MergeRowState,
  MergeSegment,
  Parameters,
  StageDispute,
  WorksheetFile,
} from '../core/types'
import {
  flowLitersPerSecond,
  headMillimeters,
  resolveParameters,
  segmentSeconds,
  trapezoidVolumeLiters,
} from './hydraulics'

export const WORKSHEET_FORMAT = 'qichi-duchi-worksheet/v1'

export type ParseOutcome = { ok: true; sheet: WorksheetFile } | { ok: false; error: string }

export type ReconcileInput = {
  id?: string
  now?: string
  /** 首次合并必须提供；裁定/重试可省略，自动沿用上一批次保存的共同基线与两份底稿。 */
  baseline?: Item[]
  sheetA?: WorksheetFile
  sheetB?: WorksheetFile
  conditions?: Parameters
  /** 同一指纹的旧批次：重试时携带既有裁定，保证已裁定读数不重新挂起。 */
  previous?: MergeBatch
  /** 复核员本次新作出的裁定。 */
  decision?: { disputeId: string; choice: GroupSide; by?: string; at?: string }
  /** 重试合并时递增合并次数；裁定补算不递增。 */
  bumpCount?: boolean
}

/* ---------------- 稳定指纹与 JSON 解析 ---------------- */

/** cyrb53：同步、确定性的内容指纹（浏览器与 Node 均可运行）。 */
export function contentFingerprint(input: unknown): string {
  const text = stableStringify(input)
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  const hex = (value: number) => (value >>> 0).toString(16).padStart(8, '0')
  return (hex(h2) + hex(h1)).slice(0, 16)
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(normalizeForStringify(value))
}

function normalizeForStringify(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeForStringify)
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>).sort().reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = normalizeForStringify((value as Record<string, unknown>)[key])
      return acc
    }, {})
  }
  return value
}

export function worksheetFingerprint(sheetA: WorksheetFile, sheetB: WorksheetFile, baseline: Item[]): string {
  const byId = (records: Item[]) => records.map(canonicalRecord).sort((x, y) => x.id.localeCompare(y.id))
  return contentFingerprint({
    v: 1,
    baseline: byId(baseline),
    a: byId(sheetA.records),
    b: byId(sheetB.records),
  })
}

function canonicalRecord(item: Item) {
  return { id: item.id, name: item.name, group: item.group, note: item.note, values: item.values }
}

function asRecordArray(data: unknown): unknown[] | undefined {
  if (Array.isArray(data)) return data
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>
    for (const key of ['records', 'items', 'rows', 'readings']) {
      if (Array.isArray(obj[key])) return obj[key] as unknown[]
    }
  }
  return undefined
}

function normalizeItem(raw: unknown, index: number): Item | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const row = raw as Record<string, unknown>
  const id = row.id ?? row.key ?? row.recordId ?? `R${index + 1}`
  if (id === undefined || id === null || String(id).trim() === '') return undefined
  const rawValues = (row.values && typeof row.values === 'object' ? row.values : row) as Record<string, unknown>
  const values: Record<string, string | number> = {}
  for (const key of ['minute', 'stage', 'flag']) {
    const candidate = rawValues[key]
    if (candidate === undefined || candidate === null || candidate === '') continue
    if (key === 'flag') values[key] = String(candidate)
    else {
      const parsed = Number(candidate)
      values[key] = Number.isFinite(parsed) ? parsed : String(candidate)
    }
  }
  if (values.flag === undefined) values.flag = '有效'
  return {
    id: String(id),
    name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : String(row.name ?? row.title ?? `读尺 ${String(id)}`),
    group: typeof row.group === 'string' && row.group.trim() ? row.group.trim() : '未分组',
    values,
    note: typeof row.note === 'string' ? row.note : typeof row.remark === 'string' ? row.remark : '',
  }
}

function asParameters(value: unknown): Parameters | undefined {
  if (!value || typeof value !== 'object') return undefined
  const out: Parameters = {}
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    if (typeof candidate === 'number' || typeof candidate === 'string') out[key] = candidate
  }
  return Object.keys(out).length ? out : undefined
}

/** 解析两组离线回传的底稿 JSON；兼容本格式、{items:[]} 与裸记录数组。 */
export function parseWorksheetJson(text: string, side?: GroupSide): ParseOutcome {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, error: '文件不是有效的 JSON，请选择离线底稿导出的 .json 文件。' }
  }
  const rawRows = asRecordArray(data)
  if (!rawRows) return { ok: false, error: '底稿中找不到记录数组（支持 records / items / rows 或直接的记录数组）。' }
  const records = rawRows.map((row, index) => normalizeItem(row, index)).filter((item): item is Item => Boolean(item))
  if (!records.length) return { ok: false, error: '底稿里没有可合并的读尺记录。' }
  const obj = data && typeof data === 'object' ? data as Record<string, unknown> : {}
  const fallbackGroup = side === 'A' ? '甲组' : side === 'B' ? '乙组' : '回传组'
  const sheetId = typeof obj.sheetId === 'string' && obj.sheetId.trim() ? obj.sheetId.trim() : `SHEET-${contentFingerprint(records).slice(0, 10)}`
  const group = typeof obj.group === 'string' && obj.group.trim() ? obj.group.trim() : fallbackGroup
  const sheet: WorksheetFile = {
    format: typeof obj.format === 'string' ? obj.format : WORKSHEET_FORMAT,
    sheetId,
    group,
    label: typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : group,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : undefined,
    conditions: asParameters(obj.conditions),
    originBaseline: Array.isArray(obj.originBaseline)
      ? obj.originBaseline.map((row, index) => normalizeItem(row, index)).filter((item): item is Item => Boolean(item))
      : undefined,
    records,
  }
  return { ok: true, sheet }
}

export function buildWorksheet(input: {
  sheetId?: string
  group: string
  label?: string
  records: Item[]
  conditions?: Parameters
  originBaseline?: Item[]
  at?: string
}): WorksheetFile {
  return {
    format: WORKSHEET_FORMAT,
    sheetId: input.sheetId ?? `DQ-${contentFingerprint(input.records).slice(0, 10)}`,
    group: input.group,
    label: input.label ?? input.group,
    exportedAt: input.at ?? new Date().toISOString(),
    conditions: input.conditions ? { ...input.conditions } : undefined,
    originBaseline: input.originBaseline ? snapshotJson(input.originBaseline) : snapshotJson(input.records),
    records: snapshotJson(input.records),
  }
}

/* ---------------- 三方比对与合并 ---------------- */

const numericStage = (item: Item | undefined): number | null => {
  if (!item) return null
  const parsed = Number(item.values.stage)
  return Number.isFinite(parsed) ? parsed : null
}

function sameReading(a: unknown, b: unknown): boolean {
  if (a === b) return true
  const na = Number(a)
  const nb = Number(b)
  if (a !== '' && b !== '' && Number.isFinite(na) && Number.isFinite(nb)) return Math.abs(na - nb) < 1e-9
  return String(a ?? '') === String(b ?? '')
}

function cloneItem(item: Item): Item {
  return { ...item, values: { ...item.values } }
}

/**
 * 底稿与基线都是 JSON 安全数据；经过 Vue 响应式 ref 传入时可能是 Proxy，
 * structuredClone 不能克隆代理对象，这里用 JSON 往返取得纯数据快照。
 */
function snapshotJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function indexById(items: Item[]): Map<string, Item> {
  const map = new Map<string, Item>()
  for (const item of items) map.set(item.id, item)
  return map
}

function orderedIds(baseline: Item[], a: Map<string, Item>, b: Map<string, Item>): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const item of baseline) {
    if (!seen.has(item.id)) { seen.add(item.id); ids.push(item.id) }
  }
  const extras = [...new Set([...a.keys(), ...b.keys()])].filter(id => !seen.has(id))
  extras.sort((x, y) => {
    const mx = Number(a.get(x)?.values.minute ?? b.get(x)?.values.minute ?? 0)
    const my = Number(a.get(y)?.values.minute ?? b.get(y)?.values.minute ?? 0)
    return mx - my || x.localeCompare(y)
  })
  return [...ids, ...extras]
}

const MEASURE_KEYS = ['minute', 'stage', 'flag'] as const
const META_KEYS = ['name', 'group', 'note'] as const

function valueOf(item: Item | undefined, key: string): unknown {
  if (!item) return undefined
  if (key === 'name' || key === 'group' || key === 'note') return item[key]
  return item.values[key]
}

/** 字段级三方合并；stage 的双边异值冲突由争议流程处理，不会走到这里。 */
function threeWayItem(base: Item | undefined, a: Item | undefined, b: Item | undefined): Item {
  const skeleton = cloneItem(base ?? a ?? b ?? { id: '', name: '', group: '', values: {}, note: '' })
  for (const key of [...MEASURE_KEYS, ...META_KEYS]) {
    const baseValue = valueOf(base, key)
    const aValue = valueOf(a, key)
    const bValue = valueOf(b, key)
    const aChanged = Boolean(a) && !sameReading(aValue, baseValue)
    const bChanged = Boolean(b) && !sameReading(bValue, baseValue)
    let picked: unknown
    if (aChanged && bChanged) picked = sameReading(aValue, bValue) ? aValue : aValue
    else if (aChanged) picked = aValue
    else if (bChanged) picked = bValue
    else picked = baseValue ?? aValue ?? bValue
    if (key === 'name') skeleton.name = String(picked ?? skeleton.name)
    else if (key === 'group') skeleton.group = String(picked ?? skeleton.group)
    else if (key === 'note') skeleton.note = String(picked ?? '')
    else if (key === 'flag') skeleton.values.flag = String(picked ?? '有效')
    else if (key === 'minute' || key === 'stage') {
      const parsed = Number(picked)
      skeleton.values[key] = Number.isFinite(parsed) ? parsed : String(picked ?? '')
    }
  }
  if (!skeleton.id) skeleton.id = (a ?? b)?.id ?? ''
  return skeleton
}

/**
 * 执行一次合并对账。纯函数：同样的底稿 + 同样的既有裁定必得同样结果，
 * 重试不会产生新批次，也不会把已裁定读数重新挂起。
 */
export function reconcileMerge(input: ReconcileInput): MergeBatch {
  const now = input.now ?? new Date().toISOString()
  const previous = input.previous
  const id = input.id ?? previous?.id ?? crypto.randomUUID()
  const createdAt = previous?.createdAt ?? now
  const mergeCount = previous ? previous.mergeCount + (input.bumpCount ? 1 : 0) : 1

  const baseline = input.baseline ?? previous?.baseline
  const sheetA = input.sheetA ?? previous?.sheetA
  const sheetB = input.sheetB ?? previous?.sheetB
  const conditions = input.conditions ?? previous?.conditions
  if (!baseline || !sheetA || !sheetB || !conditions) {
    throw new Error('合并对账缺少共同底稿或两组回传文件')
  }
  const labelA = sheetA.label || sheetA.group || '甲组'
  const labelB = sheetB.label || sheetB.group || '乙组'
  const fingerprint = worksheetFingerprint(sheetA, sheetB, baseline)

  const baseById = indexById(baseline)
  const aById = indexById(sheetA.records)
  const bById = indexById(sheetB.records)
  const priorResolutions = new Map<string, { choice: GroupSide; at?: string; by?: string }>()
  for (const dispute of previous?.disputes ?? []) {
    if (dispute.status === 'resolved' && dispute.choice) {
      priorResolutions.set(dispute.id, { choice: dispute.choice, at: dispute.resolvedAt, by: dispute.resolvedBy })
    }
  }

  const disputes: StageDispute[] = []
  const rows: MergeRow[] = []

  for (const itemId of orderedIds(baseline, aById, bById)) {
    const base = baseById.get(itemId)
    const a = aById.get(itemId)
    const b = bById.get(itemId)
    const baseStage = numericStage(base)
    const aStage = numericStage(a)
    const bStage = numericStage(b)
    const aChanged = Boolean(a && aStage !== null && !sameReading(aStage, baseStage))
    const bChanged = Boolean(b && bStage !== null && !sameReading(bStage, baseStage))
    const minute = Number(threeWayItem(base, a, b).values.minute ?? base?.values.minute ?? a?.values.minute ?? b?.values.minute ?? 0)
    const name = threeWayItem(base, a, b).name || a?.name || b?.name || base?.name || itemId

    // 规则三：同一笔两边都改过水位，且两个数对不上 → 两个数都留给复核员。
    if (aChanged && bChanged && aStage !== null && bStage !== null && !sameReading(aStage, bStage)) {
      const disputeId = `D-${sheetA.sheetId}-${itemId}`
      const carried = priorResolutions.get(disputeId)
      const freshDecision = input.decision?.disputeId === disputeId ? input.decision : undefined
      const resolution = freshDecision ?? carried
      const dispute: StageDispute = {
        id: disputeId,
        batchId: id,
        itemId,
        itemName: name,
        minute: Number.isFinite(minute) ? minute : 0,
        baselineStage: baseStage,
        candidateA: aStage,
        candidateB: bStage,
        labelA,
        labelB,
        status: 'open',
      }
      if (resolution) {
        dispute.status = 'resolved'
        dispute.choice = resolution.choice
        dispute.resolvedStage = resolution.choice === 'A' ? aStage : bStage
        dispute.resolvedAt = freshDecision?.at ?? resolution.at ?? now
        dispute.resolvedBy = freshDecision?.by ?? resolution.by ?? 'reviewer'
      }
      disputes.push(dispute)

      if (dispute.status === 'resolved' && dispute.choice) {
        const chosen = dispute.choice === 'A' ? a! : b!
        const canonical = cloneItem(chosen)
        rows.push({
          itemId,
          name: canonical.name,
          group: canonical.group,
          minute: Number(canonical.values.minute ?? dispute.minute),
          stage: dispute.resolvedStage ?? null,
          stageA: aStage,
          stageB: bStage,
          flag: String(canonical.values.flag ?? '有效'),
          state: 'resolved',
          changedBy: 'both',
          adoptedStage: dispute.resolvedStage ?? null,
          baselineStage: baseStage,
          candidateA: aStage,
          candidateB: bStage,
          disputeId,
          source: dispute.choice,
          detail: `两边同改且水位不一致；复核员已选定${dispute.choice === 'A' ? labelA : labelB}读数 ${dispute.resolvedStage} mm，按原采样条件补算争议点两侧积分。`,
          item: canonical,
        })
      } else {
        const placeholder = cloneItem(base ?? a ?? b!)
        rows.push({
          itemId,
          name,
          group: placeholder.group,
          minute: Number.isFinite(minute) ? minute : 0,
          stage: null,
          stageA: aStage,
          stageB: bStage,
          flag: String(placeholder.values.flag ?? '有效'),
          state: 'disputed',
          changedBy: 'both',
          adoptedStage: null,
          baselineStage: baseStage,
          candidateA: aStage,
          candidateB: bStage,
          disputeId,
          source: 'dispute',
          detail: `同一笔两边都改过、水位对不上：${labelA} ${aStage} mm / ${labelB} ${bStage} mm。两个数都保留给复核员选；裁定前争议点两侧暂停积分，不跨点算水量。`,
          item: placeholder,
        })
      }
      continue
    }

    const canonical = threeWayItem(base, a, b)
    const adoptedStage = numericStage(canonical)
    let state: MergeRowState
    let changedBy: MergeRow['changedBy'] = null
    let source: MergeRow['source'] = 'baseline'
    let detail: string
    if (aChanged && bChanged) {
      state = 'agreed'
      changedBy = 'both'
      source = 'both'
      detail = `两组都把水位改为 ${adoptedStage} mm，改值一致，按同一读数采用。`
    } else if (aChanged) {
      state = 'single'
      changedBy = 'A'
      source = 'A'
      detail = `仅${labelA}改过此笔水位（${baseStage ?? '—'} → ${aStage} mm），按规则沿用${labelA}改值。`
    } else if (bChanged) {
      state = 'single'
      changedBy = 'B'
      source = 'B'
      detail = `仅${labelB}改过此笔水位（${baseStage ?? '—'} → ${bStage} mm），按规则沿用${labelB}改值。`
    } else {
      state = 'baseline'
      detail = '两组读数与共同底稿一致，原样采用。'
    }
    rows.push({
      itemId,
      name: canonical.name,
      group: canonical.group,
      minute: Number(canonical.values.minute ?? minute ?? 0),
      stage: adoptedStage,
      stageA: aStage,
      stageB: bStage,
      flag: String(canonical.values.flag ?? '有效'),
      state,
      changedBy,
      adoptedStage,
      baselineStage: baseStage,
      source,
      detail,
      item: canonical,
    })
  }

  const segments = buildSegments(rows, disputes, conditions)
  const counted = segments.filter(segment => segment.status === 'counted')
  const batch: MergeBatch = {
    id,
    sheetId: sheetA.sheetId || sheetB.sheetId,
    fingerprint,
    createdAt,
    updatedAt: now,
    mergeCount,
    labelA,
    labelB,
    baseline: snapshotJson(baseline),
    sheetA: snapshotJson(sheetA),
    sheetB: snapshotJson(sheetB),
    conditions: { ...conditions },
    rows,
    disputes,
    segments,
    totalVolumeL: sum(counted.map(segment => segment.volumeL)),
    lowVolumeL: sum(counted.map(segment => segment.lowL)),
    highVolumeL: sum(counted.map(segment => segment.highL)),
    countedSegments: counted.length,
    heldSegments: segments.filter(segment => segment.status === 'dispute-hold').length,
    status: disputes.some(dispute => dispute.status === 'open') ? 'open' : 'resolved',
    lastRunId: previous?.lastRunId,
  }
  return batch
}

function sum(values: number[]): number {
  return values.reduce((acc, value) => acc + value, 0)
}

/* ---------------- 段级积分台账 ---------------- */

type BlockInfo = { blocked: boolean; dispute: MergeRow | null; reason: string }

function rowBlockInfo(row: MergeRow, counts: Map<number, number>, params: ReturnType<typeof resolveParameters>): BlockInfo {
  if (row.state === 'disputed') {
    return { blocked: true, dispute: row, reason: '合并争议待裁定' }
  }
  const minute = Number(row.minute)
  if ((counts.get(minute) ?? 0) > 1) return { blocked: true, dispute: null, reason: '同分钟多次读数，须确定有效读数' }
  if (row.flag !== '有效') return { blocked: true, dispute: null, reason: '水面波动待复测' }
  if (row.stage !== null && headMillimeters(row.stage, params.zero) + params.error > params.upperHead) {
    return { blocked: true, dispute: null, reason: '水头误差上缘超出率定区间' }
  }
  return { blocked: false, dispute: null, reason: '' }
}

export function buildSegments(rows: MergeRow[], disputes: StageDispute[], conditions: Parameters): MergeSegment[] {
  const params = resolveParameters(conditions)
  const sorted = [...rows].sort((x, y) => x.minute - y.minute || x.itemId.localeCompare(y.itemId))
  const counts = new Map<number, number>()
  for (const row of sorted) counts.set(Number(row.minute), (counts.get(Number(row.minute)) ?? 0) + 1)
  const disputeByItem = new Map(disputes.map(dispute => [dispute.itemId, dispute]))
  const segments: MergeSegment[] = []

  for (let index = 1; index < sorted.length; index += 1) {
    const from = sorted[index - 1]
    const to = sorted[index]
    const gap = Number((to.minute - from.minute).toFixed(6))
    const base: MergeSegment = {
      id: `SEG-${from.itemId}--${to.itemId}`,
      fromId: from.itemId,
      toId: to.itemId,
      fromName: from.name,
      toName: to.name,
      fromMinute: from.minute,
      toMinute: to.minute,
      gap,
      status: 'counted',
      reason: '',
      seconds: segmentSeconds(gap),
      flowFrom: 0,
      flowTo: 0,
      volumeL: 0,
      lowL: 0,
      highL: 0,
    }
    const fromBlock = rowBlockInfo(from, counts, params)
    const toBlock = rowBlockInfo(to, counts, params)

    if (gap <= 0) {
      segments.push({ ...base, status: 'invalid', reason: '相邻时点间隔非正，此段跳过。' })
      continue
    }
    if (gap > params.maxGap) {
      segments.push({ ...base, status: 'gap', reason: `间隔 ${gap} 分钟超出允许的 ${params.maxGap} 分钟，此段跳过，不自行插补。` })
      continue
    }
    if (fromBlock.blocked || toBlock.blocked) {
      const disputeRow = fromBlock.dispute ?? toBlock.dispute
      if (disputeRow) {
        const dispute = disputeByItem.get(disputeRow.itemId)
        const side = fromBlock.dispute ? '前' : '后'
        segments.push({
          ...base,
          status: 'dispute-hold',
          reason: `争议点「${disputeRow.name}」（${dispute?.candidateA ?? '?'} / ${dispute?.candidateB ?? '?'} mm）尚未裁定，其${side}侧段暂停积分，不跨争议点计算水量。`,
        })
        continue
      }
      const endpoint = fromBlock.blocked ? from : to
      const info = fromBlock.blocked ? fromBlock.reason : toBlock.reason
      segments.push({ ...base, status: 'invalid', reason: `端点「${endpoint.name}」：${info}，此段跳过。` })
      continue
    }

    const headFrom = headMillimeters(Number(from.stage), params.zero)
    const headTo = headMillimeters(Number(to.stage), params.zero)
    const flowFrom = flowLitersPerSecond(headFrom, params)
    const flowTo = flowLitersPerSecond(headTo, params)
    const lowFrom = flowLitersPerSecond(headFrom - params.error, params)
    const lowTo = flowLitersPerSecond(headTo - params.error, params)
    const highFrom = flowLitersPerSecond(headFrom + params.error, params)
    const highTo = flowLitersPerSecond(headTo + params.error, params)
    const volumeL = trapezoidVolumeLiters(gap, flowFrom, flowTo)
    const lowL = trapezoidVolumeLiters(gap, lowFrom, lowTo)
    const highL = trapezoidVolumeLiters(gap, highFrom, highTo)
    segments.push({
      ...base,
      status: 'counted',
      reason: `相邻有效读数梯形积分 ${volumeL.toFixed(1)} L（间隔 ${gap} 分钟，沿用工作台积分口径）。`,
      flowFrom,
      flowTo,
      volumeL,
      lowL,
      highL,
    })
  }
  return segments
}

/** 供演算快照使用的规范记录（未裁定争议行保持占位，由 blockedIds 截断）。 */
export function mergedItems(batch: MergeBatch): Item[] {
  return batch.rows.map(row => row.item)
}

export function openDisputeItemIds(batch: MergeBatch): Set<string> {
  return new Set(batch.disputes.filter(dispute => dispute.status === 'open').map(dispute => dispute.itemId))
}
