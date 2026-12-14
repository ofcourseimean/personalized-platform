import { useState } from 'react'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { browserConnectionEnabled } from '../authority'
import { librarySeatOrigin } from '../librarySeats'
import { browserNative } from '../native'
import { libraryLoginReply } from '../workflows/libraryLoginReply'
import { configureManagedBrowser } from './native'

type Result={state:string;reason?:string}
type Props={busy:boolean;run:(action:()=>Promise<void>)=>Promise<void>}

export function LibraryLoginCheck({busy,run}:Props) {
  const [notice,setNotice]=useState('')
  async function check(){
    const guard=()=>{
      const browser=useLibraryStore.getState().data.companion.browser
      if(!browserConnectionEnabled()||!browser?.identitySites?.includes(librarySeatOrigin))
        throw Error('请检查联网、已填凭据和统一认证授权。')
    }
    guard()
    const {epoch,mode}=await configureManagedBrowser()
    if(mode!=='background')throw Error('请先结束当前登录或操作示范。')
    const request=async(kind:'seatLoginCheck'|'seatLogin')=>{
      guard()
      const result=await browserNative<Result>('managed_browser_workflow',{request:{kind,venue:89},expectedEpoch:epoch})
      guard()
      return result
    }
    setNotice('正在检查文科图书馆的登录状态…')
    let result=await request('seatLoginCheck')
    if(result.state==='verified'){setNotice('当前会话已登录，已核对分馆和日期。没有重新提交登录。');return}
    if(result.state==='login' && result.reason==='library_required'){
      setNotice('正在等待统一认证，登录后会重新检查分馆页面…')
      result=await request('seatLogin')
      if(result.state==='verify'||result.reason==='managed_pending'){
        const fresh=await request('seatLoginCheck')
        if(fresh.state==='verified'){setNotice('验证通过，已回到座位系统并核对分馆和日期。没有提交预约。');return}
        if(result.reason!=='managed_pending')result=fresh
      }
    }
    if(result.reason==='managed_unfilled'){setNotice('已进入统一认证页，专用浏览器未确认账号和密码都已填好，没有提交登录。请点本站“登录”在专用窗口完成。');return}
    if(result.reason==='managed_pending'){setNotice('登录结果尚未核实，没有重复提交。请点本站“登录”查看当前状态。');return}
    setNotice(libraryLoginReply(result.reason)??'暂未核实登录状态，请点本站“登录”查看。')
  }
  return <div>
    <div className="browser-actions">
      <button type="button" disabled={busy} onClick={()=>void run(async()=>{
        setNotice('')
        try{await check()}catch(error){setNotice('本次验证已停止，未提交预约。');throw error}
      })}>验证自动登录</button>
    </div>
    <p className="browser-note" role="status">{notice||'仅核对文科图书馆的登录状态。未登录时可用已填凭据尝试一次，不选座、不预约。'}</p>
  </div>
}
