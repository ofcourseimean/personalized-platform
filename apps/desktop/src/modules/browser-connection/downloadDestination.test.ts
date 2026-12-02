import { expect, it } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import type { ComputerGrant } from '../../domain/models'
import { requestedAttachmentDestination } from './downloadDestination'

const root = 'D:\\Docs'
const folder = root + '\\Tutor'
const grant = (capability: ComputerGrant['capability'], target: string, mode: ComputerGrant['mode'] = 'allow', alias?: string): ComputerGrant => ({
  id: capability + target, capability, targetKind: 'directory', target, mode, alias, createdAt: '2026-12-02',
})

it('reuses a read alias only when a writable directory grant covers its target', () => {
  const computer = { ...createSeedLibrary().companion.computer, enabled: true, grants: [grant('file_read', folder, 'allow', '家教资料')] }
  const goal = '查找最新讲义，下载到「家教资料」，然后打开它'
  expect(requestedAttachmentDestination(goal, computer)).toHaveProperty('clarification')
  computer.grants.push(grant('file_write', root))
  expect(requestedAttachmentDestination(goal, computer)).toEqual({ directory: folder, openFile: true, openFolder: false })
  computer.grants.push(grant('file_write', folder, 'deny'))
  expect(requestedAttachmentDestination(goal, computer)).toHaveProperty('clarification')
})

it('clarifies conflicting aliases and separates a requested folder open', () => {
  const computer = { ...createSeedLibrary().companion.computer, enabled: true, grants: [grant('file_write', folder, 'allow', '资料')] }
  expect(requestedAttachmentDestination(`下载讲义到${folder}，再打开文件夹`, computer)).toEqual({ directory: folder, openFile: false, openFolder: true })
  computer.grants.push(grant('file_write', 'E:\\Other', 'allow', '资料'))
  expect(requestedAttachmentDestination('下载到资料文件夹', computer)).toMatchObject({ clarification: expect.stringContaining('多个') })
  expect(requestedAttachmentDestination('下载讲义到本地', computer)).toBeUndefined()
})
