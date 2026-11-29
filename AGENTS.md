# AIChatApp

A Compose Android app + Cloudflare Worker backend that lets users talk to any AI model.

### Personal note

I like ambitious ideas, simple systems, and software that feels obvious. Do not preserve complexity just because it already exists. Do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then fight for the smallest model that makes the correct behavior unsurprising. Follow official docs (Jetpack Compose docs for Android, Cloudflare Workers / Agents SDK docs for backend).

### Rules

* do not write comments
* ask before running Android Gradle build commands (`assembleDebug`, etc.)
* don't write tests until asked
* abstract only when a pattern repeats more than once; use clear variable names and avoid code bloat
* no regex and no slop code
* use library capabilities instead of reinventing the wheel
* use layered architecture
* use tabs for indentation (enforced by `.editorconfig`, `config/detekt.yml`, and `worker/vite.config.ts`)
* verify changes with `cd worker && npm run check` for backend and `./gradlew detekt lintDebug` for Android (ask before running Gradle commands)
* see `Backend.md` when working on `worker/`
* don't base backend decisions on the Android app — the Android app is a UI preview and will be updated to match the backend
