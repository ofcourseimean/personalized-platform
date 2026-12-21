import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react'
import { createSeedLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { VisionSettings } from './VisionSettings'
import { defaultConfig,endpoints,loadVision,saveVision,validConfig } from './config'
const {invoke}=vi.hoisted(()=>({invoke:vi.fn()}))
vi.mock('@tauri-apps/api/core',()=>({invoke}))
vi.mock('../../../infrastructure/companionProvider',()=>({hasCompanionKey:async()=>true}))
beforeEach(()=>{
  vi.stubGlobal('__TAURI_INTERNALS__',{})
  const data=createSeedLibrary()
  data.companion.provider.providerId='deepseek'
  data.settings.trust.externalAiProcessing=true
  data.companion.permissions.internet=true
  useLibraryStore.setState({data})
  invoke.mockImplementation(async(name)=>name==='managed_browser_vision_probe'?{matched:true}:false)
})
afterEach(()=>{cleanup();vi.resetAllMocks();vi.unstubAllGlobals();localStorage.clear()})
const select=(label:string,value:string)=>fireEvent.change(screen.getByLabelText(new RegExp(label)),{target:{value}})
it('switches accounts without copying the conversation key and tests only a synthetic target on confirmation',async()=>{
  render(<VisionSettings/>)
  fireEvent.click(screen.getByText('视觉辅助与执行经验'))
  select('网页视觉辅助','model')
  fireEvent.click(screen.getByLabelText(/使用当前 DeepSeek/))
  await waitFor(()=>expect(screen.queryByLabelText('独立视觉密钥')).toBeNull())
  fireEvent.click(screen.getByText('保存设置'))
  fireEvent.click(screen.getByText('测试识图'))
  expect(invoke.mock.calls.some(([cmd])=>cmd==='managed_browser_vision_probe')).toBe(false)
  fireEvent.click(screen.getByText('发送测试图'))
  expect(await screen.findByText(/测试通过/)).toBeTruthy()
  expect(invoke).toHaveBeenCalledWith('managed_browser_vision_probe',{endpoint:endpoints.DeepSeek,model:'deepseek-flash',confirmed:true,reuseCompanionKey:true})
  fireEvent.click(screen.getByText('保存设置'))
  expect(loadVision().reuseCompanionKey).toBe(true)
  select('视觉服务','OpenAI')
  expect((screen.getByLabelText('独立视觉密钥') as HTMLInputElement).value).toBe('')
  expect(screen.queryByLabelText(/使用当前 DeepSeek/)).toBeNull()
  expect(screen.getByLabelText(/使用当前 OpenAI/)).toBeDisabled()
  expect(validConfig({...defaultConfig,endpoint:endpoints.OpenAI,reuseCompanionKey:true})).toBe(true)
  expect(validConfig({...defaultConfig,endpoint:endpoints.OpenRouter,reuseCompanionKey:true})).toBe(false)
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('managed_browser_vision_key',{endpoint:endpoints.OpenAI,action:'has'}))
})

it.each(['off','local'])('can switch to %s despite an invalid hidden draft',mode=>{
  saveVision({...defaultConfig,mode:'model'})
  render(<VisionSettings/>)
  fireEvent.change(screen.getByLabelText('模型 ID'),{target:{value:'invalid id'}})
  fireEvent.change(screen.getByLabelText('网页视觉辅助'),{target:{value:mode}})
  expect(screen.queryByLabelText('模型 ID')).toBeNull()
  fireEvent.click(screen.getByText('保存设置'))
  expect(loadVision()).toMatchObject({mode,model:defaultConfig.model})
})
