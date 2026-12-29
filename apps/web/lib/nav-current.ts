// DESIGN-004 D-27: which top bar entry is the page you are on.
//
// `page` = this very page; `true` = a page inside that section (a title under Library, a ticket under Tickets). Both
// are valid aria-current values, and CSS colors either one.

/** Pages that live under a section's path but are opened from the account menu, so no entry may claim them. */
const MENU_PAGES: readonly string[] = ['/library/plex'];

const isInside = (pathname: string, parent: string) =>
  pathname === parent || pathname.startsWith(`${parent}/`);

export function navCurrent(pathname: string, href: string): 'page' | 'true' | undefined {
  if (MENU_PAGES.some((page) => isInside(pathname, page))) return undefined;
  if (pathname === href) return 'page';
  return isInside(pathname, href) ? 'true' : undefined;
}
