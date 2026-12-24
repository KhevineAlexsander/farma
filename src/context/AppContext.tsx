import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { Product, CartItem, Order, FinancialTransaction, User, ProductCategory, OrderStatus, Address, Employee, StoreSettings, Coupon, ProductRequest, SavedDoseProtocol, InjectionRecord, RepurchaseBenefit, CashRegisterSession } from '../types';
import { INITIAL_PRODUCTS, INITIAL_ORDERS, INITIAL_TRANSACTIONS, CURRENT_CLIENT_USER, ADMIN_USER, INITIAL_EMPLOYEES, INITIAL_SETTINGS, INITIAL_COUPONS } from '../data/mockData';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  mapProductToDB,
  mapDBToProduct,
  mapOrderToDB,
  mapDBToOrder,
  mapCouponToDB,
  mapDBToCoupon,
  mapEmployeeToDB,
  mapDBToEmployee,
  mapFinToDB,
  mapDBToFin,
  mapSettingsToDB,
  mapDBToSettings,
} from '../lib/supabase';
import {
  db,
  auth,
  googleProvider,
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  updateDoc,
  deleteDoc,
  query,
  where,
  onSnapshot,
  signInWithPopup,
  signOut,
} from '../lib/firebase';
import {
  validateProductForCreation,
  sanitizeOrderItems,
  normalizeProductName,
  normalizeDosage,
  mergeDuplicateProductGroup,
  auditDatabaseDeduplication,
  DeduplicationAuditReport,
  getProductDeduplicationKey,
  findCanonicalCatalogProduct,
} from '../utils/productDeduplication';
import {
  BackupDataPayload,
  generateBackupPayload,
} from '../utils/backupUtils';
import { appendHistory, createHistoryEntry, diffOrder, mergeOrderHistory, withHistory } from '../utils/orderHistory';

/**
 * Recursively cleans an object to remove any keys with 'undefined' values,
 * which Firestore rejects when calling setDoc or updateDoc.
 */
function cleanUndefinedForFirestore<T>(data: T): T {
  if (data === null || data === undefined) {
    return null as any;
  }
  if (Array.isArray(data)) {
    return data.map((item) => cleanUndefinedForFirestore(item)) as any;
  }
  if (typeof data === 'object' && !(data instanceof Date)) {
    const cleaned: Record<string, any> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) {
        cleaned[key] = cleanUndefinedForFirestore(value);
      }
    }
    return cleaned as T;
  }
  return data;
}

const BRAND_NAME = 'Glow Imports Farma';
const LEGACY_BRAND_RE = /glow\s*slim\s*peptide\s*imports|peptide\s*imports\s*farma|peptide\s*imports|glow\s*slim/gi;
const LEGACY_URL_RE = /peptideimports\.vercel\.app|peptideimportsfarma\.com\.br/gi;

export const OFFICIAL_WHATSAPP_NUMBER = '559999044871';
export const OFFICIAL_WHATSAPP_DISPLAY = '+55 99 9904-4871';
const WHATSAPP_MIGRATION_VERSION = 2;

function normalizeStoreWhatsApp(settings: StoreSettings): StoreSettings {
  const digits = (settings.whatsappNumber || '').replace(/\D/g, '');
  const needsMigration =
    settings.whatsappVersion !== WHATSAPP_MIGRATION_VERSION ||
    !digits ||
    digits === '5511993456789';

  if (needsMigration) {
    return {
      ...settings,
      whatsappNumber: OFFICIAL_WHATSAPP_NUMBER,
      whatsappDisplay: OFFICIAL_WHATSAPP_DISPLAY,
      whatsappVersion: WHATSAPP_MIGRATION_VERSION,
    };
  }
  return settings;
}

/**
 * Replaces legacy brand names/URLs still stored in the database settings
 * (e.g. storeName "Peptide Imports Farma") with the current brand.
 * Saving the settings tab once persists the new values.
 */
export function applyCurrentBrand(settings: StoreSettings): StoreSettings {
  const out: Record<string, any> = { ...settings };
  for (const [key, value] of Object.entries(out)) {
    if (typeof value !== 'string' || value.includes('@')) continue;
    let v = value.replace(LEGACY_URL_RE, 'glowfarma.vercel.app');
    v = v.replace(LEGACY_BRAND_RE, (m) => (m === m.toUpperCase() ? BRAND_NAME.toUpperCase() : BRAND_NAME));
    out[key] = v;
  }
  if (!out.storeName || !String(out.storeName).trim()) out.storeName = BRAND_NAME.toUpperCase();
  const waDigits = String(out.whatsappNumber || '').replace(/\D/g, '');
  if (!waDigits || waDigits === '5511993456789') {
    out.whatsappNumber = OFFICIAL_WHATSAPP_NUMBER;
    out.whatsappDisplay = OFFICIAL_WHATSAPP_DISPLAY;
  }
  return out as StoreSettings;
}

const BLACKLISTED_ORDER_DIGITS = ['7464', '9842', '9841', '9838', '9830'];

/**
 * Generates an order number that does not collide with known orders nor with
 * blacklisted legacy numbers. Supabase has a UNIQUE constraint on order_number,
 * so a collision made the whole insert fail.
 */
export function generateUniqueOrderNumber(existing: { orderNumber?: string }[]): string {
  const used = new Set((existing || []).map((o) => (o.orderNumber || '').toUpperCase().trim()));
  for (let i = 0; i < 100; i++) {
    const candidate = `#PI-${Math.floor(1000 + Math.random() * 9000)}`;
    if (!used.has(candidate) && !BLACKLISTED_ORDER_DIGITS.includes(candidate.replace(/\D/g, ''))) {
      return candidate;
    }
  }
  return `#PI-${Date.now().toString().slice(-6)}`;
}

/**
 * Removes heavy fields (base64 images, long texts) from order items.
 * Firestore rejects documents over 1 MB, and a single uploaded product photo
 * stored as a data: URL can exceed that on its own.
 */
export function stripHeavyItemFields(items: CartItem[]): CartItem[] {
  return (items || []).map((it) => {
    const p: any = { ...(it.product || {}) };
    if (typeof p.imageUrl === 'string' && p.imageUrl.startsWith('data:')) delete p.imageUrl;
    delete p.description;
    delete p.benefits;
    delete p.reconstitution;
    delete p.storage;
    return { ...it, product: p };
  });
}

// --- Pending order outbox (survives tab suspension / reload) ---
const PENDING_ORDERS_KEY = 'peptide_pending_order_sync';
const pendingOrderSaves = new Map<string, Promise<boolean>>();

