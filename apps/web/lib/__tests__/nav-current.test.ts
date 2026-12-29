import { describe, expect, it } from 'vitest';
import { navCurrent } from '../nav-current';

const ROW = ['/portal', '/library', '/bulletin', '/trash'];
const marked = (pathname: string) => ROW.filter((href) => navCurrent(pathname, href) !== undefined);

describe('navCurrent (DESIGN-004 D-27)', () => {
  it('marks the page itself', () => {
    for (const href of ROW) expect(navCurrent(href, href)).toBe('page');
    expect(marked('/library')).toEqual(['/library']);
  });

  it('marks the section on the pages inside it', () => {
    expect(navCurrent('/library/6f0c/details', '/library')).toBe('true');
    expect(navCurrent('/bulletin/ticket/6f0c', '/bulletin')).toBe('true');
    expect(marked('/library/books/6f0c')).toEqual(['/library']);
  });

  it('marks nothing on pages the row does not offer', () => {
    for (const p of ['/', '/metrics', '/integrations', '/admin', '/settings/trash', '/about']) {
      expect(marked(p)).toEqual([]);
    }
  });

  it('does not mark Library for My Plex, which is a menu page that happens to live under /library', () => {
    expect(marked('/library/plex')).toEqual([]);
  });

  it('never matches on a shared prefix', () => {
    expect(marked('/libraryish')).toEqual([]);
  });
});
