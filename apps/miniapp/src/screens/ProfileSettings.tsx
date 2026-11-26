import { useRef, useState } from 'react'
import { useStore } from '../store/index.js'
import { api } from '../lib/api.js'
import { T } from '../lib/tokens.js'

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

function Avatar({ src, name }: { src: string | null | undefined; name: string }) {
  const initials = name.slice(0, 2).toUpperCase()
  if (src) {
    return (
      <img
        src={src}
        alt={name}
        style={{
          width: 72,
          height: 72,
          borderRadius: '50%',
          objectFit: 'cover',
          border: `2px solid ${T.borderBrass}`,
          display: 'block',
        }}
      />
    )
  }
  return (
    <div style={{
      width: 72,
      height: 72,
      borderRadius: '50%',
      background: 'linear-gradient(135deg, #1a1038 0%, #3b2a0a 100%)',
      border: `2px solid ${T.borderBrass}`,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      fontFamily: T.syne,
      fontSize: 24,
      fontWeight: 800,
      color: T.textAmberBright,
    }}>
      {initials}
    </div>
  )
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
        setError('Image is too large even after resize. Try a simpler image.')
        return
      }
      setPhoto(dataUrl)
      setError(null)
    } catch {
      setError('Could not read image.')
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
    <div style={{
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      background: T.base,
      fontFamily: T.sans,
      color: T.textPrimary,
      overflowY: 'auto',
    }}>
      {/* Header */}
      <div className="menu-measure" style={{
        paddingTop: 'max(16px, env(safe-area-inset-top))',
        paddingLeft: 16,
        paddingRight: 16,
        paddingBottom: 12,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        flexShrink: 0,
        borderBottom: `1px solid ${T.border}`,
      }}>
        <button
          onClick={() => setScreen('lobby')}
          aria-label="Back"
          className="tactile-btn"
          style={{
            width: 44,
            height: 44,
            borderRadius: 12,
            border: `1px solid ${T.border}`,
            background: T.rowBg,
            color: T.textPrimary,
            cursor: 'pointer',
            fontSize: 24,
            lineHeight: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            WebkitTapHighlightColor: 'transparent',
          }}
        >
          ‹
        </button>
        <span style={{ fontFamily: T.syne, fontSize: 18, fontWeight: 800 }}>Profile</span>
      </div>

      {/* Body */}
      <div className="menu-measure profile-editor">

        {/* Avatar */}
        <div className="profile-photo" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <button
            onClick={() => fileRef.current?.click()}
            aria-label="Change profile picture"
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              padding: 0,
              borderRadius: '50%',
              position: 'relative',
            }}
          >
            <Avatar src={photo} name={displayedName} />
            <span style={{
              position: 'absolute',
              bottom: 0,
              right: 0,
              width: 22,
              height: 22,
              borderRadius: '50%',
              background: T.amber,
              color: T.amberText,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 12,
              fontWeight: 700,
            }}>
              +
            </span>
          </button>
          <span style={{ fontSize: 12, color: T.textDim }}>Tap to change</span>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            onChange={handleFileChange}
            style={{ display: 'none' }}
          />
          {photo && (
            <button
              onClick={() => setPhoto(null)}
              style={{
                background: 'none',
                border: 'none',
                color: T.textRed,
                cursor: 'pointer',
                fontSize: 12,
                padding: 0,
              }}
            >
              Remove photo
            </button>
          )}
        </div>

        {/* Display name */}
        <div className="profile-name" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label
            htmlFor="display-name"
            style={{ fontSize: 12, fontWeight: 600, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.08em' }}
          >
            Display name
          </label>
          <input
            id="display-name"
            type="text"
            value={name}
            onChange={(e) => { setName(e.target.value); setError(null) }}
            maxLength={32}
            placeholder={me?.walletAddress ? me.walletAddress.slice(0, 14) + '…' : 'Your name'}
            style={{
              background: T.inputBg,
              border: `1px solid ${error ? T.borderRed : T.borderBrass}`,
              borderRadius: 10,
              padding: '12px 14px',
              color: T.textPrimary,
              fontFamily: T.sans,
              fontSize: 15,
              outline: 'none',
              width: '100%',
              boxSizing: 'border-box',
              transition: 'border-color 0.15s',
            }}
          />
          <span style={{ fontSize: 12, color: T.textDim, textAlign: 'right' }}>{name.length}/32</span>
        </div>

        {/* Error */}
        {error && (
          <div className="profile-error" style={{ fontSize: 13, color: T.textRed, background: T.bgRed, borderRadius: 8, padding: '10px 12px' }}>
            {error}
          </div>
        )}

        {/* Save */}
        <button
          className="profile-save"
          onClick={handleSave}
          disabled={saving}
          style={{
            height: 48,
            borderRadius: 12,
            border: 'none',
            background: saving ? T.bgAmber : `linear-gradient(135deg, ${T.amber} 0%, ${T.amberEdge} 100%)`,
            color: T.amberText,
            fontFamily: T.syne,
            fontSize: 15,
            fontWeight: 800,
            cursor: saving ? 'not-allowed' : 'pointer',
            opacity: saving ? 0.6 : 1,
            transition: 'opacity 0.15s',
          }}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  )
}
