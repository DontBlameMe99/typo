import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ScrollViewInstance } from 'react-native'
import { Keyboard, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { ErrorSlot } from '../ErrorBanner'
import { Icon, type IconName } from '../icons'
import { useTheme } from '../theme'
import type { Vault } from '../types'
import type { NoteFolder } from '../vault'
import { createFolder, newFolderName } from '../vault'
import {
  allowedFolders,
  folderActionLabel,
  folderChildren,
  folderCrumbs,
  folderPreview,
  newFolderParts,
} from './folder-picker'
import { errorText, folderName } from './shared'
import { useStyles } from './styles'
import { BottomSheet } from './ui'

export function FolderSheet({
  folders,
  vault,
  initial,
  excludeTree,
  defaultParent,
  mode,
  title,
  onRun,
  onFailed,
  actionVerb = 'Create',
  itemName,
  itemIcon = 'file',
  counts,
  onConfirm,
  onClose,
  onFolderCreated,
}: {
  folders: string[]
  vault: Vault
  initial: string | null
  excludeTree?: string
  defaultParent?: string
  mode: 'move' | 'create-in'
  title: string
  actionVerb?: string
  itemName?: string
  itemIcon?: IconName
  counts?: Map<string, number>
  // Applies the optimistic side synchronously and may return a token that
  // onRun and onFailed receive back, so overlapping confirms never mix up
  // whose rollback is whose. onRun does the real work behind the closing
  // sheet, and onFailed rolls the optimistic side back.
  onConfirm: (destination: string) => unknown
  onRun: (destination: string, token: unknown) => Promise<void>
  onFailed?: (cause: unknown, folders: string[], token: unknown) => void
  onClose: () => void
  onFolderCreated: (folder: NoteFolder) => void
}) {
  const s = useStyles()
  const { colors } = useTheme()
  const vaultName = vault.name
  const allowed = useMemo(() => allowedFolders(folders, excludeTree), [folders, excludeTree])
  const allowedSet = useMemo(() => new Set(allowed), [allowed])
  const [current, setCurrent] = useState(() => {
    const start = initial ?? defaultParent ?? ''
    return allowedSet.has(start) ? start : ''
  })
  const [newFolderOpen, setNewFolderOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const confirmed = useRef(false)
  const scroll = useRef<ScrollViewInstance>(null)
  const crumbScroll = useRef<ScrollViewInstance>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!allowedSet.has(current)) setCurrent('')
  }, [allowedSet, current])
  const children = useMemo(() => folderChildren(allowed, current), [allowed, current])
  const crumbs = useMemo(() => folderCrumbs(current), [current])
  const move = mode === 'move'
  const sameFolder =
    !newFolderOpen && move && defaultParent !== undefined && current === defaultParent
  const chosenName = current ? folderName(current) : vaultName
  const parts = newFolderParts(newName)
  const canCreate = parts.length > 0
  const actionDisabled = sameFolder || (newFolderOpen && !canCreate)
  const actionLabel = folderActionLabel({
    newFolderOpen,
    move,
    sameFolder,
    current,
    chosenName,
    actionVerb,
  })
  const preview = folderPreview(current, parts)
  const openNewFolder = () => {
    setNewFolderOpen(true)
    setNewName('')
    setError(null)
  }
  const closeNewFolder = () => {
    Keyboard.dismiss()
    setNewFolderOpen(false)
    setNewName('')
    setError(null)
  }
  const revealInput = useCallback(() => {
    scroll.current?.scrollToEnd({ animated: true })
  }, [])
  useEffect(() => {
    if (!newFolderOpen) return
    const early = setTimeout(revealInput, 120)
    const settled = setTimeout(revealInput, 420)
    return () => {
      clearTimeout(early)
      clearTimeout(settled)
    }
  }, [newFolderOpen, revealInput])
  useEffect(() => {
    if (!error) return
    const timer = setTimeout(revealInput, 80)
    return () => clearTimeout(timer)
  }, [error, revealInput])
  const navigate = (path: string) => {
    if (path === current) return
    setCurrent(path)
    setNewFolderOpen(false)
    setNewName('')
    setError(null)
  }
  function confirm() {
    if (confirmed.current) return
    const predicted: NoteFolder[] = []
    let destination = current
    if (newFolderOpen) {
      if (!canCreate) return
      try {
        let parent = current
        for (const [index, raw] of parts.entries()) {
          const name = newFolderName(raw)
          const path = parent ? `${parent}/${name}` : name
          if (allowedSet.has(path)) {
            // An existing intermediate folder is the path to nest into. Only
            // the final name is the folder this action was asked to create.
            if (index < parts.length - 1) {
              parent = path
              continue
            }
            throw new Error(`A folder named "${name}" already exists in "${parent || vault.name}".`)
          }
          predicted.push({ path, name })
          parent = path
        }
        destination = parent
      } catch (cause) {
        setError(errorText(cause))
        return
      }
    }
    confirmed.current = true
    setError(null)
    for (const folder of predicted) onFolderCreated(folder)
    // The parent applies its side now, then the sheet closes. Folder
    // creation and the real work finish behind it, and a failure calls
    // onFailed so the parent can roll back and say so loudly.
    const token = onConfirm(destination)
    onClose()
    void (async () => {
      try {
        for (const folder of predicted) {
          const slash = folder.path.lastIndexOf('/')
          await createFolder(vault, folder.name, slash === -1 ? '' : folder.path.slice(0, slash))
        }
        await onRun(destination, token)
      } catch (cause) {
        onFailed?.(
          cause,
          predicted.map((folder) => folder.path),
          token
        )
      }
    })()
  }
  return (
    <BottomSheet
      title={title}
      onClose={onClose}
      onRequestClose={() => {
        if (!newFolderOpen) return false
        closeNewFolder()
        return true
      }}
      cardStyle={{ backgroundColor: colors.white, borderTopWidth: 1, borderTopColor: colors.line }}
      trailing={
        itemName ? (
          <View style={s.moveFilePill}>
            <Icon name={itemIcon} size={16} color={colors.muted} />
            <Text numberOfLines={1} style={s.moveFilePillText}>
              {itemName}
            </Text>
          </View>
        ) : undefined
      }
    >
      <ScrollView
        ref={scroll}
        style={s.moveScroll}
        contentContainerStyle={s.moveScrollContent}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          if (newFolderOpen || error) revealInput()
        }}
      >
        <View style={s.moveCrumbs}>
          <Icon name={current ? 'folder' : 'home'} size={18} color={colors.muted} />
          <ScrollView
            ref={crumbScroll}
            horizontal
            showsHorizontalScrollIndicator={false}
            style={s.moveCrumbScroll}
            contentContainerStyle={s.moveCrumbRow}
            onContentSizeChange={() => crumbScroll.current?.scrollToEnd({ animated: false })}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Go to ${vaultName} root`}
              onPress={() => navigate('')}
              hitSlop={{ left: 10, right: 10 }}
              style={s.moveCrumbButton}
            >
              <Text style={[s.moveCrumb, current === '' && s.moveCrumbCurrent]}>{vaultName}</Text>
            </Pressable>
            {crumbs.map((crumb, index) => {
              const last = index === crumbs.length - 1
              return (
                <Fragment key={crumb.path}>
                  <Icon name="chevronRight" size={16} color={colors.muted} />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Go to ${crumb.path}`}
                    disabled={last}
                    onPress={() => navigate(crumb.path)}
                    hitSlop={{ left: 10, right: 10 }}
                    style={s.moveCrumbButton}
                  >
                    <Text style={[s.moveCrumb, last && s.moveCrumbCurrent]}>{crumb.name}</Text>
                  </Pressable>
                </Fragment>
              )
            })}
          </ScrollView>
        </View>
        {children.map((child) => {
          const count = counts ? (counts.get(child.path) ?? 0) : undefined
          return (
            <Pressable
              key={child.path}
              accessibilityRole="button"
              accessibilityLabel={`Open ${child.name}`}
              onPress={() => navigate(child.path)}
              style={({ pressed }) => [s.moveRow, pressed && s.pressed]}
            >
              <View style={s.moveRowIcon}>
                <Icon name="folder" size={20} color={colors.accent} />
              </View>
              <Text numberOfLines={1} style={s.moveRowName}>
                {child.name}
              </Text>
              {count !== undefined ? <Text style={s.moveRowCount}>{count}</Text> : null}
              <Icon name="chevronRight" size={18} color={colors.muted} />
            </Pressable>
          )
        })}
        {children.length === 0 ? <Text style={s.moveEmpty}>No folders in here.</Text> : null}
        {newFolderOpen ? (
          <>
            <View style={s.moveNewInputRow}>
              <Icon name="folder" size={20} color={colors.accent} />
              <TextInput
                accessibilityLabel="New folder name"
                value={newName}
                onChangeText={(value) => {
                  setNewName(value)
                  setError(null)
                }}
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={200}
                placeholder="Folder name"
                placeholderTextColor={colors.muted}
                returnKeyType="done"
                onSubmitEditing={confirm}
                cursorColor={colors.accent}
                style={s.moveNewInput}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Cancel new folder"
                hitSlop={10}
                onPress={closeNewFolder}
                style={s.moveNewClose}
              >
                <Icon name="close" size={18} color={colors.muted} />
              </Pressable>
            </View>
            {parts.length > 0 ? (
              <View style={s.movePreview}>
                <Text style={s.movePreviewLabel}>Will create</Text>
                {preview.map((part, index) => (
                  <Fragment key={preview.slice(0, index + 1).join('/')}>
                    {index > 0 ? <Icon name="chevronRight" size={14} color={colors.muted} /> : null}
                    <Text style={s.movePreviewPart}>{part}</Text>
                  </Fragment>
                ))}
              </View>
            ) : null}
            <Text style={s.moveHint}>
              {parts.length === 0
                ? 'Type a name. Use a / to nest folders.'
                : 'Type a / to nest folders.'}
            </Text>
          </>
        ) : null}
        <ErrorSlot message={error} onDismiss={() => setError(null)} style={s.sheetError} />
      </ScrollView>
      {!newFolderOpen ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Create a new folder in ${current || vaultName}`}
          onPress={openNewFolder}
          style={({ pressed }) => [s.moveRow, pressed && s.pressed]}
        >
          <View style={s.moveRowIcon}>
            <Icon name="plus" size={20} color={colors.accent} />
          </View>
          <Text numberOfLines={1} style={s.moveNewText}>
            New folder here
          </Text>
        </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={actionLabel}
        disabled={actionDisabled}
        onPress={confirm}
        style={({ pressed }) => [
          s.moveButton,
          pressed && s.pressed,
          actionDisabled && s.moveButtonDisabled,
        ]}
      >
        <Text style={[s.moveButtonText, actionDisabled && s.moveButtonTextDisabled]}>
          {actionLabel}
        </Text>
      </Pressable>
    </BottomSheet>
  )
}
