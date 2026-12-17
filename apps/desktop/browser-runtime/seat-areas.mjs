// Names on the area map, the heading, native seat records and the receipt
// may include a facilities note. Only remove that note, never restrictions.
export const areaNote = String.raw`(?:【\*?部分座[席位]配有扩展屏】|\(\*?部分座[席位]配有扩展屏\))`

// Aliases are scoped to the surveyed venue and floor. Still require the
// actual area name *and* the floor/zone prefix on the native seat record.
export const namedSeatAreas = [{venue:89,floor:1,name:'信息空间',zone:'B'}]

export function namedAreas({venue,floor}) {
  return Object.fromEntries(namedSeatAreas.filter(area=>area.venue===venue && area.floor===floor)
    .map(area=>[area.name,area.zone]))
}

export function areaFor({areaName,zone}) {
  return areaName ?? zone+'区'
}

export function normalizedArea(text) {
  return text.replace(new RegExp('([A-Z]区)'+areaNote,'g'),'$1')
}
