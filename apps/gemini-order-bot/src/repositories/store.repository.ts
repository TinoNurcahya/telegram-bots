import { neon } from '@neondatabase/serverless';
import type {
  AdminSessionMode,
  AdminSessionRecord,
  CreateOrderInput,
  CreateProductInput,
  FormFieldKey,
  OrderRecord,
  OrderStatus,
  ProductRecord,
  SalesSummary,
  StoreSettings,
  UpdateProductInput,
  UserSessionMode,
  UserSessionRecord,
} from '../types/index.js';
import { DEFAULT_SEED_PRODUCTS } from './seed.js';

export const DEFAULT_MAINTENANCE_MESSAGE =
  '⚠️ <b>Bot Sedang Maintenance</b>\n\nMohon maaf, layanan order sedang dihentikan sementara oleh admin untuk pemeliharaan.\nSilakan coba kembali beberapa saat lagi ya!';

export const DEFAULT_CLOSED_MESSAGE =
  '🌙 <b>Toko Sedang Tutup Sementara</b>\n\nSaat ini admin sedang istirahat sehingga pesanan baru ditutup sementara.\nSilakan kembali lagi nanti ya!';

export interface IStoreRepository {
  initSchema(): Promise<void>;

  // Store Settings & Emergency Stop
  getSettings(): Promise<StoreSettings>;
  updateSettings(patch: Partial<Omit<StoreSettings, 'updatedAt'>>): Promise<StoreSettings>;

  // Products
  listProducts(onlyActive?: boolean): Promise<ProductRecord[]>;
  getProductById(id: number): Promise<ProductRecord | null>;
  createProduct(input: CreateProductInput): Promise<ProductRecord>;
  updateProduct(id: number, patch: UpdateProductInput): Promise<ProductRecord | null>;
  deleteProduct(id: number): Promise<boolean>;

  // Orders (Metadata only - ZERO credentials)
  createOrder(input: CreateOrderInput): Promise<OrderRecord>;
  getOrderById(orderId: string): Promise<OrderRecord | null>;
  getOrderByPaymentRef(paymentRef: string): Promise<OrderRecord | null>;
  listOrdersByUser(userId: number, limit?: number): Promise<OrderRecord[]>;
  listActiveOrders(limit?: number): Promise<OrderRecord[]>;
  listRecentOrders(limit?: number): Promise<OrderRecord[]>;
  /**
   * Atomically transitions a PENDING_PAYMENT order to PAID_AWAITING_DATA (or SUBMITTED).
   * Returns { transitioned: true, order } only once — guarantees webhook idempotency.
   */
  markOrderPaidIfPending(
    orderId: string,
    nextStatus: 'PAID_AWAITING_DATA' | 'SUBMITTED'
  ): Promise<{ transitioned: boolean; order: OrderRecord | null }>;
  /**
   * Used in static_qris mode when a buyer uploads payment proof.
   * Transitions PENDING_PAYMENT -> PAID_AWAITING_DATA or PENDING_VERIFICATION WITHOUT setting paidAt
   * so unverified orders NEVER inflate sales revenue until Admin confirms (PROCESSING / COMPLETED).
   */
  markOrderProofSubmittedIfPending(
    orderId: string,
    proofFileId: string,
    nextStatus: 'PAID_AWAITING_DATA' | 'PENDING_VERIFICATION'
  ): Promise<{ transitioned: boolean; order: OrderRecord | null }>;
  /**
   * Atomically claims an order awaiting user data (PAID_AWAITING_DATA or AWAITING_RESUBMIT)
   * when user confirms submission. Prevents duplicate admin cards on rapid double-taps in Vercel Serverless.
   */
  claimOrderSubmissionIfAwaiting(
    orderId: string,
    nextStatus: 'PENDING_VERIFICATION' | 'SUBMITTED' | 'PROCESSING'
  ): Promise<{ claimed: boolean; order: OrderRecord | null }>;
  updateOrderStatus(orderId: string, status: OrderStatus): Promise<OrderRecord | null>;
  setOrderAdminMessageId(orderId: string, messageId: number): Promise<void>;
  setOrderAccountEmail(orderId: string, email: string): Promise<void>;
  getActivePendingAmounts(): Promise<number[]>;
  countUserUnverifiedOrders(userId: number): Promise<number>;
  getSalesSummary(): Promise<SalesSummary>;

  // Anti-spam Blocked Users
  isUserBlocked(telegramId: number): Promise<boolean>;
  blockUser(telegramId: number, reason?: string): Promise<void>;
  unblockUser(telegramId: number): Promise<void>;

  // Short-lived Encrypted User Form Sessions (Zero-Retention)
  getUserSession(telegramId: number): Promise<UserSessionRecord | null>;
  saveUserSession(session: Omit<UserSessionRecord, 'updatedAt'>): Promise<UserSessionRecord>;
  deleteUserSession(telegramId: number): Promise<void>;

  // Admin Multi-step Sessions
  getAdminSession(adminId: number): Promise<AdminSessionRecord | null>;
  saveAdminSession(session: Omit<AdminSessionRecord, 'updatedAt'>): Promise<AdminSessionRecord>;
  deleteAdminSession(adminId: number): Promise<void>;
}

const PAID_STATUSES: OrderStatus[] = [
  'PAID_AWAITING_DATA',
  'SUBMITTED',
  'PROCESSING',
  'AWAITING_RESUBMIT',
  'COMPLETED',
];

const ACTIVE_ORDER_STATUSES: OrderStatus[] = [
  'PAID_AWAITING_DATA',
  'PENDING_VERIFICATION',
  'SUBMITTED',
  'PROCESSING',
  'AWAITING_RESUBMIT',
];

