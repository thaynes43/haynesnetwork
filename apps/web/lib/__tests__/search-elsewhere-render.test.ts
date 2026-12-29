// DESIGN-026 D-12: what the empty search card says for each answer.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SearchElsewhereCard } from '../../components/search-elsewhere';

const OFFERS = [
  { label: 'Request a movie or show', href: 'https://x.test/search', external: true },
];
const match = (label: string) => ({ label, count: 1, href: `/library?tab=${label}` });
const text = (over: Partial<Parameters<typeof SearchElsewhereCard>[0]>) =>
  renderToStaticMarkup(
    createElement(SearchElsewhereCard, {
      where: 'in Movies',
      query: 'dune',
      searching: false,
      answer: { verdict: 'none', matches: [], late: [] },
      offers: OFFERS,
      onlyTab: false,
      ...over,
    }),
  ).replace(/<[^>]+>/g, '|');

describe('the empty search card', () => {
  it('says that no tab has it only when all of them answered', () => {
    expect(text({})).toContain('Your other tabs don’t have it either.');
    expect(text({ onlyTab: true })).not.toContain('other tabs');
  });

  it('says that some tabs could not be checked BEFORE it suggests a request', () => {
    const t = text({ answer: { verdict: 'unsure', matches: [], late: [] } });
    expect(t).not.toContain('don’t have it either');
    expect(t).toContain('Some of your other tabs couldn’t be checked');
    expect(t.indexOf('couldn’t be checked')).toBeLessThan(t.indexOf('Request a movie or show'));
  });

  it('never speaks of other tabs to a person who has one', () => {
    for (const verdict of ['checking', 'none', 'unsure'] as const) {
      const t = text({ onlyTab: true, answer: { verdict, matches: [], late: [] } });
      expect(t).not.toMatch(/tabs?/);
    }
    const unsure = text({ onlyTab: true, answer: { verdict: 'unsure', matches: [], late: [] } });
    expect(unsure).toContain('We couldn’t check everything');
  });

  it('adds a match that turned up late below the request, and moves nothing above it', () => {
    const answer = { verdict: 'unsure' as const, matches: [], late: [] };
    const before = text({ answer });
    const after = text({ answer: { ...answer, late: [match('YouTube')] } });
    const upToOffer = before.slice(0, before.indexOf('Request a movie or show'));
    expect(after.startsWith(upToOffer)).toBe(true);
    expect(after.indexOf('YouTube (1 match)')).toBeGreaterThan(
      after.indexOf('Request a movie or show'),
    );
  });

  it('suggests nothing while tabs are still being checked', () => {
    const t = text({ answer: { verdict: 'checking', matches: [], late: [] } });
    expect(t).toContain('Checking your other tabs');
    expect(t).not.toContain('Request a movie');
  });

  it('shows matches without a request', () => {
    const t = text({ answer: { verdict: 'found', matches: [match('TV')], late: [] } });
    expect(t).toContain('TV (1 match)');
    expect(t).not.toContain('Request a movie');
  });
});
