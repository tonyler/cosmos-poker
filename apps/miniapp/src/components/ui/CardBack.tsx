interface CardBackProps {
  width: number
  height: number
}

export function CardBack({ width, height }: CardBackProps) {
  const cx = width / 2
  const cy = height / 2
  const rx = width * 0.42
  const ry = height * 0.18

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      xmlns="http://www.w3.org/2000/svg"
      style={{ display: 'block' }}
    >
      <rect
        x="0"
        y="0"
        width={width}
        height={height}
        rx="4"
        ry="4"
        fill="#1a1060"
      />
      {/* Orbital watermark pattern */}
      <g opacity="0.25" stroke="#a78bfa" strokeWidth="1" fill="none">
        {/* Center dot */}
        <circle cx={cx} cy={cy} r={width * 0.05} fill="#a78bfa" />
        {/* Three orbital ellipses rotated */}
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          transform={`rotate(0 ${cx} ${cy})`}
        />
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          transform={`rotate(60 ${cx} ${cy})`}
        />
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          transform={`rotate(120 ${cx} ${cy})`}
        />
      </g>
      {/* Border */}
      <rect
        x="1"
        y="1"
        width={width - 2}
        height={height - 2}
        rx="4"
        ry="4"
        fill="none"
        stroke="rgba(167, 139, 250, 0.3)"
        strokeWidth="1"
      />
    </svg>
  )
}
