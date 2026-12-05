<script setup lang="ts">
import type { MergeBatch, MergeSegment, SegmentStatus } from '../core/types'
import { numberLabel } from '../core/workspace'

defineProps<{ batch: MergeBatch }>()

const statusLabel: Record<SegmentStatus, string> = {
  counted: '计入积分',
  'dispute-hold': '争议暂停积分',
  invalid: '端点无效跳过',
  range: '超率定范围',
  gap: '间隔过长跳过',
}
const toneOf = (status: SegmentStatus): 'good' | 'warn' | 'neutral' =>
  status === 'counted' ? 'good' : status === 'dispute-hold' ? 'warn' : 'neutral'
const fmt = (value: number) => numberLabel(value)
function segmentTestId(segment: MergeSegment) {
  return 'segment-' + segment.id
}
</script>

<template>
  <section class="panel" aria-labelledby="segment-heading">
    <div class="actions">
      <h2 id="segment-heading">相邻段积分台账</h2>
      <StatusPill tone="neutral">{{ batch.countedSegments }} 段有效 · {{ batch.heldSegments }} 段争议暂停</StatusPill>
    </div>
    <p class="segment-intro">
      只连接时间相邻的有效读数做梯形积分；争议点是硬断点，<strong>不会跨争议点把两侧直接连起来算水量</strong>。
      其余有效段照常累计并可交讲师。
    </p>
    <div class="table-scroll">
      <table aria-label="相邻读尺段积分台账">
        <thead>
          <tr>
            <th scope="col">积分段</th>
            <th scope="col">间隔（分钟）</th>
            <th scope="col">端点流量 L/s</th>
            <th scope="col">本段水量 L</th>
            <th scope="col">误差带 L</th>
            <th scope="col">状态</th>
            <th scope="col">说明</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="segment in batch.segments" :key="segment.id" :data-status="segment.status"
            :data-testid="segmentTestId(segment)" class="segment-row">
            <th scope="row">{{ segment.fromName }}（{{ segment.fromMinute }}′）→ {{ segment.toName }}（{{ segment.toMinute }}′）<small class="seg-id">{{ segment.fromId }} → {{ segment.toId }}</small></th>
            <td class="num">{{ segment.gap }}</td>
            <td class="num">{{ segment.status === 'counted' ? fmt(segment.flowFrom) + ' / ' + fmt(segment.flowTo) : '—' }}</td>
            <td class="num strong">{{ segment.status === 'counted' ? fmt(segment.volumeL) : '不计' }}</td>
            <td class="num">{{ segment.status === 'counted' ? fmt(segment.lowL) + '–' + fmt(segment.highL) : '—' }}</td>
            <td><StatusPill :tone="toneOf(segment.status)">{{ statusLabel[segment.status] }}</StatusPill></td>
            <td class="seg-reason">{{ segment.reason }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="segment-total">
      当前台账合计（仅计入有效段）：<strong>{{ fmt(batch.totalVolumeL) }} L</strong>
      <span>误差带 {{ fmt(batch.lowVolumeL) }}–{{ fmt(batch.highVolumeL) }} L</span>
    </p>
  </section>
</template>

<style scoped>
.segment-intro { font-size: 14px; }
.seg-id { display: block; color: var(--muted); font-size: 12px; font-weight: 400; }
.num { font-family: var(--code); font-variant-numeric: tabular-nums; }
.strong { font-weight: 700; color: var(--accent); }
.seg-reason { font-size: 12px; max-width: 42ch; white-space: normal; color: var(--muted); }
.segment-row[data-status='dispute-hold'] { background: color-mix(in oklch, var(--warn) 9%, var(--panel)); }
.segment-row[data-status='counted'] .strong { color: var(--good); }
.segment-total { margin: 14px 0 0; font-size: 15px; display: flex; gap: 14px; flex-wrap: wrap; align-items: baseline; }
.segment-total strong { font: 600 22px var(--code); color: var(--accent); }
.segment-total span { color: var(--muted); font-size: 13px; }
</style>
