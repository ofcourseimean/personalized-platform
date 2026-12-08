import { Pencil } from 'lucide-react'
import type { MoodEntry } from '../../domain/models'
import { MoodBlendBar } from './MoodBlendBar'
import { moodPeriods } from './moodConfig'
import { moodSummary } from './moodUtils'

export function MoodDaySummary({ entries, onEdit }: { entries: MoodEntry[]; onEdit?: () => void }) {
  return (
    <section className="mood-day-summary">
      <h3>心情</h3>
      {moodPeriods.map((period) => {
        const entry = entries.find((item) => item.period === period.id)
        return <div className={entry ? 'recorded' : ''} key={period.id}><span>{period.label}</span>{entry ? <><MoodBlendBar compact points={entry.points} /><small>{moodSummary(entry.points)}</small>{entry.note && <p>{entry.note}</p>}</> : <small>未记录</small>}</div>
      })}
      {onEdit && <button type="button" className="mood-edit-date" onClick={onEdit}>
        <Pencil size={13} />{entries.length ? '编辑这天的心情' : '记录这天的心情'}
      </button>}
    </section>
  )
}
