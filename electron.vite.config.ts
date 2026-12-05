import { cpSync, createReadStream, existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const root = import.meta.dirname
const pdfjsRoot = resolve(root, 'node_modules/pdfjs-dist')
const pdfjsAssetDirs = ['cmaps', 'standard_fonts', 'wasm', 'iccs']

// pdf.js loads CMaps, standard fonts and WASM decoders by URL at runtime.
function pdfjsAssets(): Plugin {
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const file = resolve(pdfjsRoot, '.' + decodeURIComponent((req.url ?? '').split('?')[0]))
        if (!file.startsWith(pdfjsRoot) || !existsSync(file) || !statSync(file).isFile()) return next()
        if (file.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm')
        createReadStream(file).pipe(res)
      })
    },
    writeBundle(options) {
      for (const dir of pdfjsAssetDirs) {
        cpSync(resolve(pdfjsRoot, dir), resolve(options.dir!, 'pdfjs', dir), { recursive: true })
      }
    },
  }
}

// The dev server needs an inline script (React refresh) and a websocket (HMR) that the shipped CSP forbids.
function devCsp(): Plugin {
  return {
    name: 'dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html
        .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
        .replace("connect-src 'self'", "connect-src 'self' ws:")
    },
  }
}

const shared = { '@shared': resolve(root, 'src/shared') }

export default defineConfig({
  main: {
    resolve: { alias: shared },
  },
  preload: {
    resolve: { alias: shared },
    build: {
      rollupOptions: {
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    resolve: {
      alias: {
        ...shared,
        '@foliate': resolve(root, 'vendor/foliate-js'),
      },
    },
    plugins: [react(), pdfjsAssets(), devCsp()],
  },
})
