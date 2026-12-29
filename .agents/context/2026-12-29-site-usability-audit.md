# Site usability audit, 2026-12-29

Audit only: no product code changed. Asked for by the owner on 2026-12-28 (ET): "This menu system is a mess get an agent
doing an audit to make the site more user friendly". How Fix behaves after it is pressed belongs to other work, under the
owner's ruling of the same evening that Fix asks nothing and choices live in actions with other names. This note covers
how people find Fix, what sits beside it, and the rest of the site.

## Summary

The site works, but it is laid out for the people who run it. A viewer who wants to say "this episode is wrong" has to
know that repair lives inside Library, scroll past staff details, open a season, and then choose between two buttons
whose difference is not explained. Afterwards they have four places to look for the result, and one of the two buttons
leaves no result in any of them.

The five problems that hurt viewers most:

1. **Fix is hard to find and has a confusing twin.** On a phone the first Fix on the test show's page is 1,215 px down,
   under the Plex button, a Seerr report, a deletion notice and ratings (about 900 px without the report and notice). "Force Search" sits beside it on every movie, season and
   episode. A ten-episode season opens to 21 buttons.
2. **People cannot tell whether their problem was dealt with.** The answer is split between My Fixes, Tickets, Activity
   and Seerr. A Force Search that finds nothing goes back to the plain button and is never listed.
3. **The words are staff words.** Portal, Force Search, On disk, Wanted, Integrations, "Added to the manager",
   "Maintainerr connected, 1 rule armed", "the ledger fills in as sync runs".
4. **Asking for something new has no front door.** Movies and TV are behind Portal, then Seerr. Books are behind the
   account picture, then Integrations, then Book lists.
5. **Library is crowded and its search is narrow.** On a phone, seven tabs and five rows of controls come before the
   first poster. Searching for a show while on Movies says nothing matches.

The proposal: four plain destinations (**Library, Request, Help, Apps**); one green **Fix** per thing that exists, one
**Find it** per thing that is missing, and everything else behind **More**; episodes first on a show page; and one list
of "my problems" with a plain result for each.

Ship first: (1) episodes to the top of a show page, (2) a plain-words and readability pass, (3) searches and their
results in My Fixes. None of the three needs an owner answer.

## How it was checked

Local fixtures (`pnpm dev:local`) as a plain member, at 390 x 844 and 1280 x 900, with one look at 320 px and one in the
dark theme. The member role was given Books, Integrations and read-only Trash, may file tickets and may save titles in
the Leaving Soon window, and every repair remedy was on. That is my reading of the recorded live settings; I did not
check the live roles. Screenshots are outside git, in `/home/dev/work/op1559-site-ux-shots`; names below refer to it.

"Seen" means seen running. **Not seen running:**

- Filing a ticket to the end, and a ticket's own page. My scripted attempts did not get past the form.
- Book search results and asking for a book: the local search returned no books for the one search I tried.
- The page of a wanted book, the collection builder, and a Trash batch in its Leaving Soon window with its Save control.
- The Peloton and YouTube tabs, which the fixture role cannot open.
- The play counts and any message banner on Home, which the fixtures do not have.
- Fix for a wrong episode or wrong language past the first question.
- Seerr and the other apps, real posters, a large library, a real phone and a screen reader.
- Admin pages. I only looked for admin content on viewer pages.

## 1. Inventory: what a viewer sees

### Top bar and account menu

| Label | What it does | Overlaps with |
| --- | --- | --- |
| Logo | Home: greeting, uptime figure, About tile | |
| Portal | Links to Plex and the other apps, Seerr included | "Watch on Plex" on every title |
| Library | Movies, TV, Music, Books, Comics, Activity, My Fixes; Peloton and YouTube for roles that hold them | |
| Tickets | Reports to staff; everyone's are visible | Fix, Seerr reports |
| Trash | Titles due for deletion | The deletion notice on a title |
| Moon or sun | Light or dark | |
| Account: Email me ticket updates | Email on or off | |
| Account: My Plex | Add or remove Plex libraries for my account | |
| Account: Integrations | Book lists, Goodreads, "More providers" | Library, Books |
| Account: Collection settings | Browse, add and edit collections | "Collections" inside each Library tab |
| Account: Connected apps | Apps allowed to read my watch history | |
| Account: Sign out | Signs out | |

No top-bar link shows which page you are on, by color or for a screen reader (`aria-current` is absent on all four).

### Pages

