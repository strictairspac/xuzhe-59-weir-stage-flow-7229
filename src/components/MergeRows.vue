<script setup lang="ts">
import type { MergeBatch, MergeRow, GroupSide } from '../core/types'

defineProps<{ batch: MergeBatch }>()

const stateLabel: Record<MergeRow['state'], string> = {
  baseline: '两边一致·原样',
  single: '单边改·沿用改值',
  agreed: '双边同改·同值采用',
  disputed: '双边异值·待复核选',
  resolved: '复核已裁定',
}
const toneOf = (state: MergeRow['state']): 'good' | 'warn' | 'neutral' =>
  state === 'disputed' ? 'warn' : state === 'resolved' || state === 'agreed' ? 'good' : state === 'single' ? 'good' : 'neutral'

function sideClass(row: MergeRow, side: GroupSide): string {
  if (row.state === 'disputed') return 'candidate-conflict'
  if (row.state === 'resolved') return row.source === side ? 'candidate-chosen' : ''
  if (row.state === 'agreed') return 'candidate-agreed'
  if (row.state === 'single' && row.changedBy === side) return 'candidate-changed'
  return ''
}
</script>

<template>
  <section class="panel merge-rows-panel" aria-labelledby="merge-rows-heading">
    <div class="actions">
      <h2 id="merge-rows-heading">逐笔读数合并对照</h2>
      <StatusPill :tone="batch.status === 'open' ? 'warn' : 'good'">
        {{ batch.rows.length }} 笔底稿记录
      </StatusPill>
    </div>
    <div class="table-scroll">
      <table aria-label="两组底稿逐笔合并对照" class="merge-table">
        <thead>
          <tr>
            <th scope="col">时点（分钟）</th>
            <th scope="col">记录</th>
            <th scope="col">共同底稿水位 mm</th>
            <th scope="col">{{ batch.labelA }} mm</th>
            <th scope="col">{{ batch.labelB }} mm</th>
            <th scope="col">合并采用水位 mm</th>
            <th scope="col">处置说明</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in batch.rows" :key="row.itemId" class="merge-row" :data-state="row.state" :data-testid="'merge-row-' + row.itemId">
            <th scope="row" class="time-cell">{{ row.minute }}</th>
            <td>
              <strong>{{ row.name }}</strong>
              <small class="merge-id">{{ row.itemId }} · {{ row.group }}</small>
            </td>
            <td class="num">{{ row.baselineStage ?? '—' }}</td>
            <td class="num" :class="sideClass(row, 'A')" data-side="A">{{ row.stageA ?? '—' }}</td>
            <td class="num" :class="sideClass(row, 'B')" data-side="B">{{ row.stageB ?? '—' }}</td>
            <td class="num adopted">
              <template v-if="row.state === 'disputed'"><span class="pending-value">待定（两个数均保留）</span></template>
              <template v-else>{{ row.adoptedStage ?? '—' }}</template>
            </td>
            <td class="detail-cell">
              <StatusPill :tone="toneOf(row.state)">{{ stateLabel[row.state] }}</StatusPill>
              <p class="row-detail">{{ row.detail }}</p>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.merge-table { white-space: normal; }
.merge-table th, .merge-table td { vertical-align: top; }
.merge-table thead th { white-space: nowrap; }
.time-cell { font-family: var(--code); font-variant-numeric: tabular-nums; }
.merge-id { display: block; color: var(--muted); font-size: 12px; font-weight: 400; }
.num { font-family: var(--code); font-variant-numeric: tabular-nums; white-space: nowrap; }
.merge-row[data-state='disputed'] { background: color-mix(in oklch, var(--warn) 9%, var(--panel)); }
.merge-row[data-state='resolved'] { background: color-mix(in oklch, var(--good) 7%, var(--panel)); }
.candidate-changed { font-weight: 700; color: var(--accent); }
.candidate-agreed { font-weight: 700; color: var(--good); }
.candidate-chosen { font-weight: 700; color: var(--good); box-shadow: inset 0 -2px 0 var(--good); }
.candidate-conflict { font-weight: 700; color: var(--warn); }
.adopted { font-weight: 700; white-space: normal; min-width: 132px; }
.pending-value { color: var(--warn); font-size: 12px; font-family: var(--heading); font-weight: 600; }
.detail-cell { min-width: 250px; }
.row-detail { margin: 7px 0 0; font-size: 12px; line-height: 1.55; color: var(--muted); white-space: normal; }
</style>
