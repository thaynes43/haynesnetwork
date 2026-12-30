// DESIGN-055 D-16 decision 14 (OpenProject #1562) — the Keep Mark (T-358): while a Fix Run may have a download of its own, the
// quality of the file it replaces reads as the best one of its show's profile, so that Sonarr refuses every automatic import
// onto that episode. Here is what the mark is and how it is told apart; `SonarrWriteClient.setEpisodeFileQuality` writes it.
import type { SonarrQualityLadder } from './schemas/sonarr';
import type { ManualImportQuality } from './schemas/manual-import';

/** No release has this revision: Sonarr counts a PROPER as version 2 and a REAL as real 1. */
const REVISION = { version: 99, real: 99, isRepack: false } as const;

/** As much of a quality as a comparison needs. The file lists and the full record both have it. */
export interface FileQualityLike {
  quality?: { id?: number | null; [other: string]: unknown } | null;
  revision?: { version?: number | null; real?: number | null; [other: string]: unknown } | null;
}

/** Is it a mark, of whichever run and profile? */
export function isKeepMark(q: FileQualityLike | null | undefined): boolean {
  return q?.revision?.version === REVISION.version && q.revision.real === REVISION.real;
}

/** The mark for a show with this profile. Null: its best entry is a group, whose members Sonarr compares as equal, or it has none. */
export function keepMarkFor(ladder: SonarrQualityLadder): ManualImportQuality | null {
  return ladder.best && { quality: ladder.best, revision: { ...REVISION } };
}

export function sameFileQuality(a: FileQualityLike | null | undefined, b: FileQualityLike | null | undefined): boolean {
  const id = a?.quality?.id;
  return id != null && id === b?.quality?.id && (a!.revision?.version ?? 1) === (b.revision?.version ?? 1) && (a!.revision?.real ?? 0) === (b.revision?.real ?? 0);
}
