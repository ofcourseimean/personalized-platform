import { useMemo, useState } from 'react'
import type { Records } from '@yiyu/sync'
import type {
  Assignment,
  AssignmentOccurrence,
} from '../../../desktop/src/domain/assignments/types'
import type { CalendarEvent, Course, TodoItem } from '../../../desktop/src/domain/models'
import {
  assignmentDeadlineLabel,
  assignmentOverview,
} from '../../../desktop/src/modules/planner/assignments/assignmentPresentation'
import { rows, today, todoVisible } from '../data'
import { modify, update } from '../repository'
import { TodoCheck } from '../TodoCheck'
import { RecordForm } from '../components/RecordForm'
import type { Action } from './HomePage'
import { CourseSchedule } from '../planning/CourseSchedule'
import { CalendarAgenda } from '../planning/CalendarAgenda'
import { isTodoCompletedOn } from '../../../desktop/src/modules/planner/plannerDates'
export function PlannerPage({
  records,
  initial,
  action,
  target,
}: {
  records: Records
  initial: string
  action: Action
  target?: string
}) {
  const tab = initial === 'planner' ? 'todos' : initial
  const [editing, setEditing] = useState<{ collection: string; key?: string } | undefined>(() =>
    target &&
    records[target] &&
    ['todos', 'assignments', 'calendar', 'courses'].includes(target.split('/')[0])
      ? { collection: target.split('/')[0], key: target }
      : undefined,
  )
  const [date, setDate] = useState(() => target?.startsWith('calendar/') && typeof records[target]?.date === 'string' ? records[target].date : today()),
    [month, setMonth] = useState(() => new Date(date + 'T12:00:00'))
  const [todoFilter, setTodoFilter] = useState<'pending' | 'done' | 'all'>('pending')
  const todos = rows<TodoItem>(records, 'todos').filter((todo) => todoVisible(todo, today()))
  const assignments = rows<Assignment>(records, 'assignments'),
    overview = assignmentOverview(assignments)
  const appointments = useMemo(() => rows<CalendarEvent>(records, 'calendar'), [records])
  const courses = rows<Course>(records, 'courses').sort(
    (a, b) => a.day - b.day || a.period - b.period,
  )
  const remove = (key: string) => {
    if (confirm('移除这份记录？删除会同步到其他设备。')) void action(() => update(key, null))
  }
  const submission = (item: AssignmentOccurrence) =>
    action(() =>
      modify(`assignments/${item.assignment.id}`, (current) => {
        const periods = { ...(current.periods as Assignment['periods']) },
          period = { ...periods[item.key] }
        if (period.submittedAt) delete period.submittedAt
        else period.submittedAt = new Date().toISOString()
        periods[item.key] = period
        return { ...current, periods }
      }),
    )
  const assignmentCard = (item: AssignmentOccurrence) => (
    <article className="assignment-card paper-card" key={`${item.assignment.id}-${item.key}`}>
      <div className="deadline-stamp">
        <span>{item.date.slice(5, 7)}月</span>
        <strong>{item.date.slice(8)}</strong>
      </div>
      <div>
        <small>
          {item.status === 'overdue' ? '已过截止 · ' : ''}
          {assignmentDeadlineLabel(item)}
        </small>
        <h3>{item.assignment.subject || item.assignment.title}</h3>
        {item.assignment.subject && item.assignment.title !== item.assignment.subject && <p>{item.assignment.title}</p>}
        {item.assignment.note && <p>{item.assignment.note}</p>}
        <button onClick={() => void submission(item)}>
          {item.submittedAt ? '撤回已交标记' : '标记已交'}
        </button>
      </div>
    </article>
  )
  return (
    <section className={'planner-page planner-' + tab}>
      <header className="planner-page-heading">
        <div><p className="eyebrow">{tab === 'courses' ? '一周，尽收眼底' : '让要紧的事，各归其位'}</p><h1>
          {tab === 'todos'
            ? '留给今天'
            : tab === 'assignments'
              ? '本周与单次截止'
              : tab === 'calendar'
                ? '日历安排'
                : '这一周的课'}
        </h1></div>
        <button className="primary" onClick={() => setEditing({ collection: tab })}>
          ＋ {tab === 'assignments' ? '记作业' : tab === 'courses' ? '添加课程' : tab === 'calendar' ? '记日程' : '记待办'}
        </button>
      </header>
      {tab === 'todos' && (
        <div className="paper-card">
          <div className="segments" aria-label="待办筛选">{([['pending', '待完成'], ['done', '已完成'], ['all', '全部']] as const).map(([id, label]) => <button key={id} aria-pressed={todoFilter === id} onClick={() => setTodoFilter(id)}>{label}</button>)}</div>
          {!todos.length && <p className="empty">先留下一件想做的小事。</p>}
          <div className="todo-entries">
          {todos.filter(todo => todoFilter === 'all' || isTodoCompletedOn(todo, today()) === (todoFilter === 'done')).map((todo) => (
            <article className="todo-row" key={todo.id}>
              <TodoCheck
                recordKey={`todos/${todo.id}`}
                value={todo as unknown as Record<string, unknown>}
                disabled={false}
              />
              <div className="grow">
                <h3>{todo.title}</h3>
                <small>
                  {todo.repeat && todo.repeat !== 'none' ? '周期待办 · ' : ''}
                  {todo.dueDate ?? ''}
                </small>
                {todo.note && <p>{todo.note}</p>}
              </div>
              <button
                aria-label={`编辑${todo.title}`}
                className="text-button"
                onClick={() => setEditing({ collection: 'todos', key: `todos/${todo.id}` })}
              >
                编辑
              </button>
              <button className="text-button" onClick={() => remove(`todos/${todo.id}`)}>
                移除
              </button>
            </article>
          ))}
          </div>
        </div>
      )}
      {tab === 'assignments' && (
        <>
          <div className="assignment-columns">
          <section aria-label="本周待交作业">
          <h3>这周还没交</h3>
          {overview.weekly.length ? (
            overview.weekly.map(assignmentCard)
          ) : (
            <p className="empty small-empty">本周没有待交的周作业。</p>
          )}
          </section>
          <section aria-label="单次截止作业">
          <h3>单次截止</h3>
          {overview.once.length ? overview.once.map(assignmentCard) : <p className="empty small-empty">没有待交的单次作业。</p>}
          </section>
          </div>
          <details>
            <summary>已交与往期记录</summary>
            {overview.history.map(assignmentCard)}
          </details>
          <details>
            <summary>课程作业设置</summary>
            {assignments.map((item) => (
              <div className="record" key={item.id}>
                <h3>{item.subject || item.title}</h3>
                {item.subject && item.title !== item.subject && <p>{item.title}</p>}
                <div className="toolbar">
                  <button
                    onClick={() =>
                      setEditing({
                        collection: 'assignments',
                        key: `assignments/${item.id}`,
                      })
                    }
                  >
                    编辑
                  </button>
                  <button onClick={() => remove(`assignments/${item.id}`)}>移除</button>
                </div>
              </div>
            ))}
          </details>
        </>
      )}
      {tab === 'calendar' && (
        <CalendarAgenda appointments={appointments} date={date} month={month} setDate={setDate} setMonth={setMonth} edit={item => setEditing({ collection: 'calendar', key: `calendar/${item.id}` })} remove={remove}/>
      )}
      {tab === 'courses' && (
        <CourseSchedule courses={courses} edit={course => setEditing({ collection: 'courses', key: `courses/${course.id}` })}/>
      )}
      {editing && (
        <RecordForm
          key={editing.key ?? `new-${editing.collection}`}
          collection={editing.collection}
          recordKey={editing.key}
          records={records}
          initialDate={date}
          close={() => setEditing(undefined)}
        />
      )}
    </section>
  )
}