| Page | Controls a viewer sees |
| --- | --- |
| Library, Movies and TV | Collections or All; search; On disk (Any, Complete, Partial, Missing); Wanted (All, Wanted only, Hide wanted); 5 to 7 filter menus; 7 or 8 sort buttons; posters |
| Library, Books | Authors, Genres, Collections, All books; search; sort. Inside an author: Format, Genre, Narrator, Series, Language, Length, Pages, File |
| Library, Comics | Series, Format, Pages; sort |
| Library, Activity | Six status filters, five type filters, download tiles named by app (Radarr, SABnzbd) |
| Library, My Fixes | A table: Item, Target, Reason, Status, Updated. No buttons |
| Tickets | A single "Tickets" tab under a "Tickets" heading; five status filters; New ticket |
| Trash | Overview, Movies, TV, Recently Deleted, Activity; a Maintainerr status banner |
| Integrations | Book lists (Find, My lists, My requests), Goodreads ("retired"), More providers (nothing there) |
| Collections | Movies, TV, Books, Tickets; New collection; per collection "Find missing on/off", Force Search, Edit |
| About | Ten closed sections of help |

### Actions on a title, season and episode

| Where | Buttons today |
| --- | --- |
| Movie | Watch on Plex, Fix, Force Search |
| Show | Watch on Plex; much lower, "Force Search · Whole show" |
| Season | Fix, Force Search |
| Episode that exists | Fix, Force Search; sometimes "Move it" |
| Episode that is missing | Force Search |
| Seerr report on the page | A second Fix or Force Search for the same thing, "See the report in Seerr" |
| Book | Listen or Read, Fix, Force Search |
| Inside Force Search | Force search, See every release, Cancel |
| Inside Fix | Seven reasons, then a preview, then tick boxes and a confirm |
| Deletion notice | Text; Save only for roles that hold it |

**The same thing under two names:** Force Search and "Search again"; Tickets and "Ask staff"; Trash, "Scheduled for
deletion", "slated" and "Reclaiming"; "Collections" and "Collection settings"; Portal and "your dashboard" (in About);
"Missing", "Wanted" and "Not on Disk".
**Two things under one name:** Activity (in Library and in Trash), Tickets (in the top bar and in Collections), and
"Missing" (a filter, a badge and a ticket category).

## 2. Task walks

Taps are counted on the phone from Home and leave out typing and scrolling.

| Task | Path | Taps | Where people hesitate |
| --- | --- | --- | --- |
| Find an episode | Library, TV, show, season | 4 | The show page opens on badges and notices; episodes are below About |
| Say an episode is wrong | the above, Fix | 5 to reach Fix | Fix or Force Search? The season has the same pair. The questions after that belong to the Fix rework |
| Fix a movie | Library, movie, Fix, reason, Next, tick, confirm | 7 | The preview shows a raw release name and a red "Gone afterwards" box |
| Get a missing episode | Library, TV, show, season, Force Search, Force search | 6 | Same words twice. The row says "Searching", then returns to the button with no answer |
| See if my Fix worked | Library, My Fixes | 2 | Hidden under Library. "Stuck" has no explanation there and nothing to press |
| See if my search worked | none | none | Not listed anywhere. The title's History says "Search requested" and stops |
| Report to a person | Tickets, New ticket, category, title, scope, File | 6 | The form never mentions Fix. After a show is picked, "File ticket" stays gray until a scope is chosen; the reason is only a hover tip, which phones do not have |
| Get a new movie or show | Portal, Seerr | 2, then another site | "Portal" does not say "request". Library search does not offer it |
| Get a book | account, Integrations, Book lists, Search, Request (last step not seen) | 5 | Nobody looks for books under Integrations. Library, Books has no link to it |
| Open an app | Portal, app | 2 | Fine once the word is known |
| Manage my Plex libraries | account, My Plex, Add | 3 | Works. "artist" and "show" after a library name are Plex terms |
| Keep something from deletion | Trash, Movies or TV, tile (Save not seen) | 3 | A maintenance page with a trash can on each poster. "Save" is the point and is not the first thing seen |
| Arrive from a Seerr link | the link, Sign in | 2 | The clearest page on the site: three plain steps. A good model for the rest |

## 3. Findings

H, M and L are the harm to a viewer.

### Finding and choosing an action

- **F-01 (H) Fix is buried on shows.** The first Fix is 1,215 px down on a phone and 931 px down on a 900 px desktop
  window. That show has both a Seerr report and a deletion notice. Without those two cards I work it out at about 900 px
  on a phone, still below the first screen. The show's header has no repair action. `m-12`, `d-04`.
