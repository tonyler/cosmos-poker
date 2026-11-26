import { useState } from 'react'
import { pokerSound, type SoundGroup } from '../../lib/sound.js'
import { T } from '../../lib/tokens.js'

const GROUPS = [
  { id: 'alerts', label: 'Turn and timer alerts' },
  { id: 'table', label: 'Table sounds' },
] as const

export function SoundSettings({ onChange }: { onChange: () => void }) {
  const [open, setOpen] = useState(false)
  const [preferences, setPreferences] = useState(pokerSound.preferences)
  const muted = !preferences.alerts && !preferences.table

  function update(group: SoundGroup, enabled: boolean) {
    // Some browsers only unlock Web Audio in a trusted interaction.
    void pokerSound.unlock()
    pokerSound.setEnabled(group, enabled)
    setPreferences(pokerSound.preferences)
    onChange()
  }

  return (
    <div style={{ position: 'absolute', top: 10, left: 60, zIndex: 21 }}>
      <button
        type="button"
        className="tactile-btn"
        aria-label="Sound settings"
        aria-expanded={open}
        aria-controls={open ? 'table-sound-settings' : undefined}
        onClick={() => setOpen(!open)}
        style={{
          width: 44, height: 44, borderRadius: 12, display: 'grid', placeItems: 'center',
          background: open ? T.bgPurple : T.glass, border: `1px solid ${open ? T.borderStrong : T.border}`,
          color: open ? T.textPurple : T.textSecondary, boxShadow: T.shadowPill, cursor: 'pointer',
        }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M11 5 6 9H3v6h3l5 4V5Z" />
          {muted ? <path d="m16 9 5 6m0-6-5 6" /> : <path d="M15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12" />}
        </svg>
      </button>
      {open && (
        <div
          id="table-sound-settings"
          role="group"
          aria-label="Sound settings"
          onKeyDown={(event) => { if (event.key === 'Escape') setOpen(false) }}
          style={{
            position: 'absolute', top: 50, left: 0, width: 198, padding: '4px 12px',
            color: T.textSecondary, background: T.base, border: `1px solid ${T.border}`,
            borderRadius: 12, fontFamily: T.sans, fontSize: 12, boxShadow: T.shadowPill,
          }}
        >
          {GROUPS.map(({ id, label }) => (
            <label key={id} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 42, cursor: 'pointer' }}>
              <input type="checkbox" checked={preferences[id]} onChange={(event) => update(id, event.target.checked)} />
              {label}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}
