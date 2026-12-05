<script setup lang="ts">
import { computed, ref } from 'vue'
import { useWorkspace, workspace } from '../store'
import { meta, rowTime } from '../core/workspace'
import { scenarios } from '../domain/controls'
import { parseWorksheetJson } from '../domain/merge'
import { baselineWorksheet, demoSheetA, demoSheetB, demoConditions } from '../domain/merge-demo'
import { downloadJson } from '../core/exports'
import type { GroupSide, MergeBatch, WorksheetFile } from '../core/types'
import MergeRows from '../components/MergeRows.vue'
import MergeDisputes from '../components/MergeDisputes.vue'
import MergeSegments from '../components/MergeSegments.vue'
import ResultPanel from '../components/ResultPanel.vue'
import MetricsStrip from '../components/MetricsStrip.vue'
import SectionHead from '../components/SectionHead.vue'
import type { Metric } from '../core/types'

const app = useWorkspace()

const scenarioIndex = ref(0)
const conditions = ref({ ...scenarios[0].values })
const pendingA = ref<WorksheetFile>()
const pendingB = ref<WorksheetFile>()
const sourceNameA = ref('')
const sourceNameB = ref('')
const activeBatchId = ref('')
const error = ref('')
const notice = ref('')

const role = computed(() => app.state.role)
const canMerge = computed(() => role.value === 'operator')
const canAdjudicate = computed(() => role.value === 'reviewer')

const batch = computed<MergeBatch | undefined>(
  () => app.state.merges.find(item => item.id === activeBatchId.value) ?? app.state.merges[0],
)
const latestRun = computed(() => app.state.runs.find(run => run.id === batch.value?.lastRunId))
const openDisputes = computed(() => batch.value?.disputes.filter(dispute => dispute.status === 'open').length ?? 0)

const batchMetrics = computed<Metric[]>(() => {
  const current = batch.value
  if (!current) return []
  return [
    { label: '当前台账累计过水', value: current.totalVolumeL.toFixed(1) + ' L', detail: '争议点断开后仅累计有效相邻段' },
    { label: '体积误差带', value: current.lowVolumeL.toFixed(1) + '–' + current.highVolumeL.toFixed(1) + ' L', detail: '按原采样条件的 ±读尺误差传播' },
    { label: '有效积分段', value: current.countedSegments + ' 段', detail: '争议暂停 ' + current.heldSegments + ' 段，不跨点计算' },
    { label: '待裁定争议', value: openDisputes.value + ' 笔', detail: '双边同改且水位不一致，两个数均保留' },
  ]
})

function chooseScenario(event: Event) {
  const index = Number((event.target as HTMLSelectElement).value)
  scenarioIndex.value = index
  conditions.value = { ...scenarios[index].values }
}

function onFile(side: GroupSide, event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  void file.text().then(text => {
    const outcome = parseWorksheetJson(text, side)
    if (!outcome.ok) {
      error.value = outcome.error
      return
    }
    if (side === 'A') {
      pendingA.value = outcome.sheet
      sourceNameA.value = file.name
    } else {
      pendingB.value = outcome.sheet
      sourceNameB.value = file.name
    }
    error.value = ''
    notice.value = ''
  }).catch(() => {
    error.value = '读取文件失败，请重试。'
  })
}

function loadDemoPair() {
  pendingA.value = demoSheetA()
  pendingB.value = demoSheetB()
  sourceNameA.value = '内置演练·甲组离线回传底稿.json'
  sourceNameB.value = '内置演练·乙组离线回传底稿.json'
  scenarioIndex.value = 0
  conditions.value = { ...demoConditions }
  error.value = ''
  submitMerge()
}

function submitMerge() {
  if (!pendingA.value || !pendingB.value) {
    error.value = '请先分别载入甲、乙两组离线改完的底稿 JSON，或点击「载入内置演练」。'
    return
  }
  const result = workspace.mergeSheets(pendingA.value, pendingB.value, { ...conditions.value })
  if (result.error) {
    error.value = result.error
    return
  }
  error.value = ''
  if (result.batch) {
    activeBatchId.value = result.batch.id
    notice.value = result.retried
      ? '已用相同旧底稿重试合并：复用原批次与既有裁定，未重复计量，已裁定读数未重新挂起。'
      : '合并完成：仅一组改过的读数已沿用改值；双边异值的水位已列为争议，等待复核员选定。'
  }
}

