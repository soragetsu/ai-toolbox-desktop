import type { TaskFile } from '@toolbox/office'
import type { ChatDraft } from '../components/assistant/dispatch'

/** 首页两个动作的接线：点成员 = 新开空白对话；发送 = 新开对话并直接发出（与 ExpertHall 一致用 'group' 线程） */
export function homeActions(deps: {
  reset(): void
  go(page: 'chat'): void
  send(tid: 'group', text: string, mentions?: string[], files?: TaskFile[], workDir?: string): unknown
}) {
  return {
    onExperts: () => { deps.reset(); deps.go('chat') },
    onSend: (next: ChatDraft) => { deps.reset(); deps.go('chat'); void deps.send('group', next.text, [], next.files, next.workDir) },
  }
}

/** 首页提交：离线模式或空输入不发；Enter 与点击共用此路径 */
export function submitHomeTask(input: { text: string; files: TaskFile[]; workDir?: string; localMode: boolean }, onSend: (draft: ChatDraft) => void): boolean {
  const text = input.text.trim()
  if (input.localMode || !text) return false
  onSend({ text, files: input.files, workDir: input.workDir })
  return true
}
