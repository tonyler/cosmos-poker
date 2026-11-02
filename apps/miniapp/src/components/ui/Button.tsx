import { motion } from 'framer-motion'

type Variant = 'primary' | 'danger' | 'success' | 'ghost' | 'gold'

interface ButtonProps {
  variant?: Variant
  children: React.ReactNode
  onClick?: () => void
  disabled?: boolean
  fullWidth?: boolean
  type?: 'button' | 'submit' | 'reset'
  className?: string
  'data-testid'?: string
}

const variantStyles: Record<Variant, string> = {
  primary: 'bg-violet-600 hover:bg-violet-500 text-white border-transparent',
  danger: 'bg-red-600 hover:bg-red-500 text-white border-transparent',
  success: 'bg-emerald-600 hover:bg-emerald-500 text-white border-transparent',
  ghost: 'bg-transparent hover:bg-white/10 text-white border-white/30',
  gold: 'bg-amber-500 hover:bg-amber-400 text-black border-transparent',
}

export function Button({
  variant = 'primary',
  children,
  onClick,
  disabled = false,
  fullWidth = false,
  type = 'button',
  className = '',
  'data-testid': testId,
}: ButtonProps) {
  return (
    <motion.button
      type={type}
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      whileTap={disabled ? undefined : { scale: 0.97 }}
      className={[
        'min-h-12 px-5 rounded-xl border font-semibold text-sm transition-colors',
        'font-[Syne] tracking-wide',
        variantStyles[variant],
        disabled ? 'opacity-40 pointer-events-none' : '',
        fullWidth ? 'w-full' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </motion.button>
  )
}
