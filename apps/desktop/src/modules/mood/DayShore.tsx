import type { MoodEntry, MoodPeriod } from '../../domain/models'
import { moodPeriods } from './moodConfig'
import { moodGradientStyle } from './moodUtils'
import './dayShore.css'

export function DayShore({ entries, current }: { entries: MoodEntry[]; current?: MoodPeriod }) {
  return <div className="day-shore" aria-hidden="true" data-period={current}>
    {moodPeriods.map(({ id }) => {
      const entry = entries.find(item => item.period === id)
      return <span key={id} style={entry && moodGradientStyle(entry.points)} />
    })}
  </div>
}
