# Question update: change report

## What I received vs. what the brief assumed
Your brief assumes an AI-generated question system with Firebase and a database of past questions. The uploaded build is different: a **compiled, offline PWA** (minified bundle, not source) with **no AI calls and no Firebase**. Questions come from (a) hand-written curated banks and (b) template generators over the 1,583-word list. History is stored in the browser (localStorage).

I measured the existing engine before changing anything:

| Your requirement | Already true in the app? |
|---|---|
| Remember history, never repeat | Yes. Persistent history, dedup keys, per-tier seen-sets |
| 20% easy / 50% medium / 30% hard | Yes. Exactly 20/50/30 in "mixed" mode |
| Answer position random | Yes. Exactly 25% A/B/C/D |
| Never reuse Study sentences | Yes. 0 overlaps in 3,600 sampled questions |
| **Fresh, high-quality questions** | **No.** This was the real gap (below) |

The real gaps: (1) curated banks were small and recycled once exhausted (group verbs capped at 100); (2) five categories (synonym, antonym, definition, find-the-word, odd-word) had **no curated questions at all**, only templates.

## What changed (3 files differ from your original)
- `assets/index-BG05O17n.js` → `assets/index-xzuesdtJ.js` (new name so the PWA cache updates)
- `index.html` and `sw.js`: updated only to point at the renamed bundle / new revision hash

Inside the bundle:
1. **263 new questions** appended to the 7 existing banks, in their exact existing format.
2. **One new data table + one hook line** for the 5 categories with no curated pathway. The hook copies the app's own existing pattern (same `Et`/`Te` functions), fires 50% of the time, and only when unseen curated items remain for that tier. Otherwise the engine falls back to its original generator, so those categories can never be worse than before.
3. **47 Bangla glosses** (plain data) for the new phrasal verbs and idioms, because the app rejects any question it cannot explain in Bangla.
4. **6 exact-repeat items removed** (same concept asked twice): `idiom-82` (Pyrrhic victory), `gv-38` (put off), `gv-52` (go over), `gv-66` (look up), `gv-100` (iron out), `ows-46` (sycophant).

Not touched: UI, Study content, word list, progress/scoring, Mock logic, the Verified PYQ bank, the Mentor bank (152 MCQs), any category name.

## New questions
| Category | New | Easy/Med/Hard |
|---|---|---|
| Synonym | 20 | 4/10/6 |
| Antonym | 20 | 4/10/6 |
| English Definition | 20 | 4/10/6 |
| Find the Correct Word | 20 | 4/10/6 |
| Find the Odd Word | 20 | 4/10/6 |
| One-Word Substitution | 20 | 4/10/6 |
| Fill in the Blanks | 25 | 0/12/13 (this bank is only served to medium/hard) |
| Prepositions | 30 | 6/15/9 |
| Phrasal Verbs | 25 | 5/12/8 |
| Idioms | 25 | 5/12/8 |
| Analogy | 18 | 4/10/4 |
| Spelling | 20 | 4/10/6 |

Quantitative and logical-reasoning categories do not exist in this app, so none were added.

## Verification performed
- Every new question was run through the app's **own** explanation builder and validator (the same code that decides whether a question is shown). 263/263 pass.
- Compared against all 684 existing curated/Mentor/PYQ questions and 1,566 Study sentences. Two overlaps found and rewritten.
- Real engine, original vs. new build: same counts for all configurations, scoped practice included. 0 page errors; 0 duplicates across 8 consecutive batches.
- Packaged app opened in a headless browser: Home, Practice setup, a 15-question all-category session, answering and the report all work.

## Please know / review
1. **The template categories still produce weak stems** (e.g. "Biographers highlighted the role of *countenance* in shaping the author's early career"). Those come from the original generator, which I did not rewrite. New curated items are served alongside them, not instead of them. The curated share is the `.5` in the hook (and `.25` in the app's own hooks); raising it is a one-number change.
2. **The new pools are finite**: each of the 5 new-hook categories has 20 items (only 4 easy). After that the engine returns to templates. Larger packs are the real long-term fix.
3. **I wrote these questions and the Bangla glosses myself.** The validator checks structure, resolvability and distractor rules, not truth. Please skim them (`new-questions-pack.json`), especially the Bangla.
4. These are exam-*style*, original items. They are not labelled as actual past-paper questions.
5. **Existing items I'd review but did not change**: `prep-79` (concede on/to), `prep-116` (recalcitrant in), `prep-109` (mitigate from/against). Each has more than one defensible option.
6. Options in the new questions use words the app already has glosses for. That is a technical constraint of the app and is why some distractors are common words.
7. If you have the original AI Studio source, paste `new-questions-pack.json` into the matching arrays there, since this build is minified output.
