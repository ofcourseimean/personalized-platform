// Only quantized positions and structural roles may leave the local observation.
// List indices match the current model view. Never include labels or pixels.
export function layoutSummary(raw:unknown) {
  const page=raw as {controls?:Array<{region?:unknown;cell?:unknown}>; visual?:Record<string,unknown>}
  const roles=['navigation','header','sidebar','dialog','list','table','main','content']
  const count=(key:string)=>{
    const n=page.visual?.[key]
    return typeof n==='number' && Number.isInteger(n) && n>=0 ? Math.min(100,n) : 0
  }
  return {
    grid:'3x3 从左上按行排列，0 表示视口外或未知。控件序号从 1 开始。图形数量不代表可点击。',
    canvases:count('canvases'), tables:count('tables'), lists:count('lists'), dialogs:count('dialogs'),
    controls:page.controls?.slice(0,60).map((c,index)=>({
      index:index+1,region:typeof c.region==='string' && roles.includes(c.region)?c.region:'unknown',
      cell:typeof c.cell==='number' && Number.isInteger(c.cell) && c.cell>=1 && c.cell<=9?c.cell:0,
    }))??[],
  }
}
