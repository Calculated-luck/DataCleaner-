/**
 * Auto-Generated Schema & Data Dictionary Generator for CleanData.
 * Compiles column profiles, inferred types, constraints, and descriptions
 * into JSON Schema Draft 2020-12, Markdown, and formula-safe CSV dictionaries.
 */

import type { ColumnSchemaRule, DatasetProfile, PreservedDataset } from '../types/pipeline';
import { neutralizeSpreadsheetCell } from './formulaSafeExporter';

export interface DataDictionaryField {
  column: string;
  dataType: string;
  semanticType: string;
  nullable: boolean;
  required: boolean;
  isPrimaryKey: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  enumValues?: string[];
  description: string;
  sampleValues: string[];
}

export interface DataDictionaryReport {
  datasetName: string;
  generatedAt: string;
  totalColumns: number;
  totalRows: number;
  fields: DataDictionaryField[];
}

export interface JsonSchema2020_12 {
  $schema: 'https://json-schema.org/draft/2020-12/schema';
  title: string;
  type: 'object';
  properties: Record<string, unknown>;
  required: string[];
  additionalProperties: boolean;
}

export function generateDataDictionary(
  dataset: PreservedDataset,
  profile: DatasetProfile,
  schema: readonly ColumnSchemaRule[],
  userDescriptions: Record<string, string> = {}
): DataDictionaryReport {
  const schemaMap = new Map<string, ColumnSchemaRule>();
  for (const s of schema) {
    schemaMap.set(s.column, s);
  }

  const fields: DataDictionaryField[] = profile.columns.map((colProfile) => {
    const rule = schemaMap.get(colProfile.column);
    const required = rule?.required ?? false;
    const nullable = colProfile.missingCount > 0 || !required;
    const isPrimaryKey = rule?.unique ?? false;

    let min: number | undefined;
    let max: number | undefined;
    if (colProfile.numericStats) {
      min = colProfile.numericStats.min;
      max = colProfile.numericStats.max;
    }

    let enumValues: string[] | undefined;
    if (colProfile.topValues && colProfile.topValues.length > 0 && colProfile.uniqueCount <= 12) {
      enumValues = colProfile.topValues.map((t) => t.value);
    }

    const defaultDesc = `Inferred ${colProfile.inferredType} column with ${colProfile.missingCount} missing values and ${colProfile.uniqueCount} unique tokens.`;
    const description = userDescriptions[colProfile.column] || defaultDesc;

    return {
      column: colProfile.column,
      dataType: colProfile.inferredType,
      semanticType: rule?.expectedType ?? colProfile.inferredType,
      nullable,
      required,
      isPrimaryKey,
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(enumValues ? { enumValues } : {}),
      description,
      sampleValues: colProfile.sampleValues.slice(0, 5),
    };
  });

  return {
    datasetName: dataset.fileName,
    generatedAt: new Date().toISOString(),
    totalColumns: dataset.headers.length,
    totalRows: dataset.rows.length,
    fields,
  };
}

export function exportJsonSchema2020_12(dictionary: DataDictionaryReport): JsonSchema2020_12 {
  const properties: Record<string, unknown> = {};
  const requiredFields: string[] = [];

  for (const f of dictionary.fields) {
    const prop: Record<string, unknown> = {
      description: f.description,
    };

    let jsonType: string | string[] = 'string';
    if (f.dataType === 'integer') jsonType = ['integer', 'null'];
    else if (f.dataType === 'numeric') jsonType = ['number', 'null'];
    else if (f.dataType === 'boolean') jsonType = ['boolean', 'null'];
    else if (f.nullable) jsonType = ['string', 'null'];
    else jsonType = 'string';

    prop.type = jsonType;

    if (f.min !== undefined) prop.minimum = f.min;
    if (f.max !== undefined) prop.maximum = f.max;
    if (f.enumValues) prop.enum = [...f.enumValues, ...(f.nullable ? [null] : [])];
    if (f.sampleValues.length > 0) prop.examples = f.sampleValues;

    properties[f.column] = prop;
    if (f.required) {
      requiredFields.push(f.column);
    }
  }

  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: `Data Dictionary for ${dictionary.datasetName}`,
    type: 'object',
    properties,
    required: requiredFields,
    additionalProperties: false,
  };
}

export function exportMarkdownDataDictionary(dictionary: DataDictionaryReport): string {
  const lines: string[] = [
    `# Data Dictionary: ${dictionary.datasetName}`,
    ``,
    `* Generated At: ${dictionary.generatedAt}`,
    `* Total Columns: ${dictionary.totalColumns}`,
    `* Total Rows: ${dictionary.totalRows}`,
    ``,
    `| Column | Type | Required | Nullable | Primary Key | Constraints & Enums | Description |`,
    `|---|---|---|---|---|---|---|`,
  ];

  for (const f of dictionary.fields) {
    const constraints: string[] = [];
    if (f.min !== undefined || f.max !== undefined) {
      constraints.push(`Range: [${f.min ?? '-'} .. ${f.max ?? '-'}]`);
    }
    if (f.enumValues) {
      constraints.push(`Enum: [${f.enumValues.join(', ')}]`);
    }
    const constraintStr = constraints.join('; ') || 'None';
    const descEscaped = f.description.replace(/\|/g, '\\|');

    lines.push(
      `| \`${f.column}\` | \`${f.dataType}\` | ${f.required ? 'Yes' : 'No'} | ${f.nullable ? 'Yes' : 'No'} | ${f.isPrimaryKey ? 'Yes' : 'No'} | ${constraintStr} | ${descEscaped} |`
    );
  }

  return lines.join('\n');
}

export function exportCsvDataDictionary(dictionary: DataDictionaryReport): string {
  const headers = ['column', 'data_type', 'semantic_type', 'required', 'nullable', 'primary_key', 'constraints', 'description'];
  const rows = dictionary.fields.map((f) => {
    const constraints: string[] = [];
    if (f.min !== undefined || f.max !== undefined) {
      constraints.push(`Range: [${f.min ?? ''}..${f.max ?? ''}]`);
    }
    if (f.enumValues) {
      constraints.push(`Enum: [${f.enumValues.join(', ')}]`);
    }
    return [
      f.column,
      f.dataType,
      f.semanticType,
      f.required ? 'true' : 'false',
      f.nullable ? 'true' : 'false',
      f.isPrimaryKey ? 'true' : 'false',
      constraints.join('; '),
      f.description,
    ];
  });

  const escapeCell = (val: string) => {
    const neutralized = neutralizeSpreadsheetCell(val).value;
    if (neutralized.includes(',') || neutralized.includes('"') || neutralized.includes('\n')) {
      return `"${neutralized.replace(/"/g, '""')}"`;
    }
    return neutralized;
  };

  const csvLines = [
    headers.join(','),
    ...rows.map((r) => r.map((c) => escapeCell(c)).join(',')),
  ];

  return csvLines.join('\n');
}
