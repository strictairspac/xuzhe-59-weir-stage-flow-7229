import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate } from '../src/domain/analysis'
import {
  parseWorksheetJson,
  reconcileMerge,
  worksheetFingerprint,
} from '../src/domain/merge'
import { demoSheetA, demoSheetB, DEMO_SHEET_ID } from '../src/domain/merge-demo'
import type { Item, Parameters, WorksheetFile } from '../src/core/types'

const conditions: Parameters = {
  shape: '矩形堰',
  zero: 100,
  coefficient: 1,
  error: 0,
  calibrated: 1000,
  maxGap: 10,
}

function rec(id: string, minute: number, stage: number, flag: string = '有效', note = ''): Item {
  return { id, name: `记录${id}`, group: '测试组', values: { minute, stage, flag }, note }
}

/** 与引擎同口径的独立期望值：Q = K(H/1000)^1.5*1000；段水量沿用工作台梯形口径 gap*30*(Qa+Qb)。 */
function q(stage: number, zero = 100, k = 1, n = 1.5) {
  const head = Math.max(0, stage - zero)
  return k * (head / 1000) ** n * 1000
}
function segV(aStage: number, bStage: number, gap: number) {
  return gap * 30 * (q(aStage) + q(bStage))
}

function makeSheets(): { baseline: Item[]; a: WorksheetFile; b: WorksheetFile } {
  const baseline = [
    rec('M00', 0, 100),
    rec('M02', 2, 110),
    rec('M04', 4, 110),
    rec('M06', 6, 110),
    rec('M08', 8, 110),
    rec('M10', 10, 110),
    rec('M12', 12, 110),
    rec('M14', 14, 110, '波动待复测'),
  ]
  const aRecords = baseline.map(item => ({ ...item, values: { ...item.values } }))
  const bRecords = baseline.map(item => ({ ...item, values: { ...item.values } }))
  const setStage = (records: Item[], id: string, stage: number) => {
    const target = records.find(item => item.id === id)!
    target.values.stage = stage
  }
  // 仅甲组改 M04；仅乙组改 M06；两边同改 M12 且同值；M08 双边异值冲突。
  setStage(aRecords, 'M04', 112)
  setStage(aRecords, 'M08', 120)
  setStage(aRecords, 'M12', 115)
  setStage(bRecords, 'M06', 111)
  setStage(bRecords, 'M08', 100)
  setStage(bRecords, 'M12', 115)
  const mk = (group: string, label: string, records: Item[]): WorksheetFile => ({
    format: 'qichi-duchi-worksheet/v1',
    sheetId: 'SHEET-TEST-1',
    group,
    label,
    records,
    originBaseline: baseline,
    conditions,
  })
  return { baseline, a: mk('A', '甲组', aRecords), b: mk('B', '乙组', bRecords) }
}

const NOW = '2026-12-05T02:00:00.000Z'
const DECIDED_AT = '2026-12-05T06:30:00.000Z'

test('解析器兼容本格式、items 包装与裸数组，并规范化数字字符串', () => {
  const wrapped = parseWorksheetJson(JSON.stringify({ sheetId: 'X', records: [{ id: 'R1', values: { minute: '1', stage: '120', flag: '有效' } }] }))
  assert.equal(wrapped.ok, true)
  if (wrapped.ok) {
    assert.equal(wrapped.sheet.records[0].values.minute, 1)
    assert.equal(wrapped.sheet.records[0].values.stage, 120)
    assert.equal(wrapped.sheet.sheetId, 'X')
  }
  const bare = parseWorksheetJson(JSON.stringify([{ id: 'R2', values: { minute: 2, stage: 130 } }]), 'B')
  assert.equal(bare.ok, true)
  if (bare.ok) assert.equal(bare.sheet.group, '乙组')
  const itemsShape = parseWorksheetJson(JSON.stringify({ items: [{ id: 'R3', values: { minute: 3, stage: 140 } }] }))
  assert.equal(itemsShape.ok, true)
  assert.equal(parseWorksheetJson('{not json').ok, false)
  assert.equal(parseWorksheetJson(JSON.stringify({ foo: 1 })).ok, false)
})

test('规则二：只有一组改过的读数沿用改值；双边同值改法直接采用', () => {
  const { baseline, a, b } = makeSheets()
  const batch = reconcileMerge({ now: NOW, baseline, sheetA: a, sheetB: b, conditions })
  const byId = new Map(batch.rows.map(row => [row.itemId, row]))
  assert.equal(byId.get('M04')!.state, 'single')
  assert.equal(byId.get('M04')!.changedBy, 'A')
  assert.equal(byId.get('M04')!.adoptedStage, 112)
  assert.equal(byId.get('M04')!.item.values.stage, 112)
  assert.equal(byId.get('M06')!.state, 'single')
  assert.equal(byId.get('M06')!.changedBy, 'B')
  assert.equal(byId.get('M06')!.adoptedStage, 111)
  assert.equal(byId.get('M12')!.state, 'agreed')
  assert.equal(byId.get('M12')!.adoptedStage, 115)
  assert.equal(byId.get('M00')!.state, 'baseline')
})

