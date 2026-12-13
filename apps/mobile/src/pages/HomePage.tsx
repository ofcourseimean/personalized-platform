import { useState } from 'react'
import type { Records } from '@yiyu/sync'
import type { Assignment } from '../../../desktop/src/domain/assignments/types'
import type { CalendarEvent, Course, MoodEntry, TodoItem } from '../../../desktop/src/domain/models'
import { assignmentDeadlineLabel } from '../../../desktop/src/modules/planner/assignments/assignmentPresentation'
import { orderArrangements, summarizeDay } from '../../../desktop/src/modules/planner/daySummary'
import { schedulePeriods } from '../../../desktop/src/modules/planner/scheduleConstants'
import { termWeek } from '../../../desktop/src/modules/planner/plannerDates'
import { ArrowUpRight, CalendarDays, Feather, Plus } from 'lucide-react'
import { localTerm } from '../planning/localTerm'
import { rows, text } from '../data'
import { TodoCheck } from '../TodoCheck'
import { RecordForm } from '../components/RecordForm'
import { useLocalClock } from '../useLocalClock'
import { currentMoodPeriod, moodPeriods } from '../../../desktop/src/modules/mood/moodConfig'
import { MoodBlendBar } from '../../../desktop/src/modules/mood/MoodBlendBar'
import { DayShore } from '../../../desktop/src/modules/mood/DayShore'
import './homeDay.css'

