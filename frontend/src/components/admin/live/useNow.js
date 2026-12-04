import { useEffect, useState } from 'react'

// The current time, refreshed every `everyMs`, so "time left" and
// "2 min ago" stay true without refetching anything.
export function useNow(everyMs = 30000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}