test('规则三：双边都改且水位不一致时，两个候选数都保留为开放争议', () => {
  const { baseline, a, b } = makeSheets()
  const batch = reconcileMerge({ now: NOW, baseline, sheetA: a, sheetB: b, conditions })
  assert.equal(batch.disputes.length, 1)
  const dispute = batch.disputes[0]
  assert.equal(dispute.itemId, 'M08')
  assert.equal(dispute.id, 'D-SHEET-TEST-1-M08')
  assert.equal(dispute.candidateA, 120)
  assert.equal(dispute.candidateB, 100)
  assert.equal(dispute.status, 'open')
  const m08 = batch.rows.find(row => row.itemId === 'M08')!
  assert.equal(m08.state, 'disputed')
  assert.equal(m08.stage, null)
  assert.equal(batch.status, 'open')
})

test('规则四：争议点两侧段暂停积分且不跨点；其余有效段照常计入', () => {
  const { baseline, a, b } = makeSheets()
  const batch = reconcileMerge({ now: NOW, baseline, sheetA: a, sheetB: b, conditions })
  const statuses = batch.segments.map(segment => segment.status)
  assert.deepEqual(statuses, ['counted', 'counted', 'counted', 'dispute-hold', 'dispute-hold', 'counted', 'invalid'])
  const held = batch.segments.filter(segment => segment.status === 'dispute-hold')
  assert.deepEqual(held.map(segment => [segment.fromId, segment.toId]), [['M06', 'M08'], ['M08', 'M10']])
  // 不存在跨越争议点的 M06→M10 段。
  assert.ok(!batch.segments.some(segment => segment.fromId === 'M06' && segment.toId === 'M10'))
  assert.equal(batch.countedSegments, 4)
  assert.equal(batch.heldSegments, 2)
  const expected = segV(100, 110, 2)
    + segV(110, 112, 2)
    + segV(112, 111, 2)
    + segV(110, 115, 2)
  assert.ok(Math.abs(batch.totalVolumeL - expected) < 1e-9, `total ${batch.totalVolumeL} vs ${expected}`)
  assert.equal(batch.segments.find(s => s.id === 'SEG-M12--M14')!.status, 'invalid')

  // 与既有演算器在同一断点集合下的结论一致（有效段照常交讲师的快照口径）。
  const result = evaluate(batch.rows.map(row => row.item), conditions, {
    blockedIds: new Set(batch.disputes.filter(d => d.status === 'open').map(d => d.itemId)),
  })
  assert.equal(result.headline, `累计过水 ${batch.totalVolumeL.toFixed(1)} L`)
})

test('规则五：复核员选定后按原条件重算两侧，争议段转为计入', () => {
  const { baseline, a, b } = makeSheets()
  const open = reconcileMerge({ now: NOW, baseline, sheetA: a, sheetB: b, conditions })
  const resolvedA = reconcileMerge({
    now: NOW,
    previous: open,
    decision: { disputeId: open.disputes[0].id, choice: 'A', by: 'reviewer', at: DECIDED_AT },
  })
  const dispute = resolvedA.disputes[0]
  assert.equal(dispute.status, 'resolved')
  assert.equal(dispute.choice, 'A')
  assert.equal(dispute.resolvedStage, 120)
  assert.equal(dispute.resolvedAt, DECIDED_AT)
  assert.equal(resolvedA.status, 'resolved')
  const m08 = resolvedA.rows.find(row => row.itemId === 'M08')!
  assert.equal(m08.state, 'resolved')
  assert.equal(m08.stage, 120)
  const adjacent = resolvedA.segments.filter(s => ['M06-M08', 'M08-M10'].includes(`${s.fromId}-${s.toId}`))
  assert.ok(adjacent.every(s => s.status === 'counted'))
  const expectedA = segV(100, 110, 2) + segV(110, 112, 2) + segV(112, 111, 2)
    + segV(111, 120, 2) + segV(120, 110, 2) + segV(110, 115, 2)
  assert.ok(Math.abs(resolvedA.totalVolumeL - expectedA) < 1e-9)
  assert.equal(resolvedA.countedSegments, 6)
  assert.equal(resolvedA.heldSegments, 0)

  // 选乙组候选（100）时的独立结果。
  const resolvedB = reconcileMerge({
    now: NOW,
    previous: open,
    decision: { disputeId: open.disputes[0].id, choice: 'B', at: DECIDED_AT },
  })
  const expectedB = segV(100, 110, 2) + segV(110, 112, 2) + segV(112, 111, 2)
    + segV(111, 100, 2) + segV(100, 110, 2) + segV(110, 115, 2)
  assert.ok(Math.abs(resolvedB.totalVolumeL - expectedB) < 1e-9)
})

