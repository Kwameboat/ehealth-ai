import type { WhatsAppDeps } from './deps';
import { createAdminRouter } from './adminRouter';
import { createWebhookRouter } from './webhookRouter';
import { startWhatsAppScheduler } from './scheduler';
import { getWhatsAppConfig } from './config';

let schedulerStarted = false;

export function createWhatsAppRouters(deps: WhatsAppDeps) {
  const config = getWhatsAppConfig(deps);
  // Always start the scheduler: each tick re-reads the config and does nothing while the bot
  // is disabled, so enabling WhatsApp in admin takes effect without restarting the server.
  if (!schedulerStarted) {
    schedulerStarted = true;
    startWhatsAppScheduler(deps);
  }
  if (!config.enabled) {
    console.log('[whatsapp] loaded (scheduler waiting — WhatsApp disabled in admin)');
  }
  return {
    adminRouter: createAdminRouter(deps),
    webhookRouter: createWebhookRouter(deps),
  };
}

export { getWhatsAppConfig, updateWhatsAppConfig } from './config';
export { normalizePhone } from './phone';
export { sendTextMessage } from './evolution';
