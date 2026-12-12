export type FormRef = { origin: string; tabId: number; observationId: string }
export type FormPreview = {
  origin: string; destination: string; submitLabel: string; previewId: string
  fields: { id: string; label: string; required: boolean; kind: 'text'|'textarea'|'email'|'number'|'date'|'time'|'file'|'select'; options?: string[] }[]
}
export type Approval = { values: Record<string,string>; file?: {fieldId:string; name:string; base64:string} }

export { requestsForm } from './intent'

// Match literal label/value pairs only. The page and model never supply a default.
export function formDefaults(goal: string, fields: FormPreview['fields']) {
  const parts = goal.split(/[\n,，;；]/u).map(part => part.trim().split(/[:：]/u))
  const values: Record<string,string> = {}
  for (const field of fields) {
    if (field.kind === 'file') continue
    const pairs = parts.filter(([key,...rest]) => key.trim() === field.label && rest.length === 1)
    const value = ['text','textarea','select'].includes(field.kind) && pairs.length === 1 ? pairs[0][1].trim() : ''
    values[field.id] = value.length <= (field.kind === 'textarea' ? 2000 : 500)
      && (!field.options || field.options.includes(value)) ? value : ''
  }
  return values
}
