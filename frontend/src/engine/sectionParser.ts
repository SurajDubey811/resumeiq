/**
 * Port of backend/app/parser/section_parser.py.
 * Regexes are transliterated literally, including quirks (e.g. the bullet
 * character class), so section/bullet extraction matches the backend.
 */
import { ContactInfo, ExtractedSection, ParsedResume } from '../types';
import { pySplitLines, pySplitWords } from './pyCompat';

const SECTION_PATTERNS: Record<string, string[]> = {
  summary: [
    '^(?:professional\\s+)?summary$',
    '^executive\\s+summary$',
    '^profile$',
    '^about(?:\\s+me)?$',
    '^(?:career\\s+)?objective$',
  ],
  experience: [
    '^(?:work|professional|relevant|career)?\\s*experience$',
    '^employment(?:\\s+history)?$',
    '^work\\s+history$',
    '^experience\\s+and\\s+employment$',
  ],
  education: [
    '^education$',
    '^academic\\s+(?:background|history|qualifications)$',
    '^qualifications$',
    '^degrees\\s+(?:and\\s+certifications)?$',
  ],
  skills: [
    '^(?:technical\\s+|core\\s+)?skills$',
    '^technologies(?:\\s+and\\s+tools)?$',
    '^core\\s+competencies$',
    '^areas\\s+of\\s+expertise$',
    '^technical\\s+proficiencies$',
    '^tools\\s+and\\s+technologies$',
  ],
  projects: [
    '^(?:personal\\s+|key\\s+|featured\\s+|academic\\s+)?projects$',
    '^technical\\s+projects$',
  ],
  certifications: [
    '^certifications?(?:\\s+and\\s+licenses)?$',
    '^licenses?(?:\\s+and\\s+certifications)?$',
    '^credentials$',
  ],
  awards: [
    '^awards?(?:\\s+and\\s+honors)?$',
    '^honors?(?:\\s+and\\s+awards)?$',
    '^publications?$',
  ],
};

