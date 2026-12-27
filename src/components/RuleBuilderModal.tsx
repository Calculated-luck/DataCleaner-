import { useState, useMemo } from 'react';
import {
  Layers,
  Sparkles,
  Check,
  Eye,
  AlertCircle,
  Scissors,
  CaseSensitive,
  Search,
  Paintbrush,
  CopyX,
} from 'lucide-react';
import type { ProcessedRow } from '../types/pipeline';
import {
  previewMultiColumnRule,
  type MultiColumnRuleDefinition,
  type MultiColumnRuleOperator,
} from '../utils/editStack';
import { AccessibleModal } from './workspace/WorkspacePrimitives';

interface RuleBuilderModalProps {
  isOpen: boolean;
  onClose: () => void;
  headers: string[];
  processedRows: readonly ProcessedRow[];
  onSaveRule: (rule: MultiColumnRuleDefinition) => void;
}

const OPERATOR_CONFIGS: Array<{
  id: MultiColumnRuleOperator;
  label: string;
  description: string;
  icon: typeof Scissors;
}> = [
  {
    id: 'trim',
    label: 'Trim Whitespace',
    description: 'Remove leading and trailing spaces across selected columns.',
    icon: Scissors,
  },
  {
    id: 'lowercase',
    label: 'Convert Lowercase',
    description: 'Transform values to standard lowercase.',
    icon: CaseSensitive,
  },
  {
    id: 'uppercase',
    label: 'Convert Uppercase',
    description: 'Transform values to standard uppercase.',
    icon: CaseSensitive,
  },
  {
    id: 'replace',
    label: 'Find & Replace',
    description: 'Substitute specific substrings across columns.',
    icon: Search,
  },
  {
    id: 'fill_null',
    label: 'Fill Null / Empty',
    description: 'Replace blank cells and placeholder tokens with a fixed value.',
    icon: Paintbrush,
  },
  {
    id: 'dedupe_key',
    label: 'Composite Duplicate Key',
    description: 'Quarantine records sharing duplicate combinations of values.',
    icon: CopyX,
  },
];