function retryWithOldDrafts() {
  const current = batch.value
  if (!current) return
  const result = workspace.mergeSheets(current.sheetA, current.sheetB, { ...current.conditions })
  if (result.error) {
    error.value = result.error
    return
  }
  error.value = ''
  if (result.batch) {
    activeBatchId.value = result.batch.id
    notice.value = '已拿旧底稿重试合并：内容指纹相同，沿用全部已裁定读数，不重复计量。'
  }
}

function decide(disputeId: string, choice: GroupSide) {
  const current = batch.value
  if (!current) return
  const message = workspace.adjudicateMerge(current.id, disputeId, choice)
  if (message) {
    error.value = message
    return
  }
  error.value = ''
  notice.value = '复核员已选定水位：合并对照与积分台账已按原采样条件重算；请点击「按裁定水位补算演算」生成新快照后送讲师交接。'
}

function runMerge() {
  const current = batch.value
  if (!current) return
  const message = workspace.runMerge(current.id)
  if (message) {
    error.value = message
    return
  }
  error.value = ''
  notice.value = current.status === 'resolved'
    ? '已按选定水位与原采样条件补算两侧，生成新的演算快照；旧交接单仍保留原数。'
    : '已按当前有效段生成演算快照（争议点断开、不计相邻段），可前往讲师交接签发。'
}

function exportCommonDraft() {
  const sheet = baselineWorksheet(app.state.items, { ...conditions.value })
  downloadJson(meta.slug + '-共同读尺底稿-两组各一份.json', sheet)
}

function exportBatch() {
  const current = batch.value
  if (!current) return
  downloadJson(meta.slug + '-merge-' + current.id.slice(0, 8) + '.json', current)
}

function chooseBatch(id: string) {
  activeBatchId.value = id
  error.value = ''
  notice.value = ''
}
</script>

