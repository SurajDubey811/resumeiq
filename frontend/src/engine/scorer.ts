/** Port of backend/app/engine/scorer.py. */
import {
  ActionItem,
  ATSScorecard,
  Deduction,
  DimensionScore,
  ParsedResume,
} from '../types';
import { JOB_MATCHED_WEIGHTS, RESUME_ONLY_WEIGHTS, SCORE_TIERS } from './rules';
import { analyzeKeywords } from './keywords';
import { evaluateExperience } from './experience';
import { evaluateEducation } from './education';
import { evaluateAchievements } from './achievements';
import { evaluateAtsReadability, evaluateStructure } from './formatting';
import { DimensionResult } from './dimension';
import { pyFloat, pyRound, shortId } from './pyCompat';

export function getTier(score: number): ATSScorecard['tier'] {
  for (const [threshold, label] of SCORE_TIERS) {
    if (score >= threshold) {
      return label as ATSScorecard['tier'];
    }
  }
  return 'Needs Improvement';
}

function toDimensionScore(key: string, name: string, result: DimensionResult): DimensionScore {
  const { points, maxPoints } = result;
  return {
    key,
    name,
    points_earned: points,
    max_points: maxPoints,
    score_percentage: pyRound((points / maxPoints) * 100, 1),
    status: points >= maxPoints * 0.8 ? 'strong' : points >= maxPoints * 0.6 ? 'good' : 'needs_improvement',
    summary: result.summary,
    evidence: result.evidence,
    deductions: result.deductions,
    recommendations: result.recommendations,
  };
}

