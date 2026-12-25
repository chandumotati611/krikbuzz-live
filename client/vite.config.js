import tailwindcss from '@tailwindcss/vite'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

export default {
  plugins: [tailwindcss(), {
    name: 'offline-scorecard',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const shell = ['/', '/manifest.webmanifest', '/icon.svg',
        '/icons/icc.png', '/icons/bcci.png', '/icons/aus.png',
        ...Object.keys(bundle).filter(name => name.startsWith('assets/')).map(name => '/' + name)]
      const revision = createHash('sha256').update(JSON.stringify(shell))
        .update(bundle['index.html'].source).digest('hex').slice(0,16)
      const source = readFileSync(new URL('./sw.js', import.meta.url), 'utf8')
        .replace('__SHELL__', JSON.stringify(shell)).replace('__REVISION__', JSON.stringify(revision))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    }
  }]
}
