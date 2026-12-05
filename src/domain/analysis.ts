import type { Item, Parameters, Result } from '../core/types'
import {
  flowLitersPerSecond,
  headMillimeters,
  resolveParameters,
  trapezoidVolumeLiters,
  formatLiters,
} from './hydraulics'

const format = formatLiters

export type EvaluateOptions = {
  /** 合并流程中尚未裁定的争议读尺点：整行作为积分断点，不参与任何相邻段。 */
  blockedIds?: ReadonlySet<string>
  blockReason?: (item: Item) => string | undefined
}

export function evaluate(items: Item[], parameters: Parameters, options: EvaluateOptions = {}): Result {
  const p = resolveParameters(parameters)
  const observations = items.map(item => ({
    item,
    minute: clampMinute(item.values.minute),
    head: headMillimeters(numberValue(item.values.stage, 0, 0, 500), p.zero),
  })).sort((a, b) => a.minute - b.minute)
  const counts = new Map<number, number>()
  for (const row of observations) counts.set(row.minute, (counts.get(row.minute) ?? 0) + 1)

  const evaluated = observations.map(row => {
    const duplicate = (counts.get(row.minute) ?? 0) > 1
    const blockedReason = options.blockedIds?.has(row.item.id)
      ? (options.blockReason?.(row.item) ?? '双组同改水位不一致，待复核员裁定，该点暂停积分')
      : ''
    const reason = blockedReason
      || (duplicate ? '同分钟多次读数，须确定有效读数' : row.item.values.flag !== '有效' ? '水面波动待复测' : row.head + p.error > p.upperHead ? '水头误差上缘超出率定区间' : '')
    const flow = flowLitersPerSecond(row.head, p)
    return { ...row, reason, flow, low: flowLitersPerSecond(row.head - p.error, p), high: flowLitersPerSecond(row.head + p.error, p) }
  })

  let volume = 0
  let lowVolume = 0
  let highVolume = 0
  let sections = 0
  let omitted = 0
  const findings = evaluated.map((row, index) => {
    const previous = evaluated[index - 1]
    const gap = previous ? row.minute - previous.minute : 0
    const include = previous && !previous.reason && !row.reason && gap > 0 && gap <= p.maxGap
    let segment = '作为起点。'
    if (include) {
      const liters = trapezoidVolumeLiters(gap, previous.flow, row.flow)
      volume += liters
      lowVolume += trapezoidVolumeLiters(gap, previous.low, row.low)
      highVolume += trapezoidVolumeLiters(gap, previous.high, row.high)
      sections += 1
      segment = `此段 ${format(liters)} L。`
    } else if (previous) {
      omitted += 1
      if (gap > p.maxGap) {
        segment = `间隔超出 ${p.maxGap} 分钟，此段跳过。`
      } else if ((previous.reason || row.reason).includes('争议')) {
        segment = '争议点水位尚未裁定，此段暂停积分，不跨争议点计算。'
      } else {
        segment = '端点有待复测读数，此段跳过。'
      }
    }
    return {
      id: row.item.id,
      title: row.item.name,
      value: row.reason ? '须复核' : `${format(row.flow)} L/s`,
      detail: `${row.minute} 分钟 · 水头 ${format(row.head)} mm。 ${row.reason || `瞬时范围 ${format(row.low)}–${format(row.high)} L/s。`} ${segment}`,
      tone: row.reason || previous && !include ? 'warn' as const : 'good' as const,
    }
  })

  return {
    headline: !items.length ? '请先登记水面读数' : sections ? `累计过水 ${format(volume)} L` : '没有可累计的有效读尺区段',
    summary: `按 ${p.exponent === 1.5 ? '矩形堰' : '三角堰'}率定公式累计 ${sections} 段，跳过 ${omitted} 段。最高水头阈值应用于含读尺误差的上缘。`,
    metrics: [
      {label: '累计体积范围', value: `${format(lowVolume)}–${format(highVolume)} L`, detail: `按水头 ±${p.error} mm 在每点传播`},
      {label: '有效积分', value: `${sections} 段`, detail: '只连接前后相邻的有效读数'},
      {label: '峰值流量', value: `${format(Math.max(0, ...evaluated.filter(row => !row.reason).map(row => row.flow)))} L/s`, detail: '仅比较处于率定范围内的读数'},
    ],
    findings,
    plot: {
      title: '各时点流量与误差上界',
      unit: 'L/s',
      variant: 'range',
      marks: evaluated.filter(row => !row.reason).map(row => ({label: `${row.minute} 分`, value: Number(row.flow.toFixed(2)), limit: Number(row.high.toFixed(2)), group: row.item.name})),
    },
  }
}

function numberValue(value: string | number | undefined, fallback: number, min: number, max: number) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback
}

function clampMinute(value: string | number | undefined) {
  return numberValue(value, 0, 0, 240)
}
