import * as XLSX from 'xlsx';
import { Order, Product } from '../types';

export interface ExportSalesReportOptions {
  orders: Order[];
  rankedProducts: Array<{
    name: string;
    dosage?: string;
    category?: string;
    qtySold: number;
    qtyConfirmed?: number;
    qtyPending?: number;
    qtyCancelled?: number;
    ordersCount?: number;
    currentStock?: number;
    totalRevenue: number;
  }>;
  metrics: {
    totalRevenue: number;
    totalPaid: number;
    totalPendingBalance: number;
    ordersCount: number;
    totalUnitsSold: number;
    averageTicket: number;
    totalDiscounts: number;
    totalShipping: number;
    paymentMethodsBreakdown?: Record<string, { count: number; total: number }>;
  };
  timeFilterLabel: string;
  statusFilterLabel: string;
  storeName?: string;
}

/**
 * Formats a currency value for display in TXT or raw number for Excel
 */
export function formatCurrency(value: number): string {
  return (value || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
  });
}

/**
 * Formats an order address to a readable string
 */
function formatOrderAddress(order: Order): string {
  if (!order.address) return '—';
  const { street, number, complement, neighborhood, city, state, zipCode } = order.address;
  const parts: string[] = [];
  if (street) {
    parts.push(number ? `${street}, ${number}` : street);
  }
  if (complement) parts.push(complement);
  if (neighborhood) parts.push(neighborhood);
  if (city || state) parts.push(`${city || ''}${state ? `/${state}` : ''}`);
  if (zipCode) parts.push(`CEP: ${zipCode}`);
  return parts.length > 0 ? parts.join(' - ') : '—';
}

/**
 * Generates and triggers download of Excel (.xlsx) sales report with multiple worksheets
 */
