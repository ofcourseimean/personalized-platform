import { Pencil } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { MoodEntry, MoodKind, MoodPeriod, MoodPoints } from '../../domain/models'
import { formatLocalDate } from '../../domain/localDate'
import { moodCatalog, moodPeriods } from './moodConfig'
import { MoodBlendBar } from './MoodBlendBar'
import { moodSummary } from './moodUtils'
import { useLibraryStore } from '../../state/useLibraryStore'
import { ReflectionVisualizations } from './visualizations/ReflectionVisualizations'

import { availableSlots, datesFor, shiftReflectionDate, type ReflectionRange } from './moodReflectionDates'
type DetailMode = 'day' | 'range'

function totalsFor(entries: MoodEntry[]) {
  return entries.reduce<MoodPoints>((totals, entry) => {
    Object.entries(entry.points).forEach(([kind, count]) => {
      totals[kind as MoodKind] = (totals[kind as MoodKind] ?? 0) + (count ?? 0)
    })
    return totals
  }, {})
}

function PeriodCell({ entry }: { entry?: MoodEntry }) {
  return entry
    ? <MoodBlendBar compact points={entry.points} />
    : <span className="mood-reflection-empty" aria-label="未记录" />
}

interface MoodStatsProps {
  entries: MoodEntry[]
  referenceDate: string
  range?: ReflectionRange
  onEditDate?: (date: string) => void
}

export function MoodStats({ entries, referenceDate, range, onEditDate }: MoodStatsProps) {
  if (range) return null
  return <MoodReflection entries={entries} referenceDate={referenceDate} onEditDate={onEditDate} />
}

