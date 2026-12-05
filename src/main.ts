import "./style.css";

type Status = "ready" | "needs-review" | "draft";
type Filter = "high-confidence" | "accepted" | "needs-review" | "history";
type EntryKind = "word" | "fixed-phrase" | "collocation";
type ExtraExample = { example: string; exampleTranslation: string };
type VerbConjugation = { present: string[]; future: string[]; imperatives: string[]; pasts: string[] };
type Enrichment = Pick<Card, "term" | "translation" | "partOfSpeech" | "casePrompt" | "aspect" | "aspectType" | "aspectTranslation" | "aspectCasePrompt" | "audioUrl" | "aspectAudioUrl" | "example" | "exampleTranslation" | "aspectExample" | "aspectExampleTranslation" | "conjugation" | "aspectConjugation" | "confidence" | "status">;
type Card = {
  id: string;
  term: string;
  translation: string;
  partOfSpeech: string;
  casePrompt?: string;
  aspect: string;
  aspectType: "imperfective" | "perfective" | "both" | "";
  aspectTranslation?: string;
  aspectCasePrompt?: string;
  audioUrl?: string;
  aspectAudioUrl?: string;
  audioPreviewUrl?: string;
  aspectAudioPreviewUrl?: string;
  lookupError?: string;
  audioError?: string;
  imageError?: string;
  imageUrl?: string;
  imagePreviewUrl?: string;
  example: string;
  exampleTranslation: string;
  aspectExample?: string;
  aspectExampleTranslation?: string;
  conjugation?: VerbConjugation;
  aspectConjugation?: VerbConjugation;
  additionalExamples?: ExtraExample[];
  aspectAdditionalExamples?: ExtraExample[];
  confidence: number;
  status: Status;
  approved: boolean;
  primaryApproved?: boolean;
  aspectApproved?: boolean;
  kind?: EntryKind;
};
type PhraseWord = { surface: string; lemma: string; partOfSpeech: string };
type PhraseAnalysis = { original: string; suggested: string | null; words: PhraseWord[] };
type PendingPhraseReview = { kind: Exclude<EntryKind, "word">; analyses: PhraseAnalysis[] };
type ImageChoice = { title: string; thumbUrl: string; imageUrl: string; attribution: string };
type ImageSearchResults = { images: ImageChoice[]; continuation: number | null };
type ImageSource = "commons" | "openverse";
type LocalMedia = { mediaUrl: string; previewUrl: string };

type ExportSession = { id: string; exportedAt: string; deckName: string; sourceCardCount: number; ankiCardCount: number; cards: Card[] };
type SavedState = { cards: Card[]; deckName: string; filter: Filter; history: ExportSession[] };

const STORAGE_KEY = "card-forge-state-v1";
const defaultCards: Card[] = [
  { id: "cf-001", term: "слушать", translation: "to listen (to)", partOfSpeech: "verb", casePrompt: "кого? что? · accusative", aspect: "послушать", aspectType: "imperfective", audioUrl: "https://api.openrussian.org/read/ru/%D1%81%D0%BB%D1%83%27%D1%88%D0%B0%D1%82%D1%8C?for_word=272", example: "Я люблю слушать музыку по вечерам.", exampleTranslation: "I like listening to music in the evenings.", confidence: 96, status: "ready", approved: true },
  { id: "cf-002", term: "встреча", translation: "meeting; encounter", partOfSpeech: "noun · feminine", aspect: "—", aspectType: "", example: "Встреча начинается в десять часов.", exampleTranslation: "The meeting starts at ten o’clock.", confidence: 94, status: "ready", approved: true },
  { id: "cf-003", term: "переживать", translation: "to worry; live through", partOfSpeech: "verb", aspect: "пережить?", aspectType: "imperfective", example: "Не переживай, всё будет хорошо.", exampleTranslation: "Don’t worry, everything will be all right.", confidence: 63, status: "needs-review", approved: false }
];

function loadState(): SavedState | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<SavedState> | null;
    if (!saved || !Array.isArray(saved.cards)) return null;
    const validFilter = saved.filter === "high-confidence" || saved.filter === "accepted" || saved.filter === "needs-review" || saved.filter === "history";
    return { cards: saved.cards, deckName: typeof saved.deckName === "string" ? saved.deckName : "Default", filter: validFilter && saved.filter ? saved.filter : "high-confidence", history: Array.isArray(saved.history) ? saved.history : [] };
  } catch {
    return null;
  }
}

const savedState = loadState();
let cards: Card[] = savedState?.cards ?? defaultCards;
let filter: Filter = savedState?.filter ?? "high-confidence";
let toast = "";
let deckName = savedState?.deckName ?? "Default";
let history: ExportSession[] = savedState?.history ?? [];
let previewId: string | null = null;
let previewBack = false;
let previewVariant: "primary" | "pair" = "primary";
let imagePickerCardId: string | null = null;
let audioPickerCardId: string | null = null;
let imagePickerMode: "wikimedia" | "filesystem" = "wikimedia";
let imageSource: ImageSource = "commons";
let imagePages: ImageSearchResults[] = [];
let imagePageIndex = 0;
let imageLoading = false;
let cardInfoId: string | null = null;
let settingsOpen = false;
let entryKind: EntryKind = "word";
let draftTerms = "";
let draftDownloadPath: string | null = null;
let pendingPhraseReview: PendingPhraseReview | null = null;
let selectedPhraseChoices = new Set<string>();
const audioCacheQueue = new Set<string>();
let pasteImageCardId: string | null = null;

const app = document.querySelector<HTMLDivElement>("#app")!;
const isTauri = "__TAURI_INTERNALS__" in window;

window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (imagePickerCardId) imagePickerCardId = null;
  else if (audioPickerCardId) audioPickerCardId = null;
  else if (settingsOpen) settingsOpen = false;
  else if (cardInfoId) cardInfoId = null;
  else if (previewId) previewId = null;
  else if (toast) toast = "";
  else return;
  render();
});

window.addEventListener("paste", (event) => {
  if (!pasteImageCardId) return;
  const image = Array.from(event.clipboardData?.items ?? []).find((item) => item.type.startsWith("image/"))?.getAsFile();
  const card = cards.find((item) => item.id === pasteImageCardId);
  if (!image || !card) return;
  event.preventDefault();
  pasteImageCardId = null;
  void attachLocalMedia(card, image);
});

const esc = (value: string) => value.replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]!);
const isHighConfidence = (card: Card) => card.confidence >= 85 && card.status !== "needs-review";
const needsReview = (card: Card) => card.status === "needs-review" || card.confidence < 85;
const filterLabel = (value: Filter) => value === "high-confidence" ? "High confidence" : value === "accepted" ? "Accepted" : value === "needs-review" ? "Needs review" : "Export history";
const isVerbPair = (card: Card) => card.partOfSpeech.includes("verb") && card.aspect.trim() !== "" && card.aspect !== "—";
const primaryApproved = (card: Card) => isVerbPair(card) ? card.primaryApproved ?? card.approved : card.approved;
const partnerApproved = (card: Card) => isVerbPair(card) ? card.aspectApproved ?? card.approved : false;
const selectedForExport = (card: Card) => primaryApproved(card) || partnerApproved(card);
const acceptedAspectCount = (card: Card) => isVerbPair(card) ? Number(primaryApproved(card)) + Number(partnerApproved(card)) : Number(card.approved);
const visibleCards = () => filter === "high-confidence"
  ? cards.filter(isHighConfidence)
  : filter === "accepted"
    ? cards.filter(selectedForExport)
    : filter === "needs-review" ? cards.filter(needsReview) : [];
const exportCardCount = () => cards.reduce((count, card) => count + acceptedAspectCount(card), 0);
const hasStress = (term: string) => term.normalize("NFD").includes("\u0301") || term.includes("ё") || term.includes("Ё");
const clearLookupPlaceholder = (card: Card) => {
  if (card.translation === "Looking up OpenRussian…") card.translation = "";
  if (card.partOfSpeech === "Checking grammar…") card.partOfSpeech = "";
};
const nounGender = (card: Card) => card.partOfSpeech.includes("masculine") ? { label: "М", kind: "masculine" } : card.partOfSpeech.includes("feminine") ? { label: "Ж", kind: "feminine" } : card.partOfSpeech.includes("neuter") ? { label: "С", kind: "neuter" } : null;
const partOfSpeechLabel = (card: Card) => card.partOfSpeech.replace(/\s·\s(masculine|feminine|neuter)/, "");
const cardIssues = (card: Card) => [card.lookupError, card.audioError, card.imageError].filter((issue): issue is string => Boolean(issue));
const cardKind = (card: Card): EntryKind => card.kind ?? "word";
const isPhraseCard = (card: Card) => cardKind(card) !== "word";
const entryKindLabel = (kind: EntryKind) => kind === "collocation" ? "collocation" : kind === "fixed-phrase" ? "fixed phrase" : "word";
const isMacosSpeech = (url?: string) => url === "macos-tts://milena";
const russianVowels = "аеёиоуыэюяАЕЁИОУЫЭЮЯ";

