import { describe, expect, it } from 'vitest'
import type { LibraryData } from './models'
import { createSeedLibrary, normalizeLibrary } from './seed'

describe('library compatibility normalization', () => {
  it('retains mood entries and notes from every month after saving and reloading', () => {
    const library = createSeedLibrary()
    library.planner.moodEntries = ['2024-02-29', '2025-12-31', '2026-09-15', '2026-10-01'].map((date) => ({
      id: date, date, period: 'morning', points: { calm: 5 }, note: `记录 ${date}`,
      createdAt: `${date}T00:00:00Z`, updatedAt: `${date}T00:00:00Z`,
    }))
    const restored = normalizeLibrary(JSON.parse(JSON.stringify(library)))
    expect(restored.planner.moodEntries).toEqual(library.planner.moodEntries)
  })

  it('adds local wake and voiceprint defaults to older companion voice settings', () => {
    const legacy = createSeedLibrary()
    delete (legacy.companion.voice as Partial<LibraryData['companion']['voice']>).wakeWord
    delete (legacy.companion.voice as Partial<LibraryData['companion']['voice']>).wakeSensitivity
    delete (legacy.companion.voice as Partial<LibraryData['companion']['voice']>).conversationMode
    delete (legacy.companion.voice as Partial<LibraryData['companion']['voice']>).speakerVerification
    delete (legacy.companion.voice as Partial<LibraryData['companion']['voice']>).modelDownloadSource
    delete (legacy.companion.desktop as Partial<LibraryData['companion']['desktop']>).mode

    const upgraded = normalizeLibrary(legacy)

    expect(upgraded.companion.voice.wakeWord).toBe('小鱼')
    expect(upgraded.companion.voice.wakeSensitivity).toBe('standard')
    expect(upgraded.companion.voice.conversationMode).toBe('short')
    expect(upgraded.companion.voice.speakerVerification).toBe(true)
    expect(upgraded.companion.voice.modelDownloadSource).toBe('china')
    expect(upgraded.companion.desktop.mode).toBe('quiet')
  })

  it('moves the legacy single background into the default background slot', () => {
    const legacy = createSeedLibrary()
    delete (legacy.settings as Partial<LibraryData['settings']>).backgrounds
    legacy.settings.backgroundImage = 'data:image/png;base64,legacy'

    const upgraded = normalizeLibrary(legacy)

    expect(upgraded.settings.backgrounds.images.default).toBe('data:image/png;base64,legacy')
    expect(upgraded.settings.backgrounds.sidebarMode).toBe('decoration')
    expect(upgraded.settings.backgroundImage).toBeUndefined()
  })

  it('adds M7 music and companion defaults without changing existing writing data', () => {
    const legacy = createSeedLibrary()
    const originalText = legacy.chapters['chapter-welcome'].plainText
    legacy.settings.navigationOrder = ['home', 'writing', 'people', 'places', 'timeline', 'settings']
    ;(legacy.session as unknown as { activeView: string }).activeView = 'journal'
    delete (legacy as Partial<LibraryData>).assets
    delete (legacy as Partial<LibraryData>).aiGenerations
    delete (legacy as Partial<LibraryData>).tracks
    delete (legacy as Partial<LibraryData>).musicContexts
    delete (legacy as Partial<LibraryData>).companion
    delete (legacy.settings as Partial<LibraryData['settings']>).music

    const upgraded = normalizeLibrary(legacy)

    expect(upgraded.chapters['chapter-welcome'].plainText).toBe(originalText)
    expect(upgraded.settings.navigationOrder).toEqual(['home', 'ideas', 'answerBook', 'truth', 'fortune', 'experiences', 'calendar', 'todos', 'writing', 'diary', 'people', 'places', 'timeline', 'assets', 'music', 'help', 'settings'])
    expect(upgraded.session.activeView).toBe('calendar')
    expect(upgraded.assets).toEqual([])
    expect(upgraded.aiGenerations).toEqual([])
    expect(upgraded.tracks).toEqual([])
    expect(upgraded.companion.permissions).toEqual({ fullAccess: true, workIds: [], chapterIds: [], records: false, planner: false, todos: false, calendar: false, courses: false, dailyQuestions: false, diary: false, mood: false, memories: false, answerBook: false, experiences: false, assets: false, musicContext: false, internet: false, writeActions: false, writePolicy: 'balanced' })
    expect(upgraded.companion.memories).toEqual([])
    expect(upgraded.companion.desktop.visible).toBe(false)
    expect(upgraded.companion.desktop.toggleShortcut).toBe('CommandOrControl+Alt+Y')
    expect(upgraded.companion.desktop.quietShortcut).toBe('CommandOrControl+Alt+T')
    expect(upgraded.companion.personality).toEqual({ warmth: 60, curiosity: 50, initiative: 30 })
    expect(upgraded.settings.music.autoSwitch).toBe(false)
    expect(upgraded.settings.modules.find((module) => module.id === 'music')?.available).toBe(true)
  })

  it('upgrades old WebM states and preserves expanded ambient actions', () => {
    const legacy = createSeedLibrary()
    legacy.companion.provider.providerId = 'deepseek'
    legacy.companion.desktop.visual = { type: 'video', videos: { idle: 'idle-1', happy: 'happy-1', thinking: 'thinking-1', agreeing: 'agreeing-1' } } as unknown as LibraryData['companion']['desktop']['visual']
    legacy.companion.desktop.videoAssets = { idle: 'idle-1', happy: 'happy-1', thinking: 'thinking-1', agreeing: 'agreeing-1', clothes_adjust: 'clothes-1' } as unknown as LibraryData['companion']['desktop']['videoAssets']
    delete legacy.companion.desktop.videoClips
    delete (legacy.settings as Partial<LibraryData['settings']>).trust

    const upgraded = normalizeLibrary(legacy)

    expect(upgraded.companion.desktop.videoClips).toEqual({ idle: ['idle-1'], celebrating: ['happy-1'], nodding: ['agreeing-1'], clothes_adjust: ['clothes-1'] })
    expect(upgraded.companion.desktop.visual).toMatchObject({ type: 'video', videos: { idle: 'idle-1', celebrating: 'happy-1', nodding: 'agreeing-1' } })
    expect(upgraded.settings.trust.externalAiProcessing).toBe(true)
    expect(upgraded.settings.trust.outboundProtection).toBe(true)
    expect(upgraded.settings.trust.outboundReviewMode).toBe('balanced')
    expect(upgraded.settings.trust.privateDictionary).toEqual([])
  })
  it('merges retired shoulder clips into stretching without losing placement or bindings', () => {
    const legacy = createSeedLibrary()
    legacy.companion.desktop.videoAssets = { shoulder_relax: 'shoulder-legacy', stretching: 'stretch' } as unknown as LibraryData['companion']['desktop']['videoAssets']
    legacy.companion.desktop.videoClips = { shoulder_relax: ['shoulder-1', 'shoulder-2'], stretching: ['stretch', 'shoulder-1'] } as unknown as LibraryData['companion']['desktop']['videoClips']
    legacy.companion.desktop.visual = { type: 'video', videos: legacy.companion.desktop.videoAssets! }
    legacy.companion.desktop.videoPlacements = { 'shoulder-1': { scale: 1.001, x: 2, y: -3 } }

    const upgraded = normalizeLibrary(legacy)
    expect(upgraded.companion.desktop.videoClips).toEqual({ stretching: ['shoulder-legacy', 'shoulder-1', 'shoulder-2', 'stretch'] })
    expect(upgraded.companion.desktop.videoAssets).not.toHaveProperty('shoulder_relax')
    expect(upgraded.companion.desktop.visual).toMatchObject({ type: 'video', clips: upgraded.companion.desktop.videoClips })
    expect(upgraded.companion.desktop.videoPlacements).toEqual(legacy.companion.desktop.videoPlacements)
    expect(normalizeLibrary(upgraded).companion.desktop.videoClips).toEqual(upgraded.companion.desktop.videoClips)
  })

  it('moves the retired excited mood into empty without dropping its points', () => {
    const legacy = createSeedLibrary()
    legacy.planner.moodEntries = [{
      id: 'legacy-excited',
      date: '2026-09-24',
      period: 'evening',
      points: { excited: 5 },
      createdAt: '2026-09-24T12:00:00.000Z',
      updatedAt: '2026-09-24T12:00:00.000Z',
    }] as unknown as LibraryData['planner']['moodEntries']

    const upgraded = normalizeLibrary(legacy)

    expect(upgraded.planner.moodEntries[0]?.points).toEqual({ empty: 5 })
  })
  it('adds an empty chapter card summary to older writing data', () => {
    const legacy = createSeedLibrary()
    delete legacy.chapters['chapter-welcome'].summary

    const upgraded = normalizeLibrary(legacy)

    expect(upgraded.chapters['chapter-welcome'].summary).toBe('')
  })

  it('pauses interrupted tasks and expires unfinished step confirmations on restart', () => {
    const library = createSeedLibrary()
    library.companion.tasks = [{
      id: 'task-restart',
      title: '重启任务',
      goal: '验证确认不会跨启动复用',
      status: 'running',
      currentStep: 0,
      steps: [{
        id: 'step-write',
        title: '写入',
        action: 'tool.call',
        status: 'running',
        failurePolicy: 'ask',
        toolName: 'todo.create',
        arguments: { title: '重启后不应自动创建' },
        confirmed: true,
        startedAt: '2026-09-28T08:00:00.000Z',
      }],
      artifacts: [],
      createdAt: '2026-09-28T08:00:00.000Z',
      updatedAt: '2026-09-28T08:00:00.000Z',
    }]

    const [task] = normalizeLibrary(library).companion.tasks

    expect(task).toMatchObject({ status: 'paused', error: expect.stringContaining('可能已经执行') })
    expect(task.steps[0]).toMatchObject({ status: 'pending', blocked: 'uncertain', confirmed: undefined, startedAt: undefined })
  })

  it('normalizes a large library within the one-second data preparation budget', () => {
    const library = createSeedLibrary()
    const base = library.chapters['chapter-welcome']
    library.chapters = Object.fromEntries(Array.from({ length: 10_000 }, (_, index) => [`chapter-${index}`, { ...base, id: `chapter-${index}`, title: `章节 ${index}` }]))
    const started = performance.now()
    const upgraded = normalizeLibrary(library)
    expect(Object.keys(upgraded.chapters)).toHaveLength(10_000)
    expect(performance.now() - started).toBeLessThan(1_000)
  })
})

