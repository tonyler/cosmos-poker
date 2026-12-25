import { Icon, type IconName } from './icons.js'
import './ambient.css'

// [icon or shape, left %, size px, seconds for one rise, head start in seconds, sway px]
const MOTES: [IconName | 'ring' | 'dot', number, number, number, number, number][] = [
  ['spade', 7, 26, 34, 4, 26], ['dot', 16, 7, 24, 19, -18], ['knight', 84, 30, 41, 12, -30], ['ring', 72, 16, 29, 2, 22],
  ['heart', 91, 18, 31, 25, -20], ['dot', 58, 5, 21, 8, 16], ['coin', 24, 22, 37, 29, 30], ['ring', 39, 10, 27, 15, -24],
  ['diamond', 66, 20, 39, 33, 18], ['club', 46, 22, 44, 38, -26], ['dot', 79, 9, 26, 22, -14], ['dot', 33, 4, 19, 6, 12],
]

/** The slow life behind every screen: breathing light and pieces drifting up. */
export function Ambient() {
  return (
    <div className="amb" aria-hidden>
      <b /><b /><b />
      {MOTES.map(([kind, left, size, seconds, start, sway], i) => (
        <span
          key={i}
          style={{ left: `${left}%`, width: size, height: size, animationDuration: `${seconds}s`, animationDelay: `-${start}s`, '--sway': `${sway}px` } as React.CSSProperties}
        >
          {kind === 'ring' || kind === 'dot' ? <i data-shape={kind} /> : <Icon name={kind} size={size} />}
        </span>
      ))}
    </div>
  )
}
