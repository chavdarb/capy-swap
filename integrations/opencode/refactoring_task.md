# Refactoring task: llama-swap OpenCode plugin

A behavior-preserving refactor of `index.ts` (plus its tooling and tests), reviewed against clean-code best practices. The implementation agent knows the reviewed code and this task's goals; judge the result against the acceptance criteria below, not against any prescribed design.

## Scope

- `index.ts`, `model-presets.json`, tests, and package tooling in `integrations/opencode/`.
- `install-opencode.sh` is in scope only for its optional extraction (Goal 8).
- No external dependencies beyond those already present or dev-only tooling.

## Non-negotiable constraints

1. **Zero behavior change.** Public behavior of the plugin — hook semantics, preset override precedence, `null` reset semantics, auxiliary-after-variant application, primary requests untouched, inventory publication, credential lifecycle, refresh/cancellation — must be identical. Existing tests must pass unmodified in their assertions.
2. **Follow `AGENTS.md` in this directory and repo root**, including: setup focused on registration/lifecycle; config and HTTP JSON treated as `unknown` until validated; no generic deep merges; provider transforms synchronous and repeatable; refreshes serialized with failed-refresh recovery; timers/subscriptions cancelled on unload.
3. **`npm run check` and `npm test` pass from `integrations/opencode/`.**

## Goals

1. **Small, single-purpose functions at one level of abstraction.** The oversized `setup()` body and `modelPresets()` merge loop are decomposed into named, module-local helpers so the lifecycle flow and the merge/validation rules can each be read independently.
2. **Explicit knowledge as named constants, not inline literals.** Repeated strings (the plugin/provider/integration id, sampling key names, thinking-field names, endpoint path suffix) and unexplained timing values (discovery timeout, refresh interval) become named, single-sourced declarations whose names or adjacent comments state their meaning.
3. **Type-first modeling.** Hand-maintained unions and inline object shapes that duplicate facts already available from `@opencode/plugin` or express a domain concept are replaced by derived/named types; unvalidated JSON casts at boundaries are narrowed through validation with clear error messages.
4. **Names describe intent.** Functions and identifiers no longer collide across concepts (function vs. type vs. config key), shadow outer variables in nested loops, or leave their role ambiguous.
5. **Static typing is enforced.** A strict TypeScript configuration is introduced and type-checking becomes part of the standard verification flow, so type-level mistakes the linter cannot see are caught.
6. **Tests document the safety-critical behaviors.** Beyond the two existing tests, behavior-level coverage through the plugin entry point exists for: configuration validation failures and each documented `null` reset; the discovery/auth lifecycle (key rejection, status transitions, recovery, failed-refresh resilience); inventory re-publication on reload; credential-event-triggered refresh; and cleanup of timers/subscriptions. Test doubles must rebuild inventory on reload and cover failure recovery, per `AGENTS.md`.
7. **Duplicated preset data is a deliberate, documented choice.** The verbatim blocks shared by the Qwen presets are either consolidated into a single source of truth or explicitly justified as intentional parallel data — decided by the implementer, recorded so future readers know it was considered.
8. **Optional: the installer's embedded Node program lives in its own lintable file.** If extracted, the shell script keeps only argument handling and prompts; installer behavior is unchanged.

## Acceptance criteria for the reviewer

- All constraints hold; the two original tests still pass.
- The new `setup()` body reads as registration and lifecycle only; merge rules, request rewriting, and catalog synchronization are each locatable as one well-named unit.
- No magic strings or unexplained numeric literals remain in `index.ts`; ids are single-sourced.
- `tsc` (or equivalent) reports no errors under the new strict configuration.
- New tests exercise behavior through the plugin entry point with a mocked context — no private-function unit tests substituting for entry-point coverage.
- `npm run check` and `npm test` are green; both commands reflect the added type-check.
- Any decision on Goal 7 is visible in the repo (comment or README), not just in the diff.
