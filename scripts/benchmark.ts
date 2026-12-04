import { type ChangeSet, EditorState } from '@codemirror/state'
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { createCompiler, initializeCompiler } from '../src/compiler/engine'
import { fingerprint } from '../src/compiler/fingerprint'
import { PdfWorkspace } from '../src/compiler/workspace'
import { notePreview, noteTime, sortNotes } from '../src/core'
import { mapSyntaxRanges, setSyntaxRanges } from '../src/editor/ghost'
import { isLiteralPosition } from '../src/editor/literal'
import { applyEditorChange, editorMessage } from '../src/editor/protocol'
import { TypstSyntax, typstLanguage } from '../src/editor/syntax'
import { parseVaultIndex, serializeVaultIndex } from '../src/library-index'
import { sortedNoteRows } from '../src/library-rows'
import { createNoteSearch } from '../src/search/engine'
import { SearchTransport } from '../src/search/transport'
import type { Note } from '../src/types'

// Measurements are only comparable within one method. Changing how a workload is
// timed invalidates the recorded ceilings.
export const METHOD = 2

export type Measurement = {
  name: string
  criterion: string
  budgetMs: number
  samples: number
  repeat: number
  medianMs: number
  p95Ms: number
  // Operation time at the 99th percentile, which is the maximum when a workload
  // runs a handful of times. Timed per operation instead of sampled with a timer,
  // so one scheduler stall in a batched workload cannot reach the ceiling gate.
  maxTimerGapMs: number
}

const FRAME_MS = 16.7
const TWO_FRAMES_MS = 33.4

function notesFor(count: number, sourceLines = 100): Note[] {
  return Array.from({ length: count }, (_, i) => ({
    uri: `content://${i}`,
    path: `folder_${i % 20}/note_${i}.typ`,
    title: `Lecture ${i} mathematics`,
    source:
      `#title[Lecture ${i}]\n` +
      Array.from(
        { length: sourceLines },
        (_, j) =>
          `Paragraph ${j}: Understanding algebra, probability and the mathematics of physical systems ${i}.`
      ).join('\n'),
    modifiedAt: 1,
  }))
}

type Workload = {
  name: string
  criterion: string
  budgetMs: number
  // Repetitions per sample. Cheap operations repeat so one sample accumulates
  // enough work to time reliably.
  repeat?: number
  samples?: number
  warmup?: number
}

