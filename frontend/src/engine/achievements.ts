/** Port of backend/app/engine/achievements.py. */
import { Deduction, ExtractedSection } from '../types';
import { DimensionResult } from './dimension';
import { ACTION_VERBS } from './rules';
import { pyFloat, pyRound, pySplitLines } from './pyCompat';

const QUANTIFIABLE_PATTERNS: RegExp[] = [
  /\b\d+(?:\.\d+)?%\b/g, // 25%, 3.5%
  /\$\d+(?:,\d{3})*(?:\.\d+)?(?:\s*[kKmMbB](?:illion)?)?/g, // $500k, $1.2M, $50,000
  /\b\d+\s*(?:k|m|b)\b/gi, // 10k, 5M
  /\b\d+x\b/gi, // 10x, 3x
  /\b\d+\+?\s*(?:users|clients|customers|dau|mau|requests|req\/s|rps|tps|events|gb|tb|pb|ms|seconds|minutes|hours|days|weeks|months|engineers|team\s+members)\b/gi,
  /\b(?:reduced|decreased|increased|boosted|saved|scaled)\s+by\s+\d+/gi,
];

export function extractQuantifiableMetrics(text: string): string[] {
  /** Extracts matches of quantifiable outcomes from text. */
  const matches: string[] = [];
  for (const pat of QUANTIFIABLE_PATTERNS) {
    const found = text.match(pat);
    if (found) matches.push(...found);
  }
  // Python returns list(set(matches)) — de-duplicated, order unspecified.
  // First-seen order keeps the browser engine deterministic.
  return [...new Set(matches)];
}

export function evaluateAchievements(
  sections: ExtractedSection[],
  resumeText: string,
  maxPoints = 10.0,
): DimensionResult {
  /**
   * Evaluates evidence of measurable achievements and action-verb framing.
   * Avoids completely zeroing out scores for non-metric roles, but rewards demonstrated impact.
   */
  let points = maxPoints;
  const evidence: string[] = [];
  const deductions: Deduction[] = [];
  const recommendations: string[] = [];

  // Gather bullets from experience and projects
  let relevantBullets: string[] = [];
  for (const s of sections) {
    if (s.name === 'experience' || s.name === 'projects' || s.name === 'work_history') {
      relevantBullets.push(...s.bullets);
    }
  }

  if (relevantBullets.length === 0) {
    // Fallback to lines in resume text
    relevantBullets = pySplitLines(resumeText)
      .map((line) => line.trim())
      .filter((line) => line.length > 30);
  }

  const totalBullets = relevantBullets.length;
  if (totalBullets === 0) {
    const loss = maxPoints * 0.6;
    points -= loss;
    deductions.push({
      points_lost: loss,
      reason: 'No bulleted achievement statements found',
      evidence: 'Resume does not use bullet points to delineate separate responsibilities and achievements.',
      fix_suggestion: 'Format work accomplishments into 3-5 concise bullet points per role.',
    });
    const earned = Math.max(0.0, pyRound(points, 1));
    return { points: earned, maxPoints, summary: 'No achievements detected.', evidence, deductions, recommendations };
  }

  // 1. Action Verbs Check
  let bulletsWithActionVerbs = 0;
  for (const bullet of relevantBullets) {
    const words = bullet.toLowerCase().slice(0, 40).match(/\b\w+\b/g) ?? [];
    if (words.some((w) => ACTION_VERBS.has(w))) {
      bulletsWithActionVerbs += 1;
    }
  }

  const actionVerbRatio = bulletsWithActionVerbs / totalBullets;
  if (actionVerbRatio >= 0.5) {
    evidence.push(
      `Strong action verb usage: ${bulletsWithActionVerbs}/${totalBullets} bullets start with proactive impact verbs.`,
    );
  } else {
    const loss = maxPoints * 0.25;
    points -= loss;
    deductions.push({
      points_lost: loss,
      reason: 'Passive role descriptions',
      evidence: `Only ${bulletsWithActionVerbs} of ${totalBullets} bullets begin with strong action verbs.`,
      fix_suggestion:
        "Start bullet points with strong verbs (e.g. 'Architected', 'Engineered', 'Streamlined') instead of 'Responsible for' or 'Assisted with'.",
    });
  }

  // 2. Measurable Outcomes Check
  let bulletsWithMetrics = 0;
  const allMetrics: string[] = [];
  for (const bullet of relevantBullets) {
    const metrics = extractQuantifiableMetrics(bullet);
    if (metrics.length > 0) {
      bulletsWithMetrics += 1;
      allMetrics.push(...metrics);
    }
  }

  const metricRatio = bulletsWithMetrics / totalBullets;
  if (metricRatio >= 0.4) {
    evidence.push(
      `Quantifiable impact demonstrated in ${bulletsWithMetrics}/${totalBullets} bullets (e.g., ${allMetrics.slice(0, 3).join(', ')}).`,
    );
  } else if (metricRatio >= 0.2) {
    evidence.push(`Moderate metrics detected in ${bulletsWithMetrics}/${totalBullets} bullets.`);
    const loss = maxPoints * 0.15;
    points -= loss;
    deductions.push({
      points_lost: loss,
      reason: 'Limited measurable metrics',
      evidence: `Only ${bulletsWithMetrics} out of ${totalBullets} bullets include concrete numerical metrics.`,
      fix_suggestion:
        "Add quantifiable results (e.g. '% increase', 'latency reduced by X ms', 'revenue impacted', 'users served').",
    });
  } else {
    const loss = maxPoints * 0.35;
    points -= loss;
    deductions.push({
      points_lost: loss,
      reason: 'Lack of quantifiable metrics or business impact',
      evidence: 'Few or no numeric figures, percentage improvements, or scale indicators were found in your bullets.',
      fix_suggestion: "Follow the Google XYZ formula: 'Accomplished [X] as measured by [Y], by doing [Z]'.",
    });
  }

  const earned = Math.max(0.0, Math.min(maxPoints, pyRound(points, 1)));
  const summary = `Measurable impact scored ${pyFloat(earned)}/${pyFloat(maxPoints)} points (${bulletsWithMetrics} metrics in ${totalBullets} bullets).`;

  if (recommendations.length === 0 && deductions.length > 0) {
    for (const d of deductions) {
      recommendations.push(d.fix_suggestion);
    }
  }

  return { points: earned, maxPoints, summary, evidence, deductions, recommendations };
}