export type Action = (job: () => Promise<unknown>) => Promise<void>
export function HomePage({ records, go }: {
  records: Records
  go(page: string, key?: string): void
}) {
  const clock = useLocalClock()
  const [editing, setEditing] = useState<'diary' | 'todos'>()
  const term = localTerm()
  const day = summarizeDay({
    events: rows<CalendarEvent>(records, 'calendar'),
    courses: rows<Course>(records, 'courses'),
    todos: rows<TodoItem>(records, 'todos'),
    assignments: rows<Assignment>(records, 'assignments'),
    term, now: clock,
  })
  const moods = rows<MoodEntry>(records, 'moods').filter(entry => entry.date === day.date)
  const period = currentMoodPeriod()
  const diary = records['diary/' + day.date]?.deletedAt ? undefined : records['diary/' + day.date]
  const courses = day.courses.map(course => ({
    key: 'courses/' + course.id, title: course.title, label: '第 ' + course.period + ' 节',
    end: schedulePeriods[course.period - 1]?.time.split('～')[1],
    time: schedulePeriods[course.period - 1]?.time.split('～')[0].padStart(5, '0') ?? '', note: course.location,
  }))
  const events = day.events.map(event => ({
    key: 'calendar/' + event.id, title: event.title, label: event.time || '全天',
    time: event.time ?? '', note: event.note,
  }))
  const arrangements = orderArrangements([...events, ...courses], clock)
  const [next, ...remaining] = arrangements
  const pastAssignments = day.overdueAssignments.filter(item => item.date < day.date)
  const hasToday = Boolean(next || day.pendingTodos.length || day.assignments.length)

  return <section className="home-page mobile-today">
    <header className="canvas-opening">
      <div>
        <p className="canvas-date">{clock.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}</p>
        <h1>今天，从容一点。</h1>
      </div>
    </header>
    <div className="canvas-flow">
      <section className="canvas-plans" aria-label="今日安排">
        {next && <button className="next-arrangement" onClick={() => go(next.key.split('/')[0], next.key)}>
          <span className="eyebrow">今日安排 · {next.label}</span>
          <strong>{next.title}</strong>
          {next.note && <span className="muted">{next.note}</span>}
          <ArrowUpRight size={20} />
        </button>}
        {remaining.slice(0, 5).map(item => <button className="mobile-day-line" key={item.key} onClick={() => go(item.key.split('/')[0], item.key)}>
          <small>{item.label}</small><strong>{item.title}</strong><ArrowUpRight size={15} />
        </button>)}
        {arrangements.length > 6 && <p className="footnote">今日另有 {arrangements.length - 6} 项安排。</p>}
        {courses.length > 0 && <p className="footnote">{term ? '本机学期 · 第 ' + termWeek(day.date, term) + ' 周' : '未设置本机学期，按星期显示课程。'}</p>}
        {day.assignments.length > 0 && <>
          <header className="section-heading">
            <h2>今日截止 · {day.assignments.length} 份</h2>
            <button className="text-button" onClick={() => go('assignments')}>查看作业 <ArrowUpRight size={15} /></button>
          </header>
          <div className="today-assignment-list">
            {day.assignments.slice(0, 4).map(item => <button className="today-assignment" key={item.assignment.id + '-' + item.key} onClick={() => go('assignments', 'assignments/' + item.assignment.id)}>
              <span className={'due-dot ' + (item.status === 'overdue' ? 'overdue' : '')} />
              <span className="grow">{item.assignment.title}</span>
              <small>{item.status === 'overdue' ? '已过截止 · ' : ''}{assignmentDeadlineLabel(item, clock)}</small>
            </button>)}
          </div>
        </>}
        {day.pendingTodos.length > 0 && <>
          <header className="section-heading">
            <h2>今日待办 · {day.pendingTodos.length} 项</h2>
            <button className="text-button" onClick={() => go('todos')}>查看待办 <ArrowUpRight size={15} /></button>
          </header>
          <div className="today-todos">
            {day.pendingTodos.slice(0, 4).map(todo => <article className="todo-row" key={todo.id}>
              <TodoCheck recordKey={'todos/' + todo.id} value={todo as unknown as Record<string, unknown>} disabled={false} />
              <button className="todo-title" onClick={() => go('todos', 'todos/' + todo.id)}>
                <span>{todo.title}</span>
                {todo.note && <small>{todo.note}</small>}
              </button>
            </article>)}
          </div>
        </>}
        {!hasToday && <p className="mobile-day-empty">{day.completedTodoCount ? '今天的待办已完成。' : '今天暂无安排。'}</p>}
        <div className="mobile-day-actions">
          <button className="text-button" onClick={() => setEditing('todos')}><Plus size={17} />记待办</button>
          {day.overdueTodos.length > 0 && <button className="text-button" onClick={() => go('todos')}>逾期待办 {day.overdueTodos.length}</button>}
          {day.unscheduledTodos.length > 0 && <button className="text-button" onClick={() => go('todos')}>未安排 {day.unscheduledTodos.length}</button>}
          {pastAssignments.length > 0 && <button className="text-button" onClick={() => go('assignments')}>逾期作业 {pastAssignments.length}</button>}
        </div>
      </section>
      <section className="day-painting" aria-label="今日心情">
        <header>
          <h2>今日心情</h2>
          <button className="text-button" onClick={() => go('moods')}>记录心情 <ArrowUpRight size={14}/></button>
        </header>
        <DayShore entries={moods} current={period} />
        <div className="painted-hours">
          {moodPeriods.map(item => {
            const saved = moods.find(entry => entry.period === item.id)
            return <button key={item.id} aria-label={item.label + (saved ? '，修改心情' : '，记录心情')} aria-current={period === item.id ? 'time' : undefined}
              onClick={() => go('moods', 'moods/' + day.date + '-' + item.id)}>
              <span>{item.label}{period === item.id && <em>此刻</em>}</span>
              {saved ? <MoodBlendBar points={saved.points} /> : <Plus size={14}/>}
            </button>
          })}
        </div>
      </section>
      <section className="canvas-keepsake" aria-label="今天的日记">
        <header>
          <h2>{text(diary?.title) || '留一笔'}</h2>
          <button className="text-button" onClick={() => setEditing('diary')}><Feather size={15}/>{diary ? '继续写今天的日记' : '写日记'}</button>
        </header>
        {diary && text(diary.content) && <details><summary>日记预览</summary><p>{text(diary.content).slice(0, 100)}</p></details>}
        <footer>
          <button className="text-button" onClick={() => go('diary')}>翻开日记册 <ArrowUpRight size={15}/></button>
        </footer>
      </section>
    </div>
    <footer className="today-footer">
      <button className="text-button" onClick={() => go('calendar')}><CalendarDays size={16} /> 日历</button>
      <button className="text-button" onClick={() => go('courses')}>完整课表 ↗</button>
    </footer>
    {editing && <RecordForm collection={editing} records={records} recordKey={editing === 'diary' && diary ? 'diary/' + day.date : undefined} initialDate={day.date} close={() => setEditing(undefined)} />}
  </section>
}
