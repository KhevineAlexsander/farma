import React, { useState, useMemo } from 'react';
import {
  FolderOpen,
  Search,
  DollarSign,
  TrendingUp,
  FileSpreadsheet,
  FileText,
  CheckCircle2,
  Edit3,
  Clock,
  AlertTriangle,
  Eye,
  Lock,
  Unlock,
  KeyRound,
  User,
  Phone,
  Package,
  CreditCard,
  X,
  Copy,
  Check,
  ArrowRight,
  Send,
  Printer,
  ShieldCheck,
  Share2,
  Trash2,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { OrderHistoryTimeline } from './OrderHistoryTimeline';
import { Order, OrderStatus, CashRegisterSession } from '../../types';
import { PeptideVial } from '../PeptideVial';
import { exportOrdersListToExcel, exportOrdersListToTxt } from '../../utils/exportUtils';
import { ReportPrintModal } from './ReportPrintModal';
import { ThermalPrintModal } from './ThermalPrintModal';
import { buildClosedOrdersReportHtml } from '../../utils/reportPrintUtils';

const reopenedSessionKey = (order: Order): string =>
  order.reopenedSessionId ||
  (order.reopenedSessionName ? `nome:${order.reopenedSessionName}` : 'sem-caixa-reaberto');

export interface ReopenedOrdersTabProps {
  onReturnToClosedOrders?: () => void;
  onReturnToOrders?: () => void;
}

export const ReopenedOrdersTab: React.FC<ReopenedOrdersTabProps> = ({
  onReturnToClosedOrders,
  onReturnToOrders,
}) => {
  const {
    orders,
    reopenedCashSessions,
    recloseReopenedCashSession,
    clearOrderManually,
    updateOrderStatus,
    deleteOrder,
    currentUser,
    storeSettings,
    isSupabaseActive,
    showToast,
  } = useApp();

  // Print modals
  const [isPrintReportModalOpen, setIsPrintReportModalOpen] = useState<boolean>(false);
  const [orderToPrint, setOrderToPrint] = useState<Order | null>(null);

  // Filters
  const [selectedSessionId, setSelectedSessionId] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('Todos');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [trackingDraft, setTrackingDraft] = useState<string>('');

  // Clear / Edit Payment Modal State
  const [clearingOrder, setClearingOrder] = useState<Order | null>(null);
  const [clearPaidAmount, setClearPaidAmount] = useState<string>('');
  const [clearRemainingAmount, setClearRemainingAmount] = useState<string>('');
  const [clearStatus, setClearStatus] = useState<OrderStatus>('Pago');
  const [clearDueDate, setClearDueDate] = useState<string>('');
  const [clearNotes, setClearNotes] = useState<string>('');
  const [clearOperator, setClearOperator] = useState<string>('');
  const [isClearingOrder, setIsClearingOrder] = useState<boolean>(false);

  // Re-close session modal state
  const [sessionToReclose, setSessionToReclose] = useState<CashRegisterSession | null>(null);
  const [reclosePassword, setReclosePassword] = useState<string>('');
  const [recloseError, setRecloseError] = useState<string | null>(null);
  const [isReclosingSession, setIsReclosingSession] = useState<boolean>(false);

  // Delete order modal state
  const [orderToDelete, setOrderToDelete] = useState<Order | null>(null);
  const [isDeletingOrder, setIsDeletingOrder] = useState<boolean>(false);

  // WhatsApp Order Summary Modal State
  const [summaryOrder, setSummaryOrder] = useState<Order | null>(null);
  const [summaryWhatsAppPhone, setSummaryWhatsAppPhone] = useState<string>('');
  const [summaryCopied, setSummaryCopied] = useState<boolean>(false);

  // All orders belonging to reopened cash register sessions (isolated from current active open orders)
  const allReopenedOrders = useMemo(() => {
    return orders.filter((o) => Boolean(o.isReopened && !o.isClosed && !o.closedAt));
  }, [orders]);

  // Build reopened sessions dynamically from orders and enrich with stored metadata
  const allSessions = useMemo(() => {
    const stored = new Map<string, CashRegisterSession>();
    reopenedCashSessions.forEach((s) => s?.id && stored.set(s.id, s));

    const map = new Map<string, CashRegisterSession>();
    allReopenedOrders.forEach((o) => {
      const key = reopenedSessionKey(o);
      let sess = map.get(key);
      if (!sess) {
        const saved = stored.get(key);
        sess = {
          id: key,
          name: saved?.name || o.reopenedSessionName || 'Caixa Reaberto',
          closedAt: saved?.closedAt || '',
          closedBy: saved?.closedBy,
          reopenedAt: saved?.reopenedAt || o.reopenedAt,
          reopenedBy: saved?.reopenedBy || o.reopenedBy,
          notes: saved?.notes,
          totalOrders: 0,
          totalRevenue: 0,
          totalPaid: 0,
          totalPending: 0,
          orderIds: [],
        };
        map.set(key, sess);
      }
      const isPaid = o.status === 'Pago' || o.status === 'Entregue' || o.status === 'Enviado';
      const isCancelled = o.status === 'Cancelado';
      sess.totalOrders += 1;
      sess.orderIds.push(o.id);
      if (!isCancelled) {
        sess.totalRevenue += Number(o.total || 0);
        sess.totalPaid += Number((o.paidAmount !== undefined ? o.paidAmount : (isPaid ? o.total : 0)) || 0);
        sess.totalPending += Number((o.remainingAmount !== undefined ? o.remainingAmount : (!isPaid ? o.total : 0)) || 0);
      }
    });

    return Array.from(map.values()).sort(
      (a, b) => (new Date(b.reopenedAt || b.closedAt || 0).getTime() || 0) - (new Date(a.reopenedAt || a.closedAt || 0).getTime() || 0)
    );
  }, [allReopenedOrders, reopenedCashSessions]);

  const sessionById = useMemo(() => {
    const map = new Map<string, CashRegisterSession>();
    allSessions.forEach((s) => map.set(s.id, s));
    return map;
  }, [allSessions]);

  const activeSessionDetails = useMemo(() => {
    if (selectedSessionId === 'all') return null;
    return sessionById.get(selectedSessionId) || null;
  }, [sessionById, selectedSessionId]);

  const normalizeText = (text: string | null | undefined): string => {
    return (text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  };

  const sessionAndSearchOrders = useMemo(() => {
    const qRaw = (searchTerm || '').toLowerCase().trim();
    const qNorm = normalizeText(searchTerm);
    const digitsOnly = qRaw.replace(/\D/g, '');

    return allReopenedOrders.filter((order) => {
      if (selectedSessionId !== 'all' && reopenedSessionKey(order) !== selectedSessionId) {
        return false;
      }

      if (qRaw) {
        const matchesNumber = (order.orderNumber || '').toLowerCase().includes(qRaw);
        const matchesName = normalizeText(order.customer?.name).includes(qNorm);
        const matchesEmail = (order.customer?.email || '').toLowerCase().includes(qRaw);
        const phoneRaw = (order.customer?.phone || '').toLowerCase();
        const phoneDigits = (order.customer?.phone || '').replace(/\D/g, '');
        const matchesPhone = Boolean(
          phoneRaw.includes(qRaw) || (digitsOnly.length >= 2 && phoneDigits.includes(digitsOnly))
        );
        const cpfDigits = (order.customer?.cpf || '').replace(/\D/g, '');
        const matchesCpf = Boolean(digitsOnly.length >= 3 && cpfDigits.includes(digitsOnly));
        const matchesSessionName = normalizeText(order.reopenedSessionName).includes(qNorm);
        const matchesNotes = normalizeText(order.notes).includes(qNorm);
        const matchesItems = (order.items || []).some((it) => {
          const pName = normalizeText(it.product?.name || (it as any).name);
          const pDosage = normalizeText(it.product?.dosage || (it as any).dosage);
          const combined = `${pName} ${pDosage}`.trim();
          return pName.includes(qNorm) || pDosage.includes(qNorm) || combined.includes(qNorm);
        });

        if (
          !matchesNumber &&
          !matchesName &&
          !matchesEmail &&
          !matchesPhone &&
          !matchesCpf &&
          !matchesSessionName &&
          !matchesNotes &&
          !matchesItems
        ) {
          return false;
        }
      }

      return true;
    });
  }, [allReopenedOrders, selectedSessionId, searchTerm]);

  const statusCounts = useMemo(() => {
    let all = sessionAndSearchOrders.length;
    let paid = 0;
    let pendingOrPartial = 0;
    let waitingClearance = 0;
    let cancelled = 0;

    sessionAndSearchOrders.forEach((o) => {
      const isPaid = o.status === 'Pago' || o.status === 'Entregue' || o.status === 'Enviado';
      if (isPaid) paid++;
      if (
        o.status === 'Pendente' ||
        o.status === 'Pago Parcial' ||
        (o.remainingAmount !== undefined && o.remainingAmount > 0 && o.status !== 'Pago' && o.status !== 'Cancelado')
      ) {
        pendingOrPartial++;
      }
      if (!o.clearedManuallyAt && !isPaid && o.status !== 'Cancelado') {
        waitingClearance++;
      }
      if (o.status === 'Cancelado') {
        cancelled++;
      }
    });

    return { all, paid, pendingOrPartial, waitingClearance, cancelled };
  }, [sessionAndSearchOrders]);

  const filteredOrders = useMemo(() => {
    if (statusFilter === 'Todos') return sessionAndSearchOrders;

    return sessionAndSearchOrders.filter((order) => {
      if (statusFilter === 'Pagos') {
        return order.status === 'Pago' || order.status === 'Entregue' || order.status === 'Enviado';
      }
      if (statusFilter === 'Pendentes / Parciais') {
        return (
          order.status === 'Pendente' ||
          order.status === 'Pago Parcial' ||
          (order.remainingAmount !== undefined && order.remainingAmount > 0 && order.status !== 'Pago' && order.status !== 'Cancelado')
        );
      }
      if (statusFilter === 'Aguardando Baixa') {
        const isPaid = order.status === 'Pago' || order.status === 'Entregue' || order.status === 'Enviado';
        return !order.clearedManuallyAt && !isPaid && order.status !== 'Cancelado';
      }
      if (statusFilter === 'Cancelados') {
        return order.status === 'Cancelado';
      }
      return true;
    });
  }, [sessionAndSearchOrders, statusFilter]);

  const metrics = useMemo(() => {
    let totalRevenue = 0;
    let totalPaid = 0;
    let totalPending = 0;
    let paidCount = 0;
    let partialCount = 0;
    let pendingCount = 0;
    let cancelCount = 0;
    const paymentMethodsMap: Record<string, { count: number; total: number }> = {};

    filteredOrders.forEach((o) => {
      const isPaid = o.status === 'Pago' || o.status === 'Entregue' || o.status === 'Enviado';
      const isCancelled = o.status === 'Cancelado';

      if (!isCancelled) {
        totalRevenue += Number(o.total || 0);
        const paid = o.paidAmount !== undefined ? o.paidAmount : (isPaid ? o.total : 0);
        const pending = o.remainingAmount !== undefined ? o.remainingAmount : (!isPaid ? o.total : 0);
        totalPaid += Number(paid || 0);
        totalPending += Number(pending || 0);
      }

      if (isPaid) paidCount++;
      else if (o.status === 'Pago Parcial') partialCount++;
      else if (o.status === 'Cancelado') cancelCount++;
      else pendingCount++;

      const method = o.paymentMethod || 'PIX';
      if (!paymentMethodsMap[method]) {
        paymentMethodsMap[method] = { count: 0, total: 0 };
      }
      paymentMethodsMap[method].count++;
      if (!isCancelled) {
        paymentMethodsMap[method].total += Number(o.total || 0);
      }
    });

    const averageTicket =
      filteredOrders.length > 0 ? totalRevenue / Math.max(1, filteredOrders.length - cancelCount) : 0;

    return {
      totalOrders: filteredOrders.length,
      totalRevenue,
      totalPaid,
      totalPending,
      averageTicket,
      paidCount,
      partialCount,
      pendingCount,
      cancelCount,
      paymentMethodsMap,
    };
  }, [filteredOrders]);

  // WhatsApp Summary helpers
  const handleOpenOrderSummaryModal = (order: Order, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setSummaryOrder(order);
    setSummaryWhatsAppPhone(order.customer?.phone || '');
    setSummaryCopied(false);
  };

  const generateOrderSummaryText = (order: Order): string => {
    const brand = storeSettings.storeName || 'Glow Slim Peptide';
    const customerName = order.customer?.name || 'Cliente';
    const totalItems = (order.items || []).reduce((s, i) => s + (i.quantity || 0), 0);
    const totalStr = (order.total || 0).toFixed(2).replace('.', ',');
    const isPaid = order.status === 'Pago' || order.status === 'Entregue' || order.status === 'Enviado';
    const paidAmountVal =
      order.paidAmount !== undefined ? Number(order.paidAmount) : isPaid ? Number(order.total || 0) : 0;
    const paidStr = paidAmountVal.toFixed(2).replace('.', ',');
    const remainingAmountVal =
      order.remainingAmount !== undefined
        ? Number(order.remainingAmount)
        : isPaid
        ? 0
        : Math.max(0, Number(order.total || 0) - paidAmountVal);
    const remainingStr = remainingAmountVal.toFixed(2).replace('.', ',');
    const itemsList = (order.items || [])
      .map(
        (i) =>
          `• ${i.quantity}x ${i.product?.name || 'Produto'} (${i.product?.dosage || ''}) - R$ ${(
            (i.product?.price || 0) * (i.quantity || 1)
          )
            .toFixed(2)
            .replace('.', ',')}`
      )
      .join('\n');

    return `📦 *RELATÓRIO DO PEDIDO - ${brand}*
----------------------------------------
*Pedido:* ${order.orderNumber}
${order.reopenedSessionName ? `*Caixa Reaberto:* ${order.reopenedSessionName}\n` : ''}*Data do Pedido:* ${new Date(order.createdAt).toLocaleDateString('pt-BR')} às ${new Date(order.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
*Status:* ${order.status}
${order.trackingCode ? `*Rastreio:* ${order.trackingCode}\n` : ''}
👤 *DADOS DO CLIENTE:*
• *Nome:* ${customerName}
• *Telefone:* ${order.customer?.phone || '-'}
• *Email:* ${order.customer?.email || '-'}

💊 *ITENS DO PEDIDO (${totalItems} frascos):*
${itemsList}

💰 *FINANCEIRO:*
• *Subtotal:* R$ ${(order.subtotal || 0).toFixed(2).replace('.', ',')}
• *Frete:* R$ ${(order.shipping || 0).toFixed(2).replace('.', ',')}
${(order.additionalAmount || 0) > 0 ? `• *Valor Adicional:* R$ ${(order.additionalAmount || 0).toFixed(2).replace('.', ',')}\n` : ''}${(order.discount || 0) > 0 ? `• *Desconto:* R$ ${(order.discount || 0).toFixed(2).replace('.', ',')}\n` : ''}• *TOTAL:* *R$ ${totalStr}*
• *Valor Pago:* R$ ${paidStr}
${order.status === 'Pago Parcial' || remainingAmountVal > 0 ? `• *SALDO RESTANTE:* *R$ ${remainingStr}*\n` : ''}• *Forma de Pagamento:* ${order.paymentMethod || 'A Combinar'}

Atenciosamente,
*${brand}*`;
  };

  const handleCopyOrderSummary = async () => {
    if (!summaryOrder) return;
    try {
      await navigator.clipboard.writeText(generateOrderSummaryText(summaryOrder));
      setSummaryCopied(true);
      showToast('📋 Relatório do pedido copiado!');
      setTimeout(() => setSummaryCopied(false), 2500);
    } catch {
      showToast('Erro ao copiar relatório.');
    }
  };

  const handleSendOrderWhatsApp = () => {
    if (!summaryOrder) return;
    const rawPhone = summaryWhatsAppPhone || summaryOrder.customer?.phone || '';
    const cleanPhone = rawPhone.replace(/\D/g, '');
    if (!cleanPhone) {
      showToast('⚠️ Informe um número de WhatsApp válido.');
      return;
    }
    const phoneWithDDI = cleanPhone.startsWith('55') ? cleanPhone : `55${cleanPhone}`;
    const url = `https://wa.me/${phoneWithDDI}?text=${encodeURIComponent(generateOrderSummaryText(summaryOrder))}`;
    window.open(url, '_blank');
    showToast('🚀 Relatório enviado no WhatsApp!');
  };

  // Clear / Edit Payment Modal handlers
  const handleOpenClearModal = (order: Order, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const total = order.total || 0;
    const isPaid = order.status === 'Pago' || order.status === 'Entregue' || order.status === 'Enviado';
    const currentPaid = order.paidAmount !== undefined ? order.paidAmount : isPaid ? total : 0;
    const currentRemaining = order.remainingAmount !== undefined ? order.remainingAmount : isPaid ? 0 : total;

    setClearingOrder(order);
    setClearPaidAmount(String(currentPaid));
    setClearRemainingAmount(String(currentRemaining));
    setClearStatus(
      order.status || (currentRemaining <= 0 ? 'Pago' : currentPaid > 0 ? 'Pago Parcial' : 'Pendente')
    );
    setClearDueDate(order.dueDate || '');
    // Remove machine tag from editable notes view; mapOrderToDB re-attaches CAIXA_REABERTO automatically
    setClearNotes(
      (order.notes || '').replace(/\[(CAIXA_FECHADO|CAIXA_REABERTO|ADICIONAL):[^\]]*\]/g, '').trim()
    );
    setClearOperator(currentUser?.name || currentUser?.email || 'Administrador');
  };

  const handlePaidChange = (val: string) => {
    setClearPaidAmount(val);
    const numPaid = parseFloat(val);
    if (!isNaN(numPaid) && clearingOrder) {
      const total = clearingOrder.total || 0;
      const rem = Math.max(0, Number((total - numPaid).toFixed(2)));
      setClearRemainingAmount(String(rem));
      if (rem <= 0) setClearStatus('Pago');
      else if (numPaid > 0) setClearStatus('Pago Parcial');
      else setClearStatus('Pendente');
    }
  };

  const handleRemainingChange = (val: string) => {
    setClearRemainingAmount(val);
    const numRem = parseFloat(val);
    if (!isNaN(numRem) && clearingOrder) {
      const total = clearingOrder.total || 0;
      const paid = Math.max(0, Number((total - numRem).toFixed(2)));
      setClearPaidAmount(String(paid));
      if (numRem <= 0) setClearStatus('Pago');
      else if (paid > 0) setClearStatus('Pago Parcial');
      else setClearStatus('Pendente');
    }
  };

  const handleSetPreset = (type: 'full' | 'half' | 'none') => {
    if (!clearingOrder) return;
    const total = clearingOrder.total || 0;
    if (type === 'full') {
      setClearPaidAmount(String(total));
      setClearRemainingAmount('0');
      setClearStatus('Pago');
    } else if (type === 'half') {
      const half = Number((total / 2).toFixed(2));
      setClearPaidAmount(String(half));
      setClearRemainingAmount(String(Number((total - half).toFixed(2))));
      setClearStatus('Pago Parcial');
    } else {
      setClearPaidAmount('0');
      setClearRemainingAmount(String(total));
      setClearStatus('Pendente');
    }
  };

  const handleConfirmClearReopenedOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clearingOrder) return;
    setIsClearingOrder(true);
    try {
      const parsedPaid = clearPaidAmount !== '' && !isNaN(Number(clearPaidAmount)) ? Number(clearPaidAmount) : 0;
      const parsedRemaining =
        clearRemainingAmount !== '' && !isNaN(Number(clearRemainingAmount))
          ? Number(clearRemainingAmount)
          : Math.max(0, Number(((clearingOrder.total || 0) - parsedPaid).toFixed(2)));

      await clearOrderManually(
        clearingOrder.id,
        clearStatus,
        clearOperator.trim() || currentUser?.name || 'Administrador',
        clearNotes.trim() || undefined,
        parsedPaid,
        parsedRemaining,
        clearDueDate.trim() || undefined
      );

      if (selectedOrder && selectedOrder.id === clearingOrder.id) {
        setSelectedOrder({
          ...selectedOrder,
          status: clearStatus,
          paidAmount: parsedPaid,
          remainingAmount: parsedRemaining,
          dueDate: clearDueDate.trim() || undefined,
          clearedManuallyAt: new Date().toLocaleString('pt-BR'),
          clearedBy: clearOperator.trim() || 'Administrador',
        });
      }
      setClearingOrder(null);
    } catch (err) {
      console.error(err);
      showToast('Erro ao atualizar pagamento do pedido.');
    } finally {
      setIsClearingOrder(false);
    }
  };

  const handleExportExcel = () => {
    if (filteredOrders.length === 0) {
      showToast('Nenhum pedido em caixas reabertos para exportar.');
      return;
    }
    const label = activeSessionDetails ? activeSessionDetails.name : 'Todos os Caixas Reabertos';
    const filename = exportOrdersListToExcel(
      filteredOrders,
      `Caixas Reabertos - ${label}`,
      storeSettings?.storeName || 'Glow Slim Peptide'
    );
    showToast(`📊 Planilha Excel baixada com sucesso: ${filename}`);
  };

  const handleExportTxt = () => {
    if (filteredOrders.length === 0) {
      showToast('Nenhum pedido em caixas reabertos para exportar.');
      return;
    }
    const label = activeSessionDetails ? activeSessionDetails.name : 'Todos os Caixas Reabertos';
    const filename = exportOrdersListToTxt(
      filteredOrders,
      `Caixas Reabertos - ${label}`,
      storeSettings?.storeName || 'Glow Slim Peptide'
    );
    showToast(`📄 Relatório TXT baixado com sucesso: ${filename}`);
  };

  const handleConfirmRecloseSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionToReclose) return;
    if (reclosePassword.trim() !== '8817') {
      setRecloseError('Senha incorreta! Digite a senha 8817.');
      return;
    }
    setIsReclosingSession(true);
    setRecloseError(null);
    try {
      const res = await recloseReopenedCashSession(sessionToReclose.id, reclosePassword);
      if (res.success) {
        setSessionToReclose(null);
        setReclosePassword('');
        setSelectedSessionId('all');
      } else {
        setRecloseError(res.message);
      }
    } finally {
      setIsReclosingSession(false);
    }
  };

  const handleConfirmDeleteOrder = async () => {
    if (!orderToDelete) return;
    setIsDeletingOrder(true);
    try {
      await deleteOrder(orderToDelete.id);
      if (selectedOrder?.id === orderToDelete.id) {
        setSelectedOrder(null);
      }
      setOrderToDelete(null);
    } catch (err) {
      console.error(err);
      showToast('Erro ao excluir pedido.');
    } finally {
      setIsDeletingOrder(false);
    }
  };

  const liveSelectedOrder = selectedOrder
    ? orders.find((o) => o.id === selectedOrder.id) || selectedOrder
    : null;

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Header Section */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-gradient-to-br from-slate-900 via-slate-900/95 to-orange-950/25 border border-orange-500/30 rounded-3xl p-5 sm:p-6 shadow-xl">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-orange-500/15 text-orange-400 border border-orange-500/30 flex items-center justify-center shrink-0">
            <FolderOpen className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-lg sm:text-2xl font-extrabold text-white font-tech tracking-wide">
                CAIXAS REABERTOS
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-orange-500/20 text-orange-300 text-[10px] font-mono font-bold border border-orange-500/30">
                {allReopenedOrders.length} {allReopenedOrders.length === 1 ? 'pedido' : 'pedidos'} em {allSessions.length}{' '}
                {allSessions.length === 1 ? 'caixa' : 'caixas'}
              </span>
              {isSupabaseActive && (
                <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[10px] text-emerald-300 font-mono">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                  <span>Isolado dos Pedidos Abertos</span>
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Área exclusiva para caixas fechados que foram reabertos. Estes pedidos <strong>não se misturam</strong> com os pedidos abertos atuais.
            </p>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2 flex-wrap">
          {onReturnToClosedOrders && (
            <button
              onClick={onReturnToClosedOrders}
              className="px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 font-bold text-xs flex items-center gap-1.5 transition-all shadow-md cursor-pointer min-h-[36px]"
              title="Ir para a aba de Pedidos Fechados (Caixa)"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Caixas Fechados</span>
            </button>
          )}

          {onReturnToOrders && (
            <button
              onClick={onReturnToOrders}
              className="px-3.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 transition-all shadow-md shadow-cyan-500/20 cursor-pointer min-h-[36px]"
              title="Ir para Pedidos Abertos Atuais"
            >
              <ArrowRight className="w-3.5 h-3.5 rotate-180" />
              <span>Pedidos Abertos Atuais</span>
            </button>
          )}

          <button
            onClick={() => setIsPrintReportModalOpen(true)}
            disabled={filteredOrders.length === 0}
            className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50 text-white font-bold text-xs flex items-center gap-1.5 transition-all shadow-md shadow-blue-500/25 cursor-pointer min-h-[36px]"
            title="Imprimir relatório dos caixas reabertos (A4, 80mm ou 50mm)"
          >
            <Printer className="w-4 h-4" />
            <span>Imprimir Relatório</span>
          </button>

          <button
            onClick={handleExportExcel}
            disabled={filteredOrders.length === 0}
            className="px-3 py-2 rounded-xl bg-slate-800/90 hover:bg-slate-700 disabled:opacity-50 text-emerald-300 hover:text-white border border-emerald-500/30 font-bold text-xs flex items-center gap-1.5 transition-all shadow-md cursor-pointer min-h-[36px]"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
            <span className="hidden sm:inline">Excel</span>
          </button>

          <button
            onClick={handleExportTxt}
            disabled={filteredOrders.length === 0}
            className="px-3 py-2 rounded-xl bg-slate-800/90 hover:bg-slate-700 disabled:opacity-50 text-slate-300 hover:text-white border border-slate-700 font-bold text-xs flex items-center gap-1.5 transition-all shadow-md cursor-pointer min-h-[36px]"
          >
            <FileText className="w-4 h-4 text-cyan-400" />
            <span className="hidden sm:inline">TXT</span>
          </button>
        </div>
      </div>

      {/* Isolation Info Banner */}
      <div className="bg-orange-500/10 border border-orange-500/30 rounded-2xl p-3.5 flex items-center justify-between flex-wrap gap-3 text-xs text-orange-200">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="w-5 h-5 text-orange-400 shrink-0" />
          <span>
            <strong>Separação Garantida:</strong> Os pedidos aqui presentes permanecem separados dos pedidos atuais e do fechamento do dia. Quando terminar os ajustes ou baixas, clique em{' '}
            <strong>"Fechar Caixa Novamente"</strong> para devolvê-los aos Caixas Fechados.
          </span>
        </div>
      </div>

      {/* Reopened Sessions Summary Cards (when sessions exist) */}
      {allSessions.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {allSessions.map((session) => {
            const isSelected = selectedSessionId === session.id;
            return (
              <div
                key={session.id}
                onClick={() => setSelectedSessionId(isSelected ? 'all' : session.id)}
                className={`rounded-2xl p-4 space-y-2.5 border transition-all cursor-pointer shadow-md ${
                  isSelected
                    ? 'bg-orange-950/30 border-orange-400 shadow-orange-500/15'
                    : 'bg-slate-900/90 border-slate-800 hover:border-orange-500/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
                  <span className="font-bold text-white text-xs font-mono truncate flex items-center gap-1.5">
                    <Unlock className="w-3.5 h-3.5 text-orange-400 shrink-0" />
                    <span className="truncate">{session.name}</span>
                  </span>
                  <span className="px-2 py-0.5 rounded bg-orange-500/20 text-orange-300 text-[10px] font-mono font-bold shrink-0">
                    {session.totalOrders} {session.totalOrders === 1 ? 'pedido' : 'pedidos'}
                  </span>
                </div>

                <div className="space-y-1 text-xs">
                  <div className="flex justify-between text-slate-400">
                    <span>Faturamento:</span>
                    <span className="font-mono font-bold text-cyan-400">
                      R$ {session.totalRevenue.toFixed(2).replace('.', ',')}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Recebido:</span>
                    <span className="font-mono text-emerald-400">
                      R$ {session.totalPaid.toFixed(2).replace('.', ',')}
                    </span>
                  </div>
                  {session.totalPending > 0 && (
                    <div className="flex justify-between text-slate-400">
                      <span>Pendente:</span>
                      <span className="font-mono text-amber-400 font-bold">
                        R$ {session.totalPending.toFixed(2).replace('.', ',')}
                      </span>
                    </div>
                  )}
                  {session.reopenedAt && (
                    <div className="flex justify-between text-slate-500 text-[10px] pt-1">
                      <span>Reaberto em:</span>
                      <span>
                        {new Date(session.reopenedAt).toLocaleString('pt-BR')}
                        {session.reopenedBy ? ` (${session.reopenedBy})` : ''}
                      </span>
                    </div>
                  )}
                </div>

                <div
                  className="pt-2 flex items-center justify-between gap-2 border-t border-slate-800/80"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedSessionId(isSelected ? 'all' : session.id)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-xs font-bold transition-colors cursor-pointer"
                  >
                    {isSelected ? 'Mostrar Todos' : 'Filtrar Caixa'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSessionToReclose(session);
                      setReclosePassword('');
                      setRecloseError(null);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 text-xs font-extrabold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                    title="Fechar novamente este caixa e devolver para Pedidos Fechados (senha 8817)"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Fechar Caixa Novamente</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Financial Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-slate-900/90 border border-slate-800/90 rounded-2xl p-4 shadow-md flex items-center justify-between">
          <div>
            <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">
              Faturamento Reaberto
            </span>
            <span className="text-xl sm:text-2xl font-black text-white font-mono mt-0.5 block">
              R$ {metrics.totalRevenue.toFixed(2).replace('.', ',')}
            </span>
            <span className="text-[10px] text-slate-500 mt-0.5 block">
              {metrics.totalOrders} pedidos considerados
            </span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 flex items-center justify-center shrink-0">
            <DollarSign className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800/90 rounded-2xl p-4 shadow-md flex items-center justify-between">
          <div>
            <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">
              Total Recebido (Baixado)
            </span>
            <span className="text-xl sm:text-2xl font-black text-emerald-400 font-mono mt-0.5 block">
              R$ {metrics.totalPaid.toFixed(2).replace('.', ',')}
            </span>
            <span className="text-[10px] text-emerald-400/80 mt-0.5 block">
              {metrics.paidCount} pedidos 100% quitados
            </span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800/90 rounded-2xl p-4 shadow-md flex items-center justify-between">
          <div>
            <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">
              Saldo Pendente (A Receber)
            </span>
            <span className="text-xl sm:text-2xl font-black text-amber-400 font-mono mt-0.5 block">
              R$ {metrics.totalPending.toFixed(2).replace('.', ',')}
            </span>
            <span className="text-[10px] text-amber-400/80 mt-0.5 block">
              {metrics.pendingCount + metrics.partialCount} pedidos com saldo aberto
            </span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-400 border border-amber-500/20 flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800/90 rounded-2xl p-4 shadow-md flex items-center justify-between">
          <div>
            <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">
              Ticket Médio
            </span>
            <span className="text-xl sm:text-2xl font-black text-white font-mono mt-0.5 block">
              R$ {metrics.averageTicket.toFixed(2).replace('.', ',')}
            </span>
            <span className="text-[10px] text-slate-400 mt-0.5 block truncate max-w-[170px]">
              {activeSessionDetails ? activeSessionDetails.name : 'Todos os caixas reabertos'}
            </span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-500/10 text-purple-400 border border-purple-500/20 flex items-center justify-center shrink-0">
            <TrendingUp className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Filter Ribbon & Search */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
          <div className="flex items-center gap-2.5 flex-wrap flex-1">
            <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5 shrink-0">
              <Unlock className="w-3.5 h-3.5 text-orange-400" />
              <span>Caixa Reaberto:</span>
            </span>
            <div className="relative flex-1 sm:max-w-md">
              <select
                value={selectedSessionId}
                onChange={(e) => setSelectedSessionId(e.target.value)}
                className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-orange-300 font-bold focus:outline-none focus:border-orange-400 cursor-pointer"
              >
                <option value="all">
                  📂 Todos os Caixas Reabertos ({allReopenedOrders.length} pedidos)
                </option>
                {allSessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    🔓 {s.name} ({s.totalOrders} pedidos • R$ {s.totalRevenue.toFixed(2)})
                  </option>
                ))}
              </select>
            </div>

            {activeSessionDetails && (
              <button
                type="button"
                onClick={() => {
                  setSessionToReclose(activeSessionDetails);
                  setReclosePassword('');
                  setRecloseError(null);
                }}
                className="px-3 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shrink-0"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>Fechar Este Caixa Novamente</span>
              </button>
            )}
          </div>

          <div className="relative w-full lg:w-80">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar cliente, tel, nº ou peptídeo..."
              className="w-full pl-9 pr-8 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-400 transition-colors"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-1 rounded-full cursor-pointer"
                title="Limpar pesquisa"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Status Chips */}
        <div className="flex items-center gap-1.5 overflow-x-auto pt-1 pb-0.5 border-t border-slate-800/80">
          <span className="text-[11px] font-bold text-slate-400 mr-1.5 shrink-0">Filtrar Status:</span>
          {[
            { id: 'Todos', label: `Todos (${statusCounts.all})` },
            { id: 'Pagos', label: `Pagos / Baixados (${statusCounts.paid})` },
            { id: 'Pendentes / Parciais', label: `Pendentes & Parciais (${statusCounts.pendingOrPartial})` },
            { id: 'Aguardando Baixa', label: `Aguardando Baixa (${statusCounts.waitingClearance})` },
            { id: 'Cancelados', label: `Cancelados (${statusCounts.cancelled})` },
          ].map((tab) => {
            const isActive = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                  isActive
                    ? 'bg-orange-500 text-slate-950 font-bold shadow-md shadow-orange-500/20'
                    : 'bg-slate-800/80 hover:bg-slate-700/80 text-slate-300 border border-slate-700/60'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Orders Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between bg-slate-950/60">
          <span className="text-xs font-bold text-slate-300 flex items-center gap-2">
            <span>Pedidos dos Caixas Reabertos</span>
            <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 text-[10px] font-mono">
              {filteredOrders.length} encontrados
            </span>
          </span>
          <span className="text-[11px] text-slate-500">
            Clique no pedido para visualizar detalhes, alterar status ou rastreio
          </span>
        </div>

        {filteredOrders.length === 0 ? (
          <div className="p-12 text-center text-slate-400 space-y-3">
            <FolderOpen className="w-12 h-12 text-slate-600 mx-auto" />
            <h3 className="text-base font-bold text-white">Nenhum caixa reaberto no momento</h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Quando você reabrir um caixa fechado na aba <strong>Pedidos Fechados (Caixa)</strong>, todos os pedidos daquele caixa virão automaticamente para esta aba, separados dos pedidos abertos atuais.
            </p>
            {onReturnToClosedOrders && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={onReturnToClosedOrders}
                  className="px-4 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 text-xs font-bold cursor-pointer transition-colors"
                >
                  Ir para Pedidos Fechados (Caixa)
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/80 text-slate-400 text-[11px] font-semibold uppercase tracking-wider">
                  <th className="py-3 px-4">Pedido / Caixa Reaberto</th>
                  <th className="py-3 px-4">Cliente</th>
                  <th className="py-3 px-4">Itens / Peptídeos</th>
                  <th className="py-3 px-4">Total</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Baixa Financeira</th>
                  <th className="py-3 px-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-300">
                {filteredOrders.map((order) => {
                  const isPaid = order.status === 'Pago' || order.status === 'Entregue' || order.status === 'Enviado';
                  const remaining = order.remainingAmount ?? (isPaid ? 0 : order.total);
                  const paid = order.paidAmount ?? (isPaid ? order.total : 0);

                  return (
                    <tr
                      key={order.id}
                      className="hover:bg-slate-800/40 transition-colors group cursor-pointer"
                      onClick={() => {
                        setSelectedOrder(order);
                        setTrackingDraft(order.trackingCode || '');
                      }}
                    >
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className="font-bold text-white font-mono text-sm group-hover:text-orange-400 transition-colors block">
                          {order.orderNumber}
                        </span>
                        <div className="text-[10px] text-orange-400/90 font-mono mt-0.5">
                          🔓 {order.reopenedSessionName || 'Caixa Reaberto'}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {new Date(order.createdAt).toLocaleDateString('pt-BR')} às{' '}
                          {new Date(order.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <div className="font-bold text-white truncate max-w-[180px]">
                          {order.customer?.name || 'Cliente'}
                        </div>
                        <div className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                          <Phone className="w-3 h-3 text-slate-500" />
                          <span>{order.customer?.phone || 'Sem telefone'}</span>
                        </div>
                      </td>

                      <td className="py-3 px-4 max-w-[220px]">
                        <div className="space-y-1">
                          {(order.items || []).slice(0, 2).map((item, idx) => (
                            <div key={idx} className="flex items-center gap-1.5 text-[11px] truncate">
                              <span className="w-4 h-4 rounded bg-slate-800 text-cyan-400 font-mono text-[10px] flex items-center justify-center font-bold shrink-0">
                                {item.quantity}x
                              </span>
                              <span className="truncate text-slate-200">
                                {item.product?.name} ({item.product?.dosage})
                              </span>
                            </div>
                          ))}
                          {(order.items || []).length > 2 && (
                            <span className="text-[10px] text-cyan-400 font-bold">
                              +{(order.items || []).length - 2} outro(s) item(ns)...
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className="font-bold text-white font-mono text-sm block">
                          R$ {(order.total || 0).toFixed(2).replace('.', ',')}
                        </span>
                        <span className="text-[10px] text-slate-400 block">
                          {order.paymentMethod || 'PIX'}
                        </span>
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`px-2.5 py-1 rounded-full text-[10px] font-bold border ${
                            isPaid
                              ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                              : order.status === 'Pago Parcial'
                              ? 'bg-orange-500/10 text-orange-300 border-orange-500/30'
                              : order.status === 'Cancelado'
                              ? 'bg-red-500/10 text-red-400 border-red-500/30'
                              : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                          }`}
                        >
                          {order.status}
                        </span>
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono text-xs">
                          <span className="text-emerald-400 font-semibold block">
                            Pago: R$ {paid.toFixed(2).replace('.', ',')}
                          </span>
                          {remaining > 0 ? (
                            <span className="text-amber-400 font-semibold block text-[11px]">
                              Resta: R$ {remaining.toFixed(2).replace('.', ',')}
                            </span>
                          ) : (
                            <span className="text-slate-500 text-[10px] block">Quitado 100%</span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={(e) => handleOpenOrderSummaryModal(order, e)}
                          className="p-1.5 rounded-lg bg-emerald-950/60 hover:bg-emerald-600 text-emerald-400 hover:text-white border border-emerald-500/30 transition-colors cursor-pointer"
                          title="Enviar relatório individual no WhatsApp"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={(e) => handleOpenClearModal(order, e)}
                          className="p-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500 text-amber-300 hover:text-slate-950 border border-amber-500/40 transition-colors cursor-pointer"
                          title="Editar pagamento / baixa financeira"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => setOrderToPrint(order)}
                          className="p-1.5 rounded-lg bg-blue-950/60 hover:bg-blue-600 text-blue-400 hover:text-white border border-blue-500/30 transition-colors cursor-pointer"
                          title="Imprimir pedido (A4, 80mm ou 50mm)"
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setSelectedOrder(order);
                            setTrackingDraft(order.trackingCode || '');
                          }}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-cyan-500 hover:text-slate-950 text-slate-300 transition-colors cursor-pointer"
                          title="Ver detalhes, status e rastreio"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => setOrderToDelete(order)}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-red-600 hover:text-white text-red-400 transition-colors cursor-pointer"
                          title="Excluir pedido definitivamente"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal: Order Details Viewer */}
      {liveSelectedOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs animate-in fade-in duration-200">
          <div
            className="relative w-full max-w-2xl bg-slate-900 border border-slate-700 rounded-3xl p-6 text-white shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-orange-500/15 text-orange-400 border border-orange-500/30 flex items-center justify-center">
                  <FolderOpen className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white flex items-center gap-2 flex-wrap">
                    <span>Pedido {liveSelectedOrder.orderNumber}</span>
                    <span className="px-2 py-0.5 rounded-full bg-orange-500/20 text-orange-300 text-[10px] font-mono font-bold">
                      {liveSelectedOrder.reopenedSessionName || 'Caixa Reaberto'}
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400">
                    Registrado em {new Date(liveSelectedOrder.createdAt).toLocaleDateString('pt-BR')} às{' '}
                    {new Date(liveSelectedOrder.createdAt).toLocaleTimeString('pt-BR')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrder(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                aria-label="Fechar detalhes"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <OrderHistoryTimeline history={liveSelectedOrder.history} />

            {/* Quick Status & Tracking Controls */}
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-slate-400 font-semibold mb-1">Alterar Status do Pedido</label>
                <select
                  value={liveSelectedOrder.status}
                  onChange={(e) => updateOrderStatus(liveSelectedOrder.id, e.target.value as OrderStatus)}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white font-semibold focus:outline-none focus:border-orange-400"
                >
                  {['Pendente', 'Aguardando Baixa', 'Pago', 'Pago Parcial', 'Em Separação', 'Enviado', 'Entregue', 'Cancelado'].map(
                    (st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    )
                  )}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 font-semibold mb-1">Código de Rastreio</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={trackingDraft}
                    onChange={(e) => setTrackingDraft(e.target.value)}
                    placeholder="Ex: BR123456789SP"
                    className="flex-1 px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-white font-mono focus:outline-none focus:border-orange-400"
                  />
                  <button
                    type="button"
                    onClick={() => updateOrderStatus(liveSelectedOrder.id, liveSelectedOrder.status, trackingDraft.trim())}
                    className="px-3 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold cursor-pointer"
                  >
                    Salvar
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-2 text-xs">
                <span className="font-bold text-slate-300 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Dados do Cliente</span>
                </span>
                <p className="text-white font-bold">{liveSelectedOrder.customer?.name}</p>
                <p className="text-slate-400">
                  WhatsApp: <strong className="text-slate-200">{liveSelectedOrder.customer?.phone}</strong>
                </p>
                {liveSelectedOrder.customer?.email && (
                  <p className="text-slate-400">Email: {liveSelectedOrder.customer.email}</p>
                )}
                {liveSelectedOrder.customer?.cpf && (
                  <p className="text-slate-400 font-mono">CPF: {liveSelectedOrder.customer.cpf}</p>
                )}
              </div>

              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-2 text-xs">
                <span className="font-bold text-slate-300 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                  <CreditCard className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Resumo Financeiro</span>
                </span>
                <p className="text-slate-400">
                  Método: <strong className="text-white">{liveSelectedOrder.paymentMethod}</strong>
                </p>
                <p className="text-slate-400">
                  Status: <strong className="text-cyan-400">{liveSelectedOrder.status}</strong>
                </p>
                <p className="text-slate-400">
                  Valor Pago:{' '}
                  <strong className="text-emerald-400 font-mono">
                    R${' '}
                    {(
                      liveSelectedOrder.paidAmount ??
                      (liveSelectedOrder.status === 'Pago' ? liveSelectedOrder.total : 0)
                    )
                      .toFixed(2)
                      .replace('.', ',')}
                  </strong>
                </p>
                <p className="text-slate-400">
                  Saldo Restante:{' '}
                  <strong className="text-amber-400 font-mono">
                    R${' '}
                    {(
                      liveSelectedOrder.remainingAmount ??
                      (liveSelectedOrder.status === 'Pago' ? 0 : liveSelectedOrder.total)
                    )
                      .toFixed(2)
                      .replace('.', ',')}
                  </strong>
                </p>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <span className="font-bold text-slate-300 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                <Package className="w-3.5 h-3.5 text-cyan-400" />
                <span>Itens Comprados</span>
              </span>
              <div className="bg-slate-950/60 border border-slate-800 rounded-2xl divide-y divide-slate-800/80">
                {(liveSelectedOrder.items || []).map((it, idx) => (
                  <div key={idx} className="p-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center shrink-0">
                        {it.product?.imageUrl ? (
                          <img
                            src={it.product.imageUrl}
                            alt={it.product.name}
                            className="w-full h-full object-cover rounded-lg"
                          />
                        ) : (
                          <PeptideVial capColor={it.product?.capColor || '#ad5cb2'} size="sm" />
                        )}
                      </div>
                      <div>
                        <p className="font-bold text-white text-xs">
                          {it.product?.name} ({it.product?.dosage})
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {it.quantity} unidade(s) x R$ {(it.product?.price || 0).toFixed(2).replace('.', ',')}
                        </p>
                      </div>
                    </div>
                    <span className="font-bold text-cyan-300 font-mono">
                      R$ {((it.product?.price || 0) * it.quantity).toFixed(2).replace('.', ',')}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 space-y-1.5 text-xs font-mono">
              <div className="flex justify-between text-slate-400">
                <span>Subtotal:</span>
                <span>R$ {(liveSelectedOrder.subtotal || 0).toFixed(2).replace('.', ',')}</span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>Frete:</span>
                <span>R$ {(liveSelectedOrder.shipping || 0).toFixed(2).replace('.', ',')}</span>
              </div>
              {(liveSelectedOrder.additionalAmount || 0) > 0 && (
                <div className="flex justify-between text-teal-400">
                  <span>Valor Adicional:</span>
                  <span>+ R$ {liveSelectedOrder.additionalAmount!.toFixed(2).replace('.', ',')}</span>
                </div>
              )}
              {(liveSelectedOrder.discount || 0) > 0 && (
                <div className="flex justify-between text-emerald-400">
                  <span>Desconto:</span>
                  <span>- R$ {liveSelectedOrder.discount.toFixed(2).replace('.', ',')}</span>
                </div>
              )}
              <div className="flex justify-between text-white font-bold text-sm pt-1 border-t border-slate-800">
                <span>Total Geral:</span>
                <span className="text-cyan-400">
                  R$ {(liveSelectedOrder.total || 0).toFixed(2).replace('.', ',')}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOrderToPrint(liveSelectedOrder)}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>Imprimir Pedido</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenOrderSummaryModal(liveSelectedOrder)}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Share2 className="w-4 h-4" />
                  <span>Enviar no WhatsApp</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenClearModal(liveSelectedOrder)}
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Edit3 className="w-4 h-4" />
                  <span>Editar Pagamento</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrder(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Re-close Reopened Cash Register Session (Password 8817) */}
      {sessionToReclose && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs animate-in fade-in duration-200">
          <form
            onSubmit={handleConfirmRecloseSession}
            className="relative w-full max-w-md bg-slate-900 border border-amber-500/40 rounded-3xl p-6 text-white shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-400 border border-amber-500/30 flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">Fechar Caixa Novamente</h3>
                <p className="text-xs text-amber-300/80">{sessionToReclose.name}</p>
              </div>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              Esta ação arquiva os <strong>{sessionToReclose.totalOrders} pedidos</strong> (totalizando{' '}
              <strong className="text-cyan-400">
                R$ {sessionToReclose.totalRevenue.toFixed(2).replace('.', ',')}
              </strong>
              ) de volta para a aba <strong>Pedidos Fechados (Caixa)</strong>, mantendo os totais atualizados.
            </p>

            <div className="space-y-1.5 pt-1">
              <label className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                <span>Digite a senha de segurança (8817):</span>
              </label>
              <input
                type="password"
                value={reclosePassword}
                onChange={(e) => {
                  setReclosePassword(e.target.value);
                  setRecloseError(null);
                }}
                placeholder="Digite a senha 8817"
                autoFocus
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 focus:border-amber-400 rounded-xl text-white font-mono text-sm focus:outline-none"
              />
              {recloseError && (
                <p className="text-[11px] text-red-400 font-semibold flex items-center gap-1 mt-1">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{recloseError}</span>
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={isReclosingSession}
                onClick={() => setSessionToReclose(null)}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer transition-colors"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isReclosingSession || !reclosePassword}
                className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-bold text-xs flex items-center gap-2 cursor-pointer transition-all shadow-md shadow-amber-500/20 disabled:opacity-50"
              >
                {isReclosingSession ? 'Fechando Caixa...' : 'Confirmar & Fechar Caixa'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Edit Payment & Clearance */}
      {clearingOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="relative w-full max-w-xl bg-slate-900 border border-slate-700 rounded-2xl sm:rounded-3xl p-5 sm:p-8 text-white shadow-2xl max-h-[92vh] overflow-y-auto">
            <button
              onClick={() => setClearingOrder(null)}
              className="absolute top-4 right-4 p-2 text-slate-400 hover:text-white rounded-full min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 border-b border-slate-800 pb-3 mb-4 pr-10">
              <div className="p-2.5 bg-orange-500/20 text-orange-400 rounded-xl sm:rounded-2xl border border-orange-500/30 shrink-0">
                <Edit3 className="w-5 h-5 sm:w-6 sm:h-6" />
              </div>
              <div>
                <span className="text-[10px] sm:text-xs text-orange-400 font-bold uppercase tracking-wider block">
                  Caixa Reaberto • Baixa Financeira
                </span>
                <h3 className="text-base sm:text-xl font-extrabold font-tech text-white">
                  Editar Valores: {clearingOrder.orderNumber}
                </h3>
              </div>
            </div>

            <form onSubmit={handleConfirmClearReopenedOrder} className="space-y-4 text-xs">
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => handleSetPreset('full')}
                  className="py-1.5 px-2 rounded-xl bg-emerald-950/60 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/30 text-xs font-bold cursor-pointer"
                >
                  ⚡ Quitar 100%
                </button>
                <button
                  type="button"
                  onClick={() => handleSetPreset('half')}
                  className="py-1.5 px-2 rounded-xl bg-amber-950/60 hover:bg-amber-500 text-amber-300 hover:text-slate-950 border border-amber-500/30 text-xs font-bold cursor-pointer"
                >
                  ⚡ 50% / 50%
                </button>
                <button
                  type="button"
                  onClick={() => handleSetPreset('none')}
                  className="py-1.5 px-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 text-xs font-bold cursor-pointer"
                >
                  ⚡ 100% Pendente
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 bg-slate-950/70 border border-slate-800 rounded-2xl">
                <div>
                  <label className="block text-emerald-400 font-bold mb-1">Valor Já Pago (R$)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max={clearingOrder.total || 999999}
                    required
                    value={clearPaidAmount}
                    onChange={(e) => handlePaidChange(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-900 border border-emerald-500/40 rounded-xl text-white font-mono font-bold text-sm focus:outline-none focus:border-emerald-400"
                  />
                </div>

                <div>
                  <label className="block text-amber-400 font-bold mb-1">Falta Pagar (R$)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max={clearingOrder.total || 999999}
                    required
                    value={clearRemainingAmount}
                    onChange={(e) => handleRemainingChange(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-900 border border-amber-500/40 rounded-xl text-white font-mono font-bold text-sm focus:outline-none focus:border-amber-400"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Status Financeiro *</label>
                  <select
                    value={clearStatus}
                    onChange={(e) => setClearStatus(e.target.value as OrderStatus)}
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-white font-semibold focus:outline-none focus:border-orange-400"
                  >
                    <option value="Pago">Pago (Totalmente Quitado)</option>
                    <option value="Pago Parcial">Pago Parcial (Saldo em Aberto)</option>
                    <option value="Pendente">Pendente</option>
                    <option value="Em Separação">Em Separação</option>
                    <option value="Enviado">Enviado</option>
                    <option value="Entregue">Entregue</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Vencimento do Saldo</label>
                  <input
                    type="date"
                    value={clearDueDate}
                    onChange={(e) => setClearDueDate(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-white focus:outline-none focus:border-orange-400"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Operador</label>
                  <input
                    type="text"
                    value={clearOperator}
                    onChange={(e) => setClearOperator(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-white focus:outline-none focus:border-orange-400"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Observações</label>
                  <input
                    type="text"
                    value={clearNotes}
                    onChange={(e) => setClearNotes(e.target.value)}
                    placeholder="Ex: Pagamento ajustado após reabertura"
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-white focus:outline-none focus:border-orange-400"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setClearingOrder(null)}
                  className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isClearingOrder}
                  className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-400 hover:to-amber-400 text-slate-950 font-bold flex items-center gap-2 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{isClearingOrder ? 'Salvando...' : 'Salvar Baixa'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Delete Order Confirmation */}
      {orderToDelete && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs animate-in fade-in duration-200">
          <div
            className="relative w-full max-w-md bg-slate-900 border border-red-500/40 rounded-3xl p-6 text-white shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-500/20 text-red-400 border border-red-500/30 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">Excluir Pedido {orderToDelete.orderNumber}?</h3>
                <p className="text-xs text-red-300/80">{orderToDelete.reopenedSessionName || 'Caixa Reaberto'}</p>
              </div>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              O pedido do cliente <strong>{orderToDelete.customer?.name}</strong> no valor de{' '}
              <strong className="text-cyan-400">R$ {(orderToDelete.total || 0).toFixed(2).replace('.', ',')}</strong>{' '}
              será <strong className="text-red-400">excluído definitivamente</strong>. Esta ação não pode ser desfeita.
            </p>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={isDeletingOrder}
                onClick={() => setOrderToDelete(null)}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeletingOrder}
                onClick={handleConfirmDeleteOrder}
                className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white font-bold text-xs flex items-center gap-2 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isDeletingOrder ? 'Excluindo...' : 'Sim, Excluir Pedido'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: WhatsApp Order Summary */}
      {summaryOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="relative w-full max-w-xl bg-slate-900 border border-slate-700 rounded-2xl sm:rounded-3xl p-5 sm:p-7 text-white shadow-2xl max-h-[92vh] overflow-y-auto">
            <button
              onClick={() => setSummaryOrder(null)}
              className="absolute top-4 right-4 p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-full min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 border-b border-slate-800 pb-3 mb-4 pr-10">
              <div className="p-2.5 bg-emerald-500/20 text-emerald-400 rounded-xl sm:rounded-2xl border border-emerald-500/30 shrink-0">
                <Share2 className="w-5 h-5 sm:w-6 sm:h-6" />
              </div>
              <div>
                <span className="text-[10px] sm:text-xs text-emerald-400 font-bold uppercase tracking-wider block">
                  Caixa Reaberto • Relatório Individual
                </span>
                <h3 className="text-base sm:text-xl font-extrabold font-tech text-white">
                  Relatório do Pedido: {summaryOrder.orderNumber}
                </h3>
              </div>
            </div>

            <div className="space-y-4 text-xs">
              <div className="p-3.5 bg-slate-950 rounded-xl border border-slate-800 space-y-2">
                <label className="text-slate-200 font-bold text-xs flex items-center gap-1.5">
                  <Phone className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Número de WhatsApp:</span>
                </label>
                <input
                  type="text"
                  value={summaryWhatsAppPhone}
                  onChange={(e) => setSummaryWhatsAppPhone(e.target.value)}
                  placeholder="Ex: (11) 99999-9999"
                  className="w-full px-3.5 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-white text-xs focus:outline-none focus:border-cyan-500 font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-300 font-bold text-xs">Prévia do Resumo:</span>
                  <button
                    type="button"
                    onClick={handleCopyOrderSummary}
                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                  >
                    {summaryCopied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{summaryCopied ? 'Copiado!' : 'Copiar'}</span>
                  </button>
                </div>
                <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-xl text-slate-300 font-mono text-[11px] leading-relaxed max-h-60 overflow-y-auto whitespace-pre-wrap">
                  {generateOrderSummaryText(summaryOrder)}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setSummaryOrder(null)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-slate-700 text-slate-300 hover:text-white cursor-pointer text-xs font-bold"
                >
                  Fechar
                </button>
                <button
                  type="button"
                  onClick={handleSendOrderWhatsApp}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-extrabold text-xs cursor-pointer flex items-center justify-center gap-2"
                >
                  <Send className="w-4 h-4" />
                  <span>Enviar no WhatsApp</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Print Report Modal */}
      {isPrintReportModalOpen && (
        <ReportPrintModal
          title={`Caixa Reaberto: ${activeSessionDetails?.name || 'Todos os Caixas Reabertos'}`}
          subtitle={`Total de ${filteredOrders.length} pedidos`}
          onClose={() => setIsPrintReportModalOpen(false)}
          generateHtml={(format) =>
            buildClosedOrdersReportHtml(
              {
                storeSettings,
                printedBy: currentUser?.name,
                sessionTitle: activeSessionDetails?.name || 'Todos os Caixas Reabertos',
                session: activeSessionDetails,
                orders: filteredOrders,
                totals: {
                  totalRevenue: metrics.totalRevenue,
                  totalPaid: metrics.totalPaid,
                  totalPending: metrics.totalPending,
                  ordersCount: metrics.totalOrders,
                  paymentMethodsBreakdown: metrics.paymentMethodsMap,
                },
              },
              format
            )
          }
        />
      )}

      {/* Thermal Individual Order Print Modal */}
      {orderToPrint && <ThermalPrintModal order={orderToPrint} onClose={() => setOrderToPrint(null)} />}
    </div>
  );
};
