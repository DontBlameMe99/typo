// Routes the Quick Settings tiles send when they are unavailable. Kotlin owns
// the URL strings in QuickTileService, this parser owns what they mean in JS.
export type SetupRoute = 'vault-setup' | 'settings-library'

const SETUP_ROUTES: Record<string, SetupRoute> = {
  'typo://setup/vault': 'vault-setup',
  'typo://settings/library': 'settings-library',
}

export function parseSetupRoute(url: string | null | undefined): SetupRoute | null {
  if (!url) return null
  return SETUP_ROUTES[url] ?? null
}
