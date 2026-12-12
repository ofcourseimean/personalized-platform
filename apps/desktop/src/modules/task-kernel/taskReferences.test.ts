import { expect, it } from 'vitest'
import type { AgentTaskStep } from '../../domain/models'
import { createAgentTaskFromDraft } from '../companion/agent/taskPlan'
import { taskArtifactFromResult } from './taskArtifacts'
import { resolveTaskArguments } from './taskReferences'
import { restoreAgentTasks } from '../../domain/agentTaskState'

it('projects only an attested artifact of a completed step and refuses ambiguous artifacts', () => {
  const task = createAgentTaskFromDraft({ title: '截图', goal: '保存单张截图', steps: [
    { title: '保存', action: 'tool.call', toolName: 'screen.capture', arguments: { source: 'desktop' } },
    { title: '等待', action: 'wait' },
  ] }, new Date(), new Set(['screen.capture']))
  const source: AgentTaskStep = task.steps[0]
  const path = 'C:\\test\\screen.png'
  const artifact = taskArtifactFromResult(source, { path, outputVerified: true })!
  expect(artifact).toMatchObject({ path, stepId: source.id })
  task.artifacts.push(artifact)
  expect(() => resolveTaskArguments('{{steps.0.artifact.path}}', task, 1)).toThrow('已核验')
  source.status = 'completed'
  expect(resolveTaskArguments({ path: '{{steps.0.artifact.path}}' }, task, 1)).toEqual({ path })
  source.dispatchPending = true
  expect(() => resolveTaskArguments('{{steps.0.artifact.path}}', task, 1)).toThrow('已核验')
  source.dispatchPending = undefined
  task.artifacts.push({ ...artifact, id: 'another' })
  expect(() => resolveTaskArguments('{{steps.0.artifact.path}}', task, 1)).toThrow('唯一')
  expect(taskArtifactFromResult({ ...source, toolName: 'todo.list' }, { path })).not.toHaveProperty('stepId')
  expect(taskArtifactFromResult(source, { path })).not.toHaveProperty('stepId')
})

it('keeps legacy output paths visible without promoting them to verified references on restore', () => {
  const task = createAgentTaskFromDraft({ title: '之前的录像', goal: '检查已有资料', steps: [
    { title: '录制', action: 'screen.record_start' },
    { title: '结束', action: 'screen.record_stop' },
    { title: '等待', action: 'wait' },
  ] })
  task.steps[0].status = task.steps[1].status = 'completed'
  const path = 'C:\\old\\recording.mp4'
  task.artifacts = [{ id: 'legacy-recording', type: 'video', path, label: '录像', createdAt: task.createdAt }]
  const [restored] = restoreAgentTasks([task])
  expect(restored.artifacts).toEqual(task.artifacts)
  expect(() => resolveTaskArguments('{{steps.1.artifact.path}}', restored, 2)).toThrow('唯一')
})