function getWibDateParts(isoString: string): { dayKey: string; monthKey: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(isoString));

  const year = parts.find((p) => p.type === 'year')?.value || '1970';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return { dayKey: `${year}-${month}-${day}`, monthKey: `${year}-${month}` };
}

/**
 * In-Memory Repository for Vitest unit testing and zero-config local development.
 */
export class MemoryStoreRepository implements IStoreRepository {
  private settings: StoreSettings = {
    emergencyStop: false,
    maintenanceMessage: DEFAULT_MAINTENANCE_MESSAGE,
    storeOpen: true,
    closedMessage: DEFAULT_CLOSED_MESSAGE,
    updatedAt: new Date().toISOString(),
  };

  private products = new Map<number, ProductRecord>();
  private nextProductId = 1;
  private orders = new Map<string, OrderRecord>();
  private userSessions = new Map<number, UserSessionRecord>();
  private adminSessions = new Map<number, AdminSessionRecord>();
  private blockedUsers = new Map<number, string>();
  private initialized = false;

  public async initSchema(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    if (this.products.size === 0) {
      for (const item of DEFAULT_SEED_PRODUCTS) {
        await this.createProduct(item);
      }
    }
  }

  public async getSettings(): Promise<StoreSettings> {
    await this.initSchema();
    return { ...this.settings };
  }

