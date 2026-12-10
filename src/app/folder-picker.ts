import { folderName, parentFolder } from './shared'

type FolderChild = { path: string; name: string }
type FolderCrumb = { name: string; path: string }

export function allowedFolders(folders: string[], excludeTree?: string): string[] {
  return folders.filter(
    (path) =>
      excludeTree === undefined || (path !== excludeTree && !path.startsWith(`${excludeTree}/`))
  )
}

export function folderChildren(allowed: string[], current: string): FolderChild[] {
  return allowed
    .filter((path) => path !== '' && parentFolder(path) === current)
    .map((path) => ({ path, name: folderName(path) }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function folderCrumbs(current: string): FolderCrumb[] {
  let path = ''
  return current
    ? current.split('/').map((name) => {
        path = path ? `${path}/${name}` : name
        return { name, path }
      })
    : []
}

export function newFolderParts(name: string): string[] {
  return name
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
}

type FolderActionLabelOptions = {
  newFolderOpen: boolean
  move: boolean
  sameFolder: boolean
  current: string
  chosenName: string
  actionVerb?: string
}
export function folderActionLabel({
  newFolderOpen,
  move,
  sameFolder,
  current,
  chosenName,
  actionVerb = 'Create',
}: FolderActionLabelOptions): string {
  if (newFolderOpen) {
    if (!move) return `${actionVerb} here`
    return 'Create and move here'
  }
  if (!move) return `${actionVerb} in ${chosenName}`
  if (!sameFolder) return `Move to ${chosenName}`
  return current ? `Already in ${chosenName}` : 'Already at the vault root'
}
export function folderPreview(current: string, parts: string[]): string[] {
  return current ? [...current.split('/'), ...parts] : parts
}
