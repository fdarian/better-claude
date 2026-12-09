---
name: bundling-plugin-hooks
description: How a Claude Code plugin in packages/ shares code with common/ (e.g. @repo/skills) by bundling its hooks module with tsdown. Invoke when a plugin's hooks import a workspace package, when adding a plugin that needs a build, or when editing @repo/skills or a bundled plugin.
---

## Why bundling

Claude Code refuses a hooks module that imports a file outside its plugin folder. So a plugin that uses `@repo/*` code ships a bundle in `hooks/dist/`. That folder is gitignored, so a plugin only works from a checkout where `pnpm run build:plugins` has run (loaded from its source folder, not from a marketplace cache copy).

Bundled today: `cc-mode`, `skill-mention`.

## Making a plugin bundled

Copy `packages/cc-mode` as the reference:

1. `package.json`: `"type": "module"`, a `"build": "tsdown"` script, and devDependencies `"@repo/skills": "workspace:*"` and `"tsdown"`.
2. `tsdown.config.ts`: entry `hooks/register.ts(x)` named `register`, `outDir: "hooks/dist"`, `platform: "neutral"`, and `deps: { neverBundle: ["claude-code"], alwaysBundle: ["@repo/<pkg>"] }`.
3. `hooks/hooks.json`: `"modules": ["./dist/register.js"]`.
4. Add `--filter=@repo/<plugin>` to `build:plugins` in the root `package.json`. A plugin missing from it never gets a `dist/`.
5. `pnpm install`, then `pnpm run build:plugins`.

## Rules the validator enforces

- The entry must be `export function register(on: On)`. `const register = …` with `export { register }` fails validation, even though both bundle the same way.
- Write `$` calls as `$.noun.event(...)` at the call site. Don't alias them.
- A helper that receives `$` must be a top-level function declaration.
- Don't register the same event twice with `on(event)` unless one of them has a matcher.

Check with `claude plugin validate packages/<plugin>` after building.

## After editing

Rebuild after any change to a bundled plugin or to `common/*`: run `pnpm run build:plugins`. The source isn't loaded, only `dist/`. Turbo's `build` caching is off on purpose: with it on, turbo didn't rebuild a plugin when only `common/skills` changed.

Sessions that are already running keep the old module. Start a new session to test.

## Don't

Don't share code through a `$` noun (one plugin defines it in `engine.create`, another uses it through plugin.json `dependencies`). It works in the CLI, but the noun was undefined in real desktop-app sessions.
