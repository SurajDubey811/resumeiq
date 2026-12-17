import { describe, expect, it } from 'vitest';
import {
  analyzeKeywords,
  applyAcceptedChanges,
  buildParsedResumeFromText,
  calculateAtsScore,
  exportResume,
  extractSkillsFromText,
  parseSections,
  suggestImprovements,
} from './index';
import { pyRound, pyTitle } from './pyCompat';
import casesJson from './__fixtures__/parity-cases.json';

const sample = (casesJson as Array<{ name: string; resume: string; jd: string | null }>).find(
  (c) => c.name === 'sample_jd',
)!;

describe('sample resume scoring', () => {
  it('scores the built-in sample in range with all six dimensions', () => {
    const parsed = buildParsedResumeFromText(sample.resume, 'alex_mercer_resume.pdf');
    const scorecard = calculateAtsScore(parsed, sample.jd);

    expect(scorecard.overall_score).toBeGreaterThanOrEqual(0);
    expect(scorecard.overall_score).toBeLessThanOrEqual(100);
    expect(scorecard.mode).toBe('job_matched');
    expect(Object.keys(scorecard.dimension_scores).sort()).toEqual([
      'ats_readability',
      'education_qualifications',
      'measurable_achievements',
      'relevant_experience',
      'resume_structure',
      'skills_alignment',
    ]);
    const totalMax = Object.values(scorecard.dimension_scores).reduce((s, d) => s + d.max_points, 0);
    expect(totalMax).toBe(100);
    for (const dim of Object.values(scorecard.dimension_scores)) {
      expect(dim.points_earned).toBeLessThanOrEqual(dim.max_points);
      expect(dim.evidence.length + dim.deductions.length).toBeGreaterThan(0);
    }
    expect(scorecard.job_comparison?.years_experience_found).toBeGreaterThan(0);
  });

  it('parses sections and contact info from pasted text', () => {
    const parsed = buildParsedResumeFromText(sample.resume);
    const names = parsed.sections.map((s) => s.name);
    expect(names).toContain('summary');
    expect(names).toContain('skills');
    expect(names).toContain('experience');
    expect(names).toContain('education');
    expect(parsed.contact_info.email).toBe('alex.mercer@example.com');
    expect(parsed.contact_info.linkedin).toBe('https://linkedin.com/in/alexmercer');
    expect(parsed.word_count).toBeGreaterThan(100);
  });

  it('resume-only mode has no job comparison', () => {
    const parsed = buildParsedResumeFromText(sample.resume);
    const scorecard = calculateAtsScore(parsed, null);
    expect(scorecard.mode).toBe('resume_only');
    expect(scorecard.job_comparison).toBeNull();
  });
});

describe('keyword matching', () => {
  it('matches exact, synonym and missing required/preferred skills', () => {
    const resume = 'Platform engineer using k8s, Python and postgres in production.';
    const jd = [
      'Requirements:',
      '• Kubernetes',
      '• Python',
      '• Docker',
      '',
      'Preferred Qualifications:',
      '• PostgreSQL',
      '• Redis',
    ].join('\n');

    const analysis = analyzeKeywords(resume, jd);
    expect(analysis.matched_exact.map((k) => k.skill)).toContain('Python');
    const synonymSkills = analysis.matched_synonyms.map((k) => k.skill);
    expect(synonymSkills).toContain('Kubernetes');
    expect(synonymSkills).toContain('Postgresql');
    expect(analysis.matched_synonyms.find((k) => k.skill === 'Kubernetes')?.matched_via).toBe('k8s');
    expect(analysis.missing_required.map((k) => k.skill)).toEqual(['Docker']);
    expect(analysis.missing_preferred.map((k) => k.skill)).toEqual(['Redis']);
    expect(analysis.total_jd_keywords).toBe(5);
  });

  it('counts repeated skills (keyword stuffing is visible, not rewarded twice)', () => {
    const skills = extractSkillsFromText(Array(50).fill('Python').join(', '));
    expect(skills.get('python')).toBe(50);
  });
});

describe('improvement suggestions', () => {
  it('never invents metrics: placeholders only', () => {
    const resume = [
      'Alex Ray',
      'alex@example.com | (646) 555-0119',
      '',
      'Work Experience',
      'Engineer - Acme (2021 - Present)',
      '• Responsible for developing automated regression suites for the checkout platform.',
      '• Worked on building API test frameworks for payment services.',
    ].join('\n');
    const parsed = buildParsedResumeFromText(resume);
    const suggestions = suggestImprovements(resume, null, parsed.sections);

    expect(suggestions.length).toBeGreaterThan(0);
    for (const sug of suggestions) {
      // No percentage/amount in the suggestion that was not in the original.
      const invented = (sug.suggested_text.match(/\d+(?:\.\d+)?%|\$\d+/g) ?? []).filter(
        (m) => !sug.original_text.includes(m),
      );
      expect(invented).toEqual([]);
      expect(sug.rationale.length).toBeGreaterThan(0);
    }
    expect(suggestions.some((s) => s.suggested_text.includes('[X%]'))).toBe(true);
    expect(suggestions[0].suggested_text).toContain('Spearheaded development of');
  });
});

describe('export', () => {
  it('applies accepted changes, including whitespace-normalised fallback', () => {
    const updated = applyAcceptedChanges('Line one\n• Old bullet   text here\nLine three', [
      { original_text: 'Old bullet text here', suggested_text: 'New bullet text' },
    ]);
    expect(updated).toContain('New bullet text');
    expect(updated).not.toContain('Old bullet');
  });

  it('generates a real PDF and DOCX blob with backend-style filenames', async () => {
    const text = 'Jane Doe\njane@example.com\n\nWork Experience\n• Built things.';
    const pdf = exportResume(text, 'pdf', [], 'jane_resume.pdf', 'pdf');
    expect(pdf.downloadName).toBe('jane_resume_ATS_Optimized.pdf');
    const pdfBytes = new Uint8Array(await pdf.blob.arrayBuffer());
    expect(String.fromCharCode(...pdfBytes.slice(0, 5))).toBe('%PDF-');
    expect(new TextDecoder().decode(pdfBytes)).toContain('%%EOF');

    const docx = exportResume(text, 'pdf', [], 'jane_resume.pdf', 'docx');
    expect(docx.downloadName).toBe('jane_resume_ATS_Optimized.docx');
    const docxBytes = new Uint8Array(await docx.blob.arrayBuffer());
    // ZIP local file header PK\x03\x04
    expect([...docxBytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });
});

describe('python compatibility helpers', () => {
  it('pyRound is round-half-to-even like Python', () => {
    expect(pyRound(82.5)).toBe(82);
    expect(pyRound(83.5)).toBe(84);
    expect(pyRound(2.675, 2)).toBe(2.67);
    expect(pyRound(23.4375, 1)).toBe(23.4);
  });

  it('pyTitle matches str.title()', () => {
    expect(pyTitle('ci/cd')).toBe('Ci/Cd');
    expect(pyTitle('next.js')).toBe('Next.Js');
    expect(pyTitle('machine learning')).toBe('Machine Learning');
    expect(pyTitle('scikit-learn')).toBe('Scikit-Learn');
  });

  it('parseSections recognises standard headers with colons', () => {
    const sections = parseSections('Name\n\nExperience:\n• Did work things here.\n\nEducation:\nB.S. somewhere');
    expect(sections.map((s) => s.name)).toContain('experience');
    expect(sections.map((s) => s.name)).toContain('education');
  });
});
