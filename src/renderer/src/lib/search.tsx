import { FileText, Package, Receipt, Shirt, Users } from 'lucide-react'
import type { SearchResult } from '@shared/ipc'

/** Where a global search result opens. Saved products open their editor in Catalog → Products. */
export function searchResultPath(r: Pick<SearchResult, 'kind' | 'id'>): string {
  switch (r.kind) {
    case 'customer':
      return `/customers/${r.id}`
    case 'quote':
      return `/quotes/${r.id}`
    case 'invoice':
      return `/invoices/${r.id}`
    case 'product':
      return `/catalog/products?open=${r.id}`
    default:
      return `/catalog/${r.id}`
  }
}

export function SearchResultIcon({ kind, className = 'size-4' }: { kind: SearchResult['kind']; className?: string }) {
  const Icon = kind === 'customer' ? Users : kind === 'quote' ? FileText : kind === 'invoice' ? Receipt : kind === 'product' ? Package : Shirt
  return <Icon className={className} />
}
