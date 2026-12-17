import { Deduction } from '../types';

/** Return shape shared by the dimension evaluators (Python tuples). */
export interface DimensionResult {
  points: number;
  maxPoints: number;
  summary: string;
  evidence: string[];
  deductions: Deduction[];
  recommendations: string[];
}
