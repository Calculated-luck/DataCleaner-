import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import App from '../../App';
import { HeroOverviewPage } from '../../components/HeroOverviewPage';
import { LanguageToggle } from '../../components/LanguageToggle';
import { PipelineStepper } from '../../components/PipelineStepper';
import { ThemeToggle } from '../../components/ThemeToggle';
import type { DatasetProfile, PipelineStageInfo } from '../../types/pipeline';
import { I18nProvider } from '../I18nContext';

const MOCK_PROFILE: DatasetProfile = {
  rowCount: 10,
  columnCount: 3,
  totalCells: 30,
  missingCells: 1,
  completenessPct: 96.7,
  exactDuplicateRows: 0,
  duplicateKeyRows: 0,
  issueCountsByCode: {},
  invalidIssueCount: 0,
  warningIssueCount: 0,
  columns: [],
};

const MOCK_STAGES: PipelineStageInfo[] = [
  {
    stage: 1,
    title: 'Upload & Format Check',
    shortTitle: 'Upload',
    description: 'Validate file',
    status: 'complete',
  },
  {
    stage: 4,
    title: 'Profile Dataset',
    shortTitle: 'Profile',
    description: 'Profile columns',
    status: 'attention',
  },
  {
    stage: 10,
    title: 'Export Outputs',
    shortTitle: 'Export',
    description: 'Export files',
    status: 'pending',
  },
];

describe('i18n & WCAG AA components', () => {
  it('renders LanguageToggle with EN / हिंदी buttons and accurate aria-pressed state', () => {
    const enHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <LanguageToggle />
      </I18nProvider>
    );
    expect(enHtml).toContain('role="group"');
    expect(enHtml).toContain('EN');
    expect(enHtml).toContain('हिंदी');
    expect(enHtml).toMatch(/aria-pressed="true"[^>]*>EN</);

    const hiHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="hi">
        <LanguageToggle />
      </I18nProvider>
    );
    expect(hiHtml).toMatch(/aria-pressed="true"[^>]*>हिंदी</);
  });

  it('switches HeroOverviewPage visible copy cleanly between English and Hindi with a single h1', () => {
    const enHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <HeroOverviewPage
          beforeProfile={MOCK_PROFILE}
          afterProfile={MOCK_PROFILE}
          rowSplitCounts={{ cleaned: 8, override: 0, quarantined: 2, excluded: 0 }}
          onNavigate={() => {}}
        />
      </I18nProvider>
    );
    expect(enHtml).toContain('Open workspace');
    expect(enHtml).toContain('Live before &amp; after');
    expect((enHtml.match(/<h1\b/g) ?? []).length).toBe(1);

    const hiHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="hi">
        <HeroOverviewPage
          beforeProfile={MOCK_PROFILE}
          afterProfile={MOCK_PROFILE}
          rowSplitCounts={{ cleaned: 8, override: 0, quarantined: 2, excluded: 0 }}
          onNavigate={() => {}}
        />
      </I18nProvider>
    );
    expect(hiHtml).toContain('कार्यक्षेत्र खोलें');
    expect(hiHtml).toContain('लाइव पहले और बाद');
    expect((hiHtml.match(/<h1\b/g) ?? []).length).toBe(1);
  });

  it('renders PipelineStepper with nav landmark, aria-current="step", and localized icon+text badges', () => {
    const enHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <PipelineStepper stages={MOCK_STAGES} activeTab="profile" onSelectTab={() => {}} />
      </I18nProvider>
    );
    expect(enHtml).toContain('<nav');
    expect(enHtml).toContain('aria-current="step"');
    expect(enHtml).toContain('Complete');
    expect(enHtml).toContain('Attention');
    expect(enHtml).toContain('Pending');

    const hiHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="hi">
        <PipelineStepper stages={MOCK_STAGES} activeTab="profile" onSelectTab={() => {}} />
      </I18nProvider>
    );
    expect(hiHtml).toContain('पूर्ण');
    expect(hiHtml).toContain('ध्यान दें');
    expect(hiHtml).toContain('लंबित');
  });

  it('renders ThemeToggle with switch role and localized label', () => {
    const hiHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="hi">
        <ThemeToggle isDark={true} onToggle={() => {}} />
      </I18nProvider>
    );
    expect(hiHtml).toContain('role="switch"');
    expect(hiHtml).toContain('aria-checked="true"');
    expect(hiHtml).toContain('डार्क');
  });

  it('renders App with visible-on-focus skip link and semantic landmarks in EN and HI', () => {
    const enHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <App />
      </I18nProvider>
    );
    expect(enHtml).toContain('href="#main-content"');
    expect(enHtml).toContain('Skip to main content');
    expect(enHtml).toContain('<header');
    expect(enHtml).toContain('<nav');
    expect(enHtml).toContain('id="main-content"');
    expect(enHtml).toContain('tabindex="-1"');
    expect(enHtml).toContain('<footer');

    const hiHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="hi">
        <App />
      </I18nProvider>
    );
    expect(hiHtml).toContain('मुख्य सामग्री पर जाएँ');
    expect(hiHtml).toContain('अपलोड');
    expect(hiHtml).toContain('प्रोफ़ाइल');
    expect(hiHtml).toContain('निर्यात');
  });
});
