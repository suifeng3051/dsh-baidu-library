import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const workerPath = require.resolve('pdfjs-dist/build/pdf.worker.min.mjs')
const workerSource = readFileSync(workerPath, 'utf8')

const inlinePdfWorker = {
  name: 'inline-pdf-worker',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^virtual:pdf-worker$/ }, () => ({
      path: 'pdf-worker',
      namespace: 'pdf-worker',
    }))
    buildApi.onLoad({ filter: /.*/, namespace: 'pdf-worker' }, () => ({
      contents: `export default ${JSON.stringify(workerSource)};`,
      loader: 'js',
    }))
  },
}

await build({
  entryPoints: ['src/client.js'],
  bundle: true,
  format: 'iife',
  target: 'chrome120',
  minify: true,
  legalComments: 'eof',
  outfile: 'client.js',
  plugins: [inlinePdfWorker],
})
