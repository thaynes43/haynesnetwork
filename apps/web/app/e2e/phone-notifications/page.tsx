// DESIGN-057 D-03. Keep the entire preview behind the same guard as the other ADR-103 fixtures.
import { notFound } from 'next/navigation';
import { e2eHarnessActive } from '@hnet/domain/e2e-harness';
import { PhonePreview } from './phone-preview';

export const metadata = { title: 'Phone notification preview', robots: { index: false } };

export default function PhoneNotificationsPage() {
  if (process.env.NODE_ENV === 'production' && !e2eHarnessActive()) notFound();
  return <PhonePreview />;
}
