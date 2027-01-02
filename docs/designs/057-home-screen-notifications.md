# DESIGN-057: Home Screen notifications for Trash

- **Status:** Proposed
- **Last updated:** 2027-01-02
- **Satisfies:** [PRD-001](../prds/001-haynesnetwork.md) R-78, R-115–116, R-130, R-164 under [ADR-131](../adrs/131-home-screen-notifications.md) (Proposed)

## Overview

One tap on a TV alert should open Trash → TV in the Home Screen app. A Movies alert a
minute later should bring Movies to the front without a manual trip through Safari.
Pushover stays on. The prototype can render synthetic events and demonstrate the pages
locally. It cannot enroll a phone or send anything.

## Detailed design

### D-01. Derive the destination on the server

Read only the channel, event type and structured facts of a notification outbox row.
Only a `pushover` row can yield a candidate. In particular, the email copy of
`ticket_created` must never produce a second candidate. Treat each event type explicitly.
Adding a type must fail typecheck until its handling is decided. Unknown runtime types yield
`null`.

| Event | Destination | Maximum audience for a later send |
| --- | --- | --- |
| `batch_created`, `batch_leaving_soon`, `batch_leaving_soon_reminder`, `batch_final_warning`, `batch_swept` | `movie` → `/trash?tab=movies`, `tv` → `/trash?tab=tv`. Any other kind yields `null`. | Current owner recipient with Trash access |
| `smart_degraded`, `smart_recovered` | `/metrics?tab=hardware` | Current owner recipient with Metrics and Hardware access |
| `ticket_created` | `/bulletin/ticket/<id>`, otherwise `/bulletin` | Current admin alert recipients who are still admins with Bulletin and Helpdesk access |
| `mam_gate_paused`, `mam_gate_resumed`, `mam_gate_stuck` | No link or payload | Nobody |
| `ticket_replied`, `ticket_status_changed`, `activity_failure_digest`, retired `activity_import_failed` | No link or payload | Nobody |

A ticket id must be a single canonical, hyphenated UUID as used by the ticket detail
query. Use the Bulletin fallback for absent or malformed values. Never trim, decode or
interpret an id as a path. Ignore every other payload field. Bind the paths to one fixed
HTTPS app origin, independent of request headers, query strings, subscription data and
payload URLs. This prototype uses a reserved, non-resolving origin. Browser tests carry
only its validated path and query to the local harness.

Render `{title, body, navigate}`. The lock screen shows only the app name and a fixed
prompt to open Movies or TV in Trash, Hardware or Helpdesk. Omit names, titles, counts,
deadlines, drive labels, ticket text and identifiers from visible copy. Encode just
`{web_push: 8030, notification: {title, body, navigate}}` as JSON. A null result has no
encoding. Keep this pure module separate from the Pushover renderer and drainer.

### D-02. Open the current page

A tap only navigates. It cannot save, delete, approve, acknowledge or change a ticket.
The normal page and API gates still apply. A closed batch gives way to the current open
batch of that kind, or the live candidate wall and Past batches when there is no open batch.
Read-only users retain their usual grants. Disabled users see “Trash isn’t available on
your account.” and a link back home. A previous filter or dialog does not belong to the
new destination. Nothing in an open dialog should be submitted on navigation.

The existing page proxy preserves the path and query through `signInPath` and `safeNext`.
[Better Auth configuration](../../packages/auth/src/config.ts) sets a seven-day session
and a one-day refresh threshold on use. The separate Authentik login ends with its browser
session. The Home Screen app may keep different sign-in state from Safari. Closing the
window alone tells us little about cookie retention. The current Authentik password flow
asks for the password first. Face ID alone cannot be assumed to sign the person in.

Passkey-first would let a person with a compatible discoverable passkey on the identity
provider's host use required device verification (for example Face ID) in place of the
routine password step. The usual sign-in would remain the fallback. This would affect
every household app using that sign-in flow and would extend neither session. Only the
owner can decide that separately.

### D-03. Keep the prototype off

Use the [ADR-103](../adrs/103-e2e-serves-a-production-build.md) guard on a fixture under
`/e2e`. Regular production builds return 404. Confine the manifest (scope `/`, start
`/trash`, display `standalone`) to this fixture. The page attaches a local manifest blob
on mount and revokes it on unmount. Leave the real layout alone. Show
“Notifications on this phone” only in standalone mode, with a disabled control and
an explicit preview label. No permission prompt, subscription, storage, service worker,
sender, settings, schema or sign-in changes. No call to a delivery service.

The [Playwright fixture](../../apps/web/e2e/phone-notifications.spec.ts) simulates
standalone mode at 390 CSS pixels. Both captures use only sample copy.

| Light | Dark |
| --- | --- |
| ![Disabled Trash alerts in light mode](assets/057/phone-light.png) | ![Disabled Trash alerts in dark mode](assets/057/phone-dark.png) |

### D-04. Enrollment and removal would require separate work

