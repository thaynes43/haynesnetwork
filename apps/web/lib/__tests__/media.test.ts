import { describe, expect, it } from 'vitest';
import {
  ARR_KIND_LABELS,
  FIX_REASON_LABELS,
  fixPathText,
  fixStatusTone,
  formatBytes,
  formatRating,
  onDiskSummary,
  ratingOrNull,
} from '../media';

describe('OP1559 L3: what a Fix did, for staff', () => {
  const step = (name: string, o: Record<string, unknown> = {}) => ({ step: name, at: '2026-12-29T00:00:00Z', ok: true, ...o });
  it('says blocklist or delete only when that was done', () => {
    expect(fixPathText({ pathTaken: 'blocklist_search', actionsTaken: [step('mark_failed', { status: 200 })] })).toBe('blocklist+search');
    expect(fixPathText({ pathTaken: 'blocklist_search', actionsTaken: [step('mark_failed', { skipped: true })] })).toBe('search only');
    expect(fixPathText({ pathTaken: 'delete_search', actionsTaken: [step('delete_file', { status: 200 })] })).toBe('delete+search');
    expect(fixPathText({ pathTaken: 'delete_search', actionsTaken: [step('delete_file', { skipped: true })] })).toBe('search only');
    // A Language Replace that could not mark the download still deleted the file.
    expect(fixPathText({ pathTaken: 'delete_search', actionsTaken: [step('mark_failed', { skipped: true }), step('delete_file')] })).toBe('delete+search');
    expect(fixPathText({ pathTaken: 'bazarr_subtitle', actionsTaken: [] })).toBe('bazarr subtitles');
    expect(fixPathText({ pathTaken: 'checked_swap', actionsTaken: [] })).toBe('new copy checked, then swapped in');
  });
});

describe('ratingOrNull / formatRating (DESIGN-008 — 0 upstream = unrated, suppress badge)', () => {
  it('collapses null AND 0 to null so no ★ 0.0 / RT 0% badge renders', () => {
    expect(ratingOrNull(0)).toBeNull();
    expect(ratingOrNull(null)).toBeNull();
    expect(ratingOrNull(undefined)).toBeNull();
    expect(formatRating(0)).toBeNull();
    expect(formatRating(null)).toBeNull();
  });

  it('keeps real positive ratings (0-10 and 0-100 alike)', () => {
    expect(ratingOrNull(7.7)).toBe(7.7);
    expect(ratingOrNull(44)).toBe(44); // an RT tomatometer percentage
    expect(formatRating(8)).toBe('8.0');
    expect(formatRating(7.9)).toBe('7.9');
  });
});

describe('formatBytes', () => {
  it('renders bytes through terabytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-5)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1.5 GB');
    expect(formatBytes(42 * 1024 ** 4)).toBe('42 TB');
  });
});

describe('onDiskSummary', () => {
  it('flags monitored-with-nothing-on-disk as Wanted (T-27)', () => {
    expect(onDiskSummary({ onDiskFileCount: 0, expectedFileCount: 10, monitored: true })).toEqual({
      label: 'Wanted',
      tone: 'warn',
    });
    expect(onDiskSummary({ onDiskFileCount: 0, expectedFileCount: 1, monitored: false })).toEqual({
      label: 'Not on disk',
      tone: 'muted',
    });
  });

  it('distinguishes partial from complete', () => {
    expect(onDiskSummary({ onDiskFileCount: 4, expectedFileCount: 10, monitored: true })).toEqual({
      label: '4/10 on disk',
      tone: 'info',
    });
    expect(onDiskSummary({ onDiskFileCount: 10, expectedFileCount: 10, monitored: true })).toEqual({
      label: '10/10 on disk',
      tone: 'ok',
    });
    expect(onDiskSummary({ onDiskFileCount: 1, expectedFileCount: 1, monitored: true })).toEqual({
      label: 'On disk',
      tone: 'ok',
    });
  });
});

describe('labels and tones', () => {
  it('covers the R-45 reason taxonomy, and the reason a one-press Fix stores', () => {
    expect(Object.keys(FIX_REASON_LABELS).sort()).toEqual(
      [
        'auto',
        'missing_subtitles',
        'other',
        'wont_play_corrupt',
        'wrong_content',
        'wrong_language',
        'wrong_version_quality',
      ].sort(),
    );
  });

  it('gives terminal fix states distinct tones', () => {
    expect(fixStatusTone('completed')).toBe('ok');
    expect(fixStatusTone('failed')).toBe('danger');
    expect(fixStatusTone('search_triggered')).toBe('info');
    expect(fixStatusTone('pending')).toBe('muted');
  });

  it('never leaks *arr product names into kind labels', () => {
    expect(Object.values(ARR_KIND_LABELS)).toEqual(['TV', 'Movie', 'Music']);
  });
});