function conjugationTable(conjugation?: VerbConjugation, className = "conjugation") {
  if (!conjugation) return "";
  const persons = ["я", "ты", "он / она / оно", "мы", "вы", "они"];
  const rows = persons.map((person, index) => {
    const present = conjugation.present[index] ?? "—";
    const future = conjugation.future[index] ?? "—";
    return `<tr><th>${person}</th><td>${esc(present)}</td><td>${esc(future)}</td></tr>`;
  }).join("");
  const imperative = ["ты", "вы"].map((person, index) => `<tr><th>${person}</th><td>${esc(conjugation.imperatives[index] ?? "—")}</td></tr>`).join("");
  const past = ["masculine", "feminine", "neuter", "plural"].map((label, index) => `<tr><th>${label}</th><td>${esc(conjugation.pasts[index] ?? "—")}</td></tr>`).join("");
  return `<details class="${className}"><summary>Conjugation</summary><div class="conjugation-grid"><table><caption>Present / future</caption><thead><tr><th></th><th>Present</th><th>Future</th></tr></thead><tbody>${rows}</tbody></table><table><caption>Imperative</caption><tbody>${imperative}</tbody></table><table><caption>Past</caption><tbody>${past}</tbody></table></div></details>`;
}

function inferredEntryKind(value: string): EntryKind {
  const entries = value.split("\n").map((entry) => entry.trim()).filter(Boolean);
  if (entries.length !== 1) return "word";
  const entry = entries[0];
  const words = entry.replace(/[.,!?;:…—–()«»]/g, " ").split(/\s+/).filter(Boolean);
  if (words.length <= 1) return "word";
  if (/[.!?…]$/.test(entry) || words.length > 3) return "fixed-phrase";
  return "collocation";
}

function selectEntryKind(kind: EntryKind) {
  entryKind = kind;
  document.querySelectorAll<HTMLButtonElement>("[data-entry-kind]").forEach((button) => button.classList.toggle("selected", button.dataset.entryKind === kind));
}

function stressVowelIndex(value: string) {
  let vowelIndex = 0;
  let previousWasVowel = false;
  for (const character of value) {
    if (character === "\u0301" && previousWasVowel) return vowelIndex;
    if (russianVowels.includes(character)) {
      vowelIndex += 1;
      if (character === "ё" || character === "Ё") return vowelIndex;
      previousWasVowel = true;
    } else previousWasVowel = false;
  }
  return null;
}

