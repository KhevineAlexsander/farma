export type ProductCategory = string;

export interface Product {
  id: string;
  name: string;
  dosage: string;
  category: string;
  description: string;
  benefits: string[]; // 3 main bullet points
  price: number;
  originalPrice?: number; // Para exibir "De R$ 380,00 Por R$ 295,00"
  costPrice: number;
  stock: number;
  capColor: string;
  purity: string; // e.g. "99.4% HPLC"
  storage: string;
  reconstitution: string;
  imageUrl?: string;
  featured?: boolean; // Em destaque no topo do catálogo
  isPromotion?: boolean; // Em promoção com selo visual
  promotionDiscount?: number; // % de desconto exibido
}

export interface CartItem {
  product: Product;
  quantity: number;
}

export interface Address {
  street: string;
  number: string;
  complement?: string;
  neighborhood: string;
  city: string;
  state: string;
  zipCode: string;
}

export type OrderStatus = 'Pendente' | 'Aguardando Baixa' | 'Pago' | 'Pago Parcial' | 'Em Separação' | 'Enviado' | 'Entregue' | 'Cancelado';

export interface Order {
  id: string;
  orderNumber: string;
  userId?: string;
  createdAt: string;
  customer: {
    name: string;
    email: string;
    phone: string;
    cpf?: string;
  };
  address: Address;
  items: CartItem[];
  subtotal: number;
  shipping: number;
  importTax?: number;
  taxExemptionApplied?: boolean;
  discount: number;
  additionalAmount?: number; // Valor adicional / acréscimo no pedido
  total: number;
  paidAmount?: number; // Valor pago (entrada ou baixa parcial)
  remainingAmount?: number; // Saldo devedor pendente
  dueDate?: string; // Data de vencimento do saldo devedor / pagamento parcial (AAAA-MM-DD ou ISO)
  lastReminderSentAt?: string; // Data e hora da última cobrança/lembrete enviado via WhatsApp
  remindersCount?: number; // Contador de cobranças enviadas
  status: OrderStatus;
  paymentMethod: 'PIX' | 'Cartão de Crédito' | 'Boleto' | 'WhatsApp / A Combinar';
  trackingCode?: string;
  clearedManuallyAt?: string;
  clearedBy?: string;
  notes?: string;
  updatedAt?: string;
  isClosed?: boolean; // Se o pedido faz parte de um caixa/período fechado
  closedAt?: string; // Data e hora do fechamento do caixa
  closedSessionId?: string; // ID da sessão de caixa (ex: caixa-1727500000000)
  closedSessionName?: string; // Nome legível do caixa fechado (ex: Caixa #1 - 28/09/2026 14:30)
  isReopened?: boolean; // Se o pedido pertence a um caixa fechado que foi reaberto
  reopenedAt?: string; // Data e hora da reabertura do caixa
  reopenedBy?: string; // Operador que reabriu o caixa
  reopenedSessionId?: string; // ID da sessão de caixa reaberta
  reopenedSessionName?: string; // Nome legível da sessão de caixa reaberta
  history?: OrderHistoryEntry[]; // Registro de cada alteração no pedido (data/hora, operador, o que mudou)
}

export interface OrderHistoryChange {
  field: string; // Rótulo legível do campo (ex: "Status", "Valor pago")
  from: string;
  to: string;
}

export interface OrderHistoryEntry {
  id: string;
  at: string; // ISO 8601
  by: string; // Quem fez a alteração
  action: string; // Ex: "Status alterado", "Pedido editado"
  changes?: OrderHistoryChange[];
}

export interface CashRegisterSession {
  id: string;
  name: string;
  closedAt: string;
  closedBy?: string;
  reopenedAt?: string;
  reopenedBy?: string;
  totalOrders: number;
  totalRevenue: number;
  totalPaid: number;
  totalPending: number;
  orderIds: string[];
  notes?: string;
}

export interface FinancialTransaction {
  id: string;
  date: string;
  type: 'ENTRADA' | 'SAIDA';
  description: string;
  category: string;
  amount: number;
  orderId?: string;
  paymentMethod?: string;
  notes?: string;
  createdBy?: string;
  supplier?: string;
}

export type UserRole = 'CLIENTE' | 'ADMIN';

export interface SavedDoseProtocol {
  id: string;
  productId?: string;
  productName: string;
  dosageLabel: string;
  vialMg: number;
  waterMl: number;
  doseValue: number;
  doseUnit: 'mcg' | 'mg' | 'UI';
  syringeUnits: number;
  syringeType: string;
  frequency: string;
  concentrationMgPerMl: number;
  totalDosesInVial: number;
  notes?: string;
  savedAt: string;
}

export interface InjectionRecord {
  id: string;
  date: string;
  time: string;
  peptideName: string;
  dosage: string;
  site: string;
  notes?: string;
}

