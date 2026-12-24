import { folderName, parentFolder } from '../shared'

type FolderChild = { path: string; name: string }
type FolderCrumb = { name: string; path: string }

export function allowedFolders(folders: string[], excludeTree?: string): string[] {
  const excluded = excludeTree?.replace(/\/+$/u, '')
  return folders.filter((path) =>
    excluded === undefined
      ? true
      : excluded
        ? path !== excluded && !path.startsWith(`${excluded}/`)
        : path !== ''
  )
}
export function folderChildren(allowed: string[], current: string): FolderChild[] {
  const seen = new Set<string>()
  const children: FolderChild[] = []
  for (const path of allowed) {
    if (!path || seen.has(path) || parentFolder(path) !== current) continue
    const name = folderName(path)
    if (!name) continue
    seen.add(path)
    children.push({ path, name })
  }
  return children.sort(
    (a, b) => a.name.localeCompare(b.name) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  )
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
    .filter((part) => part && part !== '.')
}

export function folderPreview(current: string, parts: string[]): string[] {
  return current ? [...current.split('/'), ...parts] : parts
}
