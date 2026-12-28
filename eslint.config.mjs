import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import prettierConfig from "eslint-config-prettier";
import globals from "globals";

export default tseslint.config(
  { ignores: [".claude", "dist", "src-tauri", "node_modules"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='onDragStart']",
          message:
            "HTML drag and drop does nothing in the Windows app. Use useListDrag or useDragOnto from src/components.",
        },
      ],
      // The desktop's `confirm` returns a promise; see src/lib/confirm.ts.
      "no-restricted-globals": [
        "error",
        { name: "confirm", message: "Await confirmAction from @/lib/confirm." },
      ],
      "no-restricted-properties": [
        "error",
        ...["window", "globalThis"].map((object) => ({
          object,
          property: "confirm",
          message: "Await confirmAction from @/lib/confirm.",
        })),
      ],
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  prettierConfig,
);