After approval, offer opt-in only in a supported standalone app following an explicit tap.
Require the signed-in user, exact origin, CSRF protection and current eligibility.
Bind one installation and subscription to one server-derived user. Reject a conflicting
binding. Never transfer it silently on account switch. Confirm enrollment server-side
before showing it as enabled.

At **each send**, including retries, recheck the active account, binding, opt-in, current
recipient list and permissions in D-01. A page grant alone is insufficient. Skip on any
uncertainty. Only Trash is proposed for the pilot. Preserve the existing delivery window
and Pushover delivery, accounting and retries independently of the phone result.

Remove the server binding on sign-out, account disablement or user removal, then
unsubscribe locally where possible. Allow remote removal from another signed-in device.
Turning the feature off must stop sends and revoke its bindings. Remove expired endpoints
on 404 or 410 only if the binding still matches. On loss, revoke the phone and application
sessions promptly, revoke upstream sessions and disable the account if necessary. Already
displayed lock-screen text cannot be recalled. Natural session expiry still requires
sign-in after a tap and never grants page access.

### D-05. Later transport constraints

Validate at enrollment and again before sending. Require HTTPS on exactly
`web.push.apple.com` at port 443, a nonempty path, no credentials, fragments, alternate
hosts or redirects. Proposed ceilings are 8 KiB for the enrollment body, 2 KiB for the
endpoint, 128 bytes per encoded subscription key and 1 KiB for the UTF-8 notification
JSON. Reject malformed or oversized input before storing or sending it. Bound response
reads and timeouts. Record status classes and counts only. Exclude endpoints, keys,
payloads and raw transport errors from logs, traces and analytics.

Separate approvals must cover encrypted subscription storage, sender-only custody and
rotation of signing and encryption material, and outbound access for the sender to that
exact host on HTTPS. No secrets, network changes or requests are part of this proposal.

## Alternatives considered

[ADR-131](../adrs/131-home-screen-notifications.md) compares a forwarding hub, a native
app and more Pushover tuning. Each service owning its own app keeps navigation within
one origin and lets that service check the recipient.

## Test strategy

### Source and disposable browser checks

1. Exercise all event types, both media kinds, exact URLs, the envelope, ignored fields
   and bad ids including separators, escapes, control characters and excessive length.
2. With embedded PostgreSQL 16 and stub OIDC, navigate the same window TV → Movies → TV.
   Start again at Trash with a filter or dialog open. Verify the exact URL and selected
   tab after navigation and after session expiry and sign-in for each tab.
3. Check Hardware, ticket detail and the Bulletin fallback using synthetic events.
   Verify the standalone-only fixture and capture it at 390 CSS pixels in both themes.

### Later iPhone acceptance plan

Wait for the OP219 handset observations, independent review, the owner's installation
decision and separate authorization for the trial. Use an eligible test account and
harmless synthetic alerts only. Keep Pushover operating and confirm its alerts arrive
independently. Record the OS version, app state, observed prompt, destination and visible
tab for each trial, without personal data.

1. Install from the Home Screen flow, sign in inside the app, explicitly enroll and check
   the OS prompt and lock-screen copy. Close the app.
2. Send two harmless alerts in order. Tap **TV** with the app closed. Expect TV directly.
   Leave that page open, background the app and tap **Movies**. Expect Movies in front
   without a manual browser hop or a second sign-in. Record whether the window was reused.
3. Repeat the pair with the first page still in front and a filter or dialog open.
   Verify no action fires and no earlier page takes over. Check a closed batch and a role
   that lost access after delivery against D-02.
4. Reopen after a close and again the next day. Record whether sign-in persists. In a
   separate trial let the application session expire. Tap each destination with an
   expired session, sign in and verify the exact return including the tab.
5. Remove the phone and verify the binding is gone and a fresh test produces only
   Pushover. Re-enroll, repeat the pair and verify one app alert per event. Check removal
   on sign-out and disablement. Stop on a wrong destination, unintended change or recipient.

Only an observed notification and tap on the real device establish delivery and navigation.
[HTTP 201](https://www.rfc-editor.org/rfc/rfc8030.html#section-5) records acceptance by
the push service. Browser simulations establish page behavior only. Record source, tests,
installation and owner acceptance separately.

## Open questions

| ID | Question | Resolution |
| --- | --- | --- |
| Q-01 | Does the OP219 Home Screen app keep its sign-in through a close and the next day? Which sign-in steps recur here? | Open. Record OP219 observations, then verify this app separately. |
| Q-02 | With a page already open or backgrounded, which window receives the next tap and which page stays in front? | Open. Record OP219 results and repeat the two-alert test here. |
| Q-03 | Should the household adopt passkey-first sign-in with required user verification and fallback? | Open. Separate owner decision. |
| Q-04 | Which account bindings match the existing recipients, and which custody, rotation and egress arrangements are approved? | Open. No enrollment or sending pending review and approval. |
