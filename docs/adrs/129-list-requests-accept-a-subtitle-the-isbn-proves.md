# ADR-129: A list request accepts a subtitled edition when its ISBN proves the work

- **Status:** Proposed
- **Date:** 2026-12-29
- **Deciders:** Tom Haynes

## Context and problem statement

A book list request (ADR-127, ADR-128) takes its title from Open Library, which usually gives the short one ("Sapiens"). Google Books often gives a title and a subtitle ("Sapiens", "A Brief History of Humankind"). `listBookIdentityMatches` compares the whole title, subtitle included, so it refuses the right book and the person reads "Not found yet".

Measured on 2026-12-29 with 118 different public books, real Open Library and Google Books answers, and the released code:

| Result | Books |
|---|---|
| Accepted today | 48 |
| Refused today, an exact match was further down the same answer (OP1567 part A, no change to the rule) | 21 |
| Refused, only a subtitled or special edition in the answer, and this proposal accepts it | 24 |
| Refused before and after | 25 |

The set covers nonfiction, fiction, series books and later volumes, series names used as titles, translated books, comics, co-authored books and a few classics. 20 more titles, mostly classics, are not counted: Google's per-minute limit cut their answers short.

The strictness is deliberate (issue #693). A subtitle can name another book: "Mistborn" is a novel and a series, and "The Final Empire", "Secret History" and "A Brief History of Humankind" look alike to a rule that reads only words.

## Decision drivers

- A wrong book is worse than an honest "Not found yet".
- Unclear cases stay refused.
- No new provider, credential or paid service, and no change to what is downloaded for a book already matched.

## Considered options

1. **Ignore subtitles.** Refused: "Mistborn: Secret History" would pass for "Mistborn".
2. **A list of descriptive subtitles** ("A Memoir", "The Story of ..."). Refused: "The Story of Success" and "The Final Empire" cannot be told apart by their words, and the list never ends.
3. **A shared ISBN alone.** Refused: Open Library files other books under a work. Under Sapiens it lists "Sapiens: A Graphic History, Volume 1"; under Becoming, a guided journal and a young readers' edition.
4. **A shared ISBN and an exact main title and the same authors.** Proposed.

## Decision outcome

Proposed option: **4**. It runs only after today's rule has refused every result. A Google Books volume is then accepted when **all** of these hold:

1. **ISBN.** One of its ISBNs is on the Open Library work the person picked. Both sides are normalized to ISBN-13 with a valid check digit.
2. **Main title.** Google's `title` field alone equals the wanted title under today's title key. Only the separate `subtitle` field may differ.
3. **Authors.** Every Google author is one of the work's Open Library credits, and the first Open Library credit is among them. This allows an extra Open Library credit (a translator on "Educated"), never an extra Google one.
4. **Not another kind of book.** The title and subtitle name no other volume or position, no part of a split edition ("Volume 1 of 2"), no separate work (`SEPARATE_WORK`), and none of: summary, analysis, study guide, workbook, journal, companion, adapted, adaptation, young readers, graphic, abridged, colouring or coloring book.
5. **Every existing guard:** English, not a comic, not a box set or omnibus. If another result for the same search is a comic, the accepted volume's full record must positively say it is not one.
6. **No conflict.** If two accepted volumes disagree on authors, none is taken.

If Open Library does not answer or lists no ISBN, the book is refused as today.

On the captured answers it accepts 24 books that part A does not, two of them only when searched by the first author (Educated, Killers of the Flower Moon). Every one was read by hand and is the book asked for. None is a wrong book. The ISBN alone would not have been enough: Open Library files "The Fellowship of the Ring" under The Lord of the Rings, a journal under Greenlights, young readers' editions under The Martian and Shoe Dog, and a graphic novel under Sapiens. Rules 2 to 4 refuse all of them.

Where the ISBN does not help:

- **Missing.** 3 of the 118 works list no ISBN at Open Library, and 22 of 563 Google results carry none. They stay refused.
- **Not on file.** Range and Wild have the right book in the answer, but its ISBN is not on the Open Library work. They stay refused.
- **Later volumes.** "Words of Radiance: Book Two of the Stormlight Archive" is right but names a volume the wanted title does not. It stays refused.

### Consequences

| ID | Consequence |
|----|-------------|
| C-01 | Good: 93 of the 118 measured books resolve with part A and this rule, against 48 today and 69 with part A alone. |
| C-02 | Good: the accepted book is proved by a number both sources hold, not by guessing from words. |
| C-03 | Bad: LazyLibrarian's copy of the book has the same subtitle and no ISBN in our snapshot, so later checks would refuse it again. The request must remember the proved id: one new nullable column (`list_proven_book_id`), valid only for that id, with rules 2 to 5 still checked every time. |
| C-04 | Bad: one more Open Library read per book that today's rule refuses, under the shared one-call-a-second limit, and at most one more Google Books search when Open Library credits several people. |
| C-05 | Requests already waiting are not touched. They would use the new rule at their next normal retry, which may then start a download. |
| C-06 | Bad: a wrong ISBN in Open Library on a book with the same title and author would pass. Rule 4 covers the kinds seen so far. A sample of 118 cannot prove there are none. |

## Open questions

- **Q-01 (owner).** C-05: may requests already waiting resolve at their next normal retry, or should the rule apply only to new requests? Recommended: let them resolve, because each was asked for by a person and is still open.
- **Q-02 (to verify before code).** That the hourly job can reach Open Library. Only the web servers call it today.
- **Q-03 (partly answered).** 118 public books measured, no wrong accept. Still to measure before any code: classics, where many publishers reuse one title, and only 2 are in the count.

## More information

ADR-127, ADR-128, DESIGN-056 D-05, issue #693, OP1567. The books measured are public titles; no person's request was read.
