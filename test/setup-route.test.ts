import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { parseSetupRoute } from '../src/setup-route'

test('the vault setup route from a dead tile', () => {
  expect(parseSetupRoute('typo://setup/vault')).toBe('vault-setup')
})

test('the settings library route from a dead append tile', () => {
  expect(parseSetupRoute('typo://settings/library')).toBe('settings-library')
})

test('unrelated URLs and empty values do not route', () => {
  expect(parseSetupRoute('typo://settings/interface')).toBeNull()
  expect(parseSetupRoute('https://example.com/settings/library')).toBeNull()
  expect(parseSetupRoute('')).toBeNull()
  expect(parseSetupRoute(null)).toBeNull()
  expect(parseSetupRoute(undefined)).toBeNull()
})

// The route strings live in Kotlin. Renaming one there must fail here, since
// no compiler on either side sees the other side's literals.
test('the routes the tiles send still parse', () => {
  const kotlin = readFileSync(
    new URL(
      '../modules/typo-quick-note/android/src/main/java/expo/modules/typoquicknote/QuickTileService.kt',
      import.meta.url
    ),
    'utf8'
  )
  const append = readFileSync(
    new URL(
      '../modules/typo-quick-note/android/src/main/java/expo/modules/typoquicknote/QuickAppendTileService.kt',
      import.meta.url
    ),
    'utf8'
  )
  expect(kotlin).toContain('routeVaultSetup = "setup/vault"')
  expect(kotlin).toContain('routeSettingsLibrary = "settings/library"')
  expect(append).toContain('routeVaultSetup')
  expect(append).toContain('routeSettingsLibrary')
  for (const route of ['setup/vault', 'settings/library']) {
    expect(parseSetupRoute(`typo://${route}`)).not.toBeNull()
  }
})
