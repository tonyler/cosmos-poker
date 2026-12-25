// The flat drawing of the parlour table, shown until (or instead of) the 3D scene.
import { Piece } from '../components/chess/Piece.js'

const SUITS = [
  { d: 'M0-18C-9-8-18-3-18 6c0 6 5 10 10 10 3 0 5-1 7-3-1 4-2 7-5 10h12c-3-3-4-6-5-10 2 2 4 3 7 3 5 0 10-4 10-10 0-9-9-14-18-24Z', fill: '#0f0f14' },
  { d: 'M0 19C-10 12-18 5-18-4c0-6 4-11 10-11 4 0 7 2 8 6 1-4 4-6 8-6 6 0 10 5 10 11 0 9-8 16-18 23Z', fill: '#c8102e' },
]

function Stack({ x, y, n, fill }: { x: number; y: number; n: number; fill: string }) {
  return (
    <g>
      {Array.from({ length: n }, (_, i) => (
        <g key={i} transform={`translate(${x} ${y - i * 7})`}>
          <path d="M-24 0a24 10 0 0 0 48 0v6a24 10 0 0 1-48 0Z" fill={fill} />
          <path d="M-24 0a24 10 0 0 0 48 0v6a24 10 0 0 1-48 0Z" fill="none" stroke="#f6eedd" strokeWidth="3" strokeDasharray="7 13" opacity=".7" />
          <ellipse rx="24" ry="10" fill={fill} stroke="#f6eedd" strokeOpacity=".55" strokeWidth="2" />
        </g>
      ))}
    </g>
  )
}

export function Poster({ chess }: { chess: boolean }) {
  return (
    <svg className="lg-poster" viewBox="0 0 600 400" preserveAspectRatio="xMidYMid meet">
      <ellipse cx="300" cy="268" rx="270" ry="118" fill="#000" opacity=".35" />
      <ellipse cx="300" cy="232" rx="262" ry="132" fill="#0c090b" />
      <ellipse cx="300" cy="222" rx="262" ry="130" fill="#120b0d" stroke="#e8b64a" strokeWidth="2" />
      <ellipse cx="300" cy="220" rx="236" ry="112" fill="#0a4c36" stroke="#e8b64a" strokeWidth="4" />
      <ellipse cx="300" cy="220" rx="196" ry="90" fill="none" stroke="#f6c860" strokeOpacity=".6" strokeDasharray="3 8" />
      {chess ? (
        <g>
          <path d="m214 176h172l34 106h-240Z" fill="#c4b6a4" stroke="#e8b64a" strokeWidth="6" />
          <path d="m257 176h43l0 26h-51Zm86 0h43l8 26h-51Zm-137 26h43l-9 27h-42Zm94 0h43l8 27h-51Zm-102 53h50l-10 27h-48Zm104 0h54l10 27h-64Z" fill="#3a1520" />
          <svg x="228" y="162" width="70" height="70"><Piece type="queen" color="black" /></svg>
          <svg x="322" y="150" width="62" height="62"><Piece type="knight" color="black" /></svg>
          <svg x="296" y="196" width="94" height="94"><Piece type="king" color="white" /></svg>
        </g>
      ) : (
        <g>
          {[-21, -7, 7, 21].map((angle, i) => (
            <g key={angle} transform={`rotate(${angle} 300 380)`}>
              <rect x="268" y="150" width="64" height="92" rx="7" fill="#f7f1e4" stroke="#c9973a" strokeWidth="2" />
              <path transform="translate(300 196)" {...SUITS[i % 2]!} />
            </g>
          ))}
          <Stack x={440} y={252} n={5} fill="#b80f2c" />
          <Stack x={478} y={222} n={8} fill="#0e0b11" />
          <Stack x={136} y={256} n={4} fill="#0b6b4c" />
        </g>
      )}
    </svg>
  )
}
