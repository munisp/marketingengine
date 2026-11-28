import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
  },
  {
    // shadcn/ui modules intentionally co-locate components and variants.
    files: ['src/components/ui/**/*.tsx', 'src/providers/**/*.tsx', 'src/components/product/workspace-provider.tsx'],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
  {
    // These generated form/layout surfaces synchronize external data into drafts.
    files: ['src/components/AuthLayout.tsx', 'src/pages/Settings.tsx'],
    rules: { 'react-hooks/set-state-in-effect': 'off' },
  },
])
