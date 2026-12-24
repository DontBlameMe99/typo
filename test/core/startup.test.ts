import { describe, expect, test } from 'bun:test'
import { isProcessStart } from '../../scripts/startup'

describe('isProcessStart', () => {
  const line = (fields: string) => `1762680729.080  649  677 I am_proc_start: [${fields}]`

  test('matches the app process', () => {
    expect(
      isProcessStart(
        line(
          '0,30482,10241,org.dontblameme.typo,next-top-activity,{org.dontblameme.typo/.MainActivity}'
        ),
        'org.dontblameme.typo'
      )
    ).toBe(true)
  })

  test('ignores a WebView sandbox process that names the app', () => {
    expect(
      isProcessStart(
        line(
          '0,30529,99053,com.google.android.webview:sandboxed_process0:org.chromium.content.app.SandboxedProcessService0:0,bound-service,{org.dontblameme.typo/org.chromium.content.app.SandboxedProcessService0:0}'
        ),
        'org.dontblameme.typo'
      )
    ).toBe(false)
  })
})
