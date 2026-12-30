export type IconName =
  | 'external-link'
  | 'edit'
  | 'search'
  | 'lecture'
  | 'nav-lectures'
  | 'nav-running'
  | 'nav-downloads'
  | 'nav-search'
  | 'nav-remote'
  | 'nav-customize'
  | 'nav-settings'
  | 'overview'
  | 'rotate'
  | 'trash'
  | 'overflow'
  | 'file'
  | 'document'
  | 'audio'
  | 'plus'
  | 'chevron-start'
  | 'chevron-end'
  | 'chevron-down'
  | 'switch'
  | 'arrow-start'
  | 'arrow-end'
  | 'warning'
  | 'check'
  | 'folder'
  | 'home'
  | 'sparkle'
  | 'info'
  | 'question'
  | 'book'
  | 'clock'
  | 'graduation-cap'
  | 'browser'
  | 'link'
  | 'phone'

const ExternalLinkIcon = () => (
  <svg width="13" height="13" viewBox="0 0 13 13" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M5 2H2a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V8"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
    <path
      d="M8 1h4v4"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M12 1L6.5 6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
)

const EditIcon = () => (
  <svg width="13" height="13" viewBox="0 0 13 13" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M9.5 2L11 3.5L4.5 10H3V8.5L9.5 2Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M8 3.5L9.5 5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
)

const SearchIcon = () => (
  <svg width="13" height="13" viewBox="0 0 13 13" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="5.5" cy="5.5" r="4" stroke="currentColor" strokeWidth="1.4" />
    <path d="M8.5 8.5L11.5 11.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
)

// A lecture: a frame with a play mark. Sized larger than the row icons — it labels an empty state.
const LectureIcon = () => (
  <svg width="19" height="19" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M2.5 3.5h11v9h-11z" stroke="currentColor" />
    <path d="M6.25 6l3.5 2L6.25 10z" stroke="currentColor" />
  </svg>
)

// The six sidebar nav glyphs share a 16px box so they line up down the rail, one size above the
// 13px row icons that sit inside text.
const NavLecturesIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M2.5 3.5h11v9h-11z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    <path d="M6 6.5l3.5 2L6 10.5z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
)

// A pulse line — pipelines at work, against the lecture's still frame.
const NavRunningIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M1.5 8.5h3l2-5 3 9 2-4h3"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const NavDownloadsIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8 2.5v8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    <path
      d="M5 7.5L8 10.5 11 7.5"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M3 13h10" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
)

const NavRemoteIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="4.5" y="1.5" width="7" height="13" rx="1.6" stroke="currentColor" strokeWidth="1.3" />
    <path d="M7 12.2h2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
)

// Lines of text with two sliders on them: what a summary holds, and how it is set.
const NavCustomizeIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M2 4h6.2M11.8 4H14M2 8h1.2M6.8 8H14M2 12h12"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
    <circle cx="10" cy="4" r="1.7" stroke="currentColor" strokeWidth="1.3" />
    <circle cx="5" cy="8" r="1.7" stroke="currentColor" strokeWidth="1.3" />
  </svg>
)

// A gear — the settings destination, at the same 16px box as its nav siblings.
const NavSettingsIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="2.4" stroke="currentColor" strokeWidth="1.3" />
    <circle cx="8" cy="8" r="5" stroke="currentColor" strokeWidth="1.3" />
    <path
      d="M8 1.3v1.7M8 13v1.7M1.3 8h1.7M13 8h1.7M3.2 3.2l1.2 1.2M11.6 11.6l1.2 1.2M12.8 3.2l-1.2 1.2M4.4 11.6l-1.2 1.2"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
  </svg>
)

const NavSearchIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.3" />
    <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
)

// A two-by-two grid — a course's overview page, in the slot a tree row's dot takes.
const OverviewIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M1.5 1.5h3.5v3.5H1.5zM7 1.5h3.5v3.5H7zM1.5 7h3.5v3.5H1.5zM7 7h3.5v3.5H7z"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
  </svg>
)

