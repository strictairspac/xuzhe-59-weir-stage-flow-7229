import type { Handoff, Snapshot } from './types'
import { meta } from './workspace'

/** 在浏览器端把任意 JSON 数据保存为文件（交接凭证、读尺底稿、合并批次通用）。 */
export function downloadJson(filename: string, data: unknown) {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2)
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }))
  const anchor = Object.assign(document.createElement('a'), {
    href: url,
    download: filename,
  })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function exportHandoff(run: Snapshot, handoff?: Handoff) {
  downloadJson(
    meta.slug + '-' + run.id.slice(0, 8) + '.json',
    { workspace: meta.title, run, handoff: handoff ?? null },
  )
}
