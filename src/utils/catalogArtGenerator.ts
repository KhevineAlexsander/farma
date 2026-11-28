import { jsPDF } from 'jspdf';

export interface CatalogArtItem {
  id: string;
  name: string;
  dosage: string;
  category: string;
  price: number;
  stock?: number;
}

export interface CatalogArtOptions {
  brandMain: string;      // ex: "GLOW IMPORTS"
  brandSub: string;       // ex: "FARMA"
  subtitle: string;       // ex: "CATÁLOGO COMPLETO DE PRODUTOS"
  footerTitle: string;    // ex: "GLOW IMPORTS FARMA"
  footerSubtitle: string; // ex: "Consulte a disponibilidade pelo WhatsApp"
  showCategoryCol?: boolean;
  showDosageCol?: boolean;
}

const FONT = '"Plus Jakarta Sans", "Segoe UI", Arial, sans-serif';

const formatBRL = (value: number): string =>
  (Number(value) || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
  });

const roundRectPath = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) => {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
};

const truncateText = (
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string => {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) {
    t = t.slice(0, -1);
  }
  return `${t}…`;
};

/**
 * Desenha uma hélice de DNA horizontal decorativa (azul e rosa) nas laterais do cabeçalho.
 */
const drawDnaHelix = (
  ctx: CanvasRenderingContext2D,
  x: number,
  yCenter: number,
  width: number,
  amplitude: number,
  cycles: number,
  flip = false
) => {
  const steps = 80;
  const rungs = 16;

  // Degraus (pares de bases)
  for (let i = 1; i < rungs; i++) {
    const t = i / rungs;
    const px = x + t * width;
    const phase = t * Math.PI * 2 * cycles + (flip ? Math.PI : 0);
    const y1 = yCenter + Math.sin(phase) * amplitude;
    const y2 = yCenter - Math.sin(phase) * amplitude;

    const grad = ctx.createLinearGradient(px, y1, px, y2);
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.55)');
    grad.addColorStop(0.5, 'rgba(192, 132, 252, 0.45)');
    grad.addColorStop(1, 'rgba(244, 114, 182, 0.55)');

    ctx.strokeStyle = grad;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(px, y1);
    ctx.lineTo(px, y2);
    ctx.stroke();
  }

  // Fita 1 (Azul)
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const px = x + t * width;
    const phase = t * Math.PI * 2 * cycles + (flip ? Math.PI : 0);
    const py = yCenter + Math.sin(phase) * amplitude;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.strokeStyle = 'rgba(2, 132, 199, 0.72)';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.stroke();

  // Fita 2 (Rosa)
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const px = x + t * width;
    const phase = t * Math.PI * 2 * cycles + (flip ? Math.PI : 0);
    const py = yCenter - Math.sin(phase) * amplitude;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.strokeStyle = 'rgba(236, 72, 153, 0.72)';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.stroke();
};

export interface GroupedCategory {
  category: string;
  items: CatalogArtItem[];
}

export const groupCatalogItems = (items: CatalogArtItem[]): GroupedCategory[] => {
  const map = new Map<string, CatalogArtItem[]>();
  items.forEach((item) => {
    const cat = (item.category || 'Geral').trim() || 'Geral';
    if (!map.has(cat)) map.set(cat, []);
    map.get(cat)!.push(item);
  });

  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b, 'pt-BR'))
    .map(([category, list]) => ({
      category,
      items: [...list].sort((a, b) => {
        const cmp = (a.name || '').localeCompare(b.name || '', 'pt-BR');
        if (cmp !== 0) return cmp;
        return (a.dosage || '').localeCompare(b.dosage || '', 'pt-BR');
      }),
    }));
};

export const ensureCatalogFonts = async () => {
  try {
    await Promise.all([
      document.fonts.load(`800 36px ${FONT}`),
      document.fonts.load(`700 20px ${FONT}`),
      document.fonts.load(`600 16px ${FONT}`),
    ]);
  } catch {
    // Segue com fonte de fallback
  }
};

/**
 * Renderiza a arte do catálogo completo em um HTMLCanvasElement de alta resolução.
 */