export function RuleBuilderModal({
  isOpen,
  onClose,
  headers,
  processedRows,
  onSaveRule,
}: RuleBuilderModalProps) {
  const [ruleName, setRuleName] = useState('');
  const [selectedColumns, setSelectedColumns] = useState<string[]>([]);
  const [operator, setOperator] = useState<MultiColumnRuleOperator>('trim');
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [fillValue, setFillValue] = useState('N/A');
  const [matchCase, setMatchCase] = useState(false);

  const toggleColumn = (col: string) => {
    setSelectedColumns((prev) =>
      prev.includes(col) ? prev.filter((c) => c !== col) : [...prev, col]
    );
  };

  const handleSelectAllColumns = () => {
    if (selectedColumns.length === headers.length) {
      setSelectedColumns([]);
    } else {
      setSelectedColumns([...headers]);
    }
  };

  const preview = useMemo(() => {
    return previewMultiColumnRule(processedRows, {
      name: ruleName.trim() || 'Custom Rule',
      columns: selectedColumns,
      operator,
      parameters: {
        findText,
        replaceText,
        fillValue,
        matchCase,
      },
    });
  }, [processedRows, ruleName, selectedColumns, operator, findText, replaceText, fillValue, matchCase]);

  const handleSave = () => {
    if (!selectedColumns.length) return;
    const finalName =
      ruleName.trim() ||
      `${OPERATOR_CONFIGS.find((o) => o.id === operator)?.label} on ${selectedColumns.join(', ')}`;

    const newRule: MultiColumnRuleDefinition = {
      id: `mcr-${Date.now().toString(36)}`,
      name: finalName,
      columns: selectedColumns,
      operator,
      parameters: {
        findText,
        replaceText,
        fillValue,
        matchCase,
      },
      createdAt: new Date().toISOString(),
    };

    onSaveRule(newRule);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <AccessibleModal
      isOpen={isOpen}
      onClose={onClose}
      title="Multi-Column Rule Builder"
      description="Design and preview reusable transformations across multiple dataset columns with instant dry-run feedback."
      maxWidthClass="max-w-2xl"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-border bg-surface px-4 py-2 text-sm font-bold text-text cursor-pointer hover:bg-surface-raised"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!selectedColumns.length}
            onClick={handleSave}
            className="inline-flex items-center gap-2 rounded-xl bg-primary hover:opacity-90 disabled:opacity-45 px-5 py-2 text-sm font-bold text-on-primary cursor-pointer shadow-sm"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            <span>
              Save &amp; Apply Rule ({preview.affectedRowCount} row{preview.affectedRowCount === 1 ? '' : 's'})
            </span>
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* Rule Name */}
        <div className="space-y-1.5">
          <label htmlFor="rule-name" className="block text-xs font-bold text-text">
            Rule Name (optional)
          </label>
          <input
            id="rule-name"
            type="text"
            value={ruleName}
            onChange={(e) => setRuleName(e.target.value)}
            placeholder="e.g. Standardize Addresses, Trim & Lowercase Names…"
            className="glass-subtle w-full rounded-xl px-3.5 py-2.5 text-sm text-text focus:outline-2 focus:outline-primary"
          />
        </div>

        {/* Operator Selection */}
        <div className="space-y-2">
          <label className="block text-xs font-bold text-text">Transformation Operator</label>
          <div className="grid sm:grid-cols-2 gap-2">
            {OPERATOR_CONFIGS.map((item) => {
              const Icon = item.icon;
              const isSelected = operator === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setOperator(item.id)}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-start gap-3 ${
                    isSelected
                      ? 'border-primary bg-primary/10 shadow-xs'
                      : 'border-border bg-surface hover:bg-surface-raised'
                  }`}
                >
                  <div
                    className={`p-2 rounded-lg ${
                      isSelected ? 'bg-primary text-on-primary' : 'bg-surface-raised text-text-muted'
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div>
                    <span className="block text-xs font-bold text-text">{item.label}</span>
                    <span className="block text-[11px] text-text-muted leading-tight mt-0.5">
                      {item.description}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Operator Parameters */}
        {operator === 'replace' && (
          <div className="rounded-2xl border border-border bg-surface p-4 space-y-3">
            <span className="text-xs font-bold text-text block">Replace Parameters</span>
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="text-[11px] font-semibold text-text-muted">Find Text</span>
                <input
                  type="text"
                  value={findText}
                  onChange={(e) => setFindText(e.target.value)}
                  placeholder="Substring to match…"
                  className="glass-subtle w-full rounded-xl px-3 py-2 text-xs font-mono text-text"
                />
              </label>
              <label className="space-y-1 block">
                <span className="text-[11px] font-semibold text-text-muted">Replace With</span>
                <input
                  type="text"
                  value={replaceText}
                  onChange={(e) => setReplaceText(e.target.value)}
                  placeholder="Replacement text…"
                  className="glass-subtle w-full rounded-xl px-3 py-2 text-xs font-mono text-text"
                />
              </label>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-text cursor-pointer">
              <input
                type="checkbox"
                checked={matchCase}
                onChange={(e) => setMatchCase(e.target.checked)}
                className="rounded border-border text-primary focus:ring-primary"
              />
              <span>Match Case Exactly</span>
            </label>
          </div>
        )}

        {operator === 'fill_null' && (
          <div className="rounded-2xl border border-border bg-surface p-4 space-y-2">
            <label htmlFor="fill-val" className="text-xs font-bold text-text block">
              Replacement for Missing / Null Tokens
            </label>
            <input
              id="fill-val"
              type="text"
              value={fillValue}
              onChange={(e) => setFillValue(e.target.value)}
              placeholder="e.g. N/A, Unknown, 0…"
              className="glass-subtle w-full rounded-xl px-3 py-2 text-xs font-mono text-text"
            />
          </div>
        )}

        {/* Column Multi-Select */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-text">
            <span>
              Apply To Columns ({selectedColumns.length} of {headers.length} selected)
            </span>
            <button
              type="button"
              onClick={handleSelectAllColumns}
              className="text-primary hover:underline cursor-pointer"
            >
              {selectedColumns.length === headers.length ? 'Deselect all' : 'Select all'}
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto p-2.5 rounded-2xl border border-border bg-surface">
            {headers.map((col) => {
              const isSelected = selectedColumns.includes(col);
              return (
                <button
                  key={col}
                  type="button"
                  onClick={() => toggleColumn(col)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-mono font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                    isSelected
                      ? 'bg-primary text-on-primary shadow-xs'
                      : 'bg-surface-raised border border-border text-text hover:border-primary/40'
                  }`}
                >
                  {isSelected && <Check className="h-3 w-3" aria-hidden="true" />}
                  <span>{col}</span>
                </button>
              );
            })}
          </div>
          {selectedColumns.length === 0 && (
            <p className="text-[11px] font-semibold text-attention flex items-center gap-1">
              <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Select at least one column to apply this rule.</span>
            </p>
          )}
        </div>

        {/* Live Dry-Run Preview */}
        <div className="rounded-2xl border border-border bg-surface p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-text">
              <Eye className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>Live Dry-Run Preview</span>
            </div>
            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-full bg-primary/10 text-primary tabular-nums">
              {preview.affectedRowCount} row{preview.affectedRowCount === 1 ? '' : 's'} affected
            </span>
          </div>

          {preview.sampleTransformations.length === 0 ? (
            <p className="text-xs text-text-muted">
              {selectedColumns.length === 0
                ? 'Select one or more columns above to see affected rows.'
                : 'No rows in the dataset match the current rule criteria.'}
            </p>
          ) : (
            <div className="space-y-1.5 max-h-40 overflow-y-auto font-mono text-xs">
              {preview.sampleTransformations.map((sample, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between gap-2 bg-surface-raised px-3 py-1.5 rounded-xl border border-border"
                >
                  <span className="text-text-muted shrink-0">
                    Row #{sample.sourceRow} · {sample.column}:
                  </span>
                  <div className="flex items-center gap-2 truncate">
                    <span className="line-through text-danger truncate max-w-[140px]">
                      {sample.before || '∅'}
                    </span>
                    <span>→</span>
                    <span className="font-bold text-success truncate max-w-[140px]">
                      {sample.after || '∅'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </AccessibleModal>
  );
}