export function calculateAtsScore(parsedResume: ParsedResume, jdText?: string | null): ATSScorecard {
  /**
   * Main deterministic ATS scoring engine.
   * Computes explainable, reproducible scores out of 100 with category breakdowns,
   * evidence, deductions, and prioritized recommendations.
   */
  const isJobMode = Boolean(jdText && jdText.trim());
  const weights = isJobMode ? JOB_MATCHED_WEIGHTS : RESUME_ONLY_WEIGHTS;

  // 1. Keywords & Skills Analysis
  const keywordAnalysis = analyzeKeywords(parsedResume.raw_text, isJobMode ? jdText : null);

  const kwMax = weights['skills_alignment'];
  let kwPoints = kwMax;
  const kwEvidence: string[] = [];
  const kwDeductions: Deduction[] = [];
  const kwRecommendations: string[] = [];

  if (isJobMode) {
    const matched = [...keywordAnalysis.matched_exact, ...keywordAnalysis.matched_synonyms];
    const totalReq =
      keywordAnalysis.missing_required.length + matched.filter((k) => k.importance === 'required').length;
    const totalPref =
      keywordAnalysis.missing_preferred.length + matched.filter((k) => k.importance === 'preferred').length;
    const matchedCount = keywordAnalysis.matched_exact.length + keywordAnalysis.matched_synonyms.length;

    let reqMatchRate: number;
    if (totalReq > 0) {
      const reqMatched = matched.filter((k) => k.importance === 'required').length;
      reqMatchRate = reqMatched / totalReq;
    } else {
      reqMatchRate = 1.0;
    }

    let prefMatchRate: number;
    if (totalPref > 0) {
      const prefMatched = matched.filter((k) => k.importance === 'preferred').length;
      prefMatchRate = prefMatched / totalPref;
    } else {
      prefMatchRate = 1.0;
    }

    // Weighted calculation: required skills count 75%, preferred 25%
    const skillRatio = reqMatchRate * 0.75 + prefMatchRate * 0.25;
    kwPoints = pyRound(kwMax * skillRatio, 1);

    kwEvidence.push(
      `Matched ${matchedCount} out of ${keywordAnalysis.total_jd_keywords} key skills (${keywordAnalysis.matched_exact.length} exact, ${keywordAnalysis.matched_synonyms.length} via synonyms).`,
    );

    if (keywordAnalysis.missing_required.length > 0) {
      const missingNames = keywordAnalysis.missing_required.slice(0, 5).map((k) => k.skill);
      const loss = pyRound(kwMax * (1.0 - reqMatchRate) * 0.75, 1);
      kwDeductions.push({
        points_lost: loss,
        reason: `Missing ${keywordAnalysis.missing_required.length} required skills from job description`,
        evidence: `Target role specifically lists: ${missingNames.join(', ')}`,
        fix_suggestion: `Integrate authentic examples of ${missingNames.slice(0, 3).join(', ')} into your skills and project bullets.`,
      });
    }

    if (keywordAnalysis.matched_synonyms.length > 0) {
      const synExamples = keywordAnalysis.matched_synonyms
        .slice(0, 3)
        .map((k) => `${k.skill} (via '${k.matched_via}')`);
      kwEvidence.push(`Recognized synonym mappings: ${synExamples.join(', ')}.`);
    }
  } else {
    // Resume-only mode
    const skillCount = keywordAnalysis.other_resume_skills.length;
    if (skillCount >= 10) {
      kwPoints = kwMax;
      kwEvidence.push(`Comprehensive technical skill catalog: ${skillCount} relevant proficiencies detected.`);
    } else if (skillCount >= 5) {
      kwPoints = pyRound(kwMax * 0.8, 1);
      kwEvidence.push(`Found ${skillCount} skills across resume.`);
    } else {
      kwPoints = pyRound(kwMax * 0.5, 1);
      kwDeductions.push({
        points_lost: pyRound(kwMax * 0.5, 1),
        reason: 'Low technical skill density',
        evidence: `Only ${skillCount} distinct technology keywords found.`,
        fix_suggestion:
          'Add a dedicated Technical Skills section grouping languages, frameworks, cloud tools, and databases.',
      });
    }
  }

  if (kwRecommendations.length === 0 && kwDeductions.length > 0) {
    kwRecommendations.push(...kwDeductions.map((d) => d.fix_suggestion));
  }

  const kwScoreObj = toDimensionScore('skills_alignment', 'Skills & Keyword Alignment', {
    points: kwPoints,
    maxPoints: kwMax,
    summary: `Scored ${pyFloat(kwPoints)}/${pyFloat(kwMax)} based on skill coverage.`,
    evidence: kwEvidence,
    deductions: kwDeductions,
    recommendations: kwRecommendations,
  });

  // 2. Experience Dimension
  const expResult = evaluateExperience(parsedResume.sections, parsedResume.raw_text, isJobMode ? jdText : null);
  const jobComp = expResult.jobComparison;
  const expScoreObj = toDimensionScore(
    'relevant_experience',
    'Relevant Experience & Responsibilities',
    expResult,
  );

  // 3. Education Dimension
  const eduResult = evaluateEducation(parsedResume.sections, parsedResume.raw_text, isJobMode ? jdText : null);
  if (jobComp) {
    jobComp.degree_found = eduResult.degreeFound;
    jobComp.degree_required = eduResult.degreeRequired;
  }
  const eduScoreObj = toDimensionScore('education_qualifications', 'Education & Qualifications', eduResult);

  // 4. Measurable Achievements Dimension
  const achResult = evaluateAchievements(
    parsedResume.sections,
    parsedResume.raw_text,
    weights['measurable_achievements'],
  );
  const achScoreObj = toDimensionScore(
    'measurable_achievements',
    'Measurable Achievements & Impact',
    achResult,
  );

  // 5. Structure & Completeness Dimension
  const strResult = evaluateStructure(parsedResume.sections, parsedResume.contact_info, weights['resume_structure']);
  const strScoreObj = toDimensionScore(
    'resume_structure',
    'Resume Structure & Section Completeness',
    strResult,
  );

  // 6. Readability & Formatting Dimension
  const readResult = evaluateAtsReadability(
    parsedResume.raw_text,
    parsedResume.warnings,
    parsedResume.word_count,
    parsedResume.page_count,
    weights['ats_readability'],
  );
  const readScoreObj = toDimensionScore('ats_readability', 'ATS Readability & Formatting', readResult);

  // Overall calculation
  const dimensionScores: Record<string, DimensionScore> = {
    skills_alignment: kwScoreObj,
    relevant_experience: expScoreObj,
    education_qualifications: eduScoreObj,
    measurable_achievements: achScoreObj,
    resume_structure: strScoreObj,
    ats_readability: readScoreObj,
  };

  const rawTotal = Object.values(dimensionScores).reduce((sum, d) => sum + d.points_earned, 0);
  const overallScore = Math.max(0, Math.min(100, pyRound(rawTotal)));
  const tier = getTier(overallScore);

  // Aggregate Strengths & Improvement Areas
  const strengths: string[] = [];
  const areasForImprovement: string[] = [];
  let prioritizedActions: ActionItem[] = [];

  for (const dim of Object.values(dimensionScores)) {
    if (dim.score_percentage >= 80) {
      strengths.push(`${dim.name}: ${dim.summary}`);
    } else if (dim.score_percentage < 70) {
      areasForImprovement.push(`${dim.name}: ${dim.summary}`);
    }

    for (const ded of dim.deductions) {
      const prio: ActionItem['priority'] =
        ded.points_lost >= 4.0 ? 'High' : ded.points_lost >= 2.0 ? 'Medium' : 'Low';
      prioritizedActions.push({
        id: shortId(),
        priority: prio,
        category: dim.name,
        title: ded.reason,
        explanation: `${ded.evidence} (Deduction: -${pyFloat(ded.points_lost)} pts)`,
        example_fix: ded.fix_suggestion,
        suggested_revision: null,
      });
    }
  }

  // Sort prioritized actions: High -> Medium -> Low (stable, like Python)
  const priorityOrder: Record<string, number> = { High: 0, Medium: 1, Low: 2 };
  prioritizedActions = [...prioritizedActions].sort(
    (a, b) => (priorityOrder[a.priority] ?? 3) - (priorityOrder[b.priority] ?? 3),
  );

  const modeDescription = isJobMode
    ? 'Job-Specific Fit Mode: Scored against the requirements and target keywords of the supplied job description.'
    : 'General ATS Health Mode: Evaluated for industry-standard ATS parsing compliance, structural completeness, quantifiable impact, and formatting without a specific job description.';

  return {
    overall_score: overallScore,
    tier,
    mode: isJobMode ? 'job_matched' : 'resume_only',
    mode_description: modeDescription,
    dimension_scores: dimensionScores,
    keyword_analysis: keywordAnalysis,
    strengths,
    areas_for_improvement: areasForImprovement,
    prioritized_action_items: prioritizedActions,
    ats_formatting_warnings: parsedResume.warnings,
    job_comparison: isJobMode ? jobComp : null,
  };
}