describe('backup policy migration', () => {
  it('uses three-day snapshots and migrates the former default fourteen copies', () => {
    expect(createSeedLibrary().settings.backup).toMatchObject({ intervalDays: 3, retentionCount: 3 })
    const legacy = createSeedLibrary()
    delete (legacy.settings.backup as Partial<LibraryData['settings']['backup']>).intervalDays
    legacy.settings.backup.retentionCount = 14
    expect(normalizeLibrary(legacy).settings.backup).toMatchObject({ intervalDays: 3, retentionCount: 3 })
  })
  it('keeps customized retention, disabled backups and target directory', () => {
    const legacy = createSeedLibrary()
    delete (legacy.settings.backup as Partial<LibraryData['settings']['backup']>).intervalDays
    Object.assign(legacy.settings.backup, { retentionCount: 7, dailyEnabled: false, directory: 'D:\\backups' })
    expect(normalizeLibrary(legacy).settings.backup).toMatchObject({ retentionCount: 7, dailyEnabled: false, directory: 'D:\\backups', intervalDays: 3 })
  })
  it('does not remigrate a current explicit fourteen-copy policy and clamps invalid settings', () => {
    const data = createSeedLibrary()
    data.settings.backup.retentionCount = 14
    expect(normalizeLibrary(data).settings.backup.retentionCount).toBe(14)
    Object.assign(data.settings.backup, { retentionCount: 1000, intervalDays: -5 })
    expect(normalizeLibrary(data).settings.backup).toMatchObject({ retentionCount: 100, intervalDays: 1 })
  })
})

describe('pixel pet opt-in compatibility', () => {
  it('defaults to the original renderer and preserves every WebM binding when enabled', () => {
    const data = createSeedLibrary()
    const original = { type: 'video' as const, videos: { idle: 'base', listening: 'listen' }, clips: { idle: ['base', 'variant'], listening: ['listen'] } }
    data.companion.desktop.visual = original
    data.companion.desktop.videoClips = original.clips
    const upgraded = normalizeLibrary(data)
    expect(upgraded.companion.desktop.pixelPetEnabled).toBe(false)
    upgraded.companion.desktop.pixelPetEnabled = true
    const reloaded = normalizeLibrary(JSON.parse(JSON.stringify(upgraded)))
    expect(reloaded.companion.desktop.pixelPetEnabled).toBe(true)
    expect(reloaded.companion.desktop.visual).toEqual(original)
    expect(reloaded.companion.desktop.videoClips).toEqual(original.clips)
  })
})