export function renderCatalogArtCanvas(
  items: CatalogArtItem[],
  options: CatalogArtOptions,
  scale = 2
): HTMLCanvasElement {
  const grouped = groupCatalogItems(items);
  const totalProducts = items.length;
  const totalCategories = grouped.length;

  const showCategoryCol = options.showCategoryCol !== false;
  const showDosageCol = options.showDosageCol !== false;

  // Dimensões lógicas (1080px de largura)
  const W = 1080;
  const PAD_X = 36;
  const PAD_TOP = 32;
  const PAD_BOTTOM = 32;

  const HEADER_H = 148;
  const COUNTER_H = 54;
  const TABLE_HEAD_H = 44;
  const CAT_ROW_H = 40;
  const ITEM_ROW_H = 36;
  const FOOTER_GAP = 24;
  const FOOTER_H = 82;

  const tableContentH =
    TABLE_HEAD_H +
    grouped.reduce(
      (acc, g) => acc + CAT_ROW_H + g.items.length * ITEM_ROW_H,
      0
    ) +
    (grouped.length === 0 ? 100 : 0);

  const H =
    PAD_TOP +
    HEADER_H +
    COUNTER_H +
    tableContentH +
    FOOTER_GAP +
    FOOTER_H +
    PAD_BOTTOM;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(H * scale);

  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);

  // 1. Fundo gradiente suave (azul-gelo -> lilás/rosa pastel)
  const bgGrad = ctx.createLinearGradient(0, 0, W, H);
  bgGrad.addColorStop(0, '#e6f3fc');
  bgGrad.addColorStop(0.45, '#f0f7fd');
  bgGrad.addColorStop(0.8, '#f5effa');
  bgGrad.addColorStop(1, '#fceef7');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  // Brilhos radiais sutis
  const glowLeft = ctx.createRadialGradient(140, 260, 10, 140, 260, 420);
  glowLeft.addColorStop(0, 'rgba(56, 189, 248, 0.14)');
  glowLeft.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = glowLeft;
  ctx.fillRect(0, 0, W, H);

  const glowRight = ctx.createRadialGradient(W - 120, H - 240, 10, W - 120, H - 240, 460);
  glowRight.addColorStop(0, 'rgba(236, 72, 153, 0.12)');
  glowRight.addColorStop(1, 'rgba(236, 72, 153, 0)');
  ctx.fillStyle = glowRight;
  ctx.fillRect(0, 0, W, H);

  const contentW = W - PAD_X * 2;
  let y = PAD_TOP;

  // 2. Card de Cabeçalho
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  roundRectPath(ctx, PAD_X, y, contentW, HEADER_H, 20);
  const headGrad = ctx.createLinearGradient(PAD_X, y, PAD_X + contentW, y + HEADER_H);
  headGrad.addColorStop(0, '#f4faff');
  headGrad.addColorStop(0.5, '#ffffff');
  headGrad.addColorStop(1, '#fdf6fb');
  ctx.fillStyle = headGrad;
  ctx.fill();
  ctx.restore();

  roundRectPath(ctx, PAD_X, y, contentW, HEADER_H, 20);
  ctx.strokeStyle = '#bae6fd';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Clip para manter hélices de DNA dentro do card
  ctx.save();
  roundRectPath(ctx, PAD_X, y, contentW, HEADER_H, 20);
  ctx.clip();
  drawDnaHelix(ctx, PAD_X + 18, y + HEADER_H / 2, 235, 26, 2.2, false);
  drawDnaHelix(ctx, PAD_X + contentW - 253, y + HEADER_H / 2, 235, 26, 2.2, true);
  ctx.restore();

  // Textos centrais do cabeçalho
  const brandMain = (options.brandMain || 'GLOW IMPORTS').trim().toUpperCase();
  const brandWords = brandMain.split(/\s+/);
  const firstPart = brandWords.length > 1 ? brandWords.slice(0, -1).join(' ') : brandMain;
  const secondPart = brandWords.length > 1 ? brandWords[brandWords.length - 1] : '';

  ctx.textBaseline = 'middle';
  ctx.font = `800 40px ${FONT}`;
  if (secondPart) {
    const gap = 12;
    const w1 = ctx.measureText(firstPart).width;
    const w2 = ctx.measureText(secondPart).width;
    const startX = W / 2 - (w1 + gap + w2) / 2;

    ctx.textAlign = 'left';
    ctx.fillStyle = '#1e293b';
    ctx.fillText(firstPart, startX, y + 48);

    ctx.fillStyle = '#0284c7';
    ctx.fillText(secondPart, startX + w1 + gap, y + 48);
  } else {
    ctx.textAlign = 'center';
    ctx.fillStyle = '#0284c7';
    ctx.fillText(firstPart, W / 2, y + 48);
  }

  // Sub-marca ("F A R M A")
  const brandSub = (options.brandSub || 'FARMA').trim().toUpperCase();
  if (brandSub) {
    const spacedSub = brandSub.split('').join('  ');
    ctx.textAlign = 'center';
    ctx.font = `800 20px ${FONT}`;
    ctx.fillStyle = '#db2777';
    ctx.fillText(spacedSub, W / 2, y + 86);
  }

  // Subtítulo ("CATÁLOGO COMPLETO DE PRODUTOS")
  const subtitle = (options.subtitle || 'CATÁLOGO COMPLETO DE PRODUTOS').trim().toUpperCase();
  ctx.textAlign = 'center';
  ctx.font = `600 14px ${FONT}`;
  ctx.fillStyle = '#475569';
  ctx.fillText(subtitle, W / 2, y + 120);

  y += HEADER_H;

  // 3. Contador central ("62 PRODUTOS • 5 CATEGORIAS")
  const counterText = `${totalProducts} ${totalProducts === 1 ? 'PRODUTO' : 'PRODUTOS'}  •  ${totalCategories} ${totalCategories === 1 ? 'CATEGORIA' : 'CATEGORIAS'}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `800 18px ${FONT}`;
  ctx.fillStyle = '#0f172a';
  ctx.fillText(counterText, W / 2, y + COUNTER_H / 2 + 2);

  y += COUNTER_H;

  // 4. Container da Tabela
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.07)';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 4;
  roundRectPath(ctx, PAD_X, y, contentW, tableContentH, 16);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, PAD_X, y, contentW, tableContentH, 16);
  ctx.clip();

  // Cabeçalho da Tabela (gradiente azul)
  const thGrad = ctx.createLinearGradient(PAD_X, y, PAD_X + contentW, y);
  thGrad.addColorStop(0, '#3b82f6');
  thGrad.addColorStop(1, '#0284c7');
  ctx.fillStyle = thGrad;
  ctx.fillRect(PAD_X, y, contentW, TABLE_HEAD_H);

  // Posições das colunas
  const colProdX = PAD_X + 20;
  const colPriceRightX = PAD_X + contentW - 20;
  const colCatX = PAD_X + contentW * 0.61;
  const colDosageX = showCategoryCol ? PAD_X + contentW * 0.44 : PAD_X + contentW * 0.56;

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 13.5px ${FONT}`;
  ctx.textBaseline = 'middle';

  ctx.textAlign = 'left';
  ctx.fillText('PRODUTO', colProdX, y + TABLE_HEAD_H / 2);
  if (showDosageCol) ctx.fillText('DOSAGEM', colDosageX, y + TABLE_HEAD_H / 2);
  if (showCategoryCol) ctx.fillText('CATEGORIA', colCatX, y + TABLE_HEAD_H / 2);

  ctx.textAlign = 'right';
  ctx.fillText('PREÇO DE VENDA', colPriceRightX, y + TABLE_HEAD_H / 2);

  y += TABLE_HEAD_H;

  if (grouped.length === 0) {
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'center';
    ctx.font = `600 15px ${FONT}`;
    ctx.fillText('Nenhum produto selecionado para a arte.', W / 2, y + 50);
    y += 100;
  } else {
    grouped.forEach((group) => {
      // Faixa da Categoria
      const catGrad = ctx.createLinearGradient(PAD_X, y, PAD_X + contentW, y);
      catGrad.addColorStop(0, '#dbeafe');
      catGrad.addColorStop(1, '#e0f2fe');
      ctx.fillStyle = catGrad;
      ctx.fillRect(PAD_X, y, contentW, CAT_ROW_H);

      // Linha divisória superior da categoria
      ctx.fillStyle = '#bfdbfe';
      ctx.fillRect(PAD_X, y, contentW, 1);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `800 15px ${FONT}`;
      ctx.fillStyle = '#0369a1';
      ctx.fillText(group.category.toUpperCase(), colProdX, y + CAT_ROW_H / 2);

      // Pill de contagem à direita
      const countLabel = `${group.items.length} ${group.items.length === 1 ? 'produto' : 'produtos'}`;
      ctx.font = `600 12px ${FONT}`;
      const pillW = ctx.measureText(countLabel).width + 20;
      const pillH = 22;
      const pillX = colPriceRightX - pillW;
      const pillY = y + (CAT_ROW_H - pillH) / 2;

      roundRectPath(ctx, pillX, pillY, pillW, pillH, 11);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.fill();
      ctx.strokeStyle = '#bae6fd';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = '#475569';
      ctx.fillText(countLabel, pillX + pillW / 2, y + CAT_ROW_H / 2);

      y += CAT_ROW_H;

      // Linhas de produtos
      group.items.forEach((item, idx) => {
        ctx.fillStyle = idx % 2 === 0 ? '#ffffff' : '#f8fafc';
        ctx.fillRect(PAD_X, y, contentW, ITEM_ROW_H);

        // Linha sutil separadora
        ctx.fillStyle = '#f1f5f9';
        ctx.fillRect(PAD_X, y + ITEM_ROW_H - 1, contentW, 1);

        const rowMidY = y + ITEM_ROW_H / 2;
        const maxNameW = (showDosageCol ? colDosageX : showCategoryCol ? colCatX : colPriceRightX - 150) - colProdX - 16;

        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.font = `700 14px ${FONT}`;
        ctx.fillStyle = '#0f172a';
        ctx.fillText(truncateText(ctx, item.name || 'Produto', maxNameW), colProdX, rowMidY);

        if (showDosageCol) {
          ctx.font = `500 13.5px ${FONT}`;
          ctx.fillStyle = '#475569';
          const maxDosageW = (showCategoryCol ? colCatX : colPriceRightX - 140) - colDosageX - 12;
          ctx.fillText(truncateText(ctx, item.dosage || '—', maxDosageW), colDosageX, rowMidY);
        }

        if (showCategoryCol) {
          ctx.font = `500 13px ${FONT}`;
          ctx.fillStyle = '#64748b';
          const maxCatW = colPriceRightX - 140 - colCatX - 12;
          ctx.fillText(truncateText(ctx, item.category || 'Geral', maxCatW), colCatX, rowMidY);
        }

        ctx.textAlign = 'right';
        ctx.font = `800 14.5px ${FONT}`;
        ctx.fillStyle = '#0369a1';
        ctx.fillText(formatBRL(item.price), colPriceRightX, rowMidY);

        y += ITEM_ROW_H;
      });
    });
  }

  ctx.restore(); // Fim do clip da tabela

  // Borda externa da tabela
  roundRectPath(ctx, PAD_X, y - tableContentH, contentW, tableContentH, 16);
  ctx.strokeStyle = '#bae6fd';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  y += FOOTER_GAP;

  // 5. Rodapé
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.06)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;
  roundRectPath(ctx, PAD_X, y, contentW, FOOTER_H, 16);
  const footGrad = ctx.createLinearGradient(PAD_X, y, PAD_X + contentW, y);
  footGrad.addColorStop(0, '#f4faff');
  footGrad.addColorStop(0.5, '#ffffff');
  footGrad.addColorStop(1, '#fdf6fb');
  ctx.fillStyle = footGrad;
  ctx.fill();
  ctx.restore();

  roundRectPath(ctx, PAD_X, y, contentW, FOOTER_H, 16);
  ctx.strokeStyle = '#bae6fd';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `800 18px ${FONT}`;
  ctx.fillStyle = '#0f172a';
  ctx.fillText((options.footerTitle || 'GLOW IMPORTS FARMA').trim().toUpperCase(), W / 2, y + 30);

  ctx.font = `500 13.5px ${FONT}`;
  ctx.fillStyle = '#64748b';
  ctx.fillText(options.footerSubtitle || 'Consulte a disponibilidade pelo WhatsApp', W / 2, y + 56);

  return canvas;
}

