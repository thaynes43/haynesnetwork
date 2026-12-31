'use client';

// ADR-109 / DESIGN-055 D-01, D-04, D-06, D-07, D-08, D-09 (PLAN-077 P1, P2, P4, P5, P6) — the Repair Guide's settings on /admin/fixes: the per-remedy kill
// switch (`repair_guide_remedies`) and the Known-Issue Servers (T-314). One form, one Save, audited
// (`update_app_setting`). Every remedy ships off; staff turn each on after its live check. With every remedy off, Fix
// opens today's dialog. `one_press_fix` (ADR-130) is saved here too. Reflow-safe (hard rule 9): the save-status slot is reserved, toggles only change their own box.
import { useState } from 'react';
import { trpc } from '@/lib/trpc-client';
import { describeMutationError } from '@/lib/app-error';
import { formatWhen } from '@/lib/media';

type Remedy =
  | 'replacement_preview'
  | 'season_guard'
  | 'language_check'
  | 'playback_triage'
  | 'import_check'
  | 'episode_remap'
  | 'release_pick'
  | 'audio_preference'
  | 'language_search';

const REMEDIES: ReadonlyArray<{ key: Remedy; label: string; hint: string }> = [
  {
    key: 'replacement_preview',
    label: 'Check the replacement before deleting',
    hint: 'When a Fix would delete a file, it first looks up the release that would replace it. It refuses when that is the same release, or when nothing acceptable is available.',
  },
  {
    key: 'season_guard',
    label: 'Season guard',
    hint: 'A season Fix asks which episodes are wrong and never blocks a pack that also holds episodes marked fine. An episode Fix shows the other episodes its pack would cost.',
  },
  {
    key: 'language_check',
    label: 'Check the audio before a Wrong language Fix',
    hint: 'Reads the file’s audio tracks first. When the wanted language is already there, nothing is removed and the person is shown how to pick the track.',
  },
  {
    key: 'playback_triage',
    label: 'Check the play before a Won’t play Fix',
    hint: 'Looks for the person’s play on our servers first. When it never reached them, the guide points to our copy instead of replacing a working file.',
  },
  // DESIGN-055 D-07 (PLAN-077 P2) — the queue-aware Force Search. It belongs to Force Search, so it never opens the Fix
  // guide on its own.
  {
    key: 'import_check',
    label: 'Force Search checks the queue first',
    hint: 'Force Search on a missing episode or movie reads the download queue first. A finished download that passes the Import Check is added instead of searching again, and a download already on its way is left alone. This one changes Force Search, not Fix.',
  },
  // DESIGN-055 D-04, D-05 (PLAN-077 P4) — the Episode Re-map, its Mislabel Block offer, and the Title Check flag.
  {
    key: 'episode_remap',
    label: 'Move files onto the right episodes',
    hint: 'Fix offers "It’s a different episode of this show" and, on a season, "They’re all off by one". The guide moves the existing files with Sonarr’s own import, shows every move first, and never deletes a file. Episodes whose file name points at another episode are flagged on the title page.',
  },
  // DESIGN-055 D-06 (PLAN-077 P5): the Release Pick. Reached from Force Search (with the check above it on) and from the
  // episodes a re-map leaves empty; it never opens the Fix guide on its own.
  {
    key: 'release_pick',
    label: 'See every release',
    hint: 'Force Search on a missing episode or movie, and each episode a re-map leaves empty, offer a list of every release the sites have, with the reasons in plain words. Anyone who can use Fix may grab one, including a release outside the library’s usual quality or language rules. Blocked releases, camera copies, oversized files and releases named for another episode can never be picked. Opening the list and each grab use one hourly media action. In Force Search it shows only while the queue check above is on.',
  },
  // DESIGN-055 D-08 (PLAN-077 P6): both act after the audio check above has read the file, so they need it on.
  {
    key: 'audio_preference',
    label: 'Set a show’s audio language in Plex',
    hint: 'When a Wrong language report finds the wanted audio already in the file, and that language is the show’s original language, the guide offers to set the show’s preferred audio language in Plex for everyone, on every server that has the show. Each server is read back. Any other language, and every movie, gets the steps to pick the track instead. Uses one hourly media action. Needs the audio check above.',
  },
  {
    key: 'language_search',
    label: 'Replace with a release in the wanted language',
    hint: 'When the file has no track in the wanted language, a Wrong language Fix on an episode or a movie shows the release with that audio that would replace it, then removes the file, blocks the download it came from, and downloads that release. With none available, nothing is removed. A season is fixed one episode at a time. Needs the audio check above.',
  },
];

