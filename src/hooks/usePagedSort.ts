import { useEffect, useMemo, useState } from 'react';

export type SortDirection = 'asc' | 'desc';
export type PageSize = 25 | 50 | 100;
export type AriaSortValue = 'none' | 'ascending' | 'descending';

export const PAGE_SIZE_OPTIONS: readonly PageSize[] = [25, 50, 100];

export interface UsePagedSortOptions<T> {
  getSortValue: (item: T, key: string) => string | number | null | undefined;
  initialSortKey?: string | null;
  initialSortDir?: SortDirection;
  initialPageSize?: PageSize;
  resetKey?: string | number;
}

export interface UsePagedSortResult<T> {
  sortKey: string | null;
  sortDir: SortDirection;
  toggleSort: (key: string) => void;
  getAriaSort: (key: string) => AriaSortValue;
  page: number;
  setPage: (page: number) => void;
  pageSize: PageSize;
  setPageSize: (size: PageSize) => void;
  totalItems: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
  sortedItems: T[];
  pagedItems: T[];
}

function isStrictNumber(value: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(value);
}

function compareSortValues(
  rawA: string | number | null | undefined,
  rawB: string | number | null | undefined,
  dir: SortDirection
): number {
  const aEmpty = rawA === null || rawA === undefined || String(rawA).trim() === '';
  const bEmpty = rawB === null || rawB === undefined || String(rawB).trim() === '';

  if (aEmpty && bEmpty) return 0;
  // Keep empty values at the bottom regardless of sort direction
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  let cmp: number;
  if (typeof rawA === 'number' && typeof rawB === 'number') {
    cmp = rawA - rawB;
  } else {
    const strA = String(rawA).trim();
    const strB = String(rawB).trim();
    if (isStrictNumber(strA) && isStrictNumber(strB)) {
      cmp = Number(strA) - Number(strB);
    } else {
      cmp = strA.localeCompare(strB, undefined, { numeric: true, sensitivity: 'base' });
    }
  }

  return dir === 'asc' ? cmp : -cmp;
}

export function usePagedSort<T>(
  items: readonly T[],
  options: UsePagedSortOptions<T>
): UsePagedSortResult<T> {
  const {
    getSortValue,
    initialSortKey = null,
    initialSortDir = 'asc',
    initialPageSize = 25,
    resetKey,
  } = options;

  const [sortKey, setSortKey] = useState<string | null>(initialSortKey);
  const [sortDir, setSortDir] = useState<SortDirection>(initialSortDir);
  const [page, setPageState] = useState<number>(1);
  const [pageSize, setPageSizeState] = useState<PageSize>(initialPageSize);

  // Reset to page 1 whenever search or filters change
  useEffect(() => {
    setPageState(1);
  }, [resetKey]);

  const sortedItems = useMemo(() => {
    const copy = items.slice();
    if (!sortKey) return copy;
    return copy.sort((a, b) =>
      compareSortValues(getSortValue(a, sortKey), getSortValue(b, sortKey), sortDir)
    );
  }, [items, sortKey, sortDir, getSortValue]);

  const totalItems = sortedItems.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);

  useEffect(() => {
    if (page !== safePage) {
      setPageState(safePage);
    }
  }, [page, safePage]);

  const sliceStart = (safePage - 1) * pageSize;
  const sliceEnd = Math.min(sliceStart + pageSize, totalItems);
  const pagedItems = useMemo(
    () => sortedItems.slice(sliceStart, sliceEnd),
    [sortedItems, sliceStart, sliceEnd]
  );

  const toggleSort = (key: string) => {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir('asc');
    } else if (sortDir === 'asc') {
      setSortDir('desc');
    } else {
      setSortKey(null);
      setSortDir('asc');
    }
    setPageState(1);
  };

  const getAriaSort = (key: string): AriaSortValue => {
    if (sortKey !== key) return 'none';
    return sortDir === 'asc' ? 'ascending' : 'descending';
  };

  const setPage = (nextPage: number) => {
    setPageState(Math.min(Math.max(1, nextPage), totalPages));
  };

  const setPageSize = (nextSize: PageSize) => {
    setPageSizeState(nextSize);
    setPageState(1);
  };

  return {
    sortKey,
    sortDir,
    toggleSort,
    getAriaSort,
    page: safePage,
    setPage,
    pageSize,
    setPageSize,
    totalItems,
    totalPages,
    startIndex: totalItems === 0 ? 0 : sliceStart + 1,
    endIndex: sliceEnd,
    sortedItems,
    pagedItems,
  };
}
