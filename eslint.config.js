import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  { ignores: ['**/node_modules', '**/dist', '**/coverage', 'infra'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  prettier,
);
