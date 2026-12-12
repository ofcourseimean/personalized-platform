import { render, screen, fireEvent } from '@testing-library/react'
import { beforeEach, it, expect, vi } from 'vitest'
import { FormReview } from './review'
import { formDefaults, requestsForm, type FormPreview } from './model'

const preview: FormPreview = {origin:'https://example.com',destination:'https://example.com/apply',submitLabel:'报名',previewId:'test',
  fields:[{id:'field-1',kind:'text',label:'姓名',required:true},{id:'field-2',kind:'select',label:'课程',required:true,options:['数学']}]}

beforeEach(()=>{ Object.assign(HTMLDialogElement.prototype,{showModal:vi.fn(),close:vi.fn()}) })
it('keeps edits local until a separate final click',()=>{
  const finish=vi.fn()
  const {unmount}=render(<FormReview preview={preview} goal="提交，姓名：小明，课程：数学" finish={finish}/>)
  fireEvent.change(screen.getByDisplayValue('小明'),{target:{value:'小雨'}})
  fireEvent.click(screen.getByText('核对内容'))
  expect(screen.getByText('小雨')).toBeTruthy()
  expect(finish).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('确认提交一次'))
  expect(finish).toHaveBeenCalledWith({values:{'field-1':'小雨','field-2':'数学'}})
  unmount()
})
it('never guesses ambiguous values or exposes forms for read-only requests',()=>{
  expect(formDefaults('姓名：甲，姓名：乙，课程：物理',preview.fields)).toEqual({'field-1':'','field-2':''})
  for(const goal of ['不要提交','如何上传文件','看看提交记录','查询预约','支付并提交','上传了吗？']) expect(requestsForm(goal)).toBe(false)
})

it('distinguishes a polite request to review a form from questions about submission', () => {
  for (const goal of ['去测试学堂提交报名表，类别：访客，可以吗？', '可以帮我在学堂填写这个表单吗？', '麻烦到已授权的学堂上传实验报告']) {
    expect(requestsForm(goal), goal).toBe(true)
  }
  for (const goal of ['查看测试学堂的表单提交时间，可以吗？', '提交时间和类别是什么？', '帮我了解这个表单的提交要求', '帮我不提交这个表单', '表单我已经提交了，请查一下状态']) {
    expect(requestsForm(goal), goal).toBe(false)
  }
})

it('only reads a selected file on explicit confirmation',async()=>{
  const finish=vi.fn()
  const {container,unmount}=render(<FormReview goal="提交附件" finish={finish} preview={{...preview,
    fields:[{id:'field-1',label:'文档',kind:'file',required:true}]}}/>)
  const file=new File(['example'],'test.txt',{type:'text/plain'})
  fireEvent.change(container.querySelector('input')!,{target:{files:[file]}})
  fireEvent.submit(container.querySelector('form')!)
  expect(screen.getByText(/test\.txt/)).toBeTruthy()
  expect(finish).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('确认提交一次'))
  await vi.waitFor(()=>expect(finish).toHaveBeenCalledExactlyOnceWith({values:{},file:{fieldId:'field-1',name:'test.txt',base64:'ZXhhbXBsZQ=='}}))
  unmount()
})