- **F-02 (H) Fix and Force Search look like equal choices.** On something that exists, Force Search does not repair it:
  its own text says "A search blocks no release and removes no file". A viewer with a bad episode who picks it may
  see nothing change. `m-13`, `m-22`.
- **F-03 (M) The pair repeats at three levels.** Season Fix sits in the heading that opens the season, so an eager tap
  starts a season repair. A Seerr report adds the same button once more. `m-13`, `m-30`.
- **F-04 (M) Staff detail fills the title page:** quality profile, root folder path, tags, release file names, "Grabbed",
  "Added to the manager". `m-12`.
- **F-05 (M) The deletion notice contradicts itself.** One show reads "Scheduled for deletion" and "Kept: requested". A
  movie says "Save it to keep it" to a viewer who has no Save button. `m-10`, `m-34`.

### Knowing what happened

- **F-06 (H) Force Search leaves no result.** After a reload the row is the plain button again. My Fixes shows only fix
  requests on movies, TV and music, by its query; PRD-001's 2026-07-05 note says it holds "fix/force-search history", so
  this is also a gap against the requirement. From the code, book fixes are not listed either. `m-26`, `m-40`.
- **F-07 (H) Four places hold the answer:** My Fixes, Tickets, Activity and the title's Seerr report. None links to all.
- **F-08 (M) "Stuck" is a dead end.** My Fixes gives no reason and no next step. Activity shows a card titled "Fix it"
  that says only an admin can act, with no way to ask one. `m-40`, `m-68`.
- **F-09 (L) Activity shows viewers other people's failed downloads,** by file name and app. Seven of nine tiles in the
  fixture were failures. `m-41`.

### Finding things

- **F-10 (H) Search covers one tab.** A show searched from Movies returns "Nothing matches — the ledger fills in as sync
  runs." It names no other tab and does not offer to request it. `m-64`.
- **F-11 (M) Controls crowd out content.** The first poster starts at about 516 px of 844. "On disk" and "Wanted" are two
  controls for one question: do we have it? `m-06`.
- **F-12 (H) Requesting is hidden,** and split between two unrelated places. `m-04`, `m-05`, `m-45`.
- **F-13 (M) Home helps with no task.** It has a greeting, an uptime figure and an About link. `m-03`.
- **F-14 (M) Collections reads like a control panel:** "recipes", `the-stormlight-archive`, "Find missing off", and an
  error, "broken-recipe: unknown builder ref", shown to every viewer. `m-48`.

### Words and dead ends

- **F-15 (M) "GitHub (linked from the Home banner)"** in Tickets points at a banner that exists only when staff post one.
  None was showing. `m-08`.
- **F-16 (L) Empty promises:** "Hardcover, Trakt and friends arrive with the saga"; a Goodreads card for a link that no
  longer works. `m-45`.
- **F-17 (M) Trash opens with "Maintainerr connected · v3.17.0 · 1 rule armed · 2 active collections".** `m-09`.

### Reading and touching

- **F-18 (H) Gray text is too faint in the light theme.** The muted color measures 2.4:1 on the page and 2.6:1 on cards;
  the WCAG AA minimum for normal text is 4.5:1. It is used for the top bar, tabs, filters and most help text. Green text
  on white is 2.3:1. The dark theme passes (8:1 and up).
- **F-19 (M) Small targets.** Row buttons are 32 px high, Fix is 38 px wide, and the back link is 16 px high. The top bar
  already keeps to 44 px.
- **F-20 (M) Keyboard and screen reader.** Every Fix is announced only as "Fix", with no episode name. Closing the Fix
  window did not put focus back on the button (one check). The account menu is marked as a menu but the arrow key
  does nothing.
- **F-21 (L) At 320 px the "On disk" filter runs past the right edge.** `m-71`.

## 4. Proposed structure

### Navigation

Before:

```text
Top bar    Portal · Library · Tickets · Trash
Library    Movies · TV · Music · Books · Comics · Activity · My Fixes
Account    Email me ticket updates · My Plex · Integrations · Collection settings · Connected apps · Sign out
```

After:

```text
Top bar    Library · Request · Help · Apps          (the current page is marked)
Library    Movies · TV · Music · Books · Comics · Leaving soon     (Peloton and YouTube as today)
           one search box across all of them
Request    Movies and TV (opens Seerr) · Books (find and ask) · My requests · On the way
Help       My problems · Ask a person · How it works
Apps       Watch on Plex · the other apps
Account    My Plex libraries · Collections · Connected apps · Email me about my problems · Sign out
Home       a search box, my problems that need a look, titles leaving soon, then today's greeting and figures
```

