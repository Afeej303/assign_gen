import { jsPDF } from 'jspdf';

export interface PdfExportOptions {
  /**
   * When false (default), embeds lossless PNG frames at 300 DPI so fine-tip 0.3mm strokes
   * stay razor sharp without compression ringing.
   * When true (scan simulation enabled), embeds JPEG at jpegQuality to mimic a scanned file.
   */
  useScanCompression?: boolean;
  jpegQuality?: number;
}

export function exportPagesToPdf(
  canvases: HTMLCanvasElement[],
  filename = 'handwritten_assignment.pdf',
  options: PdfExportOptions = {}
): void {
  if (canvases.length === 0) return;

  const useJpeg = Boolean(options.useScanCompression);
  const clampedQuality = Math.max(0.7, Math.min(0.95, options.jpegQuality ?? 0.84));

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pdfWidth = pdf.internal.pageSize.getWidth();
  const pdfHeight = pdf.internal.pageSize.getHeight();

  canvases.forEach((canvas, index) => {
    if (index > 0) {
      pdf.addPage('a4', 'portrait');
    }
    if (useJpeg) {
      const imgData = canvas.toDataURL('image/jpeg', clampedQuality);
      pdf.addImage(imgData, 'JPEG', 0, 0, pdfWidth, pdfHeight, undefined, 'MEDIUM');
    } else {
      const imgData = canvas.toDataURL('image/png');
      pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight, undefined, 'FAST');
    }
  });

  pdf.save(filename);
}

export function exportPageToPng(
  canvas: HTMLCanvasElement,
  pageNumber: number
): void {
  const link = document.createElement('a');
  link.download = `handwritten_page_${pageNumber}.png`;
  link.href = canvas.toDataURL('image/png');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
