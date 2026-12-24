import { useMemo, useState } from 'react'
import { Keyboard, ScrollView, Text } from 'react-native'
import type { Note, Vault } from '../../model/types'
import { useTheme } from '../../theme/theme'
import { listHeadings } from '../../vault/append'
import { isRootTemplate } from '../../vault/core'
import type { QuickAppendTarget } from '../../vault/quick-append-config'
import { SearchBox } from '../components/SearchBox'
import { useStyles } from '../styles'
import { BottomSheet, SheetRow } from '../ui'

export function QuickAppendSheet({
  vault,
  notes,
  current,
  onSave,
  onClear,
  onClose,
}: {
  vault: Vault
  notes: Note[]
  current: QuickAppendTarget | null
  onSave: (target: QuickAppendTarget) => void
  onClear: () => void
  onClose: () => void
}) {
  const s = useStyles()
  const { colors } = useTheme()
  const [note, setNote] = useState<Note | null>(null)
  const [query, setQuery] = useState('')
  const needle = query.trim().toLocaleLowerCase()
  const choices = useMemo(
    () =>
      [...notes]
        .filter((candidate) => !isRootTemplate(candidate.path))
        .filter(
          (candidate) =>
            !needle ||
            candidate.path.toLocaleLowerCase().includes(needle) ||
            candidate.title.toLocaleLowerCase().includes(needle)
        )
        .sort((a, b) => a.path.localeCompare(b.path))
        .slice(0, 60),
    [needle, notes]
  )
  const sections = useMemo(() => {
    if (!note) return { headings: [] as ReturnType<typeof listHeadings>, duplicates: false }
    const all = listHeadings(note.source)
    const counts = new Map<string, number>()
    for (const heading of all) counts.set(heading.text, (counts.get(heading.text) ?? 0) + 1)
    return {
      headings: all
        .filter((heading) => counts.get(heading.text) === 1)
        .filter((heading) => !needle || heading.text.toLocaleLowerCase().includes(needle))
        .slice(0, 60),
      duplicates: [...counts.values()].some((count) => count > 1),
    }
  }, [needle, note])
  const headings = sections.headings
  const backToNotes = () => {
    Keyboard.dismiss()
    setNote(null)
    setQuery('')
  }

  return (
    <BottomSheet
      title={note ? 'Choose a section' : 'Choose a note'}
      cardHeight={560}
      onClose={onClose}
      onRequestClose={() => {
        if (!note) return false
        backToNotes()
        return true
      }}
    >
      <ScrollView
        style={s.flex}
        contentContainerStyle={s.settingsBody}
        keyboardShouldPersistTaps="handled"
      >
        <SearchBox
          label={note ? 'Search sections' : 'Search notes'}
          placeholder={note ? 'Search sections' : 'Search notes'}
          value={query}
          onChangeText={setQuery}
        />
        {note ? (
          <>
            <SheetRow
              icon="arrowLeft"
              title={note.path}
              accessibilityLabel="Back to notes"
              onPress={backToNotes}
            />
            {headings.length === 0 ? (
              <Text style={[s.sheetRowPath, { padding: 16, textAlign: 'center' }]}>
                {sections.duplicates
                  ? 'Rename duplicate headings before choosing a section.'
                  : needle
                    ? 'No sections match that search.'
                    : 'This note has no headings. Add one before choosing it as a target.'}
              </Text>
            ) : (
              headings.map((heading) => {
                const selected = note.path === current?.notePath && heading.text === current.section
                return (
                  <SheetRow
                    key={`${note.path}:${heading.line}`}
                    icon={selected ? 'check' : 'file'}
                    iconColor={selected ? colors.accent : undefined}
                    title={`${'='.repeat(heading.level)} ${heading.text}`}
                    titleStyle={selected && { color: colors.accent }}
                    trailingIcon="chevronRight"
                    trailingSize={16}
                    accessibilityLabel={`Append to ${heading.text}`}
                    onPress={() => {
                      onSave({
                        vaultUri: vault.uri,
                        notePath: note.path,
                        section: heading.text,
                      })
                      onClose()
                    }}
                  />
                )
              })
            )}
          </>
        ) : choices.length === 0 ? (
          <Text style={[s.sheetRowPath, { padding: 16, textAlign: 'center' }]}>
            No notes match that search.
          </Text>
        ) : (
          choices.map((choice) => (
            <SheetRow
              key={choice.uri}
              icon="file"
              title={choice.title}
              detail={choice.path}
              trailingIcon="chevronRight"
              trailingSize={16}
              accessibilityLabel={`Choose ${choice.path}`}
              onPress={() => {
                setNote(choice)
                setQuery('')
              }}
            />
          ))
        )}
        {current && (
          <SheetRow
            icon="trash"
            title="Clear target"
            accessibilityLabel="Clear quick append target"
            onPress={() => {
              onClear()
              onClose()
            }}
          />
        )}
      </ScrollView>
    </BottomSheet>
  )
}