export async function runBenchmarks(read: (path: string) => Promise<Uint8Array>, quiet = false) {
  const results: Measurement[] = []
  async function measure(workload: Workload, run: () => unknown) {
    const { name, criterion, budgetMs, repeat = 1, samples = 15 } = workload
    // Warm up for a whole sample so the JIT has optimized the hot path before the
    // samples are timed. Otherwise the first round is the slow one and its spread
    // loosens the ceiling comparison.
    for (let i = 0; i < (workload.warmup ?? (repeat > 1 ? repeat : 3)); i++) await run()
    const times: number[] = []
    for (let sample = 0; sample < samples; sample++) {
      for (let iteration = 0; iteration < repeat; iteration++) {
        const start = performance.now()
        await run()
        times.push(performance.now() - start)
      }
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    times.sort((a, b) => a - b)
    const percentile = (fraction: number) =>
      times[Math.min(times.length - 1, Math.ceil(times.length * fraction) - 1)]
    const result: Measurement = {
      name,
      criterion,
      budgetMs,
      samples,
      repeat,
      medianMs: percentile(0.5),
      p95Ms: percentile(0.95),
      maxTimerGapMs: percentile(0.99),
    }
    results.push(result)
    if (!quiet) console.info(JSON.stringify(result))
  }
  const searchRepeats: Record<number, Record<string, number>> = {
    100: { names: 100, literal: 30, fuzzy: 20, missing: 40 },
    1000: { names: 20, literal: 5, fuzzy: 2, missing: 5 },
  }
  for (const count of [100, 1000]) {
    const notes = notesFor(count)
    await measure(
      {
        name: `search/${count}/first-content`,
        criterion: 'first search after launch builds the index',
        budgetMs: count === 100 ? FRAME_MS : 100,
        samples: 10,
        warmup: 1,
      },
      async () => {
        const result = await createNoteSearch(notes)('probability', 'all')
        if (result.length !== count) throw new Error('Incomplete search results')
      }
    )
    const search = createNoteSearch(notes)
    for (const [label, query, mode] of [
      ['names', 'lec42', 'names'],
      ['literal', 'probability', 'all'],
      ['fuzzy', 'unmt', 'all'],
      ['missing', 'zzq', 'all'],
    ] as const)
      await measure(
        {
          name: `search/${count}/${label}`,
          criterion:
            count === 100 ? 'search-as-you-type within one frame' : 'search within two frames',
          budgetMs: count === 100 ? FRAME_MS : TWO_FRAMES_MS,
          repeat: searchRepeats[count][label],
        },
        () => search(query, mode)
      )
  }
  const transportNotes = notesFor(1000)
  const transport = new SearchTransport()
  transport.request(transportNotes, '', 'all')
  await measure(
    {
      name: 'search/1000/transport-queries',
      criterion: 'prepare 200 queries without rescanning unchanged notes',
      budgetMs: TWO_FRAMES_MS,
      samples: 10,
      warmup: 1,
    },
    () => {
      for (let index = 0; index < 200; index++)
        transport.request(transportNotes, `query${index % 7}`, 'all')
    }
  )
  for (const count of [1000, 5000]) {
    const notes = notesFor(count, 0)
    for (const sort of ['name-asc', 'name-desc', 'modified-desc'] as const)
      await measure(
        {
          name: `library/${count}/sort-${sort}`,
          criterion: `sort ${count} notes within one frame`,
          budgetMs: FRAME_MS,
          samples: 10,
        },
        () => {
          const sorted = sortNotes(notes, sort)
          if (sorted.length !== notes.length) throw new Error('Sort dropped notes')
        }
      )
  }
  let incrementalNotes = notesFor(1000)
  const incremental = createNoteSearch(incrementalNotes)
  await incremental('probability', 'content')
  let edit = 0
  await measure(
    {
      name: 'search/1000/reindex',
      criterion: '64 edited notes reindex within two frames',
      budgetMs: TWO_FRAMES_MS,
      samples: 5,
      warmup: 1,
    },
    () => {
      for (let i = 0; i < 64; i++) {
        incrementalNotes = incrementalNotes.map((note, index) =>
          index === 0 ? { ...note, source: `${note.source}\nEdited ${++edit}` } : note
        )
        incremental.update(incrementalNotes)
      }
    }
  )
  await measure(
    {
      name: 'search/1000/update-content',
      criterion: 'index a typed edit and query within two frames',
      budgetMs: TWO_FRAMES_MS,
      repeat: 2,
      samples: 5,
      warmup: 1,
    },
    async () => {
      incrementalNotes = incrementalNotes.map((note, index) =>
        index === 0 ? { ...note, source: `${note.source}\nEdited ${++edit}` } : note
      )
      for (let i = 0; i < 3; i++) {
        incrementalNotes = incrementalNotes.map((note, index) =>
          index === 0 ? { ...note, source: `${note.source}\nEdited ${++edit}` } : note
        )
        incremental.update(incrementalNotes)
        const result = await incremental('probability', 'all')
        if (result.length !== 1000) throw new Error('Incomplete search results')
      }
    }
  )
  const previewNotes = notesFor(1000)
  await measure(
    {
      name: 'library/1000/first-previews',
      criterion: 'build a thousand card previews within 100 ms',
      budgetMs: 100,
      samples: 20,
      warmup: 1,
    },
    () => {
      for (const note of previewNotes) notePreview({ ...note })
    }
  )
  const cardNow = Date.UTC(2026, 10, 25, 12)
  const cardTimes = Array.from(
    { length: 1000 },
    (_, index) => cardNow - (6 + (index % 365)) * 86_400_000
  )
  await measure(
    {
      name: 'library/1000/card-dates',
      criterion: 'format a thousand card dates within one frame',
      budgetMs: FRAME_MS,
      samples: 20,
      warmup: 1,
    },
    () => {
      for (const modifiedAt of cardTimes) noteTime(modifiedAt, cardNow)
    }
  )
  const editorBase = Array.from(
    { length: 10000 },
    (_, i) => `#let value${i} = ${i} // A comment`
  ).join('\n')
  await measure(
    {
      name: 'editor/10000/change',
      criterion: '30,000 editor changes within two frames',
      budgetMs: TWO_FRAMES_MS,
      repeat: 2,
      samples: 5,
      warmup: 1,
    },
    () => {
      let source = editorBase
      const change = { from: source.length, to: source.length, insert: 'x' }
      for (let i = 0; i < 30000; i++) {
        const message = editorMessage(
          JSON.stringify({ type: 'change', documentId: 'note:1', session: 1, change }),
          'note:1'
        )
        if (message?.type !== 'change') throw new Error('Invalid editor change')
        source = applyEditorChange(source, message.change)
        change.from = source.length
        change.to = source.length
      }
    }
  )
  const rangeSource = 'a'.repeat(200_000)
  const highlightRanges = Array.from({ length: 20_000 }, (_, index) => ({
    from: index * 10,
    to: index * 10 + 8,
    style: index % 3 === 0 ? 'comment' : index % 3 === 1 ? 'string' : 'number',
  }))
  const rangeView = {} as Parameters<typeof setSyntaxRanges>[0]
  await measure(
    {
      name: 'editor/20000-ranges/map-stalled',
      criterion: 'record a thousand edits while highlighting is stalled',
      budgetMs: TWO_FRAMES_MS,
      samples: 5,
      warmup: 1,
    },
    () => {
      let state = EditorState.create({ doc: rangeSource })
      setSyntaxRanges(rangeView, state.doc, highlightRanges)
      for (let index = 0; index < 1000; index++) {
        const transaction = state.update({
          changes: { from: rangeSource.length + index, insert: 'x' },
        })
        state = transaction.state
        mapSyntaxRanges(rangeView, transaction.startState.doc, state.doc, transaction.changes)
      }
    }
  )
  await measure(
    {
      name: 'editor/20000-ranges/map',
      criterion: 'record a thousand edits with fresh ranges every 32 edits',
      budgetMs: TWO_FRAMES_MS,
      samples: 5,
      warmup: 1,
    },
    () => {
      let state = EditorState.create({ doc: rangeSource })
      setSyntaxRanges(rangeView, state.doc, highlightRanges)
      for (let index = 0; index < 1000; index++) {
        const transaction = state.update({
          changes: { from: rangeSource.length + index, insert: 'x' },
        })
        state = transaction.state
        mapSyntaxRanges(rangeView, transaction.startState.doc, state.doc, transaction.changes)
        if (index % 32 === 31) setSyntaxRanges(rangeView, state.doc, highlightRanges)
      }
    }
  )
  const literalSteps: { changes: ChangeSet; inverse: ChangeSet }[] = []
  let literalState = EditorState.create({ doc: rangeSource })
  for (let index = 0; index < 32; index++) {
    const transaction = literalState.update({
      changes: { from: rangeSource.length + index, insert: 'x' },
    })
    literalSteps.push({
      changes: transaction.changes,
      inverse: transaction.changes.invert(transaction.startState.doc),
    })
    literalState = transaction.state
  }
  await measure(
    {
      name: 'editor/20000-ranges/literal',
      criterion: 'check a thousand caret positions with 32 pending edits',
      budgetMs: FRAME_MS,
      samples: 10,
      warmup: 1,
    },
    () => {
      for (let index = 0; index < 1000; index++)
        isLiteralPosition(highlightRanges, (index * 19) % literalState.doc.length, literalSteps)
    }
  )
  const language = await typstLanguage(
    await read('node_modules/web-tree-sitter/web-tree-sitter.wasm'),
    await read('node_modules/@lumis-sh/wasm-typst/tree-sitter-typst.wasm')
  )
  for (const lines of [1000, 10000]) {
    const original = Array.from(
      { length: lines },
      (_, i) => `#let value${i} = ${i} // A comment`
    ).join('\n')
    await measure(
      {
        name: `syntax/${lines}/open`,
        criterion: lines === 1000 ? 'highlight an opened note' : 'highlight a huge note',
        budgetMs: lines === 1000 ? TWO_FRAMES_MS : 100,
        repeat: lines === 1000 ? 2 : 1,
        samples: 5,
        warmup: 1,
      },
      () => {
        const syntax = new TypstSyntax(language)
        try {
          syntax.highlights(original, { from: 0, to: 1000 })
        } finally {
          syntax.destroy()
        }
      }
    )
    const syntax = new TypstSyntax(language)
    try {
      syntax.highlights(original, { from: 0, to: 1000 })
      await measure(
        {
          name: `syntax/${lines}/scroll`,
          criterion: 'highlight a scrolled window within one frame',
          budgetMs: FRAME_MS,
          repeat: 50,
        },
        () => syntax.highlights(original, { from: original.length - 1000, to: original.length })
      )
      let source = original
      await measure(
        {
          name: `syntax/${lines}/type-at-end`,
          criterion:
            lines === 1000
              ? 'highlight a keystroke within one frame'
              : 'highlight a keystroke on a huge note within three frames',
          budgetMs: lines === 1000 ? FRAME_MS : 50,
          repeat: lines === 1000 ? 10 : 1,
        },
        () => {
          source += 'x'
          syntax.highlights(source, { from: source.length - 1000, to: source.length })
        }
      )
    } finally {
      syntax.destroy()
    }
  }
  await measure(
    {
      name: 'compiler/initialize',
      criterion: 'compiler startup within 400 ms',
      budgetMs: 400,
      // Only the first call initializes the module, so it is measured once.
      samples: 1,
      warmup: 0,
    },
    async () => {
      await initializeCompiler(
        await read(
          'node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm'
        )
      )
    }
  )
  const fonts = await Promise.all(
    ['LibertinusSerif-Regular.otf', 'NewCMMath-Regular.otf'].map((name) =>
      read(`assets/fonts/typst/${name}`)
    )
  )
  const files = new Map<string, Uint8Array>()
  const encode = (value: string) => new TextEncoder().encode(value)
  const note = (pages: number) =>
    encode(
      Array.from(
        { length: pages },
        (_, i) => `= Page ${i + 1}\n\nÜber. Math: $x^2 + 1$.\n${'A short paragraph. '.repeat(100)}`
      ).join('\n#pagebreak()\n')
    )
  for (const pages of [1, 20]) {
    files.set('/vault/main.typ', note(pages))
    await measure(
      {
        name: `compiler/${pages}-pages/cold`,
        criterion: 'cold compile within 100 ms',
        budgetMs: 100,
        repeat: pages === 1 ? 4 : 2,
        samples: 5,
        warmup: 1,
      },
      async () => {
        const compiler = await createCompiler(files, fonts, new Map())
        try {
          if (!compiler.compile('main.typ').pdf) throw new Error('Compilation failed')
        } finally {
          compiler.dispose()
        }
      }
    )
    const compiler = await createCompiler(files, fonts, new Map())
    try {
      await measure(
        {
          name: `compiler/${pages}-pages/warm`,
          criterion:
            pages === 1 ? 'warm recompile within one frame' : 'warm recompile within two frames',
          budgetMs: pages === 1 ? FRAME_MS : TWO_FRAMES_MS,
          repeat: pages === 1 ? 15 : 2,
          samples: 10,
        },
        () => {
          if (!compiler.compile('main.typ').pdf) throw new Error('Compilation failed')
        }
      )
    } finally {
      compiler.dispose()
    }
  }
  const hashed = Array.from({ length: 1000 }, (_, index) => btoa(`${index}:${'abc'.repeat(3200)}`))
  await measure(
    {
      name: 'fingerprint/12mb',
      criterion: 'hash a full vault fingerprint within three frames',
      budgetMs: 50,
      samples: 5,
      warmup: 1,
    },
    () => {
      for (const value of hashed) fingerprint(value)
    }
  )
  let revision = 0
  const body = 'abc'.repeat(3200)
  const workspace = new PdfWorkspace({
    readFiles: async () => {
      const base64 = btoa(`${revision}:${body}`)
      return Array.from({ length: 1000 }, (_, i) => ({ path: `note_${i}.typ`, base64 }))
    },
    compile: async () => {
      throw new Error('No notes should compile')
    },
    storage: {
      read: async () => null,
      save: async () => {},
      cache: async () => '',
      bytes: async () => new Uint8Array(),
      stamp: async () => null,
      write: async () => '',
      hash: async () => {},
    },
  })
  try {
    await measure(
      {
        name: 'workspace/1000-files/unchanged-refresh',
        criterion: 'refresh an unchanged vault within one frame',
        budgetMs: FRAME_MS,
        repeat: 10,
        samples: 5,
        warmup: 1,
      },
      () => workspace.refresh()
    )
    await measure(
      {
        name: 'workspace/1000-files/changed-refresh',
        criterion: 'refresh a changed vault within 100 ms',
        budgetMs: 100,
        samples: 5,
        warmup: 1,
      },
      () => {
        revision++
        return workspace.refresh()
      }
    )
  } finally {
    workspace.dispose()
  }
  const largeSource = 'abc'.repeat(170_000)
  const largeNote: Note = {
    uri: 'content://large',
    path: 'large.typ',
    title: 'Large note',
    source: largeSource,
    modifiedAt: 1,
  }
  await measure(
    {
      name: 'workspace/510kb/render',
      criterion: 'hash a large note once per preview request',
      budgetMs: TWO_FRAMES_MS,
      samples: 10,
      warmup: 1,
    },
    async () => {
      const previewWorkspace = new PdfWorkspace({
        readFiles: async () => [],
        compile: async () => ({ base64: 'cGRm', dependencies: [] }),
        storage: {
          read: async () => null,
          save: async () => {},
          cache: async () => 'file://record',
          bytes: async () => new Uint8Array([1]),
          stamp: async () => 'stamp',
          write: async () => 'file://output',
          hash: async () => {},
        },
      })
      try {
        await previewWorkspace.refresh()
        const preview = await previewWorkspace.render(largeNote, largeSource)
        if (!preview.uri) throw new Error('Missing preview')
      } finally {
        previewWorkspace.dispose()
      }
    }
  )
  // The first library frame after launch: parsing the cached index and building
  // the root rows. Native reads are outside this measurement, so a regression
  // here is JS work that blocks the first paint on every device.
  for (const count of [100, 1000]) {
    const vault = {
      uri: 'content://com.android.externalstorage.documents/tree/primary%3APerf',
      name: 'Perf',
    }
    const cached = serializeVaultIndex(vault, {
      notes: notesFor(count).map((note) => ({
        ...note,
        uri: `${vault.uri}/document/${encodeURIComponent(note.path)}`,
      })),
      folders: [''],
    })
    await measure(
      {
        name: `startup/${count}/first-rows`,
        criterion:
          count === 100
            ? 'cached library rows ready within one frame'
            : 'cached library rows ready within two frames',
        budgetMs: count === 100 ? FRAME_MS : TWO_FRAMES_MS,
        samples: 10,
        warmup: 1,
      },
      () => {
        const library = parseVaultIndex(cached, vault)
        if (!library || library.notes.length !== count) throw new Error('Invalid cached index')
        const rows = sortedNoteRows(new Map(), '', library.notes, 'name-asc')
        if (rows.length !== count) throw new Error('Incomplete library rows')
      }
    )
  }
  // Opening a PDF is engine work before any pixels exist: parsing the document,
  // measuring every page, and decoding the content stream and text of a page.
  // These run last and load PDF.js here, so the workloads above are measured in
  // the process they were measured in before this document viewer existed.
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  files.set('/vault/main.typ', note(20))
  const viewerPdf = await (async () => {
    const compiler = await createCompiler(files, fonts, new Map())
    try {
      const pdf = compiler.compile('main.typ').pdf
      if (!pdf) throw new Error('The PDF fixture failed to compile.')
      return pdf
    } finally {
      compiler.dispose()
    }
  })()
  const openPdf = () => getDocument({ data: viewerPdf.slice(), useSystemFonts: false })
  async function preparePage(pdf: PDFDocumentProxy, number: number) {
    const page = await pdf.getPage(number)
    try {
      await page.getOperatorList()
      const text = await page.getTextContent()
      if (!text.items.length) throw new Error('The page has no text')
    } finally {
      page.cleanup()
    }
  }
  await measure(
    {
      name: 'pdf/20-pages/open',
      criterion: 'open a twenty page PDF within 100 ms',
      budgetMs: 100,
      samples: 5,
      warmup: 1,
    },
    async () => {
      const task = openPdf()
      try {
        const pdf = await task.promise
        if (pdf.numPages !== 20) throw new Error('The PDF fixture changed its page count')
        // The viewer measures every page in bounded batches before it lays out.
        for (let start = 1; start <= pdf.numPages; start += 16) {
          const numbers: number[] = []
          for (let number = start; number <= Math.min(start + 15, pdf.numPages); number++)
            numbers.push(number)
          for (const page of await Promise.all(numbers.map((number) => pdf.getPage(number)))) {
            page.getViewport({ scale: 1 })
            page.cleanup()
          }
        }
        await preparePage(pdf, 1)
      } finally {
        await task.destroy()
      }
    }
  )
  const viewerTask = openPdf()
  const viewerDocument = await viewerTask.promise
  let prepared = 4
  try {
    await measure(
      {
        name: 'pdf/20-pages/page',
        criterion: 'prepare a page that scrolls into view within one frame',
        budgetMs: FRAME_MS,
        repeat: 4,
        samples: 5,
        warmup: 2,
      },
      async () => {
        prepared = prepared === 20 ? 4 : prepared + 1
        await preparePage(viewerDocument, prepared)
      }
    )
  } finally {
    await viewerTask.destroy()
  }
  return results
}

async function main() {
  const { cpus, platform, release } = await import('node:os')
  const results = await runBenchmarks(
    async (path) => new Uint8Array(await Bun.file(path).arrayBuffer()),
    process.argv.includes('--json')
  )
  console.log(
    JSON.stringify(
      {
        method: METHOD,
        runtime: `Bun ${Bun.version}`,
        os: `${platform()} ${release()}`,
        cpu: cpus()[0]?.model,
        results,
      },
      null,
      2
    )
  )
}

if (import.meta.main) void main()
