import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import { useLibraryStore } from '../../state/useLibraryStore'
import { SettingsView } from './SettingsView'

vi.mock('../../infrastructure/libraryRepository', () => ({ libraryRepository: { save: vi.fn(async () => {}) } }))

beforeEach(() => {
  localStorage.clear()
  const data = createSeedLibrary()
  data.companion.browser = { enabled: true, backend: 'managed', sites: [] }
  useLibraryStore.setState({ data })
})

it('finds website setup directly and remembers the chosen section', () => {
  const view = render(<SettingsView />)
  expect(within(screen.getByRole('navigation', { name: '设置分类' })).getAllByRole('button')).toHaveLength(5)
  fireEvent.change(screen.getByRole('textbox', { name: '查找设置' }), { target: { value: 'B 站创作者动态' } })
  fireEvent.click(screen.getByRole('button', { name: '浏览器' }))
  expect(screen.getByRole('heading', { name: '常用网站' })).toBeVisible()
  expect(screen.getByRole('button', { name: '添加 B 站' })).toBeVisible()
  view.unmount()
  render(<SettingsView />)
  expect(screen.getByRole('heading', { name: '浏览器' })).toBeVisible()
})

it('opens an old saved category and can switch between sync and backups', async () => {
  localStorage.setItem('yiyu.settings.activeTab', 'intelligence')
  render(<SettingsView />)
  expect(screen.getByRole('heading', { name: '模型服务' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '数据与同步' }))
  expect(screen.getByRole('heading', { name: '让一隅，随你同行' })).toBeVisible()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '数据管理' })) })
  expect(screen.getByRole('heading', { name: '备份与完整恢复' })).toBeVisible()
})

it('takes a keyboard search into a collapsed settings group', async () => {
  render(<SettingsView />)
  fireEvent.change(screen.getByRole('textbox', { name: '查找设置' }), { target: { value: '导出' } })
  await act(async () => { fireEvent.submit(screen.getByRole('search', { name: '设置内搜索' })) })
  const summary = screen.getByText('开放格式导入与导出', { selector: 'summary strong' }).closest('summary')
  expect(summary).toHaveFocus()
  expect(summary?.closest('details')).toHaveAttribute('open')
})

it('locates the self-check without starting it or requiring pairing', async () => {
  render(<SettingsView />)
  fireEvent.change(screen.getByRole('textbox', { name: '查找设置' }), { target: { value: '自检' } })
  fireEvent.submit(screen.getByRole('search', { name: '设置内搜索' }))
  const check = screen.getByRole('button', { name: '设备自检' })
  expect(check).toHaveFocus()
  expect(screen.queryByText(/尚未配对。/)).toBeNull()
  fireEvent.click(check)
  expect(await screen.findByText(/尚未配对。/)).toBeVisible()
})

it('resolves the old search entry to a single model panel and isolates credential drafts', async () => {
  localStorage.setItem('yiyu.settings.activeTab', 'search')
  render(<SettingsView />)
  const service = screen.getByLabelText('对话服务')
  fireEvent.change(service, { target: { value: 'openai' } })
  expect(screen.getByLabelText('搜索服务')).toHaveValue('model')
  expect(screen.getByText('视觉辅助与执行经验')).toBeInTheDocument()
  const key = screen.getByLabelText('OpenAI API Key')
  fireEvent.change(key, { target: { value: 'fixture' } })
  await act(async () => { fireEvent.change(service, { target: { value: 'deepseek' } }) })
  expect(screen.getByLabelText('DeepSeek API Key')).toHaveValue('')
  expect(screen.getByText(/复用 DeepSeek 密钥/)).toBeInTheDocument()
})

it('opens voice credentials from wake settings without starting a microphone', async () => {
  localStorage.setItem('yiyu.settings.activeTab', 'voice')
  render(<SettingsView />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '配置语音服务' })) })
  expect(screen.getByText('语音服务 · ElevenLabs').closest('details')).toHaveAttribute('open')
  expect(screen.getByLabelText('对话服务')).toBeInTheDocument()
})
