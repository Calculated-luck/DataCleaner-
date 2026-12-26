import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { PAGE_SIZE_OPTIONS, type PageSize } from '../../hooks/usePagedSort';
import { Button } from './Button';

export interface PaginationProps {
  page: number;
  totalPages: number;
  pageSize: PageSize;
  totalItems: number;
  startIndex: number;
  endIndex: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: PageSize) => void;
  label?: string;
}

export function Pagination({
  page,
  totalPages,
  pageSize,
  totalItems,
  startIndex,
  endIndex,
  onPageChange,
  onPageSizeChange,
  label = 'Table pagination',
}: PaginationProps) {
  const selectId = `page-size-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

  return (
    <nav
      aria-label={label}
      className="border-t border-border bg-surface px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm"
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <p className="font-semibold text-text tabular-nums" aria-live="polite">
          {totalItems === 0
            ? 'Showing 0 of 0'
            : `Showing ${startIndex}–${endIndex} of ${totalItems}`}
        </p>

        <div className="inline-flex items-center gap-2">
          <label htmlFor={selectId} className="text-xs font-semibold text-text-muted whitespace-nowrap">
            Rows per page
          </label>
          <select
            id={selectId}
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value) as PageSize)}
            className="rounded-lg bg-surface-raised border border-border px-2.5 py-1 text-xs font-mono font-semibold text-text cursor-pointer"
          >
            {PAGE_SIZE_OPTIONS.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          disabled={page <= 1}
          onClick={() => onPageChange(1)}
          aria-label="First page"
          className="px-2"
        >
          <ChevronsLeft className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          aria-label="Previous page"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Prev</span>
        </Button>

        <span className="px-2.5 text-xs font-mono font-semibold text-text-muted tabular-nums whitespace-nowrap">
          Page {page} of {totalPages}
        </span>

        <Button
          variant="secondary"
          size="sm"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          aria-label="Next page"
        >
          <span className="hidden sm:inline">Next</span>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={page >= totalPages}
          onClick={() => onPageChange(totalPages)}
          aria-label="Last page"
          className="px-2"
        >
          <ChevronsRight className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    </nav>
  );
}
