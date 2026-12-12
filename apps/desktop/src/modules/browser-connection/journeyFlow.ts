import { BrowserQueryFlow } from './queryFlow'
import { browserTaskPrompt, type BrowserTaskGoal } from './taskGoal'
import { escapePageText } from './pageEvidence'
import type { BrowserJourneyStage } from './journeyPlan'

export type BrowserOutcome = 'verified' | 'partial' | 'uncertain' | 'needs_user'

export class BrowserJourneyFlow {
  private index = 0
  private readonly findings: { label: string; text: string; partial: boolean }[] = []
  private readonly stages: BrowserJourneyStage[]
  private readonly message: string

  constructor(stages: BrowserJourneyStage[], message: string) {
    this.stages = stages
    this.message = message
  }

  get current() { return this.stages[this.index] }
  get complete() { return this.index === this.stages.length }
  get anyVerified() { return this.findings.length > 0 }
  get partial() { return !this.complete || this.findings.some(finding => finding.partial) }

  private get task(): BrowserTaskGoal {
    const { objective, origin, interactionAllowed, explicitPage } = this.current
    return { objective, origins: [origin], candidates: [origin], interactionAllowed, explicitPage }
  }

  get flow() { return new BrowserQueryFlow(this.task, this.message) }

  get instruction() {
    return `${browserTaskPrompt(this.task)} 当前处理第 ${this.index + 1}/${this.stages.length} 个用户指定站点，仅核对这个站点的目标。核验后程序再打开下一站。`
  }

  advance(text: string, partial = false) {
    this.findings.push({ label: this.current.label, text, partial })
    this.index++
  }

  finish(reason?: string) {
    const parts = this.findings.map(({ label, text }) => `**${escapePageText(label)}**\n\n${text}`)
    if (!this.complete) {
      parts.push(`${escapePageText(this.current.label)}仍待核对。${reason ?? ''}`)
      const others = this.stages.slice(this.index + 1).map(stage => escapePageText(stage.label))
      if (others.length) parts.push(`${others.join('、')}尚未查看。`)
    }
    return parts.join('\n\n')
  }
}
