// DESIGN-005 D-17 — the fix router (ADR-007, R-43..R-47). `create` runs the full
// D-15 orchestration server-side through @hnet/domain's runFixRequest (pending row +
// event first, then blocklist-or-delete + search against the owning *arr); the rate
// limit (25/user/hour, R-47 — owner ruling 2026-07-15 raised 5 → 25) and open-fix dedupe
// live inside createFixRequest and surface here as TOO_MANY_REQUESTS / CONFLICT appCodes.
import { z } from 'zod';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import {
  FIX_REASONS,
  FIX_STATUSES,
  REPAIR_GUIDE_REMEDIES,
  episodeFixRuns,
  fixRequests,
  mediaItems,
  plexServers,
  users,
  type DbClient,
} from '@hnet/db';
import {
  anyRemedyOn,
  closeFixManually,
  computeFixProgress,
  captureEpisodeFixSearch,
  computeRepairProgress,
  computeSearchProgress,
  episodeFixEngineOn,
  episodeFixWorkerSeenAt,
  fixSettings,
  listTryLater,
  fixClientAddressesFromEnv,
  grabFromReleaseList,
  openReleaseList,
  getKnownIssueServers,
  getRepairGuideRemedies,
  addMislabelTermFromRemap,
  listMislabelTerms,
  listTitleFlags,
  NotFoundError,
  onePressFixOn,
  openOnePressRunOf,
  pressOnePressFix,
  readOnePressStatus,
  onePressFixLabels,
  reportEpisodeProblem,
  seerrIssueReaderFromEnv,
  setOnePressFix,
  stopOnePressFix,
  planEpisodeRemap,
  removeMislabelTerm,
  titleCheckSummary,
  planForceSearch,
  previewAudioPreference,
  previewRepairPlan,
  readRemapSeason,
  runEpisodeRemap,
  readFileAudio,
  readPlaybackEvidence,
  readSeasonChoices,
  runFixRequest,
  runForceSearch,
  OBSERVED_EPISODE_FIX_REASONS,
  savedEpisodeFixSearchEnd,
  setAudioPreference,
  setKnownIssueServers,
  setRepairGuideRemedies,
} from '@hnet/domain';
import {
  authedProcedure,
  mapDomainErrors,
  resolveArrBundle,
  resolvePlaybackHistoryReaders,
  resolvePlexBundle,
  router,
} from '../trpc';
import { adminProcedure } from '../middleware/role';
import { decodeCursor, encodeCursor } from '../cursor';
import { itemAccessById, resolveLibraryAccessGate } from '../library-access';

const iso = (d: Date) => d.toISOString();

/** ADR-047: a one-press Fix's progress is for everyone who can see the title, and for nobody else. */
async function assertItemVisible(ctx: { db: DbClient; user: { id: string } }, mediaItemId: string): Promise<void> {
  const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
  if (!(await itemAccessById(ctx.db, gate, mediaItemId))) throw new NotFoundError(`Media item ${mediaItemId} not found`);
}

// media-hierarchy actions: the roll-up scopes a Fix / Force Search may target. The wire
// accepts the full set for both; the DOMAIN writers do the authoritative per-kind
// validation (Fix rejects whole-show/artist as Force-Search-only, D-15 → FIX_TARGET_
// REQUIRED) — these zod checks are only a light front-line shape guard.
const ACTION_SCOPES = ['item', 'show', 'season', 'episode', 'artist', 'album'] as const;

/** season ⇒ seasonNumber required + no child; episode/album ⇒ child required. */
function refineScopeShape(v: {
  scope?: string;
  targetChildId?: number;
  seasonNumber?: number;
}): boolean {
  if (v.scope === 'season') return v.seasonNumber !== undefined && v.targetChildId === undefined;
  if (v.seasonNumber !== undefined) return false; // seasonNumber rides only on 'season'
  if (v.scope === 'episode' || v.scope === 'album') return v.targetChildId !== undefined;
  return true;
}

/**
 * ADR-109 / DESIGN-055 D-09 (PLAN-077 P1) — the Repair Guide's choices, carried by `preview` and `create`. Each is read
 * only while its remedy is on; the domain ignores the rest.
 */
const guideChoices = {
  /** Season guard: the episodes the person marked wrong. */
  episodeIds: z.array(z.number().int().positive()).min(1).max(500).optional(),
  /** Season guard: replace just this episode's file instead of blocking its pack. */
  replaceFile: z.boolean().optional(),
};

/** DESIGN-055 D-04 rule 2 — the Episode Re-map's claim: one file onto another episode, or a shift by one. */
const remapClaim = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('single'),
    fromEpisodeId: z.number().int().positive(),
    toEpisodeId: z.number().int().positive(),
  }),
  z.object({
    kind: z.literal('shift'),
    fromEpisodeNumber: z.number().int().min(0).max(10_000),
    throughEpisodeNumber: z.number().int().min(0).max(10_000).nullish(),
    by: z.union([z.literal(1), z.literal(-1)]),
  }),
]);

