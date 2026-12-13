import { BookOpen, CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { Course, CourseDay, CoursePeriod } from '../../domain/models'
import { formatLocalDate } from '../../domain/localDate'
import { useLibraryStore } from '../../state/useLibraryStore'
import { calendarDates, courseOccursOn, dayNumber, isTodoCompletedOn, quotaTodoProgress, recurringTodoOccursOn, termWeek } from './plannerDates'
import { groupByDate } from './daySummary'
import { scheduleDays, schedulePeriods, scheduleShortDays } from './scheduleConstants'
import { MoodBlendBar } from '../mood/MoodBlendBar'
import { MoodDaySummary } from '../mood/MoodDaySummary'
import { MoodStats } from '../mood/MoodStats'
import { moodPeriods } from '../mood/moodConfig'
import { assignmentOccurrences } from '../../domain/assignments/dates'
import { AssignmentAgenda, AssignmentCalendarMarker } from './assignments/AssignmentLinks'
import { usePlanningClock } from './assignments/usePlanningClock'

type CourseDraft = Omit<Course, 'id'>
const emptyCourse = (): CourseDraft => ({ title: '', day: 1, period: 1, teacher: '', location: '', weeks: '全周', note: '' })

export function CalendarScheduleView() {
  const { data, addCourse, updateCourse, deleteCourse, addCalendarEvent, deleteCalendarEvent, openDiary, openAgentDestination } = useLibraryStore()
  const today = formatLocalDate()
  const [mode, setMode] = useState<'calendar' | 'schedule'>('calendar')
  const [date, setDate] = useState(today)
  const [month, setMonth] = useState(() => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), 1, 12) })
  const [eventTitle, setEventTitle] = useState('')
  const [eventTime, setEventTime] = useState('')
  const [editingId, setEditingId] = useState<string>()
  const [course, setCourse] = useState<CourseDraft>(emptyCourse)
  const selectedDay = dayNumber(date)
  const selectedWeek = termWeek(date, data.planner.term)
  const currentWeek = termWeek(today, data.planner.term)
  const dayCourses = useMemo(() => data.planner.courses.filter((item) => courseOccursOn(item, date, data.planner.term)).sort((a, b) => a.period - b.period), [data.planner.courses, data.planner.term, date])
  const selectedTodos = data.planner.todos.filter((todo) => recurringTodoOccursOn(todo, date, data.planner.holidayDates ?? []))
  const eventsByDate = useMemo(() => groupByDate(data.planner.calendarEvents), [data.planner.calendarEvents])
  const moodsByDate = useMemo(() => groupByDate(data.planner.moodEntries), [data.planner.moodEntries])
  const diaryByDate = useMemo(() => new Map(data.planner.diaryEntries.map(entry => [entry.date, entry])), [data.planner.diaryEntries])
  const selectedEvents = [...(eventsByDate.get(date) ?? [])].sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''))
  const selectedMoods = moodsByDate.get(date) ?? []
  const editSelectedMood = date <= today
    ? () => openAgentDestination({ destination: 'home', section: 'mood', date })
    : undefined
  const storedEntry = diaryByDate.get(date)
  const monthDates = calendarDates(month)
  const now = usePlanningClock()
  const through = formatLocalDate(monthDates.at(-1)!)
  const deadlines = useMemo(() => groupByDate(assignmentOccurrences(data.planner.assignments ?? [], now, through)), [data.planner.assignments, now, through])

  useEffect(() => {
    const navigation = data.session.agentNavigation
    if (navigation?.destination !== 'calendar.day' && navigation?.destination !== 'calendar.schedule') return
    setMode(navigation.destination === 'calendar.schedule' ? 'schedule' : 'calendar')
    if (navigation.destination === 'calendar.schedule' && navigation.targetId) {
      const target = data.planner.courses.find(item => item.id === navigation.targetId)
      if (target) editCourse(target)
    }
    if (navigation.date) chooseDate(navigation.date)
  // chooseDate only wraps local state setters; navigation id represents a new explicit command.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.session.agentNavigation?.id])

  const chooseDate = (value: string) => { setDate(value); const picked = new Date(`${value}T12:00:00`); setMonth(new Date(picked.getFullYear(), picked.getMonth(), 1, 12)) }
  const submitEvent = (event: FormEvent) => { event.preventDefault(); if (!eventTitle.trim()) return; addCalendarEvent({ title: eventTitle, date, time: eventTime || undefined }); setEventTitle(''); setEventTime('') }
  const submitCourse = (event: FormEvent) => { event.preventDefault(); if (!course.title.trim()) return; const value = { ...course, title: course.title.trim() }; if (editingId) updateCourse(editingId, value); else addCourse(value); setEditingId(undefined); setCourse(emptyCourse()) }
  const editCourse = (item: Course) => { setEditingId(item.id); setCourse({ title: item.title, day: item.day, period: item.period, teacher: item.teacher, location: item.location, weeks: item.weeks, note: item.note }) }

  return <main className="planner-view scroll-view"><header className="page-header planner-header"><div><p className="eyebrow">日常与节奏</p><h1>日历与课表</h1><p>选中一天，查看当天的日程、课程和待办。</p></div><div className="planner-heading-actions"><span className="term-badge">{currentWeek ? `本周 · 第 ${currentWeek} / ${data.planner.term.totalWeeks} 周` : `共 ${data.planner.term.totalWeeks} 周`}</span><div className="planner-tabs"><button className={mode === 'calendar' ? 'active' : ''} onClick={() => setMode('calendar')}><CalendarDays size={15} />日历</button><button className={mode === 'schedule' ? 'active' : ''} onClick={() => setMode('schedule')}><CalendarDays size={15} />课表</button></div></div></header>
    {mode === 'calendar' && <div className="calendar-layout"><section className="month-card"><header><button aria-label="上个月" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1, 12))}><ChevronLeft size={17} /></button><h2>{month.getFullYear()} 年 {month.getMonth() + 1} 月</h2><button onClick={() => { const now = new Date(); setMonth(new Date(now.getFullYear(), now.getMonth(), 1, 12)); setDate(today) }}>今天</button><button aria-label="下个月" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1, 12))}><ChevronRight size={17} /></button></header><div className="month-grid">{scheduleShortDays.map((day) => <strong className="month-weekday" key={day}>周{day}</strong>)}{monthDates.map((item) => { const key = formatLocalDate(item); const events = eventsByDate.get(key) ?? []; const diary = diaryByDate.has(key); const moods = moodsByDate.get(key) ?? []; return <button className={`${item.getMonth() === month.getMonth() ? '' : 'outside '} ${key === date ? 'selected' : ''}`} key={key} aria-current={key === today ? 'date' : undefined} aria-pressed={key === date} onClick={() => chooseDate(key)}><span>{item.getDate()}</span>{moods.length > 0 && <span className="calendar-mood-bands" aria-label={`记录了 ${moods.length} 个时段`}>{moodPeriods.map((period) => { const entry = moods.find((item) => item.period === period.id); return entry ? <MoodBlendBar compact points={entry.points} key={period.id} /> : null })}</span>}<div className="calendar-event-preview">{events.slice(0, 2).map((entry) => <i key={entry.id}>{entry.time && `${entry.time} `}{entry.title}</i>)}{events.length > 2 && <i>另有 {events.length - 2} 项</i>}{diary && <i className="diary-marker">有日记</i>}<AssignmentCalendarMarker items={deadlines.get(key) ?? []} /></div></button> })}</div></section><aside className="calendar-agenda"><header><span>{date}</span><h2>{scheduleDays[selectedDay - 1]}</h2><small>{selectedWeek ? `第 ${selectedWeek} / ${data.planner.term.totalWeeks} 周` : '学期时间之外'}</small></header><MoodDaySummary entries={selectedMoods} onEdit={editSelectedMood} /><MoodStats entries={data.planner.moodEntries} referenceDate={formatLocalDate(month)} range="month" /><h3>日程事务</h3><form className="calendar-event-form" onSubmit={submitEvent}><input value={eventTitle} onChange={(event) => setEventTitle(event.target.value)} placeholder="添加会议、考试或约会…" /><div><input aria-label="事务时间" type="time" value={eventTime} onChange={(event) => setEventTime(event.target.value)} /><button type="submit" disabled={!eventTitle.trim()}><CalendarPlus size={14} />添加</button></div></form>{selectedEvents.map((event) => <article className="calendar-event" key={event.id}><span>{event.time || '全天'}</span><strong>{event.title}</strong><button aria-label="删除事务" onClick={() => deleteCalendarEvent(event.id)}><Trash2 size={13} /></button></article>)}{selectedEvents.length === 0 && <p>还没有日程事务</p>}<h3>课程</h3>{dayCourses.map((item) => <article key={item.id}><span>{schedulePeriods[item.period - 1].time}</span><strong>{item.title}</strong><small>{[item.teacher, item.location].filter(Boolean).join(' · ')}</small></article>)}{dayCourses.length === 0 && <p>{selectedWeek ? '没有固定课程' : '当前日期不在本学期内'}</p>}<AssignmentAgenda items={deadlines.get(date) ?? []} now={now} /><h3>待办</h3>{selectedTodos.map((todo) => <article key={todo.id} className={isTodoCompletedOn(todo, date) ? 'done' : ''}><strong>{todo.title}</strong><small>{todo.repeat === 'quota' ? `${quotaTodoProgress(todo, date).periodLabel} /` : todo.repeat === 'daily' ? '每日' : todo.repeat === 'weekly' || todo.repeat === 'weekdays' ? '每周重复' : '当天事项'}</small></article>)}{selectedTodos.length === 0 && <p>没有当天待办</p>}<button className="ghost-button agenda-journal" onClick={() => openDiary(date)}><BookOpen size={14} />{storedEntry ? '打开这天的日记' : '写这天的日记'}</button></aside></div>}
    {mode === 'schedule' && <div className="schedule-layout"><section className="schedule-board"><div className="schedule-grid"><div className="schedule-corner" />{scheduleDays.map((day) => <div className="schedule-day" key={day}>{day}</div>)}{schedulePeriods.flatMap((period) => [<div className="schedule-period" key={`p-${period.id}`}><strong>{period.label}</strong><span>{period.time}</span></div>, ...scheduleDays.map((_, index) => <div className="schedule-cell" key={`${period.id}-${index + 1}`}>{data.planner.courses.filter((item) => item.period === period.id && item.day === index + 1).map((item) => <button key={item.id} onClick={() => editCourse(item)}><strong>{item.title}</strong><span>{[item.teacher, item.note, item.weeks, item.location].filter(Boolean).join('；')}</span></button>)}</div>)])}</div></section><form className="course-editor" onSubmit={submitCourse}><h2>{editingId ? '编辑课程' : '添加课程'}</h2><label>课程名称<input value={course.title} onChange={(event) => setCourse({ ...course, title: event.target.value })} /></label><div><label>星期<select value={course.day} onChange={(event) => setCourse({ ...course, day: Number(event.target.value) as CourseDay })}>{scheduleDays.map((day, index) => <option value={index + 1} key={day}>{day}</option>)}</select></label><label>节次<select value={course.period} onChange={(event) => setCourse({ ...course, period: Number(event.target.value) as CoursePeriod })}>{schedulePeriods.map((item) => <option value={item.id} key={item.id}>{item.label}</option>)}</select></label></div><label>教师<input value={course.teacher} onChange={(event) => setCourse({ ...course, teacher: event.target.value })} /></label><label>地点<input value={course.location} onChange={(event) => setCourse({ ...course, location: event.target.value })} /></label><label>周次<input value={course.weeks} onChange={(event) => setCourse({ ...course, weeks: event.target.value })} placeholder="全周、1-11周、单周…" /></label><label>性质/备注<textarea value={course.note} onChange={(event) => setCourse({ ...course, note: event.target.value })} rows={2} /></label><div className="course-actions"><button className="primary-button" type="submit">{editingId ? <Pencil size={14} /> : <Plus size={14} />}{editingId ? '保存修改' : '加入课表'}</button>{editingId && <><button className="ghost-button" type="button" onClick={() => { setEditingId(undefined); setCourse(emptyCourse()) }}>取消</button><button className="danger-button" type="button" onClick={() => { deleteCourse(editingId); setEditingId(undefined); setCourse(emptyCourse()) }}><Trash2 size={14} />删除</button></>}</div></form></div>}
  </main>
}
