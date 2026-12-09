"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendTextMessage = exports.normalizePhone = exports.updateWhatsAppConfig = exports.getWhatsAppConfig = void 0;
exports.createWhatsAppRouters = createWhatsAppRouters;
const adminRouter_1 = require("./adminRouter");
const webhookRouter_1 = require("./webhookRouter");
const scheduler_1 = require("./scheduler");
const config_1 = require("./config");
let schedulerStarted = false;
function createWhatsAppRouters(deps) {
    const config = (0, config_1.getWhatsAppConfig)(deps);
    // Always start the scheduler: each tick re-reads the config and does nothing while the bot
    // is disabled, so enabling WhatsApp in admin takes effect without restarting the server.
    if (!schedulerStarted) {
        schedulerStarted = true;
        (0, scheduler_1.startWhatsAppScheduler)(deps);
    }
    if (!config.enabled) {
        console.log('[whatsapp] loaded (scheduler waiting — WhatsApp disabled in admin)');
    }
    return {
        adminRouter: (0, adminRouter_1.createAdminRouter)(deps),
        webhookRouter: (0, webhookRouter_1.createWebhookRouter)(deps),
    };
}
var config_2 = require("./config");
Object.defineProperty(exports, "getWhatsAppConfig", { enumerable: true, get: function () { return config_2.getWhatsAppConfig; } });
Object.defineProperty(exports, "updateWhatsAppConfig", { enumerable: true, get: function () { return config_2.updateWhatsAppConfig; } });
var phone_1 = require("./phone");
Object.defineProperty(exports, "normalizePhone", { enumerable: true, get: function () { return phone_1.normalizePhone; } });
var evolution_1 = require("./evolution");
Object.defineProperty(exports, "sendTextMessage", { enumerable: true, get: function () { return evolution_1.sendTextMessage; } });
