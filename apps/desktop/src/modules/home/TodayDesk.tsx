import { CalendarDays, Circle, Feather, ListTodo, Plus } from 'lucide-react'
import { useLibraryStore } from '../../state/useLibraryStore'
import { orderArrangements, summarizeDay } from '../planner/daySummary'
import { quotaTodoProgress } from '../planner/plannerDates'
import { AssignmentLink } from '../planner/assignments/AssignmentLinks'
import { schedulePeriods } from '../planner/scheduleConstants'

export function TodayDesk({ now, writingEnabled }: { now: Date; writingEnabled: boolean }) {
  const { data, navigate, openDiary, openAgentDestination, toggleTodoForDate, recordTodoCompletion, removeTodoCompletion } = useLibraryStore()
  const { planner } = data
  const day = summarizeDay({ events: planner.calendarEvents, courses: planner.courses, todos: planner.todos, assignments: planner.assignments ?? [], term: planner.term, holidays: planner.holidayDates, now })
  const arrangements = orderArrangements([
    ...day.events.map(event => ({ key: `event:${event.id}`, time: event.time || '', meta: event.time || '全天', title: event.title, open: () => openAgentDestination({ destination: 'calendar.day', date: day.date }) })),
    ...day.courses.map(course => ({ key: `course:${course.id}`, time: schedulePeriods[course.period - 1]?.time.split('～')[0] ?? '',
      end: schedulePeriods[course.period - 1]?.time.split('～')[1], meta: schedulePeriods[course.period - 1]?.label ?? `第 ${course.period} 节`, title: course.title, open: () => openAgentDestination({ destination: 'calendar.schedule', targetId: course.id }) })),
  ], now)
  const toggleTodo = (todo: typeof day.pendingTodos[number]) => {
    if (todo.repeat === 'quota') {
      const progress = quotaTodoProgress(todo, day.date)
      const latest = progress.completions.at(-1)
      if (progress.reached && latest) removeTodoCompletion(todo.id, latest.id)
      else recordTodoCompletion(todo.id)
    } else toggleTodoForDate(todo.id, day.date)
  }
  const overdueToday = new Set(day.assignments.map(item => `${item.assignment.id}:${item.key}`))
  const pastAssignments = day.overdueAssignments.filter(item => !overdueToday.has(`${item.assignment.id}:${item.key}`))
  const hasToday = Boolean(arrangements.length || day.pendingTodos.length || day.assignments.length)
  return <section className="home-day" aria-label="今日安排">
    {arrangements.length > 0 && <section className="home-day-group">
      <header><h2>安排 <span>{arrangements.length}</span></h2><button className="home-day-link" onClick={() => navigate('calendar')}><CalendarDays size={15} />日历与课表</button></header>
      {arrangements.slice(0, 4).map(item => <button className="home-day-row" key={item.key} onClick={item.open}><small>{item.meta}</small><strong>{item.title}</strong></button>)}
    </section>}
    {day.pendingTodos.length > 0 && <section className="home-day-group">
      <header><h2>待办 <span>{day.pendingTodos.length}</span></h2><button className="home-day-link" onClick={() => navigate('todos')}>查看待办</button></header>
      {day.pendingTodos.slice(0, 4).map(todo => <button className="home-day-row" key={todo.id} onClick={() => toggleTodo(todo)}><Circle size={15} /><strong>{todo.title}</strong></button>)}
    </section>}
    {day.assignments.length > 0 && <section className="home-day-group">
      <header><h2>今日截止 <span>{day.assignments.length}</span></h2></header>
      <div className="today-assignment-list">{day.assignments.slice(0, 4).map(item => <AssignmentLink key={`${item.assignment.id}:${item.key}`} item={item} now={now} />)}</div>
    </section>}
    {!hasToday && <p className="home-day-empty">{day.completedTodoCount ? '今天的待办已完成。' : '今天暂无安排。'}</p>}
    <footer className="home-day-actions">
      {writingEnabled && <button className="home-day-link" onClick={() => openDiary(day.date)}><Feather size={15} />留一笔</button>}
      <button className="home-day-link" onClick={() => navigate('todos')}><Plus size={15} />记待办</button>
      {day.overdueTodos.length > 0 && <button className="home-day-link secondary" onClick={() => openAgentDestination({ destination: 'todos', filter: 'all' })}><ListTodo size={15} />逾期待办 {day.overdueTodos.length}</button>}
      {day.unscheduledTodos.length > 0 && <button className="home-day-link secondary" onClick={() => openAgentDestination({ destination: 'todos', filter: 'all' })}>未安排 {day.unscheduledTodos.length}</button>}
      {pastAssignments.length > 0 && <button className="home-day-link secondary" onClick={() => openAgentDestination({ destination: 'todos', section: 'assignments' })}>逾期作业 {pastAssignments.length}</button>}
    </footer>
  </section>
}