// Counter-clockwise arrow — re-run a step that already produced its file.
const RotateIcon = () => (
  <svg width="13" height="13" viewBox="0 0 13 13" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M2 6.5a4.5 4.5 0 1 0 1.5-3.35"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
    <path
      d="M1.6 1.4v2.4h2.4"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const TrashIcon = () => (
  <svg width="13" height="13" viewBox="0 0 13 13" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M1.8 3.2h9.4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    <path
      d="M4.6 3.2V2a.6.6 0 0 1 .6-.6h2.6a.6.6 0 0 1 .6.6v1.2"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <path
      d="M3 3.2h7l-.5 7.3a1 1 0 0 1-1 .9H4.5a1 1 0 0 1-1-.9z"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
  </svg>
)

// Vertical ellipsis: a row's menu of further actions.
const OverflowIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="3" r="1.2" fill="currentColor" />
    <circle cx="8" cy="8" r="1.2" fill="currentColor" />
    <circle cx="8" cy="13" r="1.2" fill="currentColor" />
  </svg>
)

// A dog-eared page — labels a material chip.
const FileIcon = () => (
  <svg width="13" height="13" viewBox="0 0 13 13" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M3 1.5h4l3 3v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <path d="M7 1.5v3h3" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
  </svg>
)

// A dog-eared page with text lines — the rendered summary document, against `file`'s bare page.
const DocumentIcon = () => (
  <svg width="13" height="13" viewBox="0 0 13 13" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M3 1.5h4l3 3v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <path d="M7 1.5v3h3" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    <path d="M4 7.5h4.5M4 9.8h3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
)

// A sound wave — the lecture's audio.
const AudioIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M2.5 6.7v2.6M5.25 4.5v7M8 2.5v11M10.75 5v6M13.5 6.7v2.6"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
  </svg>
)

const PlusIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
)

// Points backwards along the reading direction, so a Hebrew page must mirror it in CSS.
const ChevronStartIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M9.5 3.5L5 8l4.5 4.5"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

// Points onward along the reading direction, so like `chevron-start` it mirrors in Hebrew.
const ChevronEndIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M6.5 3.5L11 8l-4.5 4.5"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

// The tree's "current" study mark; points onward along the reading direction, so it mirrors in Hebrew.
const ArrowEndIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M2 6h7.5M6.5 3L9.5 6l-3 3"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

// Vertical, so unlike `chevron-start` it needs no mirroring in a right-to-left page.
const ChevronDownIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M3.5 6L8 10.5L12.5 6"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

// Two-way arrows are symmetric, so a Hebrew page does not mirror them.
const SwitchIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M5 1.5L2 4.5l3 3M2 4.5h12M11 14.5l3-3-3-3M14 11.5H2"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

// Points backwards along the reading direction, so a Hebrew page must mirror it in CSS.
const ArrowStartIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M13 8H3.5M7.5 4L3.5 8l4 4"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

// An open book; labels a course.
const BookIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M2 3.5C3.6 3 5.9 3 8 4.2c2.1-1.2 4.4-1.2 6-.7v8.5c-1.6-.5-3.9-.5-6 .7-2.1-1.2-4.4-1.2-6-.7V3.5zM8 4.2v8.5"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

// Warning triangle — labels a non-fatal state, never a failure.
const WarningIcon = () => (
  <svg width="11" height="11" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M6 1.8l4.4 7.6H1.6z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    <path d="M6 5v2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
)

// The done tick, at chip scale — the same stroke `StatusNode` draws inside its 22px node.
const CheckIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M2.5 6.2l2.4 2.4L9.5 4"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

// A folder — the data-folder field's picker button.
const FolderIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M1.8 4a1 1 0 0 1 1-1h3.4l1.5 1.6h5.5a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1V4z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
    <path d="M1.8 7h12.4" stroke="currentColor" strokeWidth="1.3" />
  </svg>
)

// A house: pitched roof over a body with a door.
const HomeIcon = () => (
  <svg width="13" height="13" viewBox="0 0 13 13" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M1.5 6 6.5 1.8 11.5 6M2.8 5v6.2h7.4V5"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M5.3 11.2V8h2.4v3.2" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
)

