import { useEffect, useState } from 'react'
import { toString as qrSvg } from 'qrcode'
import './PhonesSection.css'

// A QR code drawn on white with the standard four-module quiet zone, the margin a phone camera
// needs to find it on a dark page or theme. `value` is encoded exactly as given.
export default function QrCode({ value, label }: { value: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setSrc(null)
    qrSvg(value, { type: 'svg', margin: 4, errorCorrectionLevel: 'M' })
      .then((svg) => {
        if (live) setSrc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
      })
      .catch(() => {
        // A value too long to encode; the link or the countdown beside it still says what to do.
      })
    return () => {
      live = false
    }
  }, [value])

  return (
    <div className="phones-qr">
      {src && <img className="phones-qr-img" src={src} alt={label} />}
    </div>
  )
}
