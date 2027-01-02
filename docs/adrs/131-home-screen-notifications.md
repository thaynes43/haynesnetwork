# ADR-131: Open the current Trash tab from a Home Screen notification

- **Status:** Proposed
- **Date:** 2027-01-02
- **Deciders:** Household owner

## Context and problem statement

A batch alert already links to Movies or TV. Following that link from Pushover takes another
tap and may open a browser with a different sign-in. The owner wants one tap to open the
right tab in the installed web app, even with another tab still open. Trash is the pilot.
The batch may have closed and the person's access may have changed since the alert.

## Decision drivers

- Reach the current page with its usual sign-in and permission checks.
- Keep existing notifications, delivery windows and recipients unchanged.
- Expose little on the lock screen. A tap must never authorize or perform a change.
- Test navigation independently of delivery before considering an installation.

## Considered options

| Option | Trade-off |
| --- | --- |
| Each service sends its own declarative Web Push to its own Home Screen app | The destination stays within the installed app's origin. Each service needs its own installation and opt-in. |
| One hub forwards taps to other services | Each handoff leaves the hub's scope. Which window and sign-in store receive it is uncertain. The hub would also need to manage recipients across services. |
| Native app | Offers native navigation but adds signing, distribution, review and a second client to maintain. |
| Tune Pushover or extend sessions | Browser preferences cannot remove the extra link tap. Longer sessions would also extend access on a lost phone. |

## Decision outcome

Propose one Home Screen app per service. Its server selects an absolute, same-origin
`navigate` destination from fixed paths. Use the [declarative Push API payload](https://w3c.github.io/push-api/#declarative-push-message)
with `web_push: 8030` over [RFC 8030](https://www.rfc-editor.org/rfc/rfc8030.html#section-5).
There are no action buttons or service worker. **Pushover stays on and unchanged throughout**,
including during any future pilot. Email continues independently.

[DESIGN-057](../designs/057-home-screen-notifications.md) limits this proposal to a pure
renderer, an encoder, a guarded fixture and disposable tests. No user-facing installation,
permission request or delivery is authorized. A real OP219 iPhone result, independent review
and an explicit owner decision must precede installation. Changing household sign-in is a
separate decision.

### Consequences

| ID | Consequence |
| --- | --- |
| C-01 | A stale alert leads to the current tab. It carries neither an action nor authority to see a batch. |
| C-02 | A person could receive two alerts while both channels operate. An unavailable phone channel never suppresses Pushover. |
| C-03 | Reusing an existing window could discard an unsaved filter or dialog. [Notification activation](https://notifications.spec.whatwg.org/#activating-a-notification) also permits a fresh window. Only a phone test can establish what the user sees. |
| C-04 | Each installation requires revocable, single-user enrollment. Key custody and outbound network access require separate approval. |

## More information

[PRD-001](../prds/001-haynesnetwork.md) R-78, R-115–116, R-130 and R-164.
[ADR-033](033-fold-batches-into-per-kind-tabs.md) defines the two Trash tabs.
[ADR-034](034-pushover-batch-notifications.md) and [ADR-060](060-email-notification-channel.md)
govern the existing outbox.
