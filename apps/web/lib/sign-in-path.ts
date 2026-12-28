// DESIGN-004 D-11 — where a signed-out person is sent from a page: /login, carrying the page they asked for.
import { headers } from 'next/headers';
import { REQUEST_PATH_HEADER, returnLoginPath } from './safe-next';

export async function signInPath(): Promise<string> {
  return returnLoginPath((await headers()).get(REQUEST_PATH_HEADER));
}
