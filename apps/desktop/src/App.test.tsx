import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import App from './App'
import { createSeedLibrary } from './domain/seed'
import { useLibraryStore } from './state/useLibraryStore'

describe('App', () => {
  beforeEach(() => {
    localStorage.clear()
    useLibraryStore.setState({ data: createSeedLibrary(), ready: false, saveStatus: 'idle', health: null, recoveryDrafts: {}, playback: { playing: false, context: 'global', queue: [] }, temporaryCompanionWorkIds: [] })
  })

  it('opens truth cards and persists the module switch without collecting answers', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '真心话' }))
    fireEvent.click(await screen.findByRole('button', { name: '翻开一张' }))
    expect(document.querySelector('.truth-question blockquote')?.textContent).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '设置' }))
    // The first settings visit loads its UI chunk; cold Windows workers may exceed the DOM default 1s.
    fireEvent.click(await screen.findByRole('button', { name: '界面与功能' }, { timeout: 3_000 }))
    fireEvent.click(screen.getByRole('button', { name: '功能与导航' }))
    fireEvent.click(await screen.findByRole('button', { name: '启用真心话' }))
    expect(screen.getByRole('button', { name: '启用真心话' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByRole('button', { name: '真心话' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '启用真心话' }))
    fireEvent.click(screen.getByRole('button', { name: '真心话' }))
    expect(await screen.findByRole('button', { name: '翻开一张' })).toBeInTheDocument()
    await act(async () => { useLibraryStore.getState().toggleModule('truth') })
    expect(useLibraryStore.getState().data.session.activeView).toBe('home')
    expect(document.querySelector('.truth-view')).not.toBeInTheDocument()
  })

  it('opens the quiet home workspace', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: /好|夜深了/ })).toHaveTextContent('欢迎回到一隅')
    expect(screen.getByRole('button', { name: /继续写作/ })).toBeInTheDocument()
  })

  it('keeps a usable single-column editor in focus mode', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: /继续写作/ }))
    fireEvent.click(await screen.findByRole('button', { name: '专注模式' }, { timeout: 5_000 }))
    await waitFor(() => expect(document.querySelector('.app-frame')).toHaveClass('focus-mode'))
    expect(document.querySelector('.writing-layout')).toHaveClass('focus-writing')
    expect(document.querySelector('.chapter-sidebar')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '退出专注' })).toBeInTheDocument()
  })

  it('renders themed desktop window controls', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: /欢迎回到一隅/ })
    expect(screen.getByRole('button', { name: '最小化' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '最大化或还原' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '关闭' })).toBeInTheDocument()
  })

  it('shows a styled background picker with image guidance', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '设置' }))
    expect(await screen.findByRole('button', { name: '壁纸 · 连续铺满' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '插画 · 完整摆放' })).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: '纸张保护' })).toBeInTheDocument()
  })

  it('opens the built-in help center without a mandatory checklist', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '帮助中心' }))
    expect(await screen.findByRole('heading', { name: '遇到问题时，从这里开始' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '十个验收场景' })).not.toBeInTheDocument()
  })

  it('organizes the long settings page into remembered tabs', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '设置' }))
    const appearance = await screen.findByRole('button', { name: /外观与写作/ })
    expect(appearance).toHaveAttribute('aria-current', 'page')
    fireEvent.click(screen.getByRole('button', { name: '数据与同步' }))
    expect(await screen.findByRole('heading', { name: '让一隅，随你同行' })).toBeInTheDocument()
    const dataCategory = screen.getByRole('button', { name: '数据管理' })
    fireEvent.click(dataCategory)
    expect(dataCategory).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByRole('heading', { name: '备份与完整恢复' })).toBeInTheDocument()
    expect(localStorage.getItem('yiyu.settings.activeTab')).toBe('data')
    fireEvent.click(screen.getByRole('button', { name: '界面与功能' }))
    expect(await screen.findByRole('heading', { name: '外观与主题' })).toBeInTheDocument()
  })

  it('keeps intelligent creation controls compact, grouped and explicit about provider checks', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '设置' }))
    fireEvent.click(await screen.findByRole('button', { name: '小鱼' }))
    expect(screen.getByRole('button', { name: '记忆与性格' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '语音与唤醒' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '模型服务' }))
    expect(screen.getByRole('heading', { name: '对话模型' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('对话服务'), { target: { value: 'openai' } })
    expect(screen.getByRole('button', { name: '测试连接' })).toBeVisible()
    expect(screen.getByRole('heading', { name: '公开搜索服务' })).toBeVisible()
    fireEvent.click(screen.getByText('图像生成服务', { selector: 'summary strong' }))
    expect(screen.getByRole('button', { name: '检查配置' })).toBeVisible()
    expect(screen.queryByText('HTTPS Endpoint')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '隐私与安全' }))
    fireEvent.click(screen.getByRole('button', { name: '应用权限' }))
    fireEvent.click(screen.getByText('按资料类别授权', { selector: 'summary' }))
    expect(screen.getByRole('button', { name: '允许伙伴读取资料概览' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('groups desktop identity, pet appearance and heart rate without altering permissions', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '设置' }))
    fireEvent.click(await screen.findByRole('button', { name: '小鱼' }))
    const name = screen.getByRole('textbox', { name: '伙伴名字' })
    fireEvent.change(name, { target: { value: '小月' } })
    fireEvent.blur(name)
    expect(useLibraryStore.getState().data.companion.name).toBe('小月')
    fireEvent.change(screen.getByRole('combobox', { name: '伙伴渲染模式' }), { target: { value: 'pixel-pet' } })
    expect(useLibraryStore.getState().data.companion.desktop.pixelPetStyle).toBe('pixel')
    expect(screen.getByText('WebM 与立绘素材').closest('details')).not.toHaveAttribute('open')
    expect(localStorage.getItem('yiyu.settings.activeTab')).toBe('desktop')
    fireEvent.click(screen.getByRole('button', { name: '音乐与心率' }))
    expect(screen.getByRole('heading', { name: '实时心率' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '启用实时心率' })).toHaveAttribute('aria-pressed', 'false')
    expect(useLibraryStore.getState().data.companion.permissions.records).toBe(false)
    expect(localStorage.getItem('yiyu.settings.activeTab')).toBe('activity')
  })

  it('documents the static portrait and transparent WebM workflow in the help center', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '帮助中心' }))
    fireEvent.click(await screen.findByText('静态立绘与动态 WebM'))
    expect(screen.getByText(/960×1708/)).toBeInTheDocument()
    expect(screen.getByText(/十八个动作位置/)).toBeInTheDocument()
  })

  it('switches between chapters without entering the error boundary', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: /继续写作/ }))
    fireEvent.click(screen.getAllByRole('button', { name: '新建章节' }).at(-1)!)
    fireEvent.click(screen.getByText('写在开始之前', { selector: '.chapter-row strong' }))
    await waitFor(() => expect(document.querySelector('.editor-header h1')).toHaveTextContent('写在开始之前'))
    expect(document.querySelectorAll('.editor-pane')).toHaveLength(1)
    expect(screen.queryByRole('heading', { name: '界面暂时无法继续' })).not.toBeInTheDocument()
  })

  it('folds secondary editor tools and exposes chapter deletion from the active row', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: /继续写作/ }))
    const moreTools = await screen.findByRole('button', { name: '更多工具' })
    expect(moreTools).toHaveAttribute('aria-expanded', 'false')
    fireEvent.pointerDown(moreTools)
    expect(moreTools).toHaveAttribute('aria-expanded', 'true')

    const deleteChapter = screen.getByRole('button', { name: /删除章节：写在开始之前/ })
    fireEvent.click(deleteChapter)
    expect(screen.getByRole('dialog', { name: '将章节移入回收站？' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '移入回收站' }))
    await waitFor(() => expect(useLibraryStore.getState().data.chapters['chapter-welcome'].deletedAt).toBeTruthy())
  })

  it('opens the M7 music library and keeps companion access denied by default', async () => {
    render(<App />)
    expect(screen.queryByText(/声音会在页面间继续/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '音乐' })).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: '设置' }))
    fireEvent.click(await screen.findByRole('button', { name: '数据与同步' }))
    fireEvent.click(screen.getByRole('button', { name: '数据管理' }))
    fireEvent.click(screen.getByText('保留的资源', { selector: 'summary strong' }))
    fireEvent.click(await screen.findByRole('button', { name: '打开曲库' }))
    expect(await screen.findByRole('heading', { name: '让声音留在写作之间' })).toBeInTheDocument()
    expect(screen.getByText(/自动切歌默认关闭/)).toBeInTheDocument()
    expect(screen.getByText(/声音会在页面间继续/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '关闭音乐提示' }))
    expect(screen.queryByText(/声音会在页面间继续/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '创作空间' }))
    fireEvent.click(screen.getByRole('button', { name: '写作' }))
    fireEvent.click(screen.getByRole('button', { name: '打开伙伴侧栏' }))
    expect(screen.getAllByText(/不会主动读取内容/).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '关闭伙伴侧栏' })).toBeInTheDocument()
  })
})
