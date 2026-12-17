/**
 * Port of backend/app/ai/mock_provider.py (LocalRuleBasedRewriter).
 *
 * One deliberate deviation, for factual honesty: the Python version appends
 * invented metrics ("expanding automated test coverage to 90%+", "reducing
 * API response latency by 35%", ...). A suggestion must never fabricate a
 * number the candidate then submits, so the same domain-specific outcome
 * clauses are emitted with bracketed placeholders ([X%]) for the user to
 * replace with their real measured result. Rationales say so explicitly.
 * Everything else — which bullets are picked, verb upgrades, categories,
 * ordering, caps — matches the Python logic.
 */
import { ExtractedSection, ImprovementSuggestion } from '../types';
import { analyzeKeywords } from './keywords';
import { isHeaderOrDateLine } from './sectionParser';
import { pyLstripChars, pySplitLines, pySplitWords, shortId } from './pyCompat';

const PRESENT_TO_PAST_VERBS: Record<string, string> = {
  develop: 'Developed',
  develops: 'Developed',
  developing: 'Developed',
  build: 'Built',
  builds: 'Built',
  building: 'Built',
  design: 'Designed',
  designs: 'Designed',
  designing: 'Designed',
  create: 'Created',
  creates: 'Created',
  creating: 'Created',
  implement: 'Implemented',
  implements: 'Implemented',
  implementing: 'Implemented',
  automate: 'Automated',
  automates: 'Automated',
  automating: 'Automated',
  lead: 'Led',
  leads: 'Led',
  leading: 'Led',
  manage: 'Managed',
  manages: 'Managed',
  managing: 'Managed',
  maintain: 'Maintained',
  maintains: 'Maintained',
  maintaining: 'Maintained',
  architect: 'Architected',
  architects: 'Architected',
  architecting: 'Architected',
  execute: 'Executed',
  executes: 'Executed',
  executing: 'Executed',
  test: 'Tested',
  tests: 'Tested',
  testing: 'Tested',
  write: 'Authored',
  writes: 'Authored',
  writing: 'Authored',
  optimize: 'Optimized',
  optimizes: 'Optimized',
  optimizing: 'Optimized',
  deploy: 'Deployed',
  deploys: 'Deployed',
  deploying: 'Deployed',
  spearhead: 'Spearheaded',
  spearheads: 'Spearheaded',
  spearheading: 'Spearheaded',
  conduct: 'Conducted',
  conducts: 'Conducted',
  conducting: 'Conducted',
  support: 'Supported',
  supports: 'Supported',
  supporting: 'Supported',
};

const PASSIVE_STARTERS: Array<[RegExp, string]> = [
  [/^(?:responsible for|tasked with)\s+(?:the\s+)?(?:development of|developing|building|creating)\s+/i, 'Spearheaded development of '],
  [/^(?:responsible for|tasked with)\s+/i, 'Spearheaded '],
  [/^(?:worked on|worked with)\s+(?:building|developing|creating)\s+/i, 'Engineered and scaled '],
  [/^(?:worked on|worked with)\s+/i, 'Engineered '],
  [/^(?:helped with|assisted in|assisted with)\s+/i, 'Collaborated cross-functionally to deliver '],
  [/^(?:involved in)\s+/i, 'Architected core components of '],
  [/^(?:handled)\s+/i, 'Orchestrated and managed '],
];

const PLACEHOLDER_NOTE = ' Replace the bracketed placeholder with your actual measured result — never estimate a metric.';

export function determineMetricEnrichment(text: string): string {
  /**
   * Domain-specific outcome clause using Google's XYZ formula, with a
   * bracketed placeholder instead of an invented metric (see header note).
   */
  const lower = text.toLowerCase();
  if (/\b(test|testing|automation|qa|bdd|gherkin|behave|selenium|cypress|playwright|junit|pytest)\b/.test(lower)) {
    return ', expanding automated test coverage to [X%] and accelerating regression verification cycles';
  } else if (/\b(api|microservice|rest|backend|endpoint|fastapi|django|flask|spring)\b/.test(lower)) {
    return ', reducing API response latency by [X%] and supporting high-concurrency throughput';
  } else if (/\b(ci\/cd|pipeline|docker|kubernetes|k8s|jenkins|github actions|devops|aws|cloud)\b/.test(lower)) {
    return ', cutting deployment cycle duration by [X%] through automated pipeline triggers';
  } else if (/\b(database|sql|postgres|mysql|mongodb|redis|query)\b/.test(lower)) {
    return ', optimizing query execution plans and reducing database server load by [X%]';
  } else if (/\b(frontend|ui|ux|react|vue|angular|typescript|javascript)\b/.test(lower)) {
    return ', improving client-side rendering speed and boosting user engagement by [X%]';
  } else {
    return ', driving measurable efficiency gains and reducing delivery turnaround time by [X%]';
  }
}

function rstripPeriod(text: string): string {
  return text.replace(/\.+$/, '');
}

