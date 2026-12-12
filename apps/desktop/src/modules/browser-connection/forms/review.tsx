import { useEffect, useRef, useState } from 'react'
import { formDefaults, type Approval, type FormPreview } from './model'
import './review.css'

type Props = { preview: FormPreview; goal: string; finish: (approval?: Approval) => void }
export function FormReview({preview,goal,finish}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const reader = useRef<FileReader | null>(null)
  const [values,setValues] = useState(() => formDefaults(goal,preview.fields))
  const [document,setDocument] = useState<{id:string; file:File}>()
  const [review,setReview] = useState(false)
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => { node.close(); reader.current?.abort() }
  }, [])
  const confirm = () => {
    if (!document) return finish({values})
    if (reader.current) return
    const {id,file} = document
    const input = reader.current = new FileReader()
    setBusy(true)
    input.onload = () => finish({values,file:{fieldId:id,name:file.name,base64:String(input.result).split(',')[1]}})
    input.onerror = () => { reader.current=null; setBusy(false); setError('无法读取附件，请重新选择。') }
    input.readAsDataURL(file)
  }
  return <dialog ref={dialog} className="agent-form" aria-label="核对网页表单" onCancel={() => finish()}>
    <header><small>小鱼 · 本机核对　/　第 {review ? '2' : '1'} 步，共两步</small>
      <h2>{review ? '确认发往这个网站？' : '请补全网页表单'}</h2>
      <strong>{preview.origin}</strong><p dir="ltr">{preview.destination}</p>
    </header>
    <form autoComplete="off" onSubmit={event => {
      event.preventDefault()
      if (review) return
      if (new TextEncoder().encode(Object.values(values).join('')).length > 16384) return setError('内容过长，请缩短至 16 KB 以内。')
      if (document && (!document.file.size || document.file.size > 4194304 || !/\.(pdf|txt|docx|xlsx|pptx)$/iu.test(document.file.name))) return setError('请选择 4 MB 以内的非空文档。')
      setError(''); setReview(true)
    }}>
      <section hidden={review}>
        {preview.fields.map(({id,label,kind,required,options}) => {
          const props = {required,value:values[id],onChange:(e:{target:{value:string}})=>setValues({...values,[id]:e.target.value})}
          return <label key={id}>{label}{required ? ' *' : ''}
            {kind === 'file' ? <><input type="file" required={required} accept=".pdf,.txt,.docx,.xlsx,.pptx" onChange={e=>{
              const file=e.target.files?.[0]; setDocument(file ? {id,file} : undefined)
            }}/><small>PDF、TXT 或 Office 文档，最多 4 MB</small></>
              : kind === 'textarea' ? <textarea {...props} maxLength={2000}/>
              : kind === 'select' ? <select {...props}><option value="">请选择</option>{options?.map(value=><option key={value}>{value}</option>)}</select>
              : <input type={kind} {...props} step="any" maxLength={500}/>}
          </label>
        })}
      </section>
      {review && <dl>{preview.fields.map(({id,label,kind})=><div key={id}><dt>{label}</dt>
        <dd>{kind === 'file' ? document ? document.file.name+' · '+document.file.size+' 字节' : '未选择' : values[id] || '留空'}</dd>
      </div>)}</dl>}
      <p>网页按钮「{preview.submitLabel}」。请核对网址，勿填写密码或验证码。这里新增的内容和附件仅发送到上方网站。预览 90 秒后过期。</p>
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" onClick={()=>finish()}>取消</button>
        {review ? <><button type="button" disabled={busy} onClick={()=>setReview(false)}>返回编辑</button>
          <button type="button" disabled={busy} onClick={event=>{ if (event.detail <= 1) confirm() }}>确认提交一次</button></>
          : <button type="submit">核对内容</button>}</footer>
    </form>
  </dialog>
}
