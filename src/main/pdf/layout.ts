/** Page geometry and the printed footer for documents (no Electron imports, so it unit-tests). */

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** "Page 1 of 2 for Invoice #INV-1001", centered and gray, on every page. */
export function footerTemplate(label: string): string {
  const suffix = label ? ` for ${escapeHtml(label)}` : ''
  return `<div style="width:100%;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;font-size:12.5px;color:#7a7e83;text-align:center;padding:0 0.3in 0.2in;">Page <span class="pageNumber"></span> of <span class="totalPages"></span>${suffix}</div>`
}

/**
 * No left/right margins: the template is the full page width and pads its own content, so the
 * items header bar runs edge to edge. Top/bottom margins keep every page's content (and the
 * repeated header) clear of the edges and the footer.
 */
export const PDF_MARGINS = { top: 0.34, bottom: 0.6, left: 0, right: 0 }