function applyDictionaryStress(surface: string, dictionaryForm: string) {
  const cleanSurface = surface.replace(/[\u0301']/g, "");
  const cleanDictionary = dictionaryForm.replace(/[\u0301']/g, "");
  if (cleanSurface === cleanDictionary) return dictionaryForm.replace(/'/g, "\u0301");
  const targetVowel = stressVowelIndex(dictionaryForm);
  if (!targetVowel) return cleanSurface;
  let vowelIndex = 0;
  let output = "";
  for (const character of cleanSurface) {
    output += character;
    if (russianVowels.includes(character) && ++vowelIndex === targetVowel && character !== "ё" && character !== "Ё") output += "\u0301";
  }
  return output;
}

function storedCard({ audioPreviewUrl, aspectAudioPreviewUrl, imagePreviewUrl, ...card }: Card): Card {
  return card;
}

function saveState() {
  try {
    const cardsForStorage = cards.map(storedCard);
    const historyForStorage = history.map((session) => ({ ...session, cards: session.cards.map(storedCard) }));
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ cards: cardsForStorage, deckName, filter, history: historyForStorage } satisfies SavedState));
  } catch {
    // Local persistence is best-effort; cached audio remains in the app cache instead.
  }
}

function render(preserveReviewScroll = true) {
  const reviewScrollTop = preserveReviewScroll
    ? document.querySelector<HTMLElement>(".card-list")?.scrollTop ?? 0
    : 0;
  saveState();
  const shown = visibleCards();
  const approved = cards.reduce((count, card) => count + acceptedAspectCount(card), 0);
  const ankiCards = exportCardCount();
  const highConfidence = cards.filter(isHighConfidence).length;
  const review = cards.filter(needsReview).length;
  const historyCount = history.length;
  const previewCard = cards.find((card) => card.id === previewId);
  const infoCard = cards.find((card) => card.id === cardInfoId);

  app.innerHTML = `
    <main>
      <section class="workspace">
        <section class="composer">
          <div>
            <label for="new-terms">Add vocabulary</label>
            <textarea id="new-terms" placeholder="Paste words, phrases, or sentences — one per line">${esc(draftTerms)}</textarea>
            <div class="entry-kinds" aria-label="Type of entry">
              ${(["word", "fixed-phrase", "collocation"] as EntryKind[]).map((kind) => `<button type="button" class="${entryKind === kind ? "selected" : ""}" data-entry-kind="${kind}">${kind === "word" ? "Word" : kind === "fixed-phrase" ? "Fixed phrase" : "Collocation"}</button>`).join("")}
            </div>
          </div>
          <div class="composer-actions"><button class="primary" id="generate">Generate cards <span>→</span></button><button class="composer-settings" type="button" data-open-settings aria-label="Deck settings" title="Deck settings"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.1 2.1-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.04 1.56v.1h-3v-.1A1.7 1.7 0 0 0 10.68 18.7a1.7 1.7 0 0 0-1.88.34l-.06.06-2.1-2.1.06-.06A1.7 1.7 0 0 0 7.04 15 1.7 1.7 0 0 0 5.48 14H5.4v-3h.08A1.7 1.7 0 0 0 7.04 10a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.1-2.1.06.06a1.7 1.7 0 0 0 1.88.34A1.7 1.7 0 0 0 11.72 4.8v-.1h3v.1a1.7 1.7 0 0 0 1.04 1.56 1.7 1.7 0 0 0 1.88-.34l.06-.06 2.1 2.1-.06.06A1.7 1.7 0 0 0 19.4 10a1.7 1.7 0 0 0 1.56 1h.08v3h-.08A1.7 1.7 0 0 0 19.4 15Z"/></svg></button></div>
        </section>
        <section class="summary">
          <button class="summary-filter" type="button" data-filter="high-confidence" aria-label="Show ${highConfidence} high-confidence cards"><span class="metric">${highConfidence}</span><span>high confidence</span></button>
          <button class="summary-filter" type="button" data-filter="needs-review" aria-label="Show ${review} cards needing attention"><span class="metric warn">${review}</span><span>need attention</span></button>
          <button class="summary-filter" type="button" data-filter="accepted" aria-label="Show ${approved} accepted cards"><span class="metric good">${approved}</span><span>accepted</span></button>
          <p>Confirmed verb pairs export as two Anki cards—one for each aspect—in the Card Forge Russian note type.</p>
        </section>
        <section class="review-panel" aria-label="Card review">
          <section class="cards-header"><div><h2>${filterLabel(filter)}</h2><p>${filter === "history" ? "Restore a session to bring its cards back into review." : "Click any card to preview its Anki front and back."}</p></div><div class="review-tabs"><button class="${filter === "high-confidence" ? "active" : ""}" data-filter="high-confidence">High confidence <b>${highConfidence}</b></button><button class="${filter === "needs-review" ? "active" : ""}" data-filter="needs-review">Needs review <b>${review}</b></button><button class="${filter === "accepted" ? "active" : ""}" data-filter="accepted">Accepted <b>${approved}</b></button><button class="${filter === "history" ? "active" : ""}" data-filter="history">History <b>${historyCount}</b></button></div>${filter === "history" ? "" : `<button class="quiet" id="approve-all">Accept high-confidence</button>`}</section>
          <section class="card-list">
            ${filter === "history" ? historyTemplate() : shown.map(cardTemplate).join("") || `<div class="empty">Nothing is in this view yet.</div>`}
          </section>
        </section>
        <footer class="export-bar">
          <span>${ankiCards} Anki card${ankiCards === 1 ? "" : "s"} selected for export</span>
          <div><button class="quiet" id="export-json">Download draft</button><button class="primary" id="send-anki">Send to Anki <span>→</span></button><button class="composer-settings" type="button" data-open-settings aria-label="Deck settings" title="Deck settings">⚙</button></div>
        </footer>
      </section>
    </main>
    ${previewCard ? previewTemplate(previewCard) : ""}
    ${infoCard ? infoTemplate(infoCard) : ""}
    ${settingsOpen ? settingsTemplate() : ""}
    ${imagePickerCardId ? imagePickerTemplate() : ""}
    ${audioPickerCardId ? audioPickerTemplate() : ""}
    ${pendingPhraseReview ? phraseReviewTemplate(pendingPhraseReview) : ""}
    ${toast ? `<div class="toast" role="status">${toast === "Draft downloaded." && draftDownloadPath ? `<button class="toast-message" id="reveal-draft" type="button">${esc(toast)}</button>` : `<span>${esc(toast)}</span>`}<button id="dismiss-toast" type="button" aria-label="Dismiss message">×</button></div>` : ""}
  `;
  bindEvents();
  if (preserveReviewScroll) {
    const reviewList = document.querySelector<HTMLElement>(".card-list");
    if (reviewList) reviewList.scrollTop = reviewScrollTop;
  }
}

function cardTemplate(card: Card) {
  const gender = nounGender(card);
  const hasBothAspects = card.aspectType === "both";
  const isVerb = card.partOfSpeech.toLowerCase().includes("verb");
  const isPair = isVerbPair(card);
  const hasPlayableAudio = Boolean(card.audioPreviewUrl);
  const audioControl = `<button class="term-audio ${hasPlayableAudio ? "" : "unavailable"}" type="button" data-play-card-audio="${card.id}" aria-label="Play ${esc(card.term)} pronunciation" title="${hasPlayableAudio ? "Play pronunciation" : "Pronunciation unavailable"}" ${hasPlayableAudio ? "" : "disabled"}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 7 8 5-8 5Z"/></svg></button>`;
  const issues = cardIssues(card);
  const lookupNotice = card.lookupError ? `<p class="card-lookup-error">${esc(card.lookupError)}</p>` : "";
  const copyButton = (field: "term" | "example", label: string) => `<button class="copy-icon-button" type="button" data-copy-card="${card.id}" data-copy-field="${field}" data-copy-tooltip="Copy to clipboard" aria-label="${esc(label)}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg></button>`;
  const exampleField = `<label>Example</label><div class="field-row"><input data-id="${card.id}" data-field="example" value="${esc(card.example)}" />${copyButton("example", "Copy example sentence")}</div><small>${esc(card.exampleTranslation)}</small>`;
  const extraExamples = (card.additionalExamples ?? []).map((item, index) => `<div class="extra-example"><div class="extra-example-heading"><label>Example ${index + 2}</label><button class="remove-example" type="button" data-remove-example="${card.id}" data-example-index="${index}" aria-label="Remove example ${index + 2}">−</button></div><div class="field-row"><input data-extra-example="${card.id}" data-example-index="${index}" value="${esc(item.example)}" /><button class="copy-icon-button" type="button" data-copy-extra-example="${card.id}" data-example-index="${index}" data-copy-tooltip="Copy to clipboard" aria-label="Copy example ${index + 2}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg></button></div><small>${esc(item.exampleTranslation)}</small></div>`).join("");
  const exampleControls = `${extraExamples}<button class="add-example" type="button" data-add-example="${card.id}"><span>+</span> Add another example</button>`;
  const conjugation = isVerb ? conjugationTable(card.conjugation) : "";
  const pairedAspect = card.aspectType === "imperfective" ? "perfective" : "imperfective";
  const pairEditor = (side: "primary" | "partner") => {
    const partner = side === "partner";
    const term = partner ? card.aspect : card.term;
    const aspect = partner ? pairedAspect : card.aspectType;
    const translation = partner ? card.aspectTranslation ?? card.translation : card.translation;
    const casePrompt = partner ? card.aspectCasePrompt ?? "" : card.casePrompt ?? "";
    const example = partner ? card.aspectExample ?? "" : card.example;
    const exampleTranslation = partner ? card.aspectExampleTranslation ?? "" : card.exampleTranslation;
    const extras = partner ? card.aspectAdditionalExamples ?? [] : card.additionalExamples ?? [];
    const sideLabel = partner ? "Perfective" : "Imperfective";
    const selected = partner ? partnerApproved(card) : primaryApproved(card);
    const extraFields = extras.map((item, index) => `<div class="extra-example"><div class="extra-example-heading"><label>Example ${index + 2}</label><button class="remove-example" type="button" data-pair-remove-example="${card.id}" data-pair-side="${side}" data-example-index="${index}" aria-label="Remove example ${index + 2}">−</button></div><div class="field-row"><input data-pair-extra-example="${card.id}" data-pair-side="${side}" data-example-index="${index}" value="${esc(item.example)}" /><button class="copy-icon-button" type="button" data-copy-pair-extra-example="${card.id}" data-pair-side="${side}" data-example-index="${index}" data-copy-tooltip="Copy to clipboard" aria-label="Copy example ${index + 2}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg></button></div><small>${esc(item.exampleTranslation)}</small></div>`).join("");
    return `<section class="aspect-editor ${aspect}"><header><span>${sideLabel}</span><strong>${esc(term)}</strong></header><div class="aspect-fields"><div><label>Meaning</label><input data-pair-field="${card.id}" data-pair-side="${side}" data-pair-property="${partner ? "aspectTranslation" : "translation"}" value="${esc(translation)}" /></div><div><label>Verb case cue</label><input data-pair-field="${card.id}" data-pair-side="${side}" data-pair-property="${partner ? "aspectCasePrompt" : "casePrompt"}" value="${esc(casePrompt)}" /></div><div class="wide"><label>Example</label><div class="field-row"><input data-pair-field="${card.id}" data-pair-side="${side}" data-pair-property="${partner ? "aspectExample" : "example"}" value="${esc(example)}" /><button class="copy-icon-button" type="button" data-copy-pair-example="${card.id}" data-pair-side="${side}" data-copy-tooltip="Copy to clipboard" aria-label="Copy example sentence"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0 2 2h2"/></svg></button></div><small>${esc(exampleTranslation)}</small>${extraFields}<button class="add-example" type="button" data-pair-add-example="${card.id}" data-pair-side="${side}"><span>+</span> Add another example</button>${conjugationTable(partner ? card.aspectConjugation : card.conjugation)}</div></div><footer><label class="switch"><input type="checkbox" data-aspect-approve="${card.id}" data-aspect-side="${side}" ${selected ? "checked" : ""}/><span></span> Accept this card</label></footer></section>`;
  };
  const details = isPhraseCard(card)
    ? `<div><label>Meaning</label><input data-id="${card.id}" data-field="translation" value="${esc(card.translation)}" /></div><div class="wide">${exampleField}${exampleControls}</div>`
    : isPair ? `<div class="verb-pair-editors">${pairEditor("primary")}${pairEditor("partner")}</div>`
    : `<div><label>Meaning</label><input data-id="${card.id}" data-field="translation" value="${esc(card.translation)}" /></div>${isVerb ? `<div><label>${hasBothAspects ? "Aspect" : "Aspect pair"}</label><input class="${needsReview(card) ? "uncertain" : ""}" data-id="${card.id}" data-field="aspect" value="${esc(hasBothAspects ? "imperfective & perfective · same form" : card.aspect)}" ${hasBothAspects ? "readonly" : ""} /></div><div><label>Verb case cue</label><input data-id="${card.id}" data-field="casePrompt" value="${esc(card.casePrompt ?? "")}" /></div>` : ""}<div class="wide">${exampleField}${exampleControls}${conjugation}</div>`;
  const acceptControl = `<label class="switch card-approve"><input type="checkbox" data-approve="${card.id}" ${card.approved ? "checked" : ""}/><span></span> Accept</label>`;
  const pairFullyAccepted = isPair && primaryApproved(card) && partnerApproved(card);
  const compact = card.approved && (!isPair || pairFullyAccepted);
  const pairAcceptControl = `<label class="switch card-approve"><input type="checkbox" data-approve-pair="${card.id}" ${pairFullyAccepted ? "checked" : ""}/><span></span> Accept</label>`;
  const actions = `${issues.length ? `<button class="card-info-button" type="button" data-card-info="${card.id}" aria-label="Show issue details for ${esc(card.term)}">i</button>` : ""}<button class="preview-card-button" type="button" data-preview="${card.id}" aria-label="Preview ${esc(card.term)} as an Anki card" title="Preview Anki card"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.7"/></svg></button><button class="dismiss" type="button" data-dismiss="${card.id}" aria-label="Dismiss ${esc(card.term)}">Dismiss</button>${compact ? (isPair ? pairAcceptControl : acceptControl) : ""}`;
  const termDisplay = compact && isPair
    ? `<div class="compact-verb-pair"><span class="imperfective">imperfective</span><h3>${esc(card.term)}</h3><span class="pair-divider">·</span><span class="perfective">perfective</span><h3>${esc(card.aspect)}</h3></div>`
    : `<h3>${esc(card.term)}</h3>`;
  return `<article class="card ${compact ? "accepted-card" : ""}" aria-label="${esc(card.term)} card">
    <div class="card-top"><div class="term">${audioControl}${termDisplay}${copyButton("term", `Copy ${card.term}`)}<span>${isPair && !compact ? "verb pair" : isPair ? "verb pair" : esc(partOfSpeechLabel(card))}</span>${hasBothAspects ? `<span class="aspect-both">both aspects</span>` : ""}${gender ? `<span class="gender ${gender.kind}" title="${gender.kind}">${gender.label}</span>` : ""}${hasStress(card.term) ? `<span class="stress">stress marked</span>` : ""}</div><div class="card-actions">${actions}</div></div>
    ${compact ? "" : `${lookupNotice}<div class="card-body ${isPair ? "verb-pair-body" : ""}">${details}</div><div class="card-bottom"><div class="media-actions"><button class="media-action" type="button" data-open-image="${card.id}">Image</button>${card.imageUrl || card.imagePreviewUrl ? `<button class="media-action remove-media" type="button" data-remove-image="${card.id}">Remove image</button>` : ""}<button class="media-action" type="button" data-open-audio="${card.id}">Audio</button></div><span class="source">${isPair ? `${Number(primaryApproved(card)) + Number(partnerApproved(card))} of 2 aspect cards selected` : hasBothAspects ? "Two aspects · 1 Anki card" : isPhraseCard(card) ? `${entryKindLabel(cardKind(card))} card` : "Vocabulary card"}</span>${isPair ? "" : acceptControl}</div>`}
  </article>`;
}

function historyTemplate() {
  if (!history.length) return `<div class="empty history-empty">Your exported sessions will appear here.</div>`;
  const formatExportedAt = (value: string) => {
    const date = new Date(value);
    return Number.isNaN(date.valueOf()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
  };
  return `<div class="history-table" role="table" aria-label="Export history">
    <div class="history-row history-heading" role="row"><span>Exported</span><span>Deck</span><span>Cards</span><span>Session</span><span></span></div>
    ${history.map((session) => {
      const terms = session.cards.slice(0, 3).map((card) => card.term).join(", ");
      const remainder = session.cards.length > 3 ? ` +${session.cards.length - 3}` : "";
      return `<div class="history-row" role="row"><span>${esc(formatExportedAt(session.exportedAt))}</span><span>${esc(session.deckName)}</span><span>${session.ankiCardCount} Anki · ${session.sourceCardCount} ${session.sourceCardCount === 1 ? "entry" : "entries"}</span><span class="history-terms" title="${esc(terms)}">${esc(terms)}${remainder}</span><button class="quiet history-restore" type="button" data-restore-session="${session.id}">Restore</button></div>`;
    }).join("")}
  </div>`;
}

function phraseReviewTemplate(review: PendingPhraseReview) {
  const choices = review.analyses.map((analysis, phraseIndex) => {
    const phraseKey = `phrase-${phraseIndex}`;
    const corrected = analysis.suggested ?? analysis.original;
    return `<section class="phrase-review-entry"><div class="phrase-review-original"><span>From your paste</span><strong>${esc(analysis.original)}</strong>${analysis.suggested ? `<span class="phrase-correction">Suggested: <b>${esc(analysis.suggested)}</b></span>` : ""}</div><div class="phrase-options"><p>Choose what to add</p><div class="phrase-word-options">${analysis.words.map((word, wordIndex) => { const key = `word-${phraseIndex}-${wordIndex}`; return `<button type="button" class="phrase-choice ${selectedPhraseChoices.has(key) ? "selected" : ""}" data-phrase-choice="${key}"><span class="choice-check">${selectedPhraseChoices.has(key) ? "✓" : ""}</span><strong>${esc(word.lemma)}</strong><small>${esc(word.partOfSpeech)}</small></button>`; }).join("")}</div><button type="button" class="phrase-choice whole ${selectedPhraseChoices.has(phraseKey) ? "selected" : ""}" data-phrase-choice="${phraseKey}"><span class="choice-check">${selectedPhraseChoices.has(phraseKey) ? "✓" : ""}</span><span><strong>${esc(corrected)}</strong><small>add the full ${entryKindLabel(review.kind)}</small></span></button></div></section>`;
  }).join("");
  return `<div class="preview-overlay" id="phrase-review-overlay" role="dialog" aria-modal="true" aria-label="Choose cards from phrase"><section class="phrase-review-panel"><header class="preview-header"><div><p class="eyebrow">PHRASE BREAKDOWN</p><strong>Choose what you want to learn</strong></div><button class="icon-button" id="close-phrase-review" aria-label="Cancel phrase cards">×</button></header><div class="phrase-review-body"><p class="phrase-review-intro">We found the individual words and checked agreement. Nouns are selected to start, so you can quickly add the unfamiliar part.</p>${choices}</div><footer class="phrase-review-footer"><button class="quiet" id="cancel-phrase-review">Cancel</button><button class="primary" id="create-phrase-cards">Add selected cards</button></footer></section></div>`;
}

function infoTemplate(card: Card) {
  const issues = cardIssues(card);
  return `<div class="preview-overlay" id="card-info-overlay" role="dialog" aria-modal="true" aria-label="Card issue details">
    <section class="info-panel"><header class="preview-header"><div><p class="eyebrow">CARD DETAILS</p><strong>${esc(card.term)}</strong></div><button class="icon-button" id="close-card-info" aria-label="Close details">×</button></header><div class="info-body"><p>Something needs attention before this card is exported.</p><ul>${issues.map((issue) => `<li>${esc(issue)}</li>`).join("")}</ul></div></section>
  </div>`;
}

function settingsTemplate() {
  return `<div class="preview-overlay" id="settings-overlay" role="dialog" aria-modal="true" aria-label="Settings"><section class="settings-panel"><header class="preview-header"><div><p class="eyebrow">SETTINGS</p><strong>Card Forge</strong></div><button class="icon-button" id="close-settings" aria-label="Close settings">×</button></header><div class="settings-body"><label for="settings-deck-name">Anki deck</label><input id="settings-deck-name" value="${esc(deckName)}" /><p>Approved cards will be sent to this deck.</p></div><footer class="settings-footer"><button class="primary" id="save-settings">Save settings</button></footer></section></div>`;
}

function previewTemplate(card: Card) {
  const isPair = isVerbPair(card);
  const hasBothAspects = card.aspectType === "both";
  const displayTerm = previewVariant === "pair" && isPair ? card.aspect : card.term;
  const pairedTerm = previewVariant === "pair" && isPair ? card.term : card.aspect;
  const primaryAspect = hasBothAspects ? "imperfective & perfective" : card.aspectType || "aspect";
  const pairedAspect = card.aspectType === "imperfective" ? "perfective" : card.aspectType === "perfective" ? "imperfective" : "paired form";
  const ownAspect = previewVariant === "pair" ? pairedAspect : primaryAspect;
  const ownAspectClass = hasBothAspects ? "both" : ownAspect;
  const partnerAspect = previewVariant === "pair" ? primaryAspect : pairedAspect;
  const remoteAudioUrl = previewVariant === "pair" ? card.aspectAudioUrl : card.audioUrl;
  const audioUrl = previewVariant === "pair" ? card.aspectAudioPreviewUrl : card.audioPreviewUrl;
  const audioCacheKey = `${card.id}-${previewVariant === "pair" ? "partner" : "primary"}`;
  const translation = previewVariant === "pair" && isPair ? card.aspectTranslation ?? card.translation : card.translation;
  const casePrompt = card.partOfSpeech.includes("verb") ? previewVariant === "pair" && isPair ? card.aspectCasePrompt ?? "" : card.casePrompt : "";
  const conjugation = previewVariant === "pair" ? card.aspectConjugation : card.conjugation;
  const examples = (previewVariant === "pair"
    ? [{ example: card.aspectExample ?? "", exampleTranslation: card.aspectExampleTranslation ?? "" }, ...(card.aspectAdditionalExamples ?? [])]
    : [{ example: card.example, exampleTranslation: card.exampleTranslation }, ...(card.additionalExamples ?? [])])
    .filter((item) => item.example.trim() || item.exampleTranslation.trim())
    .map((item, index) => `<div class="anki-example ${index ? "additional" : ""}">${esc(item.example)}</div><div class="anki-example-translation">${esc(item.exampleTranslation)}</div>`).join("");
  return `<div class="preview-overlay" id="preview-overlay" role="dialog" aria-modal="true" aria-label="Anki card preview">
    <section class="preview-panel">
      <header class="preview-header"><div><p class="eyebrow">ANKI REVIEW PREVIEW</p><strong>${previewBack ? "Answer side" : "Question side"}</strong></div>${isPair ? `<div class="preview-variants"><button class="${primaryAspect} ${previewVariant === "primary" ? "selected" : ""}" id="preview-primary">${esc(primaryAspect)}</button><button class="${pairedAspect} ${previewVariant === "pair" ? "selected" : ""}" id="preview-pair">${esc(pairedAspect)}</button></div>` : ""}<button class="icon-button" id="close-preview" aria-label="Close preview">×</button></header>
      <div class="anki-stage">
        <article class="anki-card ${previewBack ? "back" : "front"}">
          ${card.imagePreviewUrl ? `<img class="anki-image" src="${esc(card.imagePreviewUrl)}" alt="Selected card image" />` : ""}<div class="anki-term">${esc(displayTerm)}</div>
          ${isPair || hasBothAspects ? `<div class="anki-own-aspect ${ownAspectClass}">${esc(ownAspect)} verb</div>` : ""}
          ${!previewBack ? `${audioUrl ? `<audio class="anki-audio" controls preload="metadata" src="${esc(audioUrl)}">Pronunciation audio</audio>` : remoteAudioUrl && isTauri && audioCacheQueue.has(audioCacheKey) ? `<div class="anki-no-audio">Caching pronunciation…</div>` : remoteAudioUrl && !isTauri ? `<audio class="anki-audio" controls preload="metadata" src="${esc(remoteAudioUrl)}">Pronunciation audio</audio>` : `<div class="anki-no-audio">Pronunciation will be added when available.</div>`}<div class="anki-meta">${esc(card.partOfSpeech)}</div>` : `<hr /><div class="anki-translation">${esc(translation)}</div>${casePrompt ? `<div class="anki-case">${esc(casePrompt)}</div>` : ""}${isPair ? `<div class="anki-partner ${partnerAspect}"><span>${esc(partnerAspect)} partner</span><strong>${esc(pairedTerm)}</strong></div>` : ""}${examples}${conjugationTable(conjugation, "anki-conjugation")}`}
        </article>
      </div>
      <footer class="preview-footer"><button class="primary" id="flip-preview">${previewBack ? "Front" : "Back"}</button></footer>
    </section>
  </div>`;
}

function imagePickerTemplate() {
  const card = cards.find((item) => item.id === imagePickerCardId);
  const page = imagePages[imagePageIndex];
  const choices = page?.images ?? [];
  const filesystem = imagePickerMode === "filesystem";
  return `<div class="preview-overlay" id="image-picker-overlay" role="dialog" aria-modal="true" aria-label="Choose an image">
    <section class="image-picker">
      <header class="preview-header"><div><p class="eyebrow">OPTIONAL IMAGE</p><strong>Choose an image for ${esc(card?.term ?? "this card")}</strong></div><div class="image-sources"><button class="${!filesystem ? "selected" : ""}" data-image-mode="wikimedia">Wikimedia</button><button class="${filesystem ? "selected" : ""}" data-image-mode="filesystem">File system</button></div><button class="icon-button" id="close-image-picker" aria-label="Close image picker">×</button></header>
      <div class="image-picker-body">${filesystem ? mediaUploadTemplate(card?.id ?? "", "image") : imageLoading ? `<p class="image-state">Searching Wikimedia Commons…</p>` : choices.length ? `<div class="image-grid">${choices.map((image, index) => `<button class="image-choice" data-image-choice="${index}" title="${esc(image.title)}"><img src="${esc(image.thumbUrl)}" alt="${esc(image.title)}" /><span>${esc(image.attribution)}</span></button>`).join("")}</div><div class="image-pagination"><button class="quiet" id="previous-image-page" ${imagePageIndex === 0 ? "disabled" : ""}>Previous</button><span>Page ${imagePageIndex + 1}</span><button class="quiet" id="next-image-page" ${page?.continuation ? "" : "disabled"}>Next</button></div>` : `<p class="image-state">No suitable Wikimedia images found. Try another card.</p>`}</div>
    </section>
  </div>`;
}

function mediaUploadTemplate(cardId: string, mediaKind: "image" | "audio") {
  const label = mediaKind === "image" ? "image" : "audio file";
  return `<div class="media-upload-dialog"><button class="quiet" type="button" data-dialog-file-picker="${mediaKind}">Choose ${label}</button><input class="media-file-input" id="dialog-upload-${mediaKind}" type="file" accept="${mediaKind}/*" data-dialog-file-upload="${mediaKind}" data-dialog-card="${cardId}" /><div class="media-drop-zone" data-dialog-drop="${mediaKind}" data-dialog-card="${cardId}"><strong>Drop ${label} here</strong><span>or choose it from your Mac</span></div></div>`;
}

function audioPickerTemplate() {
  const card = cards.find((item) => item.id === audioPickerCardId);
  return `<div class="preview-overlay" id="audio-picker-overlay" role="dialog" aria-modal="true" aria-label="Attach pronunciation audio"><section class="audio-picker"><header class="preview-header"><div><p class="eyebrow">PRONUNCIATION AUDIO</p><strong>Attach audio for ${esc(card?.term ?? "this card")}</strong></div><button class="icon-button" id="close-audio-picker" aria-label="Close audio picker">×</button></header>${mediaUploadTemplate(card?.id ?? "", "audio")}</section></div>`;
}

function bindEvents() {
  document.querySelector("#dismiss-toast")?.addEventListener("click", () => { toast = ""; draftDownloadPath = null; render(); });
  document.querySelector("#reveal-draft")?.addEventListener("click", async () => {
    if (!draftDownloadPath) return;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("reveal_draft_file", { path: draftDownloadPath });
      toast = "Opened in Finder.";
    } catch (error) {
      toast = `Could not reveal the draft: ${String(error)}`;
    }
    draftDownloadPath = null;
    render();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-open-settings]").forEach((button) => button.addEventListener("click", () => { settingsOpen = true; render(); }));
  document.querySelector("#close-settings")?.addEventListener("click", () => { settingsOpen = false; render(); });
  document.querySelector("#settings-overlay")?.addEventListener("click", (event) => { if (event.target === event.currentTarget) { settingsOpen = false; render(); } });
  document.querySelector("#save-settings")?.addEventListener("click", () => {
    deckName = document.querySelector<HTMLInputElement>("#settings-deck-name")?.value.trim() || "Default";
    settingsOpen = false; saveState(); render();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-filter]").forEach((button) => button.addEventListener("click", () => { filter = button.dataset.filter as typeof filter; render(); }));
  document.querySelectorAll<HTMLButtonElement>("[data-restore-session]").forEach((button) => button.addEventListener("click", () => {
    const session = history.find((item) => item.id === button.dataset.restoreSession);
    if (!session) return;
    const restored = session.cards.map((card, index) => ({
      ...storedCard(card),
      id: `cf-${Date.now()}-restore-${index}`,
      approved: false,
      audioPreviewUrl: undefined,
      aspectAudioPreviewUrl: undefined,
      imagePreviewUrl: undefined,
    }));
    cards = [...restored, ...cards];
    filter = restored.some(needsReview) ? "needs-review" : "high-confidence";
    toast = `${restored.length} ${restored.length === 1 ? "card" : "cards"} restored to review.`;
    render();
    void prefetchBatchAudio(restored);
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-entry-kind]").forEach((button) => button.addEventListener("click", () => selectEntryKind(button.dataset.entryKind as EntryKind)));
  document.querySelector<HTMLTextAreaElement>("#new-terms")?.addEventListener("input", (event) => {
    draftTerms = (event.currentTarget as HTMLTextAreaElement).value;
  });
  document.querySelector<HTMLTextAreaElement>("#new-terms")?.addEventListener("paste", () => {
    window.setTimeout(() => {
      const input = document.querySelector<HTMLTextAreaElement>("#new-terms");
      if (input) selectEntryKind(inferredEntryKind(input.value));
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-phrase-choice]").forEach((button) => button.addEventListener("click", () => {
    const choice = button.dataset.phraseChoice!;
    if (selectedPhraseChoices.has(choice)) selectedPhraseChoices.delete(choice);
    else selectedPhraseChoices.add(choice);
    render();
  }));
  document.querySelector("#close-phrase-review")?.addEventListener("click", cancelPhraseReview);
  document.querySelector("#cancel-phrase-review")?.addEventListener("click", cancelPhraseReview);
  document.querySelector("#create-phrase-cards")?.addEventListener("click", () => { void createSelectedPhraseCards(); });
  document.querySelectorAll<HTMLInputElement>("[data-field]").forEach((input) => input.addEventListener("change", () => {
    const card = cards.find((item) => item.id === input.dataset.id);
    if (card) (card as unknown as Record<string, string>)[input.dataset.field!] = input.value;
    saveState();
  }));
  document.querySelectorAll<HTMLInputElement>("[data-pair-field]").forEach((input) => input.addEventListener("change", () => {
    const card = cards.find((item) => item.id === input.dataset.pairField);
    const property = input.dataset.pairProperty;
    if (card && property) (card as unknown as Record<string, string>)[property] = input.value;
    saveState();
  }));
  document.querySelectorAll<HTMLInputElement>("[data-extra-example]").forEach((input) => input.addEventListener("change", () => {
    const card = cards.find((item) => item.id === input.dataset.extraExample);
    const index = Number(input.dataset.exampleIndex);
    if (card?.additionalExamples?.[index]) card.additionalExamples[index].example = input.value;
    saveState();
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-add-example]").forEach((button) => button.addEventListener("click", () => {
    const card = cards.find((item) => item.id === button.dataset.addExample);
    if (!card) return;
    (card.additionalExamples ??= []).push({ example: "", exampleTranslation: "" });
    saveState(); render();
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-remove-example]").forEach((button) => button.addEventListener("click", () => {
    const card = cards.find((item) => item.id === button.dataset.removeExample);
    const index = Number(button.dataset.exampleIndex);
    if (!card?.additionalExamples) return;
    card.additionalExamples.splice(index, 1);
    saveState(); render();
  }));
  document.querySelectorAll<HTMLInputElement>("[data-pair-extra-example]").forEach((input) => input.addEventListener("change", () => {
    const card = cards.find((item) => item.id === input.dataset.pairExtraExample);
    const index = Number(input.dataset.exampleIndex);
    const list = input.dataset.pairSide === "partner" ? card?.aspectAdditionalExamples : card?.additionalExamples;
    if (list?.[index]) list[index].example = input.value;
    saveState();
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-pair-add-example]").forEach((button) => button.addEventListener("click", () => {
    const card = cards.find((item) => item.id === button.dataset.pairAddExample);
    if (!card) return;
    if (button.dataset.pairSide === "partner") (card.aspectAdditionalExamples ??= []).push({ example: "", exampleTranslation: "" });
    else (card.additionalExamples ??= []).push({ example: "", exampleTranslation: "" });
    saveState(); render();
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-pair-remove-example]").forEach((button) => button.addEventListener("click", () => {
    const card = cards.find((item) => item.id === button.dataset.pairRemoveExample);
    if (!card) return;
    const list = button.dataset.pairSide === "partner" ? card.aspectAdditionalExamples : card.additionalExamples;
    list?.splice(Number(button.dataset.exampleIndex), 1);
    saveState(); render();
  }));
  document.querySelectorAll<HTMLInputElement>("[data-approve]").forEach((input) => input.addEventListener("change", () => {
    const card = cards.find((item) => item.id === input.dataset.approve);
    if (card) card.approved = input.checked;
    render();
  }));
  document.querySelectorAll<HTMLInputElement>("[data-approve-pair]").forEach((input) => input.addEventListener("change", () => {
    const card = cards.find((item) => item.id === input.dataset.approvePair);
    if (!card) return;
    card.primaryApproved = input.checked;
    card.aspectApproved = input.checked;
    card.approved = input.checked;
    render();
  }));
  document.querySelectorAll<HTMLInputElement>("[data-aspect-approve]").forEach((input) => input.addEventListener("change", () => {
    const card = cards.find((item) => item.id === input.dataset.aspectApprove);
    if (!card) return;
    if (input.dataset.aspectSide === "partner") card.aspectApproved = input.checked;
    else card.primaryApproved = input.checked;
    card.approved = primaryApproved(card) || partnerApproved(card);
    render();
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-copy-card]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    const card = cards.find((item) => item.id === button.dataset.copyCard);
    const text = button.dataset.copyField === "example" ? card?.example : card?.term;
    if (text) void copyCardText(text, button);
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-copy-extra-example]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    const card = cards.find((item) => item.id === button.dataset.copyExtraExample);
    const text = card?.additionalExamples?.[Number(button.dataset.exampleIndex)]?.example;
    if (text) void copyCardText(text, button);
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-copy-pair-example]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    const card = cards.find((item) => item.id === button.dataset.copyPairExample);
    const text = button.dataset.pairSide === "partner" ? card?.aspectExample : card?.example;
    if (text) void copyCardText(text, button);
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-copy-pair-extra-example]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    const card = cards.find((item) => item.id === button.dataset.copyPairExtraExample);
    const list = button.dataset.pairSide === "partner" ? card?.aspectAdditionalExamples : card?.additionalExamples;
    const text = list?.[Number(button.dataset.exampleIndex)]?.example;
    if (text) void copyCardText(text, button);
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-card-info]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    cardInfoId = button.dataset.cardInfo!;
    render();
  }));
  document.querySelector("#close-card-info")?.addEventListener("click", () => { cardInfoId = null; render(); });
  document.querySelector("#card-info-overlay")?.addEventListener("click", (event) => { if (event.target === event.currentTarget) { cardInfoId = null; render(); } });
  document.querySelectorAll<HTMLButtonElement>("[data-dismiss]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    const card = cards.find((item) => item.id === button.dataset.dismiss);
    cards = cards.filter((item) => item.id !== button.dataset.dismiss);
    toast = card ? `${card.term} dismissed.` : "Card dismissed.";
    render();
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-play-card-audio]").forEach((button) => button.addEventListener("click", () => {
    const audioUrl = cards.find((item) => item.id === button.dataset.playCardAudio)?.audioPreviewUrl;
    if (audioUrl) { const audio = new Audio(audioUrl); void audio.play(); }
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-open-image]").forEach((button) => button.addEventListener("click", () => { void openImagePicker(button.dataset.openImage!); }));
  document.querySelectorAll<HTMLButtonElement>("[data-remove-image]").forEach((button) => button.addEventListener("click", () => {
    const card = cards.find((item) => item.id === button.dataset.removeImage);
    if (!card) return;
    card.imageUrl = undefined;
    card.imagePreviewUrl = undefined;
    card.imageError = undefined;
    toast = "Image removed from this card.";
    render();
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-open-audio]").forEach((button) => button.addEventListener("click", () => { audioPickerCardId = button.dataset.openAudio!; render(); }));
  document.querySelectorAll<HTMLButtonElement>("[data-dialog-file-picker]").forEach((button) => button.addEventListener("click", () => {
    document.querySelector<HTMLInputElement>(`#dialog-upload-${button.dataset.dialogFilePicker}`)?.click();
  }));
  document.querySelectorAll<HTMLInputElement>("[data-dialog-file-upload]").forEach((input) => input.addEventListener("change", () => {
    const card = cards.find((item) => item.id === input.dataset.dialogCard);
    const file = input.files?.[0];
    if (card && file) void attachLocalMedia(card, file);
    input.value = "";
  }));
  document.querySelectorAll<HTMLElement>("[data-dialog-drop]").forEach((target) => {
    target.addEventListener("dragover", (event) => { event.preventDefault(); target.classList.add("media-drop-active"); });
    target.addEventListener("dragleave", () => target.classList.remove("media-drop-active"));
    target.addEventListener("drop", (event) => {
      event.preventDefault(); target.classList.remove("media-drop-active");
      const card = cards.find((item) => item.id === target.dataset.dialogCard);
      const file = event.dataTransfer?.files[0];
      if (card && file) void attachLocalMedia(card, file);
    });
  });
  document.querySelector("#close-audio-picker")?.addEventListener("click", () => { audioPickerCardId = null; render(); });
  document.querySelector("#audio-picker-overlay")?.addEventListener("click", (event) => { if (event.target === event.currentTarget) { audioPickerCardId = null; render(); } });
  document.querySelector("#close-image-picker")?.addEventListener("click", () => { imagePickerCardId = null; imagePages = []; render(); });
  document.querySelector("#image-picker-overlay")?.addEventListener("click", (event) => { if (event.target === event.currentTarget) { imagePickerCardId = null; imagePages = []; render(); } });
  document.querySelectorAll<HTMLButtonElement>("[data-image-choice]").forEach((button) => button.addEventListener("click", () => { void chooseImage(Number(button.dataset.imageChoice)); }));
  document.querySelectorAll<HTMLButtonElement>("[data-image-mode]").forEach((button) => button.addEventListener("click", () => { imagePickerMode = button.dataset.imageMode as typeof imagePickerMode; render(); }));
  document.querySelector("#previous-image-page")?.addEventListener("click", () => { imagePageIndex -= 1; render(); });
  document.querySelector("#next-image-page")?.addEventListener("click", () => { void nextImagePage(); });
  document.querySelectorAll<HTMLButtonElement>("[data-preview]").forEach((button) => button.addEventListener("click", () => {
    previewId = button.dataset.preview!; previewBack = false; previewVariant = "primary"; render();
  }));
  document.querySelector("#close-preview")?.addEventListener("click", () => { previewId = null; render(); });
  document.querySelector("#preview-overlay")?.addEventListener("click", (event) => { if (event.target === event.currentTarget) { previewId = null; render(); } });
  document.querySelector("#flip-preview")?.addEventListener("click", () => { previewBack = !previewBack; render(); });
  document.querySelector("#preview-primary")?.addEventListener("click", () => { previewVariant = "primary"; previewBack = false; render(); });
  document.querySelector("#preview-pair")?.addEventListener("click", () => { previewVariant = "pair"; previewBack = false; render(); });
  document.querySelector("#generate")?.addEventListener("click", generateCards);
  document.querySelector<HTMLInputElement>("#deck-name")?.addEventListener("change", (event) => {
    deckName = (event.target as HTMLInputElement).value.trim() || "Default";
    saveState();
  });
  document.querySelector("#approve-all")?.addEventListener("click", () => { cards.filter(isHighConfidence).forEach((card) => { card.approved = true; if (isVerbPair(card)) { card.primaryApproved = true; card.aspectApproved = true; } }); toast = "High-confidence cards accepted."; render(); });
  document.querySelector("#export-json")?.addEventListener("click", () => { void exportDraft(); });
  document.querySelector("#send-anki")?.addEventListener("click", sendToAnki);
}

async function copyCardText(text: string, button: HTMLButtonElement) {
  button.dataset.copyTooltip = "Copied to clipboard";
  button.classList.add("copied");
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    const fallback = document.createElement("textarea");
    fallback.value = text;
    fallback.style.position = "fixed";
    fallback.style.opacity = "0";
    document.body.append(fallback);
    fallback.select();
    copied = document.execCommand("copy");
    fallback.remove();
  }
  if (!copied) { toast = "Could not copy to the clipboard."; render(); return; }
  window.setTimeout(() => {
    button.dataset.copyTooltip = "Copy to clipboard";
    button.classList.remove("copied");
  }, 1500);
}

