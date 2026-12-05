/// <reference types="vite/client" />
import type { LumenApi } from '@shared/api'

declare global {
  interface Window {
    lumen: LumenApi
  }
}

export {}
