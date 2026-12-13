import { describe, expect, test } from 'bun:test'
import { pendingMoveApplies } from '../src/app/shared'
import type { Vault } from '../src/types'

const vault: Vault = {
  uri: 'content://com.android.externalstorage.documents/tree/primary%3AVault',
  name: 'Vault',
}
const other: Vault = { uri: `${vault.uri}-other`, name: 'Other' }

describe('pendingMoveApplies', () => {
  test('a queued move still applies in the vault it was confirmed in', () => {
    expect(pendingMoveApplies(vault, vault)).toBe(true)
    expect(pendingMoveApplies(vault, { ...vault, name: 'Renamed' })).toBe(true)
  })

  test('a vault switch mid-move blocks the result and the failure restore', () => {
    expect(pendingMoveApplies(vault, other)).toBe(false)
  })

  test('no current vault blocks the apply', () => {
    expect(pendingMoveApplies(vault, null)).toBe(false)
    expect(pendingMoveApplies(vault, undefined)).toBe(false)
  })
})
