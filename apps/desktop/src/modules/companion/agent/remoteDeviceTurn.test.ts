import { downloadPermissionHint } from '../../device-link/fileRequestHint'
import { expect,it } from 'vitest'
import { remoteDeviceTurn,deviceReceipt,forgetDeviceTurn } from './remoteDeviceTurn'
import { ReplySession } from '../replies/session'

const turn=(text:string)=>remoteDeviceTurn(text,'test',true)
it('keeps only one missing slot for one turn in this lane',()=>{
  expect(turn('在另一台设备上打开bilibili')).toMatchObject({mode:'clarify',missing:'device'})
  expect(remoteDeviceTurn('手机','other',true)).toBeUndefined()
  expect(turn('手机')).toMatchObject({deviceCommand:{device:'手机',goal:'bilibili'}})
  expect(turn('手机')).toBeUndefined()
  expect(turn('在手机上打开')).toMatchObject({mode:'clarify',missing:'target'})
  expect(turn('bilibili')).toMatchObject({deviceCommand:{device:'手机',goal:'bilibili'}})
  turn('在另一台设备上打开微信')
  turn('算了')
  expect(turn('平板')).toBeUndefined()
  turn('在另一台设备上打开微信')
  forgetDeviceTurn('test')
  expect(turn('手机')).toBeUndefined()
})
it.each(['不要打开手机上的微信','打开手机上的微信吗？','明天打开手机上的微信','把下载文件传到手机上','打开手机','帮我在手机上打开微信然后发消息','手机上的下载文件夹在哪里'])('does not bind %s',message=>{
  expect(turn(message)).toBeUndefined()
})
it('never accepts peer prose as proof of a file',()=>{
  const task={action:'request_file',phase:'completed',answer:'已保存'}
  expect(deviceReceipt(task)).toContain('暂未确认')
  expect(deviceReceipt({...task,file:{transfer:'verified',size:2,name:'demo.pdf',savedPath:'test/demo.pdf'}})).toContain('已收到并校验')
})
it('keeps structured reply envelopes out of chat even if no tool ran',()=>{
  const session=new ReplySession()
  const response='{"version":1,"blocks":[{"type":"paragraph","text":"请到手机上确认。"},{"type":"list","items":["选择文件"]}]}'
  expect(session.finish(response)).toContain('选择文件')
  expect(session.finish(response)).not.toContain('blocks')
  expect(session.finish(response.slice(0,36))).not.toContain('blocks')
  expect(session.finish('{"other":"hello"}')).toBe('{"other":"hello"}')
})
it.each(['在手机上把 bilibili 打开','打开手机上的 bilibili 应用','打开手机上的 bilibili 一下吧'])('understands %s',message=>{
  expect(turn(message)).toMatchObject({deviceCommand:{device:'手机',action:'open_app',goal:'bilibili'}})
})
it.each(['请求手机下载里第一个文件','让手机把下载里第一个文件发我','向手机请求下载里的第一份文件'])('receives %s',message=>{
  expect(turn(message)).toMatchObject({deviceCommand:{device:'手机',action:'request_file'}})
})
it('allows app names that are not in an alias table',()=>{
  expect(turn('打开手机上的应用')).toMatchObject({mode:'clarify',missing:'target'})
  expect(turn('QQ音乐')).toMatchObject({deviceCommand:{goal:'QQ音乐'}})
})
it.each(['打开手机的QQ音乐播放歌曲','打开手机上的QQ音乐播放稻香','在手机的其他App里搜索山海','在手机上打开音乐，放一首歌','用手机里的哔哩哔哩搜索春天'])('binds the whole app operation %s',goal=>{
  expect(turn(goal)).toMatchObject({deviceCommand:{device:'手机',action:'assist',goal}})
})
it.each(['不要打开手机上的QQ音乐播放歌曲','帮我在手机上打开音乐然后发消息','打开手机上的音乐播放歌曲吗？','明天打开手机上的音乐播放歌曲'])('does not bind an ambiguous app operation %s',goal=>{
  expect(turn(goal)).toBeUndefined()
})
it('preserves the file request and the download access hint',()=>{
  const goal='请把手机上下载文件夹第一个文件发过来！'
  expect(turn(goal)).toMatchObject({deviceCommand:{device:'手机',action:'request_file',goal}})
  expect(deviceReceipt({action:'request_file',phase:'waiting',answer:downloadPermissionHint})).toBe(downloadPermissionHint)
})
it.each(['QQ浏览器','视频播放器','QQ音乐'])('does not interpret the app label %s as a requested operation',goal=>{
  expect(turn('打开手机上的'+goal)).toMatchObject({deviceCommand:{device:'手机',action:'open_app',goal}})
})
it.each([['waiting','等待处理'],['failed','执行失败'],['uncertain','待核实'],['cancelled','已取消']])('distinguishes assist receipt %s from completion',(phase,status)=>{
  expect(deviceReceipt({action:'assist',phase,answer:'应用已打开'})).toContain(status)
})
