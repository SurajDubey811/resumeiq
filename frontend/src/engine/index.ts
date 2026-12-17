/**
 * Client-side port of the ResumeIQ deterministic engine
 * (backend/app/engine/*, backend/app/parser/section_parser.py,
 * backend/app/ai/mock_provider.py). Runs entirely in the browser.
 */
export { calculateAtsScore, getTier } from './scorer';
export { analyzeKeywords, extractSkillsFromText, parseJobDescriptionRequirements } from './keywords';
export {
  buildParsedResumeFromText,
  extractBulletPoints,
  extractContactInfo,
  isHeaderOrDateLine,
  matchSectionHeader,
  parseSections,
} from './sectionParser';
export { suggestImprovements } from './improve';
export { applyAcceptedChanges, exportResume } from './exporter';
export { preserveDocxFormatting, readZipEntries } from './docxPreserve';
