import { beforeEach,afterEach,it,expect,vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { findAuthorizedFiles } from '../../device-link/authorizedFiles'
import { clearTransferTurn } from './transferChoices'
import { prepareTransferTurn } from './transferTurn'

const {invoke,active}=vi.hoisted(()=>({invoke:vi.fn(),active:vi.fn()}))
vi.mock('@tauri-apps/api/core',()=>({invoke}))
vi.mock('../../device-link/runtime',()=>({getActiveDeviceLink:active}))
const phone={name:'测试手机',id:'android',identity:{platform:'android',publicKey:'test'}}
const client={tick:vi.fn(),getSnapshot:()=>({online:true,peers:[phone]}),offer:vi.fn(),files:{transfer:vi.fn()},row:vi.fn()}
const root='D:\\家教'
const entries=['数学-3.txt','数学-3练习.txt'].map(name=>({path:root+'\\'+name,name,size:3,isDirectory:false}))
const permission=vi.fn()
const start=()=>prepareTransferTurn('发送','lane',{requestPermission:permission},{folder:'家教',query:'数学-3',device:'手机'})!()
const pick=()=>prepareTransferTurn('第一个','lane',{requestPermission:permission})!()
beforeEach(()=>{
  vi.resetAllMocks()
  const data=createSeedLibrary()
  data.companion.computer.enabled=true
  data.companion.computer.profile='standard'
  data.companion.computer.grants=[]
  useLibraryStore.setState({data})
  active.mockReturnValue(client)
  client.offer.mockResolvedValue('offer')
  client.row.mockResolvedValue({transfer:'verified'})
  permission.mockResolvedValue(true)
  invoke.mockImplementation((cmd,args)=>{
    if(cmd==='choose_transfer_directory')return root
    if(cmd==='computer_execute'){
      expect(args.confirmed).toBe(false)
      expect(args.policy.grants[0]).toMatchObject({target:root,mode:'allow',capability:'file_read'})
      return {entries,complete:true}
    }
    if(cmd==='device_link_read_file_chunk'){
      expect(args.policy.grants[0].target).toBe(root)
      return {size:3,dataB64:'YWJj'}
    }
    throw Error('unexpected command')
  })
})
afterEach(()=>clearTransferTurn())
it('keeps picker access for the chosen candidate only and verifies the receipt',async()=>{
  expect(await start()).toContain('哪份')
  expect(await pick()).toContain('已接收并校验')
  expect(invoke.mock.calls.map(c=>c[0])).toEqual(['choose_transfer_directory','computer_execute','computer_execute','device_link_read_file_chunk'])
  expect(permission.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder[3])
  expect(useLibraryStore.getState().data.companion.computer.grants).toEqual([])
  expect(client.offer).toHaveBeenCalledOnce()
  await start()
  expect(invoke.mock.calls.filter(c=>c[0]==='choose_transfer_directory')).toHaveLength(2)
})
it('never opens a picker for a remote query or reads a file after cancellation',async()=>{
  await expect(findAuthorizedFiles('数学-3',()=>{})).rejects.toThrow('尚未配置')
  expect(invoke).not.toHaveBeenCalled()
  invoke.mockResolvedValueOnce(null)
  expect(await start()).toContain('取消选择')
  expect(invoke).toHaveBeenCalledOnce()
  expect(permission).not.toHaveBeenCalled()
  expect(client.offer).not.toHaveBeenCalled()
})
it('honors existing deny rules after temporary scope and checks revocation on selection',async()=>{
  const computer=useLibraryStore.getState().data.companion.computer
  computer.grants.push({mode:'deny',capability:'file_read',targetKind:'directory',target:root+'\\private',createdAt:'',id:'deny'})
  await start()
  expect(invoke.mock.calls[1][1].policy.grants.map((g:{mode:string})=>g.mode)).toEqual(['allow','deny'])
  computer.enabled=false
  expect(await pick()).toContain('失效')
  expect(permission).not.toHaveBeenCalled()
  expect(client.offer).not.toHaveBeenCalled()
})

it('searches fixed disks without a picker and still confirms an outgoing local send before reading',async()=>{
  const computer=useLibraryStore.getState().data.companion.computer
  computer.profile='trusted_workstation'
  const file={...entries[0],modified:'101'}
  invoke.mockImplementation(cmd=>cmd==='search_fixed_files'?{complete:true,entries:[file]}:{size:3,dataB64:'YWJj'})
  permission.mockResolvedValueOnce(false)
  expect(await start()).toContain('未确认发送')
  expect(invoke.mock.calls.map(c=>c[0])).toEqual(['search_fixed_files'])
  expect(client.offer).not.toHaveBeenCalled()
  expect(await start()).toContain('已接收并校验')
  expect(invoke.mock.calls.map(c=>c[0])).toEqual(['search_fixed_files','search_fixed_files','device_link_read_file_chunk'])
  expect(invoke.mock.calls[2][1].selection).toEqual({path:file.path,size:3,modified:'101'})
  expect(computer.grants).toEqual([])
})
