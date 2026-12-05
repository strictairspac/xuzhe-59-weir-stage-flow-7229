import type { MergeBatch, State } from './types'

const key = 'xuzhe-59-weir-stage-flow:workspace:v1'

function normalizeMerges(value: unknown): MergeBatch[] {
  return Array.isArray(value) ? value as MergeBatch[] : []
}

export function readState(): State | undefined {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<State> | null
    if (!data || !Array.isArray(data.items) || !Array.isArray(data.runs) || !Array.isArray(data.handoffs)) return
    if (!['operator', 'reviewer', 'reader'].includes(data.role ?? '')) return
    return {
      items: data.items,
      runs: data.runs,
      handoffs: data.handoffs,
      role: data.role as State['role'],
      merges: normalizeMerges(data.merges),
    }
  } catch {
    return undefined
  }
}

export function writeState(state: State) {
  try {
    localStorage.setItem(key, JSON.stringify(state))
    return ''
  } catch {
    return '浏览器无法保存本次更改，请释放存储空间后重试，或先导出交接凭证。'
  }
}