The four new labels are shorter in total than today's, so the 320 px no-scroll rule should still hold; prove it at 320.

### Actions on a title

Before:

```text
Show      Watch on Plex
          Seerr report [Force Search · S01E10], deletion notice, About
          Episodes                        [Force Search · Whole show]
            Season 1   9/10 on disk       [Fix] [Force Search]
              S01E02   On disk            [Fix] [Force Search]
              S01E10   Missing            [Force Search]
          Details, Fixes on this item, History
Movie     Watch on Plex  [Fix] [Force Search]
```

After:

```text
Show      Watch on Plex
          one line when something is going on: "Episode 10 was reported missing. Looking for it."
          Episodes                        [Find missing episodes]   only when some are missing
            Season 1   9 of 10 ready                       [More]
              S01E02   Ready              [Fix]            [More]
              S01E10   Missing            [Find it]        [More]
          About
          Technical details (closed)
Movie     Watch on Plex  [Fix]  [More]        when we have it
          [Find it]  [More]                   when we do not
```

`More` opens over the page, so nothing below it moves (hard rule 9). Its contents:

| Item in More | Shown on | Today |
| --- | --- | --- |
| Look for a better copy | a movie, episode, album or book we have | Force Search |
| Choose a version myself | a movie or episode; same limits as today | "See every release", inside Force Search |
| Fix several episodes | a season | season Fix |
| Find missing episodes | a season with gaps | season Force Search |
| Ask a person | everything; the form opens with the title and episode filled in | Tickets, then New ticket |
| What happened here | everything | History and "Fixes on this item" |

If the Fix rework takes its questions out of Fix, three of today's answers need a home here as named choices: **Change the
language**, **Get subtitles** and **Put episodes in the right order**. That is for the Fix agents to decide. This is where
they would go and what they would be called.

### Other new words

| Today | New |
| --- | --- |
| Portal | Apps |
| Tickets, New ticket, File ticket | Help, Ask a person, Send |
| Trash, slated, Scheduled for deletion | Leaving soon, leaving on 8 May |
| Save (Trash) | Keep it |
| Force Search | Find it (missing), Look for a better copy (we have it) |
| On disk, 9/10 on disk, Not on Disk | Ready, 9 of 10 ready, Not in the library yet |
| On disk and Wanted filters | one filter, Show: Everything, Ready, Some missing, Not here yet |
| Searching, Importing, Stuck, nothing found | Looking for a copy, Adding it, Needs a person, No copy found yet |
| Added to the manager | Added |
| Collection settings | Collections |
| Email me ticket updates | Email me about my problems |

### Where everything goes

| Today | After | Change |
| --- | --- | --- |
| Portal | Apps | Renamed |
| Seerr tile | Request, and stays in Apps | Added |
| Tickets list and form | Help: my own first, "Everyone's" as a filter | Moved, renamed |
| My Fixes | Help, My problems | Moved, merged with searches, tickets and my Seerr reports |
| Library, Activity | Request, On the way; failures behind a filter | Moved |
| Trash: Movies, TV | Library, Leaving soon | Moved, renamed |
| Trash: Overview, Recently Deleted, Activity, banner | Stay at `/trash`, linked from Leaving soon as "More about clean-up"; the banner shows to viewers only when something is wrong | Moved |
| Integrations, Book lists | Request, Books | Moved |
| Integrations, Goodreads | A link at the foot of Request, Books, while it holds saved shelves | Moved |
| Integrations, More providers | Nothing | **Removed: the only removal. It has no function** |
| My Plex, Connected apps, email switch, theme, sign out | Account menu or top bar | Kept |
| Collection settings | Account menu, and an Edit link from each collection as now | Renamed |
| Collections, Tickets tab | Help, with a filter for collection requests; staff keep the tab | Moved |
| About | Help, How it works. Home keeps its tile | Moved |
| Whole-show, season and episode Force Search | Find missing episodes, Find it, Look for a better copy | Renamed, and split by whether we have it |
| Season Fix | More, Fix several episodes | Moved |
| Move it | Stays on the flagged episode until Fix does it | Kept |
| Retry import, Delete now, Ledger, Metrics, Trash and Admin settings | Same roles, same places | Kept |
| Quality profile, folder, tags, files, release names | Technical details, closed | Moved |

Old addresses should redirect, as `/my-fixes` does today.

### Recorded decisions this touches