// A four-pointed star with a small companion — the "Study with AI" card's mark.
const SparkleIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M7 2.5l1.2 3.3 3.3 1.2-3.3 1.2L7 11.5 5.8 8.2 2.5 7l3.3-1.2z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
    <path d="M12 10.5v3M10.5 12h3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
)

// A circled "i" — prefixes a short hint line.
const InfoIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="6" cy="6" r="4.9" stroke="currentColor" strokeWidth="1.2" />
    <path d="M6 5.4v3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    <circle cx="6" cy="3.6" r="0.7" fill="currentColor" />
  </svg>
)

// A circled question mark — a file whose type is only known once it is downloaded.
const QuestionIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.3" />
    <path
      d="M6.2 6.3a1.9 1.9 0 0 1 3.7.5c0 1.3-1.9 1.6-1.9 2.8"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="8" cy="11.6" r="0.8" fill="currentColor" />
  </svg>
)

// A clock face — a lecture waiting in the run queue; sized to sit inside the tree's 16px mark.
const ClockIcon = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.8" />
    <path
      d="M8 4.6V8l2.3 1.5"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

// Tab icons: 16px outline marks, drawn at the page tabs' size.
const GraduationCapIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M8 3L1.5 6.2L8 9.4l6.5-3.2L8 3z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <path
      d="M4 7.6v3c0 .9 1.8 1.9 4 1.9s4-1 4-1.9v-3"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M14.5 6.2v3.3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
)

const BrowserIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect
      x="1.7"
      y="2.7"
      width="12.6"
      height="10.6"
      rx="1.8"
      stroke="currentColor"
      strokeWidth="1.4"
    />
    <path d="M1.7 6h12.6" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="3.9" cy="4.35" r=".6" fill="currentColor" />
    <circle cx="5.8" cy="4.35" r=".6" fill="currentColor" />
  </svg>
)

const LinkIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M6.7 9.3a2.6 2.6 0 0 0 3.7 0l2.4-2.4a2.6 2.6 0 0 0-3.7-3.7l-.8.8"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
    <path
      d="M9.3 6.7a2.6 2.6 0 0 0-3.7 0L3.2 9.1a2.6 2.6 0 0 0 3.7 3.7l.8-.8"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
  </svg>
)

const PhoneIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect
      x="4.2"
      y="1.7"
      width="7.6"
      height="12.6"
      rx="1.6"
      stroke="currentColor"
      strokeWidth="1.4"
    />
    <path d="M7 11.9h2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
)

const icons: Record<IconName, () => JSX.Element> = {
  'external-link': ExternalLinkIcon,
  edit: EditIcon,
  search: SearchIcon,
  lecture: LectureIcon,
  'nav-lectures': NavLecturesIcon,
  'nav-running': NavRunningIcon,
  'nav-downloads': NavDownloadsIcon,
  'nav-search': NavSearchIcon,
  'nav-remote': NavRemoteIcon,
  'nav-customize': NavCustomizeIcon,
  'nav-settings': NavSettingsIcon,
  overview: OverviewIcon,
  rotate: RotateIcon,
  trash: TrashIcon,
  overflow: OverflowIcon,
  file: FileIcon,
  document: DocumentIcon,
  audio: AudioIcon,
  plus: PlusIcon,
  'chevron-start': ChevronStartIcon,
  'chevron-end': ChevronEndIcon,
  'chevron-down': ChevronDownIcon,
  switch: SwitchIcon,
  'arrow-start': ArrowStartIcon,
  'arrow-end': ArrowEndIcon,
  warning: WarningIcon,
  check: CheckIcon,
  folder: FolderIcon,
  home: HomeIcon,
  sparkle: SparkleIcon,
  info: InfoIcon,
  question: QuestionIcon,
  book: BookIcon,
  clock: ClockIcon,
  'graduation-cap': GraduationCapIcon,
  browser: BrowserIcon,
  link: LinkIcon,
  phone: PhoneIcon,
}

export default function Icon({ icon }: { icon: IconName }) {
  const Component = icons[icon]
  return <Component />
}
