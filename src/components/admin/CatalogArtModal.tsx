import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Search,
  Trash2,
  RotateCcw,
  Download,
  Image as ImageIcon,
  FileText,
  Sparkles,
  SlidersHorizontal,
  PackageCheck,
  Loader2,
  Eye,
  Edit3,
  Layers,
} from 'lucide-react';
import { Product } from '../../types';
import {
  CatalogArtItem,
  CatalogArtOptions,
  downloadCatalogArtImages,
  downloadCatalogArtPdf,
  ensureCatalogFonts,
  renderCatalogArtPages,
} from '../../utils/catalogArtGenerator';

interface CatalogArtModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  storeName?: string;
  showToast: (msg: string) => void;
}

const splitBrandName = (storeName?: string): { main: string; sub: string } => {
  const raw = (storeName || 'Glow Imports Farma').trim();
  if (/farma$/i.test(raw)) {
    const main = raw.replace(/\s*farma$/i, '').trim() || 'GLOW IMPORTS';
    return { main: main.toUpperCase(), sub: 'FARMA' };
  }
  return { main: raw.toUpperCase(), sub: '' };
};

const toArtItems = (products: Product[]): CatalogArtItem[] =>
  products
    .map((p) => ({
      id: p.id,
      name: p.name || 'Produto',
      dosage: p.dosage || '',
      category: p.category || 'Geral',
      price: Number(p.price || 0),
      stock: p.stock,
    }))
    .sort((a, b) => {
      const catCmp = a.category.localeCompare(b.category, 'pt-BR');
      if (catCmp !== 0) return catCmp;
      return a.name.localeCompare(b.name, 'pt-BR');
    });

