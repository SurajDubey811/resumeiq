#!/usr/bin/env python3
"""Generate parity fixtures from the Python backend engine.

Writes:
  frontend/src/engine/__fixtures__/parity-cases.json    (inputs)
  frontend/src/engine/__fixtures__/parity-expected.json (Python outputs)

The vitest suite (src/engine/parity.test.ts) runs the TypeScript port on the
same inputs and compares scorecard, parsed structure and suggestions.

Usage (from repo root, needs pydantic only):
  python3 -m venv /tmp/venv && /tmp/venv/bin/pip install pydantic
  /tmp/venv/bin/python frontend/scripts/generate_parity_fixtures.py

Note: fixtures embed the current year via "Present" date ranges; regenerate
when the year rolls over.
"""

import asyncio
import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "backend"))

from app.ai.mock_provider import LocalRuleBasedRewriter  # noqa: E402
from app.engine.scorer import calculate_ats_score  # noqa: E402
from app.models.schemas import ParsedResume  # noqa: E402
from app.parser.section_parser import extract_contact_info, parse_sections  # noqa: E402


def extract_sample() -> tuple[str, str]:
    app = (REPO / "frontend/src/App.tsx").read_text()
    resume = re.search(r"const SAMPLE_RESUME_TEXT = `(.*?)`;", app, re.S).group(1)
    jd = re.search(r"const SAMPLE_JD_TEXT = `(.*?)`;", app, re.S).group(1)
    return resume, jd


SAMPLE_RESUME, SAMPLE_JD = extract_sample()

STRONG_RESUME = """Priya Nair
priya.nair@example.com | +1 (415) 555-0132 | linkedin.com/in/priyanair | github.com/priyanair
Seattle, WA

Professional Summary
Senior Backend Engineer with 8+ years of experience designing distributed systems, APIs and cloud platforms.

Technical Skills
Python, FastAPI, PostgreSQL, Redis, Docker, Kubernetes, AWS, Terraform, CI/CD, Kafka, React, TypeScript

Work Experience
Senior Backend Engineer - DataPlatform Inc. (2020 - Present)
• Architected event-driven microservices with FastAPI and Kafka processing 40M events daily, reducing p99 latency by 180 ms.
• Spearheaded Kubernetes migration on AWS, cutting infrastructure spend by $25,000 monthly.
• Mentored a team of 5 engineers and led design reviews for distributed systems.
• Automated CI/CD pipelines with GitHub Actions, reducing release time from 2 hours to 20 minutes.

Backend Engineer - FinServe (2017 - 2020)
• Developed REST APIs in Python and PostgreSQL serving 2M users.
• Optimized database queries and Redis caching, improving throughput 3x.

Education
Master of Science in Computer Science - University of Washington (2017)

Certifications
AWS Certified Solutions Architect"""

STRONG_JD = """Senior Backend Engineer

Requirements:
• 6+ years of experience in backend engineering
• Strong Python, FastAPI and PostgreSQL
• Docker and Kubernetes in production
• AWS cloud infrastructure
• Master's degree in Computer Science

Preferred Qualifications:
• Redis caching
• Kafka event streaming
• Terraform"""

WEAK_RESUME = """Bob Smith
bob@example.com

Experience
Worked at a company doing software stuff for a while.
Responsible for fixing bugs and helping the team.
Worked on various projects as needed."""

WEAK_JD = """Software Engineer

Requirements:
• 5+ years of experience
• Python, Docker, Kubernetes, AWS
• Bachelor's degree"""

MISSING_SECTIONS_RESUME = """Jane Doe
jane.doe@example.com

Work Experience
Software Engineer - Acme Corp (2019 - Present)
• Developed internal tools in Python for the operations team.
• Built reporting dashboards used by 200 users across departments.
• Automated spreadsheet workflows, saving 10 hours weekly."""

KEYWORD_STUFFED_RESUME = (
    "Sam Lee\nsam.lee@example.com | (212) 555-0147\n\n"
    "Technical Skills\n" + ", ".join(["Python"] * 50) + "\n\n"
    "Work Experience\nDeveloper - StuffCo (2022 - Present)\n"
    "• Developed Python scripts for data processing tasks."
)

KEYWORD_STUFFED_JD = """Python Developer

Requirements:
• Python
• Docker
• PostgreSQL"""