test('规则六：相同旧底稿重试命中同一批次且不重复计量，已裁定读数不重新挂起', () => {
  const { baseline, a, b } = makeSheets()
  const first = reconcileMerge({ now: NOW, baseline, sheetA: a, sheetB: b, conditions })
  const fp = worksheetFingerprint(a, b, baseline)
  assert.equal(first.fingerprint, fp)

  // 内容相同、记录行序打乱，指纹仍相同。
  const shuffledA: WorksheetFile = { ...a, records: [...a.records].reverse() }
  assert.equal(worksheetFingerprint(shuffledA, b, baseline), fp)

  const retryOpen = reconcileMerge({ now: NOW, baseline, sheetA: a, sheetB: b, conditions, previous: first, bumpCount: true })
  assert.equal(retryOpen.id, first.id)
  assert.equal(retryOpen.fingerprint, first.fingerprint)
  assert.equal(retryOpen.mergeCount, 2)
  assert.equal(retryOpen.disputes[0].status, 'open')
  assert.deepEqual(retryOpen.segments.map(s => [s.id, s.status, Number(s.volumeL.toFixed(9))]),
    first.segments.map(s => [s.id, s.status, Number(s.volumeL.toFixed(9))]))
  assert.equal(retryOpen.totalVolumeL, first.totalVolumeL)

  // 复核员在重试后的同一批次上裁定（裁定不递增合并次数）。
  const decided = reconcileMerge({ now: NOW, previous: retryOpen, decision: { disputeId: first.disputes[0].id, choice: 'A', at: DECIDED_AT } })
  assert.equal(decided.mergeCount, 2)
  assert.equal(decided.disputes[0].status, 'resolved')
  // 裁定后再拿同一批旧底稿重试合并（bumpCount），裁定必须原样携带、不重新挂起。
  const retryDecided = reconcileMerge({ now: NOW, previous: decided, bumpCount: true })
  assert.equal(retryDecided.mergeCount, 3)
  assert.equal(retryDecided.disputes[0].status, 'resolved')
  assert.equal(retryDecided.disputes[0].choice, 'A')
  assert.equal(retryDecided.disputes[0].resolvedStage, 120)
  assert.equal(retryDecided.rows.find(r => r.itemId === 'M08')!.state, 'resolved')
  assert.equal(retryDecided.heldSegments, 0)
  assert.equal(retryDecided.totalVolumeL, decided.totalVolumeL)
})

test('内置演练底稿覆盖全部规则且争议为 M08 的 153/147', () => {
  const a = demoSheetA()
  const b = demoSheetB()
  assert.equal(a.sheetId, DEMO_SHEET_ID)
  assert.equal(b.sheetId, DEMO_SHEET_ID)
  const batch = reconcileMerge({ now: NOW, baseline: a.originBaseline!, sheetA: a, sheetB: b, conditions: a.conditions! })
  const byId = new Map(batch.rows.map(row => [row.itemId, row]))
  assert.equal(byId.get('M04')!.adoptedStage, 132)
  assert.equal(byId.get('M06')!.adoptedStage, 141)
  assert.equal(byId.get('M10')!.state, 'agreed')
  assert.equal(byId.get('M10')!.adoptedStage, 138)
  assert.equal(byId.get('M15')!.adoptedStage, 125)
  assert.equal(batch.disputes.length, 1)
  assert.equal(batch.disputes[0].itemId, 'M08')
  assert.equal(batch.disputes[0].candidateA, 153)
  assert.equal(batch.disputes[0].candidateB, 147)
  const holdEdges = batch.segments.filter(s => s.status === 'dispute-hold').map(s => `${s.fromId}-${s.toId}`)
  assert.deepEqual(holdEdges, ['M06-M08', 'M08-M10'])
  // M10→M15 间隔 5 分钟仍在允许上限内，有效段照常计入；M15→M17 因 M17 待复测跳过。
  assert.equal(batch.segments.find(s => s.id === 'SEG-M10--M15')!.status, 'counted')
  assert.equal(batch.segments.find(s => s.id === 'SEG-M15--M17')!.status, 'invalid')

  const decided = reconcileMerge({ now: NOW, previous: batch, decision: { disputeId: batch.disputes[0].id, choice: 'A', at: DECIDED_AT } })
  assert.equal(decided.rows.find(r => r.itemId === 'M08')!.stage, 153)
  assert.equal(decided.heldSegments, 0)
  assert.ok(decided.totalVolumeL > batch.totalVolumeL)
})