function MoodReflection({ entries, referenceDate, onEditDate }: Omit<MoodStatsProps, 'range'>) {
  const navigation = useLibraryStore((state) => state.data.session.agentNavigation)
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const [range, setRange] = useState<ReflectionRange>('month')
  const [anchorDate, setAnchorDate] = useState(referenceDate)
  const [selectedDate, setSelectedDate] = useState(referenceDate)
  const [detailMode, setDetailMode] = useState<DetailMode>('day')
  const [detailExpanded, setDetailExpanded] = useState(false)
  useEffect(() => {
    if (navigation?.destination !== 'mood.reflection') return
    if (navigation.range === 'week' || navigation.range === 'month') setRange(navigation.range)
    if (navigation.date) { setAnchorDate(navigation.date); setSelectedDate(navigation.date) }
    setDetailMode('day')
    setDetailExpanded(true)
    if (detailsRef.current) detailsRef.current.open = true
  }, [navigation?.id, navigation?.destination, navigation?.range, navigation?.date])
  const stats = useMemo(() => {
    const dates = datesFor(anchorDate, range)
    const dateSet = new Set(dates)
    const selected = entries.filter((entry) => dateSet.has(entry.date))
    const totals = totalsFor(selected)
    const totalPoints = Object.values(totals).reduce((sum, count) => sum + (count ?? 0), 0)
    const composition = moodCatalog
      .map((mood) => ({ ...mood, count: totals[mood.id] ?? 0 }))
      .filter((mood) => mood.count)
      .sort((a, b) => b.count - a.count)
    const byPeriod = Object.fromEntries(moodPeriods.map((period) => [
      period.id,
      totalsFor(selected.filter((entry) => entry.period === period.id)),
    ])) as Record<MoodPeriod, MoodPoints>
    const byPeriodCount = Object.fromEntries(moodPeriods.map((period) => [
      period.id,
      selected.filter((entry) => entry.period === period.id).length,
    ])) as Record<MoodPeriod, number>
    return { dates, selected, totals, totalPoints, composition, byPeriod, byPeriodCount, expected: availableSlots(dates) }
  }, [entries, range, anchorDate])

  const entryFor = (date: string, period: MoodPeriod) => stats.selected.find((entry) => entry.date === date && entry.period === period)
  const activeDate = stats.dates.includes(selectedDate) ? selectedDate : anchorDate
  const activeDateLabel = new Date(`${activeDate}T12:00:00`).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })
  const chooseDate = (date: string) => { setSelectedDate(date); setDetailMode('day'); setDetailExpanded(true) }
  const chooseAnchor = (date: string) => { setAnchorDate(date); setSelectedDate(date); setDetailMode('day'); setDetailExpanded(false) }
  const chooseRange = (nextRange: ReflectionRange) => { setRange(nextRange); chooseAnchor(activeDate) }
  const today = formatLocalDate()
  const isCurrent = stats.dates.includes(today)
  const rangeLabel = range === 'week' ? (isCurrent ? '本周' : '所选周') : (isCurrent ? '本月' : '所选月')
  const weekLabel = `${stats.dates[0].replaceAll('-', '/')} — ${stats.dates.at(-1)!.replaceAll('-', '/')}`
  const chooseMonth = (month: string) => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > today.slice(0, 7) || month.startsWith('0000')) return
    chooseAnchor(`${month}-01`)
  }
  const firstWeekday = new Date(`${stats.dates[0]}T12:00:00`).getDay()
  const monthOffset = firstWeekday === 0 ? 7 : firstWeekday

  function renderDetails(trend: boolean) {
    if (!stats.selected.length) return null

    const mode = trend ? 'range' : detailMode
    const summary = trend ? `查看${rangeLabel}时段汇总` : `查看${activeDateLabel}的原始记录`
    return (
      <details
        key={trend ? 'trend-summary' : 'reflection-details'}
        className="mood-day-detail"
        open={trend ? undefined : detailExpanded}
        onToggle={trend ? undefined : (event) => setDetailExpanded(event.currentTarget.open)}
        aria-label={trend ? `${rangeLabel}时段汇总` : `${activeDateLabel}早中晚心情详情`}
      >
        <summary>{summary}</summary>
        {!trend && (
          <header>
            <span>{mode === 'day' ? activeDateLabel : `${rangeLabel}时段汇总`}</span>
            <div className="mood-detail-switch">
              <button type="button" className={mode === 'day' ? 'active' : ''} aria-pressed={mode === 'day'} onClick={() => setDetailMode('day')}>当日</button>
              <button type="button" className={mode === 'range' ? 'active' : ''} aria-pressed={mode === 'range'} onClick={() => setDetailMode('range')}>{rangeLabel}汇总</button>
            </div>
          </header>
        )}
        <div className="mood-period-stats">
          {moodPeriods.map((period) => {
            const entry = entryFor(activeDate, period.id)
            const points = mode === 'day' ? entry?.points : stats.byPeriod[period.id]
            const total = stats.byPeriodCount[period.id]
            const hasRecord = mode === 'day' ? Boolean(entry) : total > 0
            return (
              <div key={period.id}>
                <span>{period.label}</span>
                {hasRecord && points ? <MoodBlendBar compact points={points} /> : <span className="mood-reflection-empty" />}
                <small>{hasRecord && points ? moodSummary(points) : '未记录'}</small>
                {mode === 'day' && entry?.note && <p>{entry.note}</p>}
                {mode === 'range' && hasRecord && <p>已记录 {total} 次</p>}
              </div>
            )
          })}
        </div>
      </details>
    )
  }

  return (
    <details className="mood-stats" ref={detailsRef}>
      <summary><span>情绪回望</span><strong>看看情绪如何经过这一段时间</strong></summary>
      <div className="mood-stats-body">
        <header className="mood-reflection-header">
          <div className="mood-range-switch" aria-label="选择情绪回望范围">
            <button type="button" className={range === 'week' ? 'active' : ''} aria-pressed={range === 'week'} onClick={() => chooseRange('week')}>按周</button>
            <button type="button" className={range === 'month' ? 'active' : ''} aria-pressed={range === 'month'} onClick={() => chooseRange('month')}>按月</button>
          </div>
          <span>已记录 {stats.selected.length} / {stats.expected} 个可记录时段</span>
        </header>

        <nav className="mood-history-navigation" aria-label="情绪回望时间">
          <div>
            <button type="button" aria-label={range === 'week' ? '上一周' : '上个月'} onClick={() => chooseAnchor(shiftReflectionDate(anchorDate, range, -1))}>‹</button>
            {range === 'month'
              ? <input type="month" aria-label="选择回望月份" value={anchorDate.slice(0, 7)} max={today.slice(0, 7)} onChange={(event) => chooseMonth(event.target.value)} />
              : <span>{weekLabel}</span>}
            <button type="button" aria-label={range === 'week' ? '下一周' : '下个月'} disabled={stats.dates.at(-1)! >= today} onClick={() => chooseAnchor(shiftReflectionDate(anchorDate, range, 1))}>›</button>
          </div>
          <button type="button" disabled={isCurrent} onClick={() => chooseAnchor(today)}>回到{range === 'week' ? '本周' : '本月'}</button>
        </nav>

        <ReflectionVisualizations dates={stats.dates} entries={entries} activeDate={activeDate} onChooseDate={chooseDate} renderDetails={renderDetails}>
        {stats.selected.length ? <>
          <section className="mood-overall-tone" aria-label={`${rangeLabel}情绪底色`}>
            <div><span>{rangeLabel}情绪底色</span><small>{moodSummary(stats.totals)}</small></div>
            <MoodBlendBar points={stats.totals} />
          </section>

          {range === 'week' ? <section className="mood-week-tapestry" aria-label={`${rangeLabel}早中晚情绪织带`}>
            <span />
            {stats.dates.map((date) => <button type="button" className={date === activeDate ? 'mood-week-day selected' : 'mood-week-day'} aria-label={`查看 ${date} 的心情`} aria-pressed={date === activeDate} key={date} onClick={() => chooseDate(date)}>{new Date(`${date}T12:00:00`).toLocaleDateString('zh-CN', { weekday: 'short' }).replace('周', '')}</button>)}
            {moodPeriods.map((period) => <div className="mood-week-row" key={period.id}>
              <b>{period.label}</b>
              {stats.dates.map((date) => <button type="button" className={date === activeDate ? 'mood-week-cell selected' : 'mood-week-cell'} aria-label={`查看 ${date} ${period.label}的心情`} aria-pressed={date === activeDate} key={date} onClick={() => chooseDate(date)}><PeriodCell entry={entryFor(date, period.id)} /></button>)}
            </div>)}
          </section> : <section className="mood-month-calendar" aria-label={`${rangeLabel}情绪日历`}>
            {['一', '二', '三', '四', '五', '六', '日'].map((day) => <strong key={day}>{day}</strong>)}
            {stats.dates.map((date, index) => {
              const dayEntries = stats.selected.filter((entry) => entry.date === date)
              const isFuture = date > formatLocalDate()
              return <button type="button" className={`${isFuture ? 'future ' : ''}${date === activeDate ? 'selected' : ''}`} style={index === 0 ? { gridColumnStart: monthOffset } : undefined} title={dayEntries.length ? `${date}：${dayEntries.length} 个时段` : date} aria-label={`查看 ${date} 的心情`} aria-pressed={date === activeDate} key={date} onClick={() => chooseDate(date)}>
                <span>{Number(date.slice(-2))}</span>
                <i>{moodPeriods.map((period) => <PeriodCell entry={entryFor(date, period.id)} key={period.id} />)}</i>
              </button>
            })}
          </section>}

          <section className="mood-composition">
            <header><span>情绪构成</span><small>按五枚心情点累计</small></header>
            {stats.composition.map((mood) => {
              const share = Math.round((mood.count / stats.totalPoints) * 100)
              return <div style={{ '--mood-color': mood.color, '--mood-share': `${share}%` } as CSSProperties} key={mood.id}>
                <span><i />{mood.label}</span><b>{share}%</b><em />
              </div>
            })}
          </section>

        </> : <p>这个范围内还没有心情记录。</p>}
        </ReflectionVisualizations>
        {onEditDate && activeDate <= today && <button type="button" className="mood-edit-date" onClick={() => onEditDate(activeDate)}>
          <Pencil size={13} />编辑 {activeDateLabel}的心情
        </button>}
      </div>
    </details>
  )
}
