/** Port of backend/app/engine/experience.py. */
import { Deduction, ExtractedSection, JobComparison } from '../types';
import { DimensionResult } from './dimension';
import { pyCapitalize, pyFloat, pyRound } from './pyCompat';

const SENIORITY_RANKS: Record<string, number> = {
  intern: 1,
  junior: 2,
  entry: 2,
  associate: 2,
  mid: 3,
  senior: 4,
  lead: 5,
  staff: 6,
  principal: 7,
  manager: 5,
  director: 6,
  vp: 7,
};

export function estimateYearsOfExperience(text: string): number {
  /**
   * Estimates total years of experience by scanning date ranges (e.g. 2018 - 2023, 2021 - Present).
   */
  const currentYear = new Date().getFullYear();
  // Match patterns like: 2018 - 2022, 2019 - Present, 05/2017 to 08/2021
  const yearRangePattern = /\b(20\d{2}|19\d{2})\s*(?:-|–|—|to)\s*(20\d{2}|19\d{2}|present|current)\b/gi;

  const ranges = [...text.matchAll(yearRangePattern)];
  if (ranges.length === 0) {
    // Fallback: check phrases like "5+ years of experience" in resume
    const expPhrase = text.match(/(\d+)\+?\s*years(?:\s+of)?\s+experience/i);
    if (expPhrase) {
      return parseFloat(expPhrase[1]);
    }
    return 2.0; // Conservative baseline fallback
  }

  let totalYears = 0.0;

  for (const [, startStr, endStr] of ranges) {
    const startYr = parseInt(startStr, 10);
    const endYr =
      endStr.toLowerCase() === 'present' || endStr.toLowerCase() === 'current'
        ? currentYear
        : parseInt(endStr, 10);

    if (1980 <= startYr && startYr <= currentYear && startYr <= endYr && endYr <= currentYear + 1) {
      const duration = Math.max(0.5, endYr - startYr);
      totalYears += duration;
    }
  }

  // Avoid duplicate years if intervals overlap
  return Math.min(30.0, Math.max(1.0, pyRound(totalYears, 1)));
}

export function extractRequiredYearsFromJd(jdText: string): number | null {
  /** Finds required years of experience in job description (e.g. '5+ years required'). */
  const match = jdText.match(/(\d+)\+?\s*years(?:\s+of)?\s*(?:relevant\s+)?experience/i);
  if (match) {
    return parseInt(match[1], 10);
  }
  return null;
}

export function extractSeniority(text: string): string | null {
  /** Extracts seniority level from title or introductory text. */
  const lower = text.toLowerCase();
  for (const title of ['principal', 'staff', 'director', 'manager', 'lead', 'senior', 'junior', 'intern']) {
    if (new RegExp(`\\b${title}\\b`).test(lower)) {
      return pyCapitalize(title);
    }
  }
  return null;
}

export function evaluateExperience(
  sections: ExtractedSection[],
  resumeText: string,
  jdText?: string | null,
): DimensionResult & { jobComparison: JobComparison } {
  /**
   * Evaluates experience alignment (Max 25 pts).
   */
  const maxPoints = 25.0;
  let points = maxPoints;
  const evidence: string[] = [];
  const deductions: Deduction[] = [];
  const recommendations: string[] = [];

  const expSections = sections.filter((s) => s.name === 'experience');
  const hasExpSection = expSections.length > 0;
  const expContent = expSections.length > 0 ? expSections.map((s) => s.content).join('\n') : resumeText;

  const totalYears = estimateYearsOfExperience(expContent);
  const seniorityFound = extractSeniority(resumeText.slice(0, 500)) || 'Professional';

  const jobComp: JobComparison = {
    job_title_detected: null,
    seniority_match: seniorityFound,
    years_experience_required: null,
    years_experience_found: totalYears,
    degree_required: null,
    degree_found: null,
    key_responsibilities_matched: [],
    key_responsibilities_missing: [],
  };

  if (!hasExpSection) {
    const loss = 10.0;
    points -= loss;
    deductions.push({
      points_lost: loss,
      reason: "Missing dedicated 'Work Experience' section",
      evidence: "No section explicitly labeled 'Experience', 'Work History', or 'Employment' was found.",
      fix_suggestion: "Create a clearly marked 'Work Experience' or 'Professional Experience' section header.",
    });
  } else {
    evidence.push(
      `Detected dedicated Work Experience section with ~${pyFloat(totalYears)} estimated years of experience.`,
    );
  }

  // Check bullet points volume and quality
  const totalBullets = expSections.reduce((sum, s) => sum + s.bullets.length, 0);
  if (totalBullets < 3) {
    const loss = 4.0;
    points -= loss;
    deductions.push({
      points_lost: loss,
      reason: 'Insufficient experience bullet points',
      evidence: `Found only ${totalBullets} bullet points in work experience.`,
      fix_suggestion: 'Add 3-5 structured bullet points per role describing your responsibilities and achievements.',
    });
  } else {
    evidence.push(`Contains ${totalBullets} detailed experience bullet points.`);
  }

  // If Job Description is provided, compare required experience
  if (jdText && jdText.trim()) {
    const reqYears = extractRequiredYearsFromJd(jdText);
    jobComp.years_experience_required = reqYears;

    if (reqYears) {
      if (totalYears < reqYears) {
        const gap = reqYears - totalYears;
        const loss = Math.min(8.0, gap * 2.0);
        points -= loss;
        deductions.push({
          points_lost: loss,
          reason: `Years of experience gap (${pyFloat(totalYears)} yrs found vs ${reqYears}+ yrs requested)`,
          evidence: `Job requires ${reqYears}+ years; resume shows approximately ${pyFloat(totalYears)} years.`,
          fix_suggestion: `Highlight freelance, academic, or earlier projects that contribute toward the ${reqYears}-year requirement.`,
        });
      } else {
        evidence.push(
          `Meets or exceeds required experience: ${pyFloat(totalYears)} years found vs ${reqYears} years required.`,
        );
      }
    }

    // Seniority alignment
    const jdSeniority = extractSeniority(jdText.slice(0, 300));
    if (jdSeniority) {
      jobComp.seniority_match = `Resume: ${seniorityFound} / Target: ${jdSeniority}`;
      const jdRank = SENIORITY_RANKS[jdSeniority.toLowerCase()] ?? 3;
      const resRank = SENIORITY_RANKS[seniorityFound.toLowerCase()] ?? 3;
      if (resRank < jdRank - 1) {
        const loss = 3.0;
        points -= loss;
        deductions.push({
          points_lost: loss,
          reason: `Seniority level mismatch (Target: ${jdSeniority})`,
          evidence: `Target role is ${jdSeniority}, but resume positions at ${seniorityFound} level.`,
          fix_suggestion:
            "Frame your responsibilities with more senior leadership verbs (e.g., 'Spearheaded', 'Mentored', 'Architected').",
        });
      }
    }
  }

  const earned = Math.max(0.0, Math.min(maxPoints, pyRound(points, 1)));
  const summary = `Experience scored ${pyFloat(earned)}/${pyFloat(maxPoints)} points based on ${pyFloat(totalYears)} estimated years and role depth.`;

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
    jobComparison: jobComp,
  };
}
