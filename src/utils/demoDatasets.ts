/**
 * Deterministic, 100% synthetic in-memory demo datasets for CleanData.
 * Zero network calls and zero real personal data.
 */

export type DemoDatasetId = 'ecommerce-orders' | 'customer-hr-roster';

export interface DemoDatasetDefinition {
  id: DemoDatasetId;
  fileName: string;
  title: string;
  shortLabel: string;
  subtitle: string;
  badgeText: string;
  expectedRows: number;
  highlights: readonly string[];
  csv: string;
}

const ECOMMERCE_ORDERS_CSV = [
  'order_id,order_date,customer_email,currency,unit_price,quantity,total_amount,shipping_city,promo_note',
  'ORD-1001,2026-01-12,buyer.one@example.com,USD,$49.50,2,99.00,  New  York  ,Standard checkout',
  'ORD-1002,03/04/2026,buyer.two@example.org,INR,INR 1200,1,1200,mumbai,Repeat customer',
  'ORD-1002,03/04/2026,buyer.two@example.org,INR,INR 1200,1,1200,mumbai,Repeat customer',
  'ORD-1003,13/02/2026,buyer.three@example.com,EUR,€29.99,3,89.97,  berlin  ,"=SUM(A1:A10)"',
  'ORD-1004,02/19/2026,buyer.four@example.net,USD,150.00,1,150.00,Chicago,"+cmd|\' /C calc\'!A0"',
  'ORD-1005,15-Mar-26,,USD,75.00,4,300.00,Austin,Missing customer email',
  'ORD-1006,2026-02-28,buyer.six@example.com,GBP,£19.00,99999,1899981.00,London,Extreme quantity outlier',
  'ORD-1007,04/05/2026,buyer.seven@example.com,INR,Rs. 850000,1,850000,  Pune  ,Extreme price outlier',
  'ORD-1002,04/03/2026,buyer.two@example.org,USD,$15.00,1,15.00,Mumbai,Conflicting duplicate order ID',
  'ORD-1008,2026-03-01,buyer.eight@example.com,USD,N/A,2,NULL,  boston  ,Missing unit price and total',
  'ORD-1009,22/01/2026,buyer.nine@example.com,USD,$22.00,-5,-110.00,Seattle,Negative quantity return error',
  'ORD-1010,07/08/2026,invalid-email@@example,EUR,€44.00,2,88.00,Dublin,Malformed email token',
  'ORD-1011,2026-03-14,buyer.eleven@example.com,USD,$60.00,1,60.00,,Missing shipping city',
  'ORD-1012,18-Jan-26,buyer.twelve@example.com,INR,₹499,2,998,  bengaluru  ,"@SUM(1+1)"',
  'ORD-1013,03/11/2026,buyer.thirteen@example.com,USD,  $125.00  ,1,125.00,  denver  ,Whitespace padded currency',
  ',2026-03-18,buyer.fourteen@example.com,USD,$18.50,3,55.50,Portland,Missing order ID',
  'ORD-1015,2026-03-21,buyer.fifteen@example.com,EUR,€80.00,2,160.00,  paris  ,Clean reference row',
  'ORD-1016,25/02/2026,buyer.sixteen@example.com,USD,$35.00,2,70.00,Miami,Ambiguous DMY format',
].join('\n');

