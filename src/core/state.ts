import { fields, seedRecords } from '../domain/records'
import { controls } from '../domain/controls'
import { readState, writeState } from './storage'
import { evaluate } from '../domain/analysis'
import { validateFields } from './validation'
import {
  openDisputeItemIds,
  reconcileMerge,
  worksheetFingerprint,
} from '../domain/merge'
import type {
  Item,
  MergeBatch,
  Parameters,
  Role,
  Snapshot,
  State,
  WorksheetFile,
} from './types'

export type MergeActionResult = { error: string; batch?: MergeBatch; retried: boolean }

function initialState(): State {
  return { items: structuredClone(seedRecords), runs: [], handoffs: [], role: 'operator', merges: [] }
}

export function createWorkspace() {
  let current: State = readState() ?? initialState()
  if (!Array.isArray(current.merges)) current = { ...current, merges: [] }
  const observers = new Set<() => void>()

  function commit(next: State) {
    const error = writeState(next)
    if (!error) {
      current = next
      for (const refresh of observers) refresh()
    }
    return error
  }

  /** 用合并后的规范记录按 id  upsert 进工作台底稿；同 id 原位替换，不新增重复行。 */
  function upsertMergedItems(items: Item[]): Item[] {
    const order = new Map(current.items.map((item, index) => [item.id, index]))
    const merged = new Map(items.map(item => [item.id, item]))
    const next: Item[] = current.items.map(item => merged.get(item.id) ?? item)
    for (const item of items) {
      if (!order.has(item.id)) next.push(item)
    }
    return next
  }

  return {
    state: () => current,
    subscribe(refresh: () => void) {
      observers.add(refresh)
      return () => { observers.delete(refresh) }
    },
    role(role: Role) { return commit({ ...current, role }) },
    save(source: Item) {
      if (current.role !== 'operator') return '当前身份仅可查看原始记录。'
      const item = { ...source, name: source.name.trim(), group: source.group.trim(), values: { ...source.values } }
      if (!item.name || !item.group) return '请填写记录名称和分组。'
      const error = validateFields(fields, item.values)
      if (error) return error
      if (!item.id) return commit({ ...current, items: [...current.items, { ...item, id: crypto.randomUUID() }] })
      return commit({ ...current, items: current.items.map(existing => existing.id === item.id ? item : existing) })
    },
    remove(id: string) {
      if (current.role !== 'operator') return '当前身份仅可查看原始记录。'
      return commit({ ...current, items: current.items.filter(item => item.id !== id) })
    },
    run(parameters: Parameters, scenario: string, selected: string[]) {
      if (current.role === 'reader') return '访客仅可查看已有结论。'
      const items = current.items.filter(item => selected.includes(item.id))
      if (!items.length) return '请至少选择一条记录。'
      const error = validateFields(controls, parameters)
      if (error) return error
      try {
        const run: Snapshot = {
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          scenario,
          parameters: { ...parameters },
          inputs: items.map(item => item.name + ' · ' + item.id),
          result: evaluate(items, parameters),
        }
        return commit({ ...current, runs: [run, ...current.runs] })
      } catch {
        return '演算未完成，请检查当前输入和参数。'
      }
    },
    sign(runId: string, note: string) {
      if (current.role !== 'reviewer') return '请切换到复核员后签发。'
      if (!note.trim()) return '请填写交接说明。'
      if (!current.runs.some(run => run.id === runId)) return '这份演算记录已经不存在。'
      if (current.handoffs.some(handoff => handoff.runId === runId)) return '这份记录已签发。'
      const handoffs = [{ runId, at: new Date().toISOString(), note: note.trim() }, ...current.handoffs]
      return commit({ ...current, handoffs })
    },

    /**
     * 合并甲、乙两组离线回传的同一份底稿。
     * 相同内容指纹的旧底稿重试只复用原批次并携带裁定，不新建批次、不重复计量。
     */
    mergeSheets(sheetA: WorksheetFile, sheetB: WorksheetFile, conditions: Parameters): MergeActionResult {
      if (current.role === 'reader') return { error: '访客仅可查看合并结果。', retried: false }
      if (current.role !== 'operator') return { error: '请切换到录入员后执行底稿合并。', retried: false }
      if (!sheetA.records.length || !sheetB.records.length) return { error: '两份底稿都至少需要一条读尺记录。', retried: false }

      const baseline = sheetA.originBaseline ?? sheetB.originBaseline ?? current.items
      const fingerprint = worksheetFingerprint(sheetA, sheetB, baseline)
      const existing = current.merges.find(batch => batch.fingerprint === fingerprint)
      try {
        const batch = reconcileMerge({
          baseline,
          sheetA,
          sheetB,
          conditions,
          previous: existing,
          bumpCount: Boolean(existing),
        })
        const merges = existing
          ? current.merges.map(item => item.id === batch.id ? batch : item)
          : [batch, ...current.merges]
        // 未裁定的争议行没有规范水位，不写回记录页；裁定后该行变为 resolved 再写入选定值。
        const items = upsertMergedItems(batch.rows.filter(row => row.state !== 'disputed').map(row => row.item))
        const error = commit({ ...current, merges, items })
        if (error) return { error, retried: Boolean(existing), batch }
        return { error: '', batch, retried: Boolean(existing) }
      } catch {
        return { error: '合并未完成，请检查两份底稿的字段与记录编号。', retried: false }
      }
    },

    /** 复核员对一笔争议水位二选一；裁定随批次持久化，重试不会重新挂起。 */
    adjudicateMerge(batchId: string, disputeId: string, choice: 'A' | 'B'): string {
      if (current.role !== 'reviewer') return '请切换到复核员后选定争议水位。'
      const existing = current.merges.find(batch => batch.id === batchId)
      if (!existing) return '合并批次不存在。'
      const dispute = existing.disputes.find(item => item.id === disputeId)
      if (!dispute) return '争议读数不存在。'
      if (dispute.status === 'resolved') return '该读数已经裁定，按规则不再重新挂起或改判。'
      try {
        const batch = reconcileMerge({
          previous: existing,
          decision: { disputeId, choice, by: current.role, at: new Date().toISOString() },
        })
        const merges = current.merges.map(item => item.id === batch.id ? batch : item)
        const items = upsertMergedItems(batch.rows.filter(row => row.state !== 'disputed').map(row => row.item))
        return commit({ ...current, merges, items })
      } catch {
        return '裁定未保存，请重试。'
      }
    },

    /**
     * 按原采样条件对当前合并台账补算，生成不可变演算快照：
     * 争议未决时开放争议点作为断点（只累计其余有效段）；全部裁定后补算完整台账。
     * 已签发交接单指向旧快照，原数保持不变。
     */
    runMerge(batchId: string): string {
      if (current.role === 'reader') return '访客仅可查看已有结论。'
      const batch = current.merges.find(item => item.id === batchId)
      if (!batch) return '合并批次不存在。'
      const openIds = openDisputeItemIds(batch)
      const phase = batch.status === 'resolved' ? 'resolved' : 'partial'
      try {
        const run: Snapshot = {
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          scenario: phase === 'resolved'
            ? `双组底稿合并·裁定后补算（${batch.sheetId}）`
            : `双组底稿合并·争议暂停与有效段（${batch.sheetId}）`,
          parameters: { ...batch.conditions },
          inputs: batch.rows.map(row => `${row.name} · ${row.itemId}`),
          result: evaluate(batch.rows.map(row => row.item), batch.conditions, {
            blockedIds: openIds,
            blockReason: item => {
              const dispute = batch.disputes.find(d => d.itemId === item.id && d.status === 'open')
              return dispute
                ? `双组同改水位不一致（${dispute.labelA} ${dispute.candidateA} / ${dispute.labelB} ${dispute.candidateB} mm），复核员未选定前该点暂停积分`
                : undefined
            },
          }),
          mergeBatchId: batch.id,
          mergePhase: phase,
        }
        const updated: MergeBatch = { ...batch, lastRunId: run.id }
        const merges = current.merges.map(item => item.id === batch.id ? updated : item)
        return commit({ ...current, runs: [run, ...current.runs], merges })
      } catch {
        return '补算未完成，请检查合并台账和采样参数。'
      }
    },
  }
}

export const workspace = createWorkspace()
