import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileCheck2,
  FileText,
  Grid3x3,
  ListTree,
  PenTool,
  SlidersHorizontal,
} from 'lucide-react';
import { ContentPanel } from './components/ContentPanel';
import { FacingSheetPanel } from './components/FacingSheetPanel';
import { FacingSheetPreview } from './components/FacingSheetPreview';
import { LinesPanel } from './components/LinesPanel';
import { PagePanel } from './components/PagePanel';
import { PreviewDesk } from './components/PreviewDesk';
import { StylePanel } from './components/StylePanel';
import { TopHeader } from './components/TopHeader';
import {
  DEFAULT_CONFIG,
  DEFAULT_MARKDOWN,
  ENGLISH_FONTS,
  MY_HANDWRITING_FONT,
  STYLE_PRESETS,
} from './constants/fontsAndPresets';
import { GlyphTestApp } from './glyph-test/GlyphTestApp';
import { buildCenterlineManifestMap } from './glyph-test/centerlineEngine';
import type {
  CenterlineManifest,
  GlyphManifest,
  GlyphStrokeEdit,
  LoadedGlyphData,
  MetricsOverrides,
  PrecomputedGlyphCenterline,
  ReversedStrokesMap,
  StrokeEditsMap,
} from './glyph-test/types';
import {
  loadGlyphFallbacksFromStorage,
  loadGlyphOverridesFromStorage,
  loadReversedStrokesFromStorage,
  loadStrokeEditsFromStorage,
  saveGlyphFallbacksToStorage,
  saveGlyphOverridesToStorage,
  saveReversedStrokesToStorage,
  saveStrokeEditsToStorage,
} from './glyph-test/variantPicker';
import type {
  BlockSpacingOverrides,
  HandwritingConfig,
  InputMode,
  InspectorTab,
  LineOverride,
  RenderedPageMeta,
  SpacingBlockType,
  SpacingOverrides,
} from './types/handwriting';
import {
  DEFAULT_FACING_SHEET_CONFIG,
  type FacingSheetConfig,
  type FacingSheetStyle,
  type FacingSheetTemplate,
} from './types/facingSheet';
import {
  EXPORT_DPI,
  PREVIEW_DPI,
  renderDocumentToCanvases,
} from './utils/canvasRenderer';
import { releaseCanvas } from './utils/canvasDiagnostics';
import { containsArabic, parseMarkdownToLines } from './utils/documentParser';
import { exportPageToPng, exportPagesToPdf } from './utils/exportUtils';
import {
  fileToDataUrl,
  loadImageElement,
  rasterizePdfFirstPage,
  renderFacingSheetToCanvas,
  type FacingSheetRenderResult,
} from './utils/facingSheetRenderer';
import {
  clearAllFacingSheetBrowserData,
  loadFacingSheetConfig,
  loadFacingSheetTemplates,
  loadSheetAssetDataUrl,
  loadSignatureAssetDataUrl,
  saveFacingSheetConfig,
  saveFacingSheetTemplates,
  saveSheetAssetDataUrl,
  saveSignatureAssetDataUrl,
} from './utils/facingSheetStorage';
import {
  cleanSpacingOverrides,
  loadBlockSpacingFromStorage,
  saveBlockSpacingToStorage,
} from './utils/spacingResolver';

const INSPECTOR_TABS: Array<{
  id: InspectorTab;
  label: string;
  icon: typeof FileText;
}> = [
  { id: 'content', label: 'Content', icon: FileText },
  { id: 'style', label: 'Style', icon: PenTool },
  { id: 'page', label: 'Page', icon: SlidersHorizontal },
  { id: 'lines', label: 'Lines', icon: ListTree },
  { id: 'facing-sheet', label: 'Facing Sheet', icon: FileCheck2 },
  { id: 'glyphs', label: 'Glyph editor', icon: Grid3x3 },
];

