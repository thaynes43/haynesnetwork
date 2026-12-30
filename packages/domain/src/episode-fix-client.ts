// ADR-130 (Proposed) / DESIGN-055 D-16 decision 11 — which download client a one-press Fix may use. The tags on a show are
// the owner's routing, so the answer is always the client Sonarr would choose by itself, and a run goes on only when that
// is the one client whose jobs this app can read.
import type { ArrDownloadClient } from '@hnet/arr';
import type { SonarrClient } from '@hnet/arr/read';
import { SABNZBD_CLUSTER_URL_DEFAULT } from '@hnet/downloads';

/** Where the client is that this app reads: Sonarr's own entry for it is found by this. */
export interface FixClientAddress {
  host: string;
  port: number;
}
/** The client a grab may name, or a plain sentence for staff: why nothing may be downloaded. */
export type FixClient = { id: number; name: string } | { why: string };

export function fixClientAddress(baseUrl: string): FixClientAddress {
  const url = new URL(baseUrl);
  return { host: url.hostname, port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80) };
}
/** The address alone needs no key, so a plan can be made where the key is absent. */
export function fixClientAddressFromEnv(env: Record<string, string | undefined> = process.env): FixClientAddress {
  return fixClientAddress(env.SABNZBD_URL?.trim() || SABNZBD_CLUSTER_URL_DEFAULT);
}

/** The app's name for its client and Sonarr's can be the short and the long form of one address in the cluster. */
const host = (h: string) => h.trim().toLowerCase().replace(/\.$/, '').replace(/\.svc(\.cluster\.local)?$/, '');

/**
 * Sonarr's own choice for a Usenet release of a show with these tags (DownloadClientProvider.GetDownloadClient, 4.0.20.3012):
 * the clients that are switched on; of those the ones that share a tag with the show, or without any such the ones that have
 * no tag; then the lowest priority number. Two with the same number take turns, and one it avoids after errors is passed over
 * for the next, so there the answer is not certain. `avoids`: does Sonarr avoid any client now? Null: that could not be read.
 */
export function chooseFixClient(o: { clients: readonly ArrDownloadClient[]; tags: readonly number[]; avoids: boolean | null; address: FixClientAddress }): FixClient {
  const usenet = o.clients.filter((c) => c.enabled && c.protocol.toLowerCase() === 'usenet');
  const tagged = usenet.filter((c) => c.tags.some((t) => o.tags.includes(t)));
  const could = tagged.length > 0 ? tagged : usenet.filter((c) => c.tags.length === 0);
  if (could.length === 0) return { why: 'Sonarr has no download client for this show.' };
  const lowest = Math.min(...could.map((c) => c.priority));
  const [first, ...equal] = could.filter((c) => c.priority === lowest);
  if (equal.length > 0) return { why: `Sonarr could send this show's downloads to more than one client (${[first!, ...equal].map((c) => c.name).join(', ')}), so it is not certain which one would get this one.` };
  if (could.length > 1 && o.avoids === null) return { why: UNREAD };
  if (could.length > 1 && o.avoids) return { why: AVOIDING };
  const { implementation, port } = first!;
  const ours = implementation.toLowerCase() === 'sabnzbd' && first!.host !== null && host(first!.host) === host(o.address.host) && port === o.address.port;
  return ours ? { id: first!.id, name: first!.name } : { why: `Sonarr sends this show's downloads to "${first!.name}", and this app cannot look into that client.` };
}
const UNREAD = 'Which download client Sonarr would use could not be read.';
const AVOIDING = 'Sonarr is avoiding a download client after errors, so it is not certain which one would get this download.';
/** A refusal that is over by itself: Sonarr answers again, or stops avoiding its client. The others need a person. */
export const fixClientRefusalPasses = (client: { why: string }): boolean => client.why === UNREAD || client.why === AVOIDING;

/** What Sonarr calls the check that says it avoids a client after errors. */
const AVOIDS = 'DownloadClientStatusCheck';
export async function sonarrAvoidsAClient(sonarr: Pick<SonarrClient, 'listHealth'>): Promise<boolean | null> {
  try {
    return (await sonarr.listHealth()).some((h) => h.source === AVOIDS);
  } catch {
    return null;
  }
}

/** Read it now. `indexerId`: the indexer of the release, which can be set to a client of its own. A failed read is a refusal. */
export async function readFixClient(o: {
  sonarr: Pick<SonarrClient, 'listDownloadClients' | 'listHealth' | 'getIndexerDownloadClient'>;
  tags: readonly number[];
  indexerId?: number;
  address: FixClientAddress;
}): Promise<FixClient> {
  let clients: ArrDownloadClient[];
  let named = 0;
  try {
    clients = await o.sonarr.listDownloadClients();
    if (o.indexerId !== undefined) named = await o.sonarr.getIndexerDownloadClient(o.indexerId);
  } catch {
    return { why: UNREAD };
  }
  const choice = chooseFixClient({ clients, tags: o.tags, avoids: await sonarrAvoidsAClient(o.sonarr), address: o.address });
  return 'id' in choice && named > 0 && named !== choice.id ? { why: "The indexer of this release is set to a download client of its own, and this app does not read that one." } : choice;
}
