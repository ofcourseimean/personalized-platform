import { useRef, useState } from 'react'
import type { DeviceLinkClient, DeviceLinkRow } from '@yiyu/sync'
import { invalidSelection, respondWithFile } from './requestedFile'

type Props = {
  client:DeviceLinkClient
  row:DeviceLinkRow
  android:boolean
  peerName:string
  disabled:boolean
  run:(operation:()=>Promise<unknown>)=>void
}
export function RequestedFileActions({client,row,android,peerName,disabled,run}:Props){
  const [file,setFile]=useState<File>()
  const single=useRef<HTMLInputElement>(null)
  const folder=useRef<HTMLInputElement>(null)
  const issue=file && invalidSelection(file)
  function choose(input:HTMLInputElement|null){
    setFile(undefined)
    input?.click()
  }
  function select(input:HTMLInputElement){
    setFile(input.files?.[0])
    input.value=''
  }
  return <>
    <div className="device-link-entry-actions">
      <input type="file" hidden ref={single} accept={android?'application/x-yiyu-single-document':undefined} onChange={e=>select(e.currentTarget)}/>
      <button type="button" disabled={disabled} onClick={()=>choose(single.current)}>选择文件</button>
      {android && <>
        <input type="file" hidden ref={folder} accept="application/x-yiyu-latest-document" onChange={e=>select(e.currentTarget)}/>
        <button type="button" disabled={disabled} onClick={()=>choose(folder.current)}>选目录取最新一份</button>
      </>}
      <button type="button" disabled={disabled} onClick={()=>run(()=>respondWithFile(client,row))}>拒绝</button>
    </div>
    {android && !file && <small>仅比较所选目录中有修改时间、大小已知且下载完成的文件。系统不允许选取整个下载目录时，请直接选择文件。</small>}
    {file && <p>{file.name} · {Math.ceil(file.size/1024)} KiB</p>}
    {issue && <p role="alert">{issue}</p>}
    {file && !issue && <div className="device-link-entry-actions">
      <button type="button" disabled={disabled} onClick={()=>run(()=>respondWithFile(client,row,file))}>确认发给「{peerName}」</button>
    </div>}
  </>
}