export default function App() {
  const [markdown, setMarkdown] = useState<string>(DEFAULT_MARKDOWN);
  const [inputMode, setInputMode] = useState<InputMode>('markdown');
  const [activeTab, setActiveTab] = useState<InspectorTab>('content');
  const [mobilePane, setMobilePane] = useState<'controls' | 'preview'>('controls');

  const [config, setConfig] = useState<HandwritingConfig>(DEFAULT_CONFIG);
  const [activePresetId, setActivePresetId] = useState<string | null>(
    'ballpoint-notebook'
  );
  const [lineOverrides, setLineOverrides] = useState<
    Record<number, LineOverride>
  >({});
  const [blockSpacingOverrides, setBlockSpacingOverrides] =
    useState<BlockSpacingOverrides>(loadBlockSpacingFromStorage);
  const [selectedLineIndex, setSelectedLineIndex] = useState<number | null>(0);

  const [canvases, setCanvases] = useState<HTMLCanvasElement[]>([]);
  const [pagesMeta, setPagesMeta] = useState<RenderedPageMeta[]>([]);
  const [missingGlyphChars, setMissingGlyphChars] = useState<string[]>([]);
  const [fontsVersion, setFontsVersion] = useState<number>(0);
  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [isExportingPdf, setIsExportingPdf] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Facing Sheet (browser-only IndexedDB + localStorage; never committed to repo)
  const [facingSheetConfig, setFacingSheetConfig] = useState<FacingSheetConfig>(
    loadFacingSheetConfig
  );
  const [facingSheetTemplates, setFacingSheetTemplates] = useState<
    FacingSheetTemplate[]
  >(loadFacingSheetTemplates);
  const [sheetImg, setSheetImg] = useState<HTMLImageElement | null>(null);
  const [signatureImg, setSignatureImg] = useState<HTMLImageElement | null>(null);
  const [selectedFsFieldId, setSelectedFsFieldId] = useState<string | null>(null);
  const [fsPdfPageWarning, setFsPdfPageWarning] = useState<string | null>(null);
  const [fsRenderError, setFsRenderError] = useState<string | null>(null);
  const [fsPreviewResult, setFsPreviewResult] =
    useState<FacingSheetRenderResult | null>(null);

  // Shared scanned PNG glyph library & persisted manual metrics
  const [glyphManifest, setGlyphManifest] = useState<GlyphManifest | null>(null);
  const [glyphError, setGlyphError] = useState<string | null>(null);
  const [glyphOverrides, setGlyphOverrides] = useState<MetricsOverrides>(
    loadGlyphOverridesFromStorage
  );
  const [glyphFallbackList, setGlyphFallbackList] = useState<string[]>(
    loadGlyphFallbacksFromStorage
  );
  const [glyphReversedStrokes, setGlyphReversedStrokes] = useState<ReversedStrokesMap>(
    loadReversedStrokesFromStorage
  );
  const [glyphStrokeEdits, setGlyphStrokeEdits] = useState<StrokeEditsMap>(
    loadStrokeEditsFromStorage
  );
  const [glyphCenterlines, setGlyphCenterlines] = useState<
    Map<string, PrecomputedGlyphCenterline>
  >(() => new Map());
  const glyphImageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [glyphCacheVersion, setGlyphCacheVersion] = useState<number>(0);
  const [glyphsReady, setGlyphsReady] = useState<boolean>(false);
  const glyphLoadStartedRef = useRef<boolean>(false);

  const glyphFallbackIds = useMemo(
    () => new Set(glyphFallbackList),
    [glyphFallbackList]
  );

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const parsedLines = useMemo(
    () => parseMarkdownToLines(markdown),
    [markdown]
  );

  const wordCount = useMemo(() => {
    const trimmed = markdown.trim();
    if (!trimmed) return 0;
    return trimmed
      .replace(/\[fs:\d+(?:\.\d+)?\]/gi, '')
      .split(/\s+/)
      .filter(Boolean).length;
  }, [markdown]);

  const hasText = useMemo(
    () => parsedLines.some((line) => line.blockType !== 'blank'),
    [parsedLines]
  );

  const hasArabicContent = useMemo(
    () =>
      parsedLines.some(
        (line) =>
          line.blockType !== 'blank' &&
          (line.direction === 'rtl' ||
            lineOverrides[line.index]?.direction === 'rtl' ||
            containsArabic(line.rawLine))
      ),
    [parsedLines, lineOverrides]
  );

  // Ensure active English & Arabic fonts are fully loaded before canvas measurement/drawing
  useEffect(() => {
    let cancelled = false;
    const activeEn = config.customEnglishFont
      ? config.customEnglishFont.family
      : config.englishFont;
    const activeAr = config.customArabicFont
      ? config.customArabicFont.family
      : config.arabicFont;

    const companionEn =
      config.glyphVariantMixing && !config.customEnglishFont
        ? ENGLISH_FONTS.find((f) => f.family === config.englishFont)?.companionFamily
        : undefined;

    const loadActiveFonts = async () => {
      if (!('fonts' in document)) return;
      try {
        const loads: Array<Promise<unknown>> = [
          document.fonts.load(`400 32px "${activeEn}"`),
          document.fonts.load(`700 32px "${activeEn}"`),
          document.fonts.load(`200 32px "${activeAr}"`, 'ابتثجحخد'),
          document.fonts.load(`300 32px "${activeAr}"`, 'ابتثجحخد'),
          document.fonts.load(`400 32px "${activeAr}"`, 'ابتثجحخد'),
          document.fonts.load(`500 32px "${activeAr}"`, 'ابتثجحخد'),
          document.fonts.load(`600 32px "${activeAr}"`, 'ابتثجحخد'),
          document.fonts.ready,
        ];
        if (companionEn) {
          loads.push(document.fonts.load(`400 32px "${companionEn}"`));
        }
        await Promise.allSettled(loads);
      } finally {
        if (!cancelled) {
          setFontsVersion((v) => v + 1);
        }
      }
    };

    void loadActiveFonts();
    return () => {
      cancelled = true;
    };
  }, [
    config.englishFont,
    config.arabicFont,
    config.customEnglishFont,
    config.customArabicFont,
    config.glyphVariantMixing,
    config.fontWeight,
    config.penProfile,
  ]);

  // Persist glyph editor metric overrides & fallback IDs so edits survive reloads
  useEffect(() => {
    saveGlyphOverridesToStorage(glyphOverrides);
  }, [glyphOverrides]);

  useEffect(() => {
    saveGlyphFallbacksToStorage(glyphFallbackList);
  }, [glyphFallbackList]);

  useEffect(() => {
    saveReversedStrokesToStorage(glyphReversedStrokes);
  }, [glyphReversedStrokes]);

  useEffect(() => {
    saveStrokeEditsToStorage(glyphStrokeEdits);
  }, [glyphStrokeEdits]);

  useEffect(() => {
    saveBlockSpacingToStorage(blockSpacingOverrides);
  }, [blockSpacingOverrides]);

  useEffect(() => {
    saveFacingSheetConfig(facingSheetConfig);
  }, [facingSheetConfig]);

  useEffect(() => {
    saveFacingSheetTemplates(facingSheetTemplates);
  }, [facingSheetTemplates]);

  // Hydrate browser-only facing sheet & signature images from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [sheetDataUrl, sigDataUrl] = await Promise.all([
        loadSheetAssetDataUrl(),
        loadSignatureAssetDataUrl(),
      ]);
      if (cancelled) return;
      if (sheetDataUrl) {
        try {
          const img = await loadImageElement(sheetDataUrl);
          if (!cancelled) setSheetImg(img);
        } catch {
          // ignore corrupt cached image
        }
      }
      if (sigDataUrl) {
        try {
          const img = await loadImageElement(sigDataUrl);
          if (!cancelled) setSignatureImg(img);
        } catch {
          // ignore corrupt cached image
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleToggleGlyphFallback = useCallback((glyphId: string) => {
    setGlyphFallbackList((prev) =>
      prev.includes(glyphId) ? prev.filter((id) => id !== glyphId) : [...prev, glyphId]
    );
  }, []);

  const handleSetGlyphFallbacks = useCallback((ids: string[]) => {
    setGlyphFallbackList(Array.from(new Set(ids)));
  }, []);

  const handleToggleReverseStroke = useCallback((glyphId: string, strokeIndex: number) => {
    setGlyphReversedStrokes((prev) => {
      const curr = prev[glyphId] ?? [];
      const next = curr.includes(strokeIndex)
        ? curr.filter((idx) => idx !== strokeIndex)
        : [...curr, strokeIndex];
      const copy = { ...prev };
      if (next.length === 0) delete copy[glyphId];
      else copy[glyphId] = next;
      return copy;
    });
  }, []);

  const handleChangeStrokeEdit = useCallback((glyphId: string, next: GlyphStrokeEdit | null) => {
    setGlyphStrokeEdits((prev) => {
      const copy = { ...prev };
      if (!next || next.strokes.length === 0) {
        delete copy[glyphId];
      } else {
        copy[glyphId] = next;
      }
      return copy;
    });
  }, []);

  const handleResetGlyphAll = useCallback((glyphId: string) => {
    setGlyphOverrides((prev) => {
      const copy = { ...prev };
      delete copy[glyphId];
      return copy;
    });
    setGlyphStrokeEdits((prev) => {
      const copy = { ...prev };
      delete copy[glyphId];
      return copy;
    });
    setGlyphReversedStrokes((prev) => {
      const copy = { ...prev };
      delete copy[glyphId];
      return copy;
    });
  }, []);

  const usingMyHandwriting =
    !config.customEnglishFont && config.englishFont === MY_HANDWRITING_FONT;

  // Load glyph manifest, precomputed centerlines & PNGs on demand
  useEffect(() => {
    if (glyphLoadStartedRef.current) return;
    if (activeTab !== 'glyphs' && activeTab !== 'facing-sheet' && !usingMyHandwriting) return;
    glyphLoadStartedRef.current = true;

    let cancelled = false;

    const manifestPromise = fetch('/glyphs/manifest.json').then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status} loading /glyphs/manifest.json`);
      return res.json() as Promise<GlyphManifest>;
    });

    const centerlinePromise = fetch('/glyphs/centerlines.json')
      .then((res) => (res.ok ? (res.json() as Promise<CenterlineManifest>) : null))
      .catch(() => null);

    Promise.all([manifestPromise, centerlinePromise])
      .then(([manifest, clManifest]) => {
        if (cancelled) return;
        if (clManifest) {
          setGlyphCenterlines(buildCenterlineManifestMap(clManifest));
        }
        setGlyphManifest(manifest);

        const cache = glyphImageCacheRef.current;
        let done = 0;
        const total = manifest.glyphs.length;
        const onSettled = () => {
          done += 1;
          if (cancelled) return;
          if (done === total) {
            setGlyphsReady(true);
            setGlyphCacheVersion((v) => v + 1);
          } else if (done % 32 === 0) {
            setGlyphCacheVersion((v) => v + 1);
          }
        };

        for (const g of manifest.glyphs) {
          if (cache.has(g.id)) {
            onSettled();
            continue;
          }
          const img = new Image();
          img.onload = onSettled;
          img.onerror = onSettled;
          img.src = g.file;
          cache.set(g.id, img);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setGlyphError(err instanceof Error ? err.message : String(err));
          glyphLoadStartedRef.current = false;
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, usingMyHandwriting]);

  const glyphData = useMemo<LoadedGlyphData | null>(() => {
    if (!glyphManifest) return null;
    return {
      manifest: glyphManifest,
      overrides: glyphOverrides,
      images: glyphImageCacheRef.current,
      centerlines: glyphCenterlines,
      fallbackIds: glyphFallbackIds,
      reversedStrokes: glyphReversedStrokes,
      strokeEdits: glyphStrokeEdits,
      ready: glyphsReady,
    };
  }, [
    glyphManifest,
    glyphOverrides,
    glyphCenterlines,
    glyphFallbackIds,
    glyphReversedStrokes,
    glyphStrokeEdits,
    glyphsReady,
  ]);

  // Debounced multi-page canvas rendering at snappy 150 DPI for live interactive preview
  useEffect(() => {
    if (!hasText) {
      setCanvases([]);
      setPagesMeta([]);
      setMissingGlyphChars([]);
      setIsRendering(false);
      return;
    }

    if (usingMyHandwriting && (!glyphData || !glyphData.ready)) {
      setIsRendering(true);
      return;
    }

    setIsRendering(true);
    setRenderError(null);
    const delay = config.scanEnabled ? 105 : 50;
    const handle = window.setTimeout(() => {
      try {
        const result = renderDocumentToCanvases(parsedLines, lineOverrides, config, {
          targetDpi: PREVIEW_DPI,
          glyphData,
          blockSpacingOverrides,
        });
        setCanvases(result.canvases);
        setPagesMeta(result.pagesMeta);
        setMissingGlyphChars(result.missingGlyphChars);
        if (result.canvases.length === 0) {
          setRenderError('Renderer returned 0 pages. Canvas 2D context may be unavailable.');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('Answer page render failed:', err);
        setCanvases([]);
        setPagesMeta([]);
        setRenderError(`Answer page render failed: ${msg}`);
      } finally {
        setIsRendering(false);
      }
    }, delay);

    return () => window.clearTimeout(handle);
  }, [
    parsedLines,
    lineOverrides,
    blockSpacingOverrides,
    config,
    fontsVersion,
    hasText,
    usingMyHandwriting,
    glyphData,
    glyphCacheVersion,
  ]);

  // Live Facing Sheet preview render (150 DPI, shares pipeline with 300 DPI export)
  useEffect(() => {
    if (activeTab !== 'facing-sheet') return;
    const delay = config.scanEnabled ? 105 : 35;
    const handle = window.setTimeout(() => {
      try {
        setFsRenderError(null);
        const res = renderFacingSheetToCanvas(
          facingSheetConfig,
          config,
          sheetImg,
          signatureImg,
          glyphData?.ready ? glyphData : null,
          PREVIEW_DPI
        );
        setFsPreviewResult(res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('Facing sheet render failed:', err);
        setFsPreviewResult(null);
        setFsRenderError(`Facing Sheet render failed: ${msg}`);
        setFsPdfPageWarning(`Preview render error: ${msg}`);
      }
    }, delay);
    return () => window.clearTimeout(handle);
  }, [
    activeTab,
    facingSheetConfig,
    config,
    fontsVersion,
    sheetImg,
    signatureImg,
    glyphData,
    glyphCacheVersion,
  ]);

  // Immediately release superseded preview canvases so GPU/backing memory never waits on GC.
  // Only releases canvases no longer held in active state (never touches export canvases).
  const prevCanvasesRef = useRef<HTMLCanvasElement[]>([]);
  useEffect(() => {
    const prev = prevCanvasesRef.current;
    prevCanvasesRef.current = canvases;
    for (const c of prev) {
      if (!canvases.includes(c)) releaseCanvas(c);
    }
  }, [canvases]);

  const prevFsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const next = fsPreviewResult?.canvas ?? null;
    const prev = prevFsCanvasRef.current;
    prevFsCanvasRef.current = next;
    if (prev && prev !== next) {
      releaseCanvas(prev);
    }
  }, [fsPreviewResult]);

  const handleUpdateFacingSheetConfig = useCallback(
    (patch: Partial<FacingSheetConfig>) => {
      setFacingSheetConfig((prev) => ({ ...prev, ...patch }));
    },
    []
  );

  const handleUpdateFacingSheetStyle = useCallback(
    (patch: Partial<FacingSheetStyle>) => {
      setFacingSheetConfig((prev) => ({
        ...prev,
        style: { ...prev.style, ...patch },
      }));
    },
    []
  );

  const handleUploadFacingSheet = useCallback(
    async (file: File) => {
      try {
        const isPdf =
          file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
        let dataUrl = '';
        if (isPdf) {
          const raster = await rasterizePdfFirstPage(file);
          dataUrl = raster.dataUrl;
          if (raster.isBlank) {
            setFsPdfPageWarning(
              'Page 1 of this PDF rendered blank white. Check that page 1 contains content or export page 1 as PNG/JPG and upload that.'
            );
          } else if (raster.pageCount > 1) {
            setFsPdfPageWarning(
              `This PDF has ${raster.pageCount} pages. Only page 1 is used as the facing sheet.`
            );
          } else {
            setFsPdfPageWarning(null);
          }
        } else {
          dataUrl = await fileToDataUrl(file);
          setFsPdfPageWarning(null);
        }
        const img = await loadImageElement(dataUrl);
        await saveSheetAssetDataUrl(dataUrl);
        setSheetImg(img);
        setFacingSheetConfig((prev) => ({
          ...prev,
          enabled: true,
          sheetFileName: file.name,
          sheetIsPdf: isPdf,
        }));
        showToast(`Loaded facing sheet: ${file.name}`);
      } catch (err) {
        console.error('Facing sheet upload failed:', err);
        showToast(
          `Could not read facing sheet: ${err instanceof Error ? err.message : 'use PNG, JPG, or a valid PDF.'}`
        );
      }
    },
    [showToast]
  );

  const handleClearFacingSheet = useCallback(() => {
    setSheetImg(null);
    setFsPdfPageWarning(null);
    void saveSheetAssetDataUrl(null);
    setFacingSheetConfig((prev) => ({
      ...prev,
      sheetFileName: '',
      sheetIsPdf: false,
    }));
    showToast('Removed facing sheet image');
  }, [showToast]);

  const handleUploadSignature = useCallback(
    async (file: File) => {
      try {
        const dataUrl = await fileToDataUrl(file);
        const img = await loadImageElement(dataUrl);
        await saveSignatureAssetDataUrl(dataUrl);
        setSignatureImg(img);
        showToast('Signature loaded with white background removed');
      } catch {
        showToast('Could not load that signature image.');
      }
    },
    [showToast]
  );

  const handleClearSignature = useCallback(() => {
    setSignatureImg(null);
    void saveSignatureAssetDataUrl(null);
    showToast('Removed signature');
  }, [showToast]);

  const handleSaveFacingSheetTemplate = useCallback(
    (name: string) => {
      const tpl: FacingSheetTemplate = {
        id: `tpl_${Date.now()}`,
        name,
        createdAt: Date.now(),
        fields: facingSheetConfig.fields.map((f) => ({
          id: f.id,
          label: f.label,
          xPct: f.xPct,
          yPct: f.yPct,
          ...(f.fontSize !== undefined ? { fontSize: f.fontSize } : {}),
        })),
        signature: { ...facingSheetConfig.signature },
      };
      setFacingSheetTemplates((prev) => [tpl, ...prev]);
      showToast(`Saved template "${name}" in this browser`);
    },
    [facingSheetConfig.fields, facingSheetConfig.signature, showToast]
  );

  const handleApplyFacingSheetTemplate = useCallback(
    (templateId: string) => {
      const tpl = facingSheetTemplates.find((t) => t.id === templateId);
      if (!tpl) return;
      setFacingSheetConfig((prev) => {
        const existingValues = new Map(prev.fields.map((f) => [f.id, f.value]));
        return {
          ...prev,
          fields: tpl.fields.map((tf) => ({
            id: tf.id,
            label: tf.label,
            value: existingValues.get(tf.id) ?? '',
            xPct: tf.xPct,
            yPct: tf.yPct,
            ...(tf.fontSize !== undefined ? { fontSize: tf.fontSize } : {}),
          })),
          signature: { ...tpl.signature },
        };
      });
      showToast(`Applied template "${tpl.name}"`);
    },
    [facingSheetTemplates, showToast]
  );

  const handleDeleteFacingSheetTemplate = useCallback(
    (templateId: string) => {
      setFacingSheetTemplates((prev) => prev.filter((t) => t.id !== templateId));
      showToast('Deleted saved template');
    },
    [showToast]
  );

  const handleClearAllFacingSheetData = useCallback(async () => {
    await clearAllFacingSheetBrowserData();
    setSheetImg(null);
    setSignatureImg(null);
    setFsPdfPageWarning(null);
    setFacingSheetTemplates([]);
    setFacingSheetConfig(DEFAULT_FACING_SHEET_CONFIG);
    setSelectedFsFieldId(null);
    showToast('Cleared all facing sheet details, images, and templates');
  }, [showToast]);

  const handleUpdateConfig = useCallback((patch: Partial<HandwritingConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
    setActivePresetId(null);
  }, []);

  const handleSelectPreset = useCallback(
    (presetId: string) => {
      const preset = STYLE_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      setConfig((prev) => ({
        ...prev,
        ...preset.patch,
        customEnglishFont: null,
        customArabicFont: null,
      }));
      setActivePresetId(preset.id);
      showToast(`Applied preset: ${preset.name}`);
    },
    [showToast]
  );

  const handleReseed = useCallback(() => {
    setConfig((prev) => ({ ...prev, randomSeed: prev.randomSeed + 1 }));
  }, []);

  const handleUploadCustomFont = useCallback(
    async (script: 'english' | 'arabic', file: File) => {
      const validExt = /\.(ttf|woff|woff2|otf)$/i.test(file.name);
      if (!validExt) {
        showToast('Unsupported font format. Use .ttf, .woff, .woff2, or .otf.');
        return;
      }

      try {
        const buffer = await file.arrayBuffer();
        const baseName = file.name.replace(/\.[^/.]+$/, '');
        const uniqueFamily = `Custom_${script}_${Date.now()}`;
        const fontFace = new FontFace(uniqueFamily, buffer);
        const loadedFace = await fontFace.load();
        document.fonts.add(loadedFace);

        const record = {
          name: baseName,
          family: uniqueFamily,
          fileName: file.name,
        };

        setConfig((prev) =>
          script === 'english'
            ? { ...prev, customEnglishFont: record }
            : { ...prev, customArabicFont: record }
        );
        setActivePresetId(null);
        setFontsVersion((v) => v + 1);
        showToast(
          `Loaded custom ${script === 'english' ? 'English' : 'Arabic'} font: ${baseName}`
        );
      } catch {
        showToast('Could not load that font file. Check that the font is valid.');
      }
    },
    [showToast]
  );

  const handleClearCustomFont = useCallback(
    (script: 'english' | 'arabic') => {
      setConfig((prev) =>
        script === 'english'
          ? { ...prev, customEnglishFont: null }
          : { ...prev, customArabicFont: null }
      );
      showToast(
        `Switched back to built-in ${script === 'english' ? 'English' : 'Arabic'} font`
      );
    },
    [showToast]
  );

  const handleUpdateLineOverride = useCallback(
    (index: number, patch: Partial<LineOverride>) => {
      setLineOverrides((prev) => {
        const current = prev[index] ?? {};
        const merged: LineOverride = { ...current, ...patch };
        // Delete keys explicitly set to undefined so unset values inherit and are never stored as copies
        const cleaned: LineOverride = {};
        (Object.keys(merged) as Array<keyof LineOverride>).forEach((k) => {
          const val = merged[k];
          if (val !== undefined) {
            (cleaned as Record<string, unknown>)[k] = val;
          }
        });
        const next = { ...prev };
        if (Object.keys(cleaned).length === 0) {
          delete next[index];
        } else {
          next[index] = cleaned;
        }
        return next;
      });
    },
    []
  );

  const handleResetLineOverride = useCallback((index: number) => {
    setLineOverrides((prev) => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
  }, []);

  const handleUpdateBlockSpacing = useCallback(
    (blockType: SpacingBlockType, patch: Partial<SpacingOverrides>) => {
      setBlockSpacingOverrides((prev) => {
        const current = prev[blockType] ?? {};
        const merged: SpacingOverrides = { ...current, ...patch };
        const cleaned = cleanSpacingOverrides(merged);
        const next: BlockSpacingOverrides = { ...prev };
        if (!cleaned) {
          delete next[blockType];
        } else {
          next[blockType] = cleaned;
        }
        return next;
      });
    },
    []
  );

  const handleResetBlockSpacing = useCallback((blockType: SpacingBlockType) => {
    setBlockSpacingOverrides((prev) => {
      const next: BlockSpacingOverrides = { ...prev };
      delete next[blockType];
      return next;
    });
  }, []);

  const handleResetAllOverrides = useCallback(() => {
    setLineOverrides({});
    showToast('Reset all per-line customizations');
  }, [showToast]);

  const handleBatchApply = useCallback(
    (scope: 'all' | 'headings' | 'normal', sourceOverride: LineOverride) => {
      const nextOverrides: Record<number, LineOverride> = { ...lineOverrides };
      let affected = 0;

      parsedLines.forEach((line) => {
        const isHeading = line.blockType.startsWith('h');
        const isNormal =
          line.blockType === 'paragraph' || line.blockType === 'bullet';

        const shouldApply =
          scope === 'all' ||
          (scope === 'headings' && isHeading) ||
          (scope === 'normal' && isNormal);

        if (shouldApply) {
          nextOverrides[line.index] = {
            ...nextOverrides[line.index],
            ...sourceOverride,
          };
          affected += 1;
        }
      });

      setLineOverrides(nextOverrides);
      const label =
        scope === 'all'
          ? 'all lines'
          : scope === 'headings'
          ? 'all headings'
          : 'all body lines';
      showToast(`Applied line style to ${affected} ${label}`);
    },
    [lineOverrides, parsedLines, showToast]
  );

  const handleEditRawLine = useCallback((index: number, nextRawLine: string) => {
    setMarkdown((prev) => {
      const split = prev.replace(/\r\n/g, '\n').split('\n');
      if (index < 0 || index >= split.length) return prev;
      split[index] = nextRawLine;
      return split.join('\n');
    });
  }, []);

  const handleExportPdf = useCallback(() => {
    const includeFacingSheet = facingSheetConfig.enabled && Boolean(sheetImg);
    if (!hasText && !includeFacingSheet) return;
    if (usingMyHandwriting && (!glyphData || !glyphData.ready)) {
      showToast('Waiting for My Handwriting glyphs to finish loading…');
      return;
    }
    setIsExportingPdf(true);
    // Yield a frame so button state updates visibly before crisp 300 DPI render & jsPDF pack
    window.setTimeout(() => {
      try {
        const hiRes = hasText
          ? renderDocumentToCanvases(parsedLines, lineOverrides, config, {
              targetDpi: EXPORT_DPI,
              glyphData,
              blockSpacingOverrides,
            })
          : { canvases: [] as HTMLCanvasElement[] };

        const pagesToExport = includeFacingSheet
          ? [
              renderFacingSheetToCanvas(
                facingSheetConfig,
                config,
                sheetImg,
                signatureImg,
                glyphData,
                EXPORT_DPI
              ).canvas,
              ...hiRes.canvases,
            ]
          : hiRes.canvases;

        exportPagesToPdf(pagesToExport, 'handwritten_assignment.pdf', {
          useScanCompression: config.scanEnabled,
          jpegQuality: config.pdfJpegQuality,
        });
        const modeLabel = config.scanEnabled
          ? `300 DPI scan JPEG (${Math.round(config.pdfJpegQuality * 100)}%)`
          : '300 DPI lossless PNG';
        showToast(
          `Exported ${pagesToExport.length}-page handwritten_assignment.pdf (${modeLabel})`
        );
      } catch {
        showToast('PDF export encountered an error. Please try again.');
      } finally {
        setIsExportingPdf(false);
      }
    }, 30);
  }, [
    hasText,
    usingMyHandwriting,
    facingSheetConfig,
    sheetImg,
    signatureImg,
    glyphData,
    parsedLines,
    lineOverrides,
    blockSpacingOverrides,
    config,
    showToast,
  ]);

  const handleDownloadPng = useCallback(
    (pageIndex: number) => {
      if (!hasText) return;
      if (usingMyHandwriting && (!glyphData || !glyphData.ready)) {
        showToast('Waiting for My Handwriting glyphs to finish loading…');
        return;
      }
      const hiRes = renderDocumentToCanvases(parsedLines, lineOverrides, config, {
        targetDpi: EXPORT_DPI,
        glyphData,
        blockSpacingOverrides,
      });
      const target = hiRes.canvases[pageIndex];
      if (!target) return;
      exportPageToPng(target, pageIndex + 1);
      showToast(`Saved 300 DPI handwritten_page_${pageIndex + 1}.png`);
    },
    [
      hasText,
      usingMyHandwriting,
      glyphData,
      parsedLines,
      lineOverrides,
      blockSpacingOverrides,
      config,
      showToast,
    ]
  );

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#F4F5F7]">
      {/* Strict 3-Zone Top Header */}
      <TopHeader
        activePresetId={activePresetId}
        onSelectPreset={handleSelectPreset}
        onExportPdf={handleExportPdf}
        isExportingPdf={isExportingPdf}
        hasPages={canvases.length > 0 || (facingSheetConfig.enabled && Boolean(sheetImg))}
      />

      {/* Mobile Responsive View Switcher (< 1024px) */}
      {activeTab !== 'glyphs' && (
        <div className="lg:hidden shrink-0 bg-white border-b border-[#E4E6EB] px-4 py-1.5 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMobilePane('controls')}
            className={`flex-1 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              mobilePane === 'controls'
                ? 'bg-[#1E3A8A] text-white'
                : 'bg-[#F3F4F6] text-[#374151]'
            }`}
          >
            Editor &amp; Style
          </button>
          <button
            type="button"
            onClick={() => setMobilePane('preview')}
            className={`flex-1 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer font-mono tabular-nums ${
              mobilePane === 'preview'
                ? 'bg-[#1E3A8A] text-white'
                : 'bg-[#F3F4F6] text-[#374151]'
            }`}
          >
            Preview ({canvases.length})
          </button>
        </div>
      )}

      {/* Main Split Studio Workspace (or full-width Glyph Editor tab) */}
      {activeTab === 'glyphs' ? (
        <main className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div
            role="tablist"
            aria-label="Control categories"
            className="flex shrink-0 items-center border-b border-[#E4E6EB] bg-white px-2 overflow-x-auto"
          >
            {INSPECTOR_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  type="button"
                  aria-selected={isActive}
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative flex items-center justify-center gap-1.5 px-4 py-3 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#1E3A8A]/40 ${
                    isActive
                      ? 'text-[#1E3A8A] font-semibold'
                      : 'text-[#4B5563] hover:text-[#111827] hover:bg-[#F9FAFB]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{tab.label}</span>
                  {isActive && (
                    <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#1E3A8A]" />
                  )}
                </button>
              );
            })}
          </div>
          <div className="flex-1 min-h-0 overflow-hidden">
            <GlyphTestApp
              manifest={glyphManifest}
              error={glyphError}
              overrides={glyphOverrides}
              imageCache={glyphImageCacheRef.current}
              centerlines={glyphCenterlines}
              reversedStrokes={glyphReversedStrokes}
              strokeEdits={glyphStrokeEdits}
              fallbackIds={glyphFallbackIds}
              strokeWidth={config.myHandwritingStrokeWidth ?? 7}
              strokeToORatio={config.myHandwritingStrokeToORatio ?? 0.115}
              smoothing={config.myHandwritingSmoothing ?? 0.45}
              pressureStrength={config.myHandwritingPressureStrength ?? 0.5}
              taperStrength={config.myHandwritingTaperStrength ?? 0.35}
              taperLengthPct={config.myHandwritingTaperLengthPct ?? 0.12}
              cacheVersion={glyphCacheVersion}
              onChangeOverrides={setGlyphOverrides}
              onToggleFallback={handleToggleGlyphFallback}
              onSetFallbacks={handleSetGlyphFallbacks}
              onToggleReverseStroke={handleToggleReverseStroke}
              onSetReversedStrokes={setGlyphReversedStrokes}
              onChangeStrokeEdit={handleChangeStrokeEdit}
              onSetStrokeEdits={setGlyphStrokeEdits}
              onResetGlyphAll={handleResetGlyphAll}
              onChangeStrokeWidth={(w, ratio) =>
                handleUpdateConfig({
                  myHandwritingStrokeWidth: w,
                  myHandwritingStrokeToORatio: ratio,
                })
              }
              onChangeSmoothing={(s) => handleUpdateConfig({ myHandwritingSmoothing: s })}
              onChangePressureStrength={(p) =>
                handleUpdateConfig({ myHandwritingPressureStrength: p })
              }
              onChangeTaperStrength={(ts) =>
                handleUpdateConfig({ myHandwritingTaperStrength: ts })
              }
              onChangeTaperLengthPct={(tl) =>
                handleUpdateConfig({ myHandwritingTaperLengthPct: tl })
              }
              onNotify={showToast}
            />
          </div>
        </main>
      ) : (
        <main className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
          {/* Left Tabbed Inspector Sidebar */}
          <aside
            aria-label="Handwriting controls"
            className={`${
              mobilePane === 'controls' ? 'flex' : 'hidden'
            } lg:flex flex-col w-full lg:w-[468px] xl:w-[492px] shrink-0 bg-white border-r border-[#E4E6EB] min-h-0`}
          >
            {/* Inspector Tabs */}
            <div
              role="tablist"
              aria-label="Control categories"
              className="flex border-b border-[#E4E6EB] bg-white shrink-0 overflow-x-auto"
            >
              {INSPECTOR_TABS.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    role="tab"
                    type="button"
                    aria-selected={isActive}
                    onClick={() => setActiveTab(tab.id)}
                    className={`relative flex flex-1 items-center justify-center gap-1 px-2 py-3 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#1E3A8A]/40 ${
                      isActive
                        ? 'text-[#1E3A8A] font-semibold'
                        : 'text-[#4B5563] hover:text-[#111827] hover:bg-[#F9FAFB]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{tab.label}</span>
                    {isActive && (
                      <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#1E3A8A]" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Active Tab Panel */}
            <div className="flex-1 min-h-0 overflow-hidden">
              {activeTab === 'content' && (
                <ContentPanel
                  markdown={markdown}
                  onChangeMarkdown={setMarkdown}
                  inputMode={inputMode}
                  onChangeInputMode={setInputMode}
                  wordCount={wordCount}
                  lineCount={parsedLines.length}
                  onNotify={showToast}
                />
              )}

              {activeTab === 'style' && (
                <StylePanel
                  config={config}
                  hasArabic={hasArabicContent}
                  onUpdateConfig={handleUpdateConfig}
                  onUploadCustomFont={handleUploadCustomFont}
                  onClearCustomFont={handleClearCustomFont}
                  onReseed={handleReseed}
                  onOpenGlyphEditor={() => setActiveTab('glyphs')}
                />
              )}

              {activeTab === 'page' && (
                <PagePanel
                  config={config}
                  onUpdateConfig={handleUpdateConfig}
                />
              )}

              {activeTab === 'lines' && (
                <LinesPanel
                  lines={parsedLines}
                  overrides={lineOverrides}
                  blockSpacingOverrides={blockSpacingOverrides}
                  selectedLineIndex={selectedLineIndex}
                  config={config}
                  onSelectLine={setSelectedLineIndex}
                  onUpdateLineOverride={handleUpdateLineOverride}
                  onResetLineOverride={handleResetLineOverride}
                  onUpdateBlockSpacing={handleUpdateBlockSpacing}
                  onResetBlockSpacing={handleResetBlockSpacing}
                  onResetAllOverrides={handleResetAllOverrides}
                  onBatchApply={handleBatchApply}
                  onEditRawLine={handleEditRawLine}
                />
              )}

              {activeTab === 'facing-sheet' && (
                <FacingSheetPanel
                  config={facingSheetConfig}
                  documentConfig={config}
                  templates={facingSheetTemplates}
                  hasSheetImage={Boolean(sheetImg)}
                  hasSignatureImage={Boolean(signatureImg)}
                  selectedFieldId={selectedFsFieldId}
                  pdfPageWarning={fsPdfPageWarning}
                  layerErrors={fsPreviewResult?.layerErrors ?? []}
                  sheetDimensions={
                    sheetImg && sheetImg.naturalWidth > 0
                      ? { width: sheetImg.naturalWidth, height: sheetImg.naturalHeight }
                      : null
                  }
                  missingGlyphChars={fsPreviewResult?.missingGlyphChars ?? []}
                  overflowingFields={fsPreviewResult?.overflowingFields ?? []}
                  signatureOverflows={Boolean(fsPreviewResult?.signatureBox?.overflows)}
                  onSelectField={setSelectedFsFieldId}
                  onUpdateConfig={handleUpdateFacingSheetConfig}
                  onUpdateStyle={handleUpdateFacingSheetStyle}
                  onUploadSheet={handleUploadFacingSheet}
                  onClearSheet={handleClearFacingSheet}
                  onUploadSignature={handleUploadSignature}
                  onClearSignature={handleClearSignature}
                  onSaveTemplate={handleSaveFacingSheetTemplate}
                  onApplyTemplate={handleApplyFacingSheetTemplate}
                  onDeleteTemplate={handleDeleteFacingSheetTemplate}
                  onClearAllBrowserData={handleClearAllFacingSheetData}
                />
              )}
            </div>
          </aside>

          {/* Right Live Multi-Page Canvas Desk (or Interactive Facing Sheet Preview) */}
          <div
            className={`${
              mobilePane === 'preview' ? 'flex' : 'hidden'
            } lg:flex flex-1 min-w-0 min-h-0`}
          >
            {activeTab === 'facing-sheet' ? (
              <FacingSheetPreview
                config={facingSheetConfig}
                renderResult={fsPreviewResult}
                renderError={fsRenderError}
                hasSheetImage={Boolean(sheetImg)}
                hasSignatureImage={Boolean(signatureImg)}
                selectedFieldId={selectedFsFieldId}
                onSelectField={setSelectedFsFieldId}
                onUpdateConfig={handleUpdateFacingSheetConfig}
                onUploadSheetClick={() =>
                  document.getElementById('input-facing-sheet-file')?.click()
                }
              />
            ) : (
              <PreviewDesk
                canvases={canvases}
                pagesMeta={pagesMeta}
                missingGlyphChars={missingGlyphChars}
                glyphsLoading={usingMyHandwriting && (!glyphData || !glyphData.ready)}
                isRendering={isRendering}
                renderError={renderError}
                hasText={hasText}
                activePresetId={activePresetId}
                onSelectPreset={handleSelectPreset}
                onReseed={handleReseed}
                onDownloadPng={handleDownloadPng}
                onLoadSample={() => {
                  setMarkdown(DEFAULT_MARKDOWN);
                  showToast('Loaded bilingual sample document');
                }}
              />
            )}
          </div>
        </main>
      )}

      {/* Non-blocking Toast Notification */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-lg bg-[#111827] text-white text-xs font-medium shadow-lg border border-white/10"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
