/** Port of backend/app/engine/formatting.py. */
import { ContactInfo, Deduction, ExtractedSection } from '../types';
import { DimensionResult } from './dimension';
import { pyFloat, pyRound } from './pyCompat';

export function evaluateStructure(
  sections: ExtractedSection[],
  contactInfo: ContactInfo,
  maxPoints = 10.0,
): DimensionResult {
  /**
   * Evaluates resume structure and section completeness (Max 10 pts).
   * Standard ATS sections: Experience, Education, Skills, Contact Info, Summary/Objective.
   */
  let points = maxPoints;
  const evidence: string[] = [];
  const deductions: Deduction[] = [];
  const recommendations: string[] = [];

  const detectedNames = new Set(sections.map((s) => s.name));

  // 1. Contact info check
  const missingContacts: string[] = [];
  if (!contactInfo.email) {
    missingContacts.push('Email address');
  }
  if (!contactInfo.phone) {
    missingContacts.push('Phone number');
  }

  if (missingContacts.length > 0) {
    const loss = 2.0 * missingContacts.length;
    points -= loss;
    deductions.push({
      points_lost: loss,
      reason: `Missing vital contact details: ${missingContacts.join(', ')}`,
      evidence: `Could not extract ${missingContacts.join(', ')} from the header.`,
      fix_suggestion:
        'Ensure your email and phone number are clearly visible at the top of your resume (not hidden in header/footer layers).',
    });
  } else {
    evidence.push('Complete contact details found (email and phone number verified).');
  }

  // 2. Key sections check
  const criticalSections: Array<[string, string, number]> = [
    ['experience', 'Work Experience', 3.0],
    ['skills', 'Skills / Technologies', 2.0],
    ['education', 'Education', 2.0],
  ];

  for (const [key, label, penalty] of criticalSections) {
    if (!detectedNames.has(key)) {
      points -= penalty;
      deductions.push({
        points_lost: penalty,
        reason: `Missing standard section: ${label}`,
        evidence: `No section corresponding to '${label}' was recognized by standard ATS header heuristics.`,
        fix_suggestion: `Add a distinct section header titled '${label}'.`,
      });
    } else {
      evidence.push(`Standard section recognized: ${label}.`);
    }
  }

  // 3. Summary check
  if (detectedNames.has('summary')) {
    evidence.push('Professional Summary / Profile section included.');
  } else {
    const loss = 1.0;
    points -= loss;
    deductions.push({
      points_lost: loss,
      reason: 'No Professional Summary section',
      evidence: 'A short introductory profile or summary helps both ATS and recruiters quickly grasp your level.',
      fix_suggestion: "Include a 2-3 sentence 'Professional Summary' at the top of your resume.",
    });
  }

  const earned = Math.max(0.0, Math.min(maxPoints, pyRound(points, 1)));
  const summary = `Structure scored ${pyFloat(earned)}/${pyFloat(maxPoints)} points based on section completeness.`;

  if (recommendations.length === 0 && deductions.length > 0) {
    for (const d of deductions) {
      recommendations.push(d.fix_suggestion);
    }
  }

  return { points: earned, maxPoints, summary, evidence, deductions, recommendations };
}

export function evaluateAtsReadability(
  // rawText is unused by the Python original too; kept for signature parity.
  _rawText: string,
  warnings: string[],
  wordCount: number,
  pageCount: number,
  maxPoints = 10.0,
): DimensionResult {
  /**
   * Evaluates ATS readability, layout hazards, tables, and document length (Max 10 pts).
   */
  let points = maxPoints;
  const evidence: string[] = [];
  const deductions: Deduction[] = [];
  const recommendations: string[] = [];

  // 1. Parsing warnings inspection (tables, multi-column, OCR)
  for (const w of warnings) {
    if (w.toLowerCase().includes('multi-column')) {
      const loss = 3.0;
      points -= loss;
      deductions.push({
        points_lost: loss,
        reason: 'Multi-column layout risk',
        evidence: w,
        fix_suggestion:
          'Use a clean, single-column linear layout to prevent ATS parsers from mixing text blocks across columns.',
      });
    } else if (w.toLowerCase().includes('table')) {
      const loss = 2.0;
      points -= loss;
      deductions.push({
        points_lost: loss,
        reason: 'Table layout risk',
        evidence: w,
        fix_suggestion:
          'Replace tables with standard text and bullet points; some legacy ATS systems read table cells out of order.',
      });
    } else if (w.toLowerCase().includes('scanned') || w.toLowerCase().includes('ocr')) {
      const loss = 6.0;
      points -= loss;
      deductions.push({
        points_lost: loss,
        reason: 'Image or scanned document',
        evidence: w,
        fix_suggestion: 'Export your resume directly as a searchable PDF or Word (.docx) document.',
      });
    }
  }

  // 2. Word Count and Page Ratio Check
  if (wordCount < 150) {
    const loss = 3.0;
    points -= loss;
    deductions.push({
      points_lost: loss,
      reason: 'Resume is excessively brief',
      evidence: `Total word count is only ${wordCount} words.`,
      fix_suggestion: 'Expand upon your responsibilities, technologies, and achievements.',
    });
  } else if (wordCount > 1800) {
    const loss = 2.0;
    points -= loss;
    deductions.push({
      points_lost: loss,
      reason: 'Resume exceeds recommended length',
      evidence: `Total word count is ${wordCount} words (${pageCount} pages).`,
      fix_suggestion: 'Condense older or less relevant experience to keep resume within 1-2 pages.',
    });
  } else {
    evidence.push(`Optimal word count: ${wordCount} words across ${pageCount} page(s).`);
  }

  if (deductions.length === 0) {
    evidence.push('Clean formatting with standard ATS-friendly structure and no column/table hazards detected.');
  }

  const earned = Math.max(0.0, Math.min(maxPoints, pyRound(points, 1)));
  const summary = `ATS readability scored ${pyFloat(earned)}/${pyFloat(maxPoints)} points.`;

  if (recommendations.length === 0 && deductions.length > 0) {
    for (const d of deductions) {
      recommendations.push(d.fix_suggestion);
    }
  }

  return { points: earned, maxPoints, summary, evidence, deductions, recommendations };
}
