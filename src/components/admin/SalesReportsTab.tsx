import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Package,
  Trophy,
  RefreshCw,
  Search,
  Phone,
  Mail,
  ArrowUpRight,
  Filter,
  Send,
  Copy,
  Check,
  X,
  MessageSquare,
  Sparkles,
  TrendingUp,
  DollarSign,
  ShoppingCart,
  Layers,
  AlertTriangle,
  CheckCircle2,
  CheckCircle,
  Clock,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  Flame,
  BarChart3,
  Calendar,
  Users,
  Edit3,
  Eye,
  ExternalLink,
  Truck,
  ChevronRight,
  User,
  Radio,
  FileSpreadsheet,
  FileText,
  Download,
  Printer,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { Order } from '../../types';
import {
  exportSalesReportToExcel,
  exportSalesReportToTxt,
  exportProductsOnlySalesReportToExcel,
  exportProductsOnlySalesReportToTxt,
} from '../../utils/exportUtils';
import { ReportPrintModal } from './ReportPrintModal';
import { buildSalesReportHtml, buildProductsOnlySalesReportHtml } from '../../utils/reportPrintUtils';
import {
  normalizeProductName,
  normalizeDosage,
  findCanonicalCatalogProduct,
  getProductDeduplicationKey,
} from '../../utils/productDeduplication';

export interface SalesReportsTabProps {
  onOpenEditOrder?: (orderId: string) => void;
}

