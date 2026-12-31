// DESIGN-055 D-16 decision 8 — the Copy Check: what rejects a new copy, and what is only written down.
import { describe, expect, it } from 'vitest';
import { checkCopy, type CopyCheckInput, type FixPlanEpisode, type FixPlanFile } from '../src/index';

const TITLES = ['The First Story', 'The Second Story', 'The Third Story', 'The Fourth Story', 'The Fifth Story', 'The Sixth Story'];
const file = (id: number, size: number, runtimeSeconds: number | null, o: Partial<FixPlanFile> = {}): FixPlanFile => ({
  id,
  size,
  runtimeSeconds,
  audioStreamCount: 1,
  dynamicRange: '',
  resolution: '1920x1080',
  audioLanguages: 'eng',
  subtitles: '',
  names: [],
  identity: { fileName: null } as never,
  ...o,
});
const CURRENT = file(3, 2_000_000_000, 1300);
const OTHERS = [file(1, 1_100_000_000, 1210), file(2, 1_200_000_000, 1220), file(4, 1_400_000_000, 1240)];

function check(copy: FixPlanFile, o: Partial<CopyCheckInput> = {}) {
  const files = o.files ?? [CURRENT, ...OTHERS];
  const episodes: FixPlanEpisode[] = TITLES.map((title, i) => ({
    id: i + 1,
    seasonNumber: 1,
    episodeNumber: i + 1,
    title,
    monitored: true,
    airDateUtc: null,
    episodeFileId: files.some((f) => f.id === i + 1) ? i + 1 : null,
  }));
  const result = checkCopy({
    copy,
    downloadSize: copy.size!,
    current: CURRENT,
    files,
    episodes,
    episodeIds: [3],
    releaseTitle: 'Some.Show.S01E03.The.Third.Story.1080p-NEW',
    innerName: 'Some.Show.S01E03.mkv',
    nameDisagrees: false,
    repeat: false,
    needsLanguages: [],
    twinFileIds: [],
    ...o,
  });
  return { failed: result.failed.map((f) => f.check), notes: result.notes, same: result.sameAsCurrent };
}
const episodeIn = (seasonNumber: number, episodeNumber: number, id: number) => ({ id, seasonNumber, episodeNumber, title: `Special ${id}`, monitored: true, airDateUtc: null, episodeFileId: id });
const NEW = file(9, 3_000_000_000, 1310);
/** Two of the same size and length: chance in a show with many. */
const many = Array.from({ length: 12 }, (_, i) => file(20 + i, 900_000_000 + Math.floor(i / 2) * 1_000_000, 1100));

describe('the Copy Check', () => {
  it('passes a different whole copy', () => {
    expect(check(NEW)).toEqual({ failed: [], notes: [], same: false });
  });
  it('fails a copy that is not exactly as large as the download', () => {
    expect(check(NEW, { downloadSize: NEW.size! + 1 }).failed).toEqual(['whole']);
  });
  it('fails the current file, or another file of the show, again: same length and exactly the same size', () => {
    expect(check(file(9, 2_000_000_000, 1300))).toMatchObject({ failed: ['same_file'], same: true });
    expect(check(file(9, 1_100_000_000, 1210))).toMatchObject({ failed: ['same_file'], same: false });
    expect(check(file(9, 1_100_000_000, 1211)).failed).toEqual([]);
  });
  it('counts only the current file in a show where many files nearly match', () => {
    const files = [CURRENT, ...OTHERS, ...many];
    const other = check(file(9, 900_000_000, 1100), { files });
    expect(other.failed).toEqual([]);
    expect(other.notes[0]).toContain('Not counted');
    expect(check(file(9, 2_000_000_000, 1300), { files }).failed).toEqual(['same_file']);
  });
  it("writes down a look-alike and lets the copy through, unless the current file's own name is wrong", () => {
    const near = file(9, 2_000_002_408, 1300);
    expect(check(near)).toMatchObject({ failed: [], notes: [expect.stringContaining('2,408 bytes apart')] });
    expect(check(near, { nameDisagrees: true }).failed).toEqual(['twin', 'runtime']);
    // The Twin File of the diagnosis counts, another look-alike of the show does not.
    const twin = file(9, 1_100_002_408, 1210);
    expect(check(twin, { nameDisagrees: true, twinFileIds: [1] }).failed).toEqual(['twin', 'runtime']);
    expect(check(twin, { nameDisagrees: true }).failed).toEqual([]);
  });
  it('compares lengths only when that name is wrong or on a repeat press, and not where the season is all one length', () => {
    const asLong = file(9, 5_000_000_000, 1301);
    expect(check(asLong).failed).toEqual([]);
    // A twin alone changes nothing about that.
    expect(check(asLong, { twinFileIds: [1] }).failed).toEqual([]);
    expect(check(asLong, { repeat: true }).failed).toEqual(['runtime']);
    const network = [CURRENT, file(1, 1, 1300), file(2, 2, 1301), file(4, 3, 1299)];
    expect(check(asLong, { repeat: true, files: network })).toMatchObject({ failed: [], notes: [expect.stringContaining('3 other files')] });
  });
  it('fails a broken copy', () => {
    expect(check({ ...NEW, runtimeSeconds: null }).failed).toEqual(['media']);
    expect(check({ ...NEW, audioStreamCount: 0 }).failed).toEqual(['media']);
    expect(check({ ...NEW, resolution: '0x0' }).failed).toEqual(['media']);
    expect(check({ ...NEW, runtimeSeconds: 60 }).failed).toEqual(['media']);
  });
  it('does not judge the length of a special, or anything by the length of specials', () => {
    const special = [episodeIn(0, 1, 1), episodeIn(0, 2, 2), episodeIn(0, 3, 3), episodeIn(0, 4, 4)];
    const files = [CURRENT, ...OTHERS];
    expect(check({ ...NEW, runtimeSeconds: 60 }, { episodes: special, files }).failed).toEqual([]);
    expect(check({ ...NEW, runtimeSeconds: 60 }, { episodes: special.map((e) => (e.id === 3 ? { ...e, seasonNumber: 1 } : e)), files }).failed).toEqual([]);
  });
  it('fails a copy whose tracks are all labelled and none with a language that is needed', () => {
    expect(check({ ...NEW, audioLanguages: 'fre' }, { needsLanguages: ['eng'] }).failed).toEqual(['language']);
    expect(check({ ...NEW, audioLanguages: 'fre/eng' }, { needsLanguages: ['eng'] }).failed).toEqual([]);
    expect(check({ ...NEW, audioLanguages: 'fre' }, { needsLanguages: ['eng', 'fre'] }).failed).toEqual([]);
    for (const audioLanguages of ['fre/und', 'und', null, '', "'默认'", "fre/'默认'"]) {
      expect(check({ ...NEW, audioLanguages }, { needsLanguages: ['eng'] })).toMatchObject({ failed: [], notes: [expect.stringContaining('could not be told')] });
    }
  });
  it('fails a name that says another episode, by title or by the number inside the download', () => {
    expect(check(NEW, { innerName: 'Some.Show.S01E03.The.Fifth.Story.1080p.mkv' }).failed).toEqual(['name']);
    expect(check(NEW, { innerName: 'Some.Show.S01E05.1080p.mkv' }).failed).toEqual(['name']);
    expect(check(NEW, { innerName: 'a1b2c3d4.mkv' }).failed).toEqual([]);
  });
});