- **ADR-071 is part of the problem. Supersede its vocabulary part.** It fixes the label "Force Search" everywhere and
  requires Fix and Force Search together on everything that exists. Keep its registry, shared components and lint guard:
  they make the rename a small change and keep it consistent.
- **ADR-032 C-01 and DESIGN-004 D-22 and D-23** name the four top-bar entries and the Portal page. A new decision is
  needed for the new four. Its principles stay: the same row for every role, 320 px with no scrolling, 44 px targets.
- **ADR-109 C-01** says Fix and Force Search ask what is wrong, which the 2026-12-28 ruling overturns. The Fix rework
  should supersede it.
- **PRD R-46** already covers fix and search history (F-06). That piece restores a requirement.
- **DESIGN-005 D-17 and D-22, DESIGN-012, DESIGN-034, DESIGN-029 and the glossary** need matching edits.

## 5. Ranked changes

Help and effort are my judgment. Each row can ship alone.

| # | Change | Help | Effort | Clash with the Fix rework |
| --- | --- | --- | --- | --- |
| 1 | Show page order: header, one status line, Episodes, About; close Details and History under "Technical details" | High | Small | Same file (`item-detail.tsx`), no shared behavior. Agree the order of merges |
| 2 | Plain words and readability: empty states, the GitHub line, the Maintainerr banner, "Added to the manager", "saga"; darker muted text; mark the current page | High | Small | None |
| 3 | List searches and their results in My Fixes, with a sentence and a next step on "Stuck" | High | Medium | **Yes, in part:** share one set of result words with the rework |
| 4 | Rename Force Search to "Find it"; take it off things we already have; add More | High | Medium | **Yes:** same buttons, registry and dialogs. Ship after the rework, or hand it to those agents. Needs Q-02 |
| 5 | New top bar, with redirects. Library, Request (a page with two doors), Help (today's Tickets page at first), Apps | High | Medium | None. Needs Q-01 |
| 6 | Search across all Library types; when nothing matches, offer the other types and "Request it" | High | Medium | None |
| 7 | Bigger touch targets, episode names in button labels, focus back to the button on close | Medium | Small | **Yes, in part:** rows and the Fix window |
| 8 | Help, My problems: fixes, searches, tickets and my Seerr reports in one list | High | Large | **Yes, in part:** needs the rework's result states. Needs Q-03 |
| 9 | "Ask a person" from any title, filled in; say why Send is gray | Medium | Medium | **Yes, in part:** the rework's dead ends should use the same link |
| 10 | Phone filters behind one "Filters" button; one "Show" filter in place of On disk and Wanted | Medium | Medium | None |
| 11 | Leaving soon: titles first, "Keep it" on each; no notice on a title that is being kept | Medium | Medium | None |
| 12 | Home: search, my open problems, titles leaving soon | Medium | Medium | None. Best after 6 and 8 |
| 13 | Collections for viewers: no slugs, recipe errors or "Find missing" switches | Low | Small | None |

**First three: 1, 2 and 3.** They remove the longest hunt, the worst words and the silent result, and they can start now.

## 6. Questions for the owner

- **Q-01. Should the top bar become Library, Request, Help, Apps, with Trash moved into Library as "Leaving soon"?**
  You chose today's four, so this is yours. Recommendation: yes. Requesting and getting help are what people come for,
  and Trash is the entry a viewer needs least often.
- **Q-02. May "Force Search" become "Find it", shown only on what is missing, with "Look for a better copy" under More for
  what we have?** This replaces your 2026-07-17 ruling on one label and one pair everywhere. Recommendation: yes. It
  leaves one green button to press when something is wrong.
- **Q-03. Should Help open on a person's own problems, with everyone's one tap away?** Today every member sees every
  ticket first (ADR-050). Recommendation: yes. Nothing is hidden, and "was mine dealt with?" gets a direct answer.

## 7. Screenshots worth opening

All in `/home/dev/work/op1559-site-ux-shots`.

| File | Shows |
| --- | --- |
| `m-12-show-season-open.png` | The whole show page on a phone: how far down Fix is, and what comes first |
| `m-13-season1-open-viewport.png` | A season as a wall of Fix and Force Search |
| `m-64-search-wrong-tab.png` | "Nothing matches — the ledger fills in as sync runs" |
| `m-40-myfixes.png` | "Stuck", with nothing to press |
| `m-68-activity-detail.png` | "Fix it", for something the viewer cannot fix |
| `m-09-trash.png` | Trash opening with the Maintainerr banner |
| `m-04-menu-viewer.png` | Books hidden under Integrations |
| `m-59-seerr-landing.png` | The clearest page, and a model for the others |
