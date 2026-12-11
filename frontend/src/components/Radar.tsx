import { useEffect, useState } from 'react'

const STAGES = [
  'Finding three corridors',
  'Timing every checkpoint',
  'Pulling the hourly forecast',
  'Scoring wind, rain and snow',
  'Ranking the routes',
]

/** Full-map radar sweep shown while a plan is computing. */
export default function Radar({ interval }: { interval: number }) {
  const [stage, setStage] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setStage((s) => Math.min(STAGES.length - 1, s + 1)), 900)
    return () => clearInterval(t)
  }, [])
  return (
    <div className="radar" role="status" aria-live="polite">
      <div className="radar-dish">
        <div className="radar-sweep" />
        <span className="blip" style={{ top: '28%', left: '62%' }} />
        <span className="blip" style={{ top: '64%', left: '30%', animationDelay: '.7s' }} />
        <span className="blip" style={{ top: '45%', left: '78%', animationDelay: '1.3s' }} />
      </div>
      <p className="radar-stage">{STAGES[stage]}</p>
      <p className="radar-sub">Checking the weather every {interval} miles</p>
    </div>
  )
}
