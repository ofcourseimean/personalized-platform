type Ctx = CanvasRenderingContext2D
type Joint = {upper:number; lower:number; wrist:number; open:number}

// Match each sleeve to the shoulder seam. Keep the elbow inside both
// segments, and rotate each hand around its own (asymmetric) wrist.
const upper=('M-118 -96H118V290H39A39 39 0 0 1 -39 290H-118Z')
const lower=('M-114 353V6H-39A39 39 0 0 1 39 6H114V353Z')
export function drawArm(c:Ctx, atlas:HTMLImageElement, side:number, joint:Joint, seated:boolean) {
  const left = side < 0
  const x = left ? 247 : 586
  const width = .524
  const height = .57
  c.save()
  c.translate(left?432:621,376)
  c.rotate(joint.upper)
  c.scale(width,height)
  c.save()
  c.clip(new Path2D(upper))
  c.drawImage(atlas,x-118,20,236,435,-118,-96,236,435)
  c.restore()
  c.translate(0,290)
  c.rotate(joint.lower-joint.upper)
  c.scale(1,(seated?.88:1)-.43*Math.sin(joint.lower)**2)
  c.save()
  c.clip(new Path2D(lower))
  c.drawImage(atlas,x-114,376,228,386,-114,-33,228,386)
  c.restore()
  c.translate(left?-43:34,342)
  c.rotate(joint.wrist)
  if(joint.open<1){
    c.save()
    c.globalAlpha*=1-joint.open
    c.drawImage(atlas,left?134:550,739,136,257,-70,-12,136,257)
    c.restore()
  }
  if(joint.open>0){
    c.globalAlpha*=joint.open
    c.drawImage(atlas,left?823:1192,738,220,270,-110,-13,220,270)
  }
  c.restore()
}

export function drawLegs(c:Ctx, img:HTMLImageElement, seated:boolean, stride:number, t:number) {
  if(seated){
    c.save()
    c.translate(412,1028)
    c.rotate(.04*Math.sin(t*1.86)+.015*Math.sin(t*3.2))
    c.drawImage(img,170,1022,400,490,-242,-6,400,490)
    c.restore()
    return
  }
  for(const side of [-1,1]){
    const x=side<0?330:490
    const pivot=side<0?433:566
    c.save()
    c.translate(pivot,985)
    c.rotate(-side*stride*.11)
    c.drawImage(img,x,979,160,530,x-pivot,-6-Math.max(0,stride*side)*29,160,530)
    c.restore()
  }
}
