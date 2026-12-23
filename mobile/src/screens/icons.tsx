// Icons that go beside a button's words, which name the action.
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