async function openImagePicker(cardId: string) {
  if (!isTauri) { toast = "Image selection is available in Card Forge Desktop."; render(); return; }
  const card = cards.find((item) => item.id === cardId);
  if (!card) return;
  imageSource = "commons"; imagePickerMode = "wikimedia"; imagePickerCardId = cardId; imagePages = []; imagePageIndex = 0; imageLoading = true; render();
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    imagePages = [await searchImages(card.term, null)];
  } catch (error) {
    toast = `Could not search Commons: ${String(error)}`;
  } finally { imageLoading = false; render(); }
}

async function switchImageSource(source: ImageSource) {
  if (source === imageSource) return;
  const card = cards.find((item) => item.id === imagePickerCardId);
  if (!card) return;
  imageSource = source; imagePages = []; imagePageIndex = 0; imageLoading = true; render();
  try { imagePages = [await searchImages(card.term, null)]; }
  catch (error) { toast = `Could not search ${source}: ${String(error)}`; }
  finally { imageLoading = false; render(); }
}

async function searchImages(term: string, continuation: number | null) {
  const { invoke } = await import("@tauri-apps/api/core");
  return imageSource === "commons"
    ? invoke<ImageSearchResults>("search_commons_images", { term, continuation })
    : invoke<ImageSearchResults>("search_openverse_images", { term, page: continuation ?? 1 });
}

