import { lazy,Suspense,useRef } from 'react'
import { normalizePixelEnhancements } from '../../../domain/pixelPetEnhancements'
import { normalizeCompanionPetStyle } from '../../../domain/companionPetStyle'
import { PixelPetRenderer } from './PixelPetRenderer'
import type { PixelPetV2Props } from './v2/PixelPetV2Renderer'
import type { Gesture } from './full/motion'
const FullBody=lazy(()=>import('./full/FullBody').then(module=>({default:module.FullBody})))
const Enhanced=lazy(()=>import('./v2/PixelPetV2Renderer').then(module=>({default:module.PixelPetV2Renderer})))
export function PixelPetAppearance(props:Omit<PixelPetV2Props,'enhancements'> & {gesture?:Gesture; enhancements?:PixelPetV2Props['enhancements']}) {
  const noPointer=useRef(null)
  const settings=normalizePixelEnhancements(props.enhancements)
  if(normalizeCompanionPetStyle(props.style)==='full')return <Suspense fallback={null}><FullBody {...props} enhancements={settings}/></Suspense>
  if(!settings.enabled)return <PixelPetRenderer {...props}/>
  return <Suspense fallback={<PixelPetRenderer {...props} pointer={noPointer}/>}><Enhanced {...props} enhancements={settings}/></Suspense>
}
