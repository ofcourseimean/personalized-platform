import { lazy, Suspense, useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import type { CompanionPetSide, CompanionPetStyle } from '../../../domain/models'
import { normalizeCompanionPetSide, normalizeCompanionPetStyle } from '../../../domain/companionPetStyle'
import { useLibraryStore } from '../../../state/useLibraryStore'
import type { PetConversationState } from './conversation'
import { FREE_ART_PROFILES } from './art/freeArtProfiles'
import {gestures,type Gesture} from './full/motion'
import { PixelPetAppearance } from './PixelPetAppearance'
import { PixelV2Settings } from './v2/PixelV2Settings'
import { PET_MODE_REBIND, PET_MODE_STATUS } from './usePetModeShortcut'
import { PET_CHOICES } from './art/artProfiles'
import './PixelPetSettings.css'
const PixelPetV2DebugPage=lazy(()=>import('./v2/PixelPetV2DebugPage').then(module=>({default:module.PixelPetV2DebugPage})))

function StylePicker({ value, onChange }: { value: CompanionPetStyle; onChange: (style: CompanionPetStyle) => void }) {
  return <label className="shortcut-picker"><span>桌宠造型</span>
    <select aria-label="桌宠造型" value={value} onChange={(event) => onChange(normalizeCompanionPetStyle(event.target.value))}>
      {PET_CHOICES.map((item) => <option key={item.style} value={item.style}>{item.label}</option>)}
    </select>
  </label>
}
function SidePicker({ value, onChange, full }: { full?:boolean; value: CompanionPetSide; onChange: (side: CompanionPetSide) => void }) {
  return <label className="shortcut-picker"><span>{full?'停靠位置':'扒边方向'}</span><select aria-label={full?'停靠位置':'扒边方向'} value={value} onChange={(event) => onChange(normalizeCompanionPetSide(event.target.value))}>
    <option value="right-edge">右侧</option><option value="left-edge">{full?'左侧':'左侧（镜像）'}</option><option value="bottom-edge">{full?'底部落座':'底部趴边'}</option>
  </select></label>
}
function ModeShortcutStatus() {
  const [status, setStatus] = useState(() => localStorage.getItem(PET_MODE_STATUS) ?? '')
  useEffect(() => {
    const update = () => setStatus(localStorage.getItem(PET_MODE_STATUS) ?? '')
    window.addEventListener(PET_MODE_STATUS, update)
    return () => window.removeEventListener(PET_MODE_STATUS, update)
  }, [])
  return <div className="setting-row"><div><strong>形象切换快捷键 · Ctrl+Alt+Q</strong><small role="status">{status || 'Ctrl+Alt+Q：切换桌宠与 WebM / 原角色（桌面程序运行时）'}</small></div>
    <button className="ghost-button" disabled={!isTauri() || status === '正在绑定 Ctrl+Alt+Q…'} onClick={() => window.dispatchEvent(new Event(PET_MODE_REBIND))}>重新绑定</button>
  </div>
}
export function PixelPetSettings() {
  const { data, setCompanionPixelPet, setCompanionPetStyle, setCompanionPetSide, setCompanionDesktopMode } = useLibraryStore()
  const [previewOpen, setPreviewOpen] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const [freePreview, setFreePreview] = useState(false)
  const [gesture,setGesture]=useState<Gesture>()
  const enabled = data.companion.desktop.pixelPetEnabled ?? false
  const style = normalizeCompanionPetStyle(data.companion.desktop.pixelPetStyle)
  const side = normalizeCompanionPetSide(data.companion.desktop.pixelPetSide)
  return <div className="pet-settings">
    <div className="setting-row companion-shortcut-row">
      <div><strong>桌宠与原角色</strong><span>保留原有 WebM 素材，桌宠可在右键菜单切换造型。</span></div>
      <label className="shortcut-picker"><span>渲染模式</span><select aria-label="伙伴渲染模式" value={enabled ? 'pixel-pet' : 'webm'} onChange={(event) => setCompanionPixelPet(event.target.value === 'pixel-pet')}>
        <option value="webm">WebM / 原角色</option><option value="pixel-pet">桌宠模式</option>
      </select></label>
    </div>
    <ModeShortcutStatus />
    {enabled && <><div className="setting-row"><div><strong>选择造型</strong><span>像素半身保留原版和 2.0，全身版带独立的站姿、坐姿与动作。</span></div><StylePicker value={style} onChange={setCompanionPetStyle} /></div>
      <div className="pet-style-gallery" role="group" aria-label="桌宠造型预选">{PET_CHOICES.map(item => <button type="button" key={item.style} aria-label={`选择${item.label}造型`} aria-pressed={style === item.style} onClick={() => setCompanionPetStyle(item.style)}><span className="pet-style-image"><img src={item.style==='pixel'?FREE_ART_PROFILES.pixel.src:new URL('./full/preview.png',import.meta.url).href} alt="" loading="lazy" style={{ imageRendering: item.style==='pixel' ? 'pixelated' : 'auto' }} /></span><strong>{item.label}</strong><small>{style === item.style ? '正在使用' : '切换造型'}</small></button>)}</div>
    </>}
    {enabled && <div className="setting-row"><div><strong>{style==='full'?'停靠位置':'扒边方向'}</strong><span>{style==='full'?'左右站立，底部坐下。拖离边缘后可自由放置。':'左侧为镜像，底部使用独立趴边造型。'}桌宠和 WebM 分开记忆位置。</span></div><SidePicker full={style==='full'} value={side} onChange={setCompanionPetSide} /></div>}
    {enabled&&<PixelV2Settings full={style==='full'}/>}
    {enabled && data.companion.desktop.mode === 'quiet' && <div className="setting-row"><div><strong>当前为安静穿透</strong><span>穿透模式不会接收拖动或点击。</span></div><button className="ghost-button" onClick={() => setCompanionDesktopMode('interactive')}>开启鼠标互动</button></div>}
    {enabled && <details className="pet-settings-preview" open={previewOpen} onToggle={(event) => setPreviewOpen(event.currentTarget.open)}><summary>查看动态造型</summary>
      {previewOpen && <><button className="ghost-button" onClick={() => setEnlarged(!enlarged)}>{enlarged ? '实际大小' : '放大细看'}</button>
        <button className="ghost-button" onClick={() => setFreePreview(!freePreview)}>{style==='full' ? (freePreview?'查看停靠':'查看站姿') : freePreview ? '查看扒边' : '查看自然半身'}</button>
        {style==='full'&&(Object.keys(gestures) as Gesture['action'][]).map(action=><button key={action} className="ghost-button" onClick={()=>setGesture({action,at:performance.now()})}>{gestures[action]}</button>)}
        <div className={`pixel-pet-preview pose-${freePreview ? 'float' : side}`}><PixelPetAppearance gesture={gesture} enhancements={data.companion.desktop.pixelEnhancements} name={data.companion.name} pose={freePreview ? 'float' : side} style={style} scale={enlarged ? 2 : 1} /></div></>}
      <small>预览不会开启摄像头。点击头部试试互动，桌面右键可切换造型。</small>
    </details>}
  </div>
}
export function PixelPetDebugPage() {
  return new URLSearchParams(location.search).get('engine')==='v2'?<Suspense fallback={null}><PixelPetV2DebugPage/></Suspense>:<LegacyPetDebugPage/>
}
function LegacyPetDebugPage() {
  const [style, setStyle] = useState(() => normalizeCompanionPetStyle(new URLSearchParams(location.search).get('style')))
  const [side, setSide] = useState<CompanionPetSide>(() => normalizeCompanionPetSide(new URLSearchParams(location.search).get('side')))
  const [conversation, setConversation] = useState<PetConversationState>('idle')
  const [compare, setCompare] = useState(false)
  const [freePreview, setFreePreview] = useState(new URLSearchParams(location.search).get('pose') === 'float')
  const [restPreview, setRestPreview] = useState(false)
  const [scale, setScale] = useState(1)
  return <main className="pixel-pet-debug-page">
    <section><h1>伙伴 · 造型动态预览</h1><p>保留原画，代码实时驱动眼神、眨眼与连续轻待机。移动鼠标观察，点击角色看回应；扒边双手固定；自然半身可自由放置，休息只影响外观。</p>
      <StylePicker value={style} onChange={setStyle} /><SidePicker value={side} onChange={setSide} />
      <label className="shortcut-picker"><span>对话状态</span><select aria-label="预览对话状态" value={conversation} onChange={event => setConversation(event.target.value as PetConversationState)}><option value="idle">待机</option><option value="listening">倾听</option><option value="thinking">思考</option><option value="speaking">回应</option><option value="error">暂未成功</option></select></label>
      <div className="pet-preview-controls">
        <button onClick={() => setFreePreview(!freePreview)}>{style==='full' ? (freePreview?'查看停靠':'查看站姿') : freePreview ? '查看扒边' : '查看自然半身'}</button>
        <button onClick={() => setRestPreview(!restPreview)}>{restPreview ? '唤醒预览' : '休息预览'}</button>
        <button onClick={() => setCompare(!compare)}>{compare ? '单独查看' : '两套并排'}</button>
        <button onClick={() => setScale(scale === 1 ? 2 : 1)}>{scale === 1 ? '放大细看' : '实际大小'}</button>
      </div>
      <p>每套显示占位 192 × 240，保持素材原比例。实际桌面仍支持拖动，WebM 不变。</p>
    </section>
    <div className="pet-comparison">{(compare ? PET_CHOICES : PET_CHOICES.filter((item) => item.style === style)).map((item) =>
      <figure key={item.style}><PixelPetAppearance restPreview={restPreview} conversation={conversation} pose={freePreview ? 'float' : side} style={item.style} scale={scale} /><figcaption>{item.label}</figcaption></figure>)}</div>
  </main>
}
