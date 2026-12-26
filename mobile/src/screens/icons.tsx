// Icons that go with a button's words, which name the action.
const icon = (path: string) =>
  function Icon() {
    return (
      <svg className="button__icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d={path} />
      </svg>
    )
  }

export const SparkleIcon = icon('M11 5l2 5 5 2-5 2-2 5-2-5-5-2 5-2zM19 3v4M17 5h4')
export const CopyIcon = icon('M9 9h11v11H9zM5 15H4V4h11v1')
export const ShareIcon = icon('M12 15V3M8 7l4-4 4 4M5 12v8h14v-8')
export const SiteIcon = icon(
  'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18',
)
export const DriveIcon = icon('M9 4h6l6 11-3 5H6l-3-5zM9 4l6 11M3 15h18')
export const HomeIcon = icon('M4 11l8-7 8 7v9h-5v-6H9v6H4z')
export const StatusIcon = icon('M3 12h4l3-8 4 16 3-8h4')
export const OfflineIcon = icon('M12 4v11M7 11l5 5 5-5M5 20h14')
export const SettingsIcon = icon(
  'M10.1 5.2L10.4 2.5L13.6 2.5L13.9 5.2L15.5 5.8L17.5 4.2L19.8 6.5L18.2 8.5L18.8 10.1L21.5 10.4L21.5 13.6L18.8 13.9L18.2 15.5L19.8 17.5L17.5 19.8L15.5 18.2L13.9 18.8L13.6 21.5L10.4 21.5L10.1 18.8L8.5 18.2L6.5 19.8L4.2 17.5L5.8 15.5L5.2 13.9L2.5 13.6L2.5 10.4L5.2 10.1L5.8 8.5L4.2 6.5L6.5 4.2L8.5 5.8zM12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6',
)
export const SearchIcon = icon('M11 4a7 7 0 1 0 0 14 7 7 0 1 0 0-14M16 16l5 5')
export const ClearIcon = icon('M6 6l12 12M18 6L6 18')
export const CheckIcon = icon('M5 13l4 4L19 7')
export const TrashIcon = icon('M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5')
export const ChevronIcon = icon('M6 9l6 6 6-6')
// Points on, to the right; the CSS turns it over in Hebrew.
export const ForwardIcon = icon('M9 6l6 6-6 6')
export const LecturesIcon = icon(
  'M12 6C10 4.5 7 4 4 4.5v14c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5v-14c-3-.5-6 0-8 1.5zM12 6v14',
)