const buildSafeFilename = (base: string, ext: string): string => {
  const clean = (base || 'catalogo')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  const dateStr = new Date().toLocaleDateString('pt-BR').replace(/\//g, '-');
  return `catalogo_${clean || 'loja'}_${dateStr}.${ext}`;
};

export async function downloadCatalogArtImage(
  items: CatalogArtItem[],
  options: CatalogArtOptions,
  format: 'png' | 'jpg'
): Promise<string> {
  await ensureCatalogFonts();
  const canvas = renderCatalogArtCanvas(items, options, 2);
  const mime = format === 'png' ? 'image/png' : 'image/jpeg';
  const dataUrl = canvas.toDataURL(mime, 0.95);
  const filename = buildSafeFilename(options.brandMain, format);

  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  return filename;
}

export async function downloadCatalogArtPdf(
  items: CatalogArtItem[],
  options: CatalogArtOptions
): Promise<string> {
  await ensureCatalogFonts();
  const canvas = renderCatalogArtCanvas(items, options, 2);
  const imgData = canvas.toDataURL('image/jpeg', 0.95);

  // PDF dimensionado exatamente para a proporção da arte (largura A4 = 210mm)
  const pdfW = 210;
  const pdfH = (canvas.height / canvas.width) * pdfW;

  const pdf = new jsPDF({
    orientation: pdfH >= pdfW ? 'portrait' : 'landscape',
    unit: 'mm',
    format: [pdfW, pdfH],
  });

  pdf.addImage(imgData, 'JPEG', 0, 0, pdfW, pdfH, undefined, 'FAST');
  const filename = buildSafeFilename(options.brandMain, 'pdf');
  pdf.save(filename);
  return filename;
}
