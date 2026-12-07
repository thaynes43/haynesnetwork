# Sonarr source reading for the candidate term (OP1011 step B, coordinator, offline)

Source: `github.com/Sonarr/Sonarr` tag `v4.0.20.3012`, commit `cab419ade8ac7fcab5bf80394ee492abd35d5f5a`, read from a shallow clone. Nothing was executed (no .NET runtime in the pod) and no service was contacted. This was read while the step A review ran; step A then failed, so treat this as evidence gathered early, not as a gate passed.

## What the source shows

1. **String tested.** A "must not contain" term is tested against the release title as posted: `var title = subject.Release.Title` and `ContainsAny(ignoredTerms, title)`. `src/NzbDrone.Core/DecisionEngine/Specifications/ReleaseRestrictionsSpecification.cs:31`, `:50-61`, `:67-70`.
2. **Regex form.** A term of the form `/pattern/modifiers` becomes `new Regex(pattern, options | RegexOptions.Compiled)`; `i` maps to `RegexOptions.IgnoreCase`. Anything else is a case-insensitive substring. `Profiles/Releases/PerlRegexFactory.cs:8`, `:24-30`, `:48-50`; `Profiles/Releases/TermMatcherService.cs:109-118`. Consequences for the candidate: `^` is the start of the string (no Multiline); `IgnoreCase` is not culture-invariant, so letter case folding follows the process culture; the comment in the factory says the pattern is simply expected to be .NET compliant.
3. **Where it applies.** The rejection is `RejectionType.Permanent` inside the download decision engine (`ReleaseRestrictionsSpecification.cs:25`). The decision maker is called for RSS sync (`Indexers/RssSyncService.cs:51`), searches (`IndexerSearch/ReleaseSearchService.cs:543`), pushed releases (`Sonarr.Api.V3/Indexers/ReleasePushController.cs:70`) and the interactive release list (`Sonarr.Api.V3/Indexers/ReleaseController.cs:231`). A manual grab through `POST /release` has an override path (`ReleaseController.cs:84`), which was seen but not read through.
4. **Which series.** Profiles are chosen by the mapped series' tags; a profile with no tags applies to every series (`Profiles/Releases/ReleaseProfileService.cs:36-53`). The check runs after Sonarr has mapped the release to a series.
5. **No no-write evaluation route found.** `GET /api/v3/parse` returns the parsed info, series, episodes, languages and custom formats and no decision or rejection (`Sonarr.Api.V3/Parse/ParseController.cs:38-66`). `POST /api/v3/release/push` runs the decision and then processes it, which can start a download (`ReleasePushController.cs:68-74`); it is not a dry run.
6. **Parser shape.** The standard single and multi-episode patterns use a lazy title, a season of one or two digits and an episode of two or three digits, then a separator or end (`src/NzbDrone.Core/Parser/Parser.cs:214-223`). A dashed range is parsed as several episodes (`:214-219`).

## What follows for the candidate

- The candidate is tested against the same raw string the JavaScript check uses. That part of the design holds.
- The candidate accepts forms the standard parser pattern does not describe: a three-digit season (`S003`), an episode with more than three digits (`E00034`) and a one-digit episode after zero padding is removed (`S3E1`). Their mapping cannot be read from the standard pattern; other patterns in the list may or may not take them.
- For `Alias.S03E34.Adventures.S01E01` the lazy title in the standard pattern points to the first token (S03E34), but earlier patterns in the ordered list were not ruled out. This was not executed.
- A dashed range adds a second episode to the mapping; the candidate decides on the first number only.

## Not verified

Execution of the .NET regex and parser; culture of the deployed process; behaviour of the manual-grab override; anything live.