export const SalesReportsTab: React.FC<SalesReportsTabProps> = ({ onOpenEditOrder }) => {
  const { orders, products, storeSettings, saveAllOrdersToCloud, refreshSalesData, showToast, updateOrderStatus, currentUser } = useApp();

  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [isProductsOnlyModalOpen, setIsProductsOnlyModalOpen] = useState(false);
  const [isProductsOnlyPrintOpen, setIsProductsOnlyPrintOpen] = useState(false);
  const [productsOnlyIncludeZeroSales, setProductsOnlyIncludeZeroSales] = useState(false);
  const [copiedProductsOnly, setCopiedProductsOnly] = useState(false);

  // Period and Status filters (Padrão: Caixa Aberto / Todos os Status)
  const [timeFilter, setTimeFilter] = useState<'caixa_aberto' | 'today' | 'yesterday' | 'week' | 'month' | 'last_month' | 'all'>('caixa_aberto');
  const [statusFilterMode, setStatusFilterMode] = useState<'all_statuses' | 'confirmed_paid' | 'all_active' | 'fully_paid' | 'pending'>('all_statuses');
  const [includeAllCatalogProducts, setIncludeAllCatalogProducts] = useState<boolean>(false);
  
  // Product Search & Category Filter
  const [productSearch, setProductSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [productSortBy, setProductSortBy] = useState<'qty' | 'revenue' | 'stock'>('qty');

  // Customer Ranking Filter & Discreet Collapse State
  const [customerSearch, setCustomerSearch] = useState('');
  const [isCustomerRankingExpanded, setIsCustomerRankingExpanded] = useState<boolean>(true);
  const [customerFilterSegment, setCustomerFilterSegment] = useState<'all' | 'active_benefit' | 'converted' | 'repeat' | 'first_time'>('all');
  const [selectedCustomerProfile, setSelectedCustomerProfile] = useState<any | null>(null);

  // Sync and Real-Time Auto-Refresh state
  const [isSyncing, setIsSyncing] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date>(() => new Date());
  const [secondsUntilNextRefresh, setSecondsUntilNextRefresh] = useState<number>(60);

  const refreshSalesDataRef = useRef(refreshSalesData);
  useEffect(() => {
    refreshSalesDataRef.current = refreshSalesData;
  }, [refreshSalesData]);

  // Auto-refresh: Runs immediately on tab mount/click, and strictly once every 60 seconds (1 min) while tab is open
  useEffect(() => {
    let isMounted = true;

    const doRefresh = async (silent = true) => {
      if (!isMounted) return;
      setIsRefreshing(true);
      try {
        await refreshSalesDataRef.current(silent);
        if (isMounted) {
          setLastUpdatedAt(new Date());
          setSecondsUntilNextRefresh(60);
        }
      } catch (err) {
        console.error('Erro no auto-refresh do relatório:', err);
      } finally {
        if (isMounted) {
          setIsRefreshing(false);
        }
      }
    };

    // 1. Initial refresh on mount (silent, once)
    doRefresh(true);

    // 2. Refresh strictly every 60 seconds (1 minute)
    const refreshInterval = setInterval(() => {
      doRefresh(true);
    }, 60000);

    // 3. Visual countdown timer tick
    const countdownInterval = setInterval(() => {
      setSecondsUntilNextRefresh((prev) => (prev <= 1 ? 60 : prev - 1));
    }, 1000);

    return () => {
      isMounted = false;
      clearInterval(refreshInterval);
      clearInterval(countdownInterval);
    };
  }, []);

  // Modal: View and edit orders for a specific selected product
  const [selectedProductForOrders, setSelectedProductForOrders] = useState<{
    id?: string;
    name: string;
    dosage?: string;
    category?: string;
    qtySold: number;
    qtyConfirmed: number;
    qtyPending: number;
    qtyCancelled?: number;
    totalRevenue: number;
    currentStock?: number;
    ordersCount: number;
  } | null>(null);
  const [productOrdersStatusFilter, setProductOrdersStatusFilter] = useState<'all' | 'pending' | 'confirmed' | 'cancelled'>('all');
  const [productOrdersSearch, setProductOrdersSearch] = useState('');

  // WhatsApp Summary Modal State
  const [isWhatsAppModalOpen, setIsWhatsAppModalOpen] = useState(false);
  const [whatsAppPhone, setWhatsAppPhone] = useState(() => {
    return localStorage.getItem('last_sales_report_wa_phone') || storeSettings.whatsappNumber || '';
  });
  const [includeCustomerRankingInWhatsApp, setIncludeCustomerRankingInWhatsApp] = useState<boolean>(false);
  const [includeOrdersListInWhatsApp, setIncludeOrdersListInWhatsApp] = useState<boolean>(false);
  const [whatsAppFormatMode, setWhatsAppFormatMode] = useState<'compact' | 'detailed'>('compact');
  const [whatsAppTopProductsLimit, setWhatsAppTopProductsLimit] = useState<number>(0); // 0 = Todos os produtos vendidos
  const [copiedSummary, setCopiedSummary] = useState(false);

  // Active / open period orders only (excluding closed and reopened cashier sessions)
  const activeOrders = useMemo(() => {
    return orders.filter((o) => !o.isClosed && !o.closedAt && !o.isReopened);
  }, [orders]);

  // Period statistics before status filter (to display exact counts of pending vs confirmed in the time window)
  const periodOrdersStats = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const startOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
    const endOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const startOfCurrentMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
    const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);

    const timeMatchedAllStatuses = activeOrders.filter((order) => {
      if (timeFilter === 'caixa_aberto') {
        // Puxa exatamente todas as vendas feitas após fechar o último caixa (período ativo)
        return true;
      }
      if (timeFilter !== 'all') {
        const orderTime = new Date(order.createdAt || Date.now()).getTime();
        if (timeFilter === 'today') {
          if (orderTime < startOfToday.getTime() || orderTime > endOfToday.getTime()) return false;
        } else if (timeFilter === 'yesterday') {
          if (orderTime < startOfYesterday.getTime() || orderTime > endOfYesterday.getTime()) return false;
        } else if (timeFilter === 'week') {
          if (orderTime < sevenDaysAgo.getTime()) return false;
        } else if (timeFilter === 'month') {
          if (orderTime < startOfCurrentMonth.getTime()) return false;
        } else if (timeFilter === 'last_month') {
          if (orderTime < startOfLastMonth.getTime() || orderTime > endOfLastMonth.getTime()) return false;
        }
      }
      return true;
    });

    const timeMatched = timeMatchedAllStatuses.filter((order) => order.status !== 'Cancelado');

    const pendingCount = timeMatched.filter((o) => o.status === 'Pendente' || o.status === 'Aguardando Baixa').length;
    const confirmedCount = timeMatched.filter((o) => ['Pago', 'Pago Parcial', 'Em Separação', 'Enviado', 'Entregue'].includes(o.status)).length;
    const fullyPaidCount = timeMatched.filter((o) => ['Pago', 'Entregue'].includes(o.status)).length;
    const cancelledCount = timeMatchedAllStatuses.filter((o) => o.status === 'Cancelado').length;
    const totalActiveCount = timeMatched.length;
    const allStatusesCount = timeMatchedAllStatuses.length;

    return {
      pendingCount,
      confirmedCount,
      fullyPaidCount,
      cancelledCount,
      totalActiveCount,
      allStatusesCount,
      timeMatched,
      timeMatchedAllStatuses,
    };
  }, [activeOrders, timeFilter]);

  // Real-time filtering of orders
  const filteredOrders = useMemo(() => {
    if (statusFilterMode === 'all_statuses') {
      // Inclui absolutamente todos os pedidos no período, independente do status (Pagos, Pendentes, Aguardando Baixa, Parciais, Enviados, Entregues e Cancelados)
      return periodOrdersStats.timeMatchedAllStatuses;
    }

    return periodOrdersStats.timeMatched.filter((order) => {
      // 1. Status Filter
      if (statusFilterMode === 'confirmed_paid') {
        // Pedidos com pagamento aprovado ou em andamento logístico (Sem Pendentes)
        if (!['Pago', 'Pago Parcial', 'Em Separação', 'Enviado', 'Entregue'].includes(order.status)) {
          return false;
        }
      } else if (statusFilterMode === 'fully_paid') {
        if (!['Pago', 'Entregue'].includes(order.status)) {
          return false;
        }
      } else if (statusFilterMode === 'pending') {
        if (!['Pendente', 'Aguardando Baixa'].includes(order.status)) {
          return false;
        }
      }
      // 'all_active' includes all except Cancelado (Com Pendentes)
      return true;
    });
  }, [periodOrdersStats, statusFilterMode]);

  // Overall Financial & Volume metrics in real time
  const metrics = useMemo(() => {
    let totalRevenue = 0;
    let totalPaidInCash = 0;
    let totalPendingBalance = 0;
    let totalDiscount = 0;
    let totalShipping = 0;
    const paymentMethodsCount: Record<string, { count: number; total: number }> = {};

    filteredOrders.forEach((order) => {
      const orderTotal = order.total || 0;
      totalRevenue += orderTotal;
      totalDiscount += order.discount || 0;
      totalShipping += order.shipping || 0;

      // Calculate paid and remaining amounts
      if (order.status === 'Cancelado') {
        // Cancelled orders are neither received nor pending receivables
      } else if (order.paidAmount !== undefined) {
        totalPaidInCash += Number(order.paidAmount) || 0;
        totalPendingBalance += Number(order.remainingAmount) || Math.max(0, orderTotal - (Number(order.paidAmount) || 0));
      } else if (['Pago', 'Entregue', 'Em Separação', 'Enviado'].includes(order.status)) {
        totalPaidInCash += orderTotal;
      } else {
        totalPendingBalance += orderTotal;
      }

      // Track Payment Methods
      const method = order.paymentMethod || 'A Combinar';
      if (!paymentMethodsCount[method]) {
        paymentMethodsCount[method] = { count: 0, total: 0 };
      }
      paymentMethodsCount[method].count += 1;
      paymentMethodsCount[method].total += orderTotal;
    });

    const ordersCount = filteredOrders.length;
    const averageTicket = ordersCount > 0 ? totalRevenue / ordersCount : 0;

    return {
      totalRevenue: Number(totalRevenue.toFixed(2)),
      totalPaidInCash: Number(totalPaidInCash.toFixed(2)),
      totalPendingBalance: Number(totalPendingBalance.toFixed(2)),
      totalDiscount: Number(totalDiscount.toFixed(2)),
      totalShipping: Number(totalShipping.toFixed(2)),
      ordersCount,
      averageTicket: Number(averageTicket.toFixed(2)),
      paymentMethodsCount,
    };
  }, [filteredOrders]);

  // --- 1. PRODUTOS QUE MAIS SAEM (FOCO PRINCIPAL DO RELATÓRIO) ---
  const { allPeriodRankedProducts, rankedProducts, totalUnitsSold, categoriesList } = useMemo(() => {
    const productMap = new Map<
      string,
      {
        id?: string;
        name: string;
        dosage: string;
        category: string;
        qtySold: number;
        qtyConfirmed: number;
        qtyPending: number;
        qtyCancelled: number;
        totalRevenue: number;
        revenueConfirmed: number;
        revenuePending: number;
        revenueCancelled: number;
        ordersCount: number;
        currentStock?: number;
        unitPriceAverage: number;
        imageUrl?: string;
      }
    >();

    const categoriesSet = new Set<string>();

    filteredOrders.forEach((order) => {
      const items = order.items || [];
      const orderProductsInThisOrder = new Set<string>();
      const isCancelledOrder = order.status === 'Cancelado';
      const isPendingOrder = order.status === 'Pendente' || order.status === 'Aguardando Baixa';

      items.forEach((item) => {
        const prodId = item.product?.id || (item as any).productId;
        const rawProdName = (item.product?.name || (item as any).name || 'Produto').trim();
        const rawDosage = (item.product?.dosage || (item as any).dosage || '').trim();
        const normalizedName = normalizeProductName(rawProdName);
        const normalizedDosage = normalizeDosage(rawDosage);

        // Match canonical catalog product using comprehensive deduplication rules
        const matchedProduct = findCanonicalCatalogProduct(item, products);

        const canonicalId = matchedProduct?.id || prodId;
        const canonicalName = matchedProduct ? matchedProduct.name : normalizedName;
        const canonicalDosage = matchedProduct ? matchedProduct.dosage : normalizedDosage;
        const category = (matchedProduct?.category || item.product?.category || (item as any).category || 'Geral').trim();
        if (category) categoriesSet.add(category);

        // Group by canonical name + dosage to guarantee that all sales for the exact same substance/dosage are aggregated into a single row
        const key = `${canonicalName.toUpperCase()}___${canonicalDosage.toUpperCase()}`;

        const itemQty = Math.max(1, Number(item.quantity) || 1);
        const itemPrice =
          Number(item.product?.price) ||
          Number((item as any).price) ||
          Number(matchedProduct?.price) ||
          (itemQty > 0 ? (order.subtotal || order.total) / (items.length || 1) : 0);
        const itemLineTotal = itemPrice * itemQty;

        const existing = productMap.get(key) || {
          id: canonicalId,
          name: canonicalName,
          dosage: canonicalDosage,
          category: category,
          qtySold: 0,
          qtyConfirmed: 0,
          qtyPending: 0,
          qtyCancelled: 0,
          totalRevenue: 0,
          revenueConfirmed: 0,
          revenuePending: 0,
          revenueCancelled: 0,
          ordersCount: 0,
          currentStock: matchedProduct?.stock,
          unitPriceAverage: itemPrice,
          imageUrl: item.product?.imageUrl || matchedProduct?.imageUrl,
        };

        if (!existing.id && canonicalId) existing.id = canonicalId;
        if (existing.currentStock === undefined && matchedProduct?.stock !== undefined) {
          existing.currentStock = matchedProduct.stock;
        }

        existing.qtySold += itemQty;
        existing.totalRevenue += itemLineTotal;

        if (isCancelledOrder) {
          existing.qtyCancelled += itemQty;
          existing.revenueCancelled += itemLineTotal;
        } else if (isPendingOrder) {
          existing.qtyPending += itemQty;
          existing.revenuePending += itemLineTotal;
        } else {
          existing.qtyConfirmed += itemQty;
          existing.revenueConfirmed += itemLineTotal;
        }

        if (!orderProductsInThisOrder.has(key)) {
          existing.ordersCount += 1;
          orderProductsInThisOrder.add(key);
        }

        productMap.set(key, existing);
      });
    });

    if (includeAllCatalogProducts) {
      products.forEach((catalogProd) => {
        const canonicalName = catalogProd.name || normalizeProductName(catalogProd.name || 'Produto');
        const canonicalDosage = catalogProd.dosage || '';
        const category = (catalogProd.category || 'Geral').trim();
        if (category) categoriesSet.add(category);
        const key = `${canonicalName.toUpperCase()}___${canonicalDosage.toUpperCase()}`;
        if (!productMap.has(key)) {
          productMap.set(key, {
            id: catalogProd.id,
            name: canonicalName,
            dosage: canonicalDosage,
            category,
            qtySold: 0,
            qtyConfirmed: 0,
            qtyPending: 0,
            qtyCancelled: 0,
            totalRevenue: 0,
            revenueConfirmed: 0,
            revenuePending: 0,
            revenueCancelled: 0,
            ordersCount: 0,
            currentStock: catalogProd.stock,
            unitPriceAverage: Number(catalogProd.price) || 0,
            imageUrl: catalogProd.imageUrl,
          });
        }
      });
    }

    const list = Array.from(productMap.values()).map((p) => ({
      ...p,
      unitPriceAverage: p.qtySold > 0 ? p.totalRevenue / p.qtySold : p.unitPriceAverage,
    }));

    const totalUnits = list.reduce((acc, p) => acc + p.qtySold, 0);

    // Filter & Sort
    const filteredList = list
      .filter((p) => {
        if (selectedCategory !== 'all' && p.category.toLowerCase() !== selectedCategory.toLowerCase()) {
          return false;
        }
        if (!productSearch.trim()) return true;
        const q = productSearch.toLowerCase();
        return (
          p.name.toLowerCase().includes(q) ||
          p.dosage.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (productSortBy === 'qty') {
          return b.qtySold - a.qtySold || b.totalRevenue - a.totalRevenue || a.name.localeCompare(b.name, 'pt-BR');
        } else if (productSortBy === 'revenue') {
          return b.totalRevenue - a.totalRevenue || b.qtySold - a.qtySold || a.name.localeCompare(b.name, 'pt-BR');
        } else if (productSortBy === 'stock') {
          return (a.currentStock ?? 999) - (b.currentStock ?? 999);
        }
        return b.qtySold - a.qtySold;
      });

    const allPeriodList = [...list].sort(
      (a, b) => b.qtySold - a.qtySold || b.totalRevenue - a.totalRevenue || a.name.localeCompare(b.name, 'pt-BR')
    );

    return {
      allPeriodRankedProducts: allPeriodList,
      rankedProducts: filteredList,
      totalUnitsSold: totalUnits,
      categoriesList: Array.from(categoriesSet).sort(),
    };
  }, [filteredOrders, products, productSearch, selectedCategory, productSortBy, includeAllCatalogProducts]);

  // --- PRODUTOS-ONLY REPORT (SEMPRE TODOS OS STATUS NO PERÍODO) ---
  const { productsOnlyAllStatusesList, productsOnlyTotalUnits, productsOnlyTotalRevenue } = useMemo(() => {
    const productMap = new Map<
      string,
      {
        id?: string;
        name: string;
        dosage: string;
        category: string;
        qtySold: number;
        qtyConfirmed: number;
        qtyPending: number;
        qtyCancelled: number;
        totalRevenue: number;
        ordersCount: number;
        currentStock?: number;
      }
    >();

    (periodOrdersStats.timeMatchedAllStatuses || []).forEach((order) => {
      const items = order.items || [];
      const orderProductsInThisOrder = new Set<string>();
      const isCancelledOrder = order.status === 'Cancelado';
      const isPendingOrder = order.status === 'Pendente' || order.status === 'Aguardando Baixa';

      items.forEach((item) => {
        const prodId = item.product?.id || (item as any).productId;
        const rawProdName = (item.product?.name || (item as any).name || 'Produto').trim();
        const rawDosage = (item.product?.dosage || (item as any).dosage || '').trim();
        const normalizedName = normalizeProductName(rawProdName);
        const normalizedDosage = normalizeDosage(rawDosage);
        const matchedProduct = findCanonicalCatalogProduct(item, products);

        const canonicalId = matchedProduct?.id || prodId;
        const canonicalName = matchedProduct ? matchedProduct.name : normalizedName;
        const canonicalDosage = matchedProduct ? matchedProduct.dosage : normalizedDosage;
        const category = (matchedProduct?.category || item.product?.category || (item as any).category || 'Geral').trim();
        const key = `${canonicalName.toUpperCase()}___${canonicalDosage.toUpperCase()}`;

        const itemQty = Math.max(1, Number(item.quantity) || 1);
        const itemPrice =
          Number(item.product?.price) ||
          Number((item as any).price) ||
          Number(matchedProduct?.price) ||
          (itemQty > 0 ? (order.subtotal || order.total) / (items.length || 1) : 0);
        const itemLineTotal = itemPrice * itemQty;

        const existing = productMap.get(key) || {
          id: canonicalId,
          name: canonicalName,
          dosage: canonicalDosage,
          category,
          qtySold: 0,
          qtyConfirmed: 0,
          qtyPending: 0,
          qtyCancelled: 0,
          totalRevenue: 0,
          ordersCount: 0,
          currentStock: matchedProduct?.stock,
        };

        if (!existing.id && canonicalId) existing.id = canonicalId;
        if (existing.currentStock === undefined && matchedProduct?.stock !== undefined) {
          existing.currentStock = matchedProduct.stock;
        }

        existing.qtySold += itemQty;
        existing.totalRevenue += itemLineTotal;
        if (isCancelledOrder) {
          existing.qtyCancelled += itemQty;
        } else if (isPendingOrder) {
          existing.qtyPending += itemQty;
        } else {
          existing.qtyConfirmed += itemQty;
        }

        if (!orderProductsInThisOrder.has(key)) {
          existing.ordersCount += 1;
          orderProductsInThisOrder.add(key);
        }

        productMap.set(key, existing);
      });
    });

    if (productsOnlyIncludeZeroSales) {
      products.forEach((catalogProd) => {
        const canonicalName = catalogProd.name || normalizeProductName(catalogProd.name || 'Produto');
        const canonicalDosage = catalogProd.dosage || '';
        const category = (catalogProd.category || 'Geral').trim();
        const key = `${canonicalName.toUpperCase()}___${canonicalDosage.toUpperCase()}`;
        if (!productMap.has(key)) {
          productMap.set(key, {
            id: catalogProd.id,
            name: canonicalName,
            dosage: canonicalDosage,
            category,
            qtySold: 0,
            qtyConfirmed: 0,
            qtyPending: 0,
            qtyCancelled: 0,
            totalRevenue: 0,
            ordersCount: 0,
            currentStock: catalogProd.stock,
          });
        }
      });
    }

    const sorted = Array.from(productMap.values()).sort(
      (a, b) => b.qtySold - a.qtySold || b.totalRevenue - a.totalRevenue || a.name.localeCompare(b.name, 'pt-BR')
    );

    return {
      productsOnlyAllStatusesList: sorted,
      productsOnlyTotalUnits: sorted.reduce((acc, p) => acc + p.qtySold, 0),
      productsOnlyTotalRevenue: sorted.reduce((acc, p) => acc + p.totalRevenue, 0),
    };
  }, [periodOrdersStats.timeMatchedAllStatuses, products, productsOnlyIncludeZeroSales]);

  const generateProductsOnlyText = () => {
    const brand = storeSettings.storeName || 'Glow Slim Peptide';
    const nowFormatted = new Date().toLocaleString('pt-BR');
    let text = `📦 *RELATÓRIO SÓ DOS PRODUTOS - ${brand}*\n`;
    text += `━━━━━━━━━━━━━━━━━━━━━\n`;
    text += `📅 *Período:* ${activePeriodLabel}\n`;
    text += `🏷️ *Status:* Todos os Status (Independente do Status)\n`;
    text += `🕒 *Gerado em:* ${nowFormatted}\n`;
    text += `📊 *Resumo:* ${productsOnlyAllStatusesList.length} produto(s) • ${productsOnlyTotalUnits} un. • R$ ${productsOnlyTotalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}\n\n`;

    if (productsOnlyAllStatusesList.length === 0) {
      text += `_Nenhum produto encontrado no período selecionado_\n`;
    } else {
      productsOnlyAllStatusesList.forEach((prod, idx) => {
        const dosageStr = prod.dosage ? ` (${prod.dosage})` : '';
        text += `${idx + 1}. *${prod.name}${dosageStr}* — ${prod.qtySold} un. | R$ ${prod.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}\n`;
      });
    }

    text += `\n━━━━━━━━━━━━━━━━━━━━━\n`;
    text += `*TOTAL:* ${productsOnlyTotalUnits} un. | R$ ${productsOnlyTotalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`;
    return text;
  };

  const handleCopyProductsOnly = async () => {
    try {
      await navigator.clipboard.writeText(generateProductsOnlyText());
      setCopiedProductsOnly(true);
      showToast('Relatório só dos produtos copiado!');
      setTimeout(() => setCopiedProductsOnly(false), 2500);
    } catch {
      showToast('Não foi possível copiar o texto.');
    }
  };

  const handleExportProductsOnlyExcel = () => {
    try {
      const filename = exportProductsOnlySalesReportToExcel({
        rankedProducts: productsOnlyAllStatusesList,
        timeFilterLabel: activePeriodLabel,
        statusFilterLabel: 'Todos os Status (Independente do Status)',
        storeName: storeSettings?.storeName || 'Glow Slim Peptide',
      });
      showToast(`📊 Relatório só dos produtos baixado: ${filename}`);
    } catch (err) {
      console.error('Erro ao exportar Excel só de produtos:', err);
      showToast('Erro ao gerar planilha Excel.');
    }
  };

  const handleExportProductsOnlyTxt = () => {
    try {
      const filename = exportProductsOnlySalesReportToTxt({
        rankedProducts: productsOnlyAllStatusesList,
        timeFilterLabel: activePeriodLabel,
        statusFilterLabel: 'Todos os Status (Independente do Status)',
        storeName: storeSettings?.storeName || 'Glow Slim Peptide',
      });
      showToast(`📄 Relatório só dos produtos baixado: ${filename}`);
    } catch (err) {
      console.error('Erro ao exportar TXT só de produtos:', err);
      showToast('Erro ao gerar arquivo TXT.');
    }
  };

  const maxProductQty = rankedProducts.length > 0 ? Math.max(...rankedProducts.map((p) => p.qtySold), 1) : 1;
  const top3Products = rankedProducts.slice(0, 3);

  // --- 2. QUEM COMPRA MAIS & CRM CLIENT PROFILING ---
  const { rankedCustomers, customerCrmStats } = useMemo(() => {
    const customerMap = new Map<
      string,
      {
        id: string;
        name: string;
        email: string;
        phone: string;
        cpf?: string;
        city?: string;
        state?: string;
        street?: string;
        orders: Order[];
        ordersCount: number;
        totalSpent: number;
        totalShipping: number;
        totalDiscount: number;
        averageTicket: number;
        firstOrderDate: string;
        lastOrderDate: string;
        sevenDayBenefit?: {
          status: 'active' | 'converted' | 'expired' | 'none';
          firstOrderNumber?: string;
          firstOrderDate?: string;
          expiresAt?: string;
          daysRemaining?: number;
          convertedOrderNumber?: string;
        };
      }
    >();

    filteredOrders.forEach((order) => {
      const name = order.customer?.name || (order as any).customerName || 'Cliente';
      const email = order.customer?.email || (order as any).customerEmail || '';
      const phone = order.customer?.phone || (order as any).customerPhone || '';
      const cpf = order.customer?.cpf || '';
      const city = order.address?.city || order.customer?.city || '';
      const state = order.address?.state || order.customer?.state || '';
      const street = order.address?.street || '';

      const key = (phone || email || name).toLowerCase().trim();

      const existing = customerMap.get(key) || {
        id: (order as any).userId || `cust-${key.replace(/\W/g, '')}`,
        name,
        email,
        phone,
        cpf,
        city,
        state,
        street,
        orders: [],
        ordersCount: 0,
        totalSpent: 0,
        totalShipping: 0,
        totalDiscount: 0,
        averageTicket: 0,
        firstOrderDate: order.createdAt || '',
        lastOrderDate: order.createdAt || '',
      };

      existing.orders.push(order);
      existing.ordersCount += 1;
      existing.totalSpent += order.total || 0;
      existing.totalShipping += order.shipping || 0;
      existing.totalDiscount += order.discount || 0;

      if (!existing.city && city) existing.city = city;
      if (!existing.state && state) existing.state = state;
      if (!existing.cpf && cpf) existing.cpf = cpf;

      if (order.createdAt) {
        if (!existing.firstOrderDate || new Date(order.createdAt) < new Date(existing.firstOrderDate)) {
          existing.firstOrderDate = order.createdAt;
        }
        if (!existing.lastOrderDate || new Date(order.createdAt) > new Date(existing.lastOrderDate)) {
          existing.lastOrderDate = order.createdAt;
        }
      }

      customerMap.set(key, existing);
    });

    const nowTime = Date.now();
    const twelveDaysMs = 12 * 24 * 60 * 60 * 1000;

    const allList = Array.from(customerMap.values()).map((c) => {
      c.orders.sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
      c.averageTicket = c.ordersCount > 0 ? c.totalSpent / c.ordersCount : 0;

      // Find first order that paid shipping fee
      const firstWithShipping = c.orders.find((o) => (o.shipping || 0) > 0);
      if (firstWithShipping && firstWithShipping.createdAt) {
        const firstDate = new Date(firstWithShipping.createdAt);
        const expiresDate = new Date(firstDate.getTime() + twelveDaysMs);
        const hasRepurchasedIn12Days = c.orders.some(
          (o) => o.id !== firstWithShipping.id && o.createdAt && new Date(o.createdAt).getTime() <= expiresDate.getTime()
        );

        if (hasRepurchasedIn12Days) {
          const convertedOrd = c.orders.find(
            (o) => o.id !== firstWithShipping.id && o.createdAt && new Date(o.createdAt).getTime() <= expiresDate.getTime()
          );
          c.sevenDayBenefit = {
            status: 'converted',
            firstOrderNumber: firstWithShipping.orderNumber,
            firstOrderDate: firstWithShipping.createdAt,
            expiresAt: expiresDate.toISOString(),
            convertedOrderNumber: convertedOrd?.orderNumber,
          };
        } else if (nowTime <= expiresDate.getTime()) {
          const daysRemaining = Math.max(0, Math.ceil((expiresDate.getTime() - nowTime) / (1000 * 60 * 60 * 24)));
          c.sevenDayBenefit = {
            status: 'active',
            firstOrderNumber: firstWithShipping.orderNumber,
            firstOrderDate: firstWithShipping.createdAt,
            expiresAt: expiresDate.toISOString(),
            daysRemaining,
          };
        } else {
          c.sevenDayBenefit = {
            status: 'expired',
            firstOrderNumber: firstWithShipping.orderNumber,
            firstOrderDate: firstWithShipping.createdAt,
            expiresAt: expiresDate.toISOString(),
          };
        }
      } else {
        c.sevenDayBenefit = { status: 'none' };
      }

      return c;
    });

    // Compute CRM stats
    const totalClients = allList.length;
    const repeatClients = allList.filter((c) => c.ordersCount > 1).length;
    const active7DayBenefit = allList.filter((c) => c.sevenDayBenefit?.status === 'active').length;
    const converted7Day = allList.filter((c) => c.sevenDayBenefit?.status === 'converted').length;
    const retentionRate = totalClients > 0 ? (repeatClients / totalClients) * 100 : 0;
    const conversion7DayRate = (active7DayBenefit + converted7Day) > 0 ? (converted7Day / (active7DayBenefit + converted7Day)) * 100 : 0;
    const avgLtv = totalClients > 0 ? allList.reduce((acc, c) => acc + c.totalSpent, 0) / totalClients : 0;

    const filtered = allList
      .filter((c) => {
        if (customerFilterSegment === 'active_benefit') {
          return c.sevenDayBenefit?.status === 'active';
        }
        if (customerFilterSegment === 'converted') {
          return c.sevenDayBenefit?.status === 'converted';
        }
        if (customerFilterSegment === 'repeat') {
          return c.ordersCount > 1;
        }
        if (customerFilterSegment === 'first_time') {
          return c.ordersCount === 1;
        }
        return true;
      })
      .filter((c) => {
        if (!customerSearch.trim()) return true;
        const q = customerSearch.toLowerCase();
        return (
          c.name.toLowerCase().includes(q) ||
          c.email.toLowerCase().includes(q) ||
          c.phone.includes(q) ||
          (c.cpf && c.cpf.includes(q)) ||
          (c.city && c.city.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => b.totalSpent - a.totalSpent);

    return {
      rankedCustomers: filtered,
      customerCrmStats: {
        totalClients,
        repeatClients,
        active7DayBenefit,
        converted7Day,
        retentionRate,
        conversion7DayRate,
        avgLtv,
      },
    };
  }, [filteredOrders, customerSearch, customerFilterSegment]);

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    await refreshSalesData(false);
    setLastUpdatedAt(new Date());
    setSecondsUntilNextRefresh(60);
    setIsRefreshing(false);
  };

  const handleSync = async () => {
    setIsSyncing(true);
    await saveAllOrdersToCloud();
    await refreshSalesData(true);
    setLastUpdatedAt(new Date());
    setSecondsUntilNextRefresh(60);
    setIsSyncing(false);
    showToast('Relatório de vendas sincronizado e salvo no banco!');
  };

  const getRankBadge = (index: number) => {
    if (index === 0) {
      return (
        <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-gradient-to-br from-amber-400 to-amber-600 text-slate-950 flex items-center justify-center font-black text-xs shrink-0 shadow-md shadow-amber-500/20">
          1º
        </span>
      );
    }
    if (index === 1) {
      return (
        <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-gradient-to-br from-slate-200 to-slate-400 text-slate-950 flex items-center justify-center font-black text-xs shrink-0 shadow-md shadow-slate-300/20">
          2º
        </span>
      );
    }
    if (index === 2) {
      return (
        <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-gradient-to-br from-amber-600 to-amber-800 text-white flex items-center justify-center font-black text-xs shrink-0 shadow-md shadow-amber-700/20">
          3º
        </span>
      );
    }
    return (
      <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-slate-900 border border-slate-700 text-slate-400 flex items-center justify-center font-mono font-bold text-xs shrink-0">
        {index + 1}º
      </span>
    );
  };

  const formatWhatsAppLink = (phone: string, customerName: string) => {
    if (!phone) return null;
    const cleanPhone = phone.replace(/\D/g, '');
    if (!cleanPhone) return null;
    const fullNumber = cleanPhone.startsWith('55') ? cleanPhone : `55${cleanPhone}`;
    const msg = encodeURIComponent(`Olá ${customerName}, tudo bem? Aqui é da equipe da ${storeSettings.storeName || 'Glow Imports Farma'}!`);
    return `https://wa.me/${fullNumber}?text=${msg}`;
  };

  // WhatsApp Sales Summary Generator (Customer ranking is OPTIONAL)
  const generateSalesSummaryText = () => {
    const brand = storeSettings.storeName || 'GLOW IMPORTS FARMA';
    const periodLabel =
      timeFilter === 'caixa_aberto'
        ? 'Caixa Aberto (Sessão Atual / Pós-Fechamento)'
        : timeFilter === 'today'
        ? 'Hoje'
        : timeFilter === 'yesterday'
        ? 'Ontem'
        : timeFilter === 'week'
        ? 'Últimos 7 Dias'
        : timeFilter === 'month'
        ? 'Mês Atual'
        : timeFilter === 'last_month'
        ? 'Mês Anterior'
        : 'Geral (Todo o Histórico)';

    const statusLabel =
      statusFilterMode === 'all_statuses'
        ? 'Todos os Status (Independente do Status)'
        : statusFilterMode === 'confirmed_paid'
        ? 'Apenas Pedidos Pagos & Em Andamento'
        : statusFilterMode === 'fully_paid'
        ? 'Apenas 100% Quitados'
        : statusFilterMode === 'pending'
        ? 'Apenas Pendentes'
        : 'Todos os Pedidos Ativos (Com Pendentes)';

    const nowFormatted = new Date().toLocaleString('pt-BR');

    let text = `📊 *RELATÓRIO DE VENDAS - ${brand}*\n`;
    text += `━━━━━━━━━━━━━━━━━━━━━\n`;
    text += `📅 *Período:* ${periodLabel}\n`;
    text += `🏷️ *Filtro:* ${statusLabel}\n`;
    text += `🕒 *Gerado em:* ${nowFormatted}\n\n`;

    text += `💰 *RESUMO GERAL:* \n`;
    text += `• *Faturamento Total:* R$ ${metrics.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}\n`;
    text += `• *Total de Pedidos:* ${metrics.ordersCount} pedido(s)\n`;
    text += `• *Frascos/Unidades Vendidas:* ${totalUnitsSold} un.\n`;
    text += `• *Ticket Médio por Pedido:* R$ ${metrics.averageTicket.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}\n`;
    if (metrics.totalPendingBalance > 0) {
      text += `• *Saldo a Receber (Parcial):* R$ ${metrics.totalPendingBalance.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}\n`;
    }

    // Always use all products in the period without being truncated by search or category filter
    const baseProductsList = allPeriodRankedProducts && allPeriodRankedProducts.length > 0 ? allPeriodRankedProducts : rankedProducts;
    const isShowingAll = whatsAppTopProductsLimit === 0 || whatsAppTopProductsLimit >= baseProductsList.length;
    const listToShow = whatsAppTopProductsLimit > 0 ? baseProductsList.slice(0, whatsAppTopProductsLimit) : baseProductsList;

    const sectionTitle = isShowingAll
      ? `📦 *TODOS OS PRODUTOS (${baseProductsList.length} itens no período):*`
      : `📦 *PRODUTOS MAIS VENDIDOS (TOP ${listToShow.length} de ${baseProductsList.length}):*`;

    text += `\n${sectionTitle}\n`;
    if (baseProductsList.length === 0) {
      text += `_Nenhum produto computado no período selecionado_\n`;
    } else {
      if (whatsAppFormatMode === 'compact') {
        // Compact 1-line format guarantees that 100% of products fit in WhatsApp without hitting browser GET URL truncation
        listToShow.forEach((prod, idx) => {
          const dosageStr = prod.dosage ? ` (${prod.dosage})` : '';
          text += `${idx + 1}. *${prod.name}${dosageStr}* — ${prod.qtySold} un. | R$ ${prod.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}\n`;
        });
      } else {
        listToShow.forEach((prod, idx) => {
          const dosageStr = prod.dosage ? ` (${prod.dosage})` : '';
          const pct = totalUnitsSold > 0 ? ((prod.qtySold / totalUnitsSold) * 100).toFixed(1) : '0';
          const statusParts: string[] = [];
          if ((prod.qtyPending ?? 0) > 0 || (prod.qtyCancelled ?? 0) > 0) {
            statusParts.push(`${prod.qtyConfirmed} conf.`);
            if (prod.qtyPending > 0) statusParts.push(`${prod.qtyPending} pend.`);
            if (prod.qtyCancelled > 0) statusParts.push(`${prod.qtyCancelled} canc.`);
          }
          const breakdownSuffix = statusParts.length > 0 ? ` [${statusParts.join(' • ')}]` : '';
          text += `${idx + 1}º *${prod.name}${dosageStr}*\n`;
          text += `   └ *${prod.qtySold} un.* (${pct}%)${breakdownSuffix} • R$ ${prod.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}\n`;
        });
      }
      if (!isShowingAll && baseProductsList.length > listToShow.length) {
        text += `_... e mais ${baseProductsList.length - listToShow.length} produto(s)_\n`;
      }
    }

    // Optional Complete Orders List (All orders with details)
    if (includeOrdersListInWhatsApp) {
      text += `\n📋 *RELAÇÃO DE PEDIDOS (${filteredOrders.length} pedidos):*\n`;
      if (filteredOrders.length === 0) {
        text += `_Nenhum pedido no período selecionado_\n`;
      } else {
        filteredOrders.forEach((o, idx) => {
          const client = o.customer?.name || 'Cliente';
          const tot = (o.total || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
          text += `${idx + 1}. *${o.orderNumber}* • ${client} • R$ ${tot} (${o.status})\n`;
        });
      }
    }

    // Optional Top Buyers / Customer Ranking
    if (includeCustomerRankingInWhatsApp) {
      text += `\n👥 *TOP COMPRADORES (CLIENTES):*\n`;
      if (rankedCustomers.length === 0) {
        text += `_Nenhum cliente registrado no período_\n`;
      } else {
        rankedCustomers.slice(0, 5).forEach((cust, idx) => {
          text += `${idx + 1}º *${cust.name}*: R$ ${cust.totalSpent.toLocaleString('pt-BR', { minimumFractionDigits: 2 })} (${cust.ordersCount} ped.)\n`;
        });
      }
    }

    text += `\n━━━━━━━━━━━━━━━━━━━━━\n`;
    text += `_Glow Imports ERP - Controle em Tempo Real_`;
    return text;
  };

  const handleSendSummaryToWhatsApp = async () => {
    if (!whatsAppPhone.trim()) {
      showToast('Informe um número de WhatsApp com DDD.');
      return;
    }

    const cleanNumber = whatsAppPhone.replace(/\D/g, '');
    if (cleanNumber.length < 10) {
      showToast('Digite um número válido com DDD (ex: 11987654321).');
      return;
    }

    localStorage.setItem('last_sales_report_wa_phone', whatsAppPhone);

    const fullNumber = cleanNumber.startsWith('55') && cleanNumber.length >= 12 ? cleanNumber : `55${cleanNumber}`;
    const text = generateSalesSummaryText();

    // 1. Always copy the 100% complete text to clipboard so that no character is ever lost if WhatsApp limits URL query string
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 3000);
    } catch {}

    const encodedText = encodeURIComponent(text);
    const waUrl = `https://api.whatsapp.com/send?phone=${fullNumber}&text=${encodedText}`;

    window.open(waUrl, '_blank');
    setIsWhatsAppModalOpen(false);

    if (encodedText.length > 2000) {
      showToast('Abrindo WhatsApp! Relatório 100% copiado para a Área de Transferência. Se o WhatsApp cortar o final pelo tamanho do link, basta dar Colar (Ctrl+V)!');
    } else {
      showToast('Abrindo WhatsApp com o relatório completo!');
    }
  };

  const handleCopySummary = async () => {
    try {
      const text = generateSalesSummaryText();
      await navigator.clipboard.writeText(text);
      setCopiedSummary(true);
      showToast('Relatório copiado para a área de transferência!');
      setTimeout(() => setCopiedSummary(false), 2500);
    } catch {
      showToast('Não foi possível copiar o texto automaticamente.');
    }
  };

  const activePeriodLabel = useMemo(() => {
    return timeFilter === 'caixa_aberto'
      ? 'Caixa Aberto (Sessão Atual / Pós-Fechamento)'
      : timeFilter === 'today'
      ? 'Hoje'
      : timeFilter === 'yesterday'
      ? 'Ontem'
      : timeFilter === 'week'
      ? 'Últimos 7 Dias'
      : timeFilter === 'month'
      ? 'Mês Atual'
      : timeFilter === 'last_month'
      ? 'Mês Anterior'
      : 'Geral (Todo o Histórico)';
  }, [timeFilter]);

  const activeStatusLabel = useMemo(() => {
    return statusFilterMode === 'all_statuses'
      ? 'Todos os Status (Independente do Status)'
      : statusFilterMode === 'confirmed_paid'
      ? 'Apenas Pedidos Pagos & Em Andamento'
      : statusFilterMode === 'fully_paid'
      ? 'Apenas 100% Quitados'
      : statusFilterMode === 'pending'
      ? 'Apenas Pendentes'
      : 'Todos os Pedidos Ativos (Com Pendentes)';
  }, [statusFilterMode]);

  const handleExportExcel = () => {
    try {
      const filename = exportSalesReportToExcel({
        orders: filteredOrders,
        rankedProducts: allPeriodRankedProducts && allPeriodRankedProducts.length > 0 ? allPeriodRankedProducts : rankedProducts,
        metrics: {
          totalRevenue: metrics.totalRevenue,
          totalPaid: metrics.totalPaidInCash,
          totalPendingBalance: metrics.totalPendingBalance,
          ordersCount: metrics.ordersCount,
          totalUnitsSold: totalUnitsSold,
          averageTicket: metrics.averageTicket,
          totalDiscounts: metrics.totalDiscount,
          totalShipping: metrics.totalShipping,
          paymentMethodsBreakdown: metrics.paymentMethodsCount,
        },
        timeFilterLabel: activePeriodLabel,
        statusFilterLabel: activeStatusLabel,
        storeName: storeSettings?.storeName || 'Glow Imports Farma',
      });
      showToast(`📊 Relatório em Excel baixado: ${filename}`);
    } catch (err: any) {
      console.error('Erro ao exportar Excel:', err);
      showToast('Erro ao gerar planilha Excel.');
    }
  };

  const handleExportTxt = () => {
    try {
      const filename = exportSalesReportToTxt({
        orders: filteredOrders,
        rankedProducts: allPeriodRankedProducts && allPeriodRankedProducts.length > 0 ? allPeriodRankedProducts : rankedProducts,
        metrics: {
          totalRevenue: metrics.totalRevenue,
          totalPaid: metrics.totalPaidInCash,
          totalPendingBalance: metrics.totalPendingBalance,
          ordersCount: metrics.ordersCount,
          totalUnitsSold: totalUnitsSold,
          averageTicket: metrics.averageTicket,
          totalDiscounts: metrics.totalDiscount,
          totalShipping: metrics.totalShipping,
          paymentMethodsBreakdown: metrics.paymentMethodsCount,
        },
        timeFilterLabel: activePeriodLabel,
        statusFilterLabel: activeStatusLabel,
        storeName: storeSettings?.storeName || 'Glow Imports Farma',
      });
      showToast(`📄 Relatório em TXT baixado: ${filename}`);
    } catch (err: any) {
      console.error('Erro ao exportar TXT:', err);
      showToast('Erro ao gerar arquivo TXT.');
    }
  };

  // Matching orders for the product currently inspected
  const productOrdersDetails = useMemo(() => {
    if (!selectedProductForOrders) {
      return { allOrders: [], pendingCount: 0, confirmedCount: 0, cancelledCount: 0, totalUnits: 0, totalRevenue: 0 };
    }

    const targetId = selectedProductForOrders.id;
    const targetName = normalizeProductName(selectedProductForOrders.name || '').toUpperCase();
    const targetDosage = normalizeDosage(selectedProductForOrders.dosage || '').toUpperCase();

    // Check all time-matched orders in the current period window (regardless of status)
    const matches: Array<{
      order: Order;
      itemQty: number;
      itemPrice: number;
      itemSubtotal: number;
      otherItemsCount: number;
    }> = [];

    (periodOrdersStats.timeMatchedAllStatuses || []).forEach((ord) => {
      const items = ord.items || [];
      const matchedItems = items.filter((it) => {
        const itId = it.product?.id || (it as any).productId;
        if (targetId && itId && targetId === itId) {
          return true;
        }

        const pName = normalizeProductName(it.product?.name || (it as any).name || '').toUpperCase();
        const pDosage = normalizeDosage(it.product?.dosage || (it as any).dosage || '').toUpperCase();

        return pName === targetName && (!targetDosage || pDosage === targetDosage);
      });

      if (matchedItems.length > 0) {
        const itemQty = matchedItems.reduce((acc, i) => acc + (Number(i.quantity) || 1), 0);
        const itemSubtotal = matchedItems.reduce((acc, i) => {
          const q = Number(i.quantity) || 1;
          const p = Number(i.product?.price) || Number((i as any)?.price) || 0;
          return acc + p * q;
        }, 0);
        const itemPrice = itemQty > 0 ? itemSubtotal / itemQty : 0;
        const otherItemsCount = items.length - matchedItems.length;

        matches.push({
          order: ord,
          itemQty,
          itemPrice,
          itemSubtotal,
          otherItemsCount,
        });
      }
    });

    const pendingCount = matches.filter((m) => m.order.status === 'Pendente' || m.order.status === 'Aguardando Baixa').length;
    const cancelledCount = matches.filter((m) => m.order.status === 'Cancelado').length;
    const confirmedCount = matches.filter((m) => !['Pendente', 'Aguardando Baixa', 'Cancelado'].includes(m.order.status)).length;
    const totalUnits = matches.reduce((acc, m) => acc + m.itemQty, 0);
    const totalRevenue = matches.reduce((acc, m) => acc + m.itemSubtotal, 0);

    return {
      allOrders: matches,
      pendingCount,
      confirmedCount,
      cancelledCount,
      totalUnits,
      totalRevenue,
    };
  }, [selectedProductForOrders, periodOrdersStats.timeMatchedAllStatuses]);

  const filteredProductOrders = useMemo(() => {
    if (!productOrdersDetails.allOrders) return [];

    return productOrdersDetails.allOrders.filter(({ order }) => {
      if (productOrdersStatusFilter === 'pending' && !['Pendente', 'Aguardando Baixa'].includes(order.status)) {
        return false;
      }
      if (productOrdersStatusFilter === 'confirmed' && ['Pendente', 'Aguardando Baixa', 'Cancelado'].includes(order.status)) {
        return false;
      }
      if (productOrdersStatusFilter === 'cancelled' && order.status !== 'Cancelado') {
        return false;
      }

      if (productOrdersSearch.trim()) {
        const term = productOrdersSearch.toLowerCase().trim();
        const custName = (order.customer?.name || '').toLowerCase();
        const custPhone = (order.customer?.phone || '').toLowerCase();
        const orderNum = (order.orderNumber || order.id || '').toLowerCase();
        return custName.includes(term) || custPhone.includes(term) || orderNum.includes(term);
      }

      return true;
    });
  }, [productOrdersDetails.allOrders, productOrdersStatusFilter, productOrdersSearch]);

  const handleOpenOrderInEdit = (orderId: string) => {
    setSelectedProductForOrders(null);
    if (onOpenEditOrder) {
      onOpenEditOrder(orderId);
    } else {
      showToast('Abrindo pedido no painel...');
    }
  };

  const handleQuickMarkPaid = (orderId: string, orderNum: string) => {
    updateOrderStatus(orderId, 'Pago');
    showToast(`Pedido ${orderNum} marcado como Pago!`);
  };

  const getCustomerWhatsappUrl = (order: Order) => {
    const rawPhone = order.customer?.phone || '';
    const cleanPhone = rawPhone.replace(/\D/g, '');
    const phoneWithDdi = cleanPhone.startsWith('55') ? cleanPhone : `55${cleanPhone}`;
    const orderNum = order.orderNumber || `#${order.id.slice(-6).toUpperCase()}`;
    const message = encodeURIComponent(
      `Olá ${order.customer?.name || 'Cliente'}, tudo bem? Aqui é da ${storeSettings.storeName || 'Glow Slim Peptide'} a respeito do seu pedido ${orderNum}!`
    );
    return `https://wa.me/${phoneWithDdi}?text=${message}`;
  };

  const getOrderStatusBadge = (status: string) => {
    switch (status) {
      case 'Pendente':
        return { bg: 'bg-amber-500/15 text-amber-300 border-amber-500/30', label: 'Pendente', icon: Clock };
      case 'Aguardando Baixa':
        return { bg: 'bg-orange-500/15 text-orange-300 border-orange-500/30', label: 'Aguardando Baixa', icon: Clock };
      case 'Pago':
        return { bg: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30', label: 'Pago', icon: CheckCircle };
      case 'Pago Parcial':
        return { bg: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30', label: 'Pago Parcial', icon: DollarSign };
      case 'Em Separação':
        return { bg: 'bg-blue-500/15 text-blue-300 border-blue-500/30', label: 'Em Separação', icon: Package };
      case 'Enviado':
        return { bg: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30', label: 'Enviado', icon: Truck };
      case 'Entregue':
        return { bg: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40', label: 'Entregue', icon: CheckCircle2 };
      case 'Cancelado':
        return { bg: 'bg-rose-500/15 text-rose-300 border-rose-500/30', label: 'Cancelado', icon: AlertTriangle };
      default:
        return { bg: 'bg-slate-800 text-slate-300 border-slate-700', label: status, icon: Clock };
    }
  };

  return (
    <div className="space-y-4 sm:space-y-6 animate-in fade-in duration-200 w-full overflow-hidden">
      
      {/* Top Filter Bar & Real-Time Sync */}
      <div className="bg-slate-900/95 border border-slate-800 rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 shadow-xl space-y-3.5 sm:space-y-4">
        <div className="flex flex-col 2xl:flex-row 2xl:items-center justify-between gap-3.5 sm:gap-4">
          
          {/* Header Title */}
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <span className="p-2 sm:p-2.5 rounded-xl bg-cyan-500/15 text-cyan-400 border border-cyan-500/30 shrink-0 shadow-md shadow-cyan-500/10 mt-0.5 sm:mt-0">
              <BarChart3 className="w-5 h-5 sm:w-6 sm:h-6" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base sm:text-xl font-black text-white tracking-tight">
                  Relatório de Vendas (Período Aberto)
                </h3>
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1 shadow-sm shrink-0">
                  {activeOrders.length} pedidos ativos
                </span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1.5 shadow-sm shrink-0">
                  <span className="relative flex h-1.5 w-1.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-500" />
                  </span>
                  Auto-sync 1 min ({secondsUntilNextRefresh}s)
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>Métricas exclusivas dos pedidos abertos no período atual (pedidos de caixas fechados ficam salvos na aba <strong>Pedidos Fechados</strong>).</span>
                <span className="text-slate-500 hidden sm:inline">•</span>
                <span className="text-slate-300 font-medium">
                  Última atualização: <strong className="text-cyan-400 font-mono">{lastUpdatedAt.toLocaleTimeString('pt-BR')}</strong>
                </span>
              </p>
            </div>
          </div>

          {/* Controls: Periods & Actions */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 w-full 2xl:w-auto justify-start 2xl:justify-end">
            {/* Period Selector */}
            <div className="grid grid-cols-2 xs:grid-cols-4 sm:flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800 w-full sm:w-auto">
              {[
                { id: 'caixa_aberto', label: 'Caixa Aberto (Ativo)', isSpecial: true },
                { id: 'today', label: 'Hoje' },
                { id: 'yesterday', label: 'Ontem' },
                { id: 'week', label: '7 Dias' },
                { id: 'month', label: 'Este Mês' },
                { id: 'last_month', label: 'Mês Passado' },
                { id: 'all', label: 'Tudo' },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTimeFilter(t.id as any)}
                  className={`py-1.5 px-2 sm:px-3 rounded-lg text-xs font-bold text-center transition-all cursor-pointer min-h-[36px] sm:min-h-0 flex items-center justify-center gap-1.5 flex-1 sm:flex-initial ${
                    timeFilter === t.id
                      ? t.id === 'caixa_aberto'
                        ? 'bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950 shadow-md font-black'
                        : 'bg-cyan-500 text-slate-950 shadow-md font-black'
                      : t.id === 'caixa_aberto'
                        ? 'text-emerald-400 hover:text-white bg-emerald-500/10 border border-emerald-500/20'
                        : 'text-slate-400 hover:text-white active:bg-slate-800'
                  }`}
                >
                  {t.id === 'caixa_aberto' && (
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0"></span>
                  )}
                  <span>{t.label}</span>
                </button>
              ))}
            </div>

            {/* Action Buttons: Só Produtos (Piscante Vermelho), Imprimir, WhatsApp, Excel, TXT & Refresh */}
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto shrink-0">
              <button
                type="button"
                onClick={() => setIsProductsOnlyModalOpen(true)}
                className="flex-1 sm:flex-initial px-3.5 py-2 rounded-xl bg-gradient-to-r from-red-600 via-rose-600 to-red-500 hover:from-red-500 hover:to-rose-400 text-white font-black text-xs flex items-center justify-center gap-2 transition-all shadow-lg shadow-red-600/50 border border-red-400 ring-2 ring-red-500/40 animate-pulse hover:animate-none cursor-pointer min-h-[38px] whitespace-nowrap active:scale-95"
                title="Puxar relatório somente dos produtos (independente do status do pedido)"
              >
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-90" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-white" />
                </span>
                <Package className="w-3.5 h-3.5 shrink-0" />
                <span>Relatório só dos produtos</span>
              </button>

              <button
                onClick={() => setIsPrintModalOpen(true)}
                className="flex-1 sm:flex-initial px-3.5 py-2 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-500 hover:from-blue-500 hover:to-indigo-400 text-white font-black text-xs flex items-center justify-center gap-1.5 transition-all shadow-md shadow-blue-500/25 cursor-pointer min-h-[38px] whitespace-nowrap active:scale-95"
                title="Imprimir relatório completo de vendas (A4, 80mm ou 50mm)"
              >
                <Printer className="w-3.5 h-3.5 shrink-0" />
                <span>Imprimir Relatório</span>
              </button>

              <button
                onClick={() => setIsWhatsAppModalOpen(true)}
                className="flex-1 sm:flex-initial px-3.5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-500 hover:from-emerald-500 hover:to-teal-400 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 transition-all shadow-md shadow-emerald-500/20 cursor-pointer min-h-[38px] whitespace-nowrap"
                title="Gerar relatório formatado e enviar para o WhatsApp"
              >
                <MessageSquare className="w-3.5 h-3.5 fill-current shrink-0" />
                <span>Relatório WhatsApp</span>
              </button>

              <button
                onClick={handleExportExcel}
                className="flex-1 sm:flex-initial px-3.5 py-2 rounded-xl bg-emerald-950/70 hover:bg-emerald-900/80 active:bg-emerald-800 text-emerald-300 border border-emerald-500/40 hover:border-emerald-400 font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-sm cursor-pointer min-h-[38px] whitespace-nowrap"
                title="Exportar relatório completo em planilha Excel (.xlsx) com abas de Resumo, Produtos, Pedidos e Clientes"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Exportar Excel</span>
              </button>

              <button
                onClick={handleExportTxt}
                className="flex-1 sm:flex-initial px-3.5 py-2 rounded-xl bg-cyan-950/70 hover:bg-cyan-900/80 active:bg-cyan-800 text-cyan-300 border border-cyan-500/40 hover:border-cyan-400 font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-sm cursor-pointer min-h-[38px] whitespace-nowrap"
                title="Exportar relatório completo em arquivo de texto formatado (.txt)"
              >
                <FileText className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span>Exportar TXT</span>
              </button>

              <button
                onClick={handleManualRefresh}
                disabled={isRefreshing || isSyncing}
                className="flex-1 sm:flex-initial px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer min-h-[38px] flex items-center justify-center gap-1.5 text-xs font-bold whitespace-nowrap"
                title="Recarregar dados de vendas agora"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-cyan-400 shrink-0 ${isRefreshing || isSyncing ? 'animate-spin' : ''}`} />
                <span className="hidden xl:inline">{isRefreshing ? 'Atualizando...' : 'Atualizar'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* ------------------------------------------------------------------- */}
        {/* BOTÕES DE CONTROLE: COM PEDIDOS PENDENTES VS SEM PEDIDOS PENDENTES */}
        {/* ------------------------------------------------------------------- */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 pt-3 border-t border-slate-800/80">
          <div className="flex items-center gap-1.5 text-xs text-slate-400 font-semibold">
            <Filter className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>Filtro de Pedidos no Relatório:</span>
          </div>

          {/* Segmented Button Bar for Order Statuses */}
          <div className="grid grid-cols-2 sm:flex items-stretch sm:items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs w-full lg:w-auto">
            
            {/* 0. TODOS OS STATUS (INDEPENDENTE DO STATUS) */}
            <button
              onClick={() => setStatusFilterMode('all_statuses')}
              className={`px-3 py-1.5 rounded-lg font-bold flex items-center justify-between sm:justify-center gap-2 transition-all cursor-pointer ${
                statusFilterMode === 'all_statuses'
                  ? 'bg-gradient-to-r from-emerald-500 to-cyan-400 text-slate-950 shadow-md font-black'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
              }`}
              title="Puxar todos os produtos e pedidos independente do status (Pagos, Pendentes, Aguardando Baixa, Parciais, Enviados, Entregues e Cancelados)"
            >
              <div className="flex items-center gap-1.5">
                <Package className="w-3.5 h-3.5 shrink-0" />
                <span>Todos os Status</span>
              </div>
              <span className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                statusFilterMode === 'all_statuses' ? 'bg-slate-950/20 text-slate-950 font-bold' : 'bg-slate-900 text-emerald-400/80'
              }`}>
                {periodOrdersStats.allStatusesCount}
              </span>
            </button>

            {/* 1. SEM PEDIDOS PENDENTES (APENAS CONFIRMADOS) */}
            <button
              onClick={() => setStatusFilterMode('confirmed_paid')}
              className={`px-3 py-1.5 rounded-lg font-bold flex items-center justify-between sm:justify-center gap-2 transition-all cursor-pointer ${
                statusFilterMode === 'confirmed_paid'
                  ? 'bg-cyan-500 text-slate-950 shadow-md font-black'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
              }`}
              title="Mostrar apenas pedidos confirmados e pagos (exclui pedidos pendentes e cancelados)"
            >
              <div className="flex items-center gap-1.5">
                <CheckCircle className="w-3.5 h-3.5 shrink-0" />
                <span>Sem Pendentes</span>
              </div>
              <span className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                statusFilterMode === 'confirmed_paid' ? 'bg-slate-950/20 text-slate-950 font-bold' : 'bg-slate-900 text-slate-400'
              }`}>
                {periodOrdersStats.confirmedCount}
              </span>
            </button>

            {/* 2. COM PEDIDOS PENDENTES (TOTAL DE DEMANDA ATIVA) */}
            <button
              onClick={() => setStatusFilterMode('all_active')}
              className={`px-3 py-1.5 rounded-lg font-bold flex items-center justify-between sm:justify-center gap-2 transition-all cursor-pointer ${
                statusFilterMode === 'all_active'
                  ? 'bg-purple-500 text-white shadow-md font-black'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
              }`}
              title="Mostrar todos os pedidos ativos incluindo pendentes (exclui cancelados)"
            >
              <div className="flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 shrink-0" />
                <span>Com Pendentes</span>
              </div>
              <span className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                statusFilterMode === 'all_active' ? 'bg-white/20 text-white font-bold' : 'bg-slate-900 text-slate-400'
              }`}>
                {periodOrdersStats.totalActiveCount}
              </span>
            </button>

            {/* 3. APENAS PEDIDOS PENDENTES */}
            <button
              onClick={() => setStatusFilterMode('pending')}
              className={`px-3 py-1.5 rounded-lg font-bold flex items-center justify-between sm:justify-center gap-2 transition-all cursor-pointer ${
                statusFilterMode === 'pending'
                  ? 'bg-amber-500 text-slate-950 shadow-md font-black'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
              }`}
              title="Mostrar exclusivamente a demanda de produtos em pedidos pendentes aguardando baixa"
            >
              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 shrink-0" />
                <span>Apenas Pendentes</span>
              </div>
              <span className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                statusFilterMode === 'pending' ? 'bg-slate-950/20 text-slate-950 font-bold' : 'bg-slate-900 text-amber-400/80'
              }`}>
                {periodOrdersStats.pendingCount}
              </span>
            </button>

          </div>
        </div>

        {/* Real-Time KPI Cards Banner */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5 pt-2">
          
          <div className="p-3 sm:p-3.5 bg-slate-950 rounded-xl border border-slate-800/80 flex flex-col justify-between">
            <span className="text-[10px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1 truncate">
              <DollarSign className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              Faturamento
            </span>
            <div className="mt-1.5">
              <span className="text-base sm:text-lg xl:text-xl font-black text-emerald-400 font-mono tracking-tight block truncate" title={`R$ ${metrics.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`}>
                R$ {metrics.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
              </span>
            </div>
          </div>

          <div className="p-3 sm:p-3.5 bg-slate-950 rounded-xl border border-slate-800/80 flex flex-col justify-between">
            <span className="text-[10px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1 truncate">
              <Flame className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              Unidades Vendidas
            </span>
            <div className="mt-1.5">
              <span className="text-base sm:text-lg xl:text-xl font-black text-cyan-300 font-mono tracking-tight block truncate">
                {totalUnitsSold} <span className="text-xs font-normal text-slate-400">frascos</span>
              </span>
            </div>
          </div>

          <div className="p-3 sm:p-3.5 bg-slate-950 rounded-xl border border-slate-800/80 flex flex-col justify-between">
            <span className="text-[10px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1 truncate">
              <ShoppingCart className="w-3.5 h-3.5 text-purple-400 shrink-0" />
              Pedidos no Filtro
            </span>
            <div className="mt-1.5">
              <span className="text-base sm:text-lg xl:text-xl font-black text-purple-300 font-mono tracking-tight block truncate">
                {metrics.ordersCount} <span className="text-xs font-normal text-slate-400">pedidos</span>
              </span>
            </div>
          </div>

          <div className="p-3 sm:p-3.5 bg-slate-950 rounded-xl border border-slate-800/80 flex flex-col justify-between">
            <span className="text-[10px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1 truncate">
              <TrendingUp className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              Ticket Médio
            </span>
            <div className="mt-1.5">
              <span className="text-base sm:text-lg xl:text-xl font-black text-amber-300 font-mono tracking-tight block truncate" title={`R$ ${metrics.averageTicket.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`}>
                R$ {metrics.averageTicket.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
              </span>
            </div>
          </div>

        </div>
      </div>

      {/* =========================================================================
          SEÇÃO PRINCIPAL: RELATÓRIO DOS PRODUTOS QUE MAIS SAEM (DESTAQUE MÁXIMO)
         ========================================================================= */}
      <div className="bg-slate-900/95 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-xl space-y-5">
        
        {/* Section Header & Quick Switch Button */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3.5 pb-4 border-b border-slate-800">
          <div>
            <div className="flex items-center gap-2">
              <span className="p-2 bg-gradient-to-br from-cyan-500/20 to-blue-500/20 text-cyan-400 border border-cyan-500/30 rounded-xl">
                <Package className="w-5 h-5" />
              </span>
              <h4 className="text-lg sm:text-xl font-black text-white tracking-tight">
                Produtos Mais Vendidos (Saída de Estoque)
              </h4>
            </div>
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <p className="text-xs text-slate-400">
                Análise detalhada de volume de saída, faturamento por frasco e share de vendas.
              </p>
              
              {/* Active Mode Tag */}
              <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 ${
                statusFilterMode === 'all_statuses'
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                  : statusFilterMode === 'confirmed_paid'
                  ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                  : statusFilterMode === 'all_active'
                  ? 'bg-purple-500/15 text-purple-300 border border-purple-500/30'
                  : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
              }`}>
                {statusFilterMode === 'all_statuses' && <Package className="w-3 h-3 text-emerald-400" />}
                {statusFilterMode === 'confirmed_paid' && <CheckCircle className="w-3 h-3 text-cyan-400" />}
                {statusFilterMode === 'all_active' && <Layers className="w-3 h-3 text-purple-400" />}
                {statusFilterMode === 'pending' && <Clock className="w-3 h-3 text-amber-400" />}
                {statusFilterMode === 'all_statuses'
                  ? 'Modo: Todos os Status (Independente do Status)'
                  : statusFilterMode === 'confirmed_paid'
                  ? 'Modo: Sem Pendentes (Apenas Confirmados)'
                  : statusFilterMode === 'all_active'
                  ? 'Modo: Com Pedidos Pendentes Incluídos'
                  : 'Modo: Apenas Pedidos Pendentes'}
              </span>
            </div>
          </div>

          {/* Quick Action Toggle Button & Search / Filters */}
          <div className="flex flex-wrap items-center gap-2 w-full xl:w-auto">
            
            {/* Quick Toggle Button to switch to All Statuses or Confirmed */}
            {statusFilterMode !== 'all_statuses' ? (
              <button
                onClick={() => setStatusFilterMode('all_statuses')}
                className="w-full sm:w-auto px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 hover:text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm"
                title="Puxar todos os produtos independente do status do pedido"
              >
                <Package className="w-3.5 h-3.5 text-emerald-400" />
                <span>Ver TODOS os Status ({periodOrdersStats.allStatusesCount})</span>
              </button>
            ) : (
              <button
                onClick={() => setStatusFilterMode('confirmed_paid')}
                className="w-full sm:w-auto px-3 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 hover:text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm"
                title="Alternar para ver apenas pedidos confirmados (sem pendentes e cancelados)"
              >
                <CheckCircle className="w-3.5 h-3.5 text-cyan-400" />
                <span>Filtrar Confirmados ({periodOrdersStats.confirmedCount})</span>
              </button>
            )}

            {/* Toggle: Include catalog products with 0 sales */}
            <button
              type="button"
              onClick={() => setIncludeAllCatalogProducts((prev) => !prev)}
              className={`w-full sm:w-auto px-3 py-2 rounded-xl border font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm ${
                includeAllCatalogProducts
                  ? 'bg-indigo-500/25 border-indigo-400 text-indigo-200'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
              }`}
              title="Incluir na listagem e exportações também os produtos do catálogo sem vendas no período (0 un.)"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>{includeAllCatalogProducts ? 'Catálogo Completo (c/ 0 un.)' : 'Incluir s/ venda (0 un.)'}</span>
            </button>

            {/* Search Input */}
            <div className="relative w-full sm:w-44 flex-1 sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Buscar produto..."
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-8 pr-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-500 min-h-[38px]"
              />
            </div>

            {/* Category selector */}
            {categoriesList.length > 0 && (
              <select
                value={selectedCategory}
                onChange={(e) => setSelectedCategory(e.target.value)}
                className="w-full sm:w-auto px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 focus:outline-none focus:border-cyan-500 min-h-[38px] cursor-pointer"
              >
                <option value="all">Todas Categorias</option>
                {categoriesList.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            )}

            {/* Sort options */}
            <select
              value={productSortBy}
              onChange={(e) => setProductSortBy(e.target.value as any)}
              className="w-full sm:w-auto px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 focus:outline-none focus:border-cyan-500 min-h-[38px] cursor-pointer"
            >
              <option value="qty">Ordenar por Quantidade (Mais Saem)</option>
              <option value="revenue">Ordenar por Faturamento (R$)</option>
              <option value="stock">Ordenar por Estoque Atual</option>
            </select>
          </div>
        </div>

        {/* Podium Top 3 Products Showcase */}
        {top3Products.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4">
            {top3Products.map((prod, idx) => {
              const shareOfVolume = totalUnitsSold > 0 ? ((prod.qtySold / totalUnitsSold) * 100).toFixed(1) : '0';
              const shareOfRevenue = metrics.totalRevenue > 0 ? ((prod.totalRevenue / metrics.totalRevenue) * 100).toFixed(1) : '0';

              const isFirst = idx === 0;
              const isSecond = idx === 1;
              const isThird = idx === 2;

              const borderClass = isFirst
                ? 'border-amber-500/40 bg-gradient-to-br from-amber-950/20 via-slate-950 to-slate-900 shadow-amber-500/5'
                : isSecond
                ? 'border-slate-400/30 bg-gradient-to-br from-slate-800/30 via-slate-950 to-slate-900'
                : 'border-amber-700/30 bg-gradient-to-br from-amber-950/15 via-slate-950 to-slate-900';

              return (
                <div
                  key={idx}
                  className={`p-4 rounded-2xl border ${borderClass} shadow-xl relative overflow-hidden flex flex-col justify-between space-y-3`}
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {getRankBadge(idx)}
                      <div className="min-w-0">
                        <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-400 block">
                          {isFirst ? '🏆 Campeão de Vendas' : isSecond ? '🥈 2º Mais Vendido' : '🥉 3º Mais Vendido'}
                        </span>
                        <h5 className="font-extrabold text-white text-sm sm:text-base tracking-tight truncate">
                          {prod.name}
                        </h5>
                      </div>
                    </div>

                    {prod.dosage && (
                      <span className="px-2 py-0.5 bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-mono font-bold text-xs rounded-md shrink-0">
                        {prod.dosage}
                      </span>
                    )}
                  </div>

                  {/* Big metrics */}
                  <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-800/80">
                    <div className="p-2 bg-slate-900/80 rounded-xl">
                      <span className="text-[10px] text-slate-400 uppercase font-bold block">Volume Saída:</span>
                      <span className="text-base sm:text-lg font-black text-cyan-300 font-mono">
                        {prod.qtySold} un.
                      </span>
                      {(statusFilterMode === 'all_active' || statusFilterMode === 'all_statuses') && (prod.qtyPending > 0 || prod.qtyCancelled > 0) ? (
                        <div className="text-[10px] text-slate-400 mt-0.5 space-y-0.5">
                          <span className="text-emerald-400 font-bold block">{prod.qtyConfirmed} conf.</span>
                          {prod.qtyPending > 0 && <span className="text-purple-300 font-bold block">+{prod.qtyPending} pend.</span>}
                          {prod.qtyCancelled > 0 && <span className="text-rose-400 font-bold block">+{prod.qtyCancelled} canc.</span>}
                        </div>
                      ) : statusFilterMode === 'pending' ? (
                        <span className="text-[10px] text-amber-400 font-bold block mt-0.5">
                          100% pendente
                        </span>
                      ) : (
                        <span className="text-[10px] text-slate-400 block mt-0.5">
                          {shareOfVolume}% do total
                        </span>
                      )}
                    </div>

                    <div className="p-2 bg-slate-900/80 rounded-xl text-right">
                      <span className="text-[10px] text-slate-400 uppercase font-bold block">Faturamento:</span>
                      <span className="text-base sm:text-lg font-black text-emerald-400 font-mono">
                        R$ {prod.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                      </span>
                      {(statusFilterMode === 'all_active' || statusFilterMode === 'all_statuses') && (prod.revenuePending > 0 || prod.revenueCancelled > 0) ? (
                        <span className="text-[10px] text-slate-400 block mt-0.5">
                          R$ {prod.revenueConfirmed.toLocaleString('pt-BR', { minimumFractionDigits: 2 })} conf.
                        </span>
                      ) : (
                        <span className="text-[10px] text-slate-400 block mt-0.5">
                          {shareOfRevenue}% da receita
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Stock and Average Ticket Footer */}
                  <div className="flex items-center justify-between text-[11px] pt-1 text-slate-400 border-t border-slate-800/60">
                    <span>
                      Estoque Atual:{' '}
                      <strong className={typeof prod.currentStock === 'number' && prod.currentStock <= 5 ? 'text-amber-400' : 'text-slate-200'}>
                        {typeof prod.currentStock === 'number' ? `${prod.currentStock} un.` : '—'}
                      </strong>
                    </span>
                    <span className="font-mono text-slate-300">
                      Média: R$ {prod.unitPriceAverage.toFixed(2).replace('.', ',')}/un
                    </span>
                  </div>

                  {/* Button to view orders containing this product and edit them */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedProductForOrders({
                        id: prod.id,
                        name: prod.name,
                        dosage: prod.dosage,
                        category: prod.category,
                        qtySold: prod.qtySold,
                        qtyConfirmed: prod.qtyConfirmed,
                        qtyPending: prod.qtyPending,
                        totalRevenue: prod.totalRevenue,
                        currentStock: prod.currentStock,
                        ordersCount: prod.ordersCount,
                      });
                      setProductOrdersStatusFilter('all');
                      setProductOrdersSearch('');
                    }}
                    className="w-full mt-2 py-1.5 px-3 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm"
                  >
                    <Eye className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Ver Pedidos ({prod.ordersCount}) & Editar</span>
                    <ChevronRight className="w-3.5 h-3.5 text-cyan-400" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Complete Ranked Products List / Table */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-xs text-slate-400 px-1">
            <span>Listagem completa de produtos vendidos ({rankedProducts.length})</span>
            <span>Total de Frascos: <strong className="text-cyan-300 font-mono font-bold">{totalUnitsSold}</strong></span>
          </div>

          {rankedProducts.length === 0 ? (
            <div className="text-center py-12 bg-slate-950 rounded-2xl border border-slate-800 text-slate-500 text-xs">
              Nenhum produto vendido com os filtros selecionados.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[600px] overflow-y-auto pr-1">
              {rankedProducts.map((prod, idx) => {
                const qtyPercent = Math.min(100, Math.round((prod.qtySold / maxProductQty) * 100));
                const shareOfTotalVolume = totalUnitsSold > 0 ? ((prod.qtySold / totalUnitsSold) * 100).toFixed(1) : '0';

                return (
                  <div
                    key={idx}
                    onClick={() => {
                      setSelectedProductForOrders({
                        id: prod.id,
                        name: prod.name,
                        dosage: prod.dosage,
                        category: prod.category,
                        qtySold: prod.qtySold,
                        qtyConfirmed: prod.qtyConfirmed,
                        qtyPending: prod.qtyPending,
                        totalRevenue: prod.totalRevenue,
                        currentStock: prod.currentStock,
                        ordersCount: prod.ordersCount,
                      });
                      setProductOrdersStatusFilter('all');
                      setProductOrdersSearch('');
                    }}
                    className="bg-slate-950 border border-slate-800/80 hover:border-cyan-500/50 hover:bg-slate-900/40 rounded-2xl p-3.5 sm:p-4 transition-all space-y-2.5 shadow-sm cursor-pointer group"
                  >
                    <div className="flex items-start justify-between gap-3">
                      
                      {/* Product details */}
                      <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                        {getRankBadge(idx)}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h5 className="font-extrabold text-white text-xs sm:text-sm tracking-tight break-words group-hover:text-cyan-300 transition-colors">
                              {prod.name}
                            </h5>
                            {prod.dosage && (
                              <span className="px-1.5 py-0.5 bg-slate-900 text-cyan-400 font-mono font-bold text-[10px] rounded border border-slate-800">
                                {prod.dosage}
                              </span>
                            )}
                          </div>
                          
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 mt-1">
                            <span className="text-slate-500">{prod.category}</span>
                            <span>•</span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedProductForOrders({
                                  id: prod.id,
                                  name: prod.name,
                                  dosage: prod.dosage,
                                  category: prod.category,
                                  qtySold: prod.qtySold,
                                  qtyConfirmed: prod.qtyConfirmed,
                                  qtyPending: prod.qtyPending,
                                  totalRevenue: prod.totalRevenue,
                                  currentStock: prod.currentStock,
                                  ordersCount: prod.ordersCount,
                                });
                                setProductOrdersStatusFilter('all');
                                setProductOrdersSearch('');
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-300 font-bold text-[11px] transition-colors cursor-pointer"
                              title="Ver os pedidos que contêm este produto"
                            >
                              <Eye className="w-3 h-3 text-cyan-400" />
                              <span>Presente em <strong className="text-white">{prod.ordersCount}</strong> pedido(s)</span>
                              <span className="text-cyan-400 ml-0.5 font-bold">→ Ver & Editar</span>
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Sold quantity & Revenue + Action Button */}
                      <div className="text-right shrink-0 flex flex-col items-end">
                        <div className="flex items-baseline justify-end gap-1">
                          <span className="text-base sm:text-lg font-black text-cyan-300 font-mono">
                            {prod.qtySold}
                          </span>
                          <span className="text-xs text-slate-400 font-semibold">
                            {prod.qtySold === 1 ? 'frasco' : 'frascos'}
                          </span>
                        </div>
                        <span className="text-xs font-mono font-bold text-emerald-400 block">
                          R$ {prod.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                        </span>
                        
                        {/* Pending / Cancelled vs Confirmed Details */}
                        {(statusFilterMode === 'all_active' || statusFilterMode === 'all_statuses') && (prod.qtyPending > 0 || prod.qtyCancelled > 0) && (
                          <div className="flex items-center gap-1.5 justify-end text-[10px] mt-0.5 font-mono flex-wrap">
                            <span className="text-emerald-400 font-semibold">{prod.qtyConfirmed} conf.</span>
                            {prod.qtyPending > 0 && (
                              <>
                                <span className="text-slate-600">•</span>
                                <span className="text-purple-300 font-semibold">+{prod.qtyPending} pend.</span>
                              </>
                            )}
                            {prod.qtyCancelled > 0 && (
                              <>
                                <span className="text-slate-600">•</span>
                                <span className="text-rose-400 font-semibold">+{prod.qtyCancelled} canc.</span>
                              </>
                            )}
                          </div>
                        )}
                        {statusFilterMode === 'pending' && (
                          <span className="text-[10px] text-amber-400 font-mono font-semibold block mt-0.5">
                            Aguardando baixa
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedProductForOrders({
                              id: prod.id,
                              name: prod.name,
                              dosage: prod.dosage,
                              category: prod.category,
                              qtySold: prod.qtySold,
                              qtyConfirmed: prod.qtyConfirmed,
                              qtyPending: prod.qtyPending,
                              totalRevenue: prod.totalRevenue,
                              currentStock: prod.currentStock,
                              ordersCount: prod.ordersCount,
                            });
                            setProductOrdersStatusFilter('all');
                            setProductOrdersSearch('');
                          }}
                          className="mt-2 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-cyan-950/60 border border-slate-800 hover:border-cyan-500/40 text-slate-300 group-hover:text-cyan-300 text-xs font-bold transition-all cursor-pointer shadow-sm"
                        >
                          <Edit3 className="w-3 h-3 text-cyan-400" />
                          <span>Ver Pedidos</span>
                          <ChevronRight className="w-3 h-3 text-slate-500 group-hover:text-cyan-300" />
                        </button>
                      </div>
                    </div>

                    {/* Visual Sales Volume Bar */}
                    <div className="space-y-1">
                      <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-blue-500 via-cyan-400 to-emerald-400 rounded-full transition-all duration-300"
                          style={{ width: `${qtyPercent}%` }}
                        />
                      </div>
                    </div>

                    {/* Stock & Unit Economics Footer */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[11px] pt-1.5 border-t border-slate-900 text-slate-400">
                      <div className="flex items-center gap-3">
                        <span>
                          Participação no volume total: <strong className="text-cyan-300 font-mono">{shareOfTotalVolume}%</strong>
                        </span>
                        <span>•</span>
                        <span>
                          Estoque disponível:{' '}
                          <strong
                            className={
                              typeof prod.currentStock === 'number' && prod.currentStock <= 5
                                ? 'text-amber-400 font-bold'
                                : 'text-slate-200 font-bold'
                            }
                          >
                            {typeof prod.currentStock === 'number' ? `${prod.currentStock} un.` : '—'}
                          </strong>
                        </span>
                      </div>

                      <span className="font-mono text-slate-300">
                        Preço Médio Praticado: R$ {prod.unitPriceAverage.toFixed(2).replace('.', ',')}/un
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* =========================================================================
          SEÇÃO 2: CRM & PERFIS DE CLIENTES (RELATÓRIOS INDIVIDUAIS & CUPOM 7 DIAS)
         ========================================================================= */}
      <div className="bg-slate-900/95 border border-slate-800 rounded-2xl sm:rounded-3xl p-5 sm:p-7 shadow-xl space-y-6">
        
        {/* Section Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between pb-4 border-b border-slate-800 gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-cyan-600 to-blue-600 text-white flex items-center justify-center font-bold shadow-md">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h4 className="text-base sm:text-lg font-extrabold text-white font-tech">
                  CRM & RELATÓRIOS INDIVIDUAIS DE CLIENTES
                </h4>
                <span className="px-2.5 py-0.5 rounded-full bg-cyan-950 border border-cyan-500/40 text-cyan-300 text-xs font-mono font-bold">
                  {rankedCustomers.length} clientes
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Acompanhamento individual de perfis, valor do cliente (LTV), histórico e status do cupom automático de 12 dias.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setIsCustomerRankingExpanded(!isCustomerRankingExpanded)}
            className="self-start md:self-auto px-3.5 py-1.5 rounded-xl bg-slate-950 border border-slate-800 hover:border-slate-700 text-slate-300 hover:text-white flex items-center gap-1.5 text-xs font-bold transition-all cursor-pointer"
          >
            <span>{isCustomerRankingExpanded ? 'Recolher CRM' : 'Expandir CRM'}</span>
            {isCustomerRankingExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>

        {/* CRM KPI Metrics Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="p-3.5 bg-slate-950/80 rounded-2xl border border-slate-800 space-y-1">
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Total na Base</span>
            <span className="text-lg sm:text-xl font-black font-mono text-white">
              {customerCrmStats.totalClients}
            </span>
            <span className="text-[10px] text-slate-500 block">clientes únicos</span>
          </div>

          <div className="p-3.5 bg-slate-950/80 rounded-2xl border border-slate-800 space-y-1">
            <span className="text-[10px] font-bold text-emerald-400 uppercase tracking-wider block">Recompras (Retenção)</span>
            <span className="text-lg sm:text-xl font-black font-mono text-emerald-400">
              {customerCrmStats.repeatClients} <span className="text-xs font-normal text-slate-400">({customerCrmStats.retentionRate.toFixed(1)}%)</span>
            </span>
            <span className="text-[10px] text-slate-500 block">compraram 2+ vezes</span>
          </div>

          <div className="p-3.5 bg-emerald-950/30 rounded-2xl border border-emerald-500/30 space-y-1">
            <span className="text-[10px] font-bold text-emerald-300 uppercase tracking-wider block">Cupons 12D Ativos</span>
            <span className="text-lg sm:text-xl font-black font-mono text-emerald-300">
              {customerCrmStats.active7DayBenefit}
            </span>
            <span className="text-[10px] text-emerald-400/80 block">na janela de frete grátis</span>
          </div>

          <div className="p-3.5 bg-cyan-950/30 rounded-2xl border border-cyan-500/30 space-y-1">
            <span className="text-[10px] font-bold text-cyan-300 uppercase tracking-wider block">Conversão 12 Dias</span>
            <span className="text-lg sm:text-xl font-black font-mono text-cyan-300">
              {customerCrmStats.conversion7DayRate.toFixed(1)}%
            </span>
            <span className="text-[10px] text-cyan-400/80 block">recompraram no prazo</span>
          </div>

          <div className="p-3.5 bg-slate-950/80 rounded-2xl border border-slate-800 space-y-1 col-span-2 lg:col-span-1">
            <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider block">LTV Médio / Cliente</span>
            <span className="text-lg sm:text-xl font-black font-mono text-amber-300">
              R$ {customerCrmStats.avgLtv.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
            <span className="text-[10px] text-slate-500 block">ticket acumulado médio</span>
          </div>
        </div>

        {/* Expanded CRM Workspace */}
        {isCustomerRankingExpanded && (
          <div className="space-y-4 animate-in fade-in duration-200">
            
            {/* Filter and Search Controls */}
            <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
              {/* Filter Segment Tabs */}
              <div className="flex items-center gap-1.5 p-1 bg-slate-950 rounded-xl border border-slate-800 text-xs overflow-x-auto">
                {[
                  { id: 'all', label: `Todos (${customerCrmStats.totalClients})` },
                  { id: 'active_benefit', label: `🎁 Cupom 12D Ativo (${customerCrmStats.active7DayBenefit})` },
                  { id: 'converted', label: `🚀 Recomprou no Prazo (${customerCrmStats.converted7Day})` },
                  { id: 'repeat', label: `🔄 Recorrentes (${customerCrmStats.repeatClients})` },
                  { id: 'first_time', label: `👤 1º Pedido (${customerCrmStats.totalClients - customerCrmStats.repeatClients})` },
                ].map((seg) => (
                  <button
                    key={seg.id}
                    type="button"
                    onClick={() => setCustomerFilterSegment(seg.id as any)}
                    className={`px-3 py-1.5 rounded-lg font-bold transition-all whitespace-nowrap cursor-pointer ${
                      customerFilterSegment === seg.id
                        ? 'bg-cyan-500 text-slate-950 shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {seg.label}
                  </button>
                ))}
              </div>

              {/* Search customer input */}
              <div className="relative flex-1 md:max-w-xs">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Buscar por nome, telefone, email ou cidade..."
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-8 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-500 min-h-[38px]"
                />
                {customerSearch && (
                  <button
                    type="button"
                    onClick={() => setCustomerSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-0.5"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Customers List Table / Grid */}
            {rankedCustomers.length === 0 ? (
              <div className="text-center py-10 bg-slate-950/60 rounded-2xl border border-slate-800/80 text-slate-500 text-xs space-y-1.5">
                <Users className="w-8 h-8 mx-auto text-slate-600" />
                <p className="font-bold">Nenhum perfil de cliente encontrado com os filtros selecionados.</p>
                {customerFilterSegment !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setCustomerFilterSegment('all')}
                    className="text-cyan-400 hover:underline text-xs font-bold"
                  >
                    Ver todos os clientes
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3 max-h-[600px] overflow-y-auto pr-1">
                {rankedCustomers.map((cust, idx) => {
                  const waLink = formatWhatsAppLink(cust.phone, cust.name);
                  const is7DActive = cust.sevenDayBenefit?.status === 'active';
                  const is7DConverted = cust.sevenDayBenefit?.status === 'converted';
                  const is7DExpired = cust.sevenDayBenefit?.status === 'expired';

                  return (
                    <div
                      key={cust.id || idx}
                      className="bg-slate-950 border border-slate-800/90 hover:border-cyan-500/50 rounded-2xl p-4 transition-all shadow-sm group space-y-3"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        {/* Customer Identification */}
                        <div className="flex items-start gap-3.5 min-w-0 flex-1">
                          {getRankBadge(idx)}
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h5 className="font-extrabold text-white text-sm sm:text-base tracking-tight truncate group-hover:text-cyan-300 transition-colors">
                                {cust.name}
                              </h5>

                              {/* 12-Day Coupon Status Chip */}
                              {is7DActive && (
                                <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[10px] font-extrabold flex items-center gap-1 animate-pulse">
                                  <span>🎁</span>
                                  <span>Cupom 12D Ativo ({cust.sevenDayBenefit?.daysRemaining}d restantes)</span>
                                </span>
                              )}
                              {is7DConverted && (
                                <span className="px-2.5 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 text-[10px] font-bold flex items-center gap-1">
                                  <span>🚀</span>
                                  <span>Recomprou no Prazo</span>
                                </span>
                              )}
                              {is7DExpired && (
                                <span className="px-2 py-0.5 rounded-full bg-slate-900 border border-slate-800 text-slate-400 text-[10px] font-semibold">
                                  Cupom 12D Expirado
                                </span>
                              )}
                              {cust.ordersCount > 1 && (
                                <span className="px-2 py-0.5 rounded-full bg-purple-500/20 border border-purple-500/40 text-purple-300 text-[10px] font-bold">
                                  {cust.ordersCount} Recompras
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400 mt-1.5">
                              {cust.email && (
                                <span className="flex items-center gap-1 text-slate-400">
                                  <Mail className="w-3.5 h-3.5 text-slate-500" />
                                  <span className="truncate">{cust.email}</span>
                                </span>
                              )}
                              {cust.phone && (
                                <span className="flex items-center gap-1 text-slate-400">
                                  <Phone className="w-3.5 h-3.5 text-slate-500" />
                                  <span>{cust.phone}</span>
                                </span>
                              )}
                              {cust.city && (
                                <span className="text-slate-500">
                                  📍 {cust.city}/{cust.state || ''}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Customer Financial Stats & Actions */}
                        <div className="flex flex-wrap items-center justify-between lg:justify-end gap-4 shrink-0 border-t lg:border-t-0 border-slate-900 pt-3 lg:pt-0">
                          <div className="text-left lg:text-right">
                            <span className="text-[10px] uppercase font-bold text-slate-400 block">Total Gasto (LTV):</span>
                            <span className="font-mono font-black text-emerald-400 text-base sm:text-lg block">
                              R$ {cust.totalSpent.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                            </span>
                            <span className="text-[10px] text-slate-500 block">
                              Ticket Médio: R$ {cust.averageTicket.toFixed(2).replace('.', ',')}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            {/* Open Detailed Customer Profile Modal */}
                            <button
                              type="button"
                              onClick={() => setSelectedCustomerProfile(cust)}
                              className="px-3 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-300 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm"
                              title="Ver perfil completo e histórico de compras"
                            >
                              <User className="w-3.5 h-3.5 text-cyan-400" />
                              <span>Ver Perfil ({cust.ordersCount})</span>
                            </button>

                            {/* WhatsApp Direct Contact */}
                            {waLink && (
                              <a
                                href={waLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 transition-colors flex items-center justify-center cursor-pointer"
                                title="Abrir conversa no WhatsApp"
                              >
                                <MessageSquare className="w-4 h-4" />
                              </a>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* =========================================================================
          MODAL: PERFIL COMPLETO DO CLIENTE & HISTÓRICO DE COMPRAS (CRM DRILLDOWN)
         ========================================================================= */}
      {selectedCustomerProfile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-sm animate-in fade-in duration-200 overflow-y-auto">
          <div
            className="relative w-full max-w-4xl bg-slate-900 border border-slate-700 rounded-2xl sm:rounded-3xl p-5 sm:p-7 text-white shadow-2xl my-6 flex flex-col max-h-[92vh]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-start justify-between pb-4 border-b border-slate-800 shrink-0 gap-3">
              <div className="flex items-center gap-3.5 min-w-0 flex-1">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-cyan-600 to-blue-600 text-white flex items-center justify-center font-bold text-xl shadow-md font-tech shrink-0">
                  {selectedCustomerProfile.name?.charAt(0) || 'C'}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-lg sm:text-xl font-extrabold text-white tracking-tight truncate">
                      {selectedCustomerProfile.name}
                    </h3>
                    {selectedCustomerProfile.sevenDayBenefit?.status === 'active' && (
                      <span className="px-3 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-black animate-pulse">
                        🎁 Cupom 12D Ativo ({selectedCustomerProfile.sevenDayBenefit?.daysRemaining}d restantes)
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-1 flex flex-wrap items-center gap-2">
                    <span>{selectedCustomerProfile.email || 'Sem e-mail'}</span>
                    <span>•</span>
                    <span>{selectedCustomerProfile.phone || 'Sem telefone'}</span>
                    {selectedCustomerProfile.cpf && (
                      <>
                        <span>•</span>
                        <span>CPF: {selectedCustomerProfile.cpf}</span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedCustomerProfile(null)}
                className="p-2 text-slate-400 hover:text-white rounded-full flex items-center justify-center cursor-pointer hover:bg-slate-800 transition-colors shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Financial & Loyalty Overview Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-4 border-b border-slate-800 shrink-0">
              <div className="p-3 bg-slate-950/80 rounded-xl border border-slate-800">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">Total Investido (LTV)</span>
                <span className="text-base sm:text-lg font-black font-mono text-emerald-400">
                  R$ {selectedCustomerProfile.totalSpent.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </span>
                <span className="text-[10px] text-slate-500 block">em compras na loja</span>
              </div>

              <div className="p-3 bg-slate-950/80 rounded-xl border border-slate-800">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">Total de Pedidos</span>
                <span className="text-base sm:text-lg font-black font-mono text-white">
                  {selectedCustomerProfile.ordersCount}
                </span>
                <span className="text-[10px] text-slate-500 block">pedidos registrados</span>
              </div>

              <div className="p-3 bg-slate-950/80 rounded-xl border border-slate-800">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">Ticket Médio</span>
                <span className="text-base sm:text-lg font-black font-mono text-cyan-300">
                  R$ {selectedCustomerProfile.averageTicket.toFixed(2).replace('.', ',')}
                </span>
                <span className="text-[10px] text-slate-500 block">média por pedido</span>
              </div>

              <div className="p-3 bg-slate-950/80 rounded-xl border border-slate-800">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">Economia em Descontos</span>
                <span className="text-base sm:text-lg font-black font-mono text-purple-300">
                  R$ {selectedCustomerProfile.totalDiscount.toFixed(2).replace('.', ',')}
                </span>
                <span className="text-[10px] text-slate-500 block">descontos recebidos</span>
              </div>
            </div>

            {/* Orders Timeline List */}
            <div className="flex-1 overflow-y-auto py-4 space-y-3 pr-1">
              <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                Histórico Cronológico de Pedidos ({selectedCustomerProfile.orders.length})
              </h4>

              {selectedCustomerProfile.orders.map((order: Order) => {
                const badge = getOrderStatusBadge(order.status);
                const BadgeIcon = badge.icon;
                const orderDateStr = order.createdAt ? new Date(order.createdAt).toLocaleString('pt-BR') : 'Data não informada';

                return (
                  <div
                    key={order.id}
                    className="bg-slate-950 border border-slate-800 hover:border-slate-700 rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-900">
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono font-extrabold text-white text-sm">
                          {order.orderNumber || order.id}
                        </span>
                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border flex items-center gap-1 ${badge.bg}`}>
                          <BadgeIcon className="w-3 h-3" />
                          <span>{badge.label}</span>
                        </span>
                        <span className="text-xs text-slate-500">
                          {orderDateStr}
                        </span>
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="font-mono font-black text-emerald-400 text-sm">
                          R$ {Number(order.total || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCustomerProfile(null);
                            handleOpenOrderInEdit(order.id);
                          }}
                          className="px-3 py-1 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center gap-1 cursor-pointer transition-colors"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>Editar</span>
                        </button>
                      </div>
                    </div>

                    {/* Items in this order */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {order.items?.map((it, itemIdx) => (
                        <div key={itemIdx} className="p-2 bg-slate-900/70 rounded-xl border border-slate-800/80 flex items-center justify-between">
                          <span className="font-bold text-slate-200 truncate">
                            {it.quantity}x {it.product?.name || (it as any).name || 'Produto'} {it.product?.dosage || ''}
                          </span>
                          <span className="font-mono text-cyan-300 font-semibold shrink-0 ml-2">
                            R$ {(((it.product?.price || (it as any).price || 0)) * (it.quantity || 1)).toFixed(2).replace('.', ',')}
                          </span>
                        </div>
                      ))}
                    </div>

                    {/* Order Footer info */}
                    <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-500 pt-1">
                      <span>Pagamento: <strong>{order.paymentMethod || 'PIX'}</strong></span>
                      <span>Frete: R$ {(order.shipping || 0).toFixed(2).replace('.', ',')}</span>
                      {order.discount ? <span>Desconto: -R$ {order.discount.toFixed(2).replace('.', ',')}</span> : null}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Modal Actions Footer */}
            <div className="pt-3 border-t border-slate-800 flex items-center justify-between shrink-0">
              <span className="text-xs text-slate-500">
                Perfil de cliente integrado e sincronizado em tempo real.
              </span>
              <button
                type="button"
                onClick={() => setSelectedCustomerProfile(null)}
                className="px-5 py-2 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold rounded-xl transition-colors cursor-pointer"
              >
                Fechar Perfil
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: PEDIDOS QUE CONTÊM O PRODUTO SELECIONADO (DRILL-DOWN & EDIÇÃO)
         ========================================================================= */}
      {selectedProductForOrders && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-sm animate-in fade-in duration-200 overflow-y-auto">
          <div
            className="relative w-full max-w-3xl bg-slate-900 border border-slate-700 rounded-2xl sm:rounded-3xl p-4 sm:p-6 text-white shadow-2xl my-6 flex flex-col max-h-[92vh]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-start justify-between pb-3.5 border-b border-slate-800 shrink-0 gap-3">
              <div className="flex items-start gap-3 min-w-0 flex-1">
                <div className="p-2.5 bg-cyan-500/20 text-cyan-400 rounded-2xl border border-cyan-500/30 shrink-0 mt-0.5">
                  <Package className="w-5 h-5 sm:w-6 sm:h-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base sm:text-lg font-black text-white tracking-tight truncate">
                      {selectedProductForOrders.name}
                    </h3>
                    {selectedProductForOrders.dosage && (
                      <span className="px-2 py-0.5 bg-cyan-500/20 text-cyan-300 font-mono font-bold text-xs rounded-md border border-cyan-500/30">
                        {selectedProductForOrders.dosage}
                      </span>
                    )}
                    {selectedProductForOrders.category && (
                      <span className="px-2 py-0.5 bg-slate-800 text-slate-400 text-[11px] rounded-md border border-slate-700">
                        {selectedProductForOrders.category}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] sm:text-xs text-slate-400 mt-1">
                    Listando todos os pedidos do período que contêm este produto. Clique em qualquer pedido para editar diretamente.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedProductForOrders(null)}
                className="p-2 text-slate-400 hover:text-white rounded-full min-h-[40px] min-w-[40px] flex items-center justify-center cursor-pointer hover:bg-slate-800 transition-colors shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Product Performance Summary Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 py-3 border-b border-slate-800 shrink-0">
              <div className="p-2.5 bg-slate-950/80 rounded-xl border border-slate-800/80">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">Total no Período</span>
                <span className="text-base sm:text-lg font-black font-mono text-cyan-300">
                  {productOrdersDetails.totalUnits} un.
                </span>
                <span className="text-[10px] text-slate-500 block">frascos vendidos</span>
              </div>

              <div className="p-2.5 bg-slate-950/80 rounded-xl border border-slate-800/80">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">Faturamento Item</span>
                <span className="text-base sm:text-lg font-black font-mono text-emerald-400">
                  R$ {productOrdersDetails.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </span>
                <span className="text-[10px] text-slate-500 block">receita gerada</span>
              </div>

              <div className="p-2.5 bg-slate-950/80 rounded-xl border border-slate-800/80">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">Total de Pedidos</span>
                <span className="text-base sm:text-lg font-black font-mono text-white">
                  {productOrdersDetails.allOrders.length}
                </span>
                <span className="text-[10px] text-slate-400 block">
                  <span className="text-emerald-400 font-bold">{productOrdersDetails.confirmedCount} conf.</span>
                  {' • '}
                  <span className="text-amber-400 font-bold">{productOrdersDetails.pendingCount} pend.</span>
                  {productOrdersDetails.cancelledCount > 0 && (
                    <>
                      {' • '}
                      <span className="text-rose-400 font-bold">{productOrdersDetails.cancelledCount} canc.</span>
                    </>
                  )}
                </span>
              </div>

              <div className="p-2.5 bg-slate-950/80 rounded-xl border border-slate-800/80">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">Estoque em Tempo Real</span>
                <span
                  className={`text-base sm:text-lg font-black font-mono ${
                    typeof selectedProductForOrders.currentStock === 'number' && selectedProductForOrders.currentStock <= 5
                      ? 'text-amber-400'
                      : 'text-slate-200'
                  }`}
                >
                  {typeof selectedProductForOrders.currentStock === 'number'
                    ? `${selectedProductForOrders.currentStock} un.`
                    : '—'}
                </span>
                <span className="text-[10px] text-slate-500 block">no estoque da loja</span>
              </div>
            </div>

            {/* Filter and Search Bar inside Modal */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 py-3 border-b border-slate-800 shrink-0">
              {/* Status Tabs */}
              <div className="flex items-center gap-1.5 p-1 bg-slate-950 rounded-xl border border-slate-800 text-xs overflow-x-auto">
                <button
                  type="button"
                  onClick={() => setProductOrdersStatusFilter('all')}
                  className={`px-3 py-1.5 rounded-lg font-bold transition-all whitespace-nowrap cursor-pointer ${
                    productOrdersStatusFilter === 'all'
                      ? 'bg-cyan-500 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Todos ({productOrdersDetails.allOrders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setProductOrdersStatusFilter('pending')}
                  className={`px-3 py-1.5 rounded-lg font-bold transition-all whitespace-nowrap flex items-center gap-1 cursor-pointer ${
                    productOrdersStatusFilter === 'pending'
                      ? 'bg-amber-500 text-slate-950 shadow-sm'
                      : 'text-amber-400/90 hover:text-amber-300'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>Pendentes ({productOrdersDetails.pendingCount})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setProductOrdersStatusFilter('confirmed')}
                  className={`px-3 py-1.5 rounded-lg font-bold transition-all whitespace-nowrap flex items-center gap-1 cursor-pointer ${
                    productOrdersStatusFilter === 'confirmed'
                      ? 'bg-emerald-500 text-slate-950 shadow-sm'
                      : 'text-emerald-400/90 hover:text-emerald-300'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Confirmados ({productOrdersDetails.confirmedCount})</span>
                </button>
                {productOrdersDetails.cancelledCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setProductOrdersStatusFilter('cancelled')}
                    className={`px-3 py-1.5 rounded-lg font-bold transition-all whitespace-nowrap flex items-center gap-1 cursor-pointer ${
                      productOrdersStatusFilter === 'cancelled'
                        ? 'bg-rose-500 text-white shadow-sm'
                        : 'text-rose-400/90 hover:text-rose-300'
                    }`}
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>Cancelados ({productOrdersDetails.cancelledCount})</span>
                  </button>
                )}
              </div>

              {/* Search input */}
              <div className="relative flex-1 sm:max-w-xs">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={productOrdersSearch}
                  onChange={(e) => setProductOrdersSearch(e.target.value)}
                  placeholder="Buscar cliente, nº ou tel..."
                  className="w-full pl-9 pr-8 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500 min-h-[38px]"
                />
                {productOrdersSearch && (
                  <button
                    type="button"
                    onClick={() => setProductOrdersSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-0.5"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Modal Scrollable Orders List */}
            <div className="flex-1 overflow-y-auto py-3 space-y-3 pr-1 min-h-[220px]">
              {filteredProductOrders.length === 0 ? (
                <div className="text-center py-12 bg-slate-950/60 rounded-2xl border border-slate-800/80 text-slate-400 space-y-2">
                  <Package className="w-8 h-8 text-slate-600 mx-auto" />
                  <p className="text-xs font-semibold">Nenhum pedido encontrado para os filtros selecionados.</p>
                  {(productOrdersStatusFilter !== 'all' || productOrdersSearch) && (
                    <button
                      type="button"
                      onClick={() => {
                        setProductOrdersStatusFilter('all');
                        setProductOrdersSearch('');
                      }}
                      className="text-xs text-cyan-400 hover:underline font-bold"
                    >
                      Limpar filtros de busca
                    </button>
                  )}
                </div>
              ) : (
                filteredProductOrders.map(({ order, itemQty, itemPrice, itemSubtotal, otherItemsCount }) => {
                  const badge = getOrderStatusBadge(order.status);
                  const BadgeIcon = badge.icon;
                  const orderDateStr = order.createdAt ? new Date(order.createdAt).toLocaleString('pt-BR') : 'Data não informada';

                  return (
                    <div
                      key={order.id}
                      className="bg-slate-950 border border-slate-800 hover:border-cyan-500/50 rounded-2xl p-3.5 sm:p-4 transition-all space-y-3 shadow-md group"
                    >
                      {/* Top Header of Order Card */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-900 pb-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-extrabold text-white text-xs sm:text-sm">
                            #{order.orderNumber || order.id.slice(-6).toUpperCase()}
                          </span>
                          <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold border flex items-center gap-1 ${badge.bg}`}>
                            <BadgeIcon className="w-3 h-3" />
                            <span>{badge.label}</span>
                          </span>
                          <span className="text-[11px] text-slate-500 flex items-center gap-1">
                            <Calendar className="w-3 h-3 text-slate-600" />
                            {orderDateStr}
                          </span>
                        </div>

                        {/* Primary Action Button: Open in Edit mode */}
                        <button
                          type="button"
                          onClick={() => handleOpenOrderInEdit(order.id)}
                          className="px-3 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-md shadow-cyan-500/20 transition-all cursor-pointer"
                          title="Abrir este pedido diretamente na tela de edição"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Editar Pedido</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {/* Main Grid: Customer info + Product highlight */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        {/* Customer Info Box */}
                        <div className="p-3 bg-slate-900/80 rounded-xl border border-slate-800/80 space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] uppercase font-bold text-slate-400 flex items-center gap-1">
                              <User className="w-3 h-3 text-slate-500" />
                              Cliente
                            </span>
                            {order.customer?.phone && (
                              <a
                                href={getCustomerWhatsappUrl(order)}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-[10px] font-bold transition-colors"
                                title="Conversar no WhatsApp"
                              >
                                <MessageSquare className="w-3 h-3" />
                                <span>WhatsApp</span>
                              </a>
                            )}
                          </div>
                          <h6 className="font-extrabold text-white text-xs sm:text-sm truncate">
                            {order.customer?.name || 'Cliente Sem Nome'}
                          </h6>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                            <span>{order.customer?.phone || 'Sem telefone'}</span>
                            {order.customer?.city && (
                              <>
                                <span>•</span>
                                <span>{order.customer.city}/{order.customer.state || ''}</span>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Product in this order Highlight */}
                        <div className="p-3 bg-cyan-950/20 rounded-xl border border-cyan-500/30 space-y-1.5">
                          <span className="text-[10px] uppercase font-bold text-cyan-400 block">
                            Item neste pedido:
                          </span>
                          <div className="flex items-baseline justify-between">
                            <span className="font-extrabold text-white text-sm">
                              {itemQty}x {selectedProductForOrders.name} {selectedProductForOrders.dosage || ''}
                            </span>
                            <span className="font-mono font-bold text-cyan-300 text-sm">
                              R$ {itemSubtotal.toFixed(2).replace('.', ',')}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-slate-400 pt-0.5">
                            <span>Preço un.: R$ {itemPrice.toFixed(2).replace('.', ',')}</span>
                            {otherItemsCount > 0 && (
                              <span className="text-slate-400 font-medium">
                                + {otherItemsCount} outro{otherItemsCount > 1 ? 's' : ''} produto{otherItemsCount > 1 ? 's' : ''}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Order Footer summary & secondary actions */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-900 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="text-slate-400">Total do Pedido:</span>
                          <span className="font-mono font-black text-emerald-400 text-sm">
                            R$ {Number(order.total || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                          </span>
                          <span className="text-slate-500 text-[11px]">
                            ({order.paymentMethod || 'PIX'})
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          {order.status === 'Pendente' && (
                            <button
                              type="button"
                              onClick={() => handleQuickMarkPaid(order.id, order.orderNumber || order.id)}
                              className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
                              title="Marcar como Pago sem precisar abrir o editor"
                            >
                              <CheckCircle className="w-3.5 h-3.5" />
                              <span>Marcar como Pago</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handleOpenOrderInEdit(order.id)}
                            className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3 text-cyan-400" />
                            <span>Abrir e Editar</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Modal Actions Footer */}
            <div className="flex items-center justify-between pt-3 border-t border-slate-800 shrink-0">
              <span className="text-[11px] text-slate-500">
                Mostrando {filteredProductOrders.length} de {productOrdersDetails.allOrders.length} pedidos
              </span>
              <button
                type="button"
                onClick={() => setSelectedProductForOrders(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs cursor-pointer transition-colors"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: ENVIAR RESUMO DE VENDAS PARA O WHATSAPP (RANKING CLIENTES OPCIONAL)
         ========================================================================= */}
      {isWhatsAppModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-sm animate-in fade-in duration-200 overflow-y-auto">
          <div
            className="relative w-full max-w-xl bg-slate-900 border border-slate-700 rounded-2xl sm:rounded-3xl p-5 sm:p-7 text-white shadow-2xl my-6 flex flex-col max-h-[92vh]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-3.5 border-b border-slate-800 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2.5 bg-emerald-500/20 text-emerald-400 rounded-xl border border-emerald-500/30 shrink-0">
                  <MessageSquare className="w-5 h-5 fill-current" />
                </div>
                <div>
                  <h3 className="text-base sm:text-lg font-black text-white tracking-tight">
                    Enviar Relatório de Vendas via WhatsApp
                  </h3>
                  <p className="text-[11px] sm:text-xs text-slate-400">
                    Relatório detalhado com todos os produtos vendidos no período e faturamento.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsWhatsAppModalOpen(false)}
                className="p-2 text-slate-400 hover:text-white rounded-full min-h-[40px] min-w-[40px] flex items-center justify-center cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="space-y-4 overflow-y-auto py-3.5 pr-1 flex-1 text-xs">
              
              {/* WhatsApp Destination Phone */}
              <div className="p-3.5 bg-slate-950 rounded-2xl border border-slate-800 space-y-2">
                <label className="block text-slate-200 font-bold flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-emerald-400" />
                    Número do WhatsApp de Destino:
                  </span>
                  <span className="text-[10px] text-slate-500 font-normal">com DDD (ex: 11987654321)</span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    value={whatsAppPhone}
                    onChange={(e) => setWhatsAppPhone(e.target.value)}
                    placeholder="Digite o número de WhatsApp..."
                    className="w-full px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono text-sm placeholder-slate-500 focus:outline-none focus:border-emerald-500 min-h-[44px]"
                  />
                  {whatsAppPhone && (
                    <button
                      type="button"
                      onClick={() => setWhatsAppPhone('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-1"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Options Box: Period, Status, Format, Orders List, Products Limit */}
              <div className="p-3.5 bg-slate-950 rounded-2xl border border-slate-800 space-y-3">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
                  Opções de Formatação do Relatório:
                </span>

                {/* Period Selector in WhatsApp Modal */}
                <div className="space-y-1.5 p-2 rounded-xl bg-slate-900/80 border border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-200 text-xs block">
                      Período de Vendas:
                    </span>
                    <span className="text-[10px] text-cyan-400 font-mono">
                      {activeOrders.length} pedidos ativos no período
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                    {[
                      { id: 'caixa_aberto', label: 'Caixa Aberto (Ativo)' },
                      { id: 'today', label: 'Hoje' },
                      { id: 'week', label: '7 Dias' },
                      { id: 'month', label: 'Mês Atual' },
                      { id: 'all', label: `Geral (Todos)` },
                    ].map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setTimeFilter(p.id as any)}
                        className={`p-2 rounded-lg text-xs font-bold transition-all cursor-pointer text-center flex items-center justify-center gap-1 ${
                          timeFilter === p.id
                            ? 'bg-emerald-500 text-slate-950 font-black shadow-md'
                            : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                        }`}
                      >
                        {p.id === 'caixa_aberto' && <span className="w-1.5 h-1.5 rounded-full bg-emerald-950 animate-pulse"></span>}
                        <span>{p.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Order Status Filter in WhatsApp Report */}
                <div className="space-y-1.5 p-2 rounded-xl bg-slate-900/80 border border-slate-800">
                  <span className="font-bold text-slate-200 text-xs block">
                    Tipo de Pedidos Computados:
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setStatusFilterMode('all_statuses')}
                      className={`p-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                        statusFilterMode === 'all_statuses'
                          ? 'bg-gradient-to-r from-emerald-500 to-cyan-400 text-slate-950 shadow-md font-black'
                          : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                      }`}
                    >
                      <Package className="w-3.5 h-3.5" />
                      <span>Todos Status ({periodOrdersStats.allStatusesCount})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setStatusFilterMode('all_active')}
                      className={`p-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                        statusFilterMode === 'all_active'
                          ? 'bg-purple-500 text-white shadow-md font-black'
                          : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                      }`}
                    >
                      <Layers className="w-3.5 h-3.5" />
                      <span>Com Pendentes ({periodOrdersStats.totalActiveCount})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setStatusFilterMode('confirmed_paid')}
                      className={`p-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                        statusFilterMode === 'confirmed_paid'
                          ? 'bg-cyan-500 text-slate-950 shadow-md font-black'
                          : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                      }`}
                    >
                      <CheckCircle className="w-3.5 h-3.5" />
                      <span>Sem Pendentes ({periodOrdersStats.confirmedCount})</span>
                    </button>
                  </div>
                </div>

                {/* Anti-Cut Message Format Selector */}
                <div className="space-y-1.5 p-2 rounded-xl bg-slate-900/80 border border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-200 text-xs block">
                      Formato da Mensagem (Anti-Corte WhatsApp):
                    </span>
                    <span className="text-[10px] text-emerald-400 font-mono">
                      {whatsAppFormatMode === 'compact' ? '✓ Modo Compacto (Cabe Tudo)' : 'Modo Detalhado'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setWhatsAppFormatMode('compact')}
                      className={`p-2 rounded-lg text-xs font-bold transition-all cursor-pointer text-center ${
                        whatsAppFormatMode === 'compact'
                          ? 'bg-emerald-500 text-slate-950 font-black shadow-md'
                          : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                      }`}
                    >
                      ⚡ Compacto (Anti-Corte)
                    </button>
                    <button
                      type="button"
                      onClick={() => setWhatsAppFormatMode('detailed')}
                      className={`p-2 rounded-lg text-xs font-bold transition-all cursor-pointer text-center ${
                        whatsAppFormatMode === 'detailed'
                          ? 'bg-emerald-500 text-slate-950 font-black shadow-md'
                          : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                      }`}
                    >
                      Detalhado (2 Linhas/Item)
                    </button>
                  </div>
                </div>

                {/* Products in WhatsApp Selector */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
                  <div>
                    <span className="text-slate-200 font-bold text-xs block">Lista de Produtos Vendidos:</span>
                    <span className="text-[10px] text-slate-400">
                      {whatsAppTopProductsLimit === 0
                        ? `Mostrando todos os ${allPeriodRankedProducts.length} produtos vendidos`
                        : `Mostrando os Top ${Math.min(whatsAppTopProductsLimit, allPeriodRankedProducts.length)} de ${allPeriodRankedProducts.length} produtos`}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      { id: 0, label: `Todos (${allPeriodRankedProducts.length})` },
                      { id: 10, label: 'Top 10' },
                      { id: 5, label: 'Top 5' },
                      { id: 3, label: 'Top 3' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setWhatsAppTopProductsLimit(opt.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                          whatsAppTopProductsLimit === opt.id
                            ? 'bg-cyan-500 text-slate-950 shadow-sm font-black ring-1 ring-cyan-400'
                            : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Checkbox: Complete Orders List */}
                <label className="flex items-center gap-2.5 cursor-pointer select-none p-2 rounded-xl bg-slate-900/80 border border-slate-800 hover:border-slate-700 transition-colors">
                  <input
                    type="checkbox"
                    checked={includeOrdersListInWhatsApp}
                    onChange={(e) => setIncludeOrdersListInWhatsApp(e.target.checked)}
                    className="w-4 h-4 rounded text-emerald-500 bg-slate-950 border-slate-700 focus:ring-0 cursor-pointer"
                  />
                  <div className="min-w-0 flex-1">
                    <span className="font-bold text-slate-200 text-xs block">
                      Incluir Relação Completa de Pedidos ({filteredOrders.length} pedidos)
                    </span>
                    <span className="text-[10px] text-slate-400 block">
                      {includeOrdersListInWhatsApp ? 'Ativado: Cada pedido com nº, cliente, valor e status será listado.' : 'Desativado: Exibe apenas o resumo financeiro e os produtos.'}
                    </span>
                  </div>
                </label>

                {/* Optional Customer Ranking Checkbox */}
                <label className="flex items-center gap-2.5 cursor-pointer select-none p-2 rounded-xl bg-slate-900/80 border border-slate-800 hover:border-slate-700 transition-colors">
                  <input
                    type="checkbox"
                    checked={includeCustomerRankingInWhatsApp}
                    onChange={(e) => setIncludeCustomerRankingInWhatsApp(e.target.checked)}
                    className="w-4 h-4 rounded text-emerald-500 bg-slate-950 border-slate-700 focus:ring-0 cursor-pointer"
                  />
                  <div className="min-w-0 flex-1">
                    <span className="font-bold text-slate-200 text-xs block">
                      Incluir Ranking de Maiores Compradores (Clientes)
                    </span>
                    <span className="text-[10px] text-slate-400 block">
                      {includeCustomerRankingInWhatsApp ? 'Ativado: O Top 5 clientes será incluído.' : 'Desativado: Focará nos produtos e métricas gerais.'}
                    </span>
                  </div>
                </label>
              </div>

              {/* Preview Box */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-slate-300 font-bold">
                  <span className="flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                    Prévia do Texto Formatado
                  </span>
                  <button
                    type="button"
                    onClick={handleCopySummary}
                    className="text-[11px] px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 font-bold flex items-center gap-1 transition-all cursor-pointer"
                  >
                    {copiedSummary ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span className="text-emerald-400 font-bold">Copiado!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copiar Texto</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="p-3.5 bg-slate-950 rounded-xl border border-slate-800 font-mono text-[11px] leading-relaxed text-slate-300 max-h-48 overflow-y-auto whitespace-pre-wrap select-all">
                  {generateSalesSummaryText()}
                </div>

                {generateSalesSummaryText().length > 1500 && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
                    <div className="space-y-1">
                      <strong className="block text-amber-200">Garantia Anti-Corte do WhatsApp:</strong>
                      <p className="text-[11px] leading-relaxed text-amber-300/90">
                        O relatório completo possui <strong>{generateSalesSummaryText().length} caracteres</strong>. Os navegadores ou o WhatsApp Web podem limitar mensagens enviadas via link direto. Por segurança, ao clicar em <strong>Enviar no WhatsApp</strong> (ou <strong>Copiar Relatório</strong>), o texto 100% completo é <strong>copiado automaticamente para sua Área de Transferência</strong>. Se o texto abrir encurtado, basta dar <strong>Colar (Ctrl+V)</strong> na conversa!
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Modal Actions Footer */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pt-3 border-t border-slate-800 shrink-0">
              <div className="flex items-center gap-1.5 order-2 sm:order-1">
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="flex-1 sm:flex-initial px-3 py-2 rounded-xl bg-emerald-950/60 hover:bg-emerald-900/80 text-emerald-300 border border-emerald-500/40 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer min-h-[40px]"
                  title="Exportar dados completos deste relatório em planilha Excel (.xlsx)"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Baixar Excel</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportTxt}
                  className="flex-1 sm:flex-initial px-3 py-2 rounded-xl bg-cyan-950/60 hover:bg-cyan-900/80 text-cyan-300 border border-cyan-500/40 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer min-h-[40px]"
                  title="Exportar dados completos deste relatório em arquivo de texto (.txt)"
                >
                  <FileText className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Baixar TXT</span>
                </button>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-2 order-1 sm:order-2">
                <button
                  type="button"
                  onClick={() => setIsWhatsAppModalOpen(false)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer text-xs font-bold min-h-[40px]"
                >
                  Fechar
                </button>
                <button
                  type="button"
                  onClick={handleCopySummary}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white transition-colors cursor-pointer text-xs font-bold flex items-center justify-center gap-1.5 min-h-[40px]"
                >
                  {copiedSummary ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-400" />
                      <span className="text-emerald-400 font-extrabold">Copiado com Sucesso!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>Copiar Relatório</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleSendSummaryToWhatsApp}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-500 hover:from-emerald-500 hover:to-teal-400 text-slate-950 font-black text-xs shadow-lg shadow-emerald-500/25 transition-all cursor-pointer flex items-center justify-center gap-2 min-h-[40px]"
                >
                  <Send className="w-4 h-4" />
                  <span>Enviar no WhatsApp</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Modal de Impressão (A4, 80mm, 50mm) */}
      {isPrintModalOpen && (
        <ReportPrintModal
          title="Relatório de Vendas"
          subtitle={`Período: ${activePeriodLabel} • Filtro: ${activeStatusLabel}`}
          onClose={() => setIsPrintModalOpen(false)}
          generateHtml={(format) =>
            buildSalesReportHtml(
              {
                storeSettings,
                printedBy: currentUser?.name,
                periodLabel: activePeriodLabel,
                statusFilterLabel: activeStatusLabel,
                orders: filteredOrders,
                rankedProducts:
                  allPeriodRankedProducts && allPeriodRankedProducts.length > 0
                    ? allPeriodRankedProducts
                    : rankedProducts,
                rankedCustomers,
                metrics: {
                  totalRevenue: metrics.totalRevenue,
                  totalPaid: metrics.totalPaidInCash,
                  totalPendingBalance: metrics.totalPendingBalance,
                  ordersCount: metrics.ordersCount,
                  totalUnitsSold,
                  averageTicket: metrics.averageTicket,
                  totalDiscounts: metrics.totalDiscount,
                  totalShipping: metrics.totalShipping,
                  paymentMethodsBreakdown: metrics.paymentMethodsCount,
                },
              },
              format
            )
          }
        />
      )}

      {/* Modal: Relatório Só dos Produtos (Todos os Status) */}
      {isProductsOnlyModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-sm animate-in fade-in duration-200 overflow-y-auto"
          onClick={() => setIsProductsOnlyModalOpen(false)}
        >
          <div
            className="relative w-full max-w-2xl bg-slate-900 border border-red-500/40 rounded-2xl sm:rounded-3xl p-5 sm:p-6 text-white shadow-2xl shadow-red-950/40 my-6 flex flex-col max-h-[92vh]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-start justify-between pb-3.5 border-b border-slate-800 shrink-0 gap-3">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-red-500/20 text-red-400 rounded-xl border border-red-500/40 shrink-0">
                  <Package className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base sm:text-lg font-black text-white tracking-tight">
                    Relatório Só dos Produtos
                  </h3>
                  <p className="text-[11px] sm:text-xs text-slate-400">
                    Todos os produtos do período ({activePeriodLabel}) — independente do status do pedido.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsProductsOnlyModalOpen(false)}
                className="p-2 text-slate-400 hover:text-white rounded-full min-h-[40px] min-w-[40px] flex items-center justify-center cursor-pointer hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Summary Strip & Catalog Toggle */}
            <div className="grid grid-cols-3 gap-2.5 py-3 border-b border-slate-800 shrink-0">
              <div className="p-2.5 bg-slate-950 rounded-xl border border-slate-800">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">Produtos</span>
                <span className="text-base sm:text-lg font-black font-mono text-white">
                  {productsOnlyAllStatusesList.length}
                </span>
              </div>
              <div className="p-2.5 bg-slate-950 rounded-xl border border-slate-800">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">Total Unidades</span>
                <span className="text-base sm:text-lg font-black font-mono text-cyan-300">
                  {productsOnlyTotalUnits} un.
                </span>
              </div>
              <div className="p-2.5 bg-slate-950 rounded-xl border border-slate-800">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">Faturamento</span>
                <span className="text-base sm:text-lg font-black font-mono text-emerald-400">
                  R$ {productsOnlyTotalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                </span>
              </div>
            </div>

            {/* Toggle zero-sale catalog products */}
            <div className="py-2.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
                <CheckCircle className="w-3.5 h-3.5 text-emerald-400" />
                Incluindo todos os status (Pagos, Pendentes, Parciais, Enviados, Entregues e Cancelados)
              </span>
              <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-300 select-none">
                <input
                  type="checkbox"
                  checked={productsOnlyIncludeZeroSales}
                  onChange={(e) => setProductsOnlyIncludeZeroSales(e.target.checked)}
                  className="w-4 h-4 rounded text-red-500 bg-slate-950 border-slate-700 cursor-pointer"
                />
                <span>Incluir s/ venda (0 un.)</span>
              </label>
            </div>

            {/* Products List */}
            <div className="flex-1 overflow-y-auto py-3 space-y-2 pr-1 min-h-[200px]">
              {productsOnlyAllStatusesList.length === 0 ? (
                <div className="text-center py-10 bg-slate-950 rounded-2xl border border-slate-800 text-slate-500 text-xs">
                  Nenhum produto encontrado no período selecionado.
                </div>
              ) : (
                productsOnlyAllStatusesList.map((prod, idx) => (
                  <div
                    key={`${prod.name}-${prod.dosage}-${idx}`}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-slate-950 border border-slate-800/90 rounded-xl"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span className="text-xs font-mono font-bold text-slate-500 w-7 shrink-0">
                        {idx + 1}º
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-white text-xs sm:text-sm truncate">
                            {prod.name}
                          </span>
                          {prod.dosage && (
                            <span className="px-1.5 py-0.5 bg-slate-900 text-cyan-400 font-mono font-bold text-[10px] rounded border border-slate-800">
                              {prod.dosage}
                            </span>
                          )}
                        </div>
                        {(prod.qtyPending > 0 || prod.qtyCancelled > 0) && (
                          <div className="flex items-center gap-2 text-[10px] font-mono text-slate-400 mt-0.5">
                            <span className="text-emerald-400">{prod.qtyConfirmed} conf.</span>
                            {prod.qtyPending > 0 && <span className="text-purple-300">+{prod.qtyPending} pend.</span>}
                            {prod.qtyCancelled > 0 && <span className="text-rose-400">+{prod.qtyCancelled} canc.</span>}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="text-sm font-black font-mono text-cyan-300 block">
                        {prod.qtySold} un.
                      </span>
                      <span className="text-[11px] font-mono font-bold text-emerald-400 block">
                        R$ {prod.totalRevenue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Footer Actions */}
            <div className="pt-3.5 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex flex-wrap items-center gap-2 flex-1">
                <button
                  type="button"
                  onClick={() => setIsProductsOnlyPrintOpen(true)}
                  className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-black text-xs flex items-center gap-1.5 cursor-pointer transition-all"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Imprimir</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportProductsOnlyExcel}
                  className="px-3.5 py-2 rounded-xl bg-emerald-950/70 hover:bg-emerald-900 text-emerald-300 border border-emerald-500/40 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-all"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Baixar Excel</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportProductsOnlyTxt}
                  className="px-3.5 py-2 rounded-xl bg-cyan-950/70 hover:bg-cyan-900 text-cyan-300 border border-cyan-500/40 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-all"
                >
                  <FileText className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Baixar TXT</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyProductsOnly}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-all"
                >
                  {copiedProductsOnly ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span className="text-emerald-400">Copiado!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copiar Lista</span>
                    </>
                  )}
                </button>
              </div>
              <button
                type="button"
                onClick={() => setIsProductsOnlyModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 hover:text-white text-xs font-bold cursor-pointer transition-colors"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Impressão: Só dos Produtos (A4, 80mm, 50mm) */}
      {isProductsOnlyPrintOpen && (
        <ReportPrintModal
          title="Relatório Só dos Produtos"
          subtitle={`Período: ${activePeriodLabel} • Todos os Status`}
          onClose={() => setIsProductsOnlyPrintOpen(false)}
          generateHtml={(format) =>
            buildProductsOnlySalesReportHtml(
              {
                storeSettings,
                printedBy: currentUser?.name,
                periodLabel: activePeriodLabel,
                statusFilterLabel: 'Todos os Status (Independente do Status)',
                rankedProducts: productsOnlyAllStatusesList,
              },
              format
            )
          }
        />
      )}
    </div>
  );
};
