# Card Forge

A desktop-first Tauri 2 companion for creating language cards before they enter Anki.

## What this starter includes

- A polished batch-review interface with vocabulary input, editing, confidence states, approval, and draft export.
- Batches, acceptance choices, selected review tab, and deck name saved locally between app launches. Cached audio stays in the app’s local audio cache rather than the saved card record.
- Clickable card previews that render the same HTML structure and CSS used by the exported Anki note type.
- Audio cached during batch creation from OpenRussian for personal use, so Card Forge previews the local copy; export transfers that cached MP3 into Anki without another network request.
- Russian stress handling: accented input is preserved; plain input is resolved to OpenRussian’s stressed dictionary form before review.
- A Tauri 2 desktop shell with a deliberately small desktop-only permission scope.
- A local AnkiConnect bridge that creates and exports to a dedicated `Card Forge Russian v4` note type, with fields for grammar, verb case cues, aspect, examples, audio, images, sources, and a stable card ID.
- Confirmed verb-aspect pairs expand into two Anki cards—one for each form.

When run through Card Forge Desktop, batch creation looks up each pasted word in OpenRussian and fills its stressed form, translation, part of speech, first example, verb aspect partner, available governing-case cue, and pronunciation URLs. If OpenRussian is unavailable or has no matching entry, Card Forge queries Kaikki's per-word Russian dictionary page as a lower-confidence fallback. Successful dictionary results are cached locally, so adding the same word again works without another lookup. Entries that cannot be resolved remain in **Needs review** rather than being guessed.

The enrichment policy is deliberately **free-first**: OpenRussian’s downloadable dictionary data, corpus data, device speech, and free licensed media are used before any AI. Paid AI is disabled by default and may only be added as an explicit per-card fallback. See [the pipeline design](docs/free-first-enrichment.md).

## Running it

1. Install the Rust toolchain and Tauri’s macOS prerequisites.
2. From this folder, run `npm install`.
3. Run `npm run tauri dev`.
4. In Anki Desktop, install and enable AnkiConnect before using **Send to Anki**.

The browser preview (`npm run dev`) is useful for interface work, but cannot access Anki or the desktop lookup/cache services.
