export interface SampleDatasetDef {
  id: string;
  title: string;
  subtitle: string;
  fileName: string;
  expectedRows: number;
  highlights: string[];
  csv: string;
  recommendedPrimaryKey: string;
}

/**
 * Exact illustrative dataset shown on Slide 2 of CleanData_Pitch_Deck_568bcbde.pdf
 */
export const SLIDE_2_SAMPLE_CSV = `record_id,city,date,quantity
101,Indore,2026-01-12,12
102,indore,03/04/2026,12O
102,Bhopal,2026-02-01,7
103,,13-Feb-26,-4
101,Indore,2026-01-12,12`;

/**
 * Larger realistic public municipal supply dataset showcasing every failure mode
 * mentioned across Slides 1-7: missing values, NULL/N/A/?? tokens, duplicate IDs,
 * exact duplicate rows, inconsistent casing & whitespace, ambiguous dates,
 * non-ISO dates, OCR digit typos, negative quantities, and invalid emails.
 */
export const PUBLIC_SUPPLY_SAMPLE_CSV = `record_id,city,department,date,quantity,unit_cost,contact_email
201,Indore,Water Works,2026-01-05,45,120.50,water@indore.gov.in
202,indore ,Water Works,03/04/2026,12O,118.00,water@indore.gov.in
202,Bhopal,Sanitation,2026-01-09,18,95.25,ops@bhopal.gov.in
203,N/A,Health Desk,13-Feb-26,-4,210.00,health@mp.gov.in
201,Indore,Water Works,2026-01-05,45,120.50,water@indore.gov.in
204,pune,Public Transit,2026-01-14,32,64.00,transit@pune.gov.in
205,  Bhopal  ,Education,18-Jan-26,60,42.50,edu@bhopal.gov.in
206,Jaipur,Parks & Trees,2026-01-21,NULL,30.00,parks@jaipur.gov.in
207,NAGPUR,Water Works,2026-01-24,22,125.00,water-nagpur-invalid
208,Indore,Sanitation,07/08/2026,15,92.00,clean@indore.gov.in
209,Surat,Solar Grid,2026-02-02,10,480.00,solar@surat.gov.in
210,??,Health Desk,2026-02-04,28,205.50,health@surat.gov.in
211,Pune,Public Transit,24-Feb-26,55,61.75,transit@pune.gov.in
212,indore,Education,2026-02-08,40,45.00,edu@indore.gov.in
213,Ahmedabad,Water Works,2026-02-11,36,119.20,water@amd.gov.in
214,  jaipur,Solar Grid,2026-02-13,8,495.00,solar@jaipur.gov.in
215,Bhopal,Health Desk,2026-02-16,0,210.00,health@bhopal.gov.in
216,Surat,Parks & Trees,2026-02-19,27,31.50,parks@surat.gov.in
217,Nagpur,Sanitation,2026-02-22,19O,94.00,ops@nagpur.gov.in
218,Pune,Water Works,2026-02-25,41,122.00,water@pune.gov.in
219,Indore,Solar Grid,2026-02-27,-12,470.00,solar@indore.gov.in
220,Bhopal,Public Transit,2026-03-01,25,65.50,transit@bhopal.gov.in
216,Surat,Parks & Trees,2026-02-19,27,31.50,parks@surat.gov.in
221,ahmedabad,Education,2026-03-04,33,44.00,edu@amd.gov.in
222,Jaipur,Health Desk,05/06/2026,14,208.00,health@jaipur.gov.in`;

export const SAMPLE_DATASETS: SampleDatasetDef[] = [
  {
    id: 'slide2-demo',
    title: 'Pitch Deck Demo Dataset',
    subtitle: 'Exact 5-row example from Slide 2 with mixed dates, casing, OCR typo, negative value, and duplicates.',
    fileName: 'cleandata_slide2_demo.csv',
    expectedRows: 5,
    highlights: ['12O typo', '03/04/2026 ambiguous', 'Duplicate ID 102', 'Missing city', 'Negative -4'],
    csv: SLIDE_2_SAMPLE_CSV,
    recommendedPrimaryKey: 'record_id',
  },
  {
    id: 'public-supply',
    title: 'Municipal Supply Records',
    subtitle: '25-row public procurement ledger with real-world gaps, NULL/N/A/?? tokens, bad emails, and duplicates.',
    fileName: 'public_supply_records_2026.csv',
    expectedRows: 25,
    highlights: ['NULL / N/A / ??', 'Exact & key dupes', 'OCR digits', 'Invalid email', 'Negative qty'],
    csv: PUBLIC_SUPPLY_SAMPLE_CSV,
    recommendedPrimaryKey: 'record_id',
  },
];
