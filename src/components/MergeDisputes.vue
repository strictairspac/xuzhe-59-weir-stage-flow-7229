<script setup lang="ts">
import type { GroupSide, MergeBatch, StageDispute } from '../core/types'
import { rowTime } from '../core/workspace'

defineProps<{ batch: MergeBatch; canAdjudicate: boolean }>()
const emit = defineEmits<{ decide: [disputeId: string, choice: GroupSide] }>()

function openCount(batch: MergeBatch) {
  return batch.disputes.filter(dispute => dispute.status === 'open').length
}
function chosenLabel(dispute: StageDispute, batch: MergeBatch) {
  return dispute.choice === 'A' ? batch.labelA : batch.labelB
}
</script>

<template>
  <section class="panel dispute-panel" aria-labelledby="dispute-heading">
    <div class="actions">
      <h2 id="dispute-heading">复核员争议裁定</h2>
      <StatusPill :tone="openCount(batch) ? 'warn' : 'good'">
        {{ openCount(batch) ? openCount(batch) + ' 笔待选水位' : '争议均已裁定' }}
      </StatusPill>
    </div>

    <p v-if="!batch.disputes.length" class="dispute-empty">
      两份底稿没有“同一笔两边都改过且水位不一致”的记录：单边改值已直接沿用，双边同值改法已合并。
    </p>

    <article v-for="dispute in batch.disputes" :key="dispute.id" class="dispute-card" :data-status="dispute.status"
      :data-testid="'dispute-' + dispute.itemId">
      <header class="dispute-head">
        <div>
          <h3>{{ dispute.itemName }} <small>{{ dispute.itemId }} · {{ dispute.minute }} 分钟</small></h3>
          <p>同一笔读数两边都改过，水位对不上；按规则把两个数都留给复核员选。裁定前该点两侧暂停积分。</p>
        </div>
        <StatusPill :tone="dispute.status === 'open' ? 'warn' : 'good'">
          {{ dispute.status === 'open' ? '待复核员选' : '已裁定' }}
        </StatusPill>
      </header>

      <div class="dispute-candidates">
        <div class="candidate" :data-selected="dispute.choice === 'A'" data-side="A">
          <span class="candidate-group">{{ dispute.labelA }}</span>
          <output class="candidate-value">{{ dispute.candidateA }}<small> mm</small></output>
          <small class="candidate-base">共同底稿 {{ dispute.baselineStage ?? '—' }} mm</small>
          <AppButton v-if="dispute.status === 'open'" primary :disabled="!canAdjudicate"
            :data-testid="'adopt-A-' + dispute.itemId"
            @click="emit('decide', dispute.id, 'A')">采用{{ dispute.labelA }}的 {{ dispute.candidateA }} mm</AppButton>
          <p v-else-if="dispute.choice === 'A'" class="chosen-note">✓ 已采用此数{{ dispute.resolvedAt ? ' · ' + rowTime(dispute.resolvedAt) : '' }}</p>
        </div>
        <div class="candidate" :data-selected="dispute.choice === 'B'" data-side="B">
          <span class="candidate-group">{{ dispute.labelB }}</span>
          <output class="candidate-value">{{ dispute.candidateB }}<small> mm</small></output>
          <small class="candidate-base">共同底稿 {{ dispute.baselineStage ?? '—' }} mm</small>
          <AppButton v-if="dispute.status === 'open'" primary :disabled="!canAdjudicate"
            :data-testid="'adopt-B-' + dispute.itemId"
            @click="emit('decide', dispute.id, 'B')">采用{{ dispute.labelB }}的 {{ dispute.candidateB }} mm</AppButton>
          <p v-else-if="dispute.choice === 'B'" class="chosen-note">✓ 已采用此数{{ dispute.resolvedAt ? ' · ' + rowTime(dispute.resolvedAt) : '' }}</p>
        </div>
      </div>

      <p v-if="dispute.status === 'open' && !canAdjudicate" class="feedback">
        选定水位是复核员权限，请在右上角切换到「复核员」后再选择。
      </p>
      <p v-else-if="dispute.status === 'resolved'" class="resolved-note">
        裁定已持久化：之后拿旧底稿重试合并会沿用本裁定，不会把该读数重新挂起；请按原采样条件补算相邻两侧水量。
      </p>
    </article>
  </section>
</template>

<style scoped>
.dispute-empty { margin-bottom: 0; }
.dispute-card { border: 1px solid var(--line); padding: 16px; margin-top: 14px; background: var(--bg); }
.dispute-card[data-status='resolved'] { border-color: color-mix(in oklch, var(--good) 45%, var(--line)); }
.dispute-head { display: flex; justify-content: space-between; gap: 14px; align-items: start; }
.dispute-head h3 small { color: var(--muted); font-weight: 400; font-size: 12px; }
.dispute-head p { font-size: 13px; margin: 4px 0 0; }
.dispute-candidates { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 14px; }
.candidate { display: grid; gap: 7px; justify-items: start; align-content: start; border: 1px solid var(--line); background: var(--panel); padding: 14px; }
.candidate[data-selected='true'] { border-color: var(--good); box-shadow: inset 0 0 0 1px var(--good); }
.candidate-group { font-weight: 600; font-size: 14px; }
.candidate-value { font: 600 clamp(24px, 2.4vw, 34px) var(--code); color: var(--warn); }
.candidate[data-selected='true'] .candidate-value { color: var(--good); }
.candidate-value small { font-size: 13px; font-weight: 400; color: var(--muted); }
.candidate-base { color: var(--muted); }
.chosen-note, .resolved-note { margin: 2px 0 0; font-size: 13px; color: var(--good); }
.resolved-note { margin-top: 12px; color: var(--muted); }
@media (max-width: 720px) { .dispute-candidates { grid-template-columns: 1fr; } }
</style>
