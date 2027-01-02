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

The audience is limited to accounts explicitly mapped to today's **single Pushover
recipient** (Q-04) whose current role still grants the access below. Neither an admin
role nor section access alone qualifies anyone. Only Trash is proposed for the pilot.

| Event | Destination | Required access |
| --- | --- | --- |
| `batch_created`, `batch_leaving_soon`, `batch_leaving_soon_reminder`, `batch_final_warning`, `batch_swept` | `movie` → `/trash?tab=movies`, `tv` → `/trash?tab=tv` | Trash |
| `smart_degraded`, `smart_recovered` | `/metrics?tab=hardware` | Metrics and Hardware |
| `ticket_created` | `/bulletin/ticket/<id>`, otherwise `/bulletin` | Admin with Bulletin and Helpdesk access |
| `mam_gate_paused`, `mam_gate_resumed`, `mam_gate_stuck` | No link or payload | Nobody |
| `ticket_replied`, `ticket_status_changed`, `activity_failure_digest`, retired `activity_import_failed` | No link or payload | Nobody |

A missing or invalid `mediaKind` yields nothing here. Pushover falls back to TV.
A ticket id must be a single canonical, hyphenated UUID as used by the ticket detail
query. Use the Bulletin fallback for absent or malformed values. Never trim, decode or
interpret an id as a path. Bind the paths to one fixed HTTPS app origin, independent of
request headers, query strings, subscription data and payload URLs. This prototype uses
a reserved, non-resolving origin. Browser tests carry only its validated path and query
to the local harness.

Render a Home Screen Notification (T-364) as `{title, body, navigate}`. For Trash and
SMART, use Pushover's title and message verbatim with the same delivery-window time zone.
Those facts are already visible on the same lock screen. Trash identifies Movies or TV,
the stage, count and, where applicable, size, leaving date or last-call close time.
`batch_swept` reports what was deleted and space freed in the past tense and opens the
current tab. SMART identifies the drive and pool and reports the reasons or recovery.
Helpdesk shows only “New Helpdesk ticket” and “Open Helpdesk.” Never include the author,
ticket text or media title in its visible copy.

Share only the pure text formatting with Pushover. Build the navigation path separately.
Encode just `{web_push: 8030, notification: {title, body, navigate}}` as JSON. Return
`null` for no candidate or if the encoded JSON exceeds 1 KiB in UTF-8. Never truncate
the text or change Pushover's output to fit.

### D-02. Open the current page

A tap only navigates. It cannot save, delete, approve, acknowledge or change a ticket.
The normal page and API gates still apply. A closed batch gives way to the current open
batch of that kind, or the live candidate wall and Past batches when there is no open batch.
Read-only users retain their usual grants. A person assigned a role with Trash disabled
sees “Trash isn’t available on your account.” and a link back home. A previous filter
or dialog does not belong to the new destination.
Nothing in an open dialog should be submitted on navigation.

The existing page proxy preserves the path and query through `signInPath` and `safeNext`.
[Better Auth configuration](../../packages/auth/src/config.ts) sets a seven-day session
and a one-day refresh threshold on use. The separate Authentik login ends with its browser
session. The Home Screen app may keep different sign-in state from Safari. Closing the
window alone tells us little about cookie retention. The current Authentik password flow
asks for the password first. Face ID alone cannot be assumed to sign the person in.

Sign-in leaves the app's origin. The identity provider or Plex may open in a separate
in-app view. Which cookies it sees and how it returns are unknown (Q-05). The local stub
cannot reproduce the phone's choice of view or cookie store.

A passkey-first flow with a discoverable passkey for the identity provider would replace
both the password and the second factor for that sign-in. It must **require** user
verification (for example Face ID). A preference for verification is insufficient.
Whether a passkey works in that view is unknown. Keep ordinary sign-in as fallback.
This would affect every household app using that flow and extend neither session.
Only the owner can decide that separately.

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
A Phone Binding (T-365) associates one installation's subscription with that user.
Confirm enrollment server-side before showing it as enabled.

Declarative delivery runs no page code. The server cannot tell who is holding the phone.
At sign-in the installed app submits its current subscription, if any. The server removes
any binding for that subscription held by another user, even if the new user is ineligible.
A new binding requires fresh, explicit opt-in. Reject conflicting enrollment. Never
transfer a subscription or its pending deliveries to the next user.

