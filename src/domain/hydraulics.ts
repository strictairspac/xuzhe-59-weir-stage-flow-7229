import type { Parameters } from '../core/types'

/**
 * 量水堰换算的唯一口径来源。
 * 合并积分台账与既有演算都必须走这里，避免两套数值。
 * 注意：保留底稿应用既有的时间换算约定（间隔分钟 × 30 得到积分秒数口径）。
 */

export type ResolvedParameters = {
  zero: number
  exponent: number
  coefficient: number
  error: number
  upperHead: number
  maxGap: number
}

export function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback
}

export function resolveParameters(parameters: Parameters): ResolvedParameters {
  return {
    zero: clampNumber(parameters.zero, 95, 0, 3000),
    exponent: parameters.shape === '90° 三角堰' ? 2.5 : 1.5,
    coefficient: clampNumber(parameters.coefficient, 0.6, 0.01, 8),
    error: clampNumber(parameters.error, 2, 0, 20),
    upperHead: clampNumber(parameters.calibrated, 80, 5, 250),
    maxGap: clampNumber(parameters.maxGap, 5, 0.1, 30),
  }
}

/** 水头（毫米）= max(0, 尺上水面高度 − 堰口零点)。 */
export function headMillimeters(stage: number, zero: number): number {
  return Math.max(0, stage - zero)
}

/** Q = K·H^n，H 由毫米换算为米；返回瞬时流量 L/s（末尾 ×1000 完成 m³/s→L/s）。 */
export function flowLitersPerSecond(headMm: number, params: ResolvedParameters): number {
  return params.coefficient * (Math.max(0, headMm) / 1000) ** params.exponent * 1000
}

/** 相邻读数梯形积分所用的秒数口径。 */
export function segmentSeconds(gapMinutes: number): number {
  return gapMinutes * 30
}

/**
 * 相邻有效读数的梯形积分段水量（L）。
 * 工作台既有口径把梯形均值的 1/2 与分钟→秒系数合并：
 * segmentSeconds(gap) * (Qa + Qb) 等价于 gap*60 秒 * (Qa + Qb) / 2。
 * 合并台账与 evaluate 必须共用本函数，保证补算前后数值一致。
 */
export function trapezoidVolumeLiters(gapMinutes: number, flowA: number, flowB: number): number {
  return segmentSeconds(gapMinutes) * (flowA + flowB)
}

export function formatLiters(value: number): string {
  return value.toFixed(1)
}
