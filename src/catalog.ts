export type Problem = {
  contestId?: number;
  problemsetName?: string;
  index: string;
  name: string;
  tags: string[];
  [key: string]: unknown;
};
export type Stats = { contestId?: number; index: string; solvedCount: number };
export type Catalog = { problems: Problem[]; problemStatistics: Stats[] };
export type GymContest = { id: number; phase: string };
export type Source = 'problemset' | 'acmsguru' | 'gym';
export type Entry = { id: string; source: Source; path: string; problem: Problem; problemStatistics: Stats | null };
export function entry(problem: Problem, source: Source, statistics: Stats | null, gymId?: number): Entry {
  if (!/^[A-Za-z0-9]+$/.test(problem.index) || typeof problem.name !== 'string') {
    throw new Error(`Unexpected Codeforces problem identity: ${JSON.stringify(problem)}`);
  }
  const contestId = gymId ?? problem.contestId ?? (source === 'acmsguru' ? 99999 : undefined);
  if (!Number.isSafeInteger(contestId) || contestId! <= 0) throw new Error(`Missing contest ID for ${problem.name}`);
  const path = source === 'acmsguru' ? '/problemsets/acmsguru/problem'
    : source === 'gym' ? '/gym' : '/problemset/problem';
  const route = source === 'gym' ? `${path}/${contestId}/problem/${problem.index}`
    : `${path}/${contestId}/${problem.index}`;
  return { id: `${contestId}${problem.index}`, source, path: route, problem, problemStatistics: statistics };
}

export function entriesFromCatalog(catalog: Catalog, source: 'problemset' | 'acmsguru'): Entry[] {
  if (!Array.isArray(catalog.problems) || !catalog.problems.length || !Array.isArray(catalog.problemStatistics)) {
    throw new Error(`API returned an empty or invalid ${source} catalog.`);
  }
  const key = (contestId: number | undefined, index: string) => `${contestId ?? 99999}:${index}`;
  const stats = new Map(catalog.problemStatistics.map(row => [key(row.contestId, row.index), row]));
  return catalog.problems.map(problem => entry(
    problem,
    problem.problemsetName === 'acmsguru' ? 'acmsguru' : source,
    stats.get(key(problem.contestId, problem.index)) ?? null,
  ));
}