async function nextImagePage() {
  const card = cards.find((item) => item.id === imagePickerCardId);
  const current = imagePages[imagePageIndex];
  if (!card || !current?.continuation) return;
  if (imagePages[imagePageIndex + 1]) { imagePageIndex += 1; render(); return; }
  imageLoading = true; render();
  try {
    imagePages.push(await searchImages(card.term, current.continuation));
    imagePageIndex += 1;
  } catch (error) { toast = `Could not load more images: ${String(error)}`; }
  finally { imageLoading = false; render(); }
}

async function chooseImage(index: number) {
  const card = cards.find((item) => item.id === imagePickerCardId);
  const image = imagePages[imagePageIndex]?.images[index];
  if (!card || !image) return;
  imageLoading = true; render();
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    card.imagePreviewUrl = await invoke<string>("prefetch_image", { cardId: card.id, imageUrl: image.imageUrl });
    card.imageUrl = image.imageUrl;
    card.imageError = undefined;
    toast = "Image added to this card.";
    imagePickerCardId = null; imagePages = [];
  } catch (error) {
    card.imageError = `Selected image: ${String(error)}`;
    toast = `Could not cache the image for ${card.term}.`;
  }
  finally { imageLoading = false; render(); }
}

function readFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read that file."));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

async function attachLocalMedia(card: Card, file: File) {
  if (!isTauri) { toast = "Local media is available in Card Forge Desktop."; render(); return; }
  const mediaKind = file.type.startsWith("image/") ? "image" : file.type.startsWith("audio/") ? "audio" : null;
  if (!mediaKind) { toast = "Choose an image or audio file."; render(); return; }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const result = await invoke<LocalMedia>("cache_local_media", { cardId: card.id, mediaKind, filename: file.name || `attachment.${mediaKind === "image" ? "png" : "mp3"}`, dataUrl: await readFileAsDataUrl(file) });
    if (mediaKind === "image") {
      card.imageUrl = result.mediaUrl;
      card.imagePreviewUrl = result.previewUrl;
      card.imageError = undefined;
      imagePickerCardId = null;
      imagePages = [];
      toast = "Image attached to this card.";
    } else {
      card.audioUrl = result.mediaUrl;
      card.audioPreviewUrl = result.previewUrl;
      card.audioError = undefined;
      audioPickerCardId = null;
      toast = "Audio attached to this card.";
    }
  } catch (error) {
    toast = `Could not attach the file: ${String(error)}`;
  }
  render();
}