Use a separate drain pass with one Phone Delivery (T-366) per eligible (outbox row,
Phone Binding) pair. Preserve the original due time at enqueue, including the delivery
window or the deadline-relative last call. Pushover can move `earliestSendAt` on failure,
so phone retries need their own schedule. Claim and record attempts and outcomes against
the unique pair. The phone pass runs even without
Pushover credentials and ignores Pushover attempts and `sentAt`. A Pushover retry cannot
repeat a phone alert. Phone delivery never marks a row sent for Pushover or changes its
retry state.

Immediately before every send or retry, recheck the binding, opt-in, enabled user,
recipient mapping and role in D-01. Read current state and skip any event that no longer
holds, including a last call at or after close, a cancelled batch or a superseded drive
alert. A sweep reports a completed event and requires a confirmed sweep. Skip on
uncertainty. The renderer alone cannot establish eligibility or freshness.

Remove the server binding on sign-out, account disablement or user removal, then
unsubscribe locally where possible. Allow remote removal from another signed-in device.
Turning the feature off must stop sends and revoke its bindings. Remove expired endpoints
on 404 or 410 only if the binding still matches. On loss, revoke the phone and application
sessions promptly, revoke upstream sessions and disable the account if necessary. Already
displayed lock-screen text cannot be recalled. Natural session expiry still requires
sign-in after a tap and never grants page access.

### D-05. Later transport constraints

[Apple’s Web Push guidance](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)
allows `https://*.push.apple.com` for network access. This pilot deliberately fails
closed if Apple supplies any other host, even one matching that wildcard.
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

1. Exercise all event types, both kinds, ignored fields and hostile ids. For valid facts,
   compare each path and query to Pushover's URL. Check byte-identical Pushover output
   and matching Trash and SMART text. Test worst-case counts, reasons, UTF-8 and JSON
   escapes at the 1 KiB boundary and rejection above it.
2. With embedded PostgreSQL 16 and stub OIDC, navigate the same window TV → Movies → TV.
   Check a search with the filter editor open separately from an enabled Start a batch
   dialog. Leave it unconfirmed, navigate and verify zero Trash mutation requests. Check
   exact URLs and tabs after navigation and after session expiry and sign-in for each tab.
3. Check Hardware, ticket detail and the Bulletin fallback using synthetic events.
   Verify the standalone-only fixture and capture it at 390 CSS pixels in both themes.

### Later iPhone acceptance plan

Wait for the OP219 handset observations, independent review, the owner's installation
decision and separate authorization for the trial. Use an eligible test account and
harmless synthetic alerts only. Keep Pushover operating and confirm its alerts arrive
independently. Record OS version, app state, visible data, window, destination, tab and
**each sign-in step**, including any switch to a separate view and the return, for every
trial. Record no personal data. Stop on a wrong recipient, unintended change or wrong
destination.

1. Install, sign in inside the app, explicitly enroll and check the OS prompt and
   lock-screen copy. Close the app.
2. Tap **TV** with the app closed. Expect TV directly. Leave it open, background the
   app and tap **Movies**. Expect Movies in front without a manual browser hop or
   second sign-in. Record whether the window was reused.
3. Repeat with a filter and then an unconfirmed dialog in front. Verify no action fires.
   With TV already visible, change the synthetic fixture data and tap a new TV alert.
   Compare the displayed count and state with the new fixture to detect a stale page.
4. Repeat in reverse, Movies then TV. Deliver another pair and tap the newer alert
   first, then the older one. Each must open its own tab with current data. Check a
   closed batch and a role with Trash disabled after delivery against D-02.
5. Force-quit the app and tap an alert. Tap a fresh alert again the next day. Record
   every sign-in step or its absence on both taps. Separately expire the app session
   before each tab's trial, sign in and verify the exact path and query on return.
6. Remove the phone. Verify the binding is gone and only Pushover arrives. Re-enroll
   and repeat the pair, checking one app alert per event. Verify removal on sign-out,
   account disablement and switching users on the same installation.
7. With fresh enrollment for each case, delete the Home Screen app, then in a separate
   trial turn notifications off in Settings. Check for 404 or 410 on a test send,
   removal of the matching binding and no phone alert on this or the next event.
   Record the actual status and timing. If invalidation is unobserved, leave removal
   unverified.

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
| Q-04 | Which accounts map to today’s single Pushover recipient, and which custody, rotation and egress arrangements are approved? | Open. No enrollment or sending pending review and approval. |
| Q-05 | When sign-in leaves this origin, which view opens the identity provider or Plex, which cookies are available, and does sign-in return to the exact tab? Would a passkey work in that view? | Open. Observe the real iPhone flow. A one-origin stub test cannot settle this. Any passkey trial needs separate approval. |
