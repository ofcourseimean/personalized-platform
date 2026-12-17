import { FILE_LIMIT, type DeviceLinkClient, type DeviceLinkRow } from '@yiyu/sync'

export function awaitingFile(row:DeviceLinkRow,me:string){
  return row.route.to===me && row.payload.type==='task' && row.payload.action==='request_file'
    && row.route.expires>Date.now() && !row.cancelRequested && !row.attachment
    && (row.phase==='received'||(row.phase==='waiting' && row.autoDeferred))
}

export function invalidSelection(file:File){
  if(!file.size || /\.(?:part|partial|tmp|temp|download|crdownload)$/iu.test(file.name))return '文件为空或还未下载完成，请重新选择。'
  if(file.size>FILE_LIMIT)return '文件超过 64 MiB，请重新选择。'
}

// A request is not a file grant. Only the recipient's explicit selection
// can reach offer(), and only the original requester may receive it.
export async function respondWithFile(client:DeviceLinkClient,row:DeviceLinkRow,file?:File){
  if(!awaitingFile(row,client.getSnapshot().me))throw Error('这条文件请求已失效。')
  const {id,from,expires}=row.route
  const issue=file && invalidSelection(file)
  if(issue)throw Error(issue)
  await client.execute(id,async(task,signal)=>{
    if(task.action!=='request_file')throw Error('文件请求不匹配。')
    if(!file)return {phase:'cancelled',answer:'对方已拒绝这次文件请求。'}
    const assertAllowed=()=>{
      signal.throwIfAborted()
      const view=client.getSnapshot()
      const current=view.rows.find(item=>item.route.id===id)
      if(!current || current.route.from!==from || current.route.to!==view.me || current.phase!=='running' ||
        current.cancelRequested || expires<=Date.now() || !view.peers.some(peer=>peer.id===from && peer.identity))
        throw Error('请求已过期、取消或设备已解除配对。')
    }
    assertAllowed()
    const attachment=await client.offer(from,file,id,{id:crypto.randomUUID(),signal,assertAllowed})
    try{
      assertAllowed()
      await client.files.transfer(attachment,signal)
      const sent=await client.row(attachment)
      if(sent?.transfer==='verified')return {phase:'completed',attachment,answer:'接收设备已校验文件。'}
      if(sent?.transfer==='uploaded')return {phase:'submitted',attachment,answer:'文件已上传，等待接收设备校验。'}
      if(sent?.transfer==='cancelled'||sent?.transfer==='rejected')return {phase:'failed',attachment,answer:'文件传输已取消或未通过校验。'}
    }catch(error){
      if(signal.aborted){
        await client.files.cancel(attachment).catch(()=>undefined)
        throw error
      }
    }
    return {phase:'submitted',attachment,answer:'文件尚未传完，请在快传记录中查看或续传。'}
  })
}
