type Ctx = CanvasRenderingContext2D
type Joint = {upper:number; lower:number; wrist:number}

export function drawArm(c:Ctx, atlas:HTMLImageElement, side:number, joint:Joint) {
  const left = side < 0
  c.save()
  c.rotate(joint.upper)
  c.drawImage(atlas, left ? 83 : 473, 56, 220, 682, -24,-26,48,155)
  c.translate(left ? 1 : -1,115)
  c.rotate(joint.lower-joint.upper)
  const elbow = left ? 943 : 1342
  c.scale(1,1-.15*Math.sin(joint.lower)**2)
  c.drawImage(atlas,elbow-100,20,200,614,-20,-14,40,128)
  c.translate(left ? -2 : 2,111)
  c.rotate(joint.wrist)
  c.drawImage(atlas,elbow-100,603,200,397,left ? -18 : -22,-4,40,79)
  c.restore()
}

// Below the hem there is clear space between the two legs. Keep both
// feet planted during idle, lifting only the swinging foot during a step.
export function drawLegs(c:Ctx, img:HTMLImageElement, seated:boolean, stride:number, t:number) {
  if(seated){
    c.save()
    c.translate(1120,650)
    c.rotate(.043*Math.sin(t*1.86)+.017*Math.sin(t*3.2))
    c.drawImage(img,980,646,260,300,-140,-4,260,300)
    c.restore()
    return
  }
  for(const side of [-1,1]){
    const x=side<0?155:390
    const pivot=side<0?344:447
    c.save()
    c.translate(pivot,650)
    c.rotate(-side*stride*.073)
    c.drawImage(img,x,645,side<0?235:135,375,x-pivot,-5-Math.max(0,stride*side)*17,side<0?235:135,375)
    c.restore()
  }
}