<template>
  <main class="merge-page">
    <SectionHead title="双组底稿合并"
      hint="两组各带走一份相同的读尺底稿，离线改完回工作台合并：单边改值沿用；双边同改且水位对不上，两个数都留复核员选；争议点两侧暂停积分、不跨点算水量，其余有效段照常交讲师。">
      <AppButton secondary data-testid="export-common-draft" @click="exportCommonDraft">导出共同底稿 JSON</AppButton>
    </SectionHead>

    <section class="panel merge-intake" data-testid="merge-intake">
      <ol class="merge-flow">
        <li><strong>带走底稿</strong>：导出同一份共同读尺底稿，甲、乙两组各持一份离线修改。</li>
        <li><strong>回传合并</strong>：分别载入两组改后的 JSON；仅一组改过的读数直接沿用改值。</li>
        <li><strong>复核裁定</strong>：同一笔两边都改且水位不一致时，复核员在两个候选数中选定一个。</li>
        <li><strong>补算交接</strong>：选定后按原采样条件补算；已签交接单保留原数，旧底稿重试不重复计量。</li>
      </ol>
      <div class="merge-sides">
        <div class="merge-side-card" data-side="A" data-testid="side-A">
          <h2>甲组回传底稿</h2>
          <label class="file-pick">
            <input type="file" accept="application/json,.json" data-testid="file-A" @change="onFile('A', $event)" />
            <span>选择甲组离线改完的底稿 JSON</span>
          </label>
          <p class="source-name" :data-loaded="Boolean(pendingA)">{{ sourceNameA || '尚未载入甲组文件' }}</p>
        </div>
        <div class="merge-plus" aria-hidden="true">＋</div>
        <div class="merge-side-card" data-side="B" data-testid="side-B">
          <h2>乙组回传底稿</h2>
          <label class="file-pick">
            <input type="file" accept="application/json,.json" data-testid="file-B" @change="onFile('B', $event)" />
            <span>选择乙组离线改完的底稿 JSON</span>
          </label>
          <p class="source-name" :data-loaded="Boolean(pendingB)">{{ sourceNameB || '尚未载入乙组文件' }}</p>
        </div>
      </div>
      <div class="actions action-row merge-controls">
        <AppButton primary data-testid="merge-submit" :disabled="!canMerge || !pendingA || !pendingB" @click="submitMerge">执行合并</AppButton>
        <AppButton secondary data-testid="demo-pair" @click="loadDemoPair">载入内置演练（甲/乙回传）</AppButton>
        <label class="field scenario-field"><span>原采样 / 演算条件</span>
          <select :value="scenarioIndex" data-testid="merge-conditions" @change="chooseScenario">
            <option v-for="(scenario, index) in scenarios" :key="scenario.name" :value="index">{{ scenario.name }}</option>
          </select>
        </label>
      </div>
      <p v-if="!canMerge" class="feedback">执行合并需要录入员身份；当前为{{ role === 'reviewer' ? '复核员' : '访客' }}，可查看合并结果与裁定入口（裁定需复核员）。</p>
      <p v-if="error" class="feedback" role="alert" data-testid="merge-error">{{ error }}</p>
      <p v-if="notice" class="merge-notice" role="status" data-testid="merge-notice">{{ notice }}</p>
    </section>

    <template v-if="batch">
      <section class="panel merge-summary" data-testid="merge-summary">
        <div class="actions">
          <h2>合并批次</h2>
          <StatusPill :tone="batch.status === 'open' ? 'warn' : 'good'" data-testid="batch-status">
            {{ batch.status === 'open' ? openDisputes + ' 笔争议待复核员选' : '全部裁定 / 合并定稿' }}
          </StatusPill>
        </div>
        <p class="batch-meta">
          底稿批次 {{ batch.sheetId }} · 建立于 {{ rowTime(batch.createdAt) }} · 第 {{ batch.mergeCount }} 次合并/重试 ·
          内容指纹 {{ batch.fingerprint.slice(0, 10) }} · {{ batch.labelA }} × {{ batch.labelB }}
        </p>
        <MetricsStrip :metrics="batchMetrics" />
        <div class="actions action-row">
          <AppButton secondary data-testid="merge-retry" :disabled="!canMerge" @click="retryWithOldDrafts">拿旧底稿重试合并</AppButton>
          <AppButton primary data-testid="merge-run" @click="runMerge">
            {{ batch.status === 'resolved' ? '按裁定水位补算演算' : '生成有效段演算（争议段不计）' }}
          </AppButton>
          <RouterLink class="app-link" to="/handoff" data-testid="merge-to-handoff">前往讲师交接签发 →</RouterLink>
          <AppButton secondary data-testid="export-batch" @click="exportBatch">导出合并批次 JSON</AppButton>
        </div>
        <p class="rule-note">
          合并动作本身不产生水量计量；演算快照每次独立保存输入、参数与结果。已签发的交接单始终引用签发时的快照，
          选定水位后的补算会生成新快照，<strong>已签交接单保留原数</strong>。
        </p>
        <p v-if="batch.status === 'resolved' && latestRun?.mergePhase === 'partial'" class="feedback" data-testid="recompute-hint">
          争议虽已裁定，但最新演算仍是裁定前的有效段快照；请点击「按裁定水位补算演算」。
        </p>
      </section>

      <MergeDisputes :batch="batch" :can-adjudicate="canAdjudicate" @decide="decide" />
      <MergeRows :batch="batch" />
      <MergeSegments :batch="batch" />

      <ResultPanel v-if="latestRun" :result="latestRun.result" />
      <section v-else class="panel" data-testid="merge-no-run">
        <h2>演算快照</h2>
        <p>台账已按合并规则算好分段水量；点击「生成有效段演算」会把当前台账（含参数与输入）存为可复核、可签发的演算快照。</p>
      </section>

      <section class="panel" aria-labelledby="batch-history-heading">
        <h2 id="batch-history-heading">合并批次历史</h2>
        <div class="run-list">
          <button v-for="item in app.state.merges" :key="item.id" type="button" class="run-choice"
            :aria-pressed="batch.id === item.id" :data-testid="'batch-choice-' + item.id.slice(0, 8)"
            @click="chooseBatch(item.id)">
            <strong>{{ item.sheetId }} · {{ item.status === 'open' ? item.disputes.filter(d => d.status === 'open').length + ' 笔待裁定' : '已定稿' }}</strong>
            <small>{{ rowTime(item.createdAt) }} · {{ item.rows.length }} 笔 · {{ item.countedSegments }} 段计入 · 重试 {{ Math.max(0, item.mergeCount - 1) }} 次</small>
          </button>
        </div>
      </section>
    </template>

    <section v-else class="panel empty" data-testid="merge-empty">
      还没有合并批次。请载入两组回传的底稿 JSON，或点击「载入内置演练（甲/乙回传）」走完整套规则。
    </section>
  </main>
</template>
