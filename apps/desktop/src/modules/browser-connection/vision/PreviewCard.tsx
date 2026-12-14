import type { Preview } from './types'
import './vision.css'
export function PreviewCard({preview,onDecision}:{preview:Preview;onDecision:(ok:boolean)=>void}) {
  const {start,end}=preview
  return <section className="agent-confirmation-card vision-review" role="alertdialog" aria-label={preview.title}>
    <strong>{preview.title}</strong>
    <p>{preview.detail}</p>
    <div className="vision-picture">
      <img alt="本次授权网页局部预览" src={preview.image}/>
      {start && <span className="vision-pointer" style={{left:start.x*100+'%',top:start.y*100+'%'}}>1</span>}
      {end && <span className="vision-pointer destination" style={{left:end.x*100+'%',top:end.y*100+'%'}}>2</span>}
    </div>
    <footer><small>仅限这一次</small><span>
      <button type="button" onClick={()=>onDecision(false)}>停止</button>
      <button type="button" className="primary-button" onClick={()=>onDecision(true)}>{preview.accept}</button>
    </span></footer>
  </section>
}
