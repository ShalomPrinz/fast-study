import { useRef } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import Tooltip from '@/shared/components/Tooltip'
import { toast } from '@/services/toaster'
import { useSupportedMaterials } from '@/shared/contexts/SupportedMaterialsContext'
import { updateManualDraft } from './ManualDownloadsContext'
import { addToSelection, formatBytes, pickableExtensions } from './fileImport'
import '@/styles/button.css'
import './ManualDownload.css'

// Adds a pick or drop to the chosen files, toasting what was refused and why; a taken file says nothing.
export function useAddFiles(current: File[]) {
  const { t } = useLingui()
  const allowed = pickableExtensions(useSupportedMaterials())
  return (incoming: File[]) => {
    const { files, unsupported, extraVideo } = addToSelection(current, incoming, allowed)
    if (unsupported.length)
      toast('error', t`This file type isn't supported: ${unsupported.join(', ')}`)
    if (extraVideo) toast('error', t`Only one .mp4 video can be added at a time`)
    if (files.length !== current.length) updateManualDraft({ files })
  }
}

// The File-mode source row: a drop zone while empty, one line per chosen file (each removable) after.
// Choosing never starts anything; the Copy and Move buttons do.
export default function ManualFileSource({ files }: { files: File[] }) {
  const { t } = useLingui()
  const add = useAddFiles(files)
  const allowed = pickableExtensions(useSupportedMaterials())
  const input = useRef<HTMLInputElement>(null)

  function onChosen(list: FileList | null) {
    add(Array.from(list ?? []))
    // Lets the same file be chosen again after Remove.
    if (input.current) input.current.value = ''
  }

  const choose = () => input.current?.click()
  const accept = allowed ? ['.mp4', ...[...allowed].map((ext) => `.${ext}`)].join(',') : undefined

  return (
    <div className="manual-download-field manual-download-url">
      <span className="manual-download-label">
        <Trans>Files</Trans>
      </span>
      <input
        ref={input}
        type="file"
        data-testid="manual-file-input"
        accept={accept}
        multiple
        hidden
        onChange={(e) => onChosen(e.target.files)}
      />
      {files.length > 0 ? (
        <div className="manual-download-dropzone manual-download-dropzone--filled">
          {files.map((file) => (
            <div
              key={`${file.name}/${file.size}/${file.lastModified}`}
              className="manual-download-file"
            >
              <span className="manual-download-file-name" dir="auto">
                {file.name}
              </span>
              <span className="manual-download-file-size" dir="ltr">
                · {formatBytes(file.size)}
              </span>
              <Tooltip content={t`Remove ${file.name}`}>
                <button
                  className="btn btn--ghost manual-download-file-remove"
                  aria-label={t`Remove ${file.name}`}
                  onClick={() => updateManualDraft({ files: files.filter((f) => f !== file) })}
                >
                  ✕
                </button>
              </Tooltip>
            </div>
          ))}
          <button className="btn btn--secondary" onClick={choose}>
            <Trans>Add more files</Trans>
          </button>
        </div>
      ) : (
        <div className="manual-download-dropzone">
          <Trans>
            Drop the lecture video and its material files here, or{' '}
            <button className="btn btn--secondary" onClick={choose}>
              Choose files
            </button>
          </Trans>
        </div>
      )}
    </div>
  )
}
