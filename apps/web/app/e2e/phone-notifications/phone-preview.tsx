'use client';

import type { MetadataRoute } from 'next';
import { useEffect, useSyncExternalStore } from 'react';
import styles from './phone-preview.module.css';

const standalone = '(display-mode: standalone)';

function watchDisplayMode(onChange: () => void) {
  const mode = window.matchMedia(standalone);
  mode.addEventListener('change', onChange);
  return () => mode.removeEventListener('change', onChange);
}

function isStandalone() {
  return (
    window.matchMedia(standalone).matches ||
    ('standalone' in navigator && navigator.standalone === true)
  );
}

// The manifest lives only as long as this fixture. A blob has no relative URL base,
// so resolve the local paths before creating it. No public asset or additional route.
function attachManifest() {
  const origin = window.location.origin;
  const manifest: MetadataRoute.Manifest = {
    name: 'haynesnetwork',
    short_name: 'haynesnetwork',
    start_url: `${origin}/trash`,
    scope: `${origin}/`,
    display: 'standalone',
    icons: [
      { src: `${origin}/icon2.png`, sizes: '192x192', type: 'image/png' },
      { src: `${origin}/icon3.png`, sizes: '512x512', type: 'image/png' },
    ],
  };
  const link = document.createElement('link');
  link.rel = 'manifest';
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(manifest)], { type: 'application/manifest+json' }),
  );
  document.head.append(link);
  return () => {
    link.remove();
    URL.revokeObjectURL(link.href);
  };
}

export function PhonePreview() {
  useEffect(attachManifest, []);
  const installed = useSyncExternalStore(watchDisplayMode, isStandalone, () => false);
  if (!installed) return null;

  return (
    <main className={styles.preview}>
      <section className="card" aria-labelledby="phone-heading">
        <div className={styles.header}>
          <svg
            className={styles.bell}
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M18 10a6 6 0 0 0-12 0c0 4-2 5-2 7h16c0-2-2-3-2-7ZM10 20a2.5 2.5 0 0 0 4 0M12 2v2" />
          </svg>
          <span className={styles.label}>Preview</span>
        </div>
        <h1 className="page-title" id="phone-heading">
          Notifications on this phone
        </h1>
        <p>
          Tap a Trash alert to open the Movies or TV tab. You can review the current list before
          making any changes.
        </p>
        <label className={styles.setting}>
          Trash alerts
          <span className="muted" aria-hidden="true">
            Off
          </span>
          <input type="checkbox" role="switch" disabled aria-describedby="phone-note" />
        </label>
        <p className="muted" id="phone-note">
          This preview can’t send alerts. Pushover stays on.
        </p>
      </section>
    </main>
  );
}
