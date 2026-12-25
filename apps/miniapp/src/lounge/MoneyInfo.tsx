import { getCoinDenom } from '../lib/network.js'
import { Tile, type Color } from './ui.js'
import type { IconName } from './icons.js'

const GITHUB_URL = 'https://github.com/tonyler/cosmos-poker'

/** What happens to money at a MEOW table: one short line per fact. */
export function MoneyInfo() {
  const facts: [IconName, Color, string][] = [
    ['club', 'mint', 'Free tables: no deposit'],
    ['wallet', 'sun', `Paid: MEOW's operator holds your ${getCoinDenom()}`],
    ['lock', 'coral', 'No smart contract, at your risk'],
    ['coin', 'violet', 'Zero rake'],
    ['close', 'coral', 'Never send by hand'],
  ]
  return (
    <>
      <ul className="lg-facts">
        {facts.map(([icon, color, text]) => (
          <li key={text}><Tile icon={icon} color={color} /><span>{text}</span></li>
        ))}
      </ul>
      <p className="lg-fine">
        <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer">GitHub</a> · no warranty
      </p>
    </>
  )
}
