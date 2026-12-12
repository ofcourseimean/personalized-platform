type Ctx=CanvasRenderingContext2D
type Joint={upper:number;lower:number;wrist:number}
export function sleeve(c:Ctx, atlas:HTMLImageElement, side:number, joint:Joint) {
  const left=side<0
  c.save()
  c.translate(left?279:418,246)
  c.rotate(joint.upper)
  // Upper sleeve flares stay attached to the shoulder as the elbow folds.
  c.drawImage(atlas,left?628:860,228,182,488,-45,-26,90,204)
  c.translate(0,120)
  c.rotate(joint.lower-joint.upper)
  const x=left?1090:1303
  const extension=1-.18*Math.sin(joint.lower)**2
  c.scale(1,extension)
  c.drawImage(atlas,x,388,180,309,-41,-30,82,132)
  c.translate(0,87)
  c.rotate(joint.wrist)
  c.drawImage(atlas,x,647,180,175,-41,-6,82,76)
  c.restore()
}

// Keep the top of each stocking beneath its own skirt hem.
export function step(c:Ctx, img:HTMLImageElement, stride:number) {
  for(const side of [-1,1]){
    const x=side<0?280:346
    c.save()
    c.translate(345+side*25,640)
    c.rotate(-side*stride*.069)
    c.translate(-345-side*25,-640-Math.max(0,stride*side)*21)
    c.drawImage(img,x,627,66,394,x,627,66,394)
    c.restore()
  }
}
