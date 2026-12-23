import { showcaseKeys } from '../companion/webmShowcase'
import { SHOWCASE_STATUS, SHOWCASE_TOGGLE } from '../companion/useWebmShowcase'
import { emitTo, listen } from '@tauri-apps/api/event'
import { Check, Film, ImagePlus, LoaderCircle, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { CompanionVideoState } from '../../domain/models'
import { useLibraryStore } from '../../state/useLibraryStore'
import { AssetImage } from '../assets/AssetImage'
import { CompanionVideoAssetRow } from './CompanionVideoAssetRow'

const videoStates: { id: CompanionVideoState; label: string; hint: string }[] = [
  { id: 'idle', label: '待机', hint: '第 1 段为基础 idle，其余为轻变化 idle' },
  { id: 'listening', label: '倾听', hint: '唤醒成功或用户说话时' },
  { id: 'speaking', label: '说话 / 回应', hint: '回复生成或 TTS 播放时' },
  { id: 'clothes_adjust', label: '整理衣服', hint: '待机时均衡穿插' },
  { id: 'hands_behind_sway', label: '双手背后轻摇', hint: '待机时均衡穿插' },
  { id: 'hair_adjust', label: '整理头发', hint: '待机时均衡穿插' },
  { id: 'hands_clasped', label: '双手轻合', hint: '待机时均衡穿插' },
  { id: 'lean_forward', label: '轻轻探身', hint: '待机时均衡穿插' },
  { id: 'playful_sway', label: '轻快摇晃', hint: '待机时均衡穿插' },
  { id: 'looking', label: '环顾', hint: '待机时均衡穿插' },
  { id: 'stretching', label: '伸懒腰 / 拉伸', hint: '待机时均衡穿插' },
  { id: 'greeting', label: '打招呼', hint: '显示伙伴或开始交谈时' },
  { id: 'nodding', label: '点头', hint: '表示理解或认可' },
  { id: 'shy', label: '害羞', hint: '适合的轻松社交语境' },
  { id: 'celebrating', label: '庆祝', hint: '达成目标或收到好消息时' },
  { id: 'concerned', label: '担忧 / 关切', hint: '安慰、风险或困难话题' },
  { id: 'yawning', label: '打哈欠', hint: '夜间穿插，或明确疲倦语境' },
  { id: 'sleepy', label: '困倦', hint: '深夜少量穿插，或休息场景' },
]

type ImportStatus = { tone: 'neutral' | 'working' | 'success' | 'error'; message: string }

export function CompanionPortraitSection() {
  const { data, importAsset, importCompanionVideo, setCompanionPortrait, addCompanionVideo, removeCompanionVideo, setCompanionVideoPlacement, cleanupUnusedCompanionAssets } = useLibraryStore()
  const visual = data.companion.desktop.visual
  const portraitId = data.companion.appearance.portraitAssetId
  const portrait = data.assets.find((asset) => asset.id === portraitId && !asset.deletedAt)
  const clips = data.companion.desktop.videoClips ?? Object.fromEntries(Object.entries(data.companion.desktop.videoAssets ?? (visual.type === 'video' ? visual.videos : {})).map(([state, id]) => [state, id ? [id] : []]))
  const placements = data.companion.desktop.videoPlacements ?? {}
  const [editorMode, setEditorMode] = useState<'portrait' | 'video'>(visual.type === 'video' ? 'video' : 'portrait')
  const configuredVideoAssetIds = new Set(Object.values(clips).flatMap((ids) => ids ?? []))
  const calibrationAssets = data.assets.filter((asset) => configuredVideoAssetIds.has(asset.id) && !asset.deletedAt)
    .map((asset) => ({ asset, placement: placements[asset.id] }))
  const [editingAssetId, setEditingAssetId] = useState<string>()
  const [status, setStatus] = useState<ImportStatus>({ tone: 'neutral', message: '选择一种桌面形象方式进行设置。' })
  const [demoNotice, setDemoNotice] = useState(() => sessionStorage.getItem(SHOWCASE_STATUS))
  useEffect(() => {
    const update = () => setDemoNotice(sessionStorage.getItem(SHOWCASE_STATUS))
    window.addEventListener(SHOWCASE_STATUS, update)
    return () => window.removeEventListener(SHOWCASE_STATUS, update)
  }, [])
  const [busy, setBusy] = useState('')
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return
    let stopReady: (() => void) | undefined
    let stopError: (() => void) | undefined
    void listen<{ assetId: string }>('companion:visual-ready', () => {
      setStatus({ tone: 'success', message: '桌面伙伴已载入并开始显示。' })
    }).then((stop) => { stopReady = stop })
    void listen<{ assetId: string }>('companion:visual-error', () => {
      setStatus({ tone: 'error', message: '素材已保存，但 WebView2 无法解码这一文件；请确认使用 VP9 WebM。' })
    }).then((stop) => { stopError = stop })
    return () => { stopReady?.(); stopError?.() }
  }, [])

  const importPortrait = async (file?: File) => {
    if (!file) return
    setBusy('portrait')
    setStatus({ tone: 'working', message: `正在导入：${file.name}` })
    try {
      const asset = await importAsset(file, { purpose: 'companion' })
      setCompanionPortrait(asset.id)
      setStatus({ tone: 'success', message: '已启用静态立绘：' + file.name })
    } catch (error) {
      setStatus({ tone: 'error', message: error instanceof Error ? error.message : '立绘导入失败' })
    } finally {
      setBusy('')
    }
  }

  const importVideo = async (state: CompanionVideoState, file?: File) => {
    if (!file) return
    setBusy(state)
    setStatus({ tone: 'working', message: `已选择 ${file.name}，正在开始导入…` })
    try {
      const asset = await importCompanionVideo(file, (message) => setStatus({ tone: 'working', message }))
      addCompanionVideo(state, asset.id)
      setEditingAssetId(asset.id)
      const ratio = asset.height ? asset.width / asset.height : 0
      const ratioHint = ratio && Math.abs(ratio - 9 / 16) > 0.025
        ? '；画布不是 9:16，将完整包含显示'
        : !ratio ? '；未能预读尺寸，请在桌面确认播放' : ''
      const label = videoStates.find((item) => item.id === state)?.label
      setStatus({ tone: 'success', message: `已绑定“${label}”：${file.name}${ratioHint}` })
    } catch (error) {
      setStatus({ tone: 'error', message: error instanceof Error ? error.message : 'WebM 导入失败' })
    } finally {
      setBusy('')
    }
  }

  const cleanupUnused = async () => {
    setBusy('cleanup')
    const removed = await cleanupUnusedCompanionAssets()
    setStatus({ tone: 'success', message: removed ? '已清理 ' + removed + ' 个未使用的伙伴文件。' : '没有可清理的伙伴文件。' })
    setBusy('')
  }
  const toggleVideoEditor = (assetId: string) => {
    const opening = editingAssetId !== assetId
    setEditingAssetId(opening ? assetId : undefined)
    if (opening && '__TAURI_INTERNALS__' in window) void emitTo('companion', 'companion:preview-video', { assetId })
  }

  const renderVideoSlot = (item: (typeof videoStates)[number], featured = false) => {
    const assets = (clips[item.id] ?? []).map((id) => data.assets.find((entry) => entry.id === id && !entry.deletedAt)).filter((asset): asset is NonNullable<typeof asset> => Boolean(asset))
    return <div className={`companion-video-slot ${featured ? 'featured' : ''} ${assets.length ? 'filled' : ''}`} key={item.id}>
      <span className="video-slot-icon">{busy === item.id ? <LoaderCircle className="spin" size={15} /> : assets.length ? <Check size={15} /> : <Film size={15} />}</span>
      <span><strong>{item.label} <kbd className="webm-key">{showcaseKeys[item.id]}</kbd></strong><small>{assets.length ? `${assets.length} 段素材 · 播放时自动选择` : item.hint}</small></span>
      <label className={busy ? 'disabled' : ''}>{busy === item.id ? '导入中…' : <><Plus size={12} />{assets.length ? '继续添加' : featured ? '选择 WebM' : '添加'}</>}<input type="file" accept="video/webm,.webm" disabled={Boolean(busy)} onChange={(event) => { void importVideo(item.id, event.target.files?.[0]); event.target.value = '' }} /></label>
      {assets.length > 0 && <div className="video-slot-assets">{assets.map((asset, index) => <CompanionVideoAssetRow key={asset.id} asset={asset} busy={Boolean(busy)} open={editingAssetId === asset.id} placement={placements[asset.id]} roleLabel={item.id === 'idle' ? index === 0 ? '基础 idle' : `变化 idle ${index}` : undefined} referenceAssets={calibrationAssets} onToggle={() => toggleVideoEditor(asset.id)} onRemove={() => { removeCompanionVideo(item.id, asset.id); setEditingAssetId((current) => current === asset.id ? undefined : current) }} onPlacementChange={(placement) => setCompanionVideoPlacement(asset.id, placement)} />)}</div>}
    </div>
  }

  return <div className="portrait-settings companion-visual-settings">
    <div className="visual-source-switch" aria-label="形象素材类型">
      <button aria-pressed={editorMode === 'portrait'} className={editorMode === 'portrait' ? 'active' : ''} onClick={() => setEditorMode('portrait')}><i className="visual-source-icon"><ImagePlus size={17} /></i><span className="visual-source-copy"><strong>静态立绘</strong><small>透明 PNG / WebP · 简单稳定</small></span><b className={visual.type === 'portrait' ? 'in-use' : ''}>{visual.type === 'portrait' ? '使用中' : '设置'}</b></button>
      <button aria-pressed={editorMode === 'video'} className={editorMode === 'video' ? 'active' : ''} onClick={() => setEditorMode('video')}><i className="visual-source-icon"><Film size={17} /></i><span className="visual-source-copy"><strong>动态 WebM</strong><small>循环待机 · 可扩展互动状态</small></span><b className={visual.type === 'video' ? 'in-use' : ''}>{visual.type === 'video' ? '使用中' : '设置'}</b></button>
    </div>

    <div className={`visual-import-status ${status.tone}`}>{status.tone === 'working' && <LoaderCircle className="spin" size={14} />}<span>{status.message}</span></div>

    {editorMode === 'portrait' ? <div className="visual-editor-panel">
      <div className="visual-editor-heading"><span><strong>静态立绘</strong><small>适合一张完整透明立绘，导入后立即启用。</small></span></div>
      <div className="portrait-settings-toolbar">
        <label className={busy ? 'ghost-button disabled' : 'ghost-button'}><ImagePlus size={14} />{busy === 'portrait' ? '正在导入…' : portrait ? '更换立绘' : '选择 PNG / WebP'}<input type="file" accept="image/png,image/webp" disabled={Boolean(busy)} onChange={(event) => { void importPortrait(event.target.files?.[0]); event.target.value = '' }} /></label>
        {portrait && visual.type !== 'portrait' && <button className="ghost-button" onClick={() => setCompanionPortrait(portrait.id)}>启用静态立绘</button>}
        {portrait && visual.type === 'portrait' && <button className="ghost-button quiet" onClick={() => setCompanionPortrait(undefined)}><Trash2 size={13} />移除</button>}
      </div>
      {portrait ? <div className="portrait-settings-preview"><AssetImage asset={portrait} thumbnail={false} alt={data.companion.name + '立绘'} /><span><strong>{portrait.fileName}</strong><small>{portrait.width} × {portrait.height}</small></span></div> : <div className="visual-empty-state"><ImagePlus size={20} /><span>尚未添加静态立绘</span></div>}
    </div> : <div className="visual-editor-panel video-editor-panel">
      <div className="visual-editor-heading"><span><strong>动态 WebM 动作库</strong><small>已上传的自然动作均衡轮换；同一动作也可以添加多段。</small></span>{clips.idle?.length && visual.type !== 'video' && <button className="ghost-button" onClick={() => addCompanionVideo('idle', clips.idle![0])}>启用动态形象</button>}</div>
      <div className="webm-demo">
        <div><strong>键盘演示 <kbd className="webm-key">Ctrl + Alt + W</kbd></strong>
          <small>收起一隅窗口，只展示小鱼。按动作旁的键播放，同键轮换多段。</small>
          <small>← → 逐段切换　空格重播　退格回待机　Esc 退出</small>
          {demoNotice && <small role="status">{demoNotice}</small>}</div>
        <button className="ghost-button" disabled={!clips.idle?.length || Boolean(busy) || !('__TAURI_INTERNALS__' in window)}
          onClick={() => window.dispatchEvent(new Event(SHOWCASE_TOGGLE))}>{clips.idle?.length ? '开始演示' : '请先添加待机'}</button>
      </div>
      <div className="companion-video-slots">{videoStates.map((item) => renderVideoSlot(item, item.id === 'idle'))}</div>
      <div className="companion-media-cleanup"><button className="ghost-button quiet" disabled={Boolean(busy)} onClick={() => void cleanupUnused()}><Trash2 size={13} />清理未使用文件</button></div>
    </div>}
  </div>
}
