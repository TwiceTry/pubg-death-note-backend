// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
      rules: {
        // ── 刻意关闭 ────────────────────────────────────────────
        //
        // `any` 在这个项目里是必要的：PUBG 官方 API 的响应结构巨大且版本会变，
        // Prisma raw 查询的返回值也没有静态类型。给几百处加类型注解的收益
        // 远小于维护成本，所以明确接受，而不是用 disable 注释掩盖。
        '@typescript-eslint/no-explicit-any': 'off',

        // 「async 但没有 await」在服务层是有意为之：签名返回 Promise 是为了
        // 接口一致（调用方统一 await），实现内暂时同步。删掉 async 会让返回
        // 类型从 Promise<T> 变成 T，破坏所有调用方。
        '@typescript-eslint/require-await': 'off',

        // ── 从 error 降为 warn ──────────────────────────────────
        //
        // 这六条都源于 any 的传染性（API 响应 / raw 查询 / JSON.parse）。
        // 保留为 warn 是为了让新代码尽量收敛类型，但不阻断构建。
        '@typescript-eslint/no-unsafe-assignment': 'warn',
        '@typescript-eslint/no-unsafe-member-access': 'warn',
        '@typescript-eslint/no-unsafe-call': 'warn',
        '@typescript-eslint/no-unsafe-return': 'warn',
        '@typescript-eslint/no-unsafe-argument': 'warn',
        '@typescript-eslint/no-unsafe-enum-comparison': 'warn',

        // ── 保持 error ──────────────────────────────────────────
        //
        // 漏 await 是真实 bug 来源（未捕获的 rejection 会让进程静默失败）；
        // 未使用变量通常意味着逻辑没写完。这两类必须修。
        '@typescript-eslint/no-floating-promises': 'error',
        '@typescript-eslint/no-unused-vars': [
          'error',
          {
            // 下划线前缀表示「有意不用」（解构占位 / 接口签名要求）
            argsIgnorePattern: '^_',
            varsIgnorePattern: '^_',
          },
        ],

        'prettier/prettier': ['error', { endOfLine: 'auto' }],
      },
  },
);
