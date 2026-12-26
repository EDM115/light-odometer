import { defineConfig } from "oxfmt"

export default defineConfig({
  ignorePatterns: ["dist/", "pnpm-lock.yaml", ".github/", "README.md"],
  printWidth: 320,
  semi: false,
  sortImports: true,
  sortPackageJson: false,
})
