/**
 * Helpers to trigger native browser/webview file downloads and print sheets.
 */

export function downloadBlob(content: string, filename: string, mimeType: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function openPrintableStatement(html: string, month: string = 'statement'): boolean {
  if (typeof window === 'undefined') return false;

  try {
    const printWindow = window.open('', '_blank');
    if (printWindow && printWindow.document) {
      printWindow.document.write(html);
      printWindow.document.close();
      printWindow.focus();
      setTimeout(() => {
        printWindow.print();
      }, 250);
      return true;
    }
  } catch {
    // window.open blocked by webview
  }

  // Graceful fallback for Tauri Desktop webview: download clean statement HTML directly
  downloadBlob(html, `rico-statement-${month}.html`, 'text/html;charset=utf-8;');
  return false;
}