async function generateCards() {
  const input = document.querySelector<HTMLTextAreaElement>("#new-terms");
  const terms = draftTerms.split("\n").map((value) => value.trim()).filter(Boolean);
  if (!input || !terms.length) { toast = "Paste one or more terms first."; render(); return; }
  if (!isTauri) { toast = "Live lookups need Card Forge Desktop; the browser preview will not add unfinished cards."; render(); return; }
  draftTerms = "";
  input.value = "";
  if (entryKind !== "word") {
    toast = "Checking the phrase and its individual words…";
    render();
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const analyses = await invoke<PhraseAnalysis[]>("analyze_russian_phrases", { terms });
      pendingPhraseReview = { kind: entryKind, analyses };
      selectedPhraseChoices = new Set(analyses.flatMap((analysis, phraseIndex) => analysis.words.flatMap((word, wordIndex) => word.partOfSpeech === "noun" ? [`word-${phraseIndex}-${wordIndex}`] : [])));
      toast = "";
      render();
    } catch (error) {
      console.error("Phrase checking failed", error);
      toast = "Phrase checking is unavailable right now. Reopen Card Forge and try again.";
      render();
    }
    return;
  }
  await createCards(terms.map((term) => ({ term, kind: "word" as const })));
}

function cancelPhraseReview() {
  pendingPhraseReview = null;
  selectedPhraseChoices = new Set();
  toast = "Phrase card creation cancelled.";
  render();
}

