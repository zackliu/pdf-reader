import type { Theme } from './model'

/**
 * Window chrome colors per theme. The renderer paints its toolbars with them and the main
 * process paints the native title-bar overlay with them, so both always match.
 */
export const THEME_CHROME: Record<Theme, { background: string; foreground: string }> = {
  light: { background: '#f7f7f5', foreground: '#3b3b3b' },
  sepia: { background: '#f1e7d0', foreground: '#5b4636' },
  dark: { background: '#1e1f22', foreground: '#d4d4d4' },
}

export const TITLE_BAR_HEIGHT = 44
