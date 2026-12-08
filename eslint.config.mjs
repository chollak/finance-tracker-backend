// ESLint of the backend, the bot, the scripts and the tests (#839): typescript-eslint's type-checked rules. The web app
// has its own (webapp/eslint.config.js). `npm run lint`, a step of `npm run verify`.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import { defineConfig, globalIgnores } from 'eslint/config';

/** Rules on values typed `any`: reading parsed JSON, SQL rows and test answers is exactly that. */
const ANY_RULES = [
  '@typescript-eslint/no-explicit-any',
  '@typescript-eslint/no-unsafe-assignment',
  '@typescript-eslint/no-unsafe-member-access',
  '@typescript-eslint/no-unsafe-argument',
  '@typescript-eslint/no-unsafe-call',
  '@typescript-eslint/no-unsafe-return',
];
const off = rules => Object.fromEntries(rules.map(rule => [rule, 'off']));

export default defineConfig([
  globalIgnores(['dist', 'public', 'webapp', 'ios', 'coverage', 'data', 'node_modules', '**/*.js', '**/*.mjs', '**/*.cjs']),
  {
    files: ['src/**/*.ts', 'scripts/**/*.ts', 'tests/**/*.ts'],
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.eslint.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // The bugs this is for (#839): a promise nobody waits for or catches — in Express 4 an async handler's throw is an
      // unhandled rejection that ends the process (asyncHandler.ts)
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      // Not consistent-type-imports: with emitDecoratorMetadata (TypeORM entities) a class imported as a type only is
      // gone from the decorator's metadata at run time, and the fix would rewrite ~1300 imports at once
      // `_name` is unused on purpose: a parameter an interface or Express needs, a field left out of a copy
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true,
      }],
      // `declare global { namespace Express … }` is how Express's Request is extended
      '@typescript-eslint/no-namespace': ['error', { allowDeclarations: true }],
      // Narrow no-break spaces are what money is written with (formatMoney, bank statements): in strings and patterns
      'no-irregular-whitespace': ['error', { skipStrings: true, skipRegExps: true, skipTemplates: true, skipComments: true }],
      // An async method that does not await keeps the shape of the interface it implements
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    // Scripts read JSON and SQL rows they then check by hand
    files: ['scripts/**/*.ts'],
    rules: off(ANY_RULES),
  },
  {
    // Tests read answers as `any`, and Jest's mocks pass methods around unbound
    files: ['tests/**/*.ts'],
    rules: {
      ...off(ANY_RULES),
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      // A test's message says what it got, whatever it is
      '@typescript-eslint/restrict-template-expressions': 'off',
      '@typescript-eslint/no-base-to-string': 'off',
      // A test may reject with what a fake throws, alias a stand, hand Express an async fake, await a value on purpose
      '@typescript-eslint/prefer-promise-reject-errors': 'off',
      '@typescript-eslint/no-this-alias': 'off',
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false }],
      '@typescript-eslint/await-thenable': 'off',
      '@typescript-eslint/no-unnecessary-type-assertion': 'off',
    },
  },
]);