export const CatalogArtModal: React.FC<CatalogArtModalProps> = ({
  isOpen,
  onClose,
  products,
  storeName,
  showToast,
}) => {
  const [artItems, setArtItems] = useState<CatalogArtItem[]>([]);
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('Todas');
  const [showTextConfig, setShowTextConfig] = useState(false);
  const [mobileTab, setMobileTab] = useState<'editor' | 'preview'>('editor');
  const [partsCount, setPartsCount] = useState<1 | 3>(3);
  const [previewUrls, setPreviewUrls] = useState<string[]>([]);
  const [isDownloading, setIsDownloading] = useState<string | null>(null);

  const [options, setOptions] = useState<CatalogArtOptions>(() => {
    const { main, sub } = splitBrandName(storeName);
    return {
      brandMain: main,
      brandSub: sub,
      subtitle: 'CATÁLOGO COMPLETO DE PRODUTOS',
      footerTitle: (storeName || 'GLOW IMPORTS FARMA').toUpperCase(),
      footerSubtitle: 'Consulte a disponibilidade pelo WhatsApp',
      showCategoryCol: true,
      showDosageCol: true,
    };
  });

  // Sempre sincroniza com os produtos cadastrados atuais quando o modal abre
  useEffect(() => {
    if (isOpen) {
      setArtItems(toArtItems(products));
      const { main, sub } = splitBrandName(storeName);
      setOptions((prev) => ({
        ...prev,
        brandMain: main,
        brandSub: sub,
        footerTitle: (storeName || 'GLOW IMPORTS FARMA').toUpperCase(),
      }));
      setSearch('');
      setCatFilter('Todas');
    }
  }, [isOpen, products, storeName]);

  // Atualiza as prévias das artes em tempo real (dividido em 3 por padrão)
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      await ensureCatalogFonts();
      if (cancelled) return;
      const canvases = renderCatalogArtPages(artItems, options, partsCount, 1);
      if (!cancelled) {
        setPreviewUrls(canvases.map((c) => c.toDataURL('image/png')));
      }
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, artItems, options, partsCount]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    artItems.forEach((it) => set.add((it.category || 'Geral').trim() || 'Geral'));
    return ['Todas', ...Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'))];
  }, [artItems]);

  const visibleItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return artItems.filter((it) => {
      const matchCat = catFilter === 'Todas' || (it.category || 'Geral') === catFilter;
      const matchSearch =
        !q ||
        it.name.toLowerCase().includes(q) ||
        it.dosage.toLowerCase().includes(q) ||
        it.category.toLowerCase().includes(q);
      return matchCat && matchSearch;
    });
  }, [artItems, search, catFilter]);

  if (!isOpen) return null;

  const handleRemoveItem = (id: string) => {
    setArtItems((prev) => prev.filter((it) => it.id !== id));
  };

  const handleUpdateItem = (id: string, patch: Partial<CatalogArtItem>) => {
    setArtItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const handleRemoveOutOfStock = () => {
    const before = artItems.length;
    const next = artItems.filter((it) => (it.stock ?? 1) > 0);
    setArtItems(next);
    const removed = before - next.length;
    showToast(
      removed > 0
        ? `${removed} produto(s) sem estoque removidos da arte.`
        : 'Todos os produtos atuais da arte possuem estoque.'
    );
  };

  const handleRemoveVisible = () => {
    const visibleIds = new Set(visibleItems.map((v) => v.id));
    setArtItems((prev) => prev.filter((it) => !visibleIds.has(it.id)));
  };

  const handleRestoreAll = () => {
    setArtItems(toArtItems(products));
    setSearch('');
    setCatFilter('Todas');
    showToast(`Lista restaurada com todos os ${products.length} produtos cadastrados.`);
  };

  const handleDownload = async (format: 'png' | 'jpg' | 'pdf', onlyPartIndex?: number) => {
    if (artItems.length === 0) {
      showToast('Adicione pelo menos 1 produto para baixar a arte.');
      return;
    }
    const key = onlyPartIndex !== undefined ? `${format}_${onlyPartIndex}` : format;
    setIsDownloading(key);
    try {
      if (format === 'pdf') {
        const filename = await downloadCatalogArtPdf(artItems, options, partsCount);
        showToast(`PDF gerado com sucesso: ${filename}`);
      } else {
        const filenames = await downloadCatalogArtImages(
          artItems,
          options,
          format,
          partsCount,
          onlyPartIndex
        );
        showToast(
          filenames.length > 1
            ? `${filenames.length} artes baixadas com sucesso!`
            : `Arte baixada: ${filenames[0]}`
        );
      }
    } catch (err) {
      console.error('Erro ao gerar arte do catálogo:', err);
      showToast('Erro ao gerar a arte. Tente novamente.');
    } finally {
      setIsDownloading(null);
    }
  };

  const removedCount = Math.max(0, products.length - artItems.length);
  const actualPages = previewUrls.length || partsCount;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/80 backdrop-blur-sm p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-6xl h-[94vh] flex flex-col bg-slate-900 border border-slate-700 rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden text-white"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="catalog-art-title"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-b border-slate-800 bg-slate-950/60 shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-gradient-to-br from-cyan-500/20 to-pink-500/20 border border-cyan-500/30 rounded-xl text-cyan-300">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 id="catalog-art-title" className="text-sm sm:text-base font-extrabold font-tech text-white">
                Gerador de Arte do Catálogo
              </h2>
              <p className="text-[11px] text-slate-400">
                Atualizado com os produtos cadastrados • Dividido em 3 artes com fonte ampliada para melhor leitura
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Seletor 3 Partes vs 1 Arte */}
            <div className="hidden sm:flex items-center bg-slate-900 border border-slate-800 rounded-xl p-0.5 text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setPartsCount(3)}
                className={`px-2.5 py-1.5 rounded-lg flex items-center gap-1 cursor-pointer transition-colors ${
                  partsCount === 3 ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>3 Partes</span>
              </button>
              <button
                type="button"
                onClick={() => setPartsCount(1)}
                className={`px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                  partsCount === 1 ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <span>1 Arte Única</span>
              </button>
            </div>

            {/* Mobile view switcher */}
            <div className="flex lg:hidden bg-slate-900 border border-slate-800 rounded-xl p-0.5">
              <button
                type="button"
                onClick={() => setMobileTab('editor')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer ${
                  mobileTab === 'editor' ? 'bg-cyan-600 text-white' : 'text-slate-400'
                }`}
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Editar ({artItems.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setMobileTab('preview')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer ${
                  mobileTab === 'preview' ? 'bg-cyan-600 text-white' : 'text-slate-400'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Prévia ({actualPages})</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar"
              className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-full cursor-pointer transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body: Split Editor + Live Preview */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12">
          {/* LEFT: Editor de Produtos & Textos */}
          <div
            className={`lg:col-span-6 flex flex-col min-h-0 border-b lg:border-b-0 lg:border-r border-slate-800 ${
              mobileTab === 'editor' ? 'flex' : 'hidden lg:flex'
            }`}
          >
            {/* Controles & Filtros */}
            <div className="p-3 sm:p-4 border-b border-slate-800 space-y-2.5 bg-slate-900/70 shrink-0">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar produto na arte..."
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                </div>

                <select
                  value={catFilter}
                  onChange={(e) => setCatFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-cyan-500 cursor-pointer"
                >
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c === 'Todas' ? 'Todas Categorias' : c}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => setShowTextConfig((v) => !v)}
                  className={`px-3 py-2 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors ${
                    showTextConfig
                      ? 'bg-cyan-500/20 border-cyan-500 text-cyan-300'
                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:text-white'
                  }`}
                  title="Editar título, rodapé e colunas da arte"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Textos</span>
                </button>
              </div>

              {/* Ações Rápidas */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleRemoveOutOfStock}
                    className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                    title="Remover produtos com estoque zerado"
                  >
                    <PackageCheck className="w-3.5 h-3.5" />
                    <span>Tirar Esgotados</span>
                  </button>

                  {visibleItems.length > 0 && (search || catFilter !== 'Todas') && (
                    <button
                      type="button"
                      onClick={handleRemoveVisible}
                      className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                      title="Excluir todos os produtos filtrados acima da arte"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Excluir Filtrados ({visibleItems.length})</span>
                    </button>
                  )}

                  {removedCount > 0 && (
                    <button
                      type="button"
                      onClick={handleRestoreAll}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-cyan-300 font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Restaurar ({products.length})</span>
                    </button>
                  )}
                </div>

                <span className="text-slate-400 font-mono">
                  <strong className="text-cyan-400">{artItems.length}</strong> na arte
                  {removedCount > 0 && ` • ${removedCount} excluído(s)`}
                </span>
              </div>

              {/* Seletor mobile de layout */}
              <div className="flex sm:hidden items-center justify-between gap-2 pt-1 text-[11px]">
                <span className="text-slate-400 font-semibold">Divisão da arte:</span>
                <div className="flex bg-slate-950 border border-slate-800 rounded-lg p-0.5 font-bold">
                  <button
                    type="button"
                    onClick={() => setPartsCount(3)}
                    className={`px-2.5 py-1 rounded-md cursor-pointer ${
                      partsCount === 3 ? 'bg-cyan-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    3 Partes
                  </button>
                  <button
                    type="button"
                    onClick={() => setPartsCount(1)}
                    className={`px-2.5 py-1 rounded-md cursor-pointer ${
                      partsCount === 1 ? 'bg-cyan-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    1 Arte
                  </button>
                </div>
              </div>

              {/* Painel de Edição de Textos / Cabeçalho */}
              {showTextConfig && (
                <div className="p-3 rounded-xl bg-slate-950/90 border border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <label className="block text-[10px] text-slate-400 font-bold mb-1">Nome Principal</label>
                    <input
                      type="text"
                      value={options.brandMain}
                      onChange={(e) => setOptions((o) => ({ ...o, brandMain: e.target.value }))}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 font-bold mb-1">Sub-marca (Rosa)</label>
                    <input
                      type="text"
                      value={options.brandSub}
                      onChange={(e) => setOptions((o) => ({ ...o, brandSub: e.target.value }))}
                      placeholder="Ex: FARMA"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[10px] text-slate-400 font-bold mb-1">Subtítulo do Catálogo</label>
                    <input
                      type="text"
                      value={options.subtitle}
                      onChange={(e) => setOptions((o) => ({ ...o, subtitle: e.target.value }))}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 font-bold mb-1">Rodapé (Título)</label>
                    <input
                      type="text"
                      value={options.footerTitle}
                      onChange={(e) => setOptions((o) => ({ ...o, footerTitle: e.target.value }))}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 font-bold mb-1">Rodapé (Subtítulo)</label>
                    <input
                      type="text"
                      value={options.footerSubtitle}
                      onChange={(e) => setOptions((o) => ({ ...o, footerSubtitle: e.target.value }))}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                    />
                  </div>
                  <div className="sm:col-span-2 flex items-center gap-4 pt-1">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300">
                      <input
                        type="checkbox"
                        checked={options.showDosageCol !== false}
                        onChange={(e) => setOptions((o) => ({ ...o, showDosageCol: e.target.checked }))}
                        className="accent-cyan-500"
                      />
                      <span>Mostrar coluna Dosagem</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300">
                      <input
                        type="checkbox"
                        checked={options.showCategoryCol !== false}
                        onChange={(e) => setOptions((o) => ({ ...o, showCategoryCol: e.target.checked }))}
                        className="accent-cyan-500"
                      />
                      <span>Mostrar coluna Categoria</span>
                    </label>
                  </div>
                </div>
              )}
            </div>

            {/* Lista Editável de Produtos da Arte */}
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
              {visibleItems.length === 0 ? (
                <div className="text-center py-12 text-slate-500 text-xs space-y-2">
                  <p>Nenhum produto encontrado para exibir na arte.</p>
                  {removedCount > 0 && (
                    <button
                      type="button"
                      onClick={handleRestoreAll}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 text-cyan-300 hover:bg-slate-700 font-bold cursor-pointer"
                    >
                      Restaurar produtos cadastrados
                    </button>
                  )}
                </div>
              ) : (
                visibleItems.map((item) => (
                  <div
                    key={item.id}
                    className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 hover:border-slate-700 flex items-center gap-2 transition-colors"
                  >
                    <div className="flex-1 grid grid-cols-12 gap-1.5 items-center">
                      <input
                        type="text"
                        value={item.name}
                        onChange={(e) => handleUpdateItem(item.id, { name: e.target.value })}
                        title="Editar nome exibido na arte"
                        className="col-span-5 px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 focus:border-cyan-500 text-xs font-bold text-white focus:outline-none"
                      />
                      <input
                        type="text"
                        value={item.dosage}
                        onChange={(e) => handleUpdateItem(item.id, { dosage: e.target.value })}
                        placeholder="Dosagem"
                        title="Editar dosagem exibida na arte"
                        className="col-span-2 px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 focus:border-cyan-500 text-[11px] text-slate-300 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={item.category}
                        onChange={(e) => handleUpdateItem(item.id, { category: e.target.value })}
                        placeholder="Categoria"
                        title="Editar categoria na arte"
                        className="col-span-3 px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 focus:border-cyan-500 text-[11px] text-slate-400 focus:outline-none"
                      />
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={item.price}
                        onChange={(e) =>
                          handleUpdateItem(item.id, { price: parseFloat(e.target.value) || 0 })
                        }
                        title="Editar preço exibido na arte"
                        className="col-span-2 px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 focus:border-cyan-500 text-xs font-bold text-cyan-300 text-right focus:outline-none"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => handleRemoveItem(item.id)}
                      title="Excluir este produto da arte"
                      aria-label={`Excluir ${item.name} da arte`}
                      className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500 text-rose-400 hover:text-white border border-rose-500/20 transition-colors cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* RIGHT: Live Preview das Artes */}
          <div
            className={`lg:col-span-6 flex flex-col min-h-0 bg-slate-950/90 ${
              mobileTab === 'preview' ? 'flex' : 'hidden lg:flex'
            }`}
          >
            <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs text-slate-400 shrink-0">
              <span className="font-bold text-slate-300 flex items-center gap-1.5">
                <Eye className="w-3.5 h-3.5 text-cyan-400" />
                <span>
                  Prévia ao Vivo ({actualPages} {actualPages === 1 ? 'Arte' : 'Artes'})
                </span>
              </span>
              <span className="text-[11px] font-mono">2160px HD • Fonte Ampliada</span>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 space-y-5 flex flex-col items-center">
              {previewUrls.length > 0 ? (
                previewUrls.map((url, idx) => (
                  <div key={idx} className="w-full max-w-[520px] space-y-2">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-cyan-300">
                        {actualPages > 1 ? `Parte ${idx + 1} de ${actualPages}` : 'Arte Única'}
                      </span>
                      {actualPages > 1 && (
                        <button
                          type="button"
                          onClick={() => handleDownload('png', idx)}
                          disabled={isDownloading !== null}
                          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[11px] font-bold flex items-center gap-1 border border-slate-700 cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>Baixar só Parte {idx + 1}</span>
                        </button>
                      )}
                    </div>
                    <img
                      src={url}
                      alt={`Prévia da Arte do Catálogo - Parte ${idx + 1}`}
                      className="w-full rounded-xl shadow-2xl border border-slate-800"
                    />
                  </div>
                ))
              ) : (
                <div className="flex items-center gap-2 text-slate-500 text-xs py-20">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Gerando prévia da arte...</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-slate-800 bg-slate-950/80 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <p className="text-[11px] text-slate-400">
            As alterações feitas aqui valem <strong>apenas para esta arte</strong> e não alteram o cadastro do catálogo.
          </p>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 hover:text-white text-xs font-bold cursor-pointer transition-colors"
            >
              Fechar
            </button>

            <button
              type="button"
              disabled={isDownloading !== null || artItems.length === 0}
              onClick={() => handleDownload('jpg')}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 border border-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              {isDownloading === 'jpg' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ImageIcon className="w-3.5 h-3.5 text-pink-400" />
              )}
              <span>{actualPages > 1 ? `Baixar ${actualPages} JPGs` : 'Baixar JPG'}</span>
            </button>

            <button
              type="button"
              disabled={isDownloading !== null || artItems.length === 0}
              onClick={() => handleDownload('pdf')}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 border border-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              {isDownloading === 'pdf' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileText className="w-3.5 h-3.5 text-amber-400" />
              )}
              <span>{actualPages > 1 ? `PDF (${actualPages} Págs)` : 'Baixar PDF'}</span>
            </button>

            <button
              type="button"
              disabled={isDownloading !== null || artItems.length === 0}
              onClick={() => handleDownload('png')}
              className="px-5 py-2 rounded-xl bg-gradient-to-r from-cyan-500 via-blue-600 to-pink-500 hover:from-cyan-400 hover:to-pink-400 disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 shadow-lg shadow-cyan-500/25 cursor-pointer transition-all active:scale-95"
            >
              {isDownloading === 'png' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>
                {actualPages > 1 ? `Baixar ${actualPages} Artes PNG (HD)` : 'Baixar Arte PNG (HD)'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
