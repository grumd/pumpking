export type BracketCode = 'Easy' | 'Mid' | 'High' | 'Top';
export type ChartCategory = 'XX' | 'Phoenix' | 'Phoenix2';

export interface LadderSlot {
  level: number;
  type: 'S' | 'D';
  category: ChartCategory;
}

export interface BracketConfig {
  code: BracketCode;
  name: string;
  minSkill: number | null;
  maxSkill: number;
  ladder: LadderSlot[];
}

export const TOURNAMENT_BRACKETS: BracketConfig[] = [
  {
    code: 'Easy',
    name: 'Easy',
    minSkill: null,
    maxSkill: 14,
    ladder: [
      { level: 11, type: 'S', category: 'XX' },
      { level: 12, type: 'S', category: 'XX' },
      { level: 12, type: 'S', category: 'XX' },
      { level: 13, type: 'S', category: 'XX' },
      { level: 11, type: 'S', category: 'Phoenix' },
      { level: 12, type: 'S', category: 'Phoenix' },
      { level: 13, type: 'S', category: 'Phoenix' },
      { level: 11, type: 'S', category: 'Phoenix2' },
      { level: 13, type: 'S', category: 'Phoenix2' },
    ],
  },
  {
    code: 'Mid',
    name: 'Mid',
    minSkill: 14,
    maxSkill: 17,
    ladder: [
      { level: 14, type: 'S', category: 'XX' },
      { level: 15, type: 'S', category: 'XX' },
      { level: 15, type: 'D', category: 'XX' },
      { level: 16, type: 'S', category: 'XX' },
      { level: 14, type: 'S', category: 'Phoenix' },
      { level: 15, type: 'S', category: 'Phoenix' },
      { level: 16, type: 'S', category: 'Phoenix' },
      { level: 14, type: 'S', category: 'Phoenix2' },
      { level: 16, type: 'D', category: 'Phoenix2' },
    ],
  },
  {
    code: 'High',
    name: 'High',
    minSkill: 17,
    maxSkill: 20,
    ladder: [
      { level: 17, type: 'S', category: 'XX' },
      { level: 18, type: 'S', category: 'XX' },
      { level: 18, type: 'D', category: 'XX' },
      { level: 19, type: 'D', category: 'XX' },
      { level: 17, type: 'S', category: 'Phoenix' },
      { level: 18, type: 'D', category: 'Phoenix' },
      { level: 19, type: 'S', category: 'Phoenix' },
      { level: 17, type: 'S', category: 'Phoenix2' },
      { level: 19, type: 'D', category: 'Phoenix2' },
    ],
  },
  {
    code: 'Top',
    name: 'Top',
    minSkill: 20,
    maxSkill: 28,
    ladder: [
      { level: 20, type: 'S', category: 'XX' },
      { level: 21, type: 'S', category: 'XX' },
      { level: 21, type: 'D', category: 'XX' },
      { level: 22, type: 'D', category: 'XX' },
      { level: 20, type: 'S', category: 'Phoenix' },
      { level: 21, type: 'D', category: 'Phoenix' },
      { level: 22, type: 'S', category: 'Phoenix' },
      { level: 20, type: 'S', category: 'Phoenix2' },
      { level: 22, type: 'D', category: 'Phoenix2' },
    ],
  },
];

export const TQ_QUALIFY_SCORE = 950_000;
export const SKILL_CHARTS_REQUIRED = 5;
export const SKILL_WINDOW_DAYS = 180;
export const COUNTED_CHARTS = 3;
export const RANKED_MIN_CHARTS = 3;
export const FRESH_POOL_MONTHS = 2;
export const TOURNAMENT_END_DAY = 25;
export const SITE_TIMEZONE = 'Europe/Warsaw';
