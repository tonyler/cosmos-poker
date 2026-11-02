interface AtomLogoProps {
  size?: number
  className?: string
  style?: React.CSSProperties
}

export function AtomLogo({ size = 20, className, style }: AtomLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={style}
      aria-hidden="true"
    >
      {/* Center dot */}
      <circle cx="20" cy="20" r="3" fill="currentColor" />
      {/* Orbit 0° */}
      <ellipse
        cx="20"
        cy="20"
        rx="18"
        ry="6"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="none"
        transform="rotate(0 20 20)"
      />
      {/* Orbit 60° */}
      <ellipse
        cx="20"
        cy="20"
        rx="18"
        ry="6"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="none"
        transform="rotate(60 20 20)"
      />
      {/* Orbit 120° */}
      <ellipse
        cx="20"
        cy="20"
        rx="18"
        ry="6"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="none"
        transform="rotate(120 20 20)"
      />
    </svg>
  )
}