export interface RepurchaseBenefit {
  couponCode: string;
  firstOrderId: string;
  firstOrderNumber?: string;
  firstOrderDate: string;
  expiresAt: string;
  isUsed?: boolean;
  usedInOrderId?: string;
  usedAt?: string;
  discountAmount: number;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  phone: string;
  cpf?: string;
  password?: string;
  addresses: Address[];
  photoURL?: string;
  staffRole?: string;
  isMaster?: boolean;
  permissions?: {
    canManageProducts: boolean;
    canManageOrders: boolean;
    canManageClosedOrders?: boolean;
    canManageFinances: boolean;
    canManageStaff: boolean;
    canManageSettings: boolean;
    canManageCoupons: boolean;
    canManageReports: boolean;
  };
  savedCart?: CartItem[];
  savedDoseProtocols?: SavedDoseProtocol[];
  dietProfile?: {
    gender: 'male' | 'female';
    age: number;
    weightKg: number;
    heightCm: number;
    activityLevel: 'sedentary' | 'light' | 'moderate' | 'high';
    peptideProtocol: 'glp1' | 'gh' | 'cutting' | 'longevity';
    updatedAt?: string;
  };
  dosageProfile?: {
    lastSelectedProductId?: string;
    vialQuantityMg?: number;
    waterVolumeMl?: number;
    targetDoseValue?: number;
    targetDoseUnit?: 'mcg' | 'mg' | 'UI';
    syringeType?: string;
    frequency?: string;
    updatedAt?: string;
  };
  injectionLogs?: InjectionRecord[];
  repurchaseBenefit?: RepurchaseBenefit;
  createdAt?: string;
  updatedAt?: string;
}

export type StaffRole = 'Administrador Geral' | 'Gerente de Produtos' | 'Atendente de Vendas' | 'Financeiro';

export interface Employee {
  id: string;
  name: string;
  email: string;
  phone: string;
  password?: string; // Senha de acesso ao sistema
  role: StaffRole;
  status: 'Ativo' | 'Inativo';
  createdAt: string;
  permissions: {
    canManageProducts: boolean;
    canManageOrders: boolean;
    canManageClosedOrders?: boolean;
    canManageFinances: boolean;
    canManageStaff: boolean;
    canManageSettings: boolean;
    canManageCoupons: boolean;
    canManageReports: boolean;
  };
}

export interface Coupon {
  id: string;
  code: string; // Ex: "PEPTIDE10", "PROMO50"
  type: 'PERCENTAGE' | 'FIXED';
  value: number; // Porcentagem (10) ou valor em reais (50)
  minOrderAmount?: number; // Valor mínimo do pedido
  status: 'Ativo' | 'Inativo';
  usageCount: number;
  maxUsage?: number;
  expiresAt?: string;
  description?: string;
}

export interface StoreSettings {
  storeName: string;
  whatsappNumber: string; // Ex: "559999044871"
  whatsappDisplay: string; // Ex: "+55 99 9904-4871"
  whatsappVersion?: number;
  supportEmail: string;
  heroBadge: string;
  heroTitle: string;
  heroSubtitle: string;
  heroTagline?: string;
  heroDescription?: string;
  announcementBar: string;
  checkoutNotice: string;
  // Taxa de Entrega e Retirada
  deliveryFee: number; // Taxa de entrega fixa em R$ (ex: 30.00)
  pickupEnabled: boolean; // Permitir retirada na sede (balcão)
  pickupAddress: string; // Endereço da sede para retirada
  pickupEstimatedTime: string; // Prazo para retirada (ex: "Pronto em 2 horas úteis")
  couponsEnabled?: boolean; // Habilitar ou desabilitar cupons no site
  // Domínio da Vercel / Domínio Personalizado
  siteUrl?: string; // Ex: "https://glowfarma.vercel.app" ou "https://seusite.com.br"
  vercelDomain?: string; // Ex: "glowfarma.vercel.app"
  customDomainNotes?: string;
  // Suspensão Temporária de Compras / Fechamento de Caixa
  purchasesSuspended?: boolean; // Se true, compras no site ficam temporariamente suspensas
  suspensionTitle?: string; // Ex: "Estamos Fechando o Caixa"
  suspensionMessage?: string; // Ex: "Estamos fechando o caixa no momento. Voltaremos em breve!"
  suspensionEstimatedReturn?: string; // Ex: "Voltaremos em breve"
}

export type ProductRequestStatus = 'Pendente' | 'Aprovado' | 'Rejeitado';

export interface ProductRequest {
  id: string;
  category: string;
  name: string;
  dosage: string;
  costPrice: number;
  price: number; // Preço de venda
  description: string;
  // Campos complementares
  stock?: number;
  capColor?: string;
  imageUrl?: string;
  notes?: string;
  requesterName?: string;
  requesterEmail?: string;
  status: ProductRequestStatus;
  createdAt: string;
  approvedAt?: string;
  approvedBy?: string;
}

