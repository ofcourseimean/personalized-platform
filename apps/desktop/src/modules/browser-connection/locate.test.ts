import { expect, it } from 'vitest'
import { locateControls } from './locate'
import { controlLabel } from './modelView'
import { BrowserExecution } from './execution'

const goal = '查一下高等数学的矩阵作业'
const controls = [
  { id: 'a', operation: 'navigate', name: '矩阵作业（其他课程）' },
  { id: 'b', operation: 'navigate', name: '高等数学 · 矩阵作业 / PRIVATE' },
  { id: 'c', operation: 'select', name: '筛选（私人项目、高等数学）' },
]
it('selects by multiple user-provided terms without exposing account-specific labels', () => {
  const result = locateControls(goal, controls, ['高等数学', '矩阵作业'])
  expect(result.candidates[0]).toMatchObject({ elementId: 'b', hits: [1, 2] })
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE|数学|私人|矩阵/)
  expect(locateControls(goal, controls, ['高等数学']).candidates[1].options).toEqual(['option:1'])
  for (const terms of [[], ['高'], ['PRIVATE'], ['数学', '数学'], ['密码']]) {
    expect(() => locateControls(goal, controls, terms)).toThrow()
  }
})
it('does not use invalidated observations or arbitrary page labels', () => {
  const execution = new BrowserExecution(undefined, goal)
  const ref = { origin: 'https://example.com', tabId: 5, observationId: 'old' }
  execution.accept({ ...ref, kind: 'observe' }, { verified: true, origin: ref.origin, fetchedAtEpochMs: Date.now(), untrusted: true, privateBrowser: true, data: { ...ref, controls, text: 'test' } })
  expect(execution.locate({ ...ref, terms: ['矩阵作业'] }).candidates).toHaveLength(2)
  execution.accept({ ...ref, kind: 'observe' }, { verified: true, origin: ref.origin, fetchedAtEpochMs: Date.now(), untrusted: true, privateBrowser: true, data: { ...ref, observationId: 'new', controls, text: 'test' } })
  expect(() => execution.locate({ ...ref, terms: ['矩阵作业'] })).toThrow()
  expect(controlLabel('向上滚动一屏（区域 3）', 0)).toBe('向上滚动一屏（区域 3）')
  expect(controlLabel('返回上一页', 1)).toBe('返回上一页')
  expect(controlLabel('向上滚动一屏（区域 PRIVATE）', 2)).not.toContain('PRIVATE')
})