const readPendingOutbox = (): Order[] => {
  try {
    const raw = localStorage.getItem(PENDING_ORDERS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writePendingOutbox = (list: Order[]) => {
  try {
    localStorage.setItem(PENDING_ORDERS_KEY, JSON.stringify(list));
  } catch {}
};

export const addToPendingOrderOutbox = (order: Order) => {
  const list = readPendingOutbox().filter((o) => o.id !== order.id);
  list.push(order);
  writePendingOutbox(list);
};

const removeFromPendingOrderOutbox = (orderId: string) => {
  writePendingOutbox(readPendingOutbox().filter((o) => o.id !== orderId));
};

const CLOSED_ORDER_COLUMNS = ['is_closed', 'closed_at', 'closed_session_id', 'closed_session_name'];

/** Saves an order to Firestore and Supabase. Resolves true if at least one confirmed. */
export async function persistOrderRemote(order: Order): Promise<boolean> {
  let ok = false;

  const firestoreSave = setDoc(doc(db, 'orders', order.id), cleanUndefinedForFirestore(order))
    .then(() => {
      ok = true;
    })
    .catch((e) => {
      console.error(`[pedido ${order.orderNumber}] Falha ao salvar no Firestore:`, e);
    });

  const supabaseSave = (async () => {
    const supabase = getSupabaseClient();
    if (!supabase) return;
    let payload: Record<string, any> = mapOrderToDB(order);
    let { error } = await supabase.from('orders').upsert(payload);
    // Older databases were created without the closed_* columns (see
    // src/db/supabase-schema.sql). Retry without them instead of losing the order.
    if (error && /column|schema cache|PGRST204/i.test(`${error.code} ${error.message}`)) {
      payload = { ...payload };
      CLOSED_ORDER_COLUMNS.forEach((c) => delete payload[c]);
      ({ error } = await supabase.from('orders').upsert(payload));
    }
    if (error) {
      console.error(`[pedido ${order.orderNumber}] Falha ao salvar no Supabase:`, error.message);
    } else {
      ok = true;
    }
  })().catch((e) => console.error(`[pedido ${order.orderNumber}] Erro Supabase:`, e));

  await Promise.all([firestoreSave, supabaseSave]);
  if (ok) removeFromPendingOrderOutbox(order.id);
  return ok;
}

export const trackOrderSave = (order: Order): Promise<boolean> => {
  const existing = pendingOrderSaves.get(order.id);
  if (existing) return existing;
  const p = persistOrderRemote(order).finally(() => pendingOrderSaves.delete(order.id));
  pendingOrderSaves.set(order.id, p);
  return p;
};

/** Waits until the order is confirmed by a database, or the timeout expires. */
export const waitForOrderSave = (orderId: string, timeoutMs = 6000): Promise<boolean> => {
  const p = pendingOrderSaves.get(orderId);
  if (!p) return Promise.resolve(!readPendingOutbox().some((o) => o.id === orderId));
  return Promise.race([p, new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs))]);
};

export const flushPendingOrderOutbox = () => {
  readPendingOutbox().forEach((o) => {
    if (o && o.id) trackOrderSave(o);
  });
};

export function isBlacklistedOrder(o: { id?: string; orderNumber?: string }): boolean {
  if (!o) return false;
  const id = o.id || '';
  // Exact match only: a substring match used to hide real new orders whose
  // random number happened to contain these digits.
  const digits = (o.orderNumber || '').replace(/\D/g, '');
  return (
    id === 'ord-1001' ||
    id === 'ord-1002' ||
    id === 'ord-1003' ||
    id === 'ord-1004' ||
    id === 'ord-7464' ||
    BLACKLISTED_ORDER_DIGITS.includes(digits)
  );
}

export function isBlacklistedTx(t: { id?: string; orderId?: string; description?: string }): boolean {
  if (!t) return false;
  const id = t.id || '';
  const orderId = t.orderId || '';
  const desc = (t.description || '').toUpperCase();
  return (
    id === 'tx-1' ||
    id === 'tx-2' ||
    id === 'tx-4' ||
    id === 'tx-6' ||
    orderId === 'ord-1001' ||
    orderId === 'ord-1002' ||
    orderId === 'ord-1003' ||
    orderId === 'ord-1004' ||
    orderId === 'ord-7464' ||
    desc.includes('7464') ||
    desc.includes('9842') ||
    desc.includes('9841') ||
    desc.includes('9838') ||
    desc.includes('9830')
  );
}

/**
 * Robust order merging helper that prevents remote null/undefined values
 * from erasing local manual clearance or updated status fields.
 * FIREBASE / PROCESSED STATUS IS ALWAYS PRESERVED TO PREVENT ACCIDENTAL REVERSIONS TO 'Pendente'.
 */
function mergeOrderHelper(existing: Order, incoming: Order): Order {
  const existingUpdatedTime = new Date(existing.updatedAt || existing.clearedManuallyAt || existing.createdAt || 0).getTime();
  const incomingUpdatedTime = new Date(incoming.updatedAt || incoming.clearedManuallyAt || incoming.createdAt || 0).getTime();

  // Status resolution logic:
  // If existing is already processed (e.g. 'Pago', 'Pago Parcial', 'Aguardando Baixa', 'Em Separação', 'Enviado', 'Entregue', 'Cancelado')
  // and incoming is 'Pendente', NEVER revert to 'Pendente'!
  let resolvedStatus = existing.status;
  if (!existing.status || existing.status === 'Pendente') {
    resolvedStatus = incoming.status || 'Pendente';
  } else if (incoming.status && incoming.status !== 'Pendente') {
    // Both are non-pending: pick the newer one by timestamp
    if (incomingUpdatedTime >= existingUpdatedTime) {
      resolvedStatus = incoming.status;
    } else {
      resolvedStatus = existing.status;
    }
  } else if (incoming.status === 'Pendente') {
    // Incoming is 'Pendente' but existing is already Pago/Cancelado/etc.
    // KEEP the existing status! Do NOT let stale/default records revert it.
    resolvedStatus = existing.status;
  }

  const isPaid = resolvedStatus === 'Pago' || resolvedStatus === 'Entregue' || resolvedStatus === 'Enviado';
  const clearedManuallyAt = incoming.clearedManuallyAt || existing.clearedManuallyAt || (isPaid ? existing.clearedManuallyAt || new Date().toLocaleString('pt-BR') : undefined);
  const clearedBy = incoming.clearedBy || existing.clearedBy || (isPaid ? existing.clearedBy || 'Administrador' : undefined);
  const dueDate = incoming.dueDate || existing.dueDate;
  
  const paidAmount = incoming.paidAmount !== undefined 
    ? incoming.paidAmount 
    : (existing.paidAmount !== undefined ? existing.paidAmount : (isPaid ? (incoming.total || existing.total) : undefined));
    
  const remainingAmount = incoming.remainingAmount !== undefined 
    ? incoming.remainingAmount 
    : (existing.remainingAmount !== undefined ? existing.remainingAmount : (isPaid ? 0 : undefined));

  const resolvedIsClosed = incoming.isClosed !== undefined ? incoming.isClosed : existing.isClosed;
  const resolvedIsReopened = incoming.isReopened !== undefined
    ? incoming.isReopened
    : (resolvedIsClosed ? false : existing.isReopened);

  return {
    ...existing,
    ...incoming,
    status: resolvedStatus,
    customer: { ...existing.customer, ...(incoming.customer || {}) },
    address: { ...existing.address, ...(incoming.address || {}) },
    items: incoming.items && incoming.items.length > 0 ? incoming.items : existing.items,
    clearedManuallyAt,
    clearedBy,
    dueDate,
    paidAmount,
    remainingAmount,
    trackingCode: incoming.trackingCode || existing.trackingCode,
    notes: incoming.notes !== undefined ? incoming.notes : existing.notes,
    isClosed: resolvedIsClosed,
    closedAt: resolvedIsClosed === false ? undefined : (incoming.closedAt || existing.closedAt),
    closedSessionId: resolvedIsClosed === false ? undefined : (incoming.closedSessionId || existing.closedSessionId),
    closedSessionName: resolvedIsClosed === false ? undefined : (incoming.closedSessionName || existing.closedSessionName),
    isReopened: resolvedIsReopened,
    reopenedAt: resolvedIsReopened === false ? undefined : (incoming.reopenedAt || existing.reopenedAt),
    reopenedBy: resolvedIsReopened === false ? undefined : (incoming.reopenedBy || existing.reopenedBy),
    reopenedSessionId: resolvedIsReopened === false ? undefined : (incoming.reopenedSessionId || existing.reopenedSessionId),
    reopenedSessionName: resolvedIsReopened === false ? undefined : (incoming.reopenedSessionName || existing.reopenedSessionName),
    updatedAt: incoming.updatedAt || existing.updatedAt || new Date().toISOString(),
    // Supabase rows carry no history; union keeps every entry from any source.
    history: mergeOrderHistory(existing.history, incoming.history),
  };
}

interface AppContextType {
  products: Product[];
  addProduct: (product: Omit<Product, 'id'>) => Promise<boolean>;
  updateProduct: (id: string, product: Partial<Product>) => Promise<boolean>;
  deleteProduct: (id: string) => Promise<boolean>;
  refreshProductsFromDatabase: () => Promise<{ success: boolean; count: number; message: string }>;
  deletedProductIds: string[];
  toggleProductPromotion: (id: string, isPromotion?: boolean, discount?: number) => void;
  toggleProductFeatured: (id: string) => void;
  syncOfficialCatalog: () => Promise<void>;
  executeCatalogDeduplication: (
    primaryProductId: string,
    duplicateProductIds: string[]
  ) => Promise<{ success: boolean; message: string }>;
  auditDeduplication: () => DeduplicationAuditReport;

  cart: CartItem[];
  cartCount: number;
  cartTotal: number;
  addToCart: (product: Product, quantity?: number) => void;
  removeFromCart: (productId: string) => void;
  updateCartQuantity: (productId: string, quantity: number) => void;
  clearCart: () => void;
  isCartOpen: boolean;
  setIsCartOpen: (open: boolean) => void;

  currentUser: User | null;
  loginUser: (email: string, role?: 'CLIENTE' | 'ADMIN') => boolean;
  loginWithGoogle: () => Promise<{ success: boolean; message?: string }>;
  loginStaffOrAdmin: (email: string, password: string) => { success: boolean; message: string; role?: 'ADMIN' | 'CLIENTE'; employee?: Employee };
  loginClientWithEmail: (email: string, password?: string) => Promise<{ success: boolean; message?: string }>;
  registerClientAccount: (name: string, email: string, password?: string, phone?: string) => Promise<{ success: boolean; message?: string }>;
  logoutUser: () => void;
  switchUserRole: (role: 'CLIENTE' | 'ADMIN') => void;
  updateUserProfile: (data: Partial<User>) => Promise<void>;
  saveDoseProtocol: (protocol: Omit<SavedDoseProtocol, 'id' | 'savedAt'>) => Promise<SavedDoseProtocol | null>;
  deleteDoseProtocol: (protocolId: string) => Promise<boolean>;
  saveDietProfile: (profile: User['dietProfile']) => Promise<boolean>;
  saveInjectionRecord: (record: Omit<InjectionRecord, 'id'>) => Promise<InjectionRecord | null>;
  deleteInjectionRecord: (recordId: string) => Promise<boolean>;
  isAuthOpen: boolean;
  setIsAuthOpen: (open: boolean) => void;

  orders: Order[];
  createOrder: (orderData: {
    customer: { name: string; email: string; phone: string; cpf?: string };
    address: Address;
    paymentMethod: 'PIX' | 'Cartão de Crédito' | 'Boleto' | 'WhatsApp / A Combinar';
    discount?: number;
    shipping?: number;
    notes?: string;
    couponCode?: string;
  }) => Order;
  createManualOrder: (orderData: {
    customer: { name: string; email?: string; phone: string; cpf?: string };
    address?: Partial<Address>;
    items: CartItem[];
    subtotal?: number;
    shipping?: number;
    discount?: number;
    paymentMethod: 'PIX' | 'Cartão de Crédito' | 'Boleto' | 'WhatsApp / A Combinar';
    status?: OrderStatus;
    paidAmount?: number;
    remainingAmount?: number;
    dueDate?: string;
    notes?: string;
    clearedBy?: string;
  }) => Promise<Order>;
  updateOrder: (orderId: string, updatedData: Partial<Order>) => Promise<boolean>;
  updateOrderStatus: (orderId: string, status: OrderStatus, trackingCode?: string) => void;
  clearOrderManually: (orderId: string, status: OrderStatus, clearedBy: string, notes?: string, paidAmount?: number, remainingAmount?: number, dueDate?: string) => void;
  deleteOrder: (orderId: string) => Promise<boolean>;
  clearAllOrders: () => Promise<void>;
  clearAllFinances: () => Promise<void>;
  refreshSalesData: (silent?: boolean) => Promise<{ success: boolean; count: number }>;
  cashRegisterSessions: CashRegisterSession[];
  reopenedCashSessions: CashRegisterSession[];
  closeCashRegister: (password: string, notes?: string) => Promise<{ success: boolean; message: string; session?: CashRegisterSession }>;
  reopenOrderInActiveSession: (orderId: string) => Promise<boolean>;
  reopenEntireCashSession: (sessionId: string, password: string) => Promise<{ success: boolean; message: string }>;
  recloseReopenedCashSession: (sessionId: string, password: string) => Promise<{ success: boolean; message: string }>;
  migrateClosedOrdersToSupabase: () => Promise<{ success: boolean; message: string }>;
  clearClosedOrderManually: (
    orderId: string,
    params: {
      status?: OrderStatus;
      paidAmount?: number;
      remainingAmount?: number;
      dueDate?: string;
      notes?: string;
      clearedBy?: string;
    }
  ) => Promise<{ success: boolean; message: string }>;
  moveOrderToClosedSession: (
    orderId: string,
    sessionId: string,
    customSessionName?: string
  ) => Promise<{ success: boolean; message: string }>;

  financialTransactions: FinancialTransaction[];
  addFinancialTransaction: (tx: Omit<FinancialTransaction, 'id'>) => void;
  deleteFinancialTransaction: (id: string) => Promise<void>;

  employees: Employee[];
  addEmployee: (emp: Omit<Employee, 'id' | 'createdAt'>) => void;
  updateEmployee: (id: string, updates: Partial<Employee>) => void;
  deleteEmployee: (id: string) => void;
  clearAllEmployees: () => Promise<void>;

  coupons: Coupon[];
  addCoupon: (coupon: Omit<Coupon, 'id' | 'usageCount'>) => void;
  updateCoupon: (id: string, updates: Partial<Coupon>) => void;
  deleteCoupon: (id: string) => void;
  toggleCouponStatus: (id: string) => void;
  appliedCoupon: Coupon | null;
  setAppliedCoupon: (coupon: Coupon | null) => void;
  applyCouponCode: (code: string, currentSubtotal?: number) => { success: boolean; message: string; discount: number; coupon?: Coupon };
  removeCoupon: () => void;
  couponDiscount: number;

  storeSettings: StoreSettings;
  updateStoreSettings: (settings: Partial<StoreSettings>) => void;
  toggleStorePurchasesSuspension: (targetSuspended?: boolean, customMessage?: string, customTitle?: string) => Promise<boolean>;
  deliveryFee: number;
  getClientActiveBenefit: (user?: User | null) => {
    hasBenefit: boolean;
    isActive: boolean;
    isExpired: boolean;
    daysRemaining: number;
    hoursRemaining: number;
    expiresAtFormatted: string;
    benefit?: RepurchaseBenefit;
  };

  // Supabase & Database State
  isSupabaseActive: boolean;
  supabaseConfigured: boolean;

  // Real-time Cloud Save & Publish Methods for all tabs
  saveAllProductsToCloud: () => Promise<boolean>;
  saveAllOrdersToCloud: () => Promise<boolean>;
  saveAllFinancesToCloud: () => Promise<boolean>;
  saveAllEmployeesToCloud: () => Promise<boolean>;
  saveAllCouponsToCloud: () => Promise<boolean>;
  saveAllSettingsToCloud: (customSettings?: Partial<StoreSettings>) => Promise<boolean>;
  saveEverythingToCloud: () => Promise<boolean>;

  // Database Backup and Restore
  createDatabaseBackupPayload: () => BackupDataPayload;
  restoreAndDeployBackup: (
    backupData: BackupDataPayload,
    options?: {
      mode?: 'replace' | 'merge';
      onProgress?: (step: string, current: number, total: number) => void;
    }
  ) => Promise<{
    success: boolean;
    productsCount: number;
    ordersCount: number;
    message: string;
  }>;

  selectedCategory: ProductCategory;
  setSelectedCategory: (cat: ProductCategory) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;

  selectedProductDetail: Product | null;
  setSelectedProductDetail: (product: Product | null) => void;

  // Product Requests (Pedidos de cadastro pelo dono)
  productRequests: ProductRequest[];
  addProductRequest: (request: Omit<ProductRequest, 'id' | 'createdAt' | 'status'> & { status?: 'Pendente' | 'Aprovado' }) => Promise<ProductRequest>;
  approveProductRequest: (requestId: string) => Promise<Product | null>;
  deleteProductRequest: (requestId: string) => Promise<boolean>;
  getProductRequestShareUrl: () => string;

  currentView: 'store' | 'admin' | 'my-account' | 'checkout' | 'guide' | 'product-request' | 'benefits' | 'dosage-calculator' | 'diet-control';
  setCurrentView: (view: 'store' | 'admin' | 'my-account' | 'checkout' | 'guide' | 'product-request' | 'benefits' | 'dosage-calculator' | 'diet-control') => void;
  selectedCalculatorProduct: Product | null;
  setSelectedCalculatorProduct: (product: Product | null) => void;
  isAdminLoading: boolean;
  setIsAdminLoading: (loading: boolean) => void;

  activeNav: string;
  setActiveNav: (nav: string) => void;

  infoModal: 'about' | 'security' | 'contact' | null;
  setInfoModal: (modal: 'about' | 'security' | 'contact' | null) => void;

  toastMessage: string | null;
  showToast: (msg: string) => void;
}

/**
 * Synchronizes incoming products with the catalog:
 * - Excludes any product whose ID or canonical deduplication key is in deletedIds
 * - Guarantees official prices & metadata for items matching official catalog entries
 * - Eliminates duplicate products across IDs, names, and dosages
 * - Preserves complete official catalog while respecting user deletions and custom products
 */
export const mergeProductsWithCatalog = (
  incoming?: Product[] | null,
  deletedIds?: Set<string> | string[]
): Product[] => {
  const deletedSet = new Set<string>();
  if (deletedIds) {
    const arr = Array.isArray(deletedIds) ? deletedIds : Array.from(deletedIds);
    arr.forEach((id) => deletedSet.add(id));
  }
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem('peptide_deleted_product_ids');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          parsed.forEach((id) => deletedSet.add(id));
        }
      }
    } catch {}
  }

  // Official catalog reference map for canonical data & updated prices
  const officialById = new Map<string, Product>();
  const officialByKey = new Map<string, Product>();
  INITIAL_PRODUCTS.forEach((p) => {
    officialById.set(p.id, p);
    officialByKey.set(getProductDeduplicationKey(p.name, p.dosage), p);
  });

  const ID_ALIASES: Record<string, string> = {
    'prod-epithalon-10': 'prod-epithalon-10-cat',
    'prod-ghkcu-100': 'prod-ghk-cu-100',
    'prod-glow-70': 'prod-glow-70-cat',
    'prod-klow-80': 'prod-klow-80-cat',
    'prod-motsc-40': 'prod-mots-c-40mg',
    'prod-retratutida-60': 'prod-retratutide-60',
    'prod-selank-10': 'prod-selank-10mg',
    'prod-semax-10': 'prod-semax-10-cat',
    'prod-tesamorelin-10': 'prod-tesamorelin-10-cat',
  };

  const result: Product[] = [];
  const processedKeys = new Set<string>();

  // 1. Process incoming products (from Supabase or Storage)
  if (Array.isArray(incoming) && incoming.length > 0) {
    incoming.forEach((p) => {
      if (!p || !p.name) return;

      const targetId = ID_ALIASES[p.id] || p.id;
      const dedupeKey = getProductDeduplicationKey(p.name, p.dosage);

      // If marked as deleted, drop it immediately
      if (deletedSet.has(p.id) || deletedSet.has(targetId) || deletedSet.has(dedupeKey)) {
        return;
      }

      if (processedKeys.has(dedupeKey)) {
        return; // Already processed
      }
      processedKeys.add(dedupeKey);

      // Look for matching official catalog product to guarantee updated prices & styling
      const official =
        officialById.get(targetId) ||
        officialByKey.get(dedupeKey) ||
        findCanonicalCatalogProduct(p, INITIAL_PRODUCTS);

      if (official) {
        result.push({
          ...official,
          id: p.id || official.id,
          name: p.name || official.name,
          dosage: p.dosage || official.dosage,
          price: typeof p.price === 'number' && !isNaN(p.price) ? p.price : official.price,
          originalPrice: p.originalPrice !== undefined ? p.originalPrice : official.originalPrice,
          costPrice: typeof p.costPrice === 'number' && !isNaN(p.costPrice) ? p.costPrice : official.costPrice,
          stock: typeof p.stock === 'number' && !isNaN(p.stock) ? p.stock : official.stock,
          imageUrl: p.imageUrl || official.imageUrl,
          isPromotion: p.isPromotion !== undefined ? p.isPromotion : official.isPromotion,
          promotionDiscount: p.promotionDiscount !== undefined ? p.promotionDiscount : official.promotionDiscount,
          featured: p.featured !== undefined ? p.featured : official.featured,
          description: p.description || official.description,
        });
      } else {
        // Custom user product
        const lowerName = (p.name || '').toLowerCase();
        if (
          lowerName.includes('água bacteriostática') ||
          lowerName.includes('agua bacteriostatica') ||
          lowerName.includes('agua bac') ||
          lowerName.includes('água bac') ||
          lowerName.includes('ácido acético') ||
          lowerName.includes('acido acetico') ||
          lowerName.includes('ácido bac') ||
          lowerName.includes('acido bac') ||
          lowerName.includes('agua acetica') ||
          lowerName.includes('água acética')
        ) {
          result.push({ ...p, category: 'Insumos' });
        } else {
          result.push(p);
        }
      }
    });
  }

  // 1.5. Only fallback to localStorage if remote incoming was empty
  if ((!incoming || incoming.length === 0) && typeof window !== 'undefined') {
    try {
      const storedLocal = localStorage.getItem('peptide_products');
      if (storedLocal) {
        const parsedLocal: Product[] = JSON.parse(storedLocal);
        if (Array.isArray(parsedLocal)) {
          parsedLocal.forEach((lp) => {
            if (!lp || !lp.name) return;
            const targetId = ID_ALIASES[lp.id] || lp.id;
            const dedupeKey = getProductDeduplicationKey(lp.name, lp.dosage);
            if (deletedSet.has(lp.id) || deletedSet.has(targetId) || deletedSet.has(dedupeKey)) {
              return;
            }
            if (processedKeys.has(dedupeKey)) {
              return;
            }
            processedKeys.add(dedupeKey);
            result.push(lp);
          });
        }
      }
    } catch {}
  }

  // 2. Add any official catalog products that have not yet been added AND have not been deleted
  // This guarantees the complete official catalog is present even if database had a partial count
  INITIAL_PRODUCTS.forEach((official) => {
    const targetId = ID_ALIASES[official.id] || official.id;
    const dedupeKey = getProductDeduplicationKey(official.name, official.dosage);

    if (deletedSet.has(official.id) || deletedSet.has(targetId) || deletedSet.has(dedupeKey)) {
      return; // Explicitly deleted
    }

    if (processedKeys.has(dedupeKey)) {
      return; // Already supplied by incoming
    }

    processedKeys.add(dedupeKey);
    result.push(official);
  });

  return result;
};

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // --- Deleted Products Tracker (Tombstone set to guarantee persistence of deletions) ---
  const [deletedProductIds, setDeletedProductIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('peptide_deleted_product_ids');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });

  const deletedProductIdsRef = useRef<Set<string>>(new Set(deletedProductIds));
  useEffect(() => {
    deletedProductIdsRef.current = new Set(deletedProductIds);
  }, [deletedProductIds]);

  const getLatestDeletedSet = (): Set<string> => {
    const s = new Set<string>(deletedProductIdsRef.current);
    try {
      const saved = localStorage.getItem('peptide_deleted_product_ids');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          parsed.forEach((id) => s.add(id));
        }
      }
    } catch {}
    return s;
  };

  // --- Retry orders that were created but never confirmed by a database ---
  useEffect(() => {
    flushPendingOrderOutbox();
    const onVisible = () => {
      if (document.visibilityState === 'visible') flushPendingOrderOutbox();
    };
    window.addEventListener('online', flushPendingOrderOutbox);
    document.addEventListener('visibilitychange', onVisible);
    const interval = window.setInterval(flushPendingOrderOutbox, 30000);
    return () => {
      window.removeEventListener('online', flushPendingOrderOutbox);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(interval);
    };
  }, []);

  // --- Products State ---
  const [products, setProducts] = useState<Product[]>(() => {
    const CATALOG_VERSION = '2026-11-30-65p';
    try {
      const savedVersion = localStorage.getItem('peptide_catalog_version');
      if (savedVersion !== CATALOG_VERSION) {
        localStorage.setItem('peptide_catalog_version', CATALOG_VERSION);
        localStorage.removeItem('peptide_products');
        return mergeProductsWithCatalog(INITIAL_PRODUCTS);
      }
      const saved = localStorage.getItem('peptide_products');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return mergeProductsWithCatalog(parsed);
        }
      }
    } catch {}
    return mergeProductsWithCatalog(INITIAL_PRODUCTS);
  });

  useEffect(() => {
    localStorage.setItem('peptide_products', JSON.stringify(products));
  }, [products]);

  // Helper to extract a unique storage & Firestore key for a user
  const getUserKey = (user: User | null | undefined): string | null => {
    if (!user) return null;
    if (user.id) return user.id;
    if (user.email) return user.email.toLowerCase().trim().replace(/[^a-z0-9]/g, '_');
    return null;
  };

  // --- Cart State ---
  const [cart, setCart] = useState<CartItem[]>(() => {
    let saved = localStorage.getItem('peptide_cart');

    // If a logged-in user is already cached in localStorage, check their user-specific cart first
    try {
      const savedUserStr = localStorage.getItem('peptide_user');
      if (savedUserStr) {
        const parsedUser = JSON.parse(savedUserStr);
        const uKey = parsedUser?.id || (parsedUser?.email ? parsedUser.email.toLowerCase().trim().replace(/[^a-z0-9]/g, '_') : null);
        if (uKey) {
          const userSavedCart = localStorage.getItem(`peptide_cart_${uKey}`);
          if (userSavedCart && userSavedCart !== '[]') {
            saved = userSavedCart;
          } else if (Array.isArray(parsedUser?.savedCart) && parsedUser.savedCart.length > 0) {
            saved = JSON.stringify(parsedUser.savedCart);
          }
        }
      }
    } catch {}

    if (!saved || saved === '[]') {
      saved = localStorage.getItem('peptide_cart_backup');
    }
    if (!saved) return [];
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const valid = parsed.filter(
          (item) => item && item.product && typeof item.product.price === 'number'
        );
        let currentProds = INITIAL_PRODUCTS;
        try {
          const savedProds = localStorage.getItem('peptide_products');
          if (savedProds) {
            const parsedProds = JSON.parse(savedProds);
            if (Array.isArray(parsedProds) && parsedProds.length > 0) {
              currentProds = parsedProds;
            }
          }
        } catch {}
        return sanitizeOrderItems(valid, currentProds);
      }
      return [];
    } catch {
      return [];
    }
  });

  const [isCartOpen, setIsCartOpen] = useState(false);

  // --- User & Auth State ---
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    const saved = localStorage.getItem('peptide_user');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed?.email?.toLowerCase() === 'khevineoliveira@gmail.com' && parsed?.role === 'ADMIN') {
          return { ...parsed, isMaster: true };
        }
        return parsed;
      } catch {
        return null;
      }
    }
    return null;
  });

  const [isAuthOpen, setIsAuthOpen] = useState(false);

  // Security: Brute-force prevention and login rate-limiting refs
  const failedAttemptsRef = useRef<number>(0);
  const lockoutUntilRef = useRef<number | null>(null);

  useEffect(() => {
    if (currentUser) {
      localStorage.setItem('peptide_user', JSON.stringify(currentUser));
    } else {
      localStorage.removeItem('peptide_user');
    }
  }, [currentUser]);

  // Persist cart to localStorage and continuously save to logged-in user's account in Firestore
  useEffect(() => {
    try {
      const cartJson = JSON.stringify(cart);
      localStorage.setItem('peptide_cart', cartJson);
      localStorage.setItem('peptide_cart_backup', cartJson);

      const userKey = getUserKey(currentUser);
      if (userKey) {
        localStorage.setItem(`peptide_cart_${userKey}`, cartJson);

        // Debounced sync to Firestore cloud storage so it's permanently stored on their account
        const timer = setTimeout(async () => {
          try {
            await setDoc(
              doc(db, 'userCarts', userKey),
              cleanUndefinedForFirestore({
                userId: currentUser?.id || userKey,
                userEmail: currentUser?.email || '',
                items: cart,
                updatedAt: new Date().toISOString(),
              }),
              { merge: true }
            );

            if (currentUser?.id) {
              await setDoc(
                doc(db, 'users', currentUser.id),
                cleanUndefinedForFirestore({
                  savedCart: cart,
                  cartUpdatedAt: new Date().toISOString(),
                }),
                { merge: true }
              );
            }
          } catch (cloudErr) {
            console.warn('Note: Could not sync cart to cloud Firestore:', cloudErr);
          }
        }, 500);

        return () => clearTimeout(timer);
      }
    } catch (e) {
      console.error('Error saving cart to storage:', e);
    }
  }, [cart, currentUser]);

  // Track previous user to detect when a user logs in or switches account, and recover their saved cart
  const prevUserKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const currentKey = getUserKey(currentUser);
    const prevKey = prevUserKeyRef.current;
    prevUserKeyRef.current = currentKey;

    // Trigger only when user actually logs in or switches user
    if (currentKey && currentKey !== prevKey) {
      const syncUserCartOnLogin = async () => {
        try {
          let userCloudItems: CartItem[] = [];

          // 1. Check if user already had a savedCart in currentUser object
          if (Array.isArray(currentUser?.savedCart) && currentUser.savedCart.length > 0) {
            userCloudItems = currentUser.savedCart;
          }

          // 2. Check localStorage for this user
          const localUserCart = localStorage.getItem(`peptide_cart_${currentKey}`);
          if (localUserCart) {
            try {
              const parsed = JSON.parse(localUserCart);
              if (Array.isArray(parsed) && parsed.length > 0 && userCloudItems.length === 0) {
                userCloudItems = parsed;
              }
            } catch {}
          }

          // 3. Fetch from Firestore userCarts collection or users collection
          try {
            const cartDocSnap = await getDoc(doc(db, 'userCarts', currentKey));
            if (cartDocSnap.exists()) {
              const data = cartDocSnap.data();
              if (Array.isArray(data?.items) && data.items.length > 0) {
                userCloudItems = data.items;
              }
            } else if (currentUser?.id) {
              const userSnap = await getDoc(doc(db, 'users', currentUser.id));
              if (userSnap.exists()) {
                const uData = userSnap.data();
                if (Array.isArray(uData?.savedCart) && uData.savedCart.length > 0) {
                  userCloudItems = uData.savedCart;
                }
              }
            }
          } catch (cloudErr) {
            console.warn('Could not fetch cloud cart for user:', cloudErr);
          }

          // 4. Smart Merge: Keep any items added while browsing, merge with cloud items
          setCart((currentLocalCart) => {
            if (userCloudItems.length === 0) {
              // User had no cloud cart yet: save their current guest items to their account!
              if (currentLocalCart.length > 0) {
                localStorage.setItem(`peptide_cart_${currentKey}`, JSON.stringify(currentLocalCart));
              }
              return currentLocalCart;
            }

            const map = new Map<string, CartItem>();

            // Account saved items first
            userCloudItems.forEach((item) => {
              if (item && item.product && typeof item.product.price === 'number') {
                const key = getProductDeduplicationKey(item.product.name, item.product.dosage) || item.product.id;
                map.set(key, { ...item });
              }
            });

            // Merge items already in bag before logging in
            currentLocalCart.forEach((item) => {
              if (item && item.product && typeof item.product.price === 'number') {
                const key = getProductDeduplicationKey(item.product.name, item.product.dosage) || item.product.id;
                const existing = map.get(key);
                if (existing) {
                  map.set(key, {
                    ...existing,
                    quantity: Math.max(existing.quantity, item.quantity),
                  });
                } else {
                  map.set(key, { ...item });
                }
              }
            });

            const merged = sanitizeOrderItems(Array.from(map.values()), products);
            if (merged.length > 0) {
              showToast(`🛒 Seu carrinho com ${merged.length} ${merged.length === 1 ? 'item' : 'itens'} foi recuperado e sincronizado com a sua conta!`);
            }
            return merged;
          });
        } catch (err) {
          console.error('Error syncing cart on login:', err);
        }
      };

      syncUserCartOnLogin();
    }
  }, [currentUser, products]);

  // Sync cart across browser tabs to prevent loss or overwrite
  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'peptide_cart' && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (Array.isArray(parsed)) {
            setCart(sanitizeOrderItems(parsed, products));
          }
        } catch {}
      }
    };
    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, [products]);

  // --- Supabase & Database Config State ---
  const [supabaseConfigured, setSupabaseConfigured] = useState<boolean>(() => isSupabaseConfigured());
  const [isSupabaseActive, setIsSupabaseActive] = useState<boolean>(() => isSupabaseConfigured());

  // --- Real-time Sync (Supabase PostgreSQL + Firestore Fallback) ---
  useEffect(() => {
    let supabaseChannel: any = null;
    const supabase = getSupabaseClient();

    // Products are read from Supabase first. When Supabase is not configured
    // (missing VITE_SUPABASE_ANON_KEY on the deploy) or the query fails, read the
    // Firestore copy so products saved there still show up in the store/panel.
    const loadProductsFromFirestore = async () => {
      try {
        const snap = await getDocs(collection(db, 'products'));
        if (snap.empty) return;
        const list: Product[] = [];
        snap.forEach((d) => list.push({ ...(d.data() as Product), id: d.id }));
        setProducts((prev) => {
          const byId = new Map<string, Product>();
          prev.forEach((p) => byId.set(p.id, p));
          list.forEach((p) => byId.set(p.id, { ...byId.get(p.id), ...p }));
          const merged = mergeProductsWithCatalog(Array.from(byId.values()), getLatestDeletedSet());
          localStorage.setItem('peptide_products', JSON.stringify(merged));
          return merged;
        });
      } catch (e) {
        console.error('Erro ao carregar produtos do Firestore:', e);
      }
    };
    if (!supabase || !isSupabaseConfigured()) {
      loadProductsFromFirestore();
    }

    if (supabase && isSupabaseConfigured()) {
      setIsSupabaseActive(true);
      setSupabaseConfigured(true);

      // 1. Initial Fetch from Supabase (PRIMARY DATABASE FOR PRODUCTS)
      const fetchSupabaseData = async () => {
        try {
          const currentDeleted = getLatestDeletedSet();

          // Fetch Products from Supabase (Primary Database)
          const { data: prodData, error: prodErr } = await supabase.from('products').select('*');
          if (prodErr) {
            console.error('Erro ao carregar produtos do Supabase, usando Firestore:', prodErr.message);
            loadProductsFromFirestore();
          }
          if (!prodErr && prodData) {
            const mapped = prodData.map(mapDBToProduct);
            const merged = mergeProductsWithCatalog(mapped, currentDeleted);
            setProducts(merged);
            localStorage.setItem('peptide_products', JSON.stringify(merged));

            // Auto-populate full catalog in Supabase if database has fewer items than catalog
            if (prodData.length < merged.length) {
              const dbProds = merged.map(mapProductToDB);
              await supabase.from('products').upsert(dbProds);
              console.log(`Auto-seeded ${dbProds.length} products to Supabase PostgreSQL (Primary DB)!`);
            }

            // Ensure any deleted items are deleted from Supabase
            if (currentDeleted.size > 0) {
              const delArray = Array.from(currentDeleted);
              await supabase.from('products').delete().in('id', delArray);
            }
          }

          // Fetch Employees
          const { data: empData, error: empErr } = await supabase.from('employees').select('*');
          if (!empErr && empData) {
            if (empData.length === 0) {
              const dbEmps = INITIAL_EMPLOYEES.map(mapEmployeeToDB);
              await supabase.from('employees').insert(dbEmps);
            } else {
              const mapped = empData.map(mapDBToEmployee);
              setEmployees(mapped);
              localStorage.setItem('peptide_employees', JSON.stringify(mapped));
            }
          }

          // Fetch Coupons
          const { data: coupData, error: coupErr } = await supabase.from('coupons').select('*');
          if (!coupErr && coupData) {
            if (coupData.length === 0) {
              const dbCoups = INITIAL_COUPONS.map(mapCouponToDB);
              await supabase.from('coupons').insert(dbCoups);
            } else {
              const mapped = coupData.map(mapDBToCoupon);
              setCoupons(mapped);
              localStorage.setItem('peptide_coupons', JSON.stringify(mapped));
            }
          }

          // Fetch Store Settings
          const { data: settData, error: settErr } = await supabase.from('store_settings').select('*').eq('id', 'config').maybeSingle();
          if (!settErr && settData) {
            const mapped = mapDBToSettings(settData);
            let needsSupabaseUpdate = false;
            if (!mapped.storeName || mapped.storeName.toUpperCase().includes('PEPTIDE IMPORTS') || mapped.storeName === 'PEPTIDE IMPORTS FARMA' || mapped.storeName === 'Peptide Imports Farma') {
              mapped.storeName = 'Glow Slim Peptide';
              needsSupabaseUpdate = true;
            }
            const sbDigits = (mapped.whatsappNumber || '').replace(/\D/g, '');
            const alreadyMigratedSb = localStorage.getItem('peptide_wa_migrated_v2') === '1';
            if (!sbDigits || sbDigits === '5511993456789' || (!alreadyMigratedSb && sbDigits !== OFFICIAL_WHATSAPP_NUMBER)) {
              mapped.whatsappNumber = OFFICIAL_WHATSAPP_NUMBER;
              mapped.whatsappDisplay = OFFICIAL_WHATSAPP_DISPLAY;
              needsSupabaseUpdate = true;
            }
            localStorage.setItem('peptide_wa_migrated_v2', '1');
            if (needsSupabaseUpdate) {
              await supabase.from('store_settings').upsert(mapSettingsToDB({ ...INITIAL_SETTINGS, ...mapped }));
            }
            setStoreSettings((prev) => ({
              ...INITIAL_SETTINGS,
              ...prev,
              ...mapped,
              whatsappVersion: WHATSAPP_MIGRATION_VERSION,
              purchasesSuspended: settData.purchases_suspended !== undefined && settData.purchases_suspended !== null
                ? Boolean(settData.purchases_suspended)
                : Boolean(prev.purchasesSuspended),
            }));
          } else if (!settData) {
            await supabase.from('store_settings').upsert(mapSettingsToDB(INITIAL_SETTINGS));
          }

          // Fetch Orders and Closed Orders from Supabase
          const { data: ordData, error: ordErr } = await supabase.from('orders').select('*').order('created_at', { ascending: false });
          
          // Automatically migrate any closed orders still in 'orders' table to 'closed_orders' table
          if (ordData && ordData.length > 0) {
            const closedInActive = ordData.filter((o: any) => o.is_closed || o.isClosed || o.closed_at || o.closedAt);
            if (closedInActive.length > 0) {
              supabase.from('closed_orders').upsert(closedInActive).then(({ error: upErr }) => {
                if (!upErr) {
                  const idsToRemove = closedInActive.map((o: any) => o.id);
                  supabase.from('orders').delete().in('id', idsToRemove).then(({ error: delErr }) => {
                    if (!delErr) console.log(`Migrated ${closedInActive.length} closed orders from 'orders' to 'closed_orders' table successfully!`);
                  });
                }
              });
            }
          }

          const { data: closedOrdData, error: closedOrdErr } = await supabase.from('closed_orders').select('*').order('created_at', { ascending: false });
          
          const combinedOrdRaw = [
            ...(ordData || []),
            ...(closedOrdData || [])
          ];

          if (!ordErr || !closedOrdErr) {
            const mapped = combinedOrdRaw.map(mapDBToOrder).filter((o) => !isBlacklistedOrder(o));
            setOrders((prev) => {
              const orderMap = new Map<string, Order>();
              // 1. Keep all existing orders currently in memory / localStorage
              prev.forEach((o) => {
                if (!isBlacklistedOrder(o)) {
                  const k = o.id || `${o.orderNumber}_${o.createdAt || ''}`;
                  if (k) orderMap.set(k, o);
                }
              });
              // 2. Incorporate Supabase orders as primary truth
              mapped.forEach((o) => {
                if (!isBlacklistedOrder(o)) {
                  const k = o.id || `${o.orderNumber}_${o.createdAt || ''}`;
                  if (k) {
                    const existing = orderMap.get(k);
                    orderMap.set(k, existing ? mergeOrderHelper(existing, o) : o);
                  }
                }
              });
              const merged = Array.from(orderMap.values()).filter((o) => !isBlacklistedOrder(o));
              merged.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
              localStorage.setItem('peptide_orders', JSON.stringify(merged));

              // 3. Primary sync: if there are any existing active orders not yet in Supabase, upload them immediately
              const activeMapped = ordData || [];
              if (merged.filter(o => !o.isClosed && !o.closedAt).length > activeMapped.length) {
                const missingForSupabase = merged
                  .filter((o) => !o.isClosed && !o.closedAt && !activeMapped.some((so: any) => (so.id && so.id === o.id) || (so.order_number && so.order_number === o.orderNumber)))
                  .map(mapOrderToDB);
                if (missingForSupabase.length > 0) {
                  supabase.from('orders').upsert(missingForSupabase).then(({ error: upErr }) => {
                    if (upErr) console.warn('Supabase missing orders replication note:', upErr.message);
                    else console.log(`Auto-seeded ${missingForSupabase.length} existing active orders to Supabase!`);
                  });
                }
              }

              return merged;
            });
          }

          // Fetch Financial Transactions (Always merge to prevent truncating history)
          const { data: finData, error: finErr } = await supabase.from('financial_transactions').select('*').order('date', { ascending: false });
          if (!finErr && finData) {
            const mapped = finData.map(mapDBToFin);
            setFinancialTransactions((prev) => {
              const finMap = new Map<string, FinancialTransaction>();
              prev.forEach((t) => finMap.set(t.id, t));
              mapped.forEach((t) => {
                const existing = finMap.get(t.id);
                finMap.set(t.id, { ...existing, ...t });
              });
              const merged = Array.from(finMap.values());
              merged.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
              localStorage.setItem('peptide_finances', JSON.stringify(merged));
              return merged;
            });
          }
        } catch (e) {
          console.log('Error initializing Supabase sync:', e);
        }
      };

      fetchSupabaseData();

      // 2. Real-time Subscriptions with Supabase Channels
      try {
        supabaseChannel = supabase
          .channel('peptide_realtime_channel')
          .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, async (payload: any) => {
            const currentDeleted = getLatestDeletedSet();
            // Immediate optimistic handling if product was deleted on remote
            if (payload?.eventType === 'DELETE' && payload.old?.id) {
              const deletedId = payload.old.id;
              setProducts((prev) => prev.filter((p) => p.id !== deletedId));
              return;
            }
            const { data } = await supabase.from('products').select('*');
            if (data) {
              const mapped = data.map(mapDBToProduct);
              const merged = mergeProductsWithCatalog(mapped, currentDeleted);
              setProducts(merged);
              localStorage.setItem('peptide_products', JSON.stringify(merged));
            }
          })
          .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, async () => {
            const { data } = await supabase.from('orders').select('*').order('created_at', { ascending: false });
            if (data) {
              const mapped = data.map(mapDBToOrder).filter((o) => !isBlacklistedOrder(o));
              setOrders((prev) => {
                const orderMap = new Map<string, Order>();
                prev.forEach((o) => {
                  if (!isBlacklistedOrder(o)) {
                    const k = o.id || `${o.orderNumber}_${o.createdAt || ''}`;
                    if (k) orderMap.set(k, o);
                  }
                });
                mapped.forEach((o) => {
                  if (!isBlacklistedOrder(o)) {
                    const k = o.id || `${o.orderNumber}_${o.createdAt || ''}`;
                    if (k) {
                      const existing = orderMap.get(k);
                      orderMap.set(k, existing ? mergeOrderHelper(existing, o) : o);
                    }
                  }
                });
                const merged = Array.from(orderMap.values()).filter((o) => !isBlacklistedOrder(o));
                merged.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
                localStorage.setItem('peptide_orders', JSON.stringify(merged));
                return merged;
              });
            }
          })
          .on('postgres_changes', { event: '*', schema: 'public', table: 'coupons' }, async () => {
            const { data } = await supabase.from('coupons').select('*');
            if (data) {
              const mapped = data.map(mapDBToCoupon);
              setCoupons(mapped);
              localStorage.setItem('peptide_coupons', JSON.stringify(mapped));
            }
          })
          .on('postgres_changes', { event: '*', schema: 'public', table: 'employees' }, async () => {
            const { data } = await supabase.from('employees').select('*');
            if (data) {
              const mapped = data.map(mapDBToEmployee);
              setEmployees(mapped);
              localStorage.setItem('peptide_employees', JSON.stringify(mapped));
            }
          })
          .on('postgres_changes', { event: '*', schema: 'public', table: 'financial_transactions' }, async () => {
            const { data } = await supabase.from('financial_transactions').select('*').order('date', { ascending: false });
            if (data) {
              const mapped = data.map(mapDBToFin);
              setFinancialTransactions(mapped);
              localStorage.setItem('peptide_finances', JSON.stringify(mapped));
            }
          })
          .on('postgres_changes', { event: '*', schema: 'public', table: 'store_settings' }, async () => {
            const { data } = await supabase.from('store_settings').select('*').eq('id', 'config').maybeSingle();
            if (data) {
              const mapped = mapDBToSettings(data);
              const digits = (mapped.whatsappNumber || '').replace(/\D/g, '');
              if (!digits || digits === '5511993456789') {
                mapped.whatsappNumber = OFFICIAL_WHATSAPP_NUMBER;
                mapped.whatsappDisplay = OFFICIAL_WHATSAPP_DISPLAY;
              }
              setStoreSettings((prev) => ({ ...prev, ...mapped, whatsappVersion: WHATSAPP_MIGRATION_VERSION }));
            }
          })
          .subscribe();
      } catch (err) {
        console.log('Supabase realtime error:', err);
      }
    }

    // 3. Firestore fallback sync (keeping backup active)
    let unsubEmployees: any;
    let unsubCoupons: any;
    let unsubSettings: any;
    let unsubOrders: any;
    let unsubFinances: any;
    let unsubProductRequests: any;

    try {
      unsubProductRequests = onSnapshot(collection(db, 'productRequests'), (snapshot) => {
        if (!snapshot.empty) {
          const list: ProductRequest[] = [];
          snapshot.forEach((d) => list.push({ ...(d.data() as ProductRequest), id: d.id }));
          list.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
          setProductRequests(list);
          localStorage.setItem('peptide_product_requests', JSON.stringify(list));
        }
      }, () => {});
      // Firestore deleted_products settings sync across sessions
      onSnapshot(doc(db, 'settings', 'deleted_products'), (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (Array.isArray(data?.ids)) {
            // Firestore is authoritative. Merging with the local list kept stale
            // tombstones forever, hiding products that were re-created later.
            const remoteIds: string[] = Array.from(new Set(data.ids as string[]));
            deletedProductIdsRef.current = new Set(remoteIds);
            localStorage.setItem('peptide_deleted_product_ids', JSON.stringify(remoteIds));
            setDeletedProductIds(remoteIds);
          }
        }
      }, () => {});

      // Note: Products are managed primarily by Supabase PostgreSQL to prevent overwriting
      // catalog state with partial Firestore documents.

      unsubEmployees = onSnapshot(collection(db, 'employees'), async (snapshot) => {
        if (!snapshot.empty) {
          const list: Employee[] = [];
          snapshot.forEach((d) => list.push({ ...(d.data() as Employee), id: d.id }));
          setEmployees((prev) => (isSupabaseConfigured() && prev.length > 0 ? prev : list));
          localStorage.setItem('peptide_employees', JSON.stringify(list));
        }
      }, () => {});

      unsubCoupons = onSnapshot(collection(db, 'coupons'), async (snapshot) => {
        if (!snapshot.empty) {
          const list: Coupon[] = [];
          snapshot.forEach((d) => list.push({ ...(d.data() as Coupon), id: d.id }));
          setCoupons((prev) => (isSupabaseConfigured() && prev.length > 0 ? prev : list));
          localStorage.setItem('peptide_coupons', JSON.stringify(list));
        }
      }, () => {});

      // Direct initial hydration of settings from Firebase Firestore
      let whatsappMigratedInFirestore = false;
      const syncMigratedWhatsAppToFirestore = (raw: StoreSettings) => {
        if (whatsappMigratedInFirestore) return;
        const digits = (raw.whatsappNumber || '').replace(/\D/g, '');
        if (raw.whatsappVersion !== WHATSAPP_MIGRATION_VERSION || !digits || digits === '5511993456789') {
          whatsappMigratedInFirestore = true;
          setDoc(
            doc(db, 'settings', 'config'),
            {
              whatsappNumber: OFFICIAL_WHATSAPP_NUMBER,
              whatsappDisplay: OFFICIAL_WHATSAPP_DISPLAY,
              whatsappVersion: WHATSAPP_MIGRATION_VERSION,
            },
            { merge: true }
          ).catch(() => {});
        }
      };

      getDoc(doc(db, 'settings', 'config'))
        .then((docSnap) => {
          if (docSnap.exists()) {
            const data = docSnap.data() as StoreSettings;
            syncMigratedWhatsAppToFirestore(data);
            setStoreSettings((prev) => {
              const merged: StoreSettings = normalizeStoreWhatsApp({
                ...INITIAL_SETTINGS,
                ...prev,
                ...data,
                purchasesSuspended: data.purchasesSuspended !== undefined ? Boolean(data.purchasesSuspended) : Boolean(prev.purchasesSuspended),
                suspensionTitle: data.suspensionTitle || prev.suspensionTitle || INITIAL_SETTINGS.suspensionTitle,
                suspensionMessage: data.suspensionMessage || prev.suspensionMessage || INITIAL_SETTINGS.suspensionMessage,
                suspensionEstimatedReturn: data.suspensionEstimatedReturn || prev.suspensionEstimatedReturn || INITIAL_SETTINGS.suspensionEstimatedReturn,
                deliveryFee: typeof data.deliveryFee === 'number' ? data.deliveryFee : prev.deliveryFee,
              });
              localStorage.setItem('peptide_settings', JSON.stringify(merged));
              return merged;
            });
          }
        })
        .catch(() => {});

      unsubSettings = onSnapshot(doc(db, 'settings', 'config'), async (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data() as StoreSettings;
          syncMigratedWhatsAppToFirestore(data);
          setStoreSettings((prev) => {
            const merged: StoreSettings = normalizeStoreWhatsApp({
              ...INITIAL_SETTINGS,
              ...prev,
              ...data,
              purchasesSuspended: data.purchasesSuspended !== undefined ? Boolean(data.purchasesSuspended) : Boolean(prev.purchasesSuspended),
              suspensionTitle: data.suspensionTitle || prev.suspensionTitle || INITIAL_SETTINGS.suspensionTitle,
              suspensionMessage: data.suspensionMessage || prev.suspensionMessage || INITIAL_SETTINGS.suspensionMessage,
              suspensionEstimatedReturn: data.suspensionEstimatedReturn || prev.suspensionEstimatedReturn || INITIAL_SETTINGS.suspensionEstimatedReturn,
              deliveryFee: typeof data.deliveryFee === 'number' ? data.deliveryFee : prev.deliveryFee,
            });
            localStorage.setItem('peptide_settings', JSON.stringify(merged));
            return merged;
          });
        } else {
          try {
            const current = localStorage.getItem('peptide_settings');
            const toSave = normalizeStoreWhatsApp(current ? JSON.parse(current) : INITIAL_SETTINGS);
            await setDoc(doc(db, 'settings', 'config'), cleanUndefinedForFirestore(toSave), { merge: true });
          } catch (e) {
            console.log('Error initializing settings in Firestore:', e);
          }
        }
      }, () => {});

      unsubOrders = onSnapshot(collection(db, 'orders'), (snapshot) => {
        const list: Order[] = [];
        snapshot.forEach((d) => {
          const o = { ...(d.data() as Order), id: d.id };
          if (!isBlacklistedOrder(o)) {
            list.push(o);
          }
        });
        
        list.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

        // FIRESTORE IS THE GUARANTEED AUTHORITY FOR ORDER STATUS:
        setOrders((prev) => {
          const orderMap = new Map<string, Order>();
          // 1. Seed current orders in memory
          prev.forEach((o) => {
            if (!isBlacklistedOrder(o)) {
              const k = o.id || `${o.orderNumber}_${o.createdAt || ''}`;
              if (k) orderMap.set(k, o);
            }
          });

          // 2. Apply Firestore updates: merge directly into existing orders so status changes from Firebase ALWAYS take effect!
          list.forEach((firestoreOrder) => {
            if (!isBlacklistedOrder(firestoreOrder)) {
              const k = firestoreOrder.id || `${firestoreOrder.orderNumber}_${firestoreOrder.createdAt || ''}`;
              if (k) {
                const existing = orderMap.get(k);
                if (existing) {
                  // Merge with Firestore order taking precedence on status and clearance
                  orderMap.set(k, mergeOrderHelper(existing, firestoreOrder));
                } else {
                  orderMap.set(k, firestoreOrder);
                }
              }
            }
          });

          const merged = Array.from(orderMap.values()).filter((o) => !isBlacklistedOrder(o));
          merged.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
          localStorage.setItem('peptide_orders', JSON.stringify(merged));
          return merged;
        });

        // If Supabase is active, ensure sync
        const supabaseClient = getSupabaseClient();
        if (supabaseClient && isSupabaseConfigured() && list.length > 0) {
          const dbOrders = list.map(mapOrderToDB);
          supabaseClient.from('orders').upsert(dbOrders).then(({ error: upErr }) => {
            if (upErr) console.warn('Supabase auto-replicate note:', upErr.message);
          });
        }
      }, (error) => {
        console.warn('Firestore orders sync note:', error);
      });

      unsubFinances = onSnapshot(collection(db, 'financialTransactions'), (snapshot) => {
        const list: FinancialTransaction[] = [];
        snapshot.forEach((d) => {
          const t = { ...(d.data() as FinancialTransaction), id: d.id };
          if (!isBlacklistedTx(t)) {
            list.push(t);
          }
        });
        list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        setFinancialTransactions((prev) => (isSupabaseConfigured() && prev.length > 0 ? prev : list));
        localStorage.setItem('peptide_finances', JSON.stringify(list));
      }, () => {});
    } catch (err) {
      console.log('Firestore realtime listeners fallback mode:', err);
    }

    return () => {
      if (supabaseChannel) {
        supabase?.removeChannel(supabaseChannel);
      }
      unsubEmployees?.();
      unsubCoupons?.();
      unsubSettings?.();
      unsubOrders?.();
      unsubFinances?.();
      unsubProductRequests?.();
    };
  }, [currentUser?.role]);

  // --- Orders State (Real Data connected to Firestore, starting from zero) ---
  const [orders, setOrders] = useState<Order[]>(() => {
    const saved = localStorage.getItem('peptide_orders');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed
            .filter((o) => !isBlacklistedOrder(o))
            .map((o) => {
              const isPaid = o.status === 'Pago' || o.status === 'Entregue' || o.status === 'Enviado';
              if (isPaid && !o.clearedManuallyAt) {
                return {
                  ...o,
                  clearedManuallyAt: new Date(o.createdAt || Date.now()).toLocaleString('pt-BR'),
                  clearedBy: o.clearedBy || 'Administrador',
                };
              }
              return o;
            });
        }
      } catch {
        return [];
      }
    }
    return [];
  });

  useEffect(() => {
    localStorage.setItem('peptide_orders', JSON.stringify(orders));
  }, [orders]);

  // --- Cash Register Sessions (Caixas Fechados) State ---
  const [cashRegisterSessions, setCashRegisterSessions] = useState<CashRegisterSession[]>(() => {
    const saved = localStorage.getItem('peptide_cash_sessions');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      } catch {}
    }
    return [];
  });

  useEffect(() => {
    localStorage.setItem('peptide_cash_sessions', JSON.stringify(cashRegisterSessions));
  }, [cashRegisterSessions]);

  // Load cash sessions saved in Firestore (closures made on other devices/browsers) and merge by id
  useEffect(() => {
    getDoc(doc(db, 'settings', 'cash_sessions'))
      .then((snap) => {
        const remote = snap.exists() ? (snap.data()?.sessions as CashRegisterSession[] | undefined) : undefined;
        if (!Array.isArray(remote) || remote.length === 0) return;
        setCashRegisterSessions((prev) => {
          const byId = new Map<string, CashRegisterSession>();
          remote.forEach((s) => s?.id && byId.set(s.id, s));
          prev.forEach((s) => s?.id && byId.set(s.id, s));
          return Array.from(byId.values()).sort(
            (a, b) => (new Date(b.closedAt).getTime() || 0) - (new Date(a.closedAt).getTime() || 0)
          );
        });
      })
      .catch(() => {});
  }, []);

  // --- Reopened Cash Register Sessions (Caixas Reabertos) State ---
  const [reopenedCashSessions, setReopenedCashSessions] = useState<CashRegisterSession[]>(() => {
    const saved = localStorage.getItem('peptide_reopened_sessions');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      } catch {}
    }
    return [];
  });

  useEffect(() => {
    localStorage.setItem('peptide_reopened_sessions', JSON.stringify(reopenedCashSessions));
  }, [reopenedCashSessions]);

  useEffect(() => {
    getDoc(doc(db, 'settings', 'reopened_sessions'))
      .then((snap) => {
        const remote = snap.exists() ? (snap.data()?.sessions as CashRegisterSession[] | undefined) : undefined;
        if (!Array.isArray(remote) || remote.length === 0) return;
        setReopenedCashSessions((prev) => {
          const byId = new Map<string, CashRegisterSession>();
          remote.forEach((s) => s?.id && byId.set(s.id, s));
          prev.forEach((s) => s?.id && byId.set(s.id, s));
          return Array.from(byId.values()).sort(
            (a, b) => (new Date(b.reopenedAt || b.closedAt).getTime() || 0) - (new Date(a.reopenedAt || a.closedAt).getTime() || 0)
          );
        });
      })
      .catch(() => {});
  }, []);

  // --- Financial State (Real Data connected to Firestore, starting from zero) ---
  const [financialTransactions, setFinancialTransactions] = useState<FinancialTransaction[]>(() => {
    const saved = localStorage.getItem('peptide_finances');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.filter((t) => !isBlacklistedTx(t));
        }
      } catch {
        return [];
      }
    }
    return [];
  });

  useEffect(() => {
    localStorage.setItem('peptide_finances', JSON.stringify(financialTransactions));
  }, [financialTransactions]);


  // --- Employees / Staff State ---
  const [employees, setEmployees] = useState<Employee[]>(() => {
    const saved = localStorage.getItem('peptide_employees');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          // Remove old mock/demo employees
          const cleaned = parsed.filter(
            (e: Employee) => {
              if (!e) return false;
              const empId = e.id || '';
              const empEmail = (e.email || '').toLowerCase();
              return (
                !['emp-1', 'emp-2', 'emp-3'].includes(empId) &&
                !['juliana@peptideimports.com.br', 'rafael.estoque@peptideimports.com.br', 'beatriz.vendas@peptideimports.com.br'].includes(empEmail)
              );
            }
          );
          return cleaned;
        }
      } catch {
        return [];
      }
    }
    return INITIAL_EMPLOYEES;
  });

  useEffect(() => {
    if (currentUser?.role === 'ADMIN') {
      localStorage.setItem('peptide_employees', JSON.stringify(employees));
    }
  }, [employees, currentUser?.role]);

  // --- Store Settings State ---
  const [storeSettings, setStoreSettings] = useState<StoreSettings>(() => {
    const saved = localStorage.getItem('peptide_settings');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (!parsed.storeName || parsed.storeName.toUpperCase().includes('PEPTIDE IMPORTS') || parsed.storeName === 'PEPTIDE IMPORTS FARMA' || parsed.storeName === 'Peptide Imports Farma') {
          parsed.storeName = 'Glow Slim Peptide';
        }
        if (!parsed.heroTitle || parsed.heroTitle === 'PEPTÍDEOS') {
          parsed.heroTitle = 'GLOW SLIM';
        }
        if (!parsed.heroSubtitle || parsed.heroSubtitle === 'IMPORTADOS') {
          parsed.heroSubtitle = 'PEPTIDE';
        }
        return normalizeStoreWhatsApp({
          ...INITIAL_SETTINGS,
          ...parsed,
          deliveryFee: typeof parsed.deliveryFee === 'number' && parsed.deliveryFee !== 100 ? parsed.deliveryFee : 0.00,
        });
      } catch {
        return { ...INITIAL_SETTINGS, deliveryFee: 0.00 };
      }
    }
    return { ...INITIAL_SETTINGS, deliveryFee: 0.00 };
  });

  useEffect(() => {
    localStorage.setItem('peptide_settings', JSON.stringify(storeSettings));
  }, [storeSettings]);

  // --- Coupons State ---
  const [coupons, setCoupons] = useState<Coupon[]>(() => {
    const saved = localStorage.getItem('peptide_coupons');
    return saved ? JSON.parse(saved) : INITIAL_COUPONS;
  });

  const [appliedCoupon, setAppliedCoupon] = useState<Coupon | null>(null);

  useEffect(() => {
    localStorage.setItem('peptide_coupons', JSON.stringify(coupons));
  }, [coupons]);

  // --- Product Requests State (Solicitações de Cadastro de Produtos pelo Dono) ---
  const [productRequests, setProductRequests] = useState<ProductRequest[]>(() => {
    const saved = localStorage.getItem('peptide_product_requests');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      } catch {}
    }
    return [];
  });

  useEffect(() => {
    localStorage.setItem('peptide_product_requests', JSON.stringify(productRequests));
  }, [productRequests]);

  // --- Navigation & UI State ---
  const [selectedCategory, setSelectedCategory] = useState<ProductCategory>('Todos');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProductDetail, setSelectedProductDetail] = useState<Product | null>(null);
  const [selectedCalculatorProduct, setSelectedCalculatorProduct] = useState<Product | null>(null);
  const [currentView, setCurrentViewState] = useState<'store' | 'admin' | 'my-account' | 'checkout' | 'guide' | 'product-request' | 'benefits' | 'dosage-calculator' | 'diet-control'>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const page = (params.get('page') || params.get('view') || params.get('p') || '').toLowerCase();
      const hash = (window.location.hash || '').toLowerCase();
      if (
        page === 'solicitar-produto' ||
        page === 'cadastro-produto' ||
        page === 'pedido-cadastro' ||
        page === 'cadastrar-produto' ||
        hash.includes('solicitar-produto') ||
        hash.includes('cadastro-produto')
      ) {
        return 'product-request';
      }
      if (page === 'beneficios' || page === 'beneficio' || hash.includes('beneficios')) {
        return 'benefits';
      }
      if (page === 'calculo-doses' || page === 'calculadora' || page === 'doses' || hash.includes('calculo-doses') || hash.includes('calculadora')) {
        return 'dosage-calculator';
      }
      if (page === 'controle-dieta' || page === 'dieta' || hash.includes('controle-dieta') || hash.includes('dieta')) {
        return 'diet-control';
      }
    }
    return 'store';
  });

  const [isAdminLoading, setIsAdminLoading] = useState(false);
  const adminLoadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setCurrentView = useCallback(
    (view: 'store' | 'admin' | 'my-account' | 'checkout' | 'guide' | 'product-request' | 'benefits' | 'dosage-calculator' | 'diet-control') => {
      if (view === 'admin') {
        setIsAdminLoading(true);
        if (adminLoadingTimerRef.current) {
          clearTimeout(adminLoadingTimerRef.current);
        }
        adminLoadingTimerRef.current = setTimeout(() => {
          setIsAdminLoading(false);
        }, 950);
      }
      setCurrentViewState(view);
    },
    []
  );

  // URL query parameters and hash routing listener
  useEffect(() => {
    const handleUrlRouting = () => {
      if (typeof window === 'undefined') return;
      const params = new URLSearchParams(window.location.search);
      const page = (params.get('page') || params.get('view') || params.get('p') || '').toLowerCase();
      const hash = (window.location.hash || '').toLowerCase();

      if (
        page === 'solicitar-produto' ||
        page === 'cadastro-produto' ||
        page === 'pedido-cadastro' ||
        page === 'cadastrar-produto' ||
        hash.includes('solicitar-produto') ||
        hash.includes('cadastro-produto')
      ) {
        setCurrentView('product-request');
      } else if (page === 'beneficios' || page === 'beneficio' || hash.includes('beneficios')) {
        setCurrentView('benefits');
      } else if (page === 'calculo-doses' || page === 'calculadora' || page === 'doses' || hash.includes('calculo-doses') || hash.includes('calculadora')) {
        setCurrentView('dosage-calculator');
      } else if (page === 'controle-dieta' || page === 'dieta' || hash.includes('controle-dieta') || hash.includes('dieta')) {
        setCurrentView('diet-control');
      }
    };

    handleUrlRouting();
    window.addEventListener('popstate', handleUrlRouting);
    window.addEventListener('hashchange', handleUrlRouting);
    return () => {
      window.removeEventListener('popstate', handleUrlRouting);
      window.removeEventListener('hashchange', handleUrlRouting);
    };
  }, []);

  const getProductRequestShareUrl = (): string => {
    if (typeof window === 'undefined') return '?page=cadastro-produto';
    const origin = window.location.origin;
    const pathname = window.location.pathname;
    return `${origin}${pathname}?page=cadastro-produto`;
  };

  const [activeNav, setActiveNav] = useState('Início');
  const [infoModal, setInfoModal] = useState<'about' | 'security' | 'contact' | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3200);
  };

  // --- Store Settings Update ---
  const updateStoreSettings = async (newSettings: Partial<StoreSettings>) => {
    let updated: StoreSettings = INITIAL_SETTINGS;
    setStoreSettings((prev) => {
      updated = {
        ...prev,
        ...newSettings,
        whatsappVersion: WHATSAPP_MIGRATION_VERSION,
        deliveryFee: typeof newSettings.deliveryFee === 'number' ? newSettings.deliveryFee : prev.deliveryFee,
      };
      localStorage.setItem('peptide_settings', JSON.stringify(updated));
      localStorage.setItem('peptide_wa_migrated_v2', '1');
      return updated;
    });
    showToast('Configurações da loja atualizadas com sucesso!');

    try {
      await setDoc(doc(db, 'settings', 'config'), cleanUndefinedForFirestore(updated), { merge: true });
      const supabase = getSupabaseClient();
      if (supabase) {
        await supabase.from('store_settings').upsert(mapSettingsToDB(updated));
      }
    } catch (e) {
      console.log('Error saving settings to Firestore:', e);
    }
  };

  // --- Employee Management ---
  const addEmployee = async (empData: Omit<Employee, 'id' | 'createdAt'>) => {
    const empId = `emp-${Date.now()}`;
    const newEmp: Employee = {
      ...empData,
      id: empId,
      createdAt: new Date().toISOString().split('T')[0],
    };
    setEmployees((prev) => {
      const updated = [newEmp, ...prev];
      localStorage.setItem('peptide_employees', JSON.stringify(updated));
      return updated;
    });
    showToast(`Funcionário(a) "${newEmp.name}" cadastrado(a) com sucesso!`);
    
    // Save to Supabase
    try {
      const supabase = getSupabaseClient();
      if (supabase) {
        await supabase.from('employees').upsert(mapEmployeeToDB(newEmp));
      }
    } catch (e) {
      console.log('Error saving employee to Supabase:', e);
    }

    // Save to Firestore fallback
    try {
      await setDoc(doc(db, 'employees', empId), cleanUndefinedForFirestore(newEmp));
    } catch (e) {
      console.log('Error saving employee to Firestore:', e);
    }
  };

  const updateEmployee = async (id: string, updates: Partial<Employee>) => {
    let updatedEmployee: Employee | undefined;
    setEmployees((prev) => {
      const updated = prev.map((emp) => {
        if (emp.id === id) {
          updatedEmployee = { ...emp, ...updates };
          return updatedEmployee;
        }
        return emp;
      });
      localStorage.setItem('peptide_employees', JSON.stringify(updated));
      return updated;
    });

    // If currently logged in user is this employee, update their state in real-time
    if (
      currentUser &&
      (currentUser.id === id ||
        (currentUser.email &&
          updates.email &&
          currentUser.email.toLowerCase().trim() === updates.email.toLowerCase().trim()))
    ) {
      setCurrentUser((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          name: updates.name ?? prev.name,
          phone: updates.phone ?? prev.phone,
          staffRole: updates.role ?? prev.staffRole,
          permissions: updates.permissions ?? prev.permissions,
        };
      });
    }

    showToast('Dados do funcionário atualizados!');

    // Update in Supabase
    if (updatedEmployee) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          await supabase.from('employees').upsert(mapEmployeeToDB(updatedEmployee));
        }
      } catch (e) {
        console.log('Error updating employee in Supabase:', e);
      }
    }

    // Update in Firestore
    try {
      await updateDoc(doc(db, 'employees', id), cleanUndefinedForFirestore(updates));
    } catch (e) {
      console.log('Error updating employee in Firestore:', e);
    }
  };

  const deleteEmployee = async (id: string) => {
    setEmployees((prev) => {
      const updated = prev.filter((emp) => emp.id !== id);
      localStorage.setItem('peptide_employees', JSON.stringify(updated));
      return updated;
    });
    showToast('Funcionário removido com sucesso.');

    // Remove from Supabase
    try {
      const supabase = getSupabaseClient();
      if (supabase) {
        await supabase.from('employees').delete().eq('id', id);
      }
    } catch (e) {
      console.log('Error deleting employee from Supabase:', e);
    }

    // Remove from Firestore
    try {
      await deleteDoc(doc(db, 'employees', id));
    } catch (e) {
      console.log('Error deleting employee from Firestore:', e);
    }
  };

  const clearAllEmployees = async () => {
    const toDeleteIds = employees.map((e) => e.id);
    setEmployees([]);
    localStorage.removeItem('peptide_employees');
    showToast('Todos os usuários de equipe foram removidos com sucesso.');

    // Clear from Supabase
    try {
      const supabase = getSupabaseClient();
      if (supabase) {
        await supabase.from('employees').delete().neq('id', '');
      }
    } catch (e) {
      console.log('Error clearing employees from Supabase:', e);
    }

    for (const empId of toDeleteIds) {
      try {
        await deleteDoc(doc(db, 'employees', empId));
      } catch (e) {
        console.log('Error clearing employee from Firestore:', e);
      }
    }
  };

  // --- Coupon Management & Validation ---
  const addCoupon = async (couponData: Omit<Coupon, 'id' | 'usageCount'>) => {
    const newId = `coup-${Date.now()}`;
    const newCoupon: Coupon = {
      ...couponData,
      id: newId,
      usageCount: 0,
      code: couponData.code.trim().toUpperCase(),
    };
    setCoupons((prev) => {
      const updated = [newCoupon, ...prev];
      localStorage.setItem('peptide_coupons', JSON.stringify(updated));
      return updated;
    });
    showToast(`Cupom "${newCoupon.code}" criado com sucesso!`);

    // Save to Supabase
    try {
      const supabase = getSupabaseClient();
      if (supabase) {
        await supabase.from('coupons').upsert(mapCouponToDB(newCoupon));
      }
    } catch (e) {
      console.log('Error adding coupon to Supabase:', e);
    }

    try {
      await setDoc(doc(db, 'coupons', newId), cleanUndefinedForFirestore(newCoupon));
    } catch (e) {
      console.log('Error adding coupon to Firestore:', e);
    }
  };

  const updateCoupon = async (id: string, updates: Partial<Coupon>) => {
    let updatedList: Coupon[] = [];
    setCoupons((prev) => {
      updatedList = prev.map((c) =>
        c.id === id
          ? {
              ...c,
              ...updates,
              code: updates.code ? updates.code.trim().toUpperCase() : c.code,
            }
          : c
      );
      localStorage.setItem('peptide_coupons', JSON.stringify(updatedList));
      return updatedList;
    });
    showToast('Cupom atualizado com sucesso!');

    const target = updatedList.find((c) => c.id === id);
    if (target) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          await supabase.from('coupons').upsert(mapCouponToDB(target));
        }
      } catch (e) {
        console.log('Error updating coupon in Supabase:', e);
      }

      try {
        await setDoc(doc(db, 'coupons', id), target, { merge: true });
      } catch (e) {
        console.log('Error updating coupon in Firestore:', e);
      }
    }
  };

  const deleteCoupon = async (id: string) => {
    setCoupons((prev) => {
      const updated = prev.filter((c) => c.id !== id);
      localStorage.setItem('peptide_coupons', JSON.stringify(updated));
      return updated;
    });
    if (appliedCoupon?.id === id) {
      setAppliedCoupon(null);
    }
    showToast('Cupom removido do sistema.');

    try {
      const supabase = getSupabaseClient();
      if (supabase) {
        await supabase.from('coupons').delete().eq('id', id);
      }
    } catch (e) {
      console.log('Error deleting coupon from Supabase:', e);
    }

    try {
      await deleteDoc(doc(db, 'coupons', id));
    } catch (e) {
      console.log('Error deleting coupon from Firestore:', e);
    }
  };

  const toggleCouponStatus = async (id: string) => {
    let target: Coupon | undefined;
    setCoupons((prev) =>
      prev.map((c) => {
        if (c.id === id) {
          const nextStatus = c.status === 'Ativo' ? 'Inativo' : 'Ativo';
          target = { ...c, status: nextStatus };
          return target;
        }
        return c;
      })
    );
    showToast('Status do cupom alterado!');

    if (target) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          await supabase.from('coupons').upsert(mapCouponToDB(target));
        }
      } catch (e) {
        console.log('Error toggling coupon in Supabase:', e);
      }

      try {
        await setDoc(doc(db, 'coupons', id), cleanUndefinedForFirestore(target), { merge: true });
      } catch (e) {
        console.log('Error toggling coupon status in Firestore:', e);
      }
    }
  };

  const applyCouponCode = (
    code: string,
    currentSubtotal?: number
  ): { success: boolean; message: string; discount: number; coupon?: Coupon } => {
    const cleanCode = code.trim().toUpperCase();
    const subtotal = currentSubtotal !== undefined ? currentSubtotal : cartTotal;

    const found = coupons.find((c) => c.code === cleanCode);
    if (!found) {
      return { success: false, message: 'Cupom não encontrado ou inválido.', discount: 0 };
    }

    if (found.status !== 'Ativo') {
      return { success: false, message: 'Este cupom está desativado no momento.', discount: 0 };
    }

    if (found.maxUsage && found.usageCount >= found.maxUsage) {
      return { success: false, message: 'Este cupom já atingiu o limite máximo de utilizações.', discount: 0 };
    }

    if (found.expiresAt) {
      const expiry = new Date(found.expiresAt);
      if (new Date() > expiry) {
        return { success: false, message: 'Este cupom já expirou.', discount: 0 };
      }
    }

    if (found.minOrderAmount && subtotal < found.minOrderAmount) {
      return {
        success: false,
        message: `Valor mínimo para este cupom é de R$ ${(found.minOrderAmount || 0).toFixed(2).replace('.', ',')}.`,
        discount: 0,
      };
    }

    let calculatedDiscount = 0;
    if (found.type === 'PERCENTAGE') {
      calculatedDiscount = (subtotal * (found.value || 0)) / 100;
    } else {
      calculatedDiscount = Math.min(subtotal, found.value || 0);
    }

    setAppliedCoupon(found);
    showToast(`Cupom "${found.code}" aplicado com sucesso!`);
    return {
      success: true,
      message: `Cupom ${found.code} aplicado (-${found.type === 'PERCENTAGE' ? `${found.value}%` : `R$ ${(found.value || 0).toFixed(2).replace('.', ',')}`})!`,
      discount: calculatedDiscount,
      coupon: found,
    };
  };

  const removeCoupon = () => {
    setAppliedCoupon(null);
    showToast('Cupom removido.');
  };

  // --- Product CRUD & Promotion Toggles ---
  const addProduct = async (productData: Omit<Product, 'id'>): Promise<boolean> => {
    // Proactive anti-duplication validation
    const validation = validateProductForCreation(productData, products);
    if (!validation.isValid && validation.isDuplicate) {
      const msg = validation.message || 'Produto com mesma especificação já cadastrado no catálogo!';
      showToast(msg);
      return false;
    }

    const canonicalName = validation.suggestedName || normalizeProductName(productData.name);
    const canonicalDosage = validation.suggestedDosage || normalizeDosage(productData.dosage || '');

    const newId = `prod-${Date.now()}`;
    const newProduct: Product = {
      ...productData,
      name: canonicalName,
      dosage: canonicalDosage,
      id: newId,
    };

    // If re-creating a previously deleted product, un-tombstone it.
    // The tombstone must also be removed from Firestore: otherwise the
    // settings/deleted_products listener re-adds the key and the new product
    // is filtered out again on the next load (it "disappears").
    const newKey = getProductDeduplicationKey(canonicalName, canonicalDosage);
    const latestDeleted = getLatestDeletedSet();
    if (latestDeleted.has(newId) || latestDeleted.has(newKey)) {
      const nextDeleted = Array.from(latestDeleted).filter((x) => x !== newId && x !== newKey);
      setDeletedProductIds(nextDeleted);
      deletedProductIdsRef.current = new Set(nextDeleted);
      localStorage.setItem('peptide_deleted_product_ids', JSON.stringify(nextDeleted));
      setDoc(doc(db, 'settings', 'deleted_products'), { ids: nextDeleted, updatedAt: new Date().toISOString() }, { merge: true })
        .catch((e) => console.error('Erro ao remover produto da lista de excluídos no Firestore:', e));
    }

    setProducts((prev) => {
      const updated = [newProduct, ...prev.filter((p) => p.id !== newId && getProductDeduplicationKey(p.name, p.dosage) !== newKey)];
      localStorage.setItem('peptide_products', JSON.stringify(updated));
      return updated;
    });
    // Save to Supabase (primary product database). supabase-js does NOT throw on
    // failure, it returns { error } — previously ignored, so a failed save still
    // showed "cadastrado com sucesso" and the product vanished on reload.
    let supabaseOk = false;
    let supabaseErrMsg = '';
    const supabase = getSupabaseClient();
    try {
      if (supabase) {
        const { error } = await supabase.from('products').upsert(mapProductToDB(newProduct));
        if (error) {
          supabaseErrMsg = error.message;
          console.error('Erro ao salvar produto no Supabase:', error);
        } else {
          supabaseOk = true;
        }
      }
    } catch (e: any) {
      supabaseErrMsg = e?.message || String(e);
      console.error('Erro ao salvar produto no Supabase:', e);
    }

    let firestoreOk = false;
    try {
      await setDoc(doc(db, 'products', newId), cleanUndefinedForFirestore(newProduct));
      firestoreOk = true;
    } catch (e) {
      console.error('Erro ao salvar produto no Firestore:', e);
    }

    if (supabaseOk || firestoreOk) {
      showToast(`Produto "${newProduct.name}" (${newProduct.dosage || 'Padrão'}) cadastrado com sucesso!`);
      return true;
    } else {
      showToast(
        `⚠️ "${newProduct.name}" salvo no navegador. Sincronização remota pendente${supabaseErrMsg ? `: ${supabaseErrMsg}` : ''}.`
      );
      return true;
    }
  };

  const updateProduct = async (id: string, updatedFields: Partial<Product>): Promise<boolean> => {
    const cleanedFields = { ...updatedFields };
    if (cleanedFields.name) {
      cleanedFields.name = normalizeProductName(cleanedFields.name);
    }
    if (cleanedFields.dosage !== undefined) {
      cleanedFields.dosage = normalizeDosage(cleanedFields.dosage);
    }

    let updatedList: Product[] = [];
    setProducts((prev) => {
      updatedList = prev.map((p) => (p.id === id ? { ...p, ...cleanedFields } : p));
      localStorage.setItem('peptide_products', JSON.stringify(updatedList));
      return updatedList;
    });
    showToast('Produto atualizado com sucesso!');

    const target = updatedList.find(p => p.id === id);
    if (target) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          await supabase.from('products').upsert(mapProductToDB(target));
        }
      } catch (e) {
        console.log('Error updating product in Supabase:', e);
      }

      try {
        await setDoc(doc(db, 'products', id), cleanUndefinedForFirestore(target), { merge: true });
      } catch (e) {
        console.log('Error updating product in Firestore:', e);
      }
    }
    return true;
  };

  const deleteProduct = async (id: string): Promise<boolean> => {
    try {
      const targetProduct = products.find((p) => p.id === id);
      const targetKey = targetProduct ? getProductDeduplicationKey(targetProduct.name, targetProduct.dosage) : '';

      // 1. Register in deletedProductIds and ref (both ID and key to prevent resurrection)
      const nextDeleted = Array.from(new Set([...deletedProductIds, id, targetKey].filter(Boolean)));
      setDeletedProductIds(nextDeleted);
      deletedProductIdsRef.current = new Set(nextDeleted);
      localStorage.setItem('peptide_deleted_product_ids', JSON.stringify(nextDeleted));

      // 2. Remove immediately from local state
      const updated = products.filter(
        (p) => p.id !== id && (!targetKey || getProductDeduplicationKey(p.name, p.dosage) !== targetKey)
      );
      setProducts(updated);
      localStorage.setItem('peptide_products', JSON.stringify(updated));

      // 3. Remove from cart if present
      setCart((prev) =>
        prev.filter(
          (item) => item.product.id !== id && (!targetKey || getProductDeduplicationKey(item.product.name, item.product.dosage) !== targetKey)
        )
      );

      showToast(`Excluindo "${targetProduct?.name || id}" do Supabase (Banco Principal)...`);

      // 4. Delete from Supabase (PRIMARY DATABASE FOR PRODUCTS)
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          // Delete direct ID
          await supabase.from('products').delete().eq('id', id);

          // Delete duplicates with same canonical key or same name/dosage
          if (targetKey) {
            const { data: allProds } = await supabase.from('products').select('id, name, dosage');
            if (allProds) {
              const extraIds = allProds
                .filter((d: any) => getProductDeduplicationKey(d.name, d.dosage) === targetKey)
                .map((d: any) => d.id);
              if (extraIds.length > 0) {
                await supabase.from('products').delete().in('id', extraIds);
              }
            }
          }
          if (targetProduct) {
            await supabase.from('products').delete().ilike('name', targetProduct.name).ilike('dosage', targetProduct.dosage);
          }
        }
      } catch (e) {
        console.error('Error deleting product from Supabase:', e);
      }

      // 5. Delete from Firestore (secondary backup)
      try {
        await deleteDoc(doc(db, 'products', id)).catch(() => {});
        if (targetKey) {
          const snap = await getDocs(collection(db, 'products')).catch(() => null);
          if (snap) {
            for (const d of snap.docs) {
              const dData = d.data();
              if (getProductDeduplicationKey(dData.name, dData.dosage) === targetKey) {
                await deleteDoc(doc(db, 'products', d.id)).catch(() => {});
              }
            }
          }
        }
      } catch (e) {
        console.warn('Firestore backup delete note:', e);
      }

      // 6. Record tombstone in Firestore settings
      try {
        await setDoc(
          doc(db, 'settings', 'deleted_products'),
          {
            ids: nextDeleted,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        ).catch(() => {});
      } catch (e) {
        console.warn('Error recording deleted products in Firestore settings:', e);
      }

      showToast(`Produto "${targetProduct?.name || id}" excluído com sucesso do Supabase e da loja!`);
      return true;
    } catch (err) {
      console.error('Erro geral ao excluir produto:', err);
      showToast('Erro ao excluir produto do banco de dados.');
      return false;
    }
  };

  const toggleProductPromotion = async (id: string, isPromotion?: boolean, discount = 15) => {
    let target: Product | undefined;
    setProducts((prev) => {
      const updated = prev.map((p) => {
        if (p.id === id) {
          const nextPromo = isPromotion !== undefined ? isPromotion : !p.isPromotion;
          const origPrice = p.originalPrice || (nextPromo ? Math.round(p.price * 1.25) : undefined);
          target = {
            ...p,
            isPromotion: nextPromo,
            originalPrice: origPrice,
            promotionDiscount: nextPromo ? (p.promotionDiscount || discount) : undefined,
          };
          return target;
        }
        return p;
      });
      localStorage.setItem('peptide_products', JSON.stringify(updated));
      return updated;
    });
    showToast('Status de promoção atualizado!');

    if (target) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          await supabase.from('products').upsert(mapProductToDB(target));
        }
      } catch (e) {
        console.log('Error updating promotion in Supabase:', e);
      }

      try {
        await setDoc(doc(db, 'products', id), cleanUndefinedForFirestore(target), { merge: true });
      } catch (e) {
        console.log('Error updating promotion in Firestore:', e);
      }
    }
  };

  const toggleProductFeatured = async (id: string) => {
    let target: Product | undefined;
    setProducts((prev) => {
      const updated = prev.map((p) => {
        if (p.id === id) {
          const nextFeatured = !p.featured;
          target = { ...p, featured: nextFeatured };
          return target;
        }
        return p;
      });
      localStorage.setItem('peptide_products', JSON.stringify(updated));
      return updated;
    });
    showToast('Status de destaque atualizado!');

    if (target) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          await supabase.from('products').upsert(mapProductToDB(target));
        }
      } catch (e) {
        console.log('Error updating featured in Supabase:', e);
      }

      try {
        await setDoc(doc(db, 'products', id), cleanUndefinedForFirestore(target), { merge: true });
      } catch (e) {
        console.log('Error updating featured in Firestore:', e);
      }
    }
  };

  const syncOfficialCatalog = async () => {
    try {
      showToast('Sincronizando catálogo oficial e restaurando produtos...');
      // Clear tombstones since user intentionally requested official catalog restoration
      setDeletedProductIds([]);
      localStorage.removeItem('peptide_deleted_product_ids');
      try {
        await setDoc(doc(db, 'settings', 'deleted_products'), { ids: [], updatedAt: new Date().toISOString() });
      } catch {}

      const officialIds = new Set(INITIAL_PRODUCTS.map((p) => p.id));
      const supabase = getSupabaseClient();
      if (supabase) {
        // Remove non-canonical products from Supabase
        const { data: supaProds } = await supabase.from('products').select('id');
        if (supaProds) {
          const obsoleteSupa = supaProds.filter((p: any) => !officialIds.has(p.id)).map((p: any) => p.id);
          if (obsoleteSupa.length > 0) {
            await supabase.from('products').delete().in('id', obsoleteSupa);
          }
        }
        const dbProds = INITIAL_PRODUCTS.map(mapProductToDB);
        await supabase.from('products').upsert(dbProds);
      }

      // Remove non-canonical products from Firestore
      const fireSnap = await getDocs(collection(db, 'products'));
      for (const d of fireSnap.docs) {
        if (!officialIds.has(d.id)) {
          await deleteDoc(doc(db, 'products', d.id));
        }
      }

      for (const product of INITIAL_PRODUCTS) {
        await setDoc(doc(db, 'products', product.id), cleanUndefinedForFirestore(product), { merge: true });
      }
      setProducts(INITIAL_PRODUCTS);
      localStorage.setItem('peptide_products', JSON.stringify(INITIAL_PRODUCTS));
      showToast(`Catálogo oficial (${INITIAL_PRODUCTS.length} produtos) 100% atualizado e sincronizado!`);
    } catch (err) {
      console.error('Erro ao sincronizar catálogo:', err);
      showToast('Erro ao sincronizar com banco de dados.');
    }
  };

  const refreshProductsFromDatabase = async (): Promise<{ success: boolean; count: number; message: string }> => {
    try {
      showToast('Sincronizando produtos com Supabase (Banco Principal)...');
      let dbProducts: Product[] = [];
      const supabase = getSupabaseClient();
      const currentDeleted = getLatestDeletedSet();

      if (supabase && isSupabaseConfigured()) {
        const { data, error } = await supabase.from('products').select('*');
        if (!error && data && data.length > 0) {
          dbProducts = data.map(mapDBToProduct);
        }
      }

      if (dbProducts.length === 0) {
        dbProducts = products;
      }

      const merged = mergeProductsWithCatalog(dbProducts, currentDeleted);
      setProducts(merged);
      localStorage.setItem('peptide_products', JSON.stringify(merged));

      // Auto-seed to Supabase if connected so Supabase always holds the full catalog
      if (supabase && isSupabaseConfigured()) {
        const dbProds = merged.map(mapProductToDB);
        await supabase.from('products').upsert(dbProds);
        if (currentDeleted.size > 0) {
          await supabase.from('products').delete().in('id', Array.from(currentDeleted));
        }
      }

      const msg = `Catálogo sincronizado com Supabase! ${merged.length} produtos ativos no banco.`;
      showToast(msg);
      return { success: true, count: merged.length, message: msg };
    } catch (err: any) {
      console.error('Erro ao sincronizar produtos com Supabase:', err);
      showToast('Erro ao sincronizar com banco de dados.');
      return { success: false, count: products.length, message: err?.message || 'Erro' };
    }
  };

  // --- Bulk Cloud Sync / Push Methods for all Admin Tabs ---
  const saveAllProductsToCloud = async (): Promise<boolean> => {
    try {
      showToast('Salvando catálogo completo no Supabase (Banco Principal)...');
      const currentDeleted = getLatestDeletedSet();
      const fullList = mergeProductsWithCatalog(products, currentDeleted);
      const supabase = getSupabaseClient();
      if (supabase) {
        const dbProds = fullList.map(mapProductToDB);
        await supabase.from('products').upsert(dbProds);
        if (currentDeleted.size > 0) {
          await supabase.from('products').delete().in('id', Array.from(currentDeleted));
        }
      }
      try {
        for (const p of fullList) {
          setDoc(doc(db, 'products', p.id), cleanUndefinedForFirestore(p), { merge: true }).catch(() => {});
        }
        for (const delId of currentDeleted) {
          deleteDoc(doc(db, 'products', delId)).catch(() => {});
        }
      } catch {}

      setProducts(fullList);
      localStorage.setItem('peptide_products', JSON.stringify(fullList));
      showToast(`Todos os ${fullList.length} produtos foram gravados no Supabase e atualizados no site!`);
      return true;
    } catch (err) {
      console.error('Erro ao salvar produtos no Supabase:', err);
      showToast('Erro ao salvar produtos no banco de dados.');
      return false;
    }
  };

  // --- Product Requests (Pedidos de Cadastro de Produto pelo Dono) ---
  const addProductRequest = async (
    requestData: Omit<ProductRequest, 'id' | 'createdAt' | 'status'> & { status?: 'Pendente' | 'Aprovado' }
  ): Promise<ProductRequest> => {
    const newId = `req-${Date.now()}`;
    const newReq: ProductRequest = {
      ...requestData,
      id: newId,
      status: requestData.status || 'Pendente',
      createdAt: new Date().toISOString(),
      requesterName: currentUser?.name || 'Proprietário da Loja',
      requesterEmail: currentUser?.email || 'proprietario@peptideimports.com.br',
    };

    setProductRequests((prev) => {
      const updated = [newReq, ...prev];
      localStorage.setItem('peptide_product_requests', JSON.stringify(updated));
      return updated;
    });

    try {
      await setDoc(doc(db, 'productRequests', newId), cleanUndefinedForFirestore(newReq));
    } catch (e) {
      console.log('Error saving product request to Firestore:', e);
    }

    showToast('Pedido de cadastro de produto enviado com sucesso!');
    return newReq;
  };

  const approveProductRequest = async (requestId: string): Promise<Product | null> => {
    const target = productRequests.find((r) => r.id === requestId);
    if (!target) {
      showToast('Pedido de cadastro não encontrado.');
      return null;
    }

    // Convert request into live Product
    const newProductData: Omit<Product, 'id'> = {
      name: target.name.trim().toUpperCase(),
      dosage: target.dosage.trim().toUpperCase(),
      category: target.category as any,
      price: target.price,
      costPrice: target.costPrice,
      stock: target.stock || 25,
      capColor: target.capColor || ((target.category || '').toLowerCase().includes('emagrecimento') ? '#22C55E' : '#ad5cb2'),
      description: target.description,
      benefits: ['Laudo laboratorial HPLC certificado', 'Alta pureza e biodisponibilidade', 'Rastreabilidade garantida'],
      purity: '99.5% HPLC',
      storage: '2°C a 8°C (Refrigerado)',
      reconstitution: 'Reconstituir com água bacteriostática estéril',
      imageUrl: target.imageUrl || undefined,
      featured: false,
      isPromotion: false,
    };

    await addProduct(newProductData);

    // Update request status to 'Aprovado'
    const updatedStatus: Partial<ProductRequest> = {
      status: 'Aprovado',
      approvedAt: new Date().toISOString(),
      approvedBy: currentUser?.name || 'Administrador Master',
    };

    setProductRequests((prev) => {
      const updated = prev.map((r) => (r.id === requestId ? { ...r, ...updatedStatus } : r));
      localStorage.setItem('peptide_product_requests', JSON.stringify(updated));
      return updated;
    });

    try {
      await setDoc(doc(db, 'productRequests', requestId), cleanUndefinedForFirestore(updatedStatus), { merge: true });
    } catch (e) {
      console.log('Error updating product request in Firestore:', e);
    }

    showToast(`Produto "${target.name}" aprovado e cadastrado na loja virtual!`);
    return null;
  };

  const deleteProductRequest = async (requestId: string): Promise<boolean> => {
    setProductRequests((prev) => {
      const updated = prev.filter((r) => r.id !== requestId);
      localStorage.setItem('peptide_product_requests', JSON.stringify(updated));
      return updated;
    });

    try {
      await deleteDoc(doc(db, 'productRequests', requestId));
    } catch (e) {
      console.log('Error deleting product request from Firestore:', e);
    }

    showToast('Pedido de cadastro removido.');
    return true;
  };

  const refreshSalesData = useCallback(async (silent = false): Promise<{ success: boolean; count: number }> => {
    try {
      if (!silent) {
        showToast('Atualizando dados de vendas em tempo real...');
      }
      const orderMap = new Map<string, Order>();
      let fetchedProducts: Product[] = [];

      // 1. Fetch from Supabase (if configured) first
      const supabase = getSupabaseClient();
      if (supabase && isSupabaseConfigured()) {
        try {
          const { data: ordData, error: ordErr } = await supabase
            .from('orders')
            .select('*')
            .order('created_at', { ascending: false });
          if (!ordErr && ordData) {
            const mapped = ordData.map(mapDBToOrder);
            mapped.forEach((o) => {
              if (!isBlacklistedOrder(o)) {
                const k = o.id || `${o.orderNumber}_${o.createdAt || ''}`;
                if (k) {
                  orderMap.set(k, o);
                }
              }
            });
          }

          const { data: prodData, error: prodErr } = await supabase.from('products').select('*');
          if (!prodErr && prodData && prodData.length > 0) {
            fetchedProducts = prodData.map(mapDBToProduct);
          }
        } catch (supErr) {
          console.log('Supabase fetchSalesData notice:', supErr);
        }
      }

      // 2. Fetch from Firestore SECOND - Firestore is the authoritative source of truth for status!
      try {
        const snap = await getDocs(collection(db, 'orders'));
        if (!snap.empty) {
          snap.forEach((d) => {
            const firestoreOrder = { ...(d.data() as Order), id: d.id };
            if (!isBlacklistedOrder(firestoreOrder)) {
              const k = firestoreOrder.id || `${firestoreOrder.orderNumber}_${firestoreOrder.createdAt || ''}`;
              if (k) {
                const existing = orderMap.get(k);
                // Merge with Firestore order taking precedence on status and clearance!
                orderMap.set(k, existing ? mergeOrderHelper(existing, firestoreOrder) : firestoreOrder);
              }
            }
          });
        }
      } catch (fireErr) {
        console.log('Firestore fetchSalesData notice:', fireErr);
      }

      // 3. Final combined orders list
      const finalOrders = Array.from(orderMap.values());
      finalOrders.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

      if (finalOrders.length > 0) {
        setOrders(finalOrders);
        localStorage.setItem('peptide_orders', JSON.stringify(finalOrders));

        // Replicate any missing orders to Supabase if Supabase is active
        if (supabase && isSupabaseConfigured()) {
          const dbOrders = finalOrders.map(mapOrderToDB);
          supabase.from('orders').upsert(dbOrders).then(({ error: upErr }) => {
            if (!upErr) console.log(`Synced ${dbOrders.length} orders to Supabase.`);
          });
        }
      }

      if (fetchedProducts.length > 0) {
        const merged = mergeProductsWithCatalog(fetchedProducts);
        setProducts(merged);
        localStorage.setItem('peptide_products', JSON.stringify(merged));
      }

      if (!silent) {
        showToast(`Relatório de vendas 100% atualizado! Total: ${finalOrders.length} pedidos.`);
      }

      return { success: true, count: finalOrders.length };
    } catch (err) {
      console.error('Erro ao atualizar dados de vendas:', err);
      if (!silent) {
        showToast('Erro ao atualizar dados de vendas.');
      }
      return { success: false, count: 0 };
    }
  }, []);

  const saveAllOrdersToCloud = async (): Promise<boolean> => {
    try {
      showToast('Sincronizando pedidos com o banco de dados...');
      const supabase = getSupabaseClient();
      if (supabase) {
        const dbOrders = orders.map(mapOrderToDB);
        await supabase.from('orders').upsert(dbOrders);
      }
      for (const o of orders) {
        await setDoc(doc(db, 'orders', o.id), cleanUndefinedForFirestore(o), { merge: true });
      }
      localStorage.setItem('peptide_orders', JSON.stringify(orders));
      showToast(`Todos os ${orders.length} pedidos foram sincronizados no banco de dados!`);
      return true;
    } catch (err) {
      console.error('Erro ao salvar pedidos:', err);
      showToast('Erro ao salvar pedidos no banco de dados.');
      return false;
    }
  };

  const saveAllFinancesToCloud = async (): Promise<boolean> => {
    try {
      showToast('Salvando lançamentos contábeis no banco...');
      const supabase = getSupabaseClient();
      if (supabase) {
        const dbFins = financialTransactions.map(mapFinToDB);
        await supabase.from('financial_transactions').upsert(dbFins);
      }
      for (const tx of financialTransactions) {
        await setDoc(doc(db, 'financialTransactions', tx.id), cleanUndefinedForFirestore(tx), { merge: true });
      }
      localStorage.setItem('peptide_finances', JSON.stringify(financialTransactions));
      showToast(`Livro caixa (${financialTransactions.length} lançamentos) salvo no banco!`);
      return true;
    } catch (err) {
      console.error('Erro ao salvar financeiro:', err);
      showToast('Erro ao salvar financeiro no banco de dados.');
      return false;
    }
  };

  const saveAllEmployeesToCloud = async (): Promise<boolean> => {
    try {
      showToast('Salvando equipe e permissões no banco...');
      const supabase = getSupabaseClient();
      if (supabase) {
        const dbEmps = employees.map(mapEmployeeToDB);
        await supabase.from('employees').upsert(dbEmps);
      }
      for (const emp of employees) {
        await setDoc(doc(db, 'employees', emp.id), cleanUndefinedForFirestore(emp), { merge: true });
      }
      localStorage.setItem('peptide_employees', JSON.stringify(employees));
      showToast(`Equipe (${employees.length} colaboradores) salva no banco de dados!`);
      return true;
    } catch (err) {
      console.error('Erro ao salvar equipe:', err);
      showToast('Erro ao salvar equipe no banco de dados.');
      return false;
    }
  };

  const saveAllCouponsToCloud = async (): Promise<boolean> => {
    try {
      showToast('Salvando cupons de desconto no banco...');
      const supabase = getSupabaseClient();
      if (supabase) {
        const dbCoups = coupons.map(mapCouponToDB);
        await supabase.from('coupons').upsert(dbCoups);
      }
      for (const coup of coupons) {
        await setDoc(doc(db, 'coupons', coup.id), cleanUndefinedForFirestore(coup), { merge: true });
      }
      localStorage.setItem('peptide_coupons', JSON.stringify(coupons));
      showToast(`Cupons (${coupons.length} ativos) salvos e sincronizados com a loja!`);
      return true;
    } catch (err) {
      console.error('Erro ao salvar cupons:', err);
      showToast('Erro ao salvar cupons no banco de dados.');
      return false;
    }
  };

  const toggleStorePurchasesSuspension = async (
    targetSuspended?: boolean,
    customMessage?: string,
    customTitle?: string
  ): Promise<boolean> => {
    try {
      const nextState = targetSuspended !== undefined ? targetSuspended : !storeSettings.purchasesSuspended;
      const updated: StoreSettings = {
        ...storeSettings,
        purchasesSuspended: nextState,
        ...(customMessage ? { suspensionMessage: customMessage } : {}),
        ...(customTitle ? { suspensionTitle: customTitle } : {}),
      };

      setStoreSettings(updated);
      localStorage.setItem('peptide_settings', JSON.stringify(updated));

      // 1. Primary write to Firebase Firestore
      await setDoc(doc(db, 'settings', 'config'), cleanUndefinedForFirestore(updated), { merge: true });

      // 2. Secondary write to Supabase if configured
      const supabase = getSupabaseClient();
      if (supabase) {
        await supabase.from('store_settings').upsert(mapSettingsToDB(updated));
      }

      if (nextState) {
        showToast('⏸️ Caixa em Fechamento: Compras suspensas e fixadas no Firebase Firestore!');
      } else {
        showToast('🟢 Loja Reaberta: Compras liberadas e sincronizadas no Firebase!');
      }
      return true;
    } catch (err) {
      console.error('Erro ao alterar status de suspensão de compras:', err);
      showToast('Erro ao atualizar status do caixa no Firebase.');
      return false;
    }
  };

  const saveAllSettingsToCloud = async (customSettings?: Partial<StoreSettings>): Promise<boolean> => {
    try {
      const merged: StoreSettings = {
        ...storeSettings,
        ...(customSettings || {}),
        whatsappVersion: WHATSAPP_MIGRATION_VERSION,
        purchasesSuspended: customSettings?.purchasesSuspended !== undefined 
          ? Boolean(customSettings.purchasesSuspended) 
          : Boolean(storeSettings.purchasesSuspended),
      };
      setStoreSettings(merged);
      localStorage.setItem('peptide_settings', JSON.stringify(merged));
      localStorage.setItem('peptide_wa_migrated_v2', '1');

      // 1. Primary write to Firebase Firestore
      await setDoc(doc(db, 'settings', 'config'), cleanUndefinedForFirestore(merged), { merge: true });

      // 2. Secondary write to Supabase if configured
      const supabase = getSupabaseClient();
      if (supabase) {
        await supabase.from('store_settings').upsert(mapSettingsToDB(merged));
      }
      showToast('Configurações salvas e sincronizadas no Firebase Firestore!');
      return true;
    } catch (err) {
      console.error('Erro ao salvar configurações:', err);
      showToast('Erro ao salvar configurações no Firebase.');
      return false;
    }
  };

  const saveEverythingToCloud = async (): Promise<boolean> => {
    try {
      showToast('Sincronizando todas as abas e subindo para o banco de dados...');
      await Promise.all([
        saveAllProductsToCloud(),
        saveAllOrdersToCloud(),
        saveAllFinancesToCloud(),
        saveAllEmployeesToCloud(),
        saveAllCouponsToCloud(),
        saveAllSettingsToCloud(),
      ]);
      showToast('Todas as alterações de todas as abas foram salvas no banco e atualizadas no site!');
      return true;
    } catch (err) {
      console.error('Erro no salvamento geral:', err);
      showToast('Erro ao salvar tudo no banco de dados.');
      return false;
    }
  };

  const createDatabaseBackupPayload = useCallback((): BackupDataPayload => {
    return generateBackupPayload(products, orders, {
      storeSettings,
      financialTransactions,
      userEmail: currentUser?.email,
    });
  }, [products, orders, storeSettings, financialTransactions, currentUser]);

  const restoreAndDeployBackup = async (
    backupData: BackupDataPayload,
    options?: {
      mode?: 'replace' | 'merge';
      onProgress?: (step: string, current: number, total: number) => void;
    }
  ): Promise<{ success: boolean; productsCount: number; ordersCount: number; message: string }> => {
    try {
      const mode = options?.mode || 'replace';
      options?.onProgress?.('Iniciando validação e preparação do backup...', 0, 100);

      // 1. Process products
      let finalProducts: Product[] = [];
      if (mode === 'replace') {
        finalProducts = [...backupData.products];
      } else {
        const prodMap = new Map<string, Product>();
        products.forEach((p) => prodMap.set(p.id, p));
        backupData.products.forEach((p) => prodMap.set(p.id, p));
        finalProducts = Array.from(prodMap.values());
      }

      // 2. Process orders (filter out any blacklisted orders)
      let finalOrders: Order[] = [];
      const incomingValidOrders = (backupData.orders || []).filter((o) => !isBlacklistedOrder(o));
      if (mode === 'replace') {
        finalOrders = incomingValidOrders;
      } else {
        const orderMap = new Map<string, Order>();
        orders.forEach((o) => {
          if (!isBlacklistedOrder(o)) {
            const k = o.id || `${o.orderNumber}_${o.createdAt || ''}`;
            if (k) orderMap.set(k, o);
          }
        });
        incomingValidOrders.forEach((o) => {
          const k = o.id || `${o.orderNumber}_${o.createdAt || ''}`;
          if (k) orderMap.set(k, o);
        });
        finalOrders = Array.from(orderMap.values());
      }
      finalOrders.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

      // 3. Update React states & localStorage immediately
      setProducts(finalProducts);
      localStorage.setItem('peptide_products', JSON.stringify(finalProducts));

      setOrders(finalOrders);
      localStorage.setItem('peptide_orders', JSON.stringify(finalOrders));

      const totalSteps = finalProducts.length + finalOrders.length;
      let completedSteps = 0;

      // 4. Deploy Products to Firebase Firestore
      for (let i = 0; i < finalProducts.length; i++) {
        const prod = finalProducts[i];
        try {
          await setDoc(doc(db, 'products', prod.id), cleanUndefinedForFirestore(prod), { merge: true });
        } catch (e) {
          console.error(`Erro ao gravar produto ${prod.id} no Firestore:`, e);
        }
        completedSteps++;
        options?.onProgress?.(`Gravando produtos no Firebase Firestore (${i + 1}/${finalProducts.length})...`, completedSteps, totalSteps);
      }

      // 5. Deploy Orders to Firebase Firestore
      for (let i = 0; i < finalOrders.length; i++) {
        const ord = finalOrders[i];
        try {
          await setDoc(doc(db, 'orders', ord.id), cleanUndefinedForFirestore(ord), { merge: true });
        } catch (e) {
          console.error(`Erro ao gravar pedido ${ord.id} no Firestore:`, e);
        }
        completedSteps++;
        options?.onProgress?.(`Gravando pedidos no Firebase Firestore (${i + 1}/${finalOrders.length})...`, completedSteps, totalSteps);
      }

      // 6. Deploy to Supabase if configured
      const supabase = getSupabaseClient();
      if (supabase && isSupabaseConfigured()) {
        try {
          options?.onProgress?.('Sincronizando produtos com Supabase PostgreSQL...', completedSteps, totalSteps);
          const dbProds = finalProducts.map(mapProductToDB);
          await supabase.from('products').upsert(dbProds);

          options?.onProgress?.('Sincronizando pedidos com Supabase PostgreSQL...', completedSteps, totalSteps);
          const dbOrders = finalOrders.map(mapOrderToDB);
          await supabase.from('orders').upsert(dbOrders);
        } catch (supaErr) {
          console.error('Aviso ao sincronizar backup com Supabase:', supaErr);
        }
      }

      // 7. If storeSettings is in backup, optionally restore & deploy it
      if (backupData.storeSettings) {
        try {
          const mergedSettings: StoreSettings = {
            ...storeSettings,
            ...backupData.storeSettings,
          };
          setStoreSettings(mergedSettings);
          localStorage.setItem('peptide_settings', JSON.stringify(mergedSettings));
          await setDoc(doc(db, 'settings', 'config'), cleanUndefinedForFirestore(mergedSettings), { merge: true });
          if (supabase && isSupabaseConfigured()) {
            await supabase.from('store_settings').upsert(mapSettingsToDB(mergedSettings));
          }
        } catch (settErr) {
          console.error('Aviso ao restaurar configurações:', settErr);
        }
      }

      showToast(`🎉 Backup implantado com sucesso! ${finalProducts.length} produtos e ${finalOrders.length} pedidos no banco.`);
      return {
        success: true,
        productsCount: finalProducts.length,
        ordersCount: finalOrders.length,
        message: `Backup implantado com sucesso no Firebase Firestore e Supabase (${finalProducts.length} produtos e ${finalOrders.length} pedidos)!`,
      };
    } catch (err: any) {
      console.error('Erro na restauração e implantação do backup:', err);
      showToast('Erro ao implantar backup no banco de dados.');
      return {
        success: false,
        productsCount: 0,
        ordersCount: 0,
        message: `Falha ao restaurar backup: ${err?.message || 'Erro desconhecido'}`,
      };
    }
  };

  const auditDeduplication = (): DeduplicationAuditReport => {
    return auditDatabaseDeduplication(products, orders);
  };

  const executeCatalogDeduplication = async (
    primaryProductId: string,
    duplicateProductIds: string[]
  ): Promise<{ success: boolean; message: string }> => {
    try {
      const primary = products.find((p) => p.id === primaryProductId);
      if (!primary) {
        return { success: false, message: 'Produto principal não encontrado no catálogo.' };
      }

      showToast('Unificando produtos duplicados e sincronizando pedidos...');

      const { updatedProducts, updatedOrders, deletedProductIds } = mergeDuplicateProductGroup(
        primary,
        duplicateProductIds,
        products,
        orders
      );

      // 1. Update in-memory and local state
      setProducts(updatedProducts);
      localStorage.setItem('peptide_products', JSON.stringify(updatedProducts));

      setOrders(updatedOrders);
      localStorage.setItem('peptide_orders', JSON.stringify(updatedOrders));

      // 2. Sync to Supabase
      const supabase = getSupabaseClient();
      if (supabase) {
        const primaryUpdated = updatedProducts.find((p) => p.id === primary.id) || primary;
        await supabase.from('products').upsert(mapProductToDB(primaryUpdated));
        if (deletedProductIds.length > 0) {
          await supabase.from('products').delete().in('id', deletedProductIds);
        }
      }

      // 3. Sync to Firestore
      const primaryUpdated = updatedProducts.find((p) => p.id === primary.id) || primary;
      await setDoc(doc(db, 'products', primary.id), cleanUndefinedForFirestore(primaryUpdated), { merge: true });
      for (const delId of deletedProductIds) {
        await deleteDoc(doc(db, 'products', delId));
      }

      // 4. Update impacted orders in DB
      for (const ord of updatedOrders) {
        const originalOrd = orders.find((o) => o.id === ord.id);
        if (JSON.stringify(originalOrd?.items) !== JSON.stringify(ord.items)) {
          if (supabase) {
            await supabase.from('orders').upsert(mapOrderToDB(ord));
          }
          await setDoc(doc(db, 'orders', ord.id), cleanUndefinedForFirestore(ord), { merge: true });
        }
      }

      showToast(`Duplicidades unificadas com sucesso! ${deletedProductIds.length} produto(s) duplicado(s) removido(s) e catálogo padronizado.`);
      return { success: true, message: 'Unificação concluída com sucesso!' };
    } catch (err: any) {
      console.error('Erro na unificação de duplicidades:', err);
      showToast('Erro ao unificar duplicidades.');
      return { success: false, message: err?.message || 'Erro ao unificar.' };
    }
  };

  // --- Cart Actions ---
  const addToCart = (product: Product, quantity = 1) => {
    setCart((prev) => {
      const targetKey = getProductDeduplicationKey(product.name, product.dosage);
      const existingIndex = prev.findIndex(
        (item) => item.product.id === product.id || getProductDeduplicationKey(item.product.name, item.product.dosage) === targetKey
      );

      if (existingIndex >= 0) {
        return prev.map((item, idx) =>
          idx === existingIndex
            ? { ...item, product: { ...item.product, price: product.price }, quantity: item.quantity + quantity }
            : item
        );
      }
      return [...prev, { product, quantity }];
    });
    showToast(`${product.name} ${product.dosage} adicionado ao carrinho!`);
  };

  const removeFromCart = (productId: string) => {
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
  };

  const updateCartQuantity = (productId: string, quantity: number) => {
    if (quantity <= 0) {
      removeFromCart(productId);
      return;
    }
    setCart((prev) =>
      prev.map((item) =>
        item.product.id === productId ? { ...item, quantity } : item
      )
    );
  };

  const clearCart = () => {
    setCart([]);
    localStorage.removeItem('peptide_cart');
    localStorage.removeItem('peptide_cart_backup');
    const userKey = getUserKey(currentUser);
    if (userKey) {
      localStorage.removeItem(`peptide_cart_${userKey}`);
      try {
        setDoc(
          doc(db, 'userCarts', userKey),
          cleanUndefinedForFirestore({
            items: [],
            userId: currentUser?.id || userKey,
            userEmail: currentUser?.email || '',
            updatedAt: new Date().toISOString(),
          }),
          { merge: true }
        ).catch(() => {});

        if (currentUser?.id) {
          setDoc(
            doc(db, 'users', currentUser.id),
            cleanUndefinedForFirestore({
              savedCart: [],
              cartUpdatedAt: new Date().toISOString(),
            }),
            { merge: true }
          ).catch(() => {});
        }
      } catch (e) {
        console.warn('Note: Could not clear cloud cart:', e);
      }
    }
  };

  const cartCount = (cart || []).reduce((acc, item) => acc + (item.quantity || 1), 0);
  const rawCartTotal = (cart || []).reduce(
    (acc, item) => acc + (item.product?.price || 0) * (item.quantity || 1),
    0
  );
  const cartTotal = Number((rawCartTotal || 0).toFixed(2));

  const couponDiscount = appliedCoupon
    ? appliedCoupon.type === 'PERCENTAGE'
      ? Number((((cartTotal * (appliedCoupon.value || 0)) / 100) || 0).toFixed(2))
      : Number((Math.min(cartTotal, appliedCoupon.value || 0) || 0).toFixed(2))
    : 0;

  const deliveryFee = typeof storeSettings.deliveryFee === 'number' && storeSettings.deliveryFee !== 100 ? storeSettings.deliveryFee : 0.00;

  // --- Auth & Role Switching ---
  const loginWithGoogle = async (): Promise<{ success: boolean; message?: string }> => {
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const fbUser = result.user;
      const userDocRef = doc(db, 'users', fbUser.uid);
      const userSnap = await getDoc(userDocRef);
      
      let loggedUser: User;
      const isMasterAdminEmail = fbUser.email?.toLowerCase().trim() === 'khevineoliveira@gmail.com';

      if (userSnap.exists()) {
        loggedUser = userSnap.data() as User;
        if (isMasterAdminEmail) {
          loggedUser.role = 'ADMIN';
          loggedUser.staffRole = 'Administrador Master';
          loggedUser.isMaster = true;
          await setDoc(userDocRef, cleanUndefinedForFirestore(loggedUser), { merge: true });
        }
      } else {
        loggedUser = {
          id: fbUser.uid,
          name: fbUser.displayName || (isMasterAdminEmail ? 'Khevine Oliveira' : fbUser.email?.split('@')[0] || 'Cliente'),
          email: fbUser.email || '',
          role: isMasterAdminEmail ? 'ADMIN' : 'CLIENTE',
          staffRole: isMasterAdminEmail ? 'Administrador Master' : undefined,
          isMaster: isMasterAdminEmail,
          phone: fbUser.phoneNumber || '(11) 99999-0000',
          photoURL: fbUser.photoURL || undefined,
          addresses: [
            {
              street: 'Av. Paulista',
              number: '1000',
              neighborhood: 'Bela Vista',
              city: 'São Paulo',
              state: 'SP',
              zipCode: '01310-100',
            },
          ],
        };
        await setDoc(userDocRef, cleanUndefinedForFirestore(loggedUser));
      }
      
      setCurrentUser(loggedUser);
      if (isMasterAdminEmail) {
        setCurrentView('admin');
        showToast(`Bem-vindo, Khevine Oliveira (Administrador Master)!`);
      } else {
        setCurrentView('store');
        showToast(`Bem-vindo(a), ${loggedUser.name}!`);
      }
      return { success: true };
    } catch (err: unknown) {
      console.error('Google Sign-In Error:', err);
      const errMsg = err instanceof Error ? err.message : 'Falha na autenticação com o Google';
      return { success: false, message: errMsg };
    }
  };

  const loginStaffOrAdmin = (
    emailInput: string,
    passwordInput: string
  ): { success: boolean; message: string; role?: 'ADMIN' | 'CLIENTE'; employee?: Employee } => {
    const cleanEmail = emailInput.trim().toLowerCase();
    const cleanPass = passwordInput.trim();

    // Brute-force protection: check active lockout
    const now = Date.now();
    if (lockoutUntilRef.current && now < lockoutUntilRef.current) {
      const waitSeconds = Math.ceil((lockoutUntilRef.current - now) / 1000);
      return {
        success: false,
        message: `Muitas tentativas incorretas. Por motivos de segurança, aguarde ${waitSeconds} segundos.`,
      };
    }

    // Check if master admin (khevineoliveira@gmail.com with password Aa88176895)
    const isMasterUser =
      cleanEmail === 'khevineoliveira@gmail.com' &&
      (cleanPass === 'Aa88176895' || cleanPass === 'aa88176895');

    if (isMasterUser) {
      failedAttemptsRef.current = 0;
      lockoutUntilRef.current = null;

      const masterUser: User = {
        ...ADMIN_USER,
        isMaster: true,
      };
      setCurrentUser(masterUser);
      setCurrentView('admin');
      showToast('Bem-vindo ao Painel Administrador Master ERP!');
      return { success: true, message: 'Acesso concedido ao Painel Administrativo Master.', role: 'ADMIN' };
    }

    // Check against registered employees in the system
    const emp = employees.find(
      (e) => e.email && e.email.toLowerCase().trim() === cleanEmail && e.status === 'Ativo'
    );

    if (emp) {
      // Validate password (default or custom)
      const validPass = emp.password || 'pep@2026';
      if (cleanPass === validPass) {
        failedAttemptsRef.current = 0;
        lockoutUntilRef.current = null;

        const staffUser: User = {
          id: emp.id,
          name: emp.name,
          email: emp.email,
          role: 'ADMIN',
          phone: emp.phone,
          staffRole: emp.role,
          isMaster: false,
          addresses: [],
          permissions: emp.permissions,
        };
        setCurrentUser(staffUser);
        setCurrentView('admin');
        showToast(`Bem-vindo(a), ${emp.name} (${emp.role})!`);
        return { success: true, message: `Acesso liberado como ${emp.role}.`, role: 'ADMIN', employee: emp };
      }
    }

    // Increment failed attempts and trigger lockout if limit reached
    failedAttemptsRef.current += 1;
    if (failedAttemptsRef.current >= 5) {
      lockoutUntilRef.current = now + 60000; // 60-second cooldown
      failedAttemptsRef.current = 0;
      return {
        success: false,
        message: 'Muitas tentativas consecutivas incorretas. Sistema temporariamente bloqueado por 60 segundos.',
      };
    }

    // Generic OWASP authentication failure message to prevent username harvesting
    return {
      success: false,
      message: 'Credenciais inválidas. Verifique seu e-mail corporativo e senha cadastrada.',
    };
  };

  const loginUser = (email: string, role: 'CLIENTE' | 'ADMIN' = 'CLIENTE') => {
    // Only grant ADMIN if user is verified as master admin email
    if (role === 'ADMIN' && email.trim().toLowerCase() === 'khevineoliveira@gmail.com') {
      setCurrentUser(ADMIN_USER);
      showToast('Bem-vindo ao Painel Administrador ERP!');
    } else {
      setCurrentUser({
        ...CURRENT_CLIENT_USER,
        email,
      });
      showToast('Login realizado com sucesso!');
    }
    return true;
  };

  const logoutUser = () => {
    try {
      signOut(auth);
    } catch {
      // ignore
    }
    // Clean sensitive cached administrative data from local storage
    localStorage.removeItem('peptide_employees');
    localStorage.removeItem('peptide_finances');

    // Save current user cart to local storage under user key before clearing general cart
    const userKey = getUserKey(currentUser);
    if (userKey && cart.length > 0) {
      localStorage.setItem(`peptide_cart_${userKey}`, JSON.stringify(cart));
      try {
        setDoc(
          doc(db, 'userCarts', userKey),
          cleanUndefinedForFirestore({
            items: cart,
            userId: currentUser?.id || userKey,
            userEmail: currentUser?.email || '',
            updatedAt: new Date().toISOString(),
          }),
          { merge: true }
        ).catch(() => {});
      } catch {}
    }

    setCart([]);
    localStorage.removeItem('peptide_cart');
    localStorage.removeItem('peptide_cart_backup');

    setCurrentUser(null);
    setCurrentView('store');
    showToast('Você saiu da sua conta.');
  };

  const switchUserRole = (role: 'CLIENTE' | 'ADMIN') => {
    if (role === 'ADMIN') {
      // Security: Only allow switching to ADMIN if currently already verified as ADMIN or master
      if (currentUser?.role === 'ADMIN' || currentUser?.isMaster) {
        setCurrentView('admin');
        showToast('Alternado para: Painel Administrador');
      } else {
        showToast('Acesso restrito. Faça login com credenciais de Administrador.');
      }
    } else {
      setCurrentUser((prev) => prev ? { ...prev, role: 'CLIENTE' } : CURRENT_CLIENT_USER);
      if (currentView === 'admin') setCurrentView('store');
      showToast('Alternado para visualização de Cliente');
    }
  };

  const registerClientAccount = async (
    name: string,
    email: string,
    password?: string,
    phone?: string
  ): Promise<{ success: boolean; message?: string }> => {
    try {
      const cleanEmail = email.trim().toLowerCase();
      const userId = `usr-${Date.now()}`;
      const newUser: User = {
        id: userId,
        name: name.trim() || cleanEmail.split('@')[0],
        email: cleanEmail,
        role: 'CLIENTE',
        phone: phone || '(11) 99999-0000',
        password: password,
        addresses: [
          {
            street: 'Av. Paulista',
            number: '1000',
            neighborhood: 'Bela Vista',
            city: 'São Paulo',
            state: 'SP',
            zipCode: '01310-100',
          },
        ],
        savedDoseProtocols: [],
        injectionLogs: [],
        createdAt: new Date().toISOString(),
      };

      setCurrentUser(newUser);
      localStorage.setItem('peptide_user', JSON.stringify(newUser));

      try {
        await setDoc(doc(db, 'users', userId), cleanUndefinedForFirestore(newUser));
      } catch (e) {
        console.error('Error saving user to Firestore:', e);
      }

      showToast(`Conta criada com sucesso! Bem-vindo(a), ${newUser.name}!`);
      return { success: true };
    } catch (err: any) {
      return { success: false, message: err?.message || 'Erro ao criar conta.' };
    }
  };

  const loginClientWithEmail = async (
    email: string,
    password?: string
  ): Promise<{ success: boolean; message?: string }> => {
    try {
      const cleanEmail = email.trim().toLowerCase();
      
      try {
        const q = query(collection(db, 'users'), where('email', '==', cleanEmail));
        const snap = await getDocs(q);
        if (!snap.empty) {
          const userData = snap.docs[0].data() as User;
          setCurrentUser(userData);
          localStorage.setItem('peptide_user', JSON.stringify(userData));
          showToast(`Bem-vindo(a) de volta, ${userData.name}!`);
          return { success: true };
        }
      } catch (e) {
        console.log('Error querying user in Firestore:', e);
      }

      const fallbackUser: User = {
        id: `usr-${Date.now()}`,
        name: cleanEmail.split('@')[0],
        email: cleanEmail,
        role: 'CLIENTE',
        phone: '(11) 99999-0000',
        addresses: [
          {
            street: 'Av. Paulista',
            number: '1000',
            neighborhood: 'Bela Vista',
            city: 'São Paulo',
            state: 'SP',
            zipCode: '01310-100',
          },
        ],
        savedDoseProtocols: [],
        createdAt: new Date().toISOString(),
      };

      setCurrentUser(fallbackUser);
      localStorage.setItem('peptide_user', JSON.stringify(fallbackUser));

      try {
        await setDoc(doc(db, 'users', fallbackUser.id), cleanUndefinedForFirestore(fallbackUser));
      } catch (e) {}

      showToast(`Login realizado com sucesso! Bem-vindo(a), ${fallbackUser.name}!`);
      return { success: true };
    } catch (err: any) {
      return { success: false, message: err?.message || 'Falha no login.' };
    }
  };

  const updateUserProfile = async (data: Partial<User>) => {
    if (!currentUser) return;
    const updatedUser: User = {
      ...currentUser,
      ...data,
      updatedAt: new Date().toISOString(),
    };
    setCurrentUser(updatedUser);
    localStorage.setItem('peptide_user', JSON.stringify(updatedUser));

    try {
      if (updatedUser.id) {
        await setDoc(doc(db, 'users', updatedUser.id), cleanUndefinedForFirestore(updatedUser), { merge: true });
      }
    } catch (e) {
      console.error('Error updating user profile in Firestore:', e);
    }
    showToast('Dados cadastrais atualizados com sucesso!');
  };

  const saveDoseProtocol = async (protocol: Omit<SavedDoseProtocol, 'id' | 'savedAt'>): Promise<SavedDoseProtocol | null> => {
    if (!currentUser) {
      setIsAuthOpen(true);
      showToast('Faça login ou cadastre-se para salvar seus protocolos personalizados.');
      return null;
    }

    const newProtocol: SavedDoseProtocol = {
      ...protocol,
      id: `proto-${Date.now()}`,
      savedAt: new Date().toISOString(),
    };

    const existingProtocols = currentUser.savedDoseProtocols || [];
    const updatedProtocols = [newProtocol, ...existingProtocols.filter(p => p.productName !== newProtocol.productName || p.dosageLabel !== newProtocol.dosageLabel)];

    const updatedUser: User = {
      ...currentUser,
      savedDoseProtocols: updatedProtocols,
      dosageProfile: {
        lastSelectedProductId: newProtocol.productId,
        vialQuantityMg: newProtocol.vialMg,
        waterVolumeMl: newProtocol.waterMl,
        targetDoseValue: newProtocol.doseValue,
        targetDoseUnit: newProtocol.doseUnit,
        syringeType: newProtocol.syringeType,
        frequency: newProtocol.frequency,
        updatedAt: new Date().toISOString(),
      }
    };

    setCurrentUser(updatedUser);
    localStorage.setItem('peptide_user', JSON.stringify(updatedUser));

    try {
      if (updatedUser.id) {
        await setDoc(doc(db, 'users', updatedUser.id), cleanUndefinedForFirestore(updatedUser), { merge: true });
      }
    } catch (e) {
      console.error('Error saving dose protocol in Firestore:', e);
    }

    showToast(`Protocolo de ${newProtocol.productName} salvo no seu perfil!`);
    return newProtocol;
  };

  const deleteDoseProtocol = async (protocolId: string): Promise<boolean> => {
    if (!currentUser) return false;
    const updatedProtocols = (currentUser.savedDoseProtocols || []).filter(p => p.id !== protocolId);
    const updatedUser: User = {
      ...currentUser,
      savedDoseProtocols: updatedProtocols,
    };
    setCurrentUser(updatedUser);
    localStorage.setItem('peptide_user', JSON.stringify(updatedUser));

    try {
      if (updatedUser.id) {
        await setDoc(doc(db, 'users', updatedUser.id), cleanUndefinedForFirestore(updatedUser), { merge: true });
      }
    } catch (e) {
      console.error('Error deleting dose protocol from Firestore:', e);
    }
    showToast('Protocolo removido do seu perfil.');
    return true;
  };

  const saveDietProfile = async (dietProfile: User['dietProfile']): Promise<boolean> => {
    if (!currentUser) {
      setIsAuthOpen(true);
      showToast('Faça login para salvar seus dados e metas nutricionais no perfil.');
      return false;
    }

    const updatedUser: User = {
      ...currentUser,
      dietProfile: {
        ...dietProfile!,
        updatedAt: new Date().toISOString(),
      }
    };

    setCurrentUser(updatedUser);
    localStorage.setItem('peptide_user', JSON.stringify(updatedUser));

    try {
      if (updatedUser.id) {
        await setDoc(doc(db, 'users', updatedUser.id), cleanUndefinedForFirestore(updatedUser), { merge: true });
      }
    } catch (e) {
      console.error('Error saving diet profile in Firestore:', e);
    }

    showToast('Metas e perfil nutricional salvos na nuvem!');
    return true;
  };

  const saveInjectionRecord = async (record: Omit<InjectionRecord, 'id'>): Promise<InjectionRecord | null> => {
    if (!currentUser) {
      setIsAuthOpen(true);
      showToast('Faça login para registrar suas aplicações no histórico.');
      return null;
    }

    const newRecord: InjectionRecord = {
      ...record,
      id: `inj-${Date.now()}`,
    };

    const existingLogs = currentUser.injectionLogs || [];
    const updatedLogs = [newRecord, ...existingLogs];

    const updatedUser: User = {
      ...currentUser,
      injectionLogs: updatedLogs,
    };

    setCurrentUser(updatedUser);
    localStorage.setItem('peptide_user', JSON.stringify(updatedUser));

    try {
      if (updatedUser.id) {
        await setDoc(doc(db, 'users', updatedUser.id), cleanUndefinedForFirestore(updatedUser), { merge: true });
      }
    } catch (e) {
      console.error('Error saving injection log to Firestore:', e);
    }

    showToast(`Aplicação de ${record.peptideName} salva no histórico!`);
    return newRecord;
  };

  const deleteInjectionRecord = async (recordId: string): Promise<boolean> => {
    if (!currentUser) return false;
    const updatedLogs = (currentUser.injectionLogs || []).filter(l => l.id !== recordId);
    const updatedUser: User = {
      ...currentUser,
      injectionLogs: updatedLogs,
    };
    setCurrentUser(updatedUser);
    localStorage.setItem('peptide_user', JSON.stringify(updatedUser));

    try {
      if (updatedUser.id) {
        await setDoc(doc(db, 'users', updatedUser.id), cleanUndefinedForFirestore(updatedUser), { merge: true });
      }
    } catch (e) {
      console.error('Error deleting injection log from Firestore:', e);
    }
    showToast('Registro de aplicação removido.');
    return true;
  };

  const getClientActiveBenefit = useCallback((user: User | null = currentUser) => {
    if (!user || !user.repurchaseBenefit) {
      return {
        hasBenefit: false,
        isActive: false,
        isExpired: false,
        daysRemaining: 0,
        hoursRemaining: 0,
        expiresAtFormatted: '',
        benefit: undefined,
      };
    }
    const expiresAt = new Date(user.repurchaseBenefit.expiresAt);
    const now = new Date();
    const diffMs = expiresAt.getTime() - now.getTime();
    const isActive = diffMs > 0;
    const daysRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    const hoursRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60)));

    return {
      hasBenefit: true,
      isActive,
      isExpired: !isActive,
      daysRemaining,
      hoursRemaining,
      expiresAtFormatted: expiresAt.toLocaleDateString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
      benefit: user.repurchaseBenefit,
    };
  }, [currentUser]);

  // --- Orders & Finances ---
  const createOrder = (orderData: {
    customer: { name: string; email: string; phone: string; cpf?: string };
    address: Address;
    paymentMethod: 'PIX' | 'Cartão de Crédito' | 'Boleto' | 'WhatsApp / A Combinar';
    discount?: number;
    shipping?: number;
    notes?: string;
    couponCode?: string;
  }): Order => {
    const subtotal = Number((cartTotal || 0).toFixed(2));
    const shipping = Number((orderData.shipping !== undefined ? (orderData.shipping || 0) : (deliveryFee || 0)).toFixed(2));
    const discount = Number((orderData.discount !== undefined ? (orderData.discount || 0) : (couponDiscount || 0)).toFixed(2));
    const total = Number(Math.max(0, subtotal + shipping - discount).toFixed(2));

    const sanitizedItems = sanitizeOrderItems([...cart], products);
    const newOrder: Order = {
      id: `ord-${Date.now()}`,
      orderNumber: generateUniqueOrderNumber(orders),
      createdAt: new Date().toISOString(),
      customer: orderData.customer,
      address: orderData.address,
      items: stripHeavyItemFields(sanitizedItems),
      subtotal,
      shipping,
      discount,
      total,
      status: 'Pendente',
      paymentMethod: orderData.paymentMethod,
      notes: orderData.notes,
      history: [createHistoryEntry(orderData.customer.name || 'Cliente', 'Pedido criado na loja')],
    };

    const supabase = getSupabaseClient();

    // Save order
    setOrders((prev) => [newOrder, ...prev]);

    // Persist remotely (Firestore + Supabase). The order is kept in a local outbox
    // until at least one database confirms, and retried if the tab was suspended
    // (e.g. the customer switched to the WhatsApp app before the write finished).
    addToPendingOrderOutbox(newOrder);
    trackOrderSave(newOrder);

    // Automatic 12-day coupon calculation and user profile update:
    // If client paid shipping fee (shipping > 0), grant / refresh their 12-day automatic free delivery coupon!
    if (currentUser) {
      const nowIso = new Date().toISOString();
      const twelveDaysMs = 12 * 24 * 60 * 60 * 1000;
      const expiryIso = new Date(Date.now() + twelveDaysMs).toISOString();

      let updatedUser: User = { ...currentUser };

      if (shipping > 0) {
        // Grant / renew 12-day free shipping benefit starting from this order
        const newBenefit: RepurchaseBenefit = {
          couponCode: 'FRETEGRATIS12D',
          firstOrderId: newOrder.id,
          firstOrderNumber: newOrder.orderNumber,
          firstOrderDate: nowIso,
          expiresAt: expiryIso,
          discountAmount: shipping,
          isUsed: false,
        };
        updatedUser = {
          ...updatedUser,
          repurchaseBenefit: newBenefit,
          updatedAt: nowIso,
        };
        showToast('🎉 Pedido realizado! Você ganhou um Cupom Automático de Frete Grátis válido por 12 dias para suas próximas compras!');
      } else if (currentUser.repurchaseBenefit) {
        // Free shipping benefit was enjoyed
        const activeBenefit = getClientActiveBenefit(currentUser);
        if (activeBenefit.isActive) {
          updatedUser = {
            ...updatedUser,
            repurchaseBenefit: {
              ...currentUser.repurchaseBenefit,
              isUsed: true,
              usedInOrderId: newOrder.id,
              usedAt: nowIso,
            },
            updatedAt: nowIso,
          };
          showToast('🚀 Benefício de Frete Grátis aplicado com sucesso!');
        }
      }

      setCurrentUser(updatedUser);
      localStorage.setItem('peptide_user', JSON.stringify(updatedUser));
      try {
        if (updatedUser.id) {
          setDoc(doc(db, 'users', updatedUser.id), cleanUndefinedForFirestore(updatedUser), { merge: true });
        }
      } catch (err) {
        console.error('Error updating repurchaseBenefit in Firestore:', err);
      }
    }

    // If coupon was applied, increment its usage and sync
    if (orderData.couponCode || appliedCoupon) {
      const codeToUpdate = (orderData.couponCode || appliedCoupon?.code)?.toUpperCase();
      if (codeToUpdate) {
        const matchedCoupon = coupons.find((c) => c.code === codeToUpdate);
        if (matchedCoupon) {
          const newUsage = (matchedCoupon.usageCount || 0) + 1;
          setCoupons((prev) =>
            prev.map((c) =>
              c.code === codeToUpdate ? { ...c, usageCount: newUsage } : c
            )
          );
          if (supabase) {
            supabase.from('coupons').update({ usage_count: newUsage }).eq('id', matchedCoupon.id).then();
          }
          try {
            setDoc(doc(db, 'coupons', matchedCoupon.id), cleanUndefinedForFirestore({ usageCount: newUsage }), { merge: true });
          } catch (e) {
            console.log('Error updating coupon usage in Firestore:', e);
          }
        }
      }
      setAppliedCoupon(null);
    }

    // Financial entry
    const newTx: FinancialTransaction = {
      id: `tx-${Date.now()}`,
      date: new Date().toISOString().split('T')[0],
      type: 'ENTRADA',
      description: `Venda ${newOrder.orderNumber} (${newOrder.paymentMethod})`,
      category: 'Venda de Produtos',
      amount: newOrder.total,
      orderId: newOrder.id,
    };
    setFinancialTransactions((prev) => [newTx, ...prev]);

    if (supabase) {
      supabase.from('financial_transactions').insert(mapFinToDB(newTx)).then();
    }

    try {
      setDoc(doc(db, 'financialTransactions', newTx.id), cleanUndefinedForFirestore(newTx));
    } catch (e) {
      console.log('Error saving transaction in Firestore:', e);
    }

    clearCart();
    return newOrder;
  };

  const createManualOrder = async (orderData: {
    customer: { name: string; email?: string; phone: string; cpf?: string };
    address?: Partial<Address>;
    items: CartItem[];
    subtotal?: number;
    shipping?: number;
    discount?: number;
    additionalAmount?: number;
    paymentMethod: 'PIX' | 'Cartão de Crédito' | 'Boleto' | 'WhatsApp / A Combinar';
    status?: OrderStatus;
    paidAmount?: number;
    remainingAmount?: number;
    dueDate?: string;
    notes?: string;
    clearedBy?: string;
  }): Promise<Order> => {
    const sanitizedItems = sanitizeOrderItems(orderData.items || [], products);
    const computedSubtotal = orderData.subtotal !== undefined
      ? orderData.subtotal
      : sanitizedItems.reduce((acc, it) => acc + (it.product?.price || 0) * (it.quantity || 1), 0);
    const shipping = Number((orderData.shipping || 0).toFixed(2));
    const discount = Number((orderData.discount || 0).toFixed(2));
    const additionalAmount = Number((orderData.additionalAmount || 0).toFixed(2));
    const total = Number(Math.max(0, computedSubtotal + shipping + additionalAmount - discount).toFixed(2));
    const currentStatus: OrderStatus = orderData.status || 'Pago';
    const isPaid = currentStatus === 'Pago' || currentStatus === 'Entregue' || currentStatus === 'Em Separação' || currentStatus === 'Enviado';
    const operator = orderData.clearedBy || currentUser?.name || 'Administrador Master';

    const parsedPaid = orderData.paidAmount !== undefined 
      ? Number(orderData.paidAmount) 
      : (isPaid ? total : 0);
    const parsedRemaining = orderData.remainingAmount !== undefined 
      ? Number(orderData.remainingAmount) 
      : Math.max(0, Number((total - parsedPaid).toFixed(2)));

    const newOrder: Order = {
      id: `ord-${Date.now()}`,
      orderNumber: generateUniqueOrderNumber(orders),
      createdAt: new Date().toISOString(),
      customer: {
        name: orderData.customer.name.trim(),
        email: (orderData.customer.email || '').trim() || 'cliente.direto@peptideimports.com.br',
        phone: (orderData.customer.phone || '').trim(),
        cpf: (orderData.customer.cpf || '').trim() || undefined,
      },
      address: {
        street: orderData.address?.street?.trim() || 'Balcão / A Combinar',
        number: orderData.address?.number?.trim() || 'S/N',
        complement: orderData.address?.complement?.trim() || '',
        neighborhood: orderData.address?.neighborhood?.trim() || 'Centro',
        city: orderData.address?.city?.trim() || 'São Paulo',
        state: orderData.address?.state?.trim() || 'SP',
        zipCode: orderData.address?.zipCode?.trim() || '01000-000',
      },
      items: sanitizedItems,
      subtotal: Number(computedSubtotal.toFixed(2)),
      shipping,
      discount,
      additionalAmount,
      total,
      paidAmount: parsedPaid,
      remainingAmount: parsedRemaining,
      dueDate: orderData.dueDate || undefined,
      status: currentStatus,
      paymentMethod: orderData.paymentMethod,
      notes: orderData.notes || 'Pedido manual registrado via painel ERP.',
      clearedManuallyAt: (isPaid || currentStatus === 'Pago Parcial') ? new Date().toLocaleString('pt-BR') : undefined,
      clearedBy: (isPaid || currentStatus === 'Pago Parcial') ? operator : undefined,
      history: [createHistoryEntry(operator, `Pedido manual criado (status: ${currentStatus})`)],
    };

    // Update orders in state and localStorage
    setOrders((prev) => {
      const updated = [newOrder, ...prev];
      try {
        localStorage.setItem('peptide_orders', JSON.stringify(updated));
      } catch (e) {
        console.error('Error saving orders to localStorage:', e);
      }
      return updated;
    });

    // Decrement stock for ordered items
    if (orderData.items && orderData.items.length > 0) {
      setProducts((prevProducts) => {
        const updatedProds = prevProducts.map((p) => {
          const matchedItem = orderData.items.find((it) => it.product?.id === p.id);
          if (matchedItem) {
            const newStock = Math.max(0, (p.stock || 0) - (matchedItem.quantity || 1));
            return { ...p, stock: newStock };
          }
          return p;
        });
        try {
          localStorage.setItem('peptide_products', JSON.stringify(updatedProds));
        } catch {}
        return updatedProds;
      });
    }

    // Save to Supabase
    const supabase = getSupabaseClient();
    if (supabase) {
      supabase.from('orders').insert(mapOrderToDB(newOrder)).then();
    }

    // Save to Firestore
    try {
      await setDoc(doc(db, 'orders', newOrder.id), cleanUndefinedForFirestore(newOrder));
    } catch (e) {
      console.log('Error saving manual order in Firestore:', e);
    }

    // Create linked financial transaction
    const newTx: FinancialTransaction = {
      id: `tx-${Date.now()}`,
      date: new Date().toISOString().split('T')[0],
      type: 'ENTRADA',
      description: `Venda ${newOrder.orderNumber} (${newOrder.paymentMethod}) - Pedido Manual`,
      category: 'Venda de Produtos',
      amount: newOrder.total,
      orderId: newOrder.id,
    };

    setFinancialTransactions((prev) => {
      const updated = [newTx, ...prev];
      try {
        localStorage.setItem('peptide_finances', JSON.stringify(updated));
      } catch {}
      return updated;
    });

    if (supabase) {
      supabase.from('financial_transactions').insert(mapFinToDB(newTx)).then();
    }

    try {
      await setDoc(doc(db, 'financialTransactions', newTx.id), cleanUndefinedForFirestore(newTx));
    } catch (e) {
      console.log('Error saving transaction for manual order in Firestore:', e);
    }

    showToast(`Pedido manual ${newOrder.orderNumber} (R$ ${newOrder.total.toFixed(2).replace('.', ',')}) registrado com sucesso!`);
    return newOrder;
  };

  const updateOrder = async (orderId: string, updatedData: Partial<Order>): Promise<boolean> => {
    const isoTimestamp = new Date().toISOString();
    let updatedOrderObj: Order | null = null;

    setOrders((prev) => {
      const updatedList = prev.map((order) => {
        if (order.id === orderId) {
          const sanitizedItems =
            updatedData.items !== undefined
              ? sanitizeOrderItems(updatedData.items, products)
              : order.items;

          const computedSubtotal =
            updatedData.subtotal !== undefined
              ? updatedData.subtotal
              : updatedData.items !== undefined
              ? (sanitizedItems || []).reduce((acc, it) => acc + (it.product?.price || 0) * (it.quantity || 1), 0)
              : order.subtotal;

          const shipping = updatedData.shipping !== undefined ? Number(updatedData.shipping) : (order.shipping || 0);
          const discount = updatedData.discount !== undefined ? Number(updatedData.discount) : (order.discount || 0);
          const additionalAmount = updatedData.additionalAmount !== undefined ? Number(updatedData.additionalAmount) : (order.additionalAmount || 0);
          const total =
            updatedData.total !== undefined
              ? Number(updatedData.total)
              : Number(Math.max(0, computedSubtotal + shipping + additionalAmount - discount).toFixed(2));

          const effectiveStatus = updatedData.status || order.status;
          const isPaidStatus = effectiveStatus === 'Pago' || effectiveStatus === 'Entregue' || effectiveStatus === 'Enviado';
          const resolvedClearedAt = updatedData.clearedManuallyAt !== undefined
            ? updatedData.clearedManuallyAt
            : (isPaidStatus ? (order.clearedManuallyAt || new Date().toLocaleString('pt-BR')) : order.clearedManuallyAt);
          const resolvedClearedBy = updatedData.clearedBy !== undefined
            ? updatedData.clearedBy
            : (isPaidStatus ? (order.clearedBy || currentUser?.name || 'Administrador') : order.clearedBy);

          const { history: _ignoredHistory, ...updatedFields } = updatedData;
          const editedOrder: Order = {
            ...order,
            ...updatedFields,
            status: effectiveStatus,
            clearedManuallyAt: resolvedClearedAt,
            clearedBy: resolvedClearedBy,
            customer: {
              ...order.customer,
              ...(updatedData.customer || {}),
            },
            address: {
              ...order.address,
              ...(updatedData.address || {}),
            },
            items: sanitizedItems,
            subtotal: Number(computedSubtotal.toFixed(2)),
            shipping: Number(shipping.toFixed(2)),
            discount: Number(discount.toFixed(2)),
            additionalAmount: Number(additionalAmount.toFixed(2)),
            total: Number(total.toFixed(2)),
            updatedAt: isoTimestamp,
          };
          updatedOrderObj = withHistory(order, editedOrder, currentUser?.name || 'Administrador', 'Pedido editado');
          return updatedOrderObj;
        }
        return order;
      });

      try {
        localStorage.setItem('peptide_orders', JSON.stringify(updatedList));
      } catch (e) {
        console.error('Error saving orders to localStorage:', e);
      }
      return updatedList;
    });

    if (!updatedOrderObj) return false;
    const finalOrder = updatedOrderObj as Order;

    // Save to Supabase
    const supabase = getSupabaseClient();
    if (supabase) {
      supabase
        .from('orders')
        .upsert(mapOrderToDB(finalOrder))
        .then((res) => {
          if (res.error) console.log('Supabase order update info:', res.error.message);
        });
    }

    // Save to Firestore
    try {
      await setDoc(doc(db, 'orders', orderId), cleanUndefinedForFirestore(finalOrder), { merge: true });
    } catch (e) {
      console.log('Error updating order in Firestore:', e);
    }

    // Update linked financial transaction if existing
    setFinancialTransactions((prev) => {
      const updatedFinances = prev.map((tx) => {
        if (tx.orderId === orderId) {
          return {
            ...tx,
            amount: finalOrder.total,
            description: `Venda ${finalOrder.orderNumber} (${finalOrder.paymentMethod}) - Pedido Atualizado`,
          };
        }
        return tx;
      });
      try {
        localStorage.setItem('peptide_finances', JSON.stringify(updatedFinances));
      } catch {}
      return updatedFinances;
    });

    if (supabase) {
      supabase
        .from('financial_transactions')
        .update({
          amount: finalOrder.total,
          description: `Venda ${finalOrder.orderNumber} (${finalOrder.paymentMethod}) - Pedido Atualizado`,
        })
        .eq('order_id', orderId)
        .then();
    }

    try {
      const finQuery = query(collection(db, 'financialTransactions'), where('orderId', '==', orderId));
      const finSnap = await getDocs(finQuery);
      finSnap.forEach(async (d) => {
        try {
          await updateDoc(doc(db, 'financialTransactions', d.id), {
            amount: finalOrder.total,
            description: `Venda ${finalOrder.orderNumber} (${finalOrder.paymentMethod}) - Pedido Atualizado`,
          });
        } catch {}
      });
    } catch (e) {
      console.log('Error updating linked financial transaction in Firestore:', e);
    }

    showToast(`Pedido ${finalOrder.orderNumber} atualizado com sucesso!`);
    return true;
  };

  const updateOrderStatus = async (orderId: string, status: OrderStatus, trackingCode?: string) => {
    const timestamp = new Date().toLocaleString('pt-BR');
    const isoTimestamp = new Date().toISOString();
    const isPaid = status === 'Pago' || status === 'Entregue' || status === 'Enviado' || status === 'Em Separação';
    const operator = currentUser?.name || 'Administrador';

    let updatedList: Order[] = [];
    setOrders((prev) => {
      updatedList = prev.map((order) => {
        if (order.id === orderId) {
          const finalPaid = isPaid ? (order.paidAmount !== undefined && order.paidAmount > 0 ? order.paidAmount : order.total) : order.paidAmount;
          const finalRemaining = isPaid ? Math.max(0, order.total - (finalPaid || order.total)) : order.remainingAmount;
          return withHistory(order, {
            ...order,
            status,
            paidAmount: finalPaid,
            remainingAmount: finalRemaining,
            clearedManuallyAt: isPaid ? (order.clearedManuallyAt || timestamp) : order.clearedManuallyAt,
            clearedBy: isPaid ? (order.clearedBy || operator) : order.clearedBy,
            trackingCode: trackingCode !== undefined ? trackingCode : order.trackingCode,
            updatedAt: isoTimestamp,
          }, operator, 'Status alterado');
        }
        return order;
      });
      try {
        localStorage.setItem('peptide_orders', JSON.stringify(updatedList));
      } catch (e) {
        console.error('Error saving orders to localStorage:', e);
      }
      return updatedList;
    });

    const targetOrder = updatedList.find((o) => o.id === orderId);

    // 1. PRIMARY CLOUD PERSISTENCE: Save directly to Firestore first so status changes are guaranteed
    try {
      if (targetOrder) {
        await setDoc(
          doc(db, 'orders', orderId),
          cleanUndefinedForFirestore({
            ...targetOrder,
            status,
            updatedAt: isoTimestamp,
            statusUpdatedAt: isoTimestamp,
            statusUpdatedBy: operator,
          }),
          { merge: true }
        );
        console.log(`[Firebase] Status do pedido ${targetOrder.orderNumber} salvo no Firestore como: ${status}`);
      }
    } catch (e) {
      console.error('Error updating order status in Firestore:', e);
    }

    const supabase = getSupabaseClient();
    if (supabase && targetOrder) {
      supabase.from('orders').upsert(mapOrderToDB(targetOrder)).then((res) => {
        if (res.error) console.log('Supabase status update info:', res.error.message);
      });
      if (targetOrder.isClosed || targetOrder.closedAt) {
        supabase.from('closed_orders').upsert(mapOrderToDB(targetOrder)).then();
      }
    }
    showToast(`Status do pedido atualizado para: ${status}`);
  };

  const clearOrderManually = async (
    orderId: string,
    status: OrderStatus,
    clearedBy: string,
    notes?: string,
    paidAmount?: number,
    remainingAmount?: number,
    dueDate?: string
  ) => {
    const timestamp = new Date().toLocaleString('pt-BR');
    const isoTimestamp = new Date().toISOString();
    const operator = clearedBy || currentUser?.name || 'Administrador';
    const noteText = notes || 'Baixa manual confirmada pelo operador via WhatsApp.';

    let updatedList: Order[] = [];
    setOrders((prev) => {
      updatedList = prev.map((order) => {
        if (order.id === orderId) {
          const finalPaid = paidAmount !== undefined ? paidAmount : (status === 'Pago' || status === 'Entregue' || status === 'Enviado' ? order.total : order.paidAmount);
          const finalRemaining = remainingAmount !== undefined ? remainingAmount : (finalPaid !== undefined ? Math.max(0, order.total - finalPaid) : order.remainingAmount);
          const cleared: Order = {
            ...order,
            status,
            paidAmount: finalPaid,
            remainingAmount: finalRemaining,
            dueDate: dueDate !== undefined ? dueDate : order.dueDate,
            clearedManuallyAt: timestamp,
            clearedBy: operator,
            notes: noteText,
            updatedAt: isoTimestamp,
          };
          // A baixa is always logged, even when it only re-confirms the same values.
          return appendHistory(cleared, createHistoryEntry(operator, 'Baixa manual registrada', diffOrder(order, cleared)), order.history);
        }
        return order;
      });
      try {
        localStorage.setItem('peptide_orders', JSON.stringify(updatedList));
      } catch (e) {
        console.error('Error saving orders to localStorage:', e);
      }
      return updatedList;
    });

    const targetOrder = updatedList.find((o) => o.id === orderId);
    if (!targetOrder) return;

    // 1. PRIMARY CLOUD PERSISTENCE: Save directly to Firestore first so manual clearance & status are guaranteed
    try {
      await setDoc(
        doc(db, 'orders', orderId),
        cleanUndefinedForFirestore({
          ...targetOrder,
          status,
          updatedAt: isoTimestamp,
          statusUpdatedAt: isoTimestamp,
          statusUpdatedBy: operator,
        }),
        { merge: true }
      );
      console.log(`[Firebase] Baixa do pedido ${targetOrder.orderNumber} salva no Firestore com sucesso: ${status}`);
    } catch (e) {
      console.error('Error saving manual clearance in Firestore:', e);
    }

    const supabase = getSupabaseClient();
    if (supabase) {
      supabase.from('orders').upsert(mapOrderToDB(targetOrder)).then((res) => {
        if (res.error) console.log('Supabase clear order info:', res.error.message);
      });
      if (targetOrder.isClosed || targetOrder.closedAt) {
        supabase.from('closed_orders').upsert(mapOrderToDB(targetOrder)).then();
      }
    }
    showToast(`Baixa manual concluída e salva com sucesso! Status: ${status}`);
  };

  const addFinancialTransaction = (tx: Omit<FinancialTransaction, 'id'>) => {
    const newTx: FinancialTransaction = {
      ...tx,
      id: `tx-${Date.now()}`,
    };
    setFinancialTransactions((prev) => [newTx, ...prev]);

    const supabase = getSupabaseClient();
    if (supabase) {
      supabase.from('financial_transactions').insert(mapFinToDB(newTx)).then();
    }

    try {
      setDoc(doc(db, 'financialTransactions', newTx.id), cleanUndefinedForFirestore(newTx));
    } catch (e) {
      console.log('Error saving financial transaction in Firestore:', e);
    }
    showToast('Lançamento financeiro registrado com sucesso!');
  };

  const deleteFinancialTransaction = async (id: string): Promise<void> => {
    setFinancialTransactions((prev) => prev.filter((t) => t.id !== id));

    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.from('financial_transactions').delete().eq('id', id);
    }

    try {
      await deleteDoc(doc(db, 'financialTransactions', id));
    } catch (e) {
      console.log('Error deleting financial transaction from Firestore:', e);
    }
    showToast('Lançamento financeiro removido com sucesso.');
  };

  const deleteOrder = async (orderId: string): Promise<boolean> => {
    const orderBeingDeleted = orders.find((o) => o.id === orderId);

    // 0. If the order belongs to a closed or reopened cash session, subtract it from that session's totals
    if (orderBeingDeleted?.closedSessionId) {
      const t = orderBeingDeleted;
      const isOrderPaid = t.status === 'Pago' || t.status === 'Entregue' || t.status === 'Enviado';
      const isCancelled = t.status === 'Cancelado';
      const orderPaid = t.paidAmount !== undefined ? t.paidAmount : (isOrderPaid ? t.total : 0);
      const orderPending = t.remainingAmount !== undefined ? t.remainingAmount : (!isOrderPaid && !isCancelled ? t.total : 0);
      const updatedSessions = cashRegisterSessions.map((session) => {
        if (session.id !== t.closedSessionId) return session;
        return {
          ...session,
          totalOrders: Math.max(0, (session.totalOrders || 1) - 1),
          totalRevenue: isCancelled ? session.totalRevenue : Math.max(0, Number(((session.totalRevenue || 0) - (t.total || 0)).toFixed(2))),
          totalPaid: Math.max(0, Number(((session.totalPaid || 0) - (orderPaid || 0)).toFixed(2))),
          totalPending: Math.max(0, Number(((session.totalPending || 0) - (orderPending || 0)).toFixed(2))),
          orderIds: (session.orderIds || []).filter((id) => id !== orderId),
        };
      });
      setCashRegisterSessions(updatedSessions);
      try {
        localStorage.setItem('peptide_cash_sessions', JSON.stringify(updatedSessions));
        setDoc(doc(db, 'settings', 'cash_sessions'), { sessions: updatedSessions }, { merge: true }).catch(() => {});
      } catch {}
    }

    if (orderBeingDeleted?.reopenedSessionId) {
      const t = orderBeingDeleted;
      const isOrderPaid = t.status === 'Pago' || t.status === 'Entregue' || t.status === 'Enviado';
      const isCancelled = t.status === 'Cancelado';
      const orderPaid = t.paidAmount !== undefined ? t.paidAmount : (isOrderPaid ? t.total : 0);
      const orderPending = t.remainingAmount !== undefined ? t.remainingAmount : (!isOrderPaid && !isCancelled ? t.total : 0);
      const updatedReopened = reopenedCashSessions
        .map((session) => {
          if (session.id !== t.reopenedSessionId) return session;
          return {
            ...session,
            totalOrders: Math.max(0, (session.totalOrders || 1) - 1),
            totalRevenue: isCancelled ? session.totalRevenue : Math.max(0, Number(((session.totalRevenue || 0) - (t.total || 0)).toFixed(2))),
            totalPaid: Math.max(0, Number(((session.totalPaid || 0) - (orderPaid || 0)).toFixed(2))),
            totalPending: Math.max(0, Number(((session.totalPending || 0) - (orderPending || 0)).toFixed(2))),
            orderIds: (session.orderIds || []).filter((id) => id !== orderId),
          };
        })
        .filter((s) => s.totalOrders > 0);
      setReopenedCashSessions(updatedReopened);
      try {
        localStorage.setItem('peptide_reopened_sessions', JSON.stringify(updatedReopened));
        setDoc(doc(db, 'settings', 'reopened_sessions'), { sessions: updatedReopened }, { merge: true }).catch(() => {});
      } catch {}
    }

    // 1. Remove order from state
    setOrders((prev) => prev.filter((order) => order.id !== orderId));
    // 2. Remove associated financial transaction from state if linked
    setFinancialTransactions((prev) => prev.filter((tx) => tx.orderId !== orderId));

    // 3. Update localStorage
    try {
      const savedOrders = JSON.parse(localStorage.getItem('peptide_orders') || '[]');
      const filteredOrders = savedOrders.filter((o: Order) => o.id !== orderId);
      localStorage.setItem('peptide_orders', JSON.stringify(filteredOrders));

      const savedFinances = JSON.parse(localStorage.getItem('peptide_finances') || '[]');
      const filteredFinances = savedFinances.filter((t: FinancialTransaction) => t.orderId !== orderId);
      localStorage.setItem('peptide_finances', JSON.stringify(filteredFinances));
    } catch (e) {
      console.log('Error syncing deletion with localStorage:', e);
    }

    // 4. Delete order and linked transaction from Supabase
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.from('financial_transactions').delete().eq('order_id', orderId);
      await supabase.from('orders').delete().eq('id', orderId);
      await supabase.from('closed_orders').delete().eq('id', orderId);
    }

    // 5. Delete order document from Firestore
    try {
      await deleteDoc(doc(db, 'orders', orderId));
    } catch (e) {
      console.log('Error deleting order from Firestore:', e);
    }

    // 6. Delete linked financial transaction in Firestore if any
    try {
      const financesSnap = await getDocs(
        query(collection(db, 'financialTransactions'), where('orderId', '==', orderId))
      );
      financesSnap.forEach(async (d) => {
        try {
          await deleteDoc(doc(db, 'financialTransactions', d.id));
        } catch {}
      });
    } catch (e) {
      console.log('Error deleting linked financial transaction in Firestore:', e);
    }

    showToast('Pedido excluído com sucesso!');
    return true;
  };

  const clearAllOrders = async (): Promise<void> => {
    setOrders([]);
    localStorage.setItem('peptide_orders', '[]');

    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.from('orders').delete().neq('id', '');
    }

    try {
      const snap = await getDocs(collection(db, 'orders'));
      snap.forEach(async (d) => {
        try {
          await deleteDoc(doc(db, 'orders', d.id));
        } catch {}
      });
    } catch (e) {
      console.log('Error clearing all orders in Firestore:', e);
    }
    showToast('Todos os pedidos foram removidos com sucesso.');
  };

  const clearAllFinances = async (): Promise<void> => {
    setFinancialTransactions([]);
    localStorage.setItem('peptide_finances', '[]');

    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.from('financial_transactions').delete().neq('id', '');
    }

    try {
      const snap = await getDocs(collection(db, 'financialTransactions'));
      snap.forEach(async (d) => {
        try {
          await deleteDoc(doc(db, 'financialTransactions', d.id));
        } catch {}
      });
    } catch (e) {
      console.log('Error clearing all financial transactions in Firestore:', e);
    }
    showToast('Histórico financeiro zerado com sucesso.');
  };

  const closeCashRegister = async (
    password: string,
    notes?: string
  ): Promise<{ success: boolean; message: string; session?: CashRegisterSession }> => {
    if (password.trim() !== '8817') {
      return { success: false, message: 'Senha incorreta! Digite a senha 8817 para fechar o caixa.' };
    }

    // Get all orders that are currently in the active period (never include closed or reopened sessions)
    const activeOrders = orders.filter((o) => !o.isClosed && !o.closedAt && !o.isReopened);
    if (activeOrders.length === 0) {
      return {
        success: false,
        message: 'Não há pedidos no período atual para fechar o caixa. Todos os pedidos já estão arquivados.',
      };
    }

    const now = new Date();
    const sessionId = `caixa-${now.getTime()}`;
    const formattedDate = now.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    const sessionName = `Caixa #${cashRegisterSessions.length + 1} - ${formattedDate}`;

    let totalRevenue = 0;
    let totalPaid = 0;
    let totalPending = 0;

    activeOrders.forEach((o) => {
      totalRevenue += Number(o.total || 0);
      const isOrderPaid = o.status === 'Pago' || o.status === 'Entregue' || o.status === 'Enviado';
      const paid = o.paidAmount !== undefined ? o.paidAmount : (isOrderPaid ? o.total : 0);
      const pending = o.remainingAmount !== undefined ? o.remainingAmount : (!isOrderPaid && o.status !== 'Cancelado' ? o.total : 0);
      totalPaid += Number(paid || 0);
      totalPending += Number(pending || 0);
    });

    const newSession: CashRegisterSession = {
      id: sessionId,
      name: sessionName,
      closedAt: now.toISOString(),
      closedBy: currentUser?.name || currentUser?.email || 'Administrador',
      totalOrders: activeOrders.length,
      totalRevenue,
      totalPaid,
      totalPending,
      orderIds: activeOrders.map((o) => o.id),
      notes: notes?.trim() || undefined,
    };

    // 1. Mark orders as closed
    const activeOrderIds = new Set(activeOrders.map((o) => o.id));
    const closedBy = currentUser?.name || 'Administrador';
    const updatedOrders = orders.map((o) => {
      if (activeOrderIds.has(o.id)) {
        return withHistory(
          o,
          {
            ...o,
            isClosed: true,
            closedAt: now.toISOString(),
            closedSessionId: sessionId,
            closedSessionName: sessionName,
          },
          closedBy,
          'Caixa fechado'
        );
      }
      return o;
    });
    const historyById = new Map(updatedOrders.map((o) => [o.id, o.history] as const));

    setOrders(updatedOrders);
    localStorage.setItem('peptide_orders', JSON.stringify(updatedOrders));

    // 2. Add session
    const updatedSessions = [newSession, ...cashRegisterSessions];
    setCashRegisterSessions(updatedSessions);
    localStorage.setItem('peptide_cash_sessions', JSON.stringify(updatedSessions));

    // 3. Persist to Supabase: upsert into closed_orders and delete from active orders table
    try {
      const supabase = getSupabaseClient();
      if (supabase && isSupabaseConfigured()) {
        const closedDbOrders = updatedOrders.filter((o) => activeOrderIds.has(o.id)).map(mapOrderToDB);
        await supabase.from('closed_orders').upsert(closedDbOrders);
        await supabase.from('orders').delete().in('id', Array.from(activeOrderIds));
      }
    } catch (e) {
      console.warn('Supabase cash register closure sync note:', e);
    }

    // 4. Persist to Firestore
    try {
      for (const o of activeOrders) {
        await setDoc(
          doc(db, 'orders', o.id),
          {
            isClosed: true,
            closedAt: now.toISOString(),
            closedSessionId: sessionId,
            closedSessionName: sessionName,
            history: cleanUndefinedForFirestore(historyById.get(o.id) || []),
          },
          { merge: true }
        ).catch(() => {});
      }
      await setDoc(doc(db, 'settings', 'cash_sessions'), { sessions: updatedSessions }, { merge: true }).catch(() => {});
    } catch (e) {
      console.warn('Firestore cash register closure note:', e);
    }

    showToast(`🔒 Caixa fechado com sucesso! ${activeOrders.length} pedidos migrados para a tabela de fechados. Tela limpa para o novo período!`);
    return {
      success: true,
      message: `Caixa fechado com sucesso! ${activeOrders.length} pedidos migrados.`,
      session: newSession,
    };
  };

  const reopenOrderInActiveSession = async (orderId: string): Promise<boolean> => {
    let targetOrder: Order | undefined;
    let prevSessionId: string | undefined;

    const updatedOrders = orders.map((o) => {
      if (o.id === orderId) {
        prevSessionId = o.closedSessionId;
        targetOrder = withHistory(
          o,
          {
            ...o,
            isClosed: false,
            closedAt: undefined,
            closedSessionId: undefined,
            closedSessionName: undefined,
            isReopened: false,
            reopenedAt: undefined,
            reopenedBy: undefined,
            reopenedSessionId: undefined,
            reopenedSessionName: undefined,
          },
          currentUser?.name || 'Administrador',
          'Pedido reaberto no caixa ativo'
        );
        return targetOrder;
      }
      return o;
    });

    setOrders(updatedOrders);
    localStorage.setItem('peptide_orders', JSON.stringify(updatedOrders));

    // If order was in a session, update that session's metrics
    if (prevSessionId && targetOrder) {
      const isOrderPaid = targetOrder.status === 'Pago' || targetOrder.status === 'Entregue' || targetOrder.status === 'Enviado';
      const orderPaid = targetOrder.paidAmount !== undefined ? targetOrder.paidAmount : (isOrderPaid ? targetOrder.total : 0);
      const orderPending = targetOrder.remainingAmount !== undefined ? targetOrder.remainingAmount : (!isOrderPaid && targetOrder.status !== 'Cancelado' ? targetOrder.total : 0);

      const updatedSessions = cashRegisterSessions.map((session) => {
        if (session.id === prevSessionId) {
          const filteredIds = (session.orderIds || []).filter((id) => id !== orderId);
          return {
            ...session,
            totalOrders: Math.max(0, (session.totalOrders || 1) - 1),
            totalRevenue: Math.max(0, Number(((session.totalRevenue || 0) - targetOrder!.total).toFixed(2))),
            totalPaid: Math.max(0, Number(((session.totalPaid || 0) - orderPaid).toFixed(2))),
            totalPending: Math.max(0, Number(((session.totalPending || 0) - orderPending).toFixed(2))),
            orderIds: filteredIds,
          };
        }
        return session;
      });
      setCashRegisterSessions(updatedSessions);
      try {
        localStorage.setItem('peptide_cash_sessions', JSON.stringify(updatedSessions));
        setDoc(doc(db, 'settings', 'cash_sessions'), { sessions: updatedSessions }, { merge: true }).catch(() => {});
      } catch {}
    }

    if (targetOrder) {
      try {
        const supabase = getSupabaseClient();
        if (supabase && isSupabaseConfigured()) {
          await supabase.from('orders').upsert(mapOrderToDB(targetOrder));
          await supabase.from('closed_orders').delete().eq('id', orderId);
        }
        await setDoc(
          doc(db, 'orders', orderId),
          {
            isClosed: false,
            closedAt: null,
            closedSessionId: null,
            closedSessionName: null,
            history: cleanUndefinedForFirestore(targetOrder.history || []),
          },
          { merge: true }
        ).catch(() => {});
      } catch (e) {
        console.warn('Reopen order sync note:', e);
      }
    }

    showToast(`Pedido ${targetOrder?.orderNumber || orderId} reaberto e retornado para o caixa ativo!`);
    return true;
  };

  const clearClosedOrderManually = async (
    orderId: string,
    params: {
      status?: OrderStatus;
      paidAmount?: number;
      remainingAmount?: number;
      dueDate?: string;
      notes?: string;
      clearedBy?: string;
    }
  ): Promise<{ success: boolean; message: string }> => {
    const targetOrder = orders.find((o) => o.id === orderId);
    if (!targetOrder) {
      return { success: false, message: 'Pedido não encontrado.' };
    }

    const isoTimestamp = new Date().toISOString();
    const timestampFormatted = new Date().toLocaleString('pt-BR');
    const operator = params.clearedBy || currentUser?.name || 'Administrador';

    const previousPaid = targetOrder.paidAmount !== undefined
      ? targetOrder.paidAmount
      : ((targetOrder.status === 'Pago' || targetOrder.status === 'Entregue' || targetOrder.status === 'Enviado') ? targetOrder.total : 0);

    const total = targetOrder.total || 0;
    const newPaidAmount = params.paidAmount !== undefined ? Number(params.paidAmount) : total;
    const newRemainingAmount = params.remainingAmount !== undefined
      ? Number(params.remainingAmount)
      : Math.max(0, Number((total - newPaidAmount).toFixed(2)));

    const newStatus: OrderStatus = params.status || (newRemainingAmount <= 0 ? 'Pago' : 'Pago Parcial');
    const deltaPaid = newPaidAmount - previousPaid;

    const clearedClosedOrder: Order = {
      ...targetOrder,
      isClosed: true,
      status: newStatus,
      paidAmount: newPaidAmount,
      remainingAmount: newRemainingAmount,
      dueDate: params.dueDate !== undefined ? params.dueDate : targetOrder.dueDate,
      notes: params.notes !== undefined ? params.notes : targetOrder.notes,
      clearedManuallyAt: timestampFormatted,
      clearedBy: operator,
      updatedAt: isoTimestamp,
    };
    const updatedOrderObj = appendHistory(
      clearedClosedOrder,
      createHistoryEntry(operator, 'Baixa registrada (caixa fechado)', diffOrder(targetOrder, clearedClosedOrder)),
      targetOrder.history
    );

    // 1. Update orders in state and localStorage
    const updatedOrders = orders.map((o) => (o.id === orderId ? updatedOrderObj : o));
    setOrders(updatedOrders);
    try {
      localStorage.setItem('peptide_orders', JSON.stringify(updatedOrders));
    } catch {}

    // 2. Update cash register session totals (without touching open cashier)
    if (targetOrder.closedSessionId) {
      const sessionId = targetOrder.closedSessionId;
      const updatedSessions = cashRegisterSessions.map((session) => {
        if (session.id === sessionId) {
          const updatedPaid = Math.max(0, Number(((session.totalPaid || 0) + deltaPaid).toFixed(2)));
          const updatedPending = Math.max(0, Number(((session.totalPending || 0) - deltaPaid).toFixed(2)));
          return {
            ...session,
            totalPaid: updatedPaid,
            totalPending: updatedPending,
          };
        }
        return session;
      });
      setCashRegisterSessions(updatedSessions);
      try {
        localStorage.setItem('peptide_cash_sessions', JSON.stringify(updatedSessions));
        await setDoc(doc(db, 'settings', 'cash_sessions'), { sessions: updatedSessions }, { merge: true }).catch(() => {});
      } catch {}
    }

    // 3. Persist to Firestore and Supabase (closed_orders table)
    try {
      await setDoc(doc(db, 'orders', orderId), cleanUndefinedForFirestore(updatedOrderObj), { merge: true });
    } catch (e) {
      console.warn('Firestore closed order clear note:', e);
    }

    try {
      const supabase = getSupabaseClient();
      if (supabase && isSupabaseConfigured()) {
        await supabase.from('closed_orders').upsert(mapOrderToDB(updatedOrderObj));
      }
    } catch (e) {
      console.warn('Supabase closed order clear note:', e);
    }

    showToast(`✅ Baixa realizada no pedido ${targetOrder.orderNumber} (Exclusivo Caixa Fechado)!`);
    return { success: true, message: `Baixa realizada com sucesso no pedido ${targetOrder.orderNumber}` };
  };

  const moveOrderToClosedSession = async (
    orderId: string,
    sessionId: string,
    customSessionName?: string
  ): Promise<{ success: boolean; message: string }> => {
    const targetOrder = orders.find((o) => o.id === orderId);
    if (!targetOrder) {
      return { success: false, message: 'Pedido não encontrado.' };
    }

    const now = new Date();
    const isoTimestamp = now.toISOString();

    let targetSession = cashRegisterSessions.find((s) => s.id === sessionId);
    let isBrandNewSession = false;

    if (!targetSession || sessionId === 'new' || sessionId === 'new_session') {
      const generatedId = `caixa-${now.getTime()}`;
      const formattedDate = now.toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      const name = customSessionName?.trim() || `Caixa #${cashRegisterSessions.length + 1} - ${formattedDate}`;
      targetSession = {
        id: generatedId,
        name,
        closedAt: isoTimestamp,
        closedBy: currentUser?.name || 'Administrador',
        totalOrders: 0,
        totalRevenue: 0,
        totalPaid: 0,
        totalPending: 0,
        orderIds: [],
      };
      isBrandNewSession = true;
    }

    const isOrderPaid = targetOrder.status === 'Pago' || targetOrder.status === 'Entregue' || targetOrder.status === 'Enviado';
    const orderPaidAmount = targetOrder.paidAmount !== undefined ? targetOrder.paidAmount : (isOrderPaid ? targetOrder.total : 0);
    const orderPendingAmount = targetOrder.remainingAmount !== undefined
      ? targetOrder.remainingAmount
      : (!isOrderPaid && targetOrder.status !== 'Cancelado' ? targetOrder.total : 0);

    // 1. Mark order as closed and attach to session
    const updatedOrderObj = withHistory(
      targetOrder,
      {
        ...targetOrder,
        isClosed: true,
        closedAt: targetSession.closedAt || isoTimestamp,
        closedSessionId: targetSession.id,
        closedSessionName: targetSession.name,
        isReopened: false,
        reopenedAt: undefined,
        reopenedBy: undefined,
        reopenedSessionId: undefined,
        reopenedSessionName: undefined,
        updatedAt: isoTimestamp,
      },
      currentUser?.name || 'Administrador',
      'Pedido movido para caixa fechado'
    );

    const updatedOrders = orders.map((o) => (o.id === orderId ? updatedOrderObj : o));
    setOrders(updatedOrders);
    try {
      localStorage.setItem('peptide_orders', JSON.stringify(updatedOrders));
    } catch {}

    // 2. Add order to session and increment session totals
    const existingOrderIds = new Set(targetSession.orderIds || []);
    const alreadyInSession = existingOrderIds.has(orderId);
    const newOrderIds = alreadyInSession ? (targetSession.orderIds || []) : [...(targetSession.orderIds || []), orderId];

    let updatedSessions: CashRegisterSession[] = [];
    if (isBrandNewSession) {
      const finalizedNewSession: CashRegisterSession = {
        ...targetSession,
        totalOrders: 1,
        totalRevenue: Number(targetOrder.total.toFixed(2)),
        totalPaid: Number(orderPaidAmount.toFixed(2)),
        totalPending: Number(orderPendingAmount.toFixed(2)),
        orderIds: [orderId],
      };
      updatedSessions = [finalizedNewSession, ...cashRegisterSessions];
    } else {
      updatedSessions = cashRegisterSessions.map((session) => {
        if (session.id === targetSession.id) {
          return {
            ...session,
            totalOrders: newOrderIds.length,
            totalRevenue: Number(((session.totalRevenue || 0) + (alreadyInSession ? 0 : targetOrder.total)).toFixed(2)),
            totalPaid: Number(((session.totalPaid || 0) + (alreadyInSession ? 0 : orderPaidAmount)).toFixed(2)),
            totalPending: Number(((session.totalPending || 0) + (alreadyInSession ? 0 : orderPendingAmount)).toFixed(2)),
            orderIds: newOrderIds,
          };
        }
        return session;
      });
    }

    setCashRegisterSessions(updatedSessions);
    try {
      localStorage.setItem('peptide_cash_sessions', JSON.stringify(updatedSessions));
      await setDoc(doc(db, 'settings', 'cash_sessions'), { sessions: updatedSessions }, { merge: true }).catch(() => {});
    } catch {}

    // 3. Persist to Firestore and Supabase
    try {
      await setDoc(
        doc(db, 'orders', orderId),
        cleanUndefinedForFirestore(updatedOrderObj),
        { merge: true }
      ).catch(() => {});
    } catch (e) {
      console.warn('Firestore move order to closed session note:', e);
    }

    try {
      const supabase = getSupabaseClient();
      if (supabase && isSupabaseConfigured()) {
        await supabase.from('closed_orders').upsert(mapOrderToDB(updatedOrderObj));
        await supabase.from('orders').delete().eq('id', orderId);
      }
    } catch (e) {
      console.warn('Supabase move order to closed session note:', e);
    }

    showToast(`📦 Pedido ${targetOrder.orderNumber} movido para o ${targetSession.name} com sucesso!`);
    return {
      success: true,
      message: `Pedido ${targetOrder.orderNumber} transferido para ${targetSession.name}.`,
    };
  };

  const reopenEntireCashSession = async (
    sessionId: string,
    password: string
  ): Promise<{ success: boolean; message: string }> => {
    if (password.trim() !== '8817') {
      return { success: false, message: 'Senha incorreta! Digite a senha 8817 para reabrir o caixa.' };
    }

    const session = cashRegisterSessions.find((s) => s.id === sessionId);
    // Session may be missing from the saved list (closed on another device) — fall back to the orders' own link
    const nameKey = sessionId.startsWith('nome:') ? sessionId.slice(5) : null;
    const belongsToSession = (o: Order) =>
      o.closedSessionId === sessionId || (nameKey !== null && !o.closedSessionId && o.closedSessionName === nameKey);
    if (!session && !orders.some((o) => (o.isClosed || o.closedAt) && belongsToSession(o))) {
      return { success: false, message: 'Sessão de caixa não encontrada.' };
    }

    const sessionOrders = orders.filter((o) => (o.isClosed || o.closedAt) && belongsToSession(o));
    const sessionOrderIds = new Set([
      ...(session?.orderIds || []),
      ...sessionOrders.map((o) => o.id),
    ]);
    const sessionName = session?.name || sessionOrders[0]?.closedSessionName || 'Caixa Fechado';
    const resolvedSessionId = session?.id || sessionOrders[0]?.closedSessionId || sessionId;
    const reopenedAtIso = new Date().toISOString();
    const reopenedBy = currentUser?.name || 'Administrador';
    const originalClosedAt = session?.closedAt || sessionOrders[0]?.closedAt || reopenedAtIso;

    let totalRevenue = 0;
    let totalPaid = 0;
    let totalPending = 0;
    sessionOrders.forEach((o) => {
      if (o.status === 'Cancelado') return;
      totalRevenue += Number(o.total || 0);
      const isOrderPaid = o.status === 'Pago' || o.status === 'Entregue' || o.status === 'Enviado';
      const paid = o.paidAmount !== undefined ? o.paidAmount : (isOrderPaid ? o.total : 0);
      const pending = o.remainingAmount !== undefined ? o.remainingAmount : (!isOrderPaid ? o.total : 0);
      totalPaid += Number(paid || 0);
      totalPending += Number(pending || 0);
    });

    const reopenedSessionObj: CashRegisterSession = {
      id: resolvedSessionId,
      name: sessionName,
      closedAt: originalClosedAt,
      closedBy: session?.closedBy,
      reopenedAt: reopenedAtIso,
      reopenedBy,
      notes: session?.notes,
      totalOrders: sessionOrders.length || session?.totalOrders || 0,
      totalRevenue: Number(totalRevenue.toFixed(2)),
      totalPaid: Number(totalPaid.toFixed(2)),
      totalPending: Number(totalPending.toFixed(2)),
      orderIds: Array.from(sessionOrderIds),
    };

    const updatedOrders = orders.map((o) => {
      if (sessionOrderIds.has(o.id) || belongsToSession(o)) {
        return withHistory(
          o,
          {
            ...o,
            isClosed: false,
            closedAt: undefined,
            closedSessionId: undefined,
            closedSessionName: undefined,
            isReopened: true,
            reopenedAt: reopenedAtIso,
            reopenedBy,
            reopenedSessionId: resolvedSessionId,
            reopenedSessionName: sessionName,
          },
          reopenedBy,
          `Caixa reaberto em Caixas reabertos (${sessionName})`
        );
      }
      return o;
    });
    const historyById = new Map(updatedOrders.map((o) => [o.id, o.history] as const));

    setOrders(updatedOrders);
    localStorage.setItem('peptide_orders', JSON.stringify(updatedOrders));

    const updatedSessions = cashRegisterSessions.filter((s) => s.id !== sessionId && s.id !== resolvedSessionId);
    setCashRegisterSessions(updatedSessions);
    localStorage.setItem('peptide_cash_sessions', JSON.stringify(updatedSessions));

    const updatedReopenedSessions = [
      reopenedSessionObj,
      ...reopenedCashSessions.filter((s) => s.id !== resolvedSessionId && s.id !== sessionId),
    ];
    setReopenedCashSessions(updatedReopenedSessions);
    localStorage.setItem('peptide_reopened_sessions', JSON.stringify(updatedReopenedSessions));

    try {
      const supabase = getSupabaseClient();
      if (supabase && isSupabaseConfigured()) {
        const dbOrders = updatedOrders.filter((o) => sessionOrderIds.has(o.id) || o.id === sessionId).map(mapOrderToDB);
        if (dbOrders.length > 0) {
          await supabase.from('orders').upsert(dbOrders);
        }
        await supabase.from('closed_orders').delete().in('id', Array.from(sessionOrderIds));
      }
      for (const ordId of Array.from(sessionOrderIds)) {
        await setDoc(
          doc(db, 'orders', String(ordId)),
          {
            isClosed: false,
            closedAt: null,
            closedSessionId: null,
            closedSessionName: null,
            isReopened: true,
            reopenedAt: reopenedAtIso,
            reopenedBy,
            reopenedSessionId: resolvedSessionId,
            reopenedSessionName: sessionName,
            history: cleanUndefinedForFirestore(historyById.get(String(ordId)) || []),
          },
          { merge: true }
        ).catch(() => {});
      }
      await setDoc(doc(db, 'settings', 'cash_sessions'), { sessions: updatedSessions }, { merge: true }).catch(() => {});
      await setDoc(doc(db, 'settings', 'reopened_sessions'), { sessions: updatedReopenedSessions }, { merge: true }).catch(() => {});
    } catch (e) {
      console.warn('Reopen session sync note:', e);
    }

    showToast(`🔓 Caixa ${sessionName} enviado para a aba "Caixas reabertos"! Pedidos separados dos atuais.`);
    return { success: true, message: `Caixa ${sessionName} reaberto na aba Caixas reabertos!` };
  };

  const recloseReopenedCashSession = async (
    sessionId: string,
    password: string
  ): Promise<{ success: boolean; message: string }> => {
    if (password.trim() !== '8817') {
      return { success: false, message: 'Senha incorreta! Digite a senha 8817 para fechar novamente o caixa.' };
    }

    const savedMeta = reopenedCashSessions.find((s) => s.id === sessionId);
    const nameKey = sessionId.startsWith('nome:') ? sessionId.slice(5) : null;
    const belongsToReopened = (o: Order) =>
      Boolean(o.isReopened) &&
      (o.reopenedSessionId === sessionId || (nameKey !== null && !o.reopenedSessionId && o.reopenedSessionName === nameKey));

    const sessionOrders = orders.filter(belongsToReopened);
    if (!savedMeta && sessionOrders.length === 0) {
      return { success: false, message: 'Caixa reaberto não encontrado.' };
    }

    const nowIso = new Date().toISOString();
    const closedBy = savedMeta?.closedBy || currentUser?.name || currentUser?.email || 'Administrador';
    const closedAt = savedMeta?.closedAt || nowIso;
    const sessionName = savedMeta?.name || sessionOrders[0]?.reopenedSessionName || 'Caixa Fechado';
    const resolvedSessionId = savedMeta?.id || sessionOrders[0]?.reopenedSessionId || (sessionId.startsWith('nome:') ? `caixa-${Date.now()}` : sessionId);

    const sessionOrderIds = new Set([
      ...(savedMeta?.orderIds || []),
      ...sessionOrders.map((o) => o.id),
    ]);

    let totalRevenue = 0;
    let totalPaid = 0;
    let totalPending = 0;
    sessionOrders.forEach((o) => {
      if (o.status === 'Cancelado') return;
      totalRevenue += Number(o.total || 0);
      const isOrderPaid = o.status === 'Pago' || o.status === 'Entregue' || o.status === 'Enviado';
      const paid = o.paidAmount !== undefined ? o.paidAmount : (isOrderPaid ? o.total : 0);
      const pending = o.remainingAmount !== undefined ? o.remainingAmount : (!isOrderPaid ? o.total : 0);
      totalPaid += Number(paid || 0);
      totalPending += Number(pending || 0);
    });

    const restoredClosedSession: CashRegisterSession = {
      id: resolvedSessionId,
      name: sessionName,
      closedAt,
      closedBy,
      notes: savedMeta?.notes,
      totalOrders: sessionOrders.length,
      totalRevenue: Number(totalRevenue.toFixed(2)),
      totalPaid: Number(totalPaid.toFixed(2)),
      totalPending: Number(totalPending.toFixed(2)),
      orderIds: sessionOrders.map((o) => o.id),
    };

    const operator = currentUser?.name || 'Administrador';
    const updatedOrders = orders.map((o) => {
      if (sessionOrderIds.has(o.id) || belongsToReopened(o)) {
        return withHistory(
          o,
          {
            ...o,
            isClosed: true,
            closedAt,
            closedSessionId: resolvedSessionId,
            closedSessionName: sessionName,
            isReopened: false,
            reopenedAt: undefined,
            reopenedBy: undefined,
            reopenedSessionId: undefined,
            reopenedSessionName: undefined,
          },
          operator,
          `Caixa re-fechado (${sessionName})`
        );
      }
      return o;
    });
    const historyById = new Map(updatedOrders.map((o) => [o.id, o.history] as const));

    setOrders(updatedOrders);
    localStorage.setItem('peptide_orders', JSON.stringify(updatedOrders));

    const updatedReopened = reopenedCashSessions.filter((s) => s.id !== sessionId && s.id !== resolvedSessionId);
    setReopenedCashSessions(updatedReopened);
    localStorage.setItem('peptide_reopened_sessions', JSON.stringify(updatedReopened));

    const updatedClosedSessions = [
      restoredClosedSession,
      ...cashRegisterSessions.filter((s) => s.id !== resolvedSessionId && s.id !== sessionId),
    ];
    setCashRegisterSessions(updatedClosedSessions);
    localStorage.setItem('peptide_cash_sessions', JSON.stringify(updatedClosedSessions));

    try {
      const supabase = getSupabaseClient();
      if (supabase && isSupabaseConfigured()) {
        const closedDbOrders = updatedOrders.filter((o) => sessionOrderIds.has(o.id) || belongsToReopened(o)).map(mapOrderToDB);
        if (closedDbOrders.length > 0) {
          await supabase.from('closed_orders').upsert(closedDbOrders);
        }
        await supabase.from('orders').delete().in('id', Array.from(sessionOrderIds));
      }
      for (const ordId of Array.from(sessionOrderIds)) {
        await setDoc(
          doc(db, 'orders', String(ordId)),
          {
            isClosed: true,
            closedAt,
            closedSessionId: resolvedSessionId,
            closedSessionName: sessionName,
            isReopened: false,
            reopenedAt: null,
            reopenedBy: null,
            reopenedSessionId: null,
            reopenedSessionName: null,
            history: cleanUndefinedForFirestore(historyById.get(String(ordId)) || []),
          },
          { merge: true }
        ).catch(() => {});
      }
      await setDoc(doc(db, 'settings', 'cash_sessions'), { sessions: updatedClosedSessions }, { merge: true }).catch(() => {});
      await setDoc(doc(db, 'settings', 'reopened_sessions'), { sessions: updatedReopened }, { merge: true }).catch(() => {});
    } catch (e) {
      console.warn('Re-close session sync note:', e);
    }

    showToast(`🔒 Caixa ${sessionName} fechado novamente e retornado para Pedidos Fechados!`);
    return { success: true, message: `Caixa ${sessionName} fechado novamente com sucesso!` };
  };

  const migrateClosedOrdersToSupabase = async (): Promise<{ success: boolean; message: string }> => {
    try {
      const supabase = getSupabaseClient();
      if (!supabase || !isSupabaseConfigured()) {
        showToast('⚠️ Configure a VITE_SUPABASE_ANON_KEY na aba Configurações do Painel Admin!');
        return { success: false, message: 'Supabase anon key não configurada.' };
      }

      const closedOrderIdsMap = new Map<string, { sessionId: string; sessionName: string; closedAt: string }>();
      cashRegisterSessions.forEach((session) => {
        if (session.orderIds && Array.isArray(session.orderIds)) {
          session.orderIds.forEach((oid) => {
            closedOrderIdsMap.set(oid, {
              sessionId: session.id,
              sessionName: session.name,
              closedAt: session.closedAt,
            });
          });
        }
      });

      const closedOrdersToMigrate = orders.filter((o) => {
        if (o.isClosed || o.closedAt || (o.notes && o.notes.includes('[CAIXA_FECHADO:'))) return true;
        if (closedOrderIdsMap.has(o.id)) return true;
        return false;
      });

      if (closedOrdersToMigrate.length === 0) {
        showToast('Nenhum pedido fechado localmente para migrar.');
        return { success: true, message: 'Nenhum pedido para migrar.' };
      }

      const dbOrders = closedOrdersToMigrate.map((o) => {
        const sessionInfo = closedOrderIdsMap.get(o.id);
        return mapOrderToDB({
          ...o,
          isClosed: true,
          closedSessionId: o.closedSessionId || sessionInfo?.sessionId,
          closedSessionName: o.closedSessionName || sessionInfo?.sessionName,
          closedAt: o.closedAt || sessionInfo?.closedAt || new Date().toISOString(),
        });
      });

      const { error: upsertErr } = await supabase.from('closed_orders').upsert(dbOrders);
      if (upsertErr) {
        showToast(`Erro ao migrar para closed_orders: ${upsertErr.message}`);
        return { success: false, message: upsertErr.message };
      }
      const ids = closedOrdersToMigrate.map((o) => o.id);
      await supabase.from('orders').delete().in('id', ids);

      showToast(`✨ ${closedOrdersToMigrate.length} pedidos fechados migrados com sucesso para a tabela 'closed_orders' no Supabase!`);
      return { success: true, message: `${closedOrdersToMigrate.length} pedidos migrados.` };
    } catch (e: any) {
      showToast(`Erro na migração: ${e.message || e}`);
      return { success: false, message: e.message };
    }
  };

  const brandedStoreSettings = React.useMemo(() => applyCurrentBrand(storeSettings), [storeSettings]);

  return (
    <AppContext.Provider
      value={{
        products,
        addProduct,
        updateProduct,
        deleteProduct,
        refreshProductsFromDatabase,
        deletedProductIds,
        toggleProductPromotion,
        toggleProductFeatured,
        syncOfficialCatalog,
        executeCatalogDeduplication,
        auditDeduplication,
        cart,
        cartCount,
        cartTotal,
        addToCart,
        removeFromCart,
        updateCartQuantity,
        clearCart,
        isCartOpen,
        setIsCartOpen,
        currentUser,
        loginUser,
        loginWithGoogle,
        loginStaffOrAdmin,
        loginClientWithEmail,
        registerClientAccount,
        logoutUser,
        switchUserRole,
        updateUserProfile,
        saveDoseProtocol,
        deleteDoseProtocol,
        saveDietProfile,
        saveInjectionRecord,
        deleteInjectionRecord,
        isAuthOpen,
        setIsAuthOpen,
        orders,
        createOrder,
        createManualOrder,
        updateOrder,
        updateOrderStatus,
        clearOrderManually,
        deleteOrder,
        clearAllOrders,
        clearAllFinances,
        refreshSalesData,
        cashRegisterSessions,
        reopenedCashSessions,
        closeCashRegister,
        reopenOrderInActiveSession,
        reopenEntireCashSession,
        recloseReopenedCashSession,
        migrateClosedOrdersToSupabase,
        clearClosedOrderManually,
        moveOrderToClosedSession,
        financialTransactions,
        addFinancialTransaction,
        deleteFinancialTransaction,
        employees,
        addEmployee,
        updateEmployee,
        deleteEmployee,
        clearAllEmployees,
        coupons,
        addCoupon,
        updateCoupon,
        deleteCoupon,
        toggleCouponStatus,
        appliedCoupon,
        setAppliedCoupon,
        applyCouponCode,
        removeCoupon,
        couponDiscount,
        storeSettings: brandedStoreSettings,
        updateStoreSettings,
        toggleStorePurchasesSuspension,
        deliveryFee,
        getClientActiveBenefit,
        isSupabaseActive,
        supabaseConfigured,
        saveAllProductsToCloud,
        saveAllOrdersToCloud,
        saveAllFinancesToCloud,
        saveAllEmployeesToCloud,
        saveAllCouponsToCloud,
        saveAllSettingsToCloud,
        saveEverythingToCloud,
        createDatabaseBackupPayload,
        restoreAndDeployBackup,
        selectedCategory,
        setSelectedCategory,
        searchQuery,
        setSearchQuery,
        selectedProductDetail,
        setSelectedProductDetail,
        selectedCalculatorProduct,
        setSelectedCalculatorProduct,
        productRequests,
        addProductRequest,
        approveProductRequest,
        deleteProductRequest,
        getProductRequestShareUrl,
        currentView,
        setCurrentView,
        isAdminLoading,
        setIsAdminLoading,
        activeNav,
        setActiveNav,
        infoModal,
        setInfoModal,
        toastMessage,
        showToast,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};

