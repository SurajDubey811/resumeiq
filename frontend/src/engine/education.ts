/** Port of backend/app/engine/education.py. */
import { Deduction, ExtractedSection } from '../types';
import { DimensionResult } from './dimension';
import { DEGREE_LEVELS } from './rules';
import { escapeRegExp, pyFloat, pyRound, pyTitle } from './pyCompat';

export function detectHighestDegree(text: string): [number, string | null] {
  /** Detects highest educational degree mentioned and returns (level_rank, degree_name). */
  const textLower = text.toLowerCase();
  let highestRank = 0;
  let highestName: string | null = null;

  for (const [deg, rank] of DEGREE_LEVELS) {
    if (new RegExp(`\\b${escapeRegExp(deg)}\\b`).test(textLower)) {
      if (rank > highestRank) {
        highestRank = rank;
        highestName = pyTitle(deg);
      }
    }
  }

  return [highestRank, highestName];
}

export function evaluateEducation(
  sections: ExtractedSection[],
  resumeText: string,
  jdText?: string | null,
): DimensionResult & { degreeFound: string | null; degreeRequired: string | null } {
  /**
   * Evaluates education credentials and certifications (Max 15 pts).
   */
  const maxPoints = 15.0;
  let points = maxPoints;
  const evidence: string[] = [];
  const deductions: Deduction[] = [];
  const recommendations: string[] = [];

  const eduSections = sections.filter((s) => s.name === 'education' || s.name === 'academic');
  const hasEdu = eduSections.length > 0;
  const eduText = eduSections.length > 0 ? eduSections.map((s) => s.content).join('\n') : resumeText;

  const [rankFound, degFound] = detectHighestDegree(eduText);

  // Check certifications
  const certSections = sections.filter((s) => s.name === 'certifications');
  const hasCert =
    certSections.length > 0 ||
    /\b(certified|certification|license|pmp|aws certified|cka)\b/i.test(resumeText);
  if (hasCert) {
    evidence.push('Professional certifications or licensures identified.');
  }

  if (!hasEdu && rankFound === 0) {
    const loss = 6.0;
    points -= loss;
    deductions.push({
      points_lost: loss,
      reason: 'Missing Education section or identifiable degree',
      evidence: 'No clear educational degree or Education section was detected.',
      fix_suggestion: "Add a dedicated 'Education' section stating your institution, degree title, and graduation year.",
    });
  } else {
    const degLabel = degFound ? degFound : 'Degree / Coursework';
    evidence.push(`Identified education credential: ${degLabel}.`);
  }

  let degRequired: string | null = null;
  if (jdText && jdText.trim()) {
    const [reqRank, detectedReq] = detectHighestDegree(jdText);
    degRequired = detectedReq;
    if (degRequired && reqRank > 0) {
      if (rankFound < reqRank && rankFound > 0) {
        const loss = 4.0;
        points -= loss;
        deductions.push({
          points_lost: loss,
          reason: `Education level below target qualification (${degFound} vs ${degRequired} required)`,
          evidence: `Job posting lists ${degRequired} qualification, while resume reflects ${degFound}.`,
          fix_suggestion: `Highlight equivalent industry experience or specialized certifications demonstrating ${degRequired}-level mastery.`,
        });
      } else if (rankFound >= reqRank) {
        evidence.push(`Meets education requirement (${degFound} meets or exceeds ${degRequired}).`);
      }
    }
  }

  const earned = Math.max(0.0, Math.min(maxPoints, pyRound(points, 1)));
  const summary = `Education scored ${pyFloat(earned)}/${pyFloat(maxPoints)} points.`;

  if (recommendations.length === 0 && deductions.length > 0) {
    for (const d of deductions) {
      recommendations.push(d.fix_suggestion);
    }
  }

  return {
    points: earned,
    maxPoints,
    summary,
    evidence,
    deductions,
    recommendations,
    degreeFound: degFound,
    degreeRequired: degRequired,
  };
}
