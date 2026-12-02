import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "src-tauri/**", "docs/**", "artifacts/**", "test-results/**"] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended
);
