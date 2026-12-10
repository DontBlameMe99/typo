import ArrowDown from 'lucide-react-native/icons/arrow-down'
import ArrowLeft from 'lucide-react-native/icons/arrow-left'
import ArrowLeftRight from 'lucide-react-native/icons/arrow-left-right'
import ArrowUp from 'lucide-react-native/icons/arrow-up'
import ArrowUpDown from 'lucide-react-native/icons/arrow-up-down'
import Bug from 'lucide-react-native/icons/bug'
import Check from 'lucide-react-native/icons/check'
import ChevronDown from 'lucide-react-native/icons/chevron-down'
import ChevronRight from 'lucide-react-native/icons/chevron-right'
import ChevronUp from 'lucide-react-native/icons/chevron-up'
import CircleAlert from 'lucide-react-native/icons/circle-alert'
import CircleCheck from 'lucide-react-native/icons/circle-check'
import CodeXml from 'lucide-react-native/icons/code-xml'
import ExternalLink from 'lucide-react-native/icons/external-link'
import FileText from 'lucide-react-native/icons/file-text'
import FileWarning from 'lucide-react-native/icons/file-warning'
import Folder from 'lucide-react-native/icons/folder'
import FolderOpen from 'lucide-react-native/icons/folder-open'
import GitCommitHorizontal from 'lucide-react-native/icons/git-commit-horizontal'
import House from 'lucide-react-native/icons/house'
import Info from 'lucide-react-native/icons/info'
import ListFilter from 'lucide-react-native/icons/list-filter'
import Maximize from 'lucide-react-native/icons/maximize'
import Palette from 'lucide-react-native/icons/palette'
import Pencil from 'lucide-react-native/icons/pencil'
import Plus from 'lucide-react-native/icons/plus'
import RotateCcw from 'lucide-react-native/icons/rotate-ccw'
import Search from 'lucide-react-native/icons/search'
import Settings from 'lucide-react-native/icons/settings'
import Share2 from 'lucide-react-native/icons/share-2'
import Star from 'lucide-react-native/icons/star'
import Trash2 from 'lucide-react-native/icons/trash-2'
import X from 'lucide-react-native/icons/x'
import { memo } from 'react'
import { useTheme } from './theme'

const icons = {
  search: Search,
  sort: ListFilter,
  swap: ArrowLeftRight,
  folder: Folder,
  folderOpen: FolderOpen,
  file: FileText,
  fileAlert: FileWarning,
  chevronRight: ChevronRight,
  chevronDown: ChevronDown,
  chevronUp: ChevronUp,
  arrowLeft: ArrowLeft,
  arrowUp: ArrowUp,
  arrowDown: ArrowDown,
  arrowUpDown: ArrowUpDown,
  palette: Palette,
  plus: Plus,
  close: X,
  check: Check,
  checkCircle: CircleCheck,
  star: Star,
  restore: RotateCcw,
  settings: Settings,
  trash: Trash2,
  share: Share2,
  maximize: Maximize,
  edit: Pencil,
  home: House,
  alert: CircleAlert,
  info: Info,
  bug: Bug,
  commit: GitCommitHorizontal,
  external: ExternalLink,
  code: CodeXml,
} as const

export type IconName = keyof typeof icons

function IconGlyph({
  name,
  size = 22,
  color,
  fill,
  strokeWidth = 2,
}: {
  name: IconName
  size?: number
  color?: string
  fill?: string
  strokeWidth?: number
}) {
  const { colors } = useTheme()
  const Glyph = icons[name]
  return (
    <Glyph
      accessible={false}
      size={size}
      color={color ?? colors.ink}
      fill={fill ?? 'none'}
      strokeWidth={strokeWidth}
    />
  )
}

// Memoized because rows re-render for reasons unrelated to their icons, and
// each icon is an SVG tree. Theme changes still reach it through context.
export const Icon = memo(IconGlyph)
