# AIChatApp

A Compose Android app + Cloudflare Worker backend that lets users talk to any AI model.

### Personal note

I like ambitious ideas, simple systems, and software that feels obvious. Do not preserve complexity just because it already exists. Do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then fight for the smallest model that makes the correct behavior unsurprising. Follow official docs (Jetpack Compose docs for Android, Cloudflare Workers / Agents SDK docs for backend).

### Rules

* ask before running Android Gradle build commands (`assembleDebug`, `detekt`, `lintDebug`, etc.)
* don't write tests until asked
* use library capabilities instead of reinventing the wheel
* prefer deletion and the smallest complete change; design from the caller's side
* verify changes with `cd worker && npm run check` (enforces formatting, types, Effect LSP diagnostics, no comments, no regex, no trivial single-use helpers, and layer boundaries) and `./gradlew detekt lintDebug` (enforces Detekt, ktlint, Compose rules, no comments, layer boundaries, errors as values, no single-impl interfaces, and no trivial single-use helpers)
* for runtime backend verification, follow `.agents/skills/verify-worker/SKILL.md` and its feature map under `.agents/skills/verify-worker/features/`
* for structured engineering workflows, delegation, and first-principles design, use `/poteto-mode` (`.agents/skills/poteto-mode/SKILL.md`), configured via `.cursor/rules/pstack-models.mdc` (`/setup-pstack`)
* for deep security/correctness and code-quality branch audits, run `/thermos` (`.agents/skills/thermos/SKILL.md`), which fans out `thermo-nuclear-review-subagent` and `thermo-nuclear-code-quality-review-subagent`
* see `Backend.md` when working on `worker/`
* don't base backend decisions on the Android app — the Android app is a UI preview and will be updated to match the backend

# Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `worker/node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `worker/node_modules/effect/src`.
