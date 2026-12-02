import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ConversationHistory } from './ConversationHistory'

afterEach(() => vi.unstubAllGlobals())

it('follows streaming only at the bottom, preserving the reader position otherwise', () => {
  const messages = [{ id: 'one', role: 'companion' as const, content: '全文保持完整', createdAt: '' }]
  const { container, rerender } = render(<ConversationHistory messages={messages} stream="" note="" />)
  const viewport = container.querySelector('.desktop-chat-messages') as HTMLDivElement
  Object.defineProperties(viewport, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { value: 100 } })
  rerender(<ConversationHistory messages={messages} stream="正在生成" note="" />)
  expect(viewport.scrollTop).toBe(1000)
  viewport.scrollTop = 40; fireEvent.scroll(viewport)
  rerender(<ConversationHistory messages={messages} stream="正在生成更多内容" note="" />)
  expect(viewport.scrollTop).toBe(40)
  fireEvent.click(screen.getByRole('button', { name: /回到最新回复/ }))
  expect(viewport.scrollTop).toBe(1000)
  expect(screen.getByText('全文保持完整')).toBeInTheDocument()
})

it('copies the original text and line breaks of either completed message', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const request = '第一行\n\n第二行'
  const answer = '打开[原页](https://example.test)\n\n```sh\nprintf test\n```'
  const { container } = render(<ConversationHistory messages={[
    { id: 'request', role: 'user', content: request, createdAt: '' },
    { id: 'answer', role: 'companion', content: answer, createdAt: '' },
  ]} stream="正在生成" note="语音状态" />)

  const buttons = screen.getAllByRole('button', { name: '复制消息' })
  expect(buttons).toHaveLength(2)
  expect(container.querySelector('.streaming .chat-message-copy')).toBeNull()
  fireEvent.click(buttons[0])
  expect(await screen.findByText('已复制')).toBeInTheDocument()
  fireEvent.click(buttons[1])
  expect(writeText.mock.calls).toEqual([[request], [answer]])
  expect(await within(buttons[1].parentElement!).findByText('已复制')).toBeInTheDocument()
})

it('keeps the selected text and reports failure when a WebView refuses clipboard writes', async () => {
  const writeText = vi.fn().mockRejectedValue(new Error('clipboard denied'))
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const originalCommand = Object.getOwnPropertyDescriptor(document, 'execCommand')
  const execCommand = vi.fn((command: string) => {
    expect(command).toBe('copy')
    expect(document.querySelector('textarea.chat-clipboard-field')).toHaveValue('仍可手动复制')
    return false
  })
  Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
  const selection = window.getSelection()!
  try {
    render(<ConversationHistory messages={[{ id: 'one', role: 'companion', content: '仍可手动复制', createdAt: '' }]} stream="" note="" />)
    const button = screen.getByRole('button', { name: '复制消息' })
    button.focus()
    const range = document.createRange()
    range.selectNodeContents(screen.getByText('仍可手动复制'))
    selection.removeAllRanges()
    selection.addRange(range)
    expect(selection.toString()).toBe('仍可手动复制')
    fireEvent.click(button)
    expect(await screen.findByText(/复制失败/)).toBeInTheDocument()
    expect(execCommand).toHaveBeenCalledOnce()
    expect(document.querySelector('textarea.chat-clipboard-field')).toBeNull()
    expect(selection.toString()).toBe('仍可手动复制')
    expect(button).toHaveFocus()
  } finally {
    selection.removeAllRanges()
    if (originalCommand) Object.defineProperty(document, 'execCommand', originalCommand)
    else Reflect.deleteProperty(document, 'execCommand')
  }
})
