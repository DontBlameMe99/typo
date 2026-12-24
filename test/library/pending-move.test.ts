import { describe, expect, test } from 'bun:test'
import { pendingMoveApplies } from '../../src/app/shared'
import type { Vault } from '../../src/model/types'

const vault: Vault = {
  uri: 'content://com.android.externalstorage.documents/tree/primary%3AVault',
  name: 'Vault',
}
const other: Vault = { uri: `${vault.uri}-other`, name: 'Other' }

describe('pendingMoveApplies', () => {
  test('a vault switch mid-move blocks the result and the failure restore', () => {
    expect(pendingMoveApplies(vault, vault)).toBe(true)
    expect(pendingMoveApplies(vault, { ...vault, name: 'Renamed' })).toBe(true)
    expect(pendingMoveApplies(vault, other)).toBe(false)
    expect(pendingMoveApplies(vault, null)).toBe(false)
    expect(pendingMoveApplies(vault, undefined)).toBe(false)
  })
})
