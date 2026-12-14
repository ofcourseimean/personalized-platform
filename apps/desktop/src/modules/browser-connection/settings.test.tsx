import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserConnectionSection } from './BrowserConnectionSection'
import { OperationMemoryPanel } from '../operation-memory/OperationMemoryPanel'
import { openOperationMemory } from '../operation-memory/events'
import { createSeedLibrary } from '../../domain/seed'
import { useLibraryStore } from '../../state/useLibraryStore'
const native=vi.hoisted(()=>vi.fn())
const configure=vi.hoisted(()=>vi.fn())
vi.mock('./native',()=>({browserNative:native,configureBrowser:configure}))
vi.mock('../../infrastructure/libraryRepository',()=>({libraryRepository:{save:vi.fn(async()=>{})}}))
beforeEach(()=>{native.mockReset();configure.mockReset();useLibraryStore.setState({data:createSeedLibrary(),saveStatus:'idle'})})
afterEach(()=>vi.unstubAllGlobals())
describe('explicit connection and learning UI',()=>{
  it('keeps login consent off for old sites and removes it when the site is revoked',()=>{
    const data=useLibraryStore.getState().data;data.companion.browser={enabled:true,sites:['https://mail.example.com']}
    render(<BrowserConnectionSection/>)
    fireEvent.click(screen.getByText('网站选项'))
    const checkbox=screen.getByRole('checkbox',{name:'允许 mail.example.com 用已填凭据登录'})
    expect(checkbox).not.toBeChecked();fireEvent.click(checkbox)
    expect(useLibraryStore.getState().data.companion.browser?.cachedLoginSites).toEqual(['https://mail.example.com']);expect(native).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button',{name:'撤销 https://mail.example.com'}))
    expect(useLibraryStore.getState().data.companion.browser?.cachedLoginSites).toBeUndefined()
  })
  it('configures a generic site role/name and independent read-navigation permission in one place',()=>{
    const data=useLibraryStore.getState().data;data.companion.browser={enabled:true,sites:['https://portal.example.com']}
    render(<BrowserConnectionSection/>)
    fireEvent.click(screen.getByText('网站选项'))
    fireEvent.change(screen.getByRole('combobox',{name:'portal.example.com 网站用途'}),{target:{value:'portal'}})
    const label=screen.getByRole('textbox',{name:'portal.example.com 网站称呼'});fireEvent.change(label,{target:{value:'学校门户'}});fireEvent.blur(label)
    expect(useLibraryStore.getState().data.companion.browser?.profiles?.[0]).toMatchObject({role:'portal',label:'学校门户'})
    const checkbox=screen.getByRole('checkbox',{name:'允许 portal.example.com 页面导航与检索'});expect(checkbox).not.toBeChecked();fireEvent.click(checkbox)
    expect(useLibraryStore.getState().data.companion.browser?.interactionSites).toEqual(['https://portal.example.com'])
    expect(useLibraryStore.getState().data.companion.browser?.cachedLoginSites).toBeUndefined();expect(native).not.toHaveBeenCalled()
  })
  it('allows learning to be turned off and automatic notice goes straight to the library, not a form',()=>{
    render(<OperationMemoryPanel/>);act(()=>window.dispatchEvent(new CustomEvent('yiyu:operation-training',{detail:{learnedTitle:'查看待办'}})))
    fireEvent.click(screen.getByRole('button',{name:'查看方法'}));expect(screen.queryByText('核对并保存方法')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox',{name:'成功操作后自动学习'}));expect(useLibraryStore.getState().data.companion.operationLearning?.enabled).toBe(false)
    act(()=>openOperationMemory({mode:'library'}));expect(screen.getByRole('button',{name:'手动补充'})).toBeInTheDocument()
  })
  it('keeps learned default bindings cancellable even for a custom general website',()=>{
    const data=useLibraryStore.getState().data;data.companion.browser={enabled:true,sites:['https://custom.example.com'],profiles:[{origin:'https://custom.example.com',role:'general'}],preferredSites:{mail:'https://custom.example.com'}}
    render(<BrowserConnectionSection/>);fireEvent.click(screen.getByText('网站选项'))
    const checkbox=screen.getByRole('checkbox',{name:'custom.example.com 默认查询网站'});expect(checkbox).toBeChecked();fireEvent.click(checkbox)
    expect(useLibraryStore.getState().data.companion.browser?.preferredSites).toBeUndefined()
    expect(useLibraryStore.getState().data.companion.browser?.sites).toEqual(['https://custom.example.com'])
  })
})
