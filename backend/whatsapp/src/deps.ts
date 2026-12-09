import type { RequestHandler } from 'express';

export interface DbUser {
  id: string;
  phone?: string | null;
  points_balance: number;
  is_active: number;
  full_name?: string | null;
  email?: string | null;
}

export interface DeductResult {
  charged: number;
  balance: number;
  skipped?: boolean;
}

export interface WhatsAppDeps {
  /** The app's database (PostgreSQL or SQLite), see backend/db/index.js. */
  db: {
    get: (sql: string, ...args: unknown[]) => Promise<any>;
    all: (sql: string, ...args: unknown[]) => Promise<any[]>;
    run: (sql: string, ...args: unknown[]) => Promise<{ changes: number }>;
  };
  uuid: () => string;
  now: () => string;
  getSetting: (key: string, fallback?: string | null) => string | null;
  setSetting: (key: string, value: string) => Promise<unknown> | void;
  getGeminiApiKey: () => string | null;
  deductPoints: (userId: string, featureKey: string, note?: string | null) => Promise<DeductResult>;
  getUserBalance: (userId: string) => Promise<number>;
  requireAdminAuth: RequestHandler;
  PointsError: new (message: string, code?: string, status?: number) => Error & { code: string; status: number };
  ensureDbReady?: () => Promise<void>;
  findNearbyFacilities?: (opts: {
    latitude: number;
    longitude: number;
    type?: string;
    radiusMeters?: number;
    limit?: number;
  }) => Promise<{ label?: string; places?: Array<Record<string, unknown>> }>;
  initializePaystack?: (opts: {
    email: string;
    amountMinor: number;
    currency: string;
    reference: string;
    metadata?: Record<string, unknown>;
  }) => Promise<{ authorization_url?: string }>;
  getUserEmail?: (userId: string) => Promise<string | null>;
}
