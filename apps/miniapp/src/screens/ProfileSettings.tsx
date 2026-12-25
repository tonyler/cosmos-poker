import { useRef, useState } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { BackHeader, Hero, Row, Tile } from '../lounge/ui.js'
import { DonateRow } from '../lounge/DonateRow.js'

const MAX_PHOTO_BYTES = 150_000

/** Resize an image File to ≤200×200 px JPEG and return a base64 data-URL. */
function resizeImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(url)
      const size = Math.min(200, img.width, img.height)
      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size
      // Centre-crop to square
      const scale = size / Math.min(img.width, img.height)
      const w = img.width * scale
      const h = img.height * scale
      canvas.getContext('2d')!.drawImage(img, (size - w) / 2, (size - h) / 2, w, h)
      resolve(canvas.toDataURL('image/jpeg', 0.72))
    }
    img.onerror = reject
    img.src = url
  })
}

export function ProfileSettings() {
  const me = useStore((s) => s.me)
  const token = useStore((s) => s.token)
  const updateMe = useStore((s) => s.updateMe)
  const setScreen = useStore((s) => s.setScreen)
  const nameMap = useStore((s) => s.nameMap)
  const setNameMap = useStore((s) => s.setNameMap)
  const photoMap = useStore((s) => s.photoMap)
  const setPhotoMap = useStore((s) => s.setPhotoMap)

  const currentName = me?.displayName ?? me?.username ?? me?.firstName ?? ''
  const [name, setName] = useState(currentName)
  const [photo, setPhoto] = useState<string | null | undefined>(me?.customPhoto)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const dataUrl = await resizeImage(file)
      if (dataUrl.length > MAX_PHOTO_BYTES) {
        setError('Image too large')
        return
      }
      setPhoto(dataUrl)
      setError(null)
    } catch {
      setError('Unreadable image')
    }
  }

  const handleSave = async () => {
    if (!token) return
    setSaving(true)
    setError(null)
    try {
      const trimmed = name.trim()
      const result = await api.updateProfile(token, {
        displayName: trimmed || null,
        customPhoto: photo ?? null,
      })
      updateMe({ displayName: result.displayName, customPhoto: result.customPhoto })
      // Patch the live nameMap/photoMap so the table seat reflects the change
      // immediately without waiting for the next WebSocket reconnect.
      if (me?.id) {
        const resolvedName = result.displayName ?? me.username ?? me.firstName ?? me.id.slice(0, 8)
        setNameMap({ ...nameMap, [me.id]: resolvedName })
        setPhotoMap({ ...photoMap, [me.id]: result.customPhoto ?? null })
      }
      setScreen('lobby')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  const displayedName = name.trim() || me?.walletAddress?.slice(0, 10) + '…' + me?.walletAddress?.slice(-4) || 'You'

  return (
    <div className="lg-page">
      <BackHeader title="Profile" onBack={() => setScreen('lobby')} />
      <div className="lg-scroll">
        <Hero />
        <div className="lg-col">
          <main className="lg-panel">
            <Row
              lead={<span className="lg-avatar lg-avatar--big">{photo ? <img src={photo} alt="" /> : displayedName.slice(0, 2).toUpperCase()}</span>}
              title="Change photo"
              onClick={() => fileRef.current?.click()}
            />
            <input ref={fileRef} type="file" accept="image/*" onChange={handleFileChange} hidden />
            {photo && <Row tone="danger" lead={<Tile icon="close" color="coral" />} title="Remove photo" onClick={() => setPhoto(null)} />}
            <label className="lg-row lg-row--field">
              <span className="lg-row-lead" aria-hidden><Tile icon="spade" /></span>
              <span className="lg-row-title">Name</span>
              <input
                aria-label="Display name"
                value={name}
                onChange={(e) => { setName(e.target.value); setError(null) }}
                maxLength={32}
                placeholder={me?.walletAddress ? me.walletAddress.slice(0, 14) + '…' : 'Your name'}
              />
            </label>
            {error && <p role="alert" className="lg-error">{error}</p>}
            <Row tone="main" lead={<Tile icon="check" color="sun" />} title={saving ? 'Saving…' : 'Save'} disabled={saving} onClick={() => void handleSave()} />
          </main>
          <div className="lg-panel">
            <DonateRow />
          </div>
        </div>
      </div>
    </div>
  )
}