export function exportSalesReportToExcel(options: ExportSalesReportOptions) {
  const {
    orders,
    rankedProducts,
    metrics,
    timeFilterLabel,
    statusFilterLabel,
    storeName = 'Glow Imports Farma',
  } = options;

  const wb = XLSX.utils.book_new();
  const dateStr = new Date().toLocaleDateString('pt-BR').replace(/\//g, '-');
  const timeStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }).replace(':', 'h');

  // =========================================================================
  // ABA 1: RESUMO EXECUTIVO & FINANCEIRO
  // =========================================================================
  const summaryAoa: any[][] = [
    [storeName.toUpperCase() + ' - RELATÓRIO EXECUTIVO DE VENDAS'],
    ['Emitido em:', `${new Date().toLocaleDateString('pt-BR')} às ${new Date().toLocaleTimeString('pt-BR')}`],
    ['Período Selecionado:', timeFilterLabel],
    ['Filtro de Status:', statusFilterLabel],
    [''],
    ['MÉTRICA', 'VALOR CONSOLIDADO'],
    ['Total de Pedidos Realizados', metrics.ordersCount],
    ['Faturamento Total Bruto', metrics.totalRevenue],
    ['Total Efetivamente Pago / Quitado', metrics.totalPaid],
    ['Saldo a Receber / Pendente', metrics.totalPendingBalance],
    ['Total de Unidades / Frascos Vendidos', metrics.totalUnitsSold],
    ['Ticket Médio por Pedido', metrics.averageTicket],
    ['Total de Descontos Concedidos', metrics.totalDiscounts],
    ['Total de Fretes Cobrados', metrics.totalShipping],
    [''],
    ['FORMAS DE PAGAMENTO UTILIZADAS', 'QTD PEDIDOS', 'TOTAL (R$)'],
  ];

  if (metrics.paymentMethodsBreakdown) {
    Object.entries(metrics.paymentMethodsBreakdown).forEach(([method, data]) => {
      summaryAoa.push([method, data.count, data.total]);
    });
  } else {
    const payMap: Record<string, { count: number; total: number }> = {};
    orders.forEach((o) => {
      const pm = o.paymentMethod || 'A Combinar';
      if (!payMap[pm]) payMap[pm] = { count: 0, total: 0 };
      payMap[pm].count += 1;
      payMap[pm].total += o.total || 0;
    });
    Object.entries(payMap).forEach(([method, data]) => {
      summaryAoa.push([method, data.count, data.total]);
    });
  }

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryAoa);
  wsSummary['!cols'] = [{ wch: 35 }, { wch: 25 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Resumo Executivo');

  // =========================================================================
  // ABA 2: RANKING COMPLETO DE PRODUTOS VENDIDOS
  // =========================================================================
  const totalUnits = metrics.totalUnitsSold > 0 ? metrics.totalUnitsSold : 1;
  const productsRows = rankedProducts.map((p, idx) => {
    const unitPrice = p.qtySold > 0 ? p.totalRevenue / p.qtySold : 0;
    const sharePct = ((p.qtySold / totalUnits) * 100).toFixed(1) + '%';
    return {
      'Posição': `${idx + 1}º`,
      'Nome do Produto / Peptídeo': p.name,
      'Dosagem': p.dosage || 'Padrão',
      'Categoria': p.category || 'Peptídeos',
      'Qtd Total (un.)': p.qtySold,
      'Qtd Confirmada (un.)': p.qtyConfirmed ?? p.qtySold,
      'Qtd Pendente (un.)': p.qtyPending ?? 0,
      'Qtd Cancelada (un.)': p.qtyCancelled ?? 0,
      'Nº Pedidos': p.ordersCount ?? '—',
      'Estoque Atual (un.)': p.currentStock !== undefined ? p.currentStock : '—',
      'Preço Médio (R$)': Number(unitPrice.toFixed(2)),
      'Faturamento Total (R$)': Number(p.totalRevenue.toFixed(2)),
      '% do Volume Vendido': sharePct,
    };
  });

  const wsProducts = XLSX.utils.json_to_sheet(productsRows);
  wsProducts['!cols'] = [
    { wch: 8 },
    { wch: 35 },
    { wch: 15 },
    { wch: 18 },
    { wch: 16 },
    { wch: 20 },
    { wch: 18 },
    { wch: 18 },
    { wch: 12 },
    { wch: 18 },
    { wch: 18 },
    { wch: 22 },
    { wch: 20 },
  ];
  XLSX.utils.book_append_sheet(wb, wsProducts, 'Produtos Vendidos');

  // =========================================================================
  // ABA 3: RELAÇÃO COMPLETA DE PEDIDOS DETALHADOS
  // =========================================================================
  const ordersRows = orders.map((o) => {
    const itemsDescription = (o.items || [])
      .map((item) => {
        const pName = item.product?.name || 'Produto';
        const pDosage = item.product?.dosage ? ` (${item.product.dosage})` : '';
        const qty = item.quantity || 1;
        return `${pName}${pDosage} x${qty}`;
      })
      .join('; ');

    const itemsQty = (o.items || []).reduce((acc, it) => acc + (it.quantity || 1), 0);
    const orderDate = o.createdAt
      ? new Date(o.createdAt).toLocaleString('pt-BR')
      : 'Não informada';

    const paidVal = o.paidAmount !== undefined
      ? o.paidAmount
      : (['Pago', 'Enviado', 'Entregue'].includes(o.status) ? o.total : 0);
    const pendingVal = o.remainingAmount !== undefined
      ? o.remainingAmount
      : Math.max(0, (o.total || 0) - paidVal);

    return {
      'Nº Pedido': o.orderNumber || o.id,
      'Data e Hora': orderDate,
      'Status': o.status,
      'Cliente': o.customer?.name || 'Cliente',
      'Telefone': o.customer?.phone || '',
      'E-mail': o.customer?.email || '',
      'CPF': o.customer?.cpf || '',
      'Produtos / Itens': itemsDescription,
      'Qtd Itens': itemsQty,
      'Subtotal (R$)': Number((o.subtotal || o.total || 0).toFixed(2)),
      'Frete (R$)': Number((o.shipping || 0).toFixed(2)),
      'Desconto (R$)': Number((o.discount || 0).toFixed(2)),
      'Valor Total (R$)': Number((o.total || 0).toFixed(2)),
      'Valor Pago (R$)': Number((paidVal || 0).toFixed(2)),
      'Saldo a Receber (R$)': Number((pendingVal || 0).toFixed(2)),
      'Forma de Pagamento': o.paymentMethod || 'PIX',
      'Código de Rastreio': o.trackingCode || '—',
      'Endereço Completo': formatOrderAddress(o),
      'Cidade': o.address?.city || '—',
      'UF': o.address?.state || '—',
      'Baixado por': o.clearedBy || '—',
      'Data da Baixa': o.clearedManuallyAt ? new Date(o.clearedManuallyAt).toLocaleString('pt-BR') : '—',
    };
  });

  const wsOrders = XLSX.utils.json_to_sheet(ordersRows);
  wsOrders['!cols'] = [
    { wch: 14 }, // Nº Pedido
    { wch: 20 }, // Data
    { wch: 16 }, // Status
    { wch: 28 }, // Cliente
    { wch: 18 }, // Telefone
    { wch: 26 }, // Email
    { wch: 16 }, // CPF
    { wch: 45 }, // Produtos
    { wch: 10 }, // Qtd
    { wch: 14 }, // Subtotal
    { wch: 12 }, // Frete
    { wch: 14 }, // Desconto
    { wch: 16 }, // Total
    { wch: 14 }, // Pago
    { wch: 18 }, // Saldo
    { wch: 20 }, // Pagamento
    { wch: 18 }, // Rastreio
    { wch: 40 }, // Endereço
    { wch: 20 }, // Cidade
    { wch: 6 },  // UF
    { wch: 22 }, // Baixado por
    { wch: 20 }, // Data Baixa
  ];
  XLSX.utils.book_append_sheet(wb, wsOrders, 'Relação de Pedidos');

  // =========================================================================
  // ABA 4: CLIENTES & COMPRADORES
  // =========================================================================
  const clientMap = new Map<
    string,
    {
      name: string;
      phone: string;
      email: string;
      cpf: string;
      city: string;
      state: string;
      ordersCount: number;
      totalSpent: number;
      lastOrderDate: string;
    }
  >();

  orders.forEach((o) => {
    const key = (o.customer?.name || 'Cliente').trim().toLowerCase();
    const existing = clientMap.get(key) || {
      name: o.customer?.name || 'Cliente',
      phone: o.customer?.phone || '',
      email: o.customer?.email || '',
      cpf: o.customer?.cpf || '',
      city: o.address?.city || '',
      state: o.address?.state || '',
      ordersCount: 0,
      totalSpent: 0,
      lastOrderDate: o.createdAt || '',
    };
    existing.ordersCount += 1;
    existing.totalSpent += o.total || 0;
    if (o.createdAt && (!existing.lastOrderDate || new Date(o.createdAt) > new Date(existing.lastOrderDate))) {
      existing.lastOrderDate = o.createdAt;
    }
    clientMap.set(key, existing);
  });

  const clientsRows = Array.from(clientMap.values())
    .sort((a, b) => b.totalSpent - a.totalSpent)
    .map((c, idx) => ({
      'Ranking': `${idx + 1}º`,
      'Cliente': c.name,
      'Telefone': c.phone || '—',
      'E-mail': c.email || '—',
      'CPF': c.cpf || '—',
      'Cidade / UF': c.city ? `${c.city} - ${c.state || ''}` : '—',
      'Qtd Pedidos': c.ordersCount,
      'Total Comprado (R$)': Number(c.totalSpent.toFixed(2)),
      'Ticket Médio (R$)': Number((c.totalSpent / c.ordersCount).toFixed(2)),
      'Última Compra': c.lastOrderDate ? new Date(c.lastOrderDate).toLocaleDateString('pt-BR') : '—',
    }));

  const wsClients = XLSX.utils.json_to_sheet(clientsRows);
  wsClients['!cols'] = [
    { wch: 8 },
    { wch: 30 },
    { wch: 18 },
    { wch: 28 },
    { wch: 16 },
    { wch: 22 },
    { wch: 12 },
    { wch: 18 },
    { wch: 16 },
    { wch: 14 },
  ];
  XLSX.utils.book_append_sheet(wb, wsClients, 'Clientes');

  const safePeriod = timeFilterLabel.toLowerCase().replace(/[^a-z0-9]/g, '_');
  const filename = `relatorio_vendas_completo_${safePeriod}_${dateStr}_${timeStr}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

/**
 * Generates and triggers download of clean TXT sales report with full details
 */
export function exportSalesReportToTxt(options: ExportSalesReportOptions) {
  const {
    orders,
    rankedProducts,
    metrics,
    timeFilterLabel,
    statusFilterLabel,
    storeName = 'Glow Imports Farma',
  } = options;

  const nowFormatted = new Date().toLocaleString('pt-BR');
  const line = '═'.repeat(80);
  const subline = '─'.repeat(80);

  let text = '';
  text += `${line}\n`;
  text += `                     ${storeName.toUpperCase()}\n`;
  text += `                RELATÓRIO COMPLETO DE VENDAS & PEDIDOS\n`;
  text += `${line}\n`;
  text += `Data de Emissão:     ${nowFormatted}\n`;
  text += `Período Analisado:   ${timeFilterLabel}\n`;
  text += `Filtro de Status:    ${statusFilterLabel}\n`;
  text += `Total de Pedidos:    ${orders.length} pedidos\n`;
  text += `Total de Produtos:   ${rankedProducts.length} itens distintos vendidos\n`;
  text += `${line}\n\n`;

  // 1. RESUMO EXECUTIVO
  text += `1. RESUMO EXECUTIVO & FINANCEIRO\n`;
  text += `${subline}\n`;
  text += `• Faturamento Bruto Total:       ${formatCurrency(metrics.totalRevenue)}\n`;
  text += `• Total Efetivamente Pago:       ${formatCurrency(metrics.totalPaid)}\n`;
  text += `• Saldo Pendente a Receber:      ${formatCurrency(metrics.totalPendingBalance)}\n`;
  text += `• Total de Pedidos Faturados:    ${metrics.ordersCount} pedidos\n`;
  text += `• Volume Total de Itens:         ${metrics.totalUnitsSold} unidades\n`;
  text += `• Ticket Médio por Pedido:       ${formatCurrency(metrics.averageTicket)}\n`;
  text += `• Total de Descontos Aplicados:  ${formatCurrency(metrics.totalDiscounts)}\n`;
  text += `• Total de Fretes Cobrados:      ${formatCurrency(metrics.totalShipping)}\n\n`;

  // Formas de Pagamento
  text += `Formas de Pagamento:\n`;
  const payMap: Record<string, { count: number; total: number }> = {};
  orders.forEach((o) => {
    const pm = o.paymentMethod || 'A Combinar';
    if (!payMap[pm]) payMap[pm] = { count: 0, total: 0 };
    payMap[pm].count += 1;
    payMap[pm].total += o.total || 0;
  });
  Object.entries(payMap).forEach(([method, data]) => {
    text += `  - ${method.padEnd(25)}: ${data.count.toString().padStart(3)} pedido(s) • ${formatCurrency(data.total)}\n`;
  });
  text += `\n${subline}\n\n`;

  // 2. RANKING DE PRODUTOS VENDIDOS
  text += `2. RANKING DE PRODUTOS VENDIDOS (${rankedProducts.length} ITENS NO PERÍODO)\n`;
  text += `${subline}\n`;
  if (rankedProducts.length === 0) {
    text += `Nenhum produto computado no período selecionado.\n`;
  } else {
    rankedProducts.forEach((prod, idx) => {
      const pos = `${idx + 1}º`.padStart(4);
      const dosageStr = prod.dosage ? ` (${prod.dosage})` : '';
      const totalUnits = metrics.totalUnitsSold > 0 ? metrics.totalUnitsSold : 1;
      const pct = ((prod.qtySold / totalUnits) * 100).toFixed(1);
      const unitPrice = prod.qtySold > 0 ? prod.totalRevenue / prod.qtySold : 0;

      const statusParts: string[] = [];
      if ((prod.qtyPending ?? 0) > 0 || (prod.qtyCancelled ?? 0) > 0) {
        statusParts.push(`Conf: ${prod.qtyConfirmed ?? 0}`);
        if ((prod.qtyPending ?? 0) > 0) statusParts.push(`Pend: ${prod.qtyPending}`);
        if ((prod.qtyCancelled ?? 0) > 0) statusParts.push(`Canc: ${prod.qtyCancelled}`);
      }
      const breakdownStr = statusParts.length > 0 ? ` [${statusParts.join(' | ')}]` : '';

      text += `${pos} ${prod.name}${dosageStr}\n`;
      text += `     Quantidade: ${prod.qtySold} un. (${pct}% do volume)${breakdownStr} | Preço Médio: ${formatCurrency(unitPrice)} | Receita: ${formatCurrency(prod.totalRevenue)}\n`;
    });
  }
  text += `\n${subline}\n\n`;

  // 3. RELAÇÃO COMPLETA DE PEDIDOS
  text += `3. RELAÇÃO COMPLETA DE PEDIDOS (${orders.length} PEDIDOS)\n`;
  text += `${subline}\n`;
  if (orders.length === 0) {
    text += `Nenhum pedido encontrado para os filtros selecionados.\n`;
  } else {
    orders.forEach((o, idx) => {
      const orderDate = o.createdAt ? new Date(o.createdAt).toLocaleString('pt-BR') : 'Data não informada';
      const client = o.customer?.name || 'Cliente';
      const phone = o.customer?.phone || 'Sem telefone';
      const email = o.customer?.email ? ` | Email: ${o.customer.email}` : '';
      const cpf = o.customer?.cpf ? ` | CPF: ${o.customer.cpf}` : '';
      const paid = o.paidAmount !== undefined
        ? o.paidAmount
        : (['Pago', 'Enviado', 'Entregue'].includes(o.status) ? o.total : 0);
      const pending = o.remainingAmount !== undefined
        ? o.remainingAmount
        : Math.max(0, (o.total || 0) - (paid || 0));

      text += `[${idx + 1}] PEDIDO ${o.orderNumber || o.id} - ${orderDate} - STATUS: ${o.status.toUpperCase()}\n`;
      text += `    Cliente:    ${client} | Tel: ${phone}${email}${cpf}\n`;

      // Itens
      text += `    Itens:      `;
      if (o.items && o.items.length > 0) {
        const itemStrs = o.items.map((it) => {
          const name = it.product?.name || 'Produto';
          const dosage = it.product?.dosage ? ` (${it.product.dosage})` : '';
          const qty = it.quantity || 1;
          const price = (it.product?.price || 0) * qty;
          return `${qty}x ${name}${dosage} [${formatCurrency(price)}]`;
        });
        text += itemStrs.join(', ') + '\n';
      } else {
        text += `Nenhum item listado\n`;
      }

      text += `    Financeiro: Total: ${formatCurrency(o.total || 0)} | Pago: ${formatCurrency(paid || 0)} | Saldo: ${formatCurrency(pending)} | Pagto: ${o.paymentMethod || 'PIX'}\n`;

      if (o.trackingCode) {
        text += `    Logística:  Rastreio: ${o.trackingCode}\n`;
      }

      const addressStr = formatOrderAddress(o);
      if (addressStr !== '—') {
        text += `    Endereço:   ${addressStr}\n`;
      }

      if (o.clearedBy || o.clearedManuallyAt) {
        text += `    Baixa:      Operador: ${o.clearedBy || 'Sistema'}${o.clearedManuallyAt ? ` em ${new Date(o.clearedManuallyAt).toLocaleString('pt-BR')}` : ''}\n`;
      }

      text += `    ────────────────────────────────────────────────────────────────────\n`;
    });
  }
  text += `\n${subline}\n\n`;

  // 4. TOP CLIENTES
  text += `4. CLIENTES COM MAIOR VOLUME DE COMPRAS\n`;
  text += `${subline}\n`;
  const clientMap = new Map<string, { name: string; phone: string; count: number; total: number }>();
  orders.forEach((o) => {
    const key = (o.customer?.name || 'Cliente').trim().toLowerCase();
    const existing = clientMap.get(key) || {
      name: o.customer?.name || 'Cliente',
      phone: o.customer?.phone || '',
      count: 0,
      total: 0,
    };
    existing.count += 1;
    existing.total += o.total || 0;
    clientMap.set(key, existing);
  });

  const sortedClients = Array.from(clientMap.values()).sort((a, b) => b.total - a.total);
  sortedClients.slice(0, 30).forEach((c, idx) => {
    const pos = `${idx + 1}º`.padStart(4);
    const phoneStr = c.phone ? ` (${c.phone})` : '';
    text += `${pos} ${c.name}${phoneStr} — ${c.count} pedido(s) • Total: ${formatCurrency(c.total)}\n`;
  });

  text += `\n${line}\n`;
  text += `                FIM DO RELATÓRIO - ${storeName.toUpperCase()}\n`;
  text += `${line}\n`;

  // Trigger download with UTF-8 BOM so Windows Notepad and all editors open accents flawlessly
  const bom = '\uFEFF';
  const blob = new Blob([bom + text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const safePeriod = timeFilterLabel.toLowerCase().replace(/[^a-z0-9]/g, '_');
  const dateStr = new Date().toLocaleDateString('pt-BR').replace(/\//g, '-');
  const filename = `relatorio_vendas_completo_${safePeriod}_${dateStr}.txt`;

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  return filename;
}

/**
 * Export a direct list of orders to an Excel file (.xlsx)
 */
export function exportOrdersListToExcel(
  orders: Order[],
  title: string = 'Pedidos',
  storeName: string = 'Glow Imports Farma'
) {
  const wb = XLSX.utils.book_new();
  const dateStr = new Date().toLocaleDateString('pt-BR').replace(/\//g, '-');
  const timeStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }).replace(':', 'h');

  const ordersRows = orders.map((o) => {
    const itemsDescription = (o.items || [])
      .map((item) => {
        const pName = item.product?.name || 'Produto';
        const pDosage = item.product?.dosage ? ` (${item.product.dosage})` : '';
        const qty = item.quantity || 1;
        return `${pName}${pDosage} x${qty}`;
      })
      .join('; ');

    const itemsQty = (o.items || []).reduce((acc, it) => acc + (it.quantity || 1), 0);
    const orderDate = o.createdAt
      ? new Date(o.createdAt).toLocaleString('pt-BR')
      : 'Não informada';

    const paidVal = o.paidAmount !== undefined
      ? o.paidAmount
      : (['Pago', 'Enviado', 'Entregue'].includes(o.status) ? o.total : 0);
    const pendingVal = o.remainingAmount !== undefined
      ? o.remainingAmount
      : Math.max(0, (o.total || 0) - paidVal);

    return {
      'Nº Pedido': o.orderNumber || o.id,
      'Data e Hora': orderDate,
      'Status': o.status,
      'Cliente': o.customer?.name || 'Cliente',
      'Telefone': o.customer?.phone || '',
      'E-mail': o.customer?.email || '',
      'CPF': o.customer?.cpf || '',
      'Produtos / Itens': itemsDescription,
      'Qtd Itens': itemsQty,
      'Subtotal (R$)': Number((o.subtotal || o.total || 0).toFixed(2)),
      'Frete (R$)': Number((o.shipping || 0).toFixed(2)),
      'Desconto (R$)': Number((o.discount || 0).toFixed(2)),
      'Valor Total (R$)': Number((o.total || 0).toFixed(2)),
      'Valor Pago (R$)': Number((paidVal || 0).toFixed(2)),
      'Saldo a Receber (R$)': Number((pendingVal || 0).toFixed(2)),
      'Forma de Pagamento': o.paymentMethod || 'PIX',
      'Código de Rastreio': o.trackingCode || '—',
      'Endereço Completo': formatOrderAddress(o),
      'Cidade': o.address?.city || '—',
      'UF': o.address?.state || '—',
      'Baixado por': o.clearedBy || '—',
      'Data da Baixa': o.clearedManuallyAt ? new Date(o.clearedManuallyAt).toLocaleString('pt-BR') : '—',
    };
  });

  const ws = XLSX.utils.json_to_sheet(ordersRows);
  ws['!cols'] = [
    { wch: 14 },
    { wch: 20 },
    { wch: 16 },
    { wch: 28 },
    { wch: 18 },
    { wch: 26 },
    { wch: 16 },
    { wch: 45 },
    { wch: 10 },
    { wch: 14 },
    { wch: 12 },
    { wch: 14 },
    { wch: 16 },
    { wch: 14 },
    { wch: 18 },
    { wch: 20 },
    { wch: 18 },
    { wch: 40 },
    { wch: 20 },
    { wch: 6 },
    { wch: 22 },
    { wch: 20 },
  ];

  XLSX.utils.book_append_sheet(wb, ws, 'Pedidos');
  const safeTitle = title.toLowerCase().replace(/[^a-z0-9]/g, '_');
  const filename = `pedidos_${safeTitle}_${dateStr}_${timeStr}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

/**
 * Export a direct list of orders to a clean TXT file (.txt)
 */
export function exportOrdersListToTxt(
  orders: Order[],
  title: string = 'Pedidos',
  storeName: string = 'Glow Imports Farma'
) {
  const line = '═'.repeat(80);
  const subline = '─'.repeat(80);
  let text = '';
  text += `${line}\n`;
  text += `                     ${storeName.toUpperCase()}\n`;
  text += `                     RELAÇÃO DE PEDIDOS (${title.toUpperCase()})\n`;
  text += `${line}\n`;
  text += `Emissão: ${new Date().toLocaleString('pt-BR')}\n`;
  text += `Total de Pedidos: ${orders.length}\n`;
  text += `${subline}\n\n`;

  orders.forEach((o, idx) => {
    const orderDate = o.createdAt ? new Date(o.createdAt).toLocaleString('pt-BR') : 'Data não informada';
    const client = o.customer?.name || 'Cliente';
    const phone = o.customer?.phone || 'Sem telefone';
    const email = o.customer?.email ? ` | Email: ${o.customer.email}` : '';
    const cpf = o.customer?.cpf ? ` | CPF: ${o.customer.cpf}` : '';
    const paid = o.paidAmount !== undefined
      ? o.paidAmount
      : (['Pago', 'Enviado', 'Entregue'].includes(o.status) ? o.total : 0);
    const pending = o.remainingAmount !== undefined
      ? o.remainingAmount
      : Math.max(0, (o.total || 0) - (paid || 0));

    text += `[${idx + 1}] PEDIDO ${o.orderNumber || o.id} - ${orderDate} - STATUS: ${o.status.toUpperCase()}\n`;
    text += `    Cliente:    ${client} | Tel: ${phone}${email}${cpf}\n`;

    text += `    Produtos:   `;
    if (o.items && o.items.length > 0) {
      const itemStrs = o.items.map((it) => {
        const name = it.product?.name || 'Produto';
        const dosage = it.product?.dosage ? ` (${it.product.dosage})` : '';
        const qty = it.quantity || 1;
        const price = (it.product?.price || 0) * qty;
        return `${qty}x ${name}${dosage} [${formatCurrency(price)}]`;
      });
      text += itemStrs.join(', ') + '\n';
    } else {
      text += `Nenhum item listado\n`;
    }

    text += `    Financeiro: Total: ${formatCurrency(o.total || 0)} | Pago: ${formatCurrency(paid || 0)} | Saldo: ${formatCurrency(pending)} | Pagto: ${o.paymentMethod || 'PIX'}\n`;

    if (o.trackingCode) {
      text += `    Logística:  Rastreio: ${o.trackingCode}\n`;
    }

    const addressStr = formatOrderAddress(o);
    if (addressStr !== '—') {
      text += `    Endereço:   ${addressStr}\n`;
    }

    if (o.clearedBy || o.clearedManuallyAt) {
      text += `    Baixa:      Operador: ${o.clearedBy || 'Sistema'}${o.clearedManuallyAt ? ` em ${new Date(o.clearedManuallyAt).toLocaleString('pt-BR')}` : ''}\n`;
    }

    text += `    ────────────────────────────────────────────────────────────────────\n`;
  });

  text += `\n${line}\n`;
  text += `                     FIM DA LISTA DE PEDIDOS\n`;
  text += `${line}\n`;

  const bom = '\uFEFF';
  const blob = new Blob([bom + text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const safeTitle = title.toLowerCase().replace(/[^a-z0-9]/g, '_');
  const dateStr = new Date().toLocaleDateString('pt-BR').replace(/\//g, '-');
  const filename = `pedidos_${safeTitle}_${dateStr}.txt`;

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  return filename;
}

export interface ExportCashFlowOptions {
  periodLabel: string;
  storeName?: string;
  metrics: {
    totalSalesRevenue: number;
    totalExtraIncome: number;
    totalExpenses: number;
    netCashBalance: number;
    ordersCount: number;
    paidOrdersCount: number;
    averageTicket: number;
  };
  expenses: Array<{
    id: string;
    date: string;
    category: string;
    description: string;
    amount: number;
    paymentMethod?: string;
    notes?: string;
  }>;
  transactions: Array<{
    id: string;
    date: string;
    type: 'ENTRADA' | 'SAIDA';
    category: string;
    description: string;
    amount: number;
    paymentMethod?: string;
  }>;
  expensesByCategory: Record<string, number>;
}

/**
 * Exports complete Cash Flow and Expenses Report to Excel
 */
export function exportCashFlowToExcel(options: ExportCashFlowOptions) {
  const {
    periodLabel,
    storeName = 'Glow Imports Farma',
    metrics,
    expenses,
    transactions,
    expensesByCategory,
  } = options;

  const wb = XLSX.utils.book_new();
  const dateStr = new Date().toLocaleDateString('pt-BR').replace(/\//g, '-');

  // Sheet 1: Resumo do Caixa
  const summaryAoa: any[][] = [
    [`${storeName.toUpperCase()} - CONTROLE DE CAIXA & FLUXO FINANCEIRO`],
    ['Emitido em:', `${new Date().toLocaleDateString('pt-BR')} às ${new Date().toLocaleTimeString('pt-BR')}`],
    ['Período:', periodLabel],
    [''],
    ['INDICADOR DE CAIXA', 'VALOR (R$)'],
    ['(+) Faturamento Total de Vendas', metrics.totalSalesRevenue],
    ['(+) Outras Entradas / Aportes', metrics.totalExtraIncome],
    ['(=) TOTAL DE ENTRADAS EM CAIXA', metrics.totalSalesRevenue + metrics.totalExtraIncome],
    ['(-) TOTAL DE DESPESAS / SAÍDAS', metrics.totalExpenses],
    ['(=) SALDO LÍQUIDO DO CAIXA', metrics.netCashBalance],
    [''],
    ['Total de Pedidos Faturados', metrics.paidOrdersCount],
    ['Ticket Médio de Vendas', metrics.averageTicket],
    [''],
    ['DESPESAS POR CATEGORIA', 'VALOR TOTAL (R$)', '% DO TOTAL'],
  ];

  const totalExp = metrics.totalExpenses || 1;
  Object.entries(expensesByCategory).forEach(([cat, val]) => {
    const pct = ((val / totalExp) * 100).toFixed(1) + '%';
    summaryAoa.push([cat, val, pct]);
  });

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryAoa);
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Resumo do Caixa');

  // Sheet 2: Despesas Detalhadas
  const expensesAoa: any[][] = [
    ['Data', 'Categoria', 'Descrição / Fornecedor', 'Forma de Pagamento', 'Valor (R$)', 'Observações'],
  ];
  expenses.forEach((e) => {
    expensesAoa.push([
      new Date(e.date).toLocaleDateString('pt-BR'),
      e.category || 'Geral',
      e.description || '—',
      e.paymentMethod || '—',
      e.amount || 0,
      e.notes || '',
    ]);
  });
  const wsExpenses = XLSX.utils.aoa_to_sheet(expensesAoa);
  XLSX.utils.book_append_sheet(wb, wsExpenses, 'Despesas Lançadas');

  // Sheet 3: Extrato Geral de Caixa
  const txAoa: any[][] = [
    ['Data', 'Tipo', 'Categoria', 'Descrição / Origem', 'Forma Pagto', 'Entrada (R$)', 'Saída (R$)'],
  ];
  transactions.forEach((t) => {
    const isEntrada = t.type === 'ENTRADA';
    txAoa.push([
      new Date(t.date).toLocaleDateString('pt-BR'),
      isEntrada ? 'ENTRADA' : 'SAÍDA',
      t.category || '—',
      t.description || '—',
      t.paymentMethod || '—',
      isEntrada ? t.amount : 0,
      !isEntrada ? t.amount : 0,
    ]);
  });
  const wsTx = XLSX.utils.aoa_to_sheet(txAoa);
  XLSX.utils.book_append_sheet(wb, wsTx, 'Extrato Completo');

  const filename = `controle_de_caixa_${dateStr}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

export const LOW_STOCK_THRESHOLD = 5;

const round2 = (n: number) => Number((n || 0).toFixed(2));

function stockStatus(stock: number): string {
  if (stock <= 0) return 'Sem estoque';
  if (stock <= LOW_STOCK_THRESHOLD) return 'Estoque baixo';
  return 'OK';
}

/**
 * Product control report (.xlsx): full product list with prices, cost, margin,
 * stock value and units sold, plus a summary sheet and a per-category sheet.
 */
export function exportProductsReportToExcel(
  products: Product[],
  orders: Order[] = [],
  storeName: string = 'Glow Imports Farma'
) {
  const wb = XLSX.utils.book_new();
  const now = new Date();
  const dateStr = now.toLocaleDateString('pt-BR').replace(/\//g, '-');
  const timeStr = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }).replace(':', 'h');

  // Units sold and revenue per product, ignoring cancelled orders.
  // Older orders may reference a product id that changed (catalog dedup), so fall back to name + dosage.
  const nameKey = (name?: string, dosage?: string) =>
    `${(name || '').trim().toLowerCase()}|${(dosage || '').replace(/\s+/g, '').toLowerCase()}`;
  const productIds = new Set(products.map((p) => p.id));
  const idByName = new Map(products.map((p) => [nameKey(p.name, p.dosage), p.id] as const));
  const sold = new Map<string, { qty: number; revenue: number }>();
  for (const o of orders) {
    if (o.status === 'Cancelado') continue;
    for (const it of o.items || []) {
      const rawId = it.product?.id;
      const id = rawId && productIds.has(rawId) ? rawId : idByName.get(nameKey(it.product?.name, it.product?.dosage));
      if (!id) continue;
      const qty = it.quantity || 1;
      const prev = sold.get(id) || { qty: 0, revenue: 0 };
      sold.set(id, { qty: prev.qty + qty, revenue: prev.revenue + (it.product?.price || 0) * qty });
    }
  }

  const sorted = [...products].sort(
    (a, b) => (a.category || '').localeCompare(b.category || '', 'pt-BR') || (a.name || '').localeCompare(b.name || '', 'pt-BR')
  );

  const productRows = sorted.map((p) => {
    const price = p.price || 0;
    const cost = p.costPrice || 0;
    const stock = p.stock || 0;
    const margin = price - cost;
    const s = sold.get(p.id) || { qty: 0, revenue: 0 };
    return {
      'Produto': p.name || '',
      'Dosagem': p.dosage || '',
      'Categoria': p.category || '',
      'Preço de Venda (R$)': round2(price),
      'Preço "De" (R$)': p.originalPrice ? round2(p.originalPrice) : '',
      'Custo (R$)': round2(cost),
      'Margem (R$)': round2(margin),
      'Margem (%)': price > 0 ? round2((margin / price) * 100) : 0,
      'Estoque (un.)': stock,
      'Situação do Estoque': stockStatus(stock),
      'Valor em Estoque - Custo (R$)': round2(stock * cost),
      'Valor em Estoque - Venda (R$)': round2(stock * price),
      'Lucro Potencial do Estoque (R$)': round2(stock * margin),
      'Unidades Vendidas': s.qty,
      'Faturamento do Produto (R$)': round2(s.revenue),
      'Em Destaque': p.featured ? 'Sim' : 'Não',
      'Em Promoção': p.isPromotion ? 'Sim' : 'Não',
      'Desconto Promo (%)': p.isPromotion && p.promotionDiscount ? p.promotionDiscount : '',
      'Pureza': p.purity || '',
      'Armazenamento': p.storage || '',
      'ID': p.id,
    };
  });

  const wsProducts = XLSX.utils.json_to_sheet(productRows);
  wsProducts['!cols'] = [
    { wch: 30 }, { wch: 12 }, { wch: 16 }, { wch: 16 }, { wch: 14 }, { wch: 12 }, { wch: 12 },
    { wch: 11 }, { wch: 12 }, { wch: 18 }, { wch: 22 }, { wch: 22 }, { wch: 24 }, { wch: 16 },
    { wch: 22 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 16 }, { wch: 22 }, { wch: 22 },
  ];
  wsProducts['!autofilter'] = { ref: `A1:U${productRows.length + 1}` };

  // Per-category totals
  const byCategory = new Map<string, { count: number; units: number; costValue: number; saleValue: number; sold: number }>();
  for (const p of products) {
    const key = p.category || 'Sem categoria';
    const c = byCategory.get(key) || { count: 0, units: 0, costValue: 0, saleValue: 0, sold: 0 };
    const stock = p.stock || 0;
    byCategory.set(key, {
      count: c.count + 1,
      units: c.units + stock,
      costValue: c.costValue + stock * (p.costPrice || 0),
      saleValue: c.saleValue + stock * (p.price || 0),
      sold: c.sold + (sold.get(p.id)?.qty || 0),
    });
  }
  const categoryRows = Array.from(byCategory.entries())
    .sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'))
    .map(([category, c]) => ({
      'Categoria': category,
      'Produtos': c.count,
      'Unidades em Estoque': c.units,
      'Valor em Estoque - Custo (R$)': round2(c.costValue),
      'Valor em Estoque - Venda (R$)': round2(c.saleValue),
      'Lucro Potencial (R$)': round2(c.saleValue - c.costValue),
      'Unidades Vendidas': c.sold,
    }));
  const wsCategories = XLSX.utils.json_to_sheet(categoryRows);
  wsCategories['!cols'] = [{ wch: 20 }, { wch: 10 }, { wch: 18 }, { wch: 26 }, { wch: 26 }, { wch: 20 }, { wch: 16 }];

  // Summary
  const totals = productRows.reduce(
    (acc, r) => ({
      units: acc.units + (r['Estoque (un.)'] as number),
      cost: acc.cost + (r['Valor em Estoque - Custo (R$)'] as number),
      sale: acc.sale + (r['Valor em Estoque - Venda (R$)'] as number),
    }),
    { units: 0, cost: 0, sale: 0 }
  );
  const outOfStock = products.filter((p) => (p.stock || 0) <= 0);
  const lowStock = products.filter((p) => (p.stock || 0) > 0 && (p.stock || 0) <= LOW_STOCK_THRESHOLD);
  const listNames = (list: Product[]) => list.map((p) => `${p.name}${p.dosage ? ` ${p.dosage}` : ''}`).join(', ') || '—';

  const summaryRows: (string | number)[][] = [
    [`Relatório de Produtos - ${storeName}`],
    ['Gerado em', now.toLocaleString('pt-BR')],
    [],
    ['Total de produtos cadastrados', products.length],
    ['Unidades em estoque', totals.units],
    ['Valor do estoque a preço de custo (R$)', round2(totals.cost)],
    ['Valor do estoque a preço de venda (R$)', round2(totals.sale)],
    ['Lucro potencial do estoque (R$)', round2(totals.sale - totals.cost)],
    [],
    ['Produtos sem estoque', outOfStock.length],
    ['Quais', listNames(outOfStock)],
    [`Produtos com estoque baixo (até ${LOW_STOCK_THRESHOLD} un.)`, lowStock.length],
    ['Quais', listNames(lowStock)],
    [],
    ['Produtos em promoção', products.filter((p) => p.isPromotion).length],
    ['Produtos em destaque', products.filter((p) => p.featured).length],
    [],
    ['Unidades vendidas e faturamento por produto consideram todos os pedidos, exceto cancelados.'],
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 44 }, { wch: 70 }];

  XLSX.utils.book_append_sheet(wb, wsSummary, 'Resumo');
  XLSX.utils.book_append_sheet(wb, wsProducts, 'Produtos');
  XLSX.utils.book_append_sheet(wb, wsCategories, 'Por Categoria');

  const filename = `relatorio_produtos_${dateStr}_${timeStr}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

export interface ExportProductsOnlyOptions {
  rankedProducts: Array<{
    name: string;
    dosage?: string;
    category?: string;
    qtySold: number;
    qtyConfirmed?: number;
    qtyPending?: number;
    qtyCancelled?: number;
    ordersCount?: number;
    currentStock?: number;
    totalRevenue: number;
  }>;
  timeFilterLabel: string;
  statusFilterLabel: string;
  storeName?: string;
}

/**
 * Exports a clean Excel (.xlsx) report containing ONLY products (all statuses).
 */
export function exportProductsOnlySalesReportToExcel(options: ExportProductsOnlyOptions) {
  const {
    rankedProducts,
    timeFilterLabel,
    statusFilterLabel,
    storeName = 'Glow Slim Peptide',
  } = options;

  const wb = XLSX.utils.book_new();
  const now = new Date();
  const dateStr = now.toLocaleDateString('pt-BR').replace(/\//g, '-');
  const timeStr = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }).replace(':', 'h');

  const totalUnits = rankedProducts.reduce((acc, p) => acc + (p.qtySold || 0), 0);
  const totalConfirmed = rankedProducts.reduce((acc, p) => acc + (p.qtyConfirmed ?? p.qtySold ?? 0), 0);
  const totalPending = rankedProducts.reduce((acc, p) => acc + (p.qtyPending ?? 0), 0);
  const totalCancelled = rankedProducts.reduce((acc, p) => acc + (p.qtyCancelled ?? 0), 0);
  const totalRevenue = rankedProducts.reduce((acc, p) => acc + (p.totalRevenue || 0), 0);
  const unitDivisor = totalUnits > 0 ? totalUnits : 1;

  const headerRows: any[][] = [
    [`${storeName.toUpperCase()} - RELATÓRIO SÓ DOS PRODUTOS`],
    ['Período:', timeFilterLabel, 'Filtro:', statusFilterLabel],
    ['Emitido em:', now.toLocaleString('pt-BR'), 'Total Itens:', `${rankedProducts.length} produtos | ${totalUnits} un.`],
    [],
    [
      'Posição',
      'Produto',
      'Dosagem',
      'Categoria',
      'Qtd Total (un.)',
      'Confirmada (un.)',
      'Pendente (un.)',
      'Cancelada (un.)',
      'Nº Pedidos',
      'Estoque Atual',
      'Preço Médio (R$)',
      'Faturamento (R$)',
      '% Volume',
    ],
  ];

  rankedProducts.forEach((p, idx) => {
    const unitPrice = p.qtySold > 0 ? p.totalRevenue / p.qtySold : 0;
    const sharePct = `${((p.qtySold / unitDivisor) * 100).toFixed(1)}%`;
    headerRows.push([
      `${idx + 1}º`,
      p.name,
      p.dosage || 'Padrão',
      p.category || 'Geral',
      p.qtySold,
      p.qtyConfirmed ?? p.qtySold,
      p.qtyPending ?? 0,
      p.qtyCancelled ?? 0,
      p.ordersCount ?? 0,
      p.currentStock !== undefined ? p.currentStock : '—',
      Number(unitPrice.toFixed(2)),
      Number(p.totalRevenue.toFixed(2)),
      sharePct,
    ]);
  });

  headerRows.push([
    'TOTAL',
    `${rankedProducts.length} produto(s)`,
    '',
    '',
    totalUnits,
    totalConfirmed,
    totalPending,
    totalCancelled,
    '',
    '',
    '',
    Number(totalRevenue.toFixed(2)),
    '100%',
  ]);

  const ws = XLSX.utils.aoa_to_sheet(headerRows);
  ws['!cols'] = [
    { wch: 9 },
    { wch: 34 },
    { wch: 14 },
    { wch: 18 },
    { wch: 15 },
    { wch: 16 },
    { wch: 14 },
    { wch: 15 },
    { wch: 11 },
    { wch: 14 },
    { wch: 16 },
    { wch: 18 },
    { wch: 11 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Só Produtos');

  const safePeriod = timeFilterLabel.toLowerCase().replace(/[^a-z0-9]/g, '_');
  const filename = `relatorio_so_produtos_${safePeriod}_${dateStr}_${timeStr}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

/**
 * Exports a clean TXT report containing ONLY products (all statuses).
 */
export function exportProductsOnlySalesReportToTxt(options: ExportProductsOnlyOptions) {
  const {
    rankedProducts,
    timeFilterLabel,
    statusFilterLabel,
    storeName = 'Glow Slim Peptide',
  } = options;

  const nowFormatted = new Date().toLocaleString('pt-BR');
  const totalUnits = rankedProducts.reduce((acc, p) => acc + (p.qtySold || 0), 0);
  const totalRevenue = rankedProducts.reduce((acc, p) => acc + (p.totalRevenue || 0), 0);
  const line = '═'.repeat(76);
  const subline = '─'.repeat(76);

  let text = `${line}\n`;
  text += `  ${storeName.toUpperCase()} — RELATÓRIO SÓ DOS PRODUTOS\n`;
  text += `${line}\n`;
  text += `Emissão:           ${nowFormatted}\n`;
  text += `Período:           ${timeFilterLabel}\n`;
  text += `Filtro de Status:  ${statusFilterLabel}\n`;
  text += `Produtos Listados: ${rankedProducts.length} itens\n`;
  text += `Total de Unidades: ${totalUnits} un.\n`;
  text += `Faturamento Total: ${formatCurrency(totalRevenue)}\n`;
  text += `${subline}\n\n`;

  if (rankedProducts.length === 0) {
    text += `Nenhum produto encontrado no período selecionado.\n`;
  } else {
    rankedProducts.forEach((p, idx) => {
      const pos = `${idx + 1}º`.padStart(4);
      const dosageStr = p.dosage ? ` (${p.dosage})` : '';
      const breakdownParts: string[] = [];
      if ((p.qtyPending ?? 0) > 0 || (p.qtyCancelled ?? 0) > 0) {
        breakdownParts.push(`Conf: ${p.qtyConfirmed ?? 0}`);
        if ((p.qtyPending ?? 0) > 0) breakdownParts.push(`Pend: ${p.qtyPending}`);
        if ((p.qtyCancelled ?? 0) > 0) breakdownParts.push(`Canc: ${p.qtyCancelled}`);
      }
      const breakdownStr = breakdownParts.length > 0 ? ` [${breakdownParts.join(' | ')}]` : '';
      text += `${pos} ${p.name}${dosageStr} — ${p.qtySold} un.${breakdownStr} | ${formatCurrency(p.totalRevenue)}\n`;
    });
  }

  text += `\n${line}\n`;
  text += `TOTAL GERAL: ${totalUnits} un. | ${formatCurrency(totalRevenue)}\n`;
  text += `${line}\n`;

  const bom = '\uFEFF';
  const blob = new Blob([bom + text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const safePeriod = timeFilterLabel.toLowerCase().replace(/[^a-z0-9]/g, '_');
  const dateStr = new Date().toLocaleDateString('pt-BR').replace(/\//g, '-');
  const filename = `relatorio_so_produtos_${safePeriod}_${dateStr}.txt`;

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return filename;
}