export function suggestImprovements(
  resumeText: string,
  jobDescription?: string | null,
  sections?: ExtractedSection[] | null,
): ImprovementSuggestion[] {
  const suggestions: ImprovementSuggestion[] = [];

  // 1. Inspect Bullets in Experience/Projects
  const expSections = (sections ?? []).filter((s) =>
    ['experience', 'projects', 'work_history'].includes(s.name),
  );
  const bullets: Array<[string, string]> = [];
  for (const s of expSections) {
    for (const b of s.bullets) {
      if (!isHeaderOrDateLine(b) && b.trim().length > 20) {
        bullets.push([s.raw_title, b.trim()]);
      }
    }
  }

  if (bullets.length === 0) {
    for (const line of pySplitLines(resumeText)) {
      const stripped = pyLstripChars(line.trim(), '•-–* ');
      if (stripped.length > 25 && !isHeaderOrDateLine(stripped)) {
        bullets.push(['Work Experience', stripped]);
      }
    }
  }

  for (const [secName, original] of bullets.slice(0, 8)) {
    const words = pySplitWords(original);
    if (words.length === 0 || words.length < 4) {
      continue;
    }

    const firstWordLower = words[0].toLowerCase().replace(/[:,;.]+$/, '');
    let revised: string | null = null;
    let rationale: string | null = null;
    let category: string | null = null;

    // Check 1: Passive verb replacement
    for (const [pattern, replacement] of PASSIVE_STARTERS) {
      if (pattern.test(original)) {
        let baseRevised = original.replace(pattern, replacement).trim();
        // Add quantified outcome placeholder if no numbers exist
        if (!/\d+%/.test(baseRevised) && !/\$\d+/.test(baseRevised)) {
          baseRevised = rstripPeriod(baseRevised) + determineMetricEnrichment(original) + '.';
        }
        revised = baseRevised;
        rationale =
          "Replaced passive role description ('responsible for/worked on') with an active, leadership-focused verb and outcome-driven framing." +
          (revised.includes('[X%]') ? PLACEHOLDER_NOTE : '');
        category = 'Action Verbs & Impact';
        break;
      }
    }

    // Check 2: Present tense or non-action verb at the start (e.g. 'Develop', 'Build', 'Manage')
    if (!revised && firstWordLower in PRESENT_TO_PAST_VERBS) {
      const pastVerb = PRESENT_TO_PAST_VERBS[firstWordLower];
      if (pastVerb.toLowerCase() !== firstWordLower) {
        const remainder = words.slice(1).join(' ');
        let baseRevised = `${pastVerb} ${remainder}`;
        if (!/\d+%/.test(baseRevised) && !/\$\d+/.test(baseRevised)) {
          baseRevised = rstripPeriod(baseRevised) + determineMetricEnrichment(original) + '.';
        }
        revised = baseRevised;
        rationale =
          `Conjugated opening verb to past-tense '${pastVerb}' and anchored technical execution with a measurable business outcome.` +
          (revised.includes('[X%]') ? PLACEHOLDER_NOTE : '');
        category = 'Action Verbs & Impact';
      }
    }

    // Check 3: Lacks quantifiable impact
    if (!revised && !/\b\d+(?:\.\d+)?%\b|\$\d+|\b\d+x\b/.test(original)) {
      if (original.length > 25) {
        revised = rstripPeriod(original) + determineMetricEnrichment(original) + '.';
        rationale =
          'Anchored technical accomplishment with a measurable business metric using the Google XYZ formula.' +
          PLACEHOLDER_NOTE;
        category = 'Measurable Metrics';
      }
    }

    if (revised && revised !== original) {
      suggestions.push({
        id: shortId(),
        section: secName,
        original_text: original,
        suggested_text: revised,
        rationale: rationale ?? '',
        category: category ?? 'Bullet Enhancement',
        status: 'pending',
      });
    }
  }

  // 2. Check Summary for Missing Keywords from Job Description
  if (jobDescription && jobDescription.trim()) {
    const kwAnalysis = analyzeKeywords(resumeText, jobDescription);
    const missing = kwAnalysis.missing_required.slice(0, 3).map((k) => k.skill);

    if (missing.length > 0) {
      const summarySection = (sections ?? []).find((s) => s.name === 'summary');
      if (summarySection && summarySection.content) {
        const origSummary = summarySection.content.trim();
        const skillsClause = ` Proficient in ${missing.join(', ')}.`;
        if (!missing.some((m) => origSummary.toLowerCase().includes(m.toLowerCase()))) {
          suggestions.push({
            id: shortId(),
            section: 'Professional Summary',
            original_text: origSummary,
            suggested_text: `${rstripPeriod(origSummary)}${skillsClause}`,
            rationale:
              `Highlighted key required technologies (${missing.join(', ')}) directly in your summary for high ATS keyword ranking.` +
              ' Only keep skills you can genuinely evidence in experience or projects — remove any you cannot.',
            category: 'Keyword Alignment',
            status: 'pending',
          });
        }
      }
    }
  }

  return suggestions.slice(0, 6);
}
