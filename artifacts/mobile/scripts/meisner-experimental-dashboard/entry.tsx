import React from 'react';
import { createRoot } from 'react-dom/client';
import MeisnerExperimentalDashboard from '../../components/MeisnerExperimentalDashboard';

const root = document.getElementById('root');
if (!root) throw new Error('Meisner dashboard test root was not found.');

createRoot(root).render(<MeisnerExperimentalDashboard />);

window.setTimeout(() => {
  const dashboard = document.querySelector<HTMLElement>('[data-testid="meisner-experimental-dashboard"]');
  const notification = document.querySelector<HTMLElement>('[data-testid="meisner-notifications-disabled"]');
  const result = {
    viewportWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    dashboardWidth: dashboard?.getBoundingClientRect().width ?? null,
    hasDashboard: Boolean(dashboard),
    overflowing: Array.from(dashboard?.querySelectorAll<HTMLElement>('*') ?? [])
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          testID: element.dataset.testid ?? '',
          text: element.textContent?.trim().slice(0, 55) ?? '',
          width: Math.round(rect.width),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
        };
      })
      .filter((element) => element.left < -1 || element.right > window.innerWidth + 1)
      .slice(0, 12),
    disabledNotification: Boolean(
      notification?.matches(':disabled')
      || notification?.getAttribute('aria-disabled') === 'true'
      || notification?.querySelector(':disabled'),
    ),
    sections: [
      'meisner-header',
      'meisner-next-session-prediction',
      'meisner-market-snapshot',
      'meisner-prediction-history',
      'meisner-model-performance',
      'meisner-model-statistics',
      'meisner-model-insight',
      'meisner-prediction-notifications',
    ].map((testID) => Boolean(document.querySelector(`[data-testid="${testID}"]`))),
  };
  const output = document.createElement('pre');
  output.id = 'meisner-dashboard-test-results';
  output.textContent = JSON.stringify(result);
  document.body.append(output);
}, 100);
