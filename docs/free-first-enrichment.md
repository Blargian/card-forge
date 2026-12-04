# Free-first enrichment pipeline

## Principle

Card Forge should not call a paid model simply because a word has been added. Every field must have a source and an explicit confidence level. Paid AI starts disabled and must never run in a background batch without the learner opting in.

## Source order

1. **Offline/cache:** retain previously checked cards and user corrections, keyed by language, lemma, and sense.
2. **Structured dictionary:** use the structured data embedded in the matching OpenRussian entry as the immediate primary source for lemma, translation, part of speech, examples, and explicitly stated relations. Retain OpenRussian attribution; the underlying dictionary data is CC BY-SA, so any redistributed modified database must remain share-alike. A local OpenRussian database snapshot and Kaikki/Wiktextract remain useful offline and cross-check options.
3. **Grammar relationship:** create an aspect pair only when OpenRussian or a cross-checking dictionary source states it. Absence or disagreement stays `needs review`; it is never guessed.
4. **Example sentence:** prefer an attributable example included in the OpenRussian data, then retrieve one from Tatoeba. If no suitable learner-level example exists, leave the field blank for review.
5. **Pronunciation:** this is a personal-only project. Where an OpenRussian entry exposes a playable pronunciation URL, Card Forge downloads it once during batch creation into its local cache, previews that local copy, and transfers it to the learner’s own Anki media collection on export. It never batches, proxies, ships, or redistributes OpenRussian audio. If the project is ever shared beyond personal use, disable this path and use a licence-verified Shtooka recording, compatible Wiktionary recording, or installed system voice instead.
6. **Image:** query Wikimedia Commons only for concrete words. Store the title, creator, source page, and licence with the card. Abstract words and verbs normally receive no image.
7. **Local model (optional):** when installed, a local Ollama model can suggest a replacement example or disambiguate a source result. Its answer is marked as a suggestion, not a source of grammar facts.
8. **Paid model (exception only):** show a `Use paid fallback` action on an individual unresolved card. It must display the provider and a maximum spend before the request.

## Non-negotiable safeguards

- No invented aspect pairs, definitions, citations, or licences.
- No image from a source without reusable licence metadata.
- No audio recording treated as reusable merely because it plays on a dictionary page or its text is reusable.
- Keep source, licence, and retrieval date with every imported asset.
- Cache successful lookup results and media so repeated words never cause repeated calls.
- Users can choose `offline only`, `free web sources`, or `allow local Ollama`; paid fallback remains separately disabled.

## What requires no recurring AI spend

| Field | Default source |
| --- | --- |
| Lemma, translation, part of speech | OpenRussian database snapshot |
| Perfective/imperfective relationship | Explicit OpenRussian or cross-checked dictionary relation |
| Example sentence | OpenRussian, then Tatoeba |
| Pronunciation | Licence-verified Shtooka recording, Wiktionary audio, or installed system voice |
| Image | Wikimedia Commons, concrete terms only |

## What local AI may help with

Local AI is useful for ranking several sourced meanings, simplifying a sourced sentence, or drafting an example when the user is willing to review it. It must not be used to fabricate grammatical relations or silently overwrite cited fields.

## Delivery sequence

1. Implement the local cache and Kaikki lookup adapter.
2. Add Tatoeba example selection with attribution.
3. Add system speech and Anki media caching.
4. Add Commons search with licence filtering and attribution.
5. Add optional local Ollama assistance.
6. Add the paid fallback switch only after the free pipeline is working.
