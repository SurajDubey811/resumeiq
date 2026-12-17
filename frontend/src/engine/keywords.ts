/** Port of backend/app/engine/keywords.py. */
import { KeywordAnalysis, KeywordItem } from '../types';
import { COMMON_TECH_SKILLS, SKILL_SYNONYMS } from './rules';
import { countMatches, escapeRegExp, pySplitLines, pyTitle } from './pyCompat';

export function cleanToken(text: string): string {
  /** Normalizes text for token matching. */
  // Python [^\w\s\+\#\./\-] with Unicode \w.
  return text.toLowerCase().replace(/[^\p{L}\p{N}_\s+#./-]/gu, ' ').trim();
}

export function extractSkillsFromText(text: string): Map<string, number> {
  /**
   * Extracts known skills and tools from text, along with their occurrence counts.
   * Returns {canonical_skill_name: frequency} (insertion-ordered Map).
   */
  const cleaned = cleanToken(text);
  const skillCounts = new Map<string, number>();

  // Check known synonym canonical groups
  for (const [canonical, synonyms] of Object.entries(SKILL_SYNONYMS)) {
    let count = 0;
    for (const syn of synonyms) {
      // Word boundary regex search
      count += countMatches(new RegExp(`(?:\\b|_)${escapeRegExp(syn)}(?:\\b|_)`), cleaned);
    }
    if (count > 0) {
      skillCounts.set(canonical, count);
    }
  }

  // Check standalone common skills not in synonyms
  for (const skill of COMMON_TECH_SKILLS) {
    if (!skillCounts.has(skill)) {
      const matches = countMatches(new RegExp(`(?:\\b|_)${escapeRegExp(skill)}(?:\\b|_)`), cleaned);
      if (matches > 0) {
        skillCounts.set(skill, matches);
      }
    }
  }

  return skillCounts;
}

export function parseJobDescriptionRequirements(jdText: string): [Set<string>, Set<string>] {
  /**
   * Parses Job Description into:
   * - required_skills
   * - preferred_skills
   */
  const lines = pySplitLines(jdText);
  const requiredLines: string[] = [];
  const preferredLines: string[] = [];

  let currentMode: 'required' | 'preferred' = 'required'; // default assumption for JD lines

  const reqHeaderPat =
    /^(?:requirements|qualifications|must\s+have|minimum\s+qualifications|what\s+you\s+need|basic\s+qualifications)/i;
  const prefHeaderPat =
    /^(?:preferred\s+qualifications|nice\s+to\s+have|bonus|plus|desired\s+skills)/i;

  for (const line of lines) {
    const stripped = line.trim().toLowerCase();
    if (reqHeaderPat.test(stripped)) {
      currentMode = 'required';
      continue;
    } else if (prefHeaderPat.test(stripped)) {
      currentMode = 'preferred';
      continue;
    }

    if (currentMode === 'preferred') {
      preferredLines.push(line);
    } else {
      requiredLines.push(line);
    }
  }

  const reqText = requiredLines.join('\n');
  const prefText = preferredLines.join('\n');

  const reqSkillsMap = extractSkillsFromText(reqText);
  const prefSkillsMap = extractSkillsFromText(prefText);

  // Any skill in preferred that isn't in required
  const preferredSkills = new Set([...prefSkillsMap.keys()].filter((s) => !reqSkillsMap.has(s)));
  let requiredSkills = new Set(reqSkillsMap.keys());

  // If nothing was parsed as preferred, treat top skills as required
  if (requiredSkills.size === 0 && preferredSkills.size === 0) {
    const allSkills = extractSkillsFromText(jdText);
    requiredSkills = new Set(allSkills.keys());
  }

  return [requiredSkills, preferredSkills];
}

function keywordItem(partial: Partial<KeywordItem> & Pick<KeywordItem, 'skill'>): KeywordItem {
  // Mirrors the Pydantic defaults in backend/app/models/schemas.py.
  return {
    category: 'Technical',
    importance: 'general',
    matched: false,
    match_type: 'missing',
    matched_via: null,
    frequency_in_resume: 0,
    ...partial,
  };
}

export function analyzeKeywords(resumeText: string, jdText?: string | null): KeywordAnalysis {
  /**
   * Evaluates keyword matches, synonyms, and gaps between resume and job description.
   * If jdText is empty, evaluates general resume skill breadth.
   */
  const resumeSkillsMap = extractSkillsFromText(resumeText);
  const resumeTextLower = cleanToken(resumeText);

  if (!jdText || !jdText.trim()) {
    // Resume-only mode: identify skills present in resume.
    // Python sorted(..., key=lambda x: -x[1]) is stable; JS sort is stable too.
    const matchedItems = [...resumeSkillsMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([skill, freq]) =>
        keywordItem({
          skill: pyTitle(skill),
          importance: 'general',
          matched: true,
          match_type: 'exact',
          frequency_in_resume: freq,
        }),
      );
    return {
      total_jd_keywords: matchedItems.length,
      matched_exact: matchedItems,
      matched_synonyms: [],
      missing_required: [],
      missing_preferred: [],
      other_resume_skills: [...resumeSkillsMap.keys()].map((s) => pyTitle(s)),
    };
  }

  // Job description provided:
  const [requiredSkills, preferredSkills] = parseJobDescriptionRequirements(jdText);
  const allJdSkills = new Set([...requiredSkills, ...preferredSkills]);

  const matchedExact: KeywordItem[] = [];
  const matchedSynonyms: KeywordItem[] = [];
  const missingRequired: KeywordItem[] = [];
  const missingPreferred: KeywordItem[] = [];

  // Python iterates a set here, so list order varies run to run; insertion
  // order (required first, then preferred) keeps the demo deterministic.
  for (const canonical of allJdSkills) {
    const importance = preferredSkills.has(canonical) ? 'preferred' : 'required';
    const synonyms = SKILL_SYNONYMS[canonical] ?? [canonical];

    // Check if canonical name exists in resume text
    if (new RegExp(`\\b${escapeRegExp(canonical)}\\b`).test(resumeTextLower)) {
      matchedExact.push(
        keywordItem({
          skill: pyTitle(canonical),
          importance,
          matched: true,
          match_type: 'exact',
          frequency_in_resume: resumeSkillsMap.get(canonical) ?? 1,
        }),
      );
      continue;
    }

    // Check if any synonym exists in resume text
    let synonymFound: string | null = null;
    for (const syn of synonyms) {
      if (new RegExp(`\\b${escapeRegExp(syn)}\\b`).test(resumeTextLower)) {
        synonymFound = syn;
        break;
      }
    }

    if (synonymFound) {
      matchedSynonyms.push(
        keywordItem({
          skill: pyTitle(canonical),
          importance,
          matched: true,
          match_type: 'synonym',
          matched_via: synonymFound,
          frequency_in_resume: resumeSkillsMap.get(canonical) ?? 1,
        }),
      );
    } else {
      const item = keywordItem({
        skill: pyTitle(canonical),
        importance,
        matched: false,
        match_type: 'missing',
        frequency_in_resume: 0,
      });
      if (importance === 'required') {
        missingRequired.push(item);
      } else {
        missingPreferred.push(item);
      }
    }
  }

  const otherSkills = [...resumeSkillsMap.keys()]
    .filter((s) => !allJdSkills.has(s))
    .map((s) => pyTitle(s));

  return {
    total_jd_keywords: allJdSkills.size,
    matched_exact: matchedExact,
    matched_synonyms: matchedSynonyms,
    missing_required: missingRequired,
    missing_preferred: missingPreferred,
    other_resume_skills: otherSkills.sort(),
  };
}