const CUSTOMER_HR_ROSTER_CSV = [
  'employee_id,full_name,email,phone,department,office_city,hire_date,age,salary_usd,status',
  'EMP-001,aLeX rIvErA,alex.rivera@example.com,+1-555-0101,Eng,NYC,2022-04-18,31,118000,ACTIVE',
  'EMP-002,  Sam   Patel  ,sam.patel@example.org,(555) 014-8822,Engineering,New York,05/12/2021,29,124000,active',
  'EMP-003,Maya Lin,maya.lin@example.net,555.019.3344,HR,SF,2020-09-01,35,96000,Active',
  'EMP-004,JORDAN BROOKS,jordan.brooks@example.com,N/A,Human Resources,San Francisco,14/06/2023,245,91000,on leave',
  'EMP-005,Priya Nair,priya.nair@example.com,+1-555-0123,Finance,N.Y.,2019-11-30,-3,108000,ACTIVE',
  'EMP-006,Chris Taylor,unknown,555-0177,Sales,chicago,2023-02-10,41,-45000,terminated',
  'EMP-007,Dana Kim,dana.kim@example.org,-,mktg,Austin,2021-07-15,27,82000,Active',
  'EMP-008,Lee Morgan,lee.morgan@example.com,+1-555-0164,Marketing,  austin  ,2022-01-22,38,99999999,ACTIVE',
  'EMP-009,Robin Hayes,robin.hayes@example.net,555-0188,eng,S.F.,19/03/2020,33,132000,active',
  'EMP-010,Taylor Reed,bad-email@@example,555-0192,Operations,Seattle,2024-05-05,unknown,78000,N/A',
  'EMP-011,Casey Nguyen,casey.nguyen@example.com,+1-555-0135,Human Res.,Boston,2022-08-19,28,89500,Active',
  'EMP-012,aLeX rIvErA,alex.rivera@example.com,+1-555-0101,Eng,NYC,2022-04-18,31,118000,ACTIVE',
  'EMP-013,Jamie Fox,jamie.fox@example.org,555-0112,Ops,-,2023-10-11,44,102000,NULL',
  'EMP-014,Devon Park,devon.park@example.com,+1-555-0149,FIN,New York City,2021-03-08,36,115000,Active',
].join('\n');

export const DEMO_DATASETS: readonly DemoDatasetDefinition[] = [
  {
    id: 'ecommerce-orders',
    fileName: 'demo_ecommerce_orders_messy.csv',
    title: 'E-Commerce Orders (Messy)',
    shortLabel: 'E-Commerce Orders',
    subtitle:
      'Synthetic retail ledger packed with duplicate IDs, mixed currencies and dates, outliers, missing fields, and formula-injection payloads.',
    badgeText: 'Synthetic Demo Data',
    expectedRows: 18,
    highlights: [
      'Duplicate & conflicting IDs',
      'Mixed $ / INR / € / DMY & MDY dates',
      'Formula payloads (=SUM, +cmd|)',
    ],
    csv: ECOMMERCE_ORDERS_CSV,
  },
  {
    id: 'customer-hr-roster',
    fileName: 'demo_customer_hr_roster_synthetic.csv',
    title: 'Customer & HR Roster (Synthetic PII)',
    shortLabel: 'Customer & HR Roster',
    subtitle:
      '100% fake roster using example.com emails and 555-01xx numbers to exercise casing, null tokens, lookup aliases, and out-of-range checks.',
    badgeText: 'Synthetic Demo Data',
    expectedRows: 14,
    highlights: [
      'Fake example.com & 555-01xx PII',
      'Null tokens (N/A, -, unknown)',
      'Lookup aliases & out-of-range numbers',
    ],
    csv: CUSTOMER_HR_ROSTER_CSV,
  },
] as const;

export function getDemoDatasetById(id: DemoDatasetId): DemoDatasetDefinition | undefined {
  return DEMO_DATASETS.find((ds) => ds.id === id);
}

/**
 * Wraps a synthetic demo dataset in a real File object so it flows through
 * validation, Web Worker parsing, SHA-256 preservation, and Session Manager.
 */
export function createDemoDatasetFile(idOrDef: DemoDatasetId | DemoDatasetDefinition): File {
  const def = typeof idOrDef === 'string' ? getDemoDatasetById(idOrDef) : idOrDef;
  if (!def) {
    throw new Error(`Unknown demo dataset id: ${String(idOrDef)}`);
  }
  return new File([def.csv], def.fileName, {
    type: 'text/csv;charset=utf-8',
    lastModified: Date.UTC(2026, 2, 25, 12, 0, 0),
  });
}

export function isDemoDatasetFileName(fileName: string | null | undefined): boolean {
  if (!fileName) return false;
  const normalized = fileName.trim().toLowerCase();
  return DEMO_DATASETS.some((ds) => ds.fileName.toLowerCase() === normalized);
}