async function createSelectedPhraseCards() {
  const review = pendingPhraseReview;
  if (!review) return;
  const entries: Array<{ term: string; kind: EntryKind }> = [];
  review.analyses.forEach((analysis, phraseIndex) => {
    analysis.words.forEach((word, wordIndex) => {
      if (selectedPhraseChoices.has(`word-${phraseIndex}-${wordIndex}`)) entries.push({ term: word.lemma, kind: "word" });
    });
    if (selectedPhraseChoices.has(`phrase-${phraseIndex}`)) entries.push({ term: analysis.suggested ?? analysis.original, kind: review.kind });
  });
  pendingPhraseReview = null;
  selectedPhraseChoices = new Set();
  if (!entries.length) { toast = "Choose at least one word or phrase first."; render(); return; }
  await createCards(entries);
}

async function createCards(entries: Array<{ term: string; kind: EntryKind }>) {
  if (!entries.length) return;
  toast = "Finding dictionary forms…";
  render();
  let dictionaryTerms = entries.map((entry) => entry.term);
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const wordEntries = entries.filter((entry) => entry.kind === "word");
    const resolved = await invoke<string[]>("lemmatize_russian_terms", { terms: wordEntries.map((entry) => entry.term) });
    if (resolved.length === wordEntries.length) {
      let wordIndex = 0;
      dictionaryTerms = entries.map((entry) => entry.kind === "word" ? resolved[wordIndex++] : entry.term);
    }
  } catch {
    toast = "Local root-word lookup was unavailable; using the pasted forms.";
  }
  const addedCards = dictionaryTerms.map((term, index): Card => ({ id: `cf-${Date.now()}-${index}`, term, kind: entries[index].kind, translation: "Looking up OpenRussian…", partOfSpeech: "Checking grammar…", aspect: "—", aspectType: "", example: "", exampleTranslation: "", confidence: 0, status: "draft", approved: false }));
  cards = [...addedCards, ...cards];
  toast = `Looking up ${entries.length} card${entries.length === 1 ? "" : "s"}…`;
  render();
  await Promise.all(addedCards.map(enrichCard));
  void prefetchBatchAudio(addedCards);
  toast = isTauri ? "" : "Preview mode shows the interface; use Card Forge Desktop for live lookups.";
  render();
}

async function exportDraft() {
  const draft = JSON.stringify(cards, null, 2);
  if (isTauri) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      draftDownloadPath = await invoke<string>("export_draft", { draftJson: draft });
      toast = "Draft downloaded.";
      render();
      return;
    } catch (error) {
      toast = `Could not save the draft: ${String(error)}`;
      render();
      return;
    }
  }
  const blob = new Blob([draft], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob); link.download = "card-forge-draft.json"; link.click(); URL.revokeObjectURL(link.href);
  draftDownloadPath = null;
  toast = "Draft downloaded."; render();
}

async function sendToAnki() {
  const approved = cards.filter(selectedForExport);
  if (!approved.length) { toast = "No cards were accepted. Accept one or more cards before sending to Anki."; render(); return; }
  if (!isTauri) { toast = "Preview mode: launch through Tauri to send cards to Anki."; render(); return; }
  try {
    // A saved card keeps its source URL, while its local playback file is
    // deliberately not stored in browser state. Make sure that file is ready
    // again before handing the note to Anki.
    toast = "Preparing pronunciation audio…";
    render();
    await prefetchBatchAudio(approved);
    const { invoke } = await import("@tauri-apps/api/core");
    const added = await invoke<number>("send_to_anki", { cards: approved, deckName });
    history = [{
      id: `export-${Date.now()}`,
      exportedAt: new Date().toISOString(),
      deckName,
      sourceCardCount: approved.length,
      ankiCardCount: added,
      cards: approved.map(storedCard),
    }, ...history];
    cards = cards.flatMap((card) => {
      if (!selectedForExport(card)) return [card];
      if (!isVerbPair(card) || (primaryApproved(card) && partnerApproved(card))) return [];
      if (primaryApproved(card)) {
        return [{ ...card, id: `${card.id}-partner-${Date.now()}`, term: card.aspect, translation: card.aspectTranslation ?? card.translation, casePrompt: card.aspectCasePrompt ?? "", aspect: "—", aspectType: "", audioUrl: card.aspectAudioUrl, audioPreviewUrl: card.aspectAudioPreviewUrl, example: card.aspectExample ?? "", exampleTranslation: card.aspectExampleTranslation ?? "", conjugation: card.aspectConjugation, additionalExamples: card.aspectAdditionalExamples, aspectTranslation: undefined, aspectCasePrompt: undefined, aspectExample: undefined, aspectExampleTranslation: undefined, aspectConjugation: undefined, aspectAdditionalExamples: undefined, aspectAudioUrl: undefined, aspectAudioPreviewUrl: undefined, approved: false, primaryApproved: undefined, aspectApproved: undefined }];
      }
      return [{ ...card, id: `${card.id}-primary-${Date.now()}`, aspect: "—", aspectType: "", aspectTranslation: undefined, aspectCasePrompt: undefined, aspectExample: undefined, aspectExampleTranslation: undefined, aspectConjugation: undefined, aspectAdditionalExamples: undefined, aspectAudioUrl: undefined, aspectAudioPreviewUrl: undefined, approved: false, primaryApproved: undefined, aspectApproved: undefined }];
    });
    filter = "history";
    toast = `${added} card${added === 1 ? "" : "s"} sent to Anki and saved to history.`;
  } catch (error) {
    const message = String(error);
    toast = /cannot create note because it is a duplicate/i.test(message)
      ? `No new cards were added: the ${approved.length === 1 ? "selected card is" : "selected cards are"} already in Anki.`
      : /pronunciation|audio|cache|speech/i.test(message)
      ? `Could not prepare audio for export: ${message}`
      : `Could not reach Anki: ${message}`;
  }
  render();
}

