import { seedRecords } from './records'
import { scenarios } from './controls'
import { buildWorksheet } from './merge'
import type { Item, Parameters, WorksheetFile } from '../core/types'

/**
 * 内置演练：两组从同一份 seedRecords 共同底稿带走副本，
 * 离线各自改完后回传。改动矩阵覆盖题目六条规则：
 *
 * | 记录  | 基线  | 甲组 | 乙组 | 合并处置 |
 * |---|---|---|---|---|
 * | M04 | 131 | 132 | —   | 仅甲组改，沿用 132 |
 * | M06 | 140 | —   | 141 | 仅乙组改，沿用 141 |
 * | M08 | 149 | 153 | 147 | 两边同改且水位不一致 → 两个数留复核员选 |
 * | M10 | 137 | 138 | 138 | 两边改成同值 → 直接采用 138 |
 * | M15 | 124 | 125 | —   | 仅甲组改，沿用 125 |
 * | M17 | 118（波动待复测） | — | — | 既有无效端点，M15→M17 照常跳过 |
 */
export const DEMO_SHEET_ID = 'DQ-QINGWAN-20261205-G12'
export const demoConditions = { ...scenarios[0].values }

function withStage(id: string, stage: number, note?: string): Item {
  const source = seedRecords.find(item => item.id === id)!
  return { ...source, values: { ...source.values, stage }, note: note ?? source.note }
}

function cloneBase(): Item[] {
  return structuredClone(seedRecords)
}

export function demoSheetA(): WorksheetFile {
  const records = cloneBase().map(item => {
    if (item.id === 'M04') return withStage('M04', 132, '甲组离线复尺：两次眼平复读中值由 131 修正为 132 mm。')
    if (item.id === 'M08') return withStage('M08', 153, '甲组峰值八分加测，静测点稳定读数 153 mm。')
    if (item.id === 'M10') return withStage('M10', 138, '甲组回落段复读取整 138 mm。')
    if (item.id === 'M15') return withStage('M15', 125, '甲组补读十五分，复核记录纸读数为 125 mm。')
    return item
  })
  return buildWorksheet({
    sheetId: DEMO_SHEET_ID,
    group: '甲组',
    label: '甲组离线回传底稿',
    records,
    conditions: demoConditions,
    originBaseline: seedRecords,
    at: '2026-12-05T03:42:00.000Z',
  })
}

export function demoSheetB(): WorksheetFile {
  const records = cloneBase().map(item => {
    if (item.id === 'M06') return withStage('M06', 141, '乙组平稳六分复尺，刻尺读到 141 mm。')
    if (item.id === 'M08') return withStage('M08', 147, '乙组峰值八分读数 147 mm，与甲组记录不一致，保留原值待复核。')
    if (item.id === 'M10') return withStage('M10', 138, '乙组回落十分复读同样为 138 mm。')
    return item
  })
  return buildWorksheet({
    sheetId: DEMO_SHEET_ID,
    group: '乙组',
    label: '乙组离线回传底稿',
    records,
    conditions: demoConditions,
    originBaseline: seedRecords,
    at: '2026-12-05T03:47:00.000Z',
  })
}

/** 导出给两组带走的同一份空白共同底稿（当前工作台记录 + 原采样条件）。 */
export function baselineWorksheet(items: Item[], conditions: Parameters): WorksheetFile {
  return buildWorksheet({
    sheetId: `DQ-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    group: '共同底稿',
    label: '两组共用读尺底稿',
    records: items,
    conditions,
    originBaseline: items,
    at: new Date().toISOString(),
  })
}
