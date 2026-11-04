/** "20:00" today, "Thu 20:00" within the coming week, "Nov 11 20:00" after that. */
export function formatStart(iso: string, now = new Date()): string {
  const date = new Date(iso)
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const days = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000)
  if (days === 0) return time
  const day = days > 0 && days < 7
    ? date.toLocaleDateString([], { weekday: 'short' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' })
  return `${day} ${time}`
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** 1 → "1st", 2 → "2nd", 11 → "11th", 23 → "23rd". */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13
  const suffix = teen ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'
  return `${n}${suffix}`
}