async function resolveStress(card: Card) {
  if (!isTauri || hasStress(card.term)) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const stressed = await invoke<string | null>("resolve_openrussian_stress", { term: card.term });
    if (stressed) {
      card.term = stressed;
      card.confidence = Math.max(card.confidence, 85);
    }
  } catch {
    // A lookup failure leaves the learner's pasted form untouched and visible for review.
  }
  render();
}

async function resolvePhraseStress(card: Card) {
  if (!isTauri) return;
  const pieces = card.term.split(/(\s+|[^А-Яа-яЁё\u0301]+)/u);
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const wordPositions = pieces.flatMap((piece, index) => /^[А-Яа-яЁё]+$/u.test(piece.replace(/\u0301/g, "")) ? [index] : []);
    const surfaces = wordPositions.map((index) => pieces[index].replace(/\u0301/g, ""));
    const lemmas = await invoke<string[]>("lemmatize_russian_terms", { terms: surfaces });
    const resolvedWords = await Promise.all(surfaces.map(async (surface, wordIndex) => {
      const dictionaryForm = await invoke<string | null>("resolve_openrussian_stress", { term: lemmas[wordIndex] ?? surface });
      return dictionaryForm ? applyDictionaryStress(surface, dictionaryForm) : surface;
    }));
    wordPositions.forEach((position, wordIndex) => { pieces[position] = resolvedWords[wordIndex]; });
    const resolved = pieces;
    card.term = resolved.join("");
  } catch {
    // Keep the corrected phrase visible even if a word has no dictionary stress entry.
  }
}

async function enrichCard(card: Card) {
  if (!isTauri) return;
  let timeoutId: number | undefined;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = window.setTimeout(() => reject(new Error("The dictionary lookup took too long.")), 15_000);
    });
    const enrichment = await Promise.race([
      invoke<Enrichment | null>("enrich_openrussian", { term: card.term }),
      timeout,
    ]);
    if (enrichment) {
      Object.assign(card, enrichment);
      card.lookupError = undefined;
    } else {
      if (isPhraseCard(card)) {
        card.translation = "";
        card.partOfSpeech = entryKindLabel(cardKind(card));
        card.aspect = "—";
        card.aspectType = "";
        card.status = "needs-review";
        card.lookupError = undefined;
      } else {
        clearLookupPlaceholder(card);
        card.partOfSpeech = "No matching OpenRussian entry";
        card.lookupError = "No matching OpenRussian entry was found for this card.";
        card.status = "needs-review";
      }
    }
  } catch {
    if (isPhraseCard(card)) {
      card.translation = "";
      card.partOfSpeech = entryKindLabel(cardKind(card));
      card.aspect = "—";
      card.aspectType = "";
      card.status = "needs-review";
      card.lookupError = undefined;
    } else {
      clearLookupPlaceholder(card);
      card.lookupError = "OpenRussian could not be reached for this card. Check your connection and try adding the word again.";
      card.partOfSpeech = "Lookup unavailable — review manually";
      card.status = "needs-review";
    }
  }
  if (timeoutId !== undefined) window.clearTimeout(timeoutId);
  render();
}

async function prefetchAudio(card: Card, source: "primary" | "partner") {
  if (!isTauri) return;
  const storedUrl = source === "primary" ? card.audioUrl : card.aspectAudioUrl;
  const url = storedUrl?.replace("https://api.openrussian.org/read/ru//", "https://api.openrussian.org/read/ru/");
  if (url !== storedUrl) {
    if (source === "primary") card.audioUrl = url;
    else card.aspectAudioUrl = url;
  }
  const cached = source === "primary" ? card.audioPreviewUrl : card.aspectAudioPreviewUrl;
  const key = `${card.id}-${source}`;
  if (cached || audioCacheQueue.has(key)) return;
  if (!url) {
    if (source === "primary") await synthesizeMacosSpeech(card);
    return;
  }
  if (isMacosSpeech(url)) {
    await synthesizeMacosSpeech(card);
    return;
  }
  audioCacheQueue.add(key);
  render();
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const dataUrl = await invoke<string>("prefetch_audio", { cardId: card.id, audioUrl: url, suffix: source === "primary" ? "-primary" : "-partner" });
    if (source === "primary") card.audioPreviewUrl = dataUrl;
    else card.aspectAudioPreviewUrl = dataUrl;
    card.audioError = undefined;
  } catch (error) {
    if (source === "partner" && String(error).includes("404")) {
      // OpenRussian does not have recordings for every aspect partner. The
      // partner card remains useful and exports normally without audio.
      card.aspectAudioUrl = undefined;
      if (card.audioError?.startsWith("Partner-verb pronunciation")) card.audioError = undefined;
      return;
    }
    const label = source === "primary" ? "Main-word pronunciation" : "Partner-verb pronunciation";
    card.audioError = `${label}: ${String(error)}`;
    toast = source === "primary" ? `Could not cache ${card.term}'s pronunciation.` : `Could not cache the partner pronunciation for ${card.term}.`;
  } finally {
    audioCacheQueue.delete(key);
    render();
  }
}

async function synthesizeMacosSpeech(card: Card) {
  if (!isTauri || card.audioPreviewUrl || audioCacheQueue.has(`${card.id}-primary`)) return;
  // Enrichment normally supplies OpenRussian's accented spelling. If it came
  // from a fallback source, make one focused stress lookup before speaking.
  if (isPhraseCard(card)) await resolvePhraseStress(card);
  else if (!hasStress(card.term)) await resolveStress(card);
  const key = `${card.id}-primary`;
  audioCacheQueue.add(key);
  render();
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    // `term` has been normalized to OpenRussian's accented spelling whenever
    // possible, so macOS receives the stressed form rather than raw input.
    card.audioPreviewUrl = await invoke<string>("synthesize_macos_audio", { cardId: card.id, text: card.term, suffix: "-primary" });
    card.audioUrl = "macos-tts://milena";
    card.audioError = undefined;
  } catch (error) {
    card.audioError = `macOS pronunciation: ${String(error)}`;
    toast = `Could not create a local pronunciation for ${card.term}.`;
  } finally {
    audioCacheQueue.delete(key);
    render();
  }
}

async function prefetchBatchAudio(batch: Card[]) {
  for (const card of batch) {
    await prefetchAudio(card, "primary");
    await prefetchAudio(card, "partner");
  }
}

async function hydrateMissingAudio() {
  if (!isTauri) return;
  const missingAudio = cards.filter((card) => !card.audioUrl && !card.lookupError);
  if (!missingAudio.length) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await Promise.all(missingAudio.map(async (card) => {
    if (isPhraseCard(card)) {
      await synthesizeMacosSpeech(card);
      return;
    }
    try {
      const enrichment = await invoke<Enrichment | null>("enrich_openrussian", { term: card.term });
      if (!enrichment) {
        card.audioError = "OpenRussian does not provide pronunciation audio for this word.";
        return;
      }
      card.term = enrichment.term || card.term;
      card.audioUrl = enrichment.audioUrl;
      card.aspectAudioUrl = enrichment.aspectAudioUrl;
      card.audioError = undefined;
      await Promise.all([prefetchAudio(card, "primary"), prefetchAudio(card, "partner")]);
    } catch (error) {
      card.audioError = `Could not look up pronunciation: ${String(error)}`;
    }
  }));
  render();
}

async function hydrateMissingVerbGrammar() {
  if (!isTauri) return;
  const incomplete = cards.filter((card) => card.partOfSpeech.includes("verb")
    && (!card.casePrompt || (isVerbPair(card) && !card.aspectCasePrompt)));
  if (!incomplete.length) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await Promise.all(incomplete.map(async (card) => {
      const enrichment = await invoke<Enrichment | null>("enrich_openrussian", { term: card.term });
      if (!enrichment) return;
      // Preserve everything the learner has edited. This migration only fills
      // grammar cues that were absent before the Wiktionary parser fix.
      if (!card.casePrompt && enrichment.casePrompt) card.casePrompt = enrichment.casePrompt;
      if (isVerbPair(card) && !card.aspectCasePrompt && enrichment.aspectCasePrompt) {
        card.aspectCasePrompt = enrichment.aspectCasePrompt;
      }
    }));
  } catch {
    // A saved card remains usable if the dictionary is temporarily unavailable.
  }
  render();
}

render();
void prefetchBatchAudio(cards);
void hydrateMissingAudio();
void hydrateMissingVerbGrammar();
