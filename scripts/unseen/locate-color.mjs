// Use only the returned screenshot in a separate blank decoding document.
// No scene coordinates, source markup or fixture state reach this routine.
export async function locateColor(decoder,shot,color) {
  return decoder.evaluate(async({image,color})=>{
    const img=new Image()
    img.src='data:image/png;base64,'+image
    await img.decode()
    const canvas=document.createElement('canvas')
    canvas.width=img.width; canvas.height=img.height
    const context=canvas.getContext('2d')
    context.drawImage(img,0,0)
    const pixels=context.getImageData(0,0,img.width,img.height).data
    let hits=0,x=0,y=0
    for(let offset=0;offset<pixels.length;offset+=4) {
      const r=pixels[offset],g=pixels[offset+1],b=pixels[offset+2]
      if(color==='蓝色'?b>160 && b>g*1.7 && b>r*2:g>130 && g>b*1.5 && g>r*2) {
        hits++
        x+=offset/4%img.width
        y+=Math.floor(offset/4/img.width)
      }
    }
    if(hits<100) throw Error('MISSING_GRAPHIC')
    return {x:x/hits/img.width,y:y/hits/img.height}
  },{image:shot.imageBase64,color})
}