/**
 * Everything one-press Fix needs beside its switch, each as it is now. All of it has to be there together: without the schedule, for one, a
 * press starts a Fix that nobody works on. Read once, with room for two lines a row from the start.
 */
function OnePressNeeds() {
  const needs = trpc.fix.onePressNeeds.useQuery(undefined, { trpc: { context: { skipBatch: true } } });
  const d = needs.data;
  const rows: Array<{ what: string; ok: boolean | null; says: string }> = [
    { what: 'The repair engine', ok: d ? d.engineOn : null, says: d?.engineOn ? 'On.' : 'Off, so Fix only says that it isn’t available. Its switch: repair-guide.ts settings --fix-engine on.' },
    {
      what: 'The schedule (sync-episode-fix)',
      ok: d ? d.workerSeenAt !== null : null,
      says: d?.workerSeenAt ? `Last worked on a Fix ${formatWhen(d.workerSeenAt)}. This can’t show whether it runs while there is nothing to fix.` : 'Has not worked on any Fix yet. Without it a Fix starts and never moves.',
    },
    { what: 'The key for SABnzbd', ok: d ? d.keys.sabnzbd : null, says: d?.keys.sabnzbd ? 'There.' : 'Missing (SABNZBD_API_KEY).' },
    { what: 'The key for SABnzbd-Fast', ok: d ? d.keys.sabnzbdFast : null, says: d?.keys.sabnzbdFast ? 'There.' : 'Missing (SABNZBD_FAST_API_KEY). Shows whose downloads go there are refused, each with a ticket.' },
    {
      what: 'Sonarr’s settings',
      ok: d ? d.settings !== null && d.settings.length === 0 : null,
      says: d?.settings === null ? 'Sonarr didn’t answer, so they could not be read.' : d && d.settings.length > 0 ? d.settings.map((s) => s.why).join(' ') : 'Nothing is in the way.',
    },
  ];
  return (
    <div className="repair-guide-settings__needs">
      <p>It needs all of these at the same time, here and in the schedule’s own job:</p>
      <ul data-testid="one-press-needs">
        {rows.map((r) => (
          <li key={r.what}>
            <span className={`badge badge--${r.ok === null ? 'muted' : r.ok ? 'ok' : 'warn'}`}>{r.ok === null ? (needs.isError ? 'Unknown' : '…') : r.ok ? 'OK' : 'Look'}</span>
            <span>
              <strong>{r.what}.</strong> {r.ok === null ? '' : r.says}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Shows whose viewers were told "Try again later" for more than a day, while the ticket about it is open. Last on the card, so that nothing moves when it comes. */
function OnePressWaiting() {
  const waiting = trpc.fix.onePressNeeds.useQuery(undefined, { trpc: { context: { skipBatch: true } } }).data?.waiting ?? [];
  if (waiting.length === 0) return null;
  return (
    <div className="repair-guide-settings__needs">
      <p>Shows where Fix has had to wait for more than a day. Each has a ticket on the Helpdesk:</p>
      <ul data-testid="one-press-waiting">
        {waiting.map((w) => (
          <li key={w.ticketId}>
            <span className="badge badge--warn">Look</span>
            <span>
              <strong>{w.title}.</strong> {w.why} Since {formatWhen(w.since)}.
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RepairGuideSettings() {
  const utils = trpc.useUtils();
  const settings = trpc.fix.guideSettings.useQuery();
  // Unsaved edits; null means "show what is stored".
  const [draftRemedies, setRemedies] = useState<Record<Remedy, boolean> | null>(null);
  const [draftOnePress, setOnePress] = useState<boolean | null>(null);
  const [draftServers, setServers] = useState<ReadonlySet<string> | null>(null);
  const [status, setStatus] = useState<string>('');
  const remedies = draftRemedies ?? settings.data?.remedies ?? null;
  const onePress = draftOnePress ?? settings.data?.onePressFix ?? false;
  const servers = draftServers ?? new Set(settings.data?.knownIssueServers ?? []);

  const save = trpc.fix.setGuideSettings.useMutation({
    onSuccess: () => {
      setRemedies(null);
      setServers(null);
      setOnePress(null);
      setStatus('Saved.');
      void utils.fix.guideConfig.invalidate();
      void utils.fix.guideSettings.invalidate();
    },
    onError: (err) => setStatus(describeMutationError(err)),
  });

  if (settings.isLoading || remedies === null) return <p className="muted">Loading the Repair Guide settings…</p>;
  if (settings.error) {
    return (
      <p className="alert" role="alert">
        Failed to load the Repair Guide settings: {settings.error.message}
      </p>
    );
  }

  return (
    <section className="card repair-guide-settings" aria-labelledby="repair-guide-settings-title">
      <h2 id="repair-guide-settings-title">Repair Guide</h2>
      <p className="muted">
        Fix opens the Repair Guide for movies and TV once any of its checks below is on. &ldquo;Force Search checks the
        queue first&rdquo; and &ldquo;See every release&rdquo; change Force Search instead. A check that is off is skipped.
        With all of them off, Fix and Force Search work as they always have.
      </p>
      <form
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          setStatus('');
          save.mutate({ remedies, knownIssueServers: [...servers], onePressFix: onePress });
        }}
      >
        <ul className="check-list">
          {REMEDIES.map((r) => (
            <li key={r.key}>
              <label className="check-row repair-guide-settings__row">
                <input
                  type="checkbox"
                  checked={remedies[r.key]}
                  onChange={(e) => setRemedies({ ...remedies, [r.key]: e.target.checked })}
                />
                <span>
                  <strong>{r.label}</strong>
                  <span className="muted repair-guide-settings__hint">{r.hint}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        {/* ADR-130 / DESIGN-055 D-16 step 3. */}
        <fieldset className="field">
          <legend>Fix on an episode</legend>
          <p className="repair-guide-settings__wait">
            <strong>Leave this off until the owner has said yes to it.</strong> ADR-130 is still Proposed and hard rule 8 still
            asks for a confirm. From the moment this is saved, every viewer who can use Fix has it.
          </p>
          <OnePressNeeds />
          <label className="check-row repair-guide-settings__row">
            <input type="checkbox" checked={onePress} onChange={(e) => setOnePress(e.target.checked)} />
            <span>
              <strong>Fix an episode with one press</strong>
              <span className="muted repair-guide-settings__hint">
                Fix on an episode that has a file asks nothing. The app finds out what is wrong, gets another copy, checks
                it and swaps it in, and saves a ticket when it can&rsquo;t. What Fix used to ask is in the row&rsquo;s
                &ldquo;More&rdquo; menu. Movies, seasons and missing episodes keep the Fix they have.
              </span>
            </span>
          </label>
        </fieldset>
        <fieldset className="field">
          <legend>Servers with a known playback problem</legend>
          <p className="muted repair-guide-settings__hint">
            When someone&rsquo;s play reached only these servers, the guide suggests another server before a Fix.
          </p>
          <ul className="check-list">
            {(settings.data?.servers ?? []).map((s) => (
              <li key={s.slug}>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={servers.has(s.slug)}
                    onChange={(e) => {
                      const next = new Set(servers);
                      if (e.target.checked) next.add(s.slug);
                      else next.delete(s.slug);
                      setServers(next);
                    }}
                  />
                  <span>{s.name}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
        <div className="form-actions">
          <button type="submit" className="btn primary" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
          <span className="muted repair-guide-settings__status" role="status">
            {status}
          </span>
        </div>
      </form>
      <OnePressWaiting />
    </section>
  );
}