const languageCode = z
  .string()
  .trim()
  .regex(/^[a-zA-Z]{2,3}$/, { error: 'a two- or three-letter language code' });

export const fixRouter = router({
  /**
   * ADR-109 / DESIGN-055 D-01 — which Repair Guide remedies are on, for the Fix button to open the guide or today's
   * dialog. Read by every member (no secret in it).
   */
  guideConfig: authedProcedure.query(async ({ ctx }) => {
    const remedies = await getRepairGuideRemedies(ctx.db);
    return {
      remedies,
      guideOn: anyRemedyOn(remedies),
      /** DESIGN-055 D-07 — Force Search on one episode or movie reads the queue first. */
      importCheckOn: remedies.import_check,
      /** DESIGN-055 D-04 — the guide offers the Episode Re-map ("this file is really episode N", "shifted by one"). */
      remapOn: remedies.episode_remap,
      /** DESIGN-055 D-06 — Force Search and a re-map's emptied episodes offer "See every release" (the Release Pick). */
      releasePickOn: remedies.release_pick,
      /** DESIGN-055 D-08 (PLAN-077 P6) — Wrong language may set a show's audio language in Plex (Q-03 ruling). */
      audioPreferenceOn: remedies.audio_preference,
      /** DESIGN-055 D-08 rule 4 — Wrong language replaces a file that lacks the language with a release that has it. */
      languageSearchOn: remedies.language_search,
      knownIssueServers: await getKnownIssueServers(ctx.db),
    };
  }),

  /** DESIGN-055 D-01 — the admin read of the guide's settings, with every Plex server to choose from. */
  guideSettings: adminProcedure.query(async ({ ctx }) => {
    const servers = await ctx.db
      .select({ slug: plexServers.slug, name: plexServers.name })
      .from(plexServers)
      .orderBy(plexServers.name);
    return {
      remedies: await getRepairGuideRemedies(ctx.db),
      knownIssueServers: await getKnownIssueServers(ctx.db),
      /** DESIGN-055 D-16 step 3 (OpenProject #1615). The engine's own switch is staff's in-cluster tool's. */
      onePressFix: await onePressFixOn(ctx.db),
      episodeFixEngineOn: await episodeFixEngineOn(ctx.db),
      servers,
    };
  }),

  /**
   * DESIGN-055 D-16 step 3 — everything one-press Fix needs beside its switch, as it is now, and a setting of Sonarr's that is in its way by
   * name (what the Helpdesk's notice leaves out). The keys are this pod's: a press reads the download clients here, the schedule in its own.
   */
  onePressNeeds: adminProcedure.query(async ({ ctx }) => {
    const seen = await episodeFixWorkerSeenAt(ctx.db);
    return {
      engineOn: await episodeFixEngineOn(ctx.db),
      workerSeenAt: seen === null ? null : iso(seen),
      keys: { sabnzbd: Boolean(process.env.SABNZBD_API_KEY?.trim()), sabnzbdFast: Boolean(process.env.SABNZBD_FAST_API_KEY?.trim()) },
      /** Null: Sonarr did not answer. */
      settings: await fixSettings(resolveArrBundle(ctx)).catch(() => null),
      /** Shows whose viewers have been told to try again later for more than a day. */
      waiting: await listTryLater(ctx.db),
    };
  }),

  /**
   * DESIGN-055 D-01 — turn remedies on or off, and name the Known-Issue Servers (T-314). Audited (`update_app_setting`,
   * the row and its audit in one transaction).
   */
  setGuideSettings: adminProcedure
    .input(
      z.object({
        remedies: z.partialRecord(z.enum(REPAIR_GUIDE_REMEDIES), z.boolean()).optional(),
        knownIssueServers: z.array(z.string().min(1).max(64)).max(10).optional(),
        onePressFix: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () => {
        if (input.remedies) {
          await setRepairGuideRemedies({ db: ctx.db, remedies: input.remedies, actorId: ctx.user.id });
        }
        if (input.knownIssueServers) {
          await setKnownIssueServers({ db: ctx.db, servers: input.knownIssueServers, actorId: ctx.user.id });
        }
        if (input.onePressFix !== undefined) {
          await setOnePressFix({ db: ctx.db, on: input.onePressFix, actorId: ctx.user.id });
        }
        return {
          remedies: await getRepairGuideRemedies(ctx.db),
          knownIssueServers: await getKnownIssueServers(ctx.db),
          onePressFix: await onePressFixOn(ctx.db),
        };
      });
    }),

  /**
   * ADR-130 / DESIGN-055 D-16 step 3 (OpenProject #1615) — one show's one-press Fixes: whether Fix is offered, every open run
   * and the answers of the last day, in a viewer's words. Everyone who can see the show reads the same. `on: false` for a
   * title that is not a show, and while the switch is off: then Fix is today's dialog.
   */
  onePressStatus: authedProcedure.input(z.object({ mediaItemId: z.uuid() })).query(async ({ ctx, input }) => {
    return mapDomainErrors(async () => {
      if (!(await onePressFixOn(ctx.db))) return { on: false, blocked: null, forStaff: [], runs: [] };
      await assertItemVisible(ctx, input.mediaItemId);
      const status = await readOnePressStatus({ db: ctx.db, arr: resolveArrBundle(ctx), mediaItemId: input.mediaItemId, userId: ctx.user.id, userIsAdmin: ctx.user.role.isAdmin });
      return { ...status, runs: status.runs.map((r) => ({ ...r, startedAt: iso(r.startedAt), endedAt: r.endedAt === null ? null : iso(r.endedAt) })) };
    });
  }),

  /**
   * One press of Fix on an episode that has a file: it starts the run, joins the one that is there, or says at once why
   * there is none. It takes nothing but the episode (ADR-130 C-01).
   */
  onePressStart: authedProcedure
    .input(z.object({ mediaItemId: z.uuid(), episodeId: z.number().int().positive(), seerrIssueId: z.number().int().positive().optional() }))
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () => {
        await assertItemVisible(ctx, input.mediaItemId);
        return pressOnePressFix({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          seerr: seerrIssueReaderFromEnv(),
          clientAddresses: fixClientAddressesFromEnv(),
          mediaItemId: input.mediaItemId,
          episodeId: input.episodeId,
          seerrIssueId: input.seerrIssueId ?? null,
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
        });
      });
    }),

  /** Stop, for the person who pressed Fix and for admins, until the new copy is being put in place. */
  onePressStop: authedProcedure.input(z.object({ runId: z.uuid() })).mutation(async ({ ctx, input }) => {
    return mapDomainErrors(async () => {
      await stopOnePressFix({ db: ctx.db, runId: input.runId, userId: ctx.user.id, userIsAdmin: ctx.user.role.isAdmin });
      return { ok: true as const };
    });
  }),

  /** "Report a problem" on an episode: free text to staff, filed by the app like a failed Fix's ticket (D-16). */
  reportProblem: authedProcedure
    .input(z.object({ mediaItemId: z.uuid(), episodeId: z.number().int().positive(), text: z.string().trim().min(1).max(2_000) }))
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () => {
        await assertItemVisible(ctx, input.mediaItemId);
        return reportEpisodeProblem({ db: ctx.db, arr: resolveArrBundle(ctx), mediaItemId: input.mediaItemId, episodeId: input.episodeId, authorId: ctx.user.id, text: input.text });
      });
    }),

  /**
   * ADR-109 C-03 / DESIGN-055 D-09 — the guarded Fix's plan, read-only: what it will mark, delete and search, the
   * Replacement Preview (a live release search when a file would be deleted), the pack it would cost. `plan: null` when
   * no planning remedy is on or the kind has none (Lidarr). The digest goes back with `create`.
   */
  preview: authedProcedure
    .input(
      z
        .object({
          mediaItemId: z.uuid(),
          scope: z.enum(ACTION_SCOPES).optional(),
          targetChildId: z.number().int().positive().optional(),
          seasonNumber: z.number().int().min(0).optional(),
          ...guideChoices,
          reason: z.enum(FIX_REASONS).optional(),
          /** DESIGN-055 D-08 rule 4 — a Wrong language Fix: the wanted language (the Language Replace's plan). */
          wantedLanguage: languageCode.optional(),
        })
        .refine(refineScopeShape, { error: 'scope/target/season combination is invalid' }),
    )
    .query(async ({ ctx, input }) => {
      return mapDomainErrors(async () => {
        const plan = await previewRepairPlan({
          reason: input.reason,
          wantedLanguage: input.wantedLanguage,
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          mediaItemId: input.mediaItemId,
          scope: input.scope,
          targetChildId: input.targetChildId,
          seasonNumber: input.seasonNumber,
          episodeIds: input.episodeIds,
          replaceFile: input.replaceFile,
          remedies: await getRepairGuideRemedies(ctx.db),
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
        });
        return { plan };
      });
    }),

  /** DESIGN-055 D-09 — the season guard's list: each on-disk episode with the download behind it (no release search). */
  seasonChoices: authedProcedure
    .input(z.object({ mediaItemId: z.uuid(), seasonNumber: z.number().int().min(0) }))
    .query(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        readSeasonChoices({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          mediaItemId: input.mediaItemId,
          seasonNumber: input.seasonNumber,
        }),
      );
    }),

  /**
   * ADR-109 / DESIGN-055 D-04 rules 1-2 (PLAN-077 P4) — the season as the Episode Re-map shows it: each episode, whether
   * it has a file, and the claim the files' own names suggest. Read-only; costs nothing.
   */
  remapSeason: authedProcedure
    .input(z.object({ mediaItemId: z.uuid(), seasonNumber: z.number().int().min(0) }))
    .query(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        readRemapSeason({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          mediaItemId: input.mediaItemId,
          seasonNumber: input.seasonNumber,
        }),
      );
    }),

  /**
   * DESIGN-055 D-04 — the read-only plan for a claim: every move in the order it would run, what is left empty, the
   * refusal in plain words, and the digest the confirm sends back. Costs nothing.
   */
  remapPlan: authedProcedure
    .input(z.object({ mediaItemId: z.uuid(), seasonNumber: z.number().int().min(0), claim: remapClaim }))
    .query(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        planEpisodeRemap({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          mediaItemId: input.mediaItemId,
          seasonNumber: input.seasonNumber,
          claim: input.claim,
        }),
      );
    }),

  /**
   * DESIGN-055 D-04 rules 6-9 — run the re-map the person confirmed (its `planDigest`). One Repair Request (`remap`),
   * one unit of the hourly budget; moves existing files only, never deletes one. Refused while the remedy is off.
   */
  remap: authedProcedure
    .input(
      z.object({
        mediaItemId: z.uuid(),
        seasonNumber: z.number().int().min(0),
        claim: remapClaim,
        planDigest: z.string().min(1).max(64),
        reason: z.enum(FIX_REASONS).optional(),
        /** PLAN-077 P7 — the Seerr issue the guide was opened from (the domain keeps it only when open and on this title). */
        seerrIssueId: z.number().int().positive().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        runEpisodeRemap({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          mediaItemId: input.mediaItemId,
          seasonNumber: input.seasonNumber,
          claim: input.claim,
          planDigest: input.planDigest,
          reason: input.reason ?? null,
          seerrIssueId: input.seerrIssueId ?? null,
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
        }),
      );
    }),

  /**
   * ADR-110 C-03 / DESIGN-055 D-05 (PLAN-077 P4) — the Title Check's open flags on one TV title, verified live (a flag
   * whose file has left its episode is dropped and cleared). Each flag opens the Episode Re-map pre-filled when the
   * remedy is on.
   */
  titleFlags: authedProcedure.input(z.object({ mediaItemId: z.uuid() })).query(async ({ ctx, input }) => {
    return mapDomainErrors(async () => {
      const remapOn = (await getRepairGuideRemedies(ctx.db)).episode_remap;
      const flags = await listTitleFlags({ db: ctx.db, sonarr: resolveArrBundle(ctx).read.sonarr, mediaItemId: input.mediaItemId });
      return { remapOn, flags };
    });
  }),

  /**
   * ADR-110 C-04 / DESIGN-055 D-04 rule 10 — the Mislabel offer after a completed shift re-map: block the release group
   * that moved two or more files from filing this series again. Written and read back before the answer; `saved: false`
   * carries the plain reason. The person who ran the re-map, or an admin.
   */
  mislabelBlock: authedProcedure
    .input(z.object({ repairRequestId: z.uuid(), releaseGroup: z.string().trim().min(1).max(64) }))
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        addMislabelTermFromRemap({
          db: ctx.db,
          sonarr: { write: resolveArrBundle(ctx).write.sonarr },
          repairRequestId: input.repairRequestId,
          releaseGroup: input.releaseGroup,
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
        }),
      );
    }),

  /** ADR-110 C-04, C-08, ADR-113 — the Mislabel Block's terms for /admin/fixes (active first, then the ended ones): each
   *  with its `kind`, and its group (`releaseGroup`) or its mislabelled name (`nameToken`). */
  mislabelTerms: adminProcedure.query(async ({ ctx }) => {
    const terms = await listMislabelTerms({ db: ctx.db, state: 'all' });
    return { terms };
  }),

  /** ADR-110 C-08 — staff remove a term: the profile is written without it and read back, then the audited row. */
  removeMislabelTerm: adminProcedure.input(z.object({ termId: z.uuid() })).mutation(async ({ ctx, input }) => {
    return mapDomainErrors(async () =>
      removeMislabelTerm({
        db: ctx.db,
        sonarr: { write: resolveArrBundle(ctx).write.sonarr },
        termId: input.termId,
        actorId: ctx.user.id,
      }),
    );
  }),

  /** ADR-110 C-03 — the Title Check census for /admin/fixes: verdict counts, open flags and the newest of them. */
  titleCheckSummary: adminProcedure.query(async ({ ctx }) => titleCheckSummary({ db: ctx.db, limit: 50 })),

  /** DESIGN-055 D-08 rules 1-2 — the audio languages of the file(s) a Wrong language Fix would touch. */
  audioLanguages: authedProcedure
    .input(
      z
        .object({
          mediaItemId: z.uuid(),
          scope: z.enum(ACTION_SCOPES).optional(),
          targetChildId: z.number().int().positive().optional(),
          seasonNumber: z.number().int().min(0).optional(),
        })
        .refine(refineScopeShape, { error: 'scope/target/season combination is invalid' }),
    )
    .query(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        readFileAudio({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          mediaItemId: input.mediaItemId,
          scope: input.scope,
          targetChildId: input.targetChildId,
          seasonNumber: input.seasonNumber,
        }),
      );
    }),

  /**
   * ADR-109 C-07 / DESIGN-055 D-08 rule 3 (PLAN-077 P6) — a Wrong language report whose language is in the file: whether
   * the guide may set the show's preferred audio language in Plex (only the title's original language, Q-03 ruling; a
   * movie never, Q-08), each server's stored value, and the file's own tracks in Plex for the guidance. Read-only, free.
   */
  audioPreference: authedProcedure
    .input(
      z
        .object({
          mediaItemId: z.uuid(),
          scope: z.enum(ACTION_SCOPES).optional(),
          targetChildId: z.number().int().positive().optional(),
          seasonNumber: z.number().int().min(0).optional(),
          wantedLanguage: languageCode,
        })
        .refine(refineScopeShape, { error: 'scope/target/season combination is invalid' }),
    )
    .query(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        previewAudioPreference({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          plex: resolvePlexBundle(ctx),
          mediaItemId: input.mediaItemId,
          scope: input.scope,
          targetChildId: input.targetChildId,
          seasonNumber: input.seasonNumber,
          wantedLanguage: input.wantedLanguage,
        }),
      );
    }),

  /**
   * ADR-109 C-02, C-07 — set the show's preferred audio language on every Plex server that carries it, after its Repair
   * Request (`audio_preference`, one unit of the hourly budget) commits; each server is read back. `already_set` writes
   * nothing. Refused (FIX_REFUSED) when the preview says guidance only, or the remedy is off.
   */
  setAudioPreference: authedProcedure
    .input(
      z
        .object({
          mediaItemId: z.uuid(),
          scope: z.enum(ACTION_SCOPES).optional(),
          targetChildId: z.number().int().positive().optional(),
          seasonNumber: z.number().int().min(0).optional(),
          wantedLanguage: languageCode,
          digest: z.string().regex(/^[0-9a-f]{8,64}$/).optional(),
          /** PLAN-077 P7 — the Seerr issue the guide was opened from (the domain keeps it only when open and on this title). */
          seerrIssueId: z.number().int().positive().optional(),
        })
        .refine(refineScopeShape, { error: 'scope/target/season combination is invalid' }),
    )
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        setAudioPreference({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          plex: resolvePlexBundle(ctx),
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
          mediaItemId: input.mediaItemId,
          scope: input.scope,
          targetChildId: input.targetChildId,
          seasonNumber: input.seasonNumber,
          wantedLanguage: input.wantedLanguage,
          digest: input.digest,
          seerrIssueId: input.seerrIssueId ?? null,
        }),
      );
    }),

  /**
   * DESIGN-055 D-09 / T-309 — Playback Evidence for the CALLER and this title over the last 48 hours: the stored
   * Tautulli play and stop webhooks plus each Tautulli instance's history. Only ever about the caller's own plays.
   */
  playbackEvidence: authedProcedure
    .input(z.object({ mediaItemId: z.uuid() }))
    .query(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        readPlaybackEvidence({
          db: ctx.db,
          mediaItemId: input.mediaItemId,
          requesterId: ctx.user.id,
          plexIdentity: ctx.user.plexIdentity,
          tautulli: resolvePlaybackHistoryReaders(ctx),
        }),
      );
    }),

  /**
   * R-43/R-44/R-45 — submit a Fix. Reason taxonomy is mandatory; free text rides
   * only on 'other' (zod refine here, D-09 CHECK as the backstop). Returns the
   * terminal-for-this-request state: search_triggered + the path taken.
   */
  create: authedProcedure
    .input(
      z
        .object({
          mediaItemId: z.uuid(),
          /**
           * The roll-up scope (media-hierarchy actions). Omitted ⇒ legacy default
           * (radarr item / sonarr episode / lidarr album). 'season' repairs a whole
           * sonarr season; whole-show/artist are Force-Search-only (use forceSearch).
           */
          scope: z.enum(ACTION_SCOPES).optional(),
          /** Episode id (sonarr) / album id (lidarr); required iff kind needs it (domain-validated). */
          targetChildId: z.number().int().positive().optional(),
          /** Sonarr season number — for scope 'season'. */
          seasonNumber: z.number().int().min(0).optional(),
          reason: z.enum(FIX_REASONS),
          reasonText: z.string().trim().min(1).max(500).optional(),
          // ADR-109 / DESIGN-055 D-08, D-09 — the Repair Guide's choices (read only while their remedy is on).
          ...guideChoices,
          /** Season guard: block the whole pack, having seen the other episodes it costs. */
          blockWholePack: z.boolean().optional(),
          /** Language check: the audio language the person wanted. */
          wantedLanguage: languageCode.optional(),
          /** The digest of the plan the person confirmed (`preview`). */
          planDigest: z.string().regex(/^[0-9a-f]{8,64}$/).optional(),
          /** PLAN-077 P7 — the Seerr issue the guide was opened from (the domain keeps it only when open and on this title). */
          seerrIssueId: z.number().int().positive().optional(),
        })
        .refine((v) => (v.reason === 'other') === (v.reasonText !== undefined), {
          error: 'reasonText is required exactly when reason is "other"',
        })
        .refine(refineScopeShape, { error: 'scope/target/season combination is invalid' }),
    )
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () => {
        const arr = resolveArrBundle(ctx);
        const result = await runFixRequest({
          db: ctx.db,
          arr,
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
          mediaItemId: input.mediaItemId,
          scope: input.scope,
          targetChildId: input.targetChildId,
          seasonNumber: input.seasonNumber,
          reason: input.reason,
          reasonText: input.reasonText,
          episodeIds: input.episodeIds,
          replaceFile: input.replaceFile,
          blockWholePack: input.blockWholePack,
          wantedLanguage: input.wantedLanguage,
          planDigest: input.planDigest,
          seerrIssueId: input.seerrIssueId ?? null,
        });
        if (
          ctx.afterResponse &&
          OBSERVED_EPISODE_FIX_REASONS.includes(input.reason) &&
          input.targetChildId !== undefined &&
          input.scope !== 'album'
        ) {
          const onReadError = (operation: string, error: unknown) => {
            console.warn('[fix] Sonarr search observation failed', {
              fixRequestId: result.id,
              operation,
              error: error instanceof Error ? error.name : 'UnknownError',
            });
          };
          try {
            ctx.afterResponse(() => captureEpisodeFixSearch({
              db: ctx.db,
              fixRequestId: result.id,
              sonarr: arr.read.sonarr,
              onReadError,
            }).catch((error: unknown) => onReadError('save observation', error)));
          } catch (error) {
            onReadError('schedule observation', error);
          }
        }
        return result; // {id, status, pathTaken, targetLabel}
      });
    }),

  /**
   * D-17 — Force Search: the search-only action for MISSING content (not broken, just
   * missing). No reason, no blocklist, no delete — it records an audited
   * 'search_requested' ledger event and triggers ONLY the *arr search command, drawing
   * on the same hourly budget as `create` (rate limit / tombstone guards inside the
   * domain writer). Returns the accepted command + resolved target label.
   */
  /**
   * ADR-109 C-05 / DESIGN-055 D-07 (PLAN-077 P2) — what a Force Search press would do, read-only and free: with the
   * `import_check` remedy on and one episode or one movie as the target, it reads the queue first and runs the Import
   * Check on a stuck download. `queueAware: false` means today's search. The digest goes back with `forceSearch`.
   */
  searchPlan: authedProcedure
    .input(
      z
        .object({
          mediaItemId: z.uuid(),
          scope: z.enum(ACTION_SCOPES).optional(),
          targetChildId: z.number().int().positive().optional(),
          seasonNumber: z.number().int().min(0).optional(),
        })
        .refine(refineScopeShape, { error: 'scope/target/season combination is invalid' }),
    )
    .query(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        planForceSearch({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
          mediaItemId: input.mediaItemId,
          scope: input.scope,
          targetChildId: input.targetChildId,
          seasonNumber: input.seasonNumber,
        }),
      );
    }),

  forceSearch: authedProcedure
    .input(
      z
        .object({
          mediaItemId: z.uuid(),
          /**
           * The roll-up scope (media-hierarchy actions). Omitted ⇒ legacy default
           * (radarr movie / sonarr whole-series when no child; else episode). 'season'
           * / 'show' / 'artist' add the roll-up searches above the child level.
           */
          scope: z.enum(ACTION_SCOPES).optional(),
          /** Episode id (sonarr) / album id (lidarr); for scope episode/album. */
          targetChildId: z.number().int().positive().optional(),
          /** Sonarr season number — for scope 'season'. */
          seasonNumber: z.number().int().min(0).optional(),
          /** DESIGN-055 D-07 — the digest of the `searchPlan` the person confirmed (an import or a removal needs it). */
          planDigest: z.string().min(1).max(64).optional(),
          /** DESIGN-055 D-07 rule 4 — "Import this download onto...": the episode the person chose. */
          ontoEpisodeId: z.number().int().positive().optional(),
          /** PLAN-077 P7 — the Seerr issue the guide was opened from (the domain keeps it only when open and on this title). */
          seerrIssueId: z.number().int().positive().optional(),
        })
        .refine(refineScopeShape, { error: 'scope/target/season combination is invalid' }),
    )
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () => {
        const result = await runForceSearch({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
          mediaItemId: input.mediaItemId,
          scope: input.scope,
          targetChildId: input.targetChildId,
          seasonNumber: input.seasonNumber,
          confirm:
            input.planDigest !== undefined
              ? { digest: input.planDigest, ...(input.ontoEpisodeId !== undefined ? { ontoEpisodeId: input.ontoEpisodeId } : {}) }
              : null,
          seerrIssueId: input.seerrIssueId ?? null,
        });
        return result; // {outcome, eventId, repairRequestId, fixRequestId, targetLabel, commandName}
      });
    }),

  /**
   * ADR-109 C-06 / DESIGN-055 D-06 (PLAN-077 P5) — open the Release Pick's list for one missing episode or one movie:
   * every release with the *arr's reasons in plain words, each row Grab, Override or Not allowed (Q-01 ruling), and the
   * recommended pick. A live search of every indexer, so it is a mutation: one unit of the hourly budget (the
   * `release_list_requested` event with its Release List row), free when the same person reopens the same list within 5
   * minutes. A target with a file or a download in the queue gets no list (`status`) and costs nothing.
   */
  releaseList: authedProcedure
    .input(
      z
        .object({
          mediaItemId: z.uuid(),
          scope: z.enum(ACTION_SCOPES).optional(),
          targetChildId: z.number().int().positive().optional(),
        })
        .refine(refineScopeShape, { error: 'scope/target/season combination is invalid' }),
    )
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        openReleaseList({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          mediaItemId: input.mediaItemId,
          scope: input.scope,
          targetChildId: input.targetChildId,
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
        }),
      );
    }),

  /**
   * ADR-109 C-02, C-06 / DESIGN-055 D-06 — grab the row the person chose from their own list (`listId`, the row's opaque
   * `key`; the release's guid never leaves the server). One Repair Request (`release_pick`, a budget unit) before the
   * `POST /release`. Expected refusals come back as an `outcome` with the guide's words (the list is out of date, the
   * site refused it, the episode has a file now), so the guide can offer the next step.
   */
  releaseGrab: authedProcedure
    .input(
      z.object({
        listId: z.uuid(),
        key: z.string().regex(/^[0-9a-f]{16}$/),
        /** PLAN-077 P7 — the Seerr issue the guide was opened from (the domain keeps it only when open and on this title). */
        seerrIssueId: z.number().int().positive().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        grabFromReleaseList({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          listId: input.listId,
          key: input.key,
          seerrIssueId: input.seerrIssueId ?? null,
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
        }),
      );
    }),

  /**
   * ADR-028 / DESIGN-055 D-06 — the live phase of a Repair Request that grabbed a release (the Release Pick's chip):
   * the row's own terminals, then the queue and ledger milestones for its episode or movie. The person who asked, or an
   * admin (else NOT_FOUND).
   */
  repairProgress: authedProcedure
    .input(z.object({ repairRequestId: z.uuid() }))
    .query(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        computeRepairProgress({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          repairRequestId: input.repairRequestId,
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
        }),
      );
    }),

  /**
   * PLAN-015 / ADR-028 (R-106/R-107) — the LIVE Action Progress Phase for a Fix. A read-only
   * query the client polls (`refetchInterval` while a progress surface is mounted and the phase
   * is non-terminal). Derives the phase on demand from the fix row + a live *arr queue read + the
   * sync-ingested ledger milestones (no new state). Own-fix or admin only (else NOT_FOUND — the
   * domain enforces it, no leak). Errors via mapDomainErrors (ARR_UPSTREAM_UNAVAILABLE on a queue
   * read failure; the underlying Fix is unaffected — fail-closed to a transient phase, never a
   * false terminal).
   */
  progress: authedProcedure
    .input(z.object({ fixRequestId: z.uuid() }))
    .query(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        computeFixProgress({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          fixRequestId: input.fixRequestId,
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
        }),
      );
    }),

  /**
   * PLAN-015 / ADR-028 — the LIVE Action Progress Phase for a Force Search. Force Search leaves
   * no fix_requests row, so this keys off the most recent `search_requested` ledger event for the
   * grain (reuse `refineScopeShape`). Same poll/derivation contract as `progress`; own-search or
   * admin only. Kept on the fix router (which already owns `forceSearch`) rather than a new
   * `search.*` router — one action surface, documented in DESIGN-005 D-20.
   */
  searchProgress: authedProcedure
    .input(
      z
        .object({
          mediaItemId: z.uuid(),
          scope: z.enum(ACTION_SCOPES).optional(),
          targetChildId: z.number().int().positive().optional(),
          seasonNumber: z.number().int().min(0).optional(),
        })
        .refine(refineScopeShape, { error: 'scope/target/season combination is invalid' }),
    )
    .query(async ({ ctx, input }) => {
      return mapDomainErrors(async () =>
        computeSearchProgress({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          mediaItemId: input.mediaItemId,
          scope: input.scope,
          targetChildId: input.targetChildId,
          seasonNumber: input.seasonNumber,
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
        }),
      );
    }),

  /**
   * Manual unblock — close a stuck OPEN fix to the terminal 'closed_manually' so it stops tripping
   * FixAlreadyOpenError on that target. Own-fix or admin (the domain enforces it: a non-owner sees
   * NOT_FOUND); an already-terminal fix surfaces as a CONFLICT/precondition error via mapDomainErrors.
   */
  close: authedProcedure
    .input(z.object({ fixRequestId: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () => {
        // A Fix Run that is still at work ends its request itself, so closing it asks it to stop, whatever the switches say.
        const runId = await openOnePressRunOf({ db: ctx.db, fixRequestId: input.fixRequestId });
        if (runId !== null) {
          const { ended } = await stopOnePressFix({ db: ctx.db, runId, userId: ctx.user.id, userIsAdmin: ctx.user.role.isAdmin });
          return { status: ended ? ('closed_manually' as const) : ('actioned' as const) };
        }
        return closeFixManually({
          db: ctx.db,
          fixRequestId: input.fixRequestId,
          actorId: ctx.user.id,
          actorIsAdmin: ctx.user.role.isAdmin,
        });
      });
    }),

  /** R-46 — the caller's own fix history, newest first. */
  myFixes: authedProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: fixRequests.id,
        itemTitle: mediaItems.title,
        itemArrKind: mediaItems.arrKind,
        mediaItemId: fixRequests.mediaItemId,
        targetLabel: fixRequests.targetLabel,
        reason: fixRequests.reason,
        reasonText: fixRequests.reasonText,
        status: fixRequests.status,
        pathTaken: fixRequests.pathTaken,
        actionsTaken: fixRequests.actionsTaken,
        createdAt: fixRequests.createdAt,
        updatedAt: fixRequests.updatedAt,
      })
      .from(fixRequests)
      .innerJoin(mediaItems, eq(mediaItems.id, fixRequests.mediaItemId))
      .where(eq(fixRequests.requesterId, ctx.user.id))
      .orderBy(desc(fixRequests.createdAt), desc(fixRequests.id))
      .limit(100);
    const runs = await onePressFixLabels({ db: ctx.db, fixRequestIds: rows.filter((r) => r.pathTaken === 'checked_swap').map((r) => r.id) });
    return rows.map((row) => ({
      id: row.id,
      item: { id: row.mediaItemId, title: row.itemTitle, arrKind: row.itemArrKind },
      /** ADR-130 — a one-press Fix in the dialog's words. Null for every other Fix. */
      runLabel: runs.get(row.id) ?? null,
      targetLabel: row.targetLabel,
      reason: row.reason,
      reasonText: row.reasonText,
      status: row.status,
      pathTaken: row.pathTaken,
      searchOutcome: savedEpisodeFixSearchEnd(row.actionsTaken, row.status),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    }));
  }),

  /** R-46 — the admin queue: all rows + requester + raw actionsTaken (*arr responses). */
  adminList: adminProcedure
    .input(
      z.object({
        status: z.enum(FIX_STATUSES).optional(),
        requesterId: z.uuid().optional(),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: SQL[] = [];
      if (input.status) where.push(eq(fixRequests.status, input.status));
      if (input.requesterId) where.push(eq(fixRequests.requesterId, input.requesterId));
      if (input.cursor !== undefined) {
        const [millis, id] = decodeCursor(input.cursor, ['number', 'string']);
        where.push(
          sql`(${fixRequests.createdAt}, ${fixRequests.id}) < (${new Date(Number(millis))}, ${String(id)}::uuid)`,
        );
      }
      const rows = await ctx.db
        .select({
          id: fixRequests.id,
          requesterId: users.id,
          requesterDisplayName: users.displayName,
          mediaItemId: fixRequests.mediaItemId,
          itemTitle: mediaItems.title,
          itemArrKind: mediaItems.arrKind,
          targetLabel: fixRequests.targetLabel,
          reason: fixRequests.reason,
          reasonText: fixRequests.reasonText,
          status: fixRequests.status,
          pathTaken: fixRequests.pathTaken,
          actionsTaken: fixRequests.actionsTaken,
          runId: episodeFixRuns.id,
          runState: episodeFixRuns.state,
          runReason: episodeFixRuns.outcomeReason,
          runReport: episodeFixRuns.report,
          createdAt: fixRequests.createdAt,
          updatedAt: fixRequests.updatedAt,
        })
        .from(fixRequests)
        .innerJoin(mediaItems, eq(mediaItems.id, fixRequests.mediaItemId))
        .leftJoin(episodeFixRuns, eq(episodeFixRuns.fixRequestId, fixRequests.id))
        .leftJoin(users, eq(users.id, fixRequests.requesterId))
        .where(where.length > 0 ? and(...where) : undefined)
        .orderBy(desc(fixRequests.createdAt), desc(fixRequests.id))
        .limit(input.limit + 1);

      const page = rows.slice(0, input.limit);
      const last = page[page.length - 1];
      return {
        items: page.map((row) => ({
          id: row.id,
          requester:
            row.requesterId === null
              ? null
              : { id: row.requesterId, displayName: row.requesterDisplayName },
          item: { id: row.mediaItemId, title: row.itemTitle, arrKind: row.itemArrKind },
          targetLabel: row.targetLabel,
          reason: row.reason,
          reasonText: row.reasonText,
          status: row.status,
          pathTaken: row.pathTaken,
          searchOutcome: savedEpisodeFixSearchEnd(row.actionsTaken, row.status),
          actionsTaken: row.actionsTaken,
          /** A one-press Fix's run (DESIGN-055 D-16). `report` is for staff: a viewer's run files a ticket instead. */
          run: row.runId === null ? null : { state: row.runState!, reason: row.runReason, report: row.runReport },
          createdAt: iso(row.createdAt),
          updatedAt: iso(row.updatedAt),
        })),
        nextCursor:
          rows.length > input.limit && last !== undefined
            ? encodeCursor([last.createdAt.getTime(), last.id])
            : null,
      };
    }),
});