  public async updateSettings(patch: Partial<Omit<StoreSettings, 'updatedAt'>>): Promise<StoreSettings> {
    await this.initSchema();
    this.settings = {
      ...this.settings,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    return { ...this.settings };
  }

  public async listProducts(onlyActive = false): Promise<ProductRecord[]> {
    await this.initSchema();
    const list = Array.from(this.products.values()).sort((a, b) => a.id - b.id);
    return onlyActive ? list.filter((p) => p.isActive) : list;
  }

  public async getProductById(id: number): Promise<ProductRecord | null> {
    await this.initSchema();
    const found = this.products.get(id);
    return found ? { ...found, requiredFields: [...found.requiredFields] } : null;
  }

  public async createProduct(input: CreateProductInput): Promise<ProductRecord> {
    const now = new Date().toISOString();
    const record: ProductRecord = {
      id: this.nextProductId++,
      slug: input.slug,
      name: input.name,
      description: input.description,
      price: Math.round(input.price),
      isActive: input.isActive ?? true,
      inStock: input.inStock ?? true,
      requiredFields: [...input.requiredFields],
      createdAt: now,
      updatedAt: now,
    };
    this.products.set(record.id, record);
    return { ...record, requiredFields: [...record.requiredFields] };
  }

  public async updateProduct(id: number, patch: UpdateProductInput): Promise<ProductRecord | null> {
    await this.initSchema();
    const existing = this.products.get(id);
    if (!existing) return null;
    const updated: ProductRecord = {
      ...existing,
      ...patch,
      price: patch.price !== undefined ? Math.round(patch.price) : existing.price,
      requiredFields: patch.requiredFields ? [...patch.requiredFields] : existing.requiredFields,
      updatedAt: new Date().toISOString(),
    };
    this.products.set(id, updated);
    return { ...updated, requiredFields: [...updated.requiredFields] };
  }

  public async deleteProduct(id: number): Promise<boolean> {
    await this.initSchema();
    return this.products.delete(id);
  }

  public async createOrder(input: CreateOrderInput): Promise<OrderRecord> {
    await this.initSchema();
    const now = new Date().toISOString();
    const record: OrderRecord = {
      ...input,
      status: 'PENDING_PAYMENT',
      paidAt: null,
      proofFileId: null,
      accountEmail: null,
      adminMessageId: null,
      createdAt: now,
      updatedAt: now,
    };
    this.orders.set(record.orderId, record);
    return { ...record };
  }

  public async getOrderById(orderId: string): Promise<OrderRecord | null> {
    await this.initSchema();
    const found = this.orders.get(orderId);
    return found ? { ...found } : null;
  }

  public async getOrderByPaymentRef(paymentRef: string): Promise<OrderRecord | null> {
    await this.initSchema();
    for (const order of this.orders.values()) {
      if (order.paymentRef === paymentRef) return { ...order };
    }
    return null;
  }

  public async listOrdersByUser(userId: number, limit = 10): Promise<OrderRecord[]> {
    await this.initSchema();
    return Array.from(this.orders.values())
      .filter((o) => o.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((o) => ({ ...o }));
  }

  public async listActiveOrders(limit = 20): Promise<OrderRecord[]> {
    await this.initSchema();
    return Array.from(this.orders.values())
      .filter((o) => ACTIVE_ORDER_STATUSES.includes(o.status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((o) => ({ ...o }));
  }

  public async listRecentOrders(limit = 20): Promise<OrderRecord[]> {
    await this.initSchema();
    return Array.from(this.orders.values())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((o) => ({ ...o }));
  }

  public async markOrderPaidIfPending(
    orderId: string,
    nextStatus: 'PAID_AWAITING_DATA' | 'SUBMITTED'
  ): Promise<{ transitioned: boolean; order: OrderRecord | null }> {
    await this.initSchema();
    const existing = this.orders.get(orderId);
    if (!existing) return { transitioned: false, order: null };
    if (existing.status !== 'PENDING_PAYMENT') {
      return { transitioned: false, order: { ...existing } };
    }
    const now = new Date().toISOString();
    existing.status = nextStatus;
    existing.paidAt = now;
    existing.updatedAt = now;
    this.orders.set(orderId, existing);
    return { transitioned: true, order: { ...existing } };
  }

  public async markOrderProofSubmittedIfPending(
    orderId: string,
    proofFileId: string,
    nextStatus: 'PAID_AWAITING_DATA' | 'PENDING_VERIFICATION'
  ): Promise<{ transitioned: boolean; order: OrderRecord | null }> {
    await this.initSchema();
    const existing = this.orders.get(orderId);
    if (!existing) return { transitioned: false, order: null };
    if (existing.status !== 'PENDING_PAYMENT') {
      return { transitioned: false, order: { ...existing } };
    }
    existing.status = nextStatus;
    existing.proofFileId = proofFileId;
    existing.updatedAt = new Date().toISOString();
    this.orders.set(orderId, existing);
    return { transitioned: true, order: { ...existing } };
  }

  public async claimOrderSubmissionIfAwaiting(
    orderId: string,
    nextStatus: 'PENDING_VERIFICATION' | 'SUBMITTED' | 'PROCESSING'
  ): Promise<{ claimed: boolean; order: OrderRecord | null }> {
    await this.initSchema();
    const existing = this.orders.get(orderId);
    if (!existing) return { claimed: false, order: null };
    if (existing.status !== 'PAID_AWAITING_DATA' && existing.status !== 'AWAITING_RESUBMIT') {
      return { claimed: false, order: { ...existing } };
    }
    const now = new Date().toISOString();
    existing.status = nextStatus;
    if (nextStatus === 'PROCESSING' && !existing.paidAt) {
      existing.paidAt = now;
    }
    existing.updatedAt = now;
    this.orders.set(orderId, existing);
    return { claimed: true, order: { ...existing } };
  }

  public async updateOrderStatus(orderId: string, status: OrderStatus): Promise<OrderRecord | null> {
    await this.initSchema();
    const existing = this.orders.get(orderId);
    if (!existing) return null;
    const now = new Date().toISOString();
    existing.status = status;
    // When admin verifies a static_qris order by marking PROCESSING or COMPLETED, record paidAt
    if ((status === 'PROCESSING' || status === 'COMPLETED') && !existing.paidAt) {
      existing.paidAt = now;
    }
    existing.updatedAt = now;
    this.orders.set(orderId, existing);
    return { ...existing };
  }

  public async setOrderAdminMessageId(orderId: string, messageId: number): Promise<void> {
    await this.initSchema();
    const existing = this.orders.get(orderId);
    if (existing) {
      existing.adminMessageId = messageId;
      existing.updatedAt = new Date().toISOString();
    }
  }

  public async setOrderAccountEmail(orderId: string, email: string): Promise<void> {
    await this.initSchema();
    const existing = this.orders.get(orderId);
    if (existing) {
      existing.accountEmail = email;
      existing.updatedAt = new Date().toISOString();
    }
  }

  public async getActivePendingAmounts(): Promise<number[]> {
    await this.initSchema();
    const now = Date.now();
    const amounts: number[] = [];
    for (const order of this.orders.values()) {
      const isUnexpiredPending =
        order.status === 'PENDING_PAYMENT' && new Date(order.paymentExpiresAt).getTime() > now;
      if (isUnexpiredPending || order.status === 'PENDING_VERIFICATION' || order.status === 'PAID_AWAITING_DATA') {
        amounts.push(order.amount);
      }
    }
    return amounts;
  }

  public async countUserUnverifiedOrders(userId: number): Promise<number> {
    await this.initSchema();
    const now = Date.now();
    let count = 0;
    for (const order of this.orders.values()) {
      if (order.userId !== userId) continue;
      if (order.status === 'PENDING_VERIFICATION') {
        count += 1;
      } else if (order.status === 'PENDING_PAYMENT' && new Date(order.paymentExpiresAt).getTime() > now) {
        count += 1;
      } else if (order.status === 'PAID_AWAITING_DATA' && !order.paidAt) {
        count += 1;
      }
    }
    return count;
  }

  public async isUserBlocked(telegramId: number): Promise<boolean> {
    return this.blockedUsers.has(telegramId);
  }

  public async blockUser(telegramId: number, reason = ''): Promise<void> {
    this.blockedUsers.set(telegramId, reason);
  }

  public async unblockUser(telegramId: number): Promise<void> {
    this.blockedUsers.delete(telegramId);
  }

  public async getSalesSummary(): Promise<SalesSummary> {
    await this.initSchema();
    const nowParts = getWibDateParts(new Date().toISOString());
    const summary: SalesSummary = {
      todayCount: 0,
      todayRevenue: 0,
      monthCount: 0,
      monthRevenue: 0,
      totalPaidCount: 0,
      totalRevenue: 0,
      activeOrdersCount: 0,
    };

    for (const order of this.orders.values()) {
      if (ACTIVE_ORDER_STATUSES.includes(order.status)) {
        summary.activeOrdersCount += 1;
      }
      if (PAID_STATUSES.includes(order.status) && order.paidAt) {
        summary.totalPaidCount += 1;
        summary.totalRevenue += order.amount;
        const paidParts = getWibDateParts(order.paidAt);
        if (paidParts.monthKey === nowParts.monthKey) {
          summary.monthCount += 1;
          summary.monthRevenue += order.amount;
        }
        if (paidParts.dayKey === nowParts.dayKey) {
          summary.todayCount += 1;
          summary.todayRevenue += order.amount;
        }
      }
    }

    return summary;
  }

  public async getUserSession(telegramId: number): Promise<UserSessionRecord | null> {
    const found = this.userSessions.get(telegramId);
    if (!found) return null;
    if (new Date(found.expiresAt).getTime() <= Date.now()) {
      this.userSessions.delete(telegramId);
      return null;
    }
    return { ...found, fields: [...found.fields] };
  }

  public async saveUserSession(session: Omit<UserSessionRecord, 'updatedAt'>): Promise<UserSessionRecord> {
    const saved: UserSessionRecord = {
      ...session,
      fields: [...session.fields],
      updatedAt: new Date().toISOString(),
    };
    this.userSessions.set(session.telegramId, saved);
    return { ...saved, fields: [...saved.fields] };
  }

  public async deleteUserSession(telegramId: number): Promise<void> {
    this.userSessions.delete(telegramId);
  }

  public async getAdminSession(adminId: number): Promise<AdminSessionRecord | null> {
    const found = this.adminSessions.get(adminId);
    if (!found) return null;
    if (new Date(found.expiresAt).getTime() <= Date.now()) {
      this.adminSessions.delete(adminId);
      return null;
    }
    return { ...found, payload: { ...found.payload } };
  }

  public async saveAdminSession(session: Omit<AdminSessionRecord, 'updatedAt'>): Promise<AdminSessionRecord> {
    const saved: AdminSessionRecord = {
      ...session,
      payload: { ...session.payload },
      updatedAt: new Date().toISOString(),
    };
    this.adminSessions.set(session.adminId, saved);
    return { ...saved, payload: { ...saved.payload } };
  }

  public async deleteAdminSession(adminId: number): Promise<void> {
    this.adminSessions.delete(adminId);
  }
}

/**
 * Production Neon PostgreSQL Serverless Repository.
 * Uses @neondatabase/serverless HTTP driver for instant cold starts on Vercel.
 */
export class PostgresStoreRepository implements IStoreRepository {
  private sql: ReturnType<typeof neon>;
  private schemaInitPromise: Promise<void> | null = null;

  constructor(databaseUrl: string) {
    this.sql = neon(databaseUrl);
  }

  public async initSchema(): Promise<void> {
    if (!this.schemaInitPromise) {
      this.schemaInitPromise = this.ensureSchema().catch((err) => {
        this.schemaInitPromise = null;
        throw err;
      });
    }
    return this.schemaInitPromise;
  }

  private async ensureSchema(): Promise<void> {
    await this.sql`
      CREATE TABLE IF NOT EXISTS store_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        emergency_stop BOOLEAN NOT NULL DEFAULT FALSE,
        maintenance_message TEXT NOT NULL,
        store_open BOOLEAN NOT NULL DEFAULT TRUE,
        closed_message TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await this.sql`
      INSERT INTO store_settings (id, emergency_stop, maintenance_message, store_open, closed_message)
      VALUES (1, FALSE, ${DEFAULT_MAINTENANCE_MESSAGE}, TRUE, ${DEFAULT_CLOSED_MESSAGE})
      ON CONFLICT (id) DO NOTHING
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS products (
        id SERIAL PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        price INTEGER NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        in_stock BOOLEAN NOT NULL DEFAULT TRUE,
        required_fields JSONB NOT NULL DEFAULT '["email","password","2fa"]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS orders (
        order_id TEXT PRIMARY KEY,
        user_id BIGINT NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        first_name TEXT NOT NULL DEFAULT 'User',
        product_id INTEGER NOT NULL,
        product_name TEXT NOT NULL,
        amount INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
        payment_provider TEXT NOT NULL DEFAULT 'mock',
        payment_ref TEXT NOT NULL DEFAULT '',
        qr_string TEXT NOT NULL DEFAULT '',
        qr_url TEXT NOT NULL DEFAULT '',
        payment_expires_at TIMESTAMPTZ NOT NULL,
        paid_at TIMESTAMPTZ,
        proof_file_id TEXT,
        account_email TEXT,
        admin_message_id BIGINT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await this.sql`
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS proof_file_id TEXT
    `;

    await this.sql`
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS account_email TEXT
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS blocked_users (
        telegram_id BIGINT PRIMARY KEY,
        reason TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await this.sql`
      CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders (user_id, created_at DESC)
    `;
    await this.sql`
      CREATE INDEX IF NOT EXISTS idx_orders_status ON orders (status, created_at DESC)
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS user_sessions (
        telegram_id BIGINT PRIMARY KEY,
        mode TEXT NOT NULL,
        order_id TEXT NOT NULL,
        fields JSONB NOT NULL,
        step_index INTEGER NOT NULL DEFAULT 0,
        encrypted_payload TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS admin_sessions (
        admin_id BIGINT PRIMARY KEY,
        mode TEXT NOT NULL,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        expires_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    const existingProducts = (await this.sql`SELECT COUNT(*)::int AS cnt FROM products`) as Array<{ cnt: number }>;
    if ((existingProducts[0]?.cnt ?? 0) === 0) {
      for (const item of DEFAULT_SEED_PRODUCTS) {
        await this.sql`
          INSERT INTO products (slug, name, description, price, is_active, in_stock, required_fields)
          VALUES (
            ${item.slug},
            ${item.name},
            ${item.description},
            ${Math.round(item.price)},
            ${item.isActive ?? true},
            ${item.inStock ?? true},
            ${JSON.stringify(item.requiredFields)}::jsonb
          )
          ON CONFLICT (slug) DO NOTHING
        `;
      }
    }
  }

  private mapProduct(row: Record<string, unknown>): ProductRecord {
    const rawFields = row.required_fields;
    const fields: FormFieldKey[] = Array.isArray(rawFields)
      ? (rawFields as FormFieldKey[])
      : typeof rawFields === 'string'
        ? (JSON.parse(rawFields) as FormFieldKey[])
        : [];
    return {
      id: Number(row.id),
      slug: String(row.slug),
      name: String(row.name),
      description: String(row.description || ''),
      price: Number(row.price),
      isActive: Boolean(row.is_active),
      inStock: Boolean(row.in_stock),
      requiredFields: fields,
      createdAt: new Date(String(row.created_at)).toISOString(),
      updatedAt: new Date(String(row.updated_at)).toISOString(),
    };
  }

  private mapOrder(row: Record<string, unknown>): OrderRecord {
    return {
      orderId: String(row.order_id),
      userId: Number(row.user_id),
      username: String(row.username || ''),
      firstName: String(row.first_name || 'User'),
      productId: Number(row.product_id),
      productName: String(row.product_name),
      amount: Number(row.amount),
      status: String(row.status) as OrderStatus,
      paymentProvider: String(row.payment_provider || 'mock'),
      paymentRef: String(row.payment_ref || ''),
      qrString: String(row.qr_string || ''),
      qrUrl: String(row.qr_url || ''),
      paymentExpiresAt: new Date(String(row.payment_expires_at)).toISOString(),
      paidAt: row.paid_at ? new Date(String(row.paid_at)).toISOString() : null,
      proofFileId: row.proof_file_id ? String(row.proof_file_id) : null,
      accountEmail: row.account_email ? String(row.account_email) : null,
      adminMessageId: row.admin_message_id !== null && row.admin_message_id !== undefined ? Number(row.admin_message_id) : null,
      createdAt: new Date(String(row.created_at)).toISOString(),
      updatedAt: new Date(String(row.updated_at)).toISOString(),
    };
  }

  public async getSettings(): Promise<StoreSettings> {
    await this.initSchema();
    const rows = (await this.sql`SELECT * FROM store_settings WHERE id = 1`) as Record<string, unknown>[];
    const row = rows[0];
    if (!row) {
      return {
        emergencyStop: false,
        maintenanceMessage: DEFAULT_MAINTENANCE_MESSAGE,
        storeOpen: true,
        closedMessage: DEFAULT_CLOSED_MESSAGE,
        updatedAt: new Date().toISOString(),
      };
    }
    return {
      emergencyStop: Boolean(row.emergency_stop),
      maintenanceMessage: String(row.maintenance_message),
      storeOpen: Boolean(row.store_open),
      closedMessage: String(row.closed_message),
      updatedAt: new Date(String(row.updated_at)).toISOString(),
    };
  }

  public async updateSettings(patch: Partial<Omit<StoreSettings, 'updatedAt'>>): Promise<StoreSettings> {
    await this.initSchema();
    const current = await this.getSettings();
    const next: StoreSettings = {
      emergencyStop: patch.emergencyStop ?? current.emergencyStop,
      maintenanceMessage: patch.maintenanceMessage ?? current.maintenanceMessage,
      storeOpen: patch.storeOpen ?? current.storeOpen,
      closedMessage: patch.closedMessage ?? current.closedMessage,
      updatedAt: new Date().toISOString(),
    };

    const rows = (await this.sql`
      UPDATE store_settings
      SET emergency_stop = ${next.emergencyStop},
          maintenance_message = ${next.maintenanceMessage},
          store_open = ${next.storeOpen},
          closed_message = ${next.closedMessage},
          updated_at = NOW()
      WHERE id = 1
      RETURNING *
    `) as Record<string, unknown>[];

    const row = rows[0];
    return {
      emergencyStop: Boolean(row.emergency_stop),
      maintenanceMessage: String(row.maintenance_message),
      storeOpen: Boolean(row.store_open),
      closedMessage: String(row.closed_message),
      updatedAt: new Date(String(row.updated_at)).toISOString(),
    };
  }

  public async listProducts(onlyActive = false): Promise<ProductRecord[]> {
    await this.initSchema();
    const rows = onlyActive
      ? ((await this.sql`SELECT * FROM products WHERE is_active = TRUE ORDER BY id ASC`) as Record<string, unknown>[])
      : ((await this.sql`SELECT * FROM products ORDER BY id ASC`) as Record<string, unknown>[]);
    return rows.map((r) => this.mapProduct(r));
  }

  public async getProductById(id: number): Promise<ProductRecord | null> {
    await this.initSchema();
    const rows = (await this.sql`SELECT * FROM products WHERE id = ${id}`) as Record<string, unknown>[];
    return rows[0] ? this.mapProduct(rows[0]) : null;
  }

  public async createProduct(input: CreateProductInput): Promise<ProductRecord> {
    await this.initSchema();
    const rows = (await this.sql`
      INSERT INTO products (slug, name, description, price, is_active, in_stock, required_fields)
      VALUES (
        ${input.slug},
        ${input.name},
        ${input.description},
        ${Math.round(input.price)},
        ${input.isActive ?? true},
        ${input.inStock ?? true},
        ${JSON.stringify(input.requiredFields)}::jsonb
      )
      RETURNING *
    `) as Record<string, unknown>[];
    return this.mapProduct(rows[0]);
  }

  public async updateProduct(id: number, patch: UpdateProductInput): Promise<ProductRecord | null> {
    await this.initSchema();
    const existing = await this.getProductById(id);
    if (!existing) return null;

    const rows = (await this.sql`
      UPDATE products
      SET name = ${patch.name ?? existing.name},
          description = ${patch.description ?? existing.description},
          price = ${patch.price !== undefined ? Math.round(patch.price) : existing.price},
          is_active = ${patch.isActive ?? existing.isActive},
          in_stock = ${patch.inStock ?? existing.inStock},
          required_fields = ${JSON.stringify(patch.requiredFields ?? existing.requiredFields)}::jsonb,
          updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `) as Record<string, unknown>[];

    return rows[0] ? this.mapProduct(rows[0]) : null;
  }

  public async deleteProduct(id: number): Promise<boolean> {
    await this.initSchema();
    const rows = (await this.sql`DELETE FROM products WHERE id = ${id} RETURNING id`) as Record<string, unknown>[];
    return rows.length > 0;
  }

  public async createOrder(input: CreateOrderInput): Promise<OrderRecord> {
    await this.initSchema();
    const rows = (await this.sql`
      INSERT INTO orders (
        order_id, user_id, username, first_name, product_id, product_name,
        amount, status, payment_provider, payment_ref, qr_string, qr_url, payment_expires_at
      )
      VALUES (
        ${input.orderId},
        ${input.userId},
        ${input.username},
        ${input.firstName},
        ${input.productId},
        ${input.productName},
        ${Math.round(input.amount)},
        'PENDING_PAYMENT',
        ${input.paymentProvider},
        ${input.paymentRef},
        ${input.qrString},
        ${input.qrUrl},
        ${input.paymentExpiresAt}::timestamptz
      )
      RETURNING *
    `) as Record<string, unknown>[];
    return this.mapOrder(rows[0]);
  }

  public async getOrderById(orderId: string): Promise<OrderRecord | null> {
    await this.initSchema();
    const rows = (await this.sql`SELECT * FROM orders WHERE order_id = ${orderId}`) as Record<string, unknown>[];
    return rows[0] ? this.mapOrder(rows[0]) : null;
  }

  public async getOrderByPaymentRef(paymentRef: string): Promise<OrderRecord | null> {
    await this.initSchema();
    const rows = (await this.sql`SELECT * FROM orders WHERE payment_ref = ${paymentRef} LIMIT 1`) as Record<string, unknown>[];
    return rows[0] ? this.mapOrder(rows[0]) : null;
  }

  public async listOrdersByUser(userId: number, limit = 10): Promise<OrderRecord[]> {
    await this.initSchema();
    const rows = (await this.sql`
      SELECT * FROM orders WHERE user_id = ${userId}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `) as Record<string, unknown>[];
    return rows.map((r) => this.mapOrder(r));
  }

  public async listActiveOrders(limit = 20): Promise<OrderRecord[]> {
    await this.initSchema();
    const rows = (await this.sql`
      SELECT * FROM orders
      WHERE status IN ('PAID_AWAITING_DATA', 'PENDING_VERIFICATION', 'SUBMITTED', 'PROCESSING', 'AWAITING_RESUBMIT')
      ORDER BY created_at DESC
      LIMIT ${limit}
    `) as Record<string, unknown>[];
    return rows.map((r) => this.mapOrder(r));
  }

  public async listRecentOrders(limit = 20): Promise<OrderRecord[]> {
    await this.initSchema();
    const rows = (await this.sql`
      SELECT * FROM orders
      ORDER BY created_at DESC
      LIMIT ${limit}
    `) as Record<string, unknown>[];
    return rows.map((r) => this.mapOrder(r));
  }

  public async markOrderPaidIfPending(
    orderId: string,
    nextStatus: 'PAID_AWAITING_DATA' | 'SUBMITTED'
  ): Promise<{ transitioned: boolean; order: OrderRecord | null }> {
    await this.initSchema();
    const updated = (await this.sql`
      UPDATE orders
      SET status = ${nextStatus},
          paid_at = NOW(),
          updated_at = NOW()
      WHERE order_id = ${orderId} AND status = 'PENDING_PAYMENT'
      RETURNING *
    `) as Record<string, unknown>[];

    if (updated[0]) {
      return { transitioned: true, order: this.mapOrder(updated[0]) };
    }
    const existing = await this.getOrderById(orderId);
    return { transitioned: false, order: existing };
  }

  public async markOrderProofSubmittedIfPending(
    orderId: string,
    proofFileId: string,
    nextStatus: 'PAID_AWAITING_DATA' | 'PENDING_VERIFICATION'
  ): Promise<{ transitioned: boolean; order: OrderRecord | null }> {
    await this.initSchema();
    const updated = (await this.sql`
      UPDATE orders
      SET status = ${nextStatus},
          proof_file_id = ${proofFileId},
          updated_at = NOW()
      WHERE order_id = ${orderId} AND status = 'PENDING_PAYMENT'
      RETURNING *
    `) as Record<string, unknown>[];

    if (updated[0]) {
      return { transitioned: true, order: this.mapOrder(updated[0]) };
    }
    const existing = await this.getOrderById(orderId);
    return { transitioned: false, order: existing };
  }

  public async claimOrderSubmissionIfAwaiting(
    orderId: string,
    nextStatus: 'PENDING_VERIFICATION' | 'SUBMITTED' | 'PROCESSING'
  ): Promise<{ claimed: boolean; order: OrderRecord | null }> {
    await this.initSchema();
    const shouldMarkPaid = nextStatus === 'PROCESSING';
    const updated = shouldMarkPaid
      ? ((await this.sql`
          UPDATE orders
          SET status = ${nextStatus},
              paid_at = COALESCE(paid_at, NOW()),
              updated_at = NOW()
          WHERE order_id = ${orderId}
            AND status IN ('PAID_AWAITING_DATA', 'AWAITING_RESUBMIT')
          RETURNING *
        `) as Record<string, unknown>[])
      : ((await this.sql`
          UPDATE orders
          SET status = ${nextStatus},
              updated_at = NOW()
          WHERE order_id = ${orderId}
            AND status IN ('PAID_AWAITING_DATA', 'AWAITING_RESUBMIT')
          RETURNING *
        `) as Record<string, unknown>[]);

    if (updated[0]) {
      return { claimed: true, order: this.mapOrder(updated[0]) };
    }
    const existing = await this.getOrderById(orderId);
    return { claimed: false, order: existing };
  }

  public async updateOrderStatus(orderId: string, status: OrderStatus): Promise<OrderRecord | null> {
    await this.initSchema();
    const shouldMarkPaid = status === 'PROCESSING' || status === 'COMPLETED';
    const rows = shouldMarkPaid
      ? ((await this.sql`
          UPDATE orders
          SET status = ${status},
              paid_at = COALESCE(paid_at, NOW()),
              updated_at = NOW()
          WHERE order_id = ${orderId}
          RETURNING *
        `) as Record<string, unknown>[])
      : ((await this.sql`
          UPDATE orders
          SET status = ${status}, updated_at = NOW()
          WHERE order_id = ${orderId}
          RETURNING *
        `) as Record<string, unknown>[]);
    return rows[0] ? this.mapOrder(rows[0]) : null;
  }

  public async setOrderAdminMessageId(orderId: string, messageId: number): Promise<void> {
    await this.initSchema();
    await this.sql`
      UPDATE orders
      SET admin_message_id = ${messageId}, updated_at = NOW()
      WHERE order_id = ${orderId}
    `;
  }

  public async setOrderAccountEmail(orderId: string, email: string): Promise<void> {
    await this.initSchema();
    await this.sql`
      UPDATE orders
      SET account_email = ${email}, updated_at = NOW()
      WHERE order_id = ${orderId}
    `;
  }

  public async getActivePendingAmounts(): Promise<number[]> {
    await this.initSchema();
    const rows = (await this.sql`
      SELECT amount FROM orders
      WHERE (status = 'PENDING_PAYMENT' AND payment_expires_at > NOW())
         OR status IN ('PENDING_VERIFICATION', 'PAID_AWAITING_DATA')
    `) as Array<{ amount: number }>;
    return rows.map((r) => Number(r.amount));
  }

  public async countUserUnverifiedOrders(userId: number): Promise<number> {
    await this.initSchema();
    const rows = (await this.sql`
      SELECT COUNT(*)::int AS cnt FROM orders
      WHERE user_id = ${userId}
        AND (
          status = 'PENDING_VERIFICATION'
          OR (status = 'PENDING_PAYMENT' AND payment_expires_at > NOW())
          OR (status = 'PAID_AWAITING_DATA' AND paid_at IS NULL)
        )
    `) as Array<{ cnt: number }>;
    return Number(rows[0]?.cnt || 0);
  }

  public async isUserBlocked(telegramId: number): Promise<boolean> {
    await this.initSchema();
    const rows = (await this.sql`
      SELECT 1 FROM blocked_users WHERE telegram_id = ${telegramId} LIMIT 1
    `) as Record<string, unknown>[];
    return rows.length > 0;
  }

  public async blockUser(telegramId: number, reason = ''): Promise<void> {
    await this.initSchema();
    await this.sql`
      INSERT INTO blocked_users (telegram_id, reason)
      VALUES (${telegramId}, ${reason})
      ON CONFLICT (telegram_id) DO UPDATE SET reason = EXCLUDED.reason
    `;
  }

  public async unblockUser(telegramId: number): Promise<void> {
    await this.initSchema();
    await this.sql`DELETE FROM blocked_users WHERE telegram_id = ${telegramId}`;
  }

  public async getSalesSummary(): Promise<SalesSummary> {
    await this.initSchema();
    const rows = (await this.sql`
      SELECT
        COUNT(*) FILTER (
          WHERE status IN ('PAID_AWAITING_DATA','SUBMITTED','PROCESSING','AWAITING_RESUBMIT','COMPLETED')
            AND paid_at IS NOT NULL
            AND (paid_at AT TIME ZONE 'Asia/Jakarta')::date = (NOW() AT TIME ZONE 'Asia/Jakarta')::date
        )::int AS today_count,
        COALESCE(SUM(amount) FILTER (
          WHERE status IN ('PAID_AWAITING_DATA','SUBMITTED','PROCESSING','AWAITING_RESUBMIT','COMPLETED')
            AND paid_at IS NOT NULL
            AND (paid_at AT TIME ZONE 'Asia/Jakarta')::date = (NOW() AT TIME ZONE 'Asia/Jakarta')::date
        ), 0)::bigint AS today_revenue,
        COUNT(*) FILTER (
          WHERE status IN ('PAID_AWAITING_DATA','SUBMITTED','PROCESSING','AWAITING_RESUBMIT','COMPLETED')
            AND paid_at IS NOT NULL
            AND date_trunc('month', paid_at AT TIME ZONE 'Asia/Jakarta') = date_trunc('month', NOW() AT TIME ZONE 'Asia/Jakarta')
        )::int AS month_count,
        COALESCE(SUM(amount) FILTER (
          WHERE status IN ('PAID_AWAITING_DATA','SUBMITTED','PROCESSING','AWAITING_RESUBMIT','COMPLETED')
            AND paid_at IS NOT NULL
            AND date_trunc('month', paid_at AT TIME ZONE 'Asia/Jakarta') = date_trunc('month', NOW() AT TIME ZONE 'Asia/Jakarta')
        ), 0)::bigint AS month_revenue,
        COUNT(*) FILTER (
          WHERE status IN ('PAID_AWAITING_DATA','SUBMITTED','PROCESSING','AWAITING_RESUBMIT','COMPLETED')
            AND paid_at IS NOT NULL
        )::int AS total_paid_count,
        COALESCE(SUM(amount) FILTER (
          WHERE status IN ('PAID_AWAITING_DATA','SUBMITTED','PROCESSING','AWAITING_RESUBMIT','COMPLETED')
            AND paid_at IS NOT NULL
        ), 0)::bigint AS total_revenue,
        COUNT(*) FILTER (
          WHERE status IN ('PAID_AWAITING_DATA','PENDING_VERIFICATION','SUBMITTED','PROCESSING','AWAITING_RESUBMIT')
        )::int AS active_orders_count
      FROM orders
    `) as Record<string, unknown>[];

    const r = rows[0] || {};
    return {
      todayCount: Number(r.today_count || 0),
      todayRevenue: Number(r.today_revenue || 0),
      monthCount: Number(r.month_count || 0),
      monthRevenue: Number(r.month_revenue || 0),
      totalPaidCount: Number(r.total_paid_count || 0),
      totalRevenue: Number(r.total_revenue || 0),
      activeOrdersCount: Number(r.active_orders_count || 0),
    };
  }

  public async getUserSession(telegramId: number): Promise<UserSessionRecord | null> {
    await this.initSchema();
    const rows = (await this.sql`
      SELECT * FROM user_sessions WHERE telegram_id = ${telegramId}
    `) as Record<string, unknown>[];
    const row = rows[0];
    if (!row) return null;

    const expiresAt = new Date(String(row.expires_at)).toISOString();
    if (new Date(expiresAt).getTime() <= Date.now()) {
      await this.deleteUserSession(telegramId);
      return null;
    }

    const rawFields = row.fields;
    const fields: FormFieldKey[] = Array.isArray(rawFields)
      ? (rawFields as FormFieldKey[])
      : typeof rawFields === 'string'
        ? (JSON.parse(rawFields) as FormFieldKey[])
        : [];

    return {
      telegramId: Number(row.telegram_id),
      mode: String(row.mode) as UserSessionMode,
      orderId: String(row.order_id),
      fields,
      stepIndex: Number(row.step_index),
      encryptedPayload: String(row.encrypted_payload),
      expiresAt,
      updatedAt: new Date(String(row.updated_at)).toISOString(),
    };
  }

  public async saveUserSession(session: Omit<UserSessionRecord, 'updatedAt'>): Promise<UserSessionRecord> {
    await this.initSchema();
    const rows = (await this.sql`
      INSERT INTO user_sessions (telegram_id, mode, order_id, fields, step_index, encrypted_payload, expires_at, updated_at)
      VALUES (
        ${session.telegramId},
        ${session.mode},
        ${session.orderId},
        ${JSON.stringify(session.fields)}::jsonb,
        ${session.stepIndex},
        ${session.encryptedPayload},
        ${session.expiresAt}::timestamptz,
        NOW()
      )
      ON CONFLICT (telegram_id) DO UPDATE SET
        mode = EXCLUDED.mode,
        order_id = EXCLUDED.order_id,
        fields = EXCLUDED.fields,
        step_index = EXCLUDED.step_index,
        encrypted_payload = EXCLUDED.encrypted_payload,
        expires_at = EXCLUDED.expires_at,
        updated_at = NOW()
      RETURNING *
    `) as Record<string, unknown>[];
    const row = rows[0];
    return {
      telegramId: Number(row.telegram_id),
      mode: String(row.mode) as UserSessionMode,
      orderId: String(row.order_id),
      fields: session.fields,
      stepIndex: Number(row.step_index),
      encryptedPayload: String(row.encrypted_payload),
      expiresAt: new Date(String(row.expires_at)).toISOString(),
      updatedAt: new Date(String(row.updated_at)).toISOString(),
    };
  }

  public async deleteUserSession(telegramId: number): Promise<void> {
    await this.initSchema();
    await this.sql`DELETE FROM user_sessions WHERE telegram_id = ${telegramId}`;
  }

  public async getAdminSession(adminId: number): Promise<AdminSessionRecord | null> {
    await this.initSchema();
    const rows = (await this.sql`
      SELECT * FROM admin_sessions WHERE admin_id = ${adminId}
    `) as Record<string, unknown>[];
    const row = rows[0];
    if (!row) return null;

    const expiresAt = new Date(String(row.expires_at)).toISOString();
    if (new Date(expiresAt).getTime() <= Date.now()) {
      await this.deleteAdminSession(adminId);
      return null;
    }

    const rawPayload = row.payload;
    const payload: Record<string, unknown> =
      rawPayload && typeof rawPayload === 'object'
        ? (rawPayload as Record<string, unknown>)
        : typeof rawPayload === 'string'
          ? (JSON.parse(rawPayload) as Record<string, unknown>)
          : {};

    return {
      adminId: Number(row.admin_id),
      mode: String(row.mode) as AdminSessionMode,
      payload,
      expiresAt,
      updatedAt: new Date(String(row.updated_at)).toISOString(),
    };
  }

  public async saveAdminSession(session: Omit<AdminSessionRecord, 'updatedAt'>): Promise<AdminSessionRecord> {
    await this.initSchema();
    const rows = (await this.sql`
      INSERT INTO admin_sessions (admin_id, mode, payload, expires_at, updated_at)
      VALUES (
        ${session.adminId},
        ${session.mode},
        ${JSON.stringify(session.payload)}::jsonb,
        ${session.expiresAt}::timestamptz,
        NOW()
      )
      ON CONFLICT (admin_id) DO UPDATE SET
        mode = EXCLUDED.mode,
        payload = EXCLUDED.payload,
        expires_at = EXCLUDED.expires_at,
        updated_at = NOW()
      RETURNING *
    `) as Record<string, unknown>[];
    const row = rows[0];
    return {
      adminId: Number(row.admin_id),
      mode: String(row.mode) as AdminSessionMode,
      payload: session.payload,
      expiresAt: new Date(String(row.expires_at)).toISOString(),
      updatedAt: new Date(String(row.updated_at)).toISOString(),
    };
  }

  public async deleteAdminSession(adminId: number): Promise<void> {
    await this.initSchema();
    await this.sql`DELETE FROM admin_sessions WHERE admin_id = ${adminId}`;
  }
}

export function createStoreRepository(databaseUrl?: string): IStoreRepository {
  if (databaseUrl && databaseUrl.trim().length > 0) {
    return new PostgresStoreRepository(databaseUrl.trim());
  }
  return new MemoryStoreRepository();
}
