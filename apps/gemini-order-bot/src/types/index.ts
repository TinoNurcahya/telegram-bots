export type FormFieldKey = 'email' | 'password' | '2fa' | 'notes';

export interface FormFieldDefinition {
  key: FormFieldKey;
  label: string;
  prompt: string;
  required: boolean;
  sensitive: boolean;
  skippable: boolean;
}

export interface ProductRecord {
  id: number;
  slug: string;
  name: string;
  description: string;
  price: number;
  isActive: boolean;
  inStock: boolean;
  requiredFields: FormFieldKey[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateProductInput {
  slug: string;
  name: string;
  description: string;
  price: number;
  requiredFields: FormFieldKey[];
  isActive?: boolean;
  inStock?: boolean;
}

export interface UpdateProductInput {
  name?: string;
  description?: string;
  price?: number;
  isActive?: boolean;
  inStock?: boolean;
  requiredFields?: FormFieldKey[];
}

export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'EXPIRED'
  | 'PAID_AWAITING_DATA'
  | 'PENDING_VERIFICATION'
  | 'SUBMITTED'
  | 'PROCESSING'
  | 'AWAITING_RESUBMIT'
  | 'COMPLETED'
  | 'CANCELLED';

/**
 * Permanent Order Metadata stored in DB.
 * Zero-retention policy: NEVER stores email, password, or 2FA credentials.
 */
export interface OrderRecord {
  orderId: string;
  userId: number;
  username: string;
  firstName: string;
  productId: number;
  productName: string;
  amount: number;
  status: OrderStatus;
  paymentProvider: string;
  paymentRef: string;
  qrString: string;
  qrUrl: string;
  paymentExpiresAt: string;
  paidAt: string | null;
  proofFileId: string | null;
  accountEmail: string | null;
  adminMessageId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateOrderInput {
  orderId: string;
  userId: number;
  username: string;
  firstName: string;
  productId: number;
  productName: string;
  amount: number;
  paymentProvider: string;
  paymentRef: string;
  qrString: string;
  qrUrl: string;
  paymentExpiresAt: string;
}

export type UserSessionMode = 'UPLOAD_PROOF' | 'ORDER_FORM' | 'RESUBMIT_DATA';

/**
 * Short-lived encrypted draft stored ONLY while the user completes step-by-step input
 * across stateless Vercel Serverless invocations. Hard-deleted immediately upon submission.
 */
export interface UserSessionRecord {
  telegramId: number;
  mode: UserSessionMode;
  orderId: string;
  fields: FormFieldKey[];
  stepIndex: number;
  encryptedPayload: string;
  expiresAt: string;
  updatedAt: string;
}

export type AdminSessionMode =
  | 'ADD_PRODUCT_NAME'
  | 'ADD_PRODUCT_PRICE'
  | 'ADD_PRODUCT_DESC'
  | 'ADD_PRODUCT_FIELDS'
  | 'EDIT_PRODUCT_NAME'
  | 'EDIT_PRODUCT_PRICE'
  | 'EDIT_PRODUCT_DESC'
  | 'ORDER_COMPLETE_NOTE'
  | 'ORDER_REQUEST_RESUBMIT'
  | 'ORDER_CANCEL_REASON'
  | 'SET_MAINTENANCE_MSG';

export interface AdminSessionRecord {
  adminId: number;
  mode: AdminSessionMode;
  payload: Record<string, unknown>;
  expiresAt: string;
  updatedAt: string;
}

export interface StoreSettings {
  emergencyStop: boolean;
  maintenanceMessage: string;
  storeOpen: boolean;
  closedMessage: string;
  updatedAt: string;
}

export interface SalesSummary {
  todayCount: number;
  todayRevenue: number;
  monthCount: number;
  monthRevenue: number;
  totalPaidCount: number;
  totalRevenue: number;
  activeOrdersCount: number;
}