export function extractContactInfo(text: string): ContactInfo {
  /** Extracts contact info (email, phone, LinkedIn, GitHub, etc.) from raw text. */
  const emailMatch = text.match(/[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/);
  const email = emailMatch ? emailMatch[0].replace(/\.+$/, '') : null;

  const phoneMatch = text.match(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/);
  const phone = phoneMatch ? phoneMatch[0].trim() : null;

  const linkedinMatch = text.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/([a-zA-Z0-9_-]+)/i);
  const linkedin = linkedinMatch ? `https://linkedin.com/in/${linkedinMatch[1]}` : null;

  const githubMatch = text.match(/(?:https?:\/\/)?(?:www\.)?github\.com\/([a-zA-Z0-9_-]+)/i);
  const github = githubMatch ? `https://github.com/${githubMatch[1]}` : null;

  // Location heuristic (e.g. "Seattle, WA" or "San Francisco, CA" or "New York, NY 10001")
  const locationMatch = text
    .slice(0, 600)
    .match(/\b([A-Z][a-zA-Z\s]+,\s*[A-Z]{2}(?:\s+\d{5})?|[A-Z][a-zA-Z\s]+,\s*[A-Z][a-zA-Z]+)\b/);
  const location = locationMatch ? locationMatch[0].trim() : null;

  // Portfolio heuristic (e.g., https://username.dev or .io or .me)
  const portfolioMatch = text.match(
    /https?:\/\/(?!www\.linkedin\.com|www\.github\.com)[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+(?:\/[^\s]*)?/i,
  );
  const portfolio = portfolioMatch ? portfolioMatch[0].trim() : null;

  return { email, phone, linkedin, github, location, portfolio };
}

export function matchSectionHeader(line: string): string | null {
  /** Matches a line against standard resume section headers. */
  let cleanLine = line.trim().toLowerCase();
  // Remove trailing colons, dashes, numbers
  cleanLine = cleanLine.replace(/[:\-–—\d.]+$/, '').trim();

  if (cleanLine.length < 3 || cleanLine.length > 40) {
    return null;
  }

  for (const [sectionName, patterns] of Object.entries(SECTION_PATTERNS)) {
    for (const pat of patterns) {
      if (new RegExp(pat, 'i').test(cleanLine)) {
        return sectionName;
      }
    }
  }
  return null;
}

export function isHeaderOrDateLine(line: string): boolean {
  /** Detects if a line is a company name, job title, date range, or metadata rather than a bullet. */
  // Date range patterns: 2020 - Present, Apr 2025 – Present, (2021 - 2023)
  if (/\b(19\d{2}|20\d{2})\s*(?:-|–|—|to)\s*(?:19\d{2}|20\d{2}|present|current)\b/i.test(line)) {
    return true;
  }
  // Multiple pipes often indicate Company | Location | Role
  if (
    line.split('|').length - 1 >= 1 &&
    (line.toLowerCase().includes('engineer') ||
      line.toLowerCase().includes('developer') ||
      line.toLowerCase().includes('lead') ||
      line.toLowerCase().includes('sdet') ||
      line.toLowerCase().includes('remote'))
  ) {
    return true;
  }
  // Common header indicators
  if (/^[A-Z][a-zA-Z0-9\s,.]+\s*\|\s*/.test(line)) {
    return true;
  }
  return false;
}

export function extractBulletPoints(content: string): string[] {
  /** Extracts genuine accomplishment bullet points from a section's text. */
  const lines = pySplitLines(content);
  const bullets: string[] = [];
  let currentBullet: string[] = [];

  const bulletCharPattern = /^[\s]*[•\-*–—●▪▸✓\d+.]\s*(.*)/;

  const flush = () => {
    if (currentBullet.length > 0) {
      const bulletStr = currentBullet.join(' ').trim();
      if (!isHeaderOrDateLine(bulletStr) && bulletStr.length > 15) {
        bullets.push(bulletStr);
      }
      currentBullet = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }

    if (isHeaderOrDateLine(line) && !bulletCharPattern.test(rawLine)) {
      // Skip job titles / company header lines
      flush();
      continue;
    }

    const match = rawLine.match(bulletCharPattern);
    if (match) {
      flush();
      currentBullet = [match[1].trim()];
    } else if (currentBullet.length > 0) {
      // Continuation of current bullet point
      currentBullet.push(line);
    } else {
      // Regular line; only include if it looks like an accomplishment sentence
      if (line.length > 25 && (line.endsWith('.') || line.endsWith(';')) && !isHeaderOrDateLine(line)) {
        bullets.push(line);
      }
    }
  }

  flush();

  return bullets.filter((b) => b.length > 10 && !isHeaderOrDateLine(b));
}

export function parseSections(rawText: string): ExtractedSection[] {
  /** Segments raw text into structured resume sections. */
  const lines = pySplitLines(rawText);
  const sections: ExtractedSection[] = [];

  let currentKey: string | null = null;
  let currentTitle = '';
  let currentLines: string[] = [];

  // Before first section, capture header/intro
  const introLines: string[] = [];

  for (const line of lines) {
    const matchedKey = matchSectionHeader(line);
    if (matchedKey) {
      if (currentKey !== null) {
        const content = currentLines.join('\n').trim();
        sections.push({
          name: currentKey,
          raw_title: currentTitle,
          content,
          bullets: extractBulletPoints(content),
        });
      } else if (introLines.length > 0) {
        const introContent = introLines.join('\n').trim();
        if (introContent) {
          sections.push({
            name: 'contact_header',
            raw_title: 'Contact & Header',
            content: introContent,
            bullets: extractBulletPoints(introContent),
          });
        }
      }

      currentKey = matchedKey;
      currentTitle = line.trim();
      currentLines = [];
    } else if (currentKey === null) {
      introLines.push(line);
    } else {
      currentLines.push(line);
    }
  }

  // Flush last section
  if (currentKey !== null) {
    const content = currentLines.join('\n').trim();
    sections.push({
      name: currentKey,
      raw_title: currentTitle,
      content,
      bullets: extractBulletPoints(content),
    });
  } else if (introLines.length > 0) {
    // No headings detected at all; entire resume is one block
    const content = introLines.join('\n').trim();
    sections.push({
      name: 'general',
      raw_title: 'Resume Content',
      content,
      bullets: extractBulletPoints(content),
    });
  }

  return sections;
}

/**
 * Builds a ParsedResume from plain text exactly as the backend /analyze
 * route does when no parsed_resume is supplied (paste-text / sample path).
 */
export function buildParsedResumeFromText(resumeText: string, filename = 'resume.pdf'): ParsedResume {
  const wordCount = pySplitWords(resumeText).length;
  return {
    filename,
    file_type: filename.toLowerCase().endsWith('.pdf') ? 'pdf' : 'docx',
    page_count: Math.max(1, Math.floor(wordCount / 450)),
    word_count: wordCount,
    raw_text: resumeText,
    contact_info: extractContactInfo(resumeText),
    sections: parseSections(resumeText),
    is_scanned_pdf: false,
    ocr_recommended: false,
    warnings: [],
  };
}