NO_METRICS_RESUME = """Alex Ray
alex.ray@example.com | (646) 555-0119 | New York, NY

Professional Summary
Software engineer focused on backend services and test automation.

Technical Skills
Python, Selenium, Pytest, Docker, SQL

Work Experience
QA Automation Engineer - TestWorks (2021 - Present)
• Responsible for developing automated regression suites for the checkout platform.
• Worked on building API test frameworks for payment services.
• Helped with maintaining CI pipelines for nightly test execution.
• Develop test plans and automation scripts for new features.

Education
Bachelor of Engineering in Computer Engineering - State University (2021)"""

SYNONYM_RESUME = """Kim Park
kim.park@example.com | (206) 555-0173

Professional Summary
Platform engineer with 5+ years of experience running container platforms.

Technical Skills
k8s, golang, postgres, js, docker

Work Experience
Platform Engineer - CloudOps (2020 - Present)
• Deployed golang services on k8s clusters serving 500k requests daily.
• Automated postgres backups and monitoring with Prometheus.

Education
Bachelor of Science in Information Systems - City University (2020)"""

SYNONYM_JD = """Platform Engineer

Requirements:
• Kubernetes
• Go
• PostgreSQL
• JavaScript
• Docker

Preferred Qualifications:
• Redis
• Terraform"""

GAP_RESUME = """Tom Reed
tom.reed@example.com | (312) 555-0126

Professional Summary
Junior developer with 2+ years of experience in web development.

Technical Skills
JavaScript, React, HTML, CSS, Git

Work Experience
Junior Developer - WebStudio (2024 - Present)
• Developed marketing pages in React for 30 clients.
• Implemented responsive layouts improving mobile conversion.

Education
Bachelor of Arts in Design - Art Institute (2024)"""

GAP_JD = """Staff Software Engineer

Requirements:
• 8+ years of experience leading platform teams
• JavaScript and React
• Master's degree in Computer Science"""

TINY_RESUME = """John Doe
john@example.com
Software developer looking for work."""

CASES = [
    {"name": "sample_jd", "resume": SAMPLE_RESUME, "jd": SAMPLE_JD},
    {"name": "sample_resume_only", "resume": SAMPLE_RESUME, "jd": None},
    {"name": "strong_jd", "resume": STRONG_RESUME, "jd": STRONG_JD},
    {"name": "weak_jd", "resume": WEAK_RESUME, "jd": WEAK_JD},
    {"name": "missing_sections", "resume": MISSING_SECTIONS_RESUME, "jd": None},
    {"name": "keyword_stuffed", "resume": KEYWORD_STUFFED_RESUME, "jd": KEYWORD_STUFFED_JD},
    {"name": "no_metrics_passive", "resume": NO_METRICS_RESUME, "jd": SAMPLE_JD},
    {"name": "synonym_match", "resume": SYNONYM_RESUME, "jd": SYNONYM_JD},
    {"name": "seniority_education_gap", "resume": GAP_RESUME, "jd": GAP_JD},
    {"name": "tiny_resume_only", "resume": TINY_RESUME, "jd": None},
]


def build_parsed(resume_text: str) -> ParsedResume:
    """Same construction as the backend /analyze route for pasted text."""
    return ParsedResume(
        filename="resume.pdf",
        file_type="pdf",
        word_count=len(resume_text.split()),
        page_count=max(1, len(resume_text.split()) // 450),
        raw_text=resume_text,
        contact_info=extract_contact_info(resume_text),
        sections=parse_sections(resume_text),
        is_scanned_pdf=False,
        ocr_recommended=False,
        warnings=[],
    )


async def main() -> None:
    expected = {}
    for case in CASES:
        parsed = build_parsed(case["resume"])
        scorecard = calculate_ats_score(parsed, case["jd"])
        suggestions = await LocalRuleBasedRewriter().suggest_improvements(
            resume_text=case["resume"],
            job_description=case["jd"],
            sections=parsed.sections,
        )
        expected[case["name"]] = {
            "parsed": parsed.model_dump(),
            "scorecard": scorecard.model_dump(),
            "suggestions": [s.model_dump() for s in suggestions],
        }
        dims = {k: v.points_earned for k, v in scorecard.dimension_scores.items()}
        print(f"{case['name']}: overall={scorecard.overall_score} tier={scorecard.tier} dims={dims}")

    fixtures = REPO / "frontend/src/engine/__fixtures__"
    fixtures.mkdir(parents=True, exist_ok=True)
    (fixtures / "parity-cases.json").write_text(json.dumps(CASES, indent=2) + "\n")
    (fixtures / "parity-expected.json").write_text(json.dumps(expected, indent=2) + "\n")
    print(f"Wrote fixtures to {fixtures}")


if __name__ == "__main__":
    asyncio.run(main())
