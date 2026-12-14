type SetupRoute = 'vault-setup' | 'settings-library'

const SETUP_ROUTES = new Map<string, SetupRoute>([
  ['typo://setup/vault', 'vault-setup'],
  ['typo://settings/library', 'settings-library'],
])

export function parseSetupRoute(url: string | null | undefined): SetupRoute | null {
  if (!url) return null
  return SETUP_ROUTES.get(url) ?? null
}
