// The two sound switches, as rows of the table menu.
import { useState } from 'react'
import { pokerSound, type SoundGroup } from '../../lib/sound.js'

const GROUPS = [
  { id: 'alerts', label: 'Turn alerts', icon: 'M6 10a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 0 0 4 0' },
  { id: 'table', label: 'Table sounds', icon: 'M11 5 6 9H3v6h3l5 4zM15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12' },
] as const

export function SoundSettings({ onChange }: { onChange: () => void }) {
  const [preferences, setPreferences] = useState(pokerSound.preferences)

  function update(group: SoundGroup, enabled: boolean) {
    // Some browsers only unlock Web Audio in a trusted interaction.
    void pokerSound.unlock()
    pokerSound.setEnabled(group, enabled)
    setPreferences(pokerSound.preferences)
    onChange()
  }

  return (
    <div role="group" aria-label="Sound settings">
      {GROUPS.map(({ id, label, icon }) => (
        <button key={id} type="button" role="switch" aria-checked={preferences[id]} className="t3-item" onClick={() => update(id, !preferences[id])}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d={icon} />
          </svg>
          <span>{label}</span>
          <i className="t3-switch" />
        </button>
      ))}
    </div>
  )
}
