import { validAssignmentDate } from '../../../desktop/src/domain/assignments/dates'
const key = 'yiyu.mobile.term.v1'

export function localTerm() {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (value && validAssignmentDate(value.startDate) && Number.isInteger(value.totalWeeks) && value.totalWeeks >= 1 && value.totalWeeks <= 30)
      return {startDate: String(value.startDate), totalWeeks: Number(value.totalWeeks)}
  } catch { /* Unavailable storage falls back to the full timetable. */ }
}

export function saveTerm(startDate:string,totalWeeks:number) {
  if (!startDate) localStorage.removeItem(key)
  else localStorage.setItem(key,JSON.stringify({startDate,totalWeeks}))
}
