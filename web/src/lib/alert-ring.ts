// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * What an alert does past its toast: its sound (Settings, Notifications), and a notice from the
 * system when the page is out of sight. Loaded the first time an alert fires,
 * out of the page's first load.
 */

import { alertSound } from './sounds';

export function ring(id: number, title: string, body: string, open: () => void): void {
  alertSound();
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
    try {
      const n = new Notification(title, { body, tag: `tradoor-alert-${id}` });
      n.onclick = () => {
        window.focus();
        open();
        n.close();
      };
    } catch {
      // Some browsers allow notifications only from a service worker.
    }
  }
}
