import { db } from '@pumpking/database/db';
import { assert } from 'chai';
import { TOURNAMENT_BRACKETS, type BracketCode, type ChartCategory } from 'constants/tournaments';
import { sql } from 'kysely';
import { getChart } from 'services/charts/chartsSearch';
import { getPlayersStats } from 'services/players/players';
import { chartPool } from 'services/tournaments/eligibility';
import { createTournament, endTournaments } from 'services/tournaments/lifecycle';
import { bracketForSkill, rankLeaderboard, skillLevel } from 'services/tournaments/rules';
import { getPlayerAwards, getTournament, joinBracket } from 'services/tournaments/tournament';
import { req } from 'test/helpers';
import { addResultsSession, adminSession } from 'test/helpers/sessions';
import { getResultDefaults } from 'test/seeds/initialSeed';

const MIXES = [26, 27, 28];
const LEVELS = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];
const PER_SLOT = 4;

interface SeedChart {
  id: number;
  level: number;
  type: 'S' | 'D';
  mixes: number[];
  interpolated: number | null;
}

const makeCharts = (
  base: number,
  mixes: number[],
  nullDifficultyAt: number | null = null
): SeedChart[] =>
  LEVELS.flatMap((level) =>
    (['S', 'D'] as const).flatMap((type) =>
      Array.from({ length: PER_SLOT }, (_, i) => ({
        id: base + level * 10 + (type === 'D' ? 5 : 0) + i,
        level,
        type,
        mixes,
        interpolated: i === nullDifficultyAt ? null : level + 0.4,
      }))
    )
  );

const poolCharts = makeCharts(1000, MIXES);
const phoenixCharts = makeCharts(5000, [27, 28]);
const phoenix2Charts = makeCharts(9000, [28], 0);
const allCharts = [...poolCharts, ...phoenixCharts, ...phoenix2Charts];
const chartMixes = new Map(allCharts.map((c) => [c.id, c.mixes]));

const chartIn = (charts: SeedChart[], level: number, type: 'S' | 'D', i = 0) =>
  charts.find((c) => c.level === level && c.type === type && c.id % 5 === i)!.id;
const chartAt = (level: number, type: 'S' | 'D', i = 0) => chartIn(poolCharts, level, type, i);

const instanceId = (sharedChartId: number, mix: number) => sharedChartId * 100 + mix;

const seedPool = async () => {
  const charts = [
    ...allCharts,
    { id: 2001, level: 13, type: 'S' as const, mixes: [26, 27], interpolated: 13.4 },
    { id: 2002, level: 13, type: 'COOP' as const, mixes: MIXES, interpolated: 13.4 },
    { id: 2003, level: 13, type: 'HD' as const, mixes: MIXES, interpolated: 13.4 },
  ];
  await db
    .insertInto('shared_charts')
    .values(
      charts.map((c) => ({
        id: c.id,
        track: 1,
        index_in_track: c.id,
        type: c.type,
        interpolated_difficulty: c.interpolated,
      }))
    )
    .execute();
  await db
    .insertInto('chart_instances')
    .values(
      charts.flatMap((c) =>
        c.mixes.map((mix) => ({
          id: instanceId(c.id, mix),
          track: 1,
          shared_chart: c.id,
          mix,
          label: `${c.type}${c.level}`,
          level: c.level,
          max_total_steps: 100,
          min_total_steps: 100,
        }))
      )
    )
    .execute();
};

const defaultMix = (sharedChartId: number) => {
  const mixes = chartMixes.get(sharedChartId);
  if (!mixes) return 27;
  return mixes.includes(27) ? 27 : mixes.includes(28) ? 28 : 26;
};

const addResult = (
  playerId: number,
  sharedChartId: number,
  score: number,
  gained: string,
  extra: Partial<{ mix: number; exact_gain_date: 0 | 1; mods_list: string; is_hidden: number }> = {}
) => {
  const mix = extra.mix ?? defaultMix(sharedChartId);
  return db
    .insertInto('results')
    .values({
      ...getResultDefaults({ playerId, score }),
      ...extra,
      mix,
      shared_chart: sharedChartId,
      chart_instance: instanceId(sharedChartId, mix),
      gained: sql`${gained}`,
    })
    .execute();
};

const getEvents = () => db.selectFrom('events').select(['type', 'payload']).orderBy('id').execute();

const getPool = (tournamentId: number) =>
  db
    .selectFrom('tournament_charts as tc')
    .innerJoin('tournament_brackets as b', 'b.id', 'tc.bracket_id')
    .select(['b.code', 'tc.shared_chart_id', 'tc.ladder_level', 'tc.ladder_type'])
    .where('tc.tournament_id', '=', tournamentId)
    .execute();

const getBracketId = async (tournamentId: number, code: BracketCode) =>
  (
    await db
      .selectFrom('tournament_brackets')
      .select('id')
      .where('tournament_id', '=', tournamentId)
      .where('code', '=', code)
      .executeTakeFirstOrThrow()
  ).id;

const join = async (tournamentId: number, code: BracketCode, playerIds: number[]) => {
  const bracketId = await getBracketId(tournamentId, code);
  for (const playerId of playerIds) {
    await joinBracket({ playerId, bracketId });
  }
};

const getAssignments = async (tournamentId: number) => {
  const rows = await db
    .selectFrom('tournament_player_brackets as tpb')
    .innerJoin('tournament_brackets as b', 'b.id', 'tpb.bracket_id')
    .select(['tpb.player_id', 'tpb.skill_level', 'b.code'])
    .where('tpb.tournament_id', '=', tournamentId)
    .execute();
  return Object.fromEntries(rows.map((r) => [r.player_id, { skill: r.skill_level, code: r.code }]));
};

describe('Tournaments', () => {
  describe('skill rule', () => {
    const examples: [number[], number | null][] = [
      [[19, 18, 17, 17], null],
      [[19, 18, 17, 17, 17], 17],
      [[19, 18, 17, 17, 16], 16],
      [[18, 18, 18, 18, 19], 18],
      [[20, 21, 20, 21, 20], 20],
      [[12, 14, 15, 16, 17], 12],
      [[14, 15, 16, 17, 18], 14],
    ];
    examples.forEach(([levels, skill]) => {
      it(`${levels.join(', ')} -> ${skill ?? 'unrated'}`, () => {
        assert.equal(skillLevel(levels), skill);
      });
    });

    it('maps skill levels to brackets', () => {
      const cases: [number, string][] = [
        [1, 'Easy'],
        [13, 'Easy'],
        [14, 'Mid'],
        [16, 'Mid'],
        [17, 'High'],
        [19, 'High'],
        [20, 'Top'],
        [23, 'Top'],
        [28, 'Top'],
      ];
      cases.forEach(([skill, code]) =>
        assert.equal(bracketForSkill(skill), code, `skill ${skill}`)
      );
    });
  });

  describe('ranking', () => {
    it('sums the best 3 of up to 6 charts, shares tied places, places only 3+ charts', () => {
      const leaderboard = rankLeaderboard([
        {
          playerId: 1,
          bests: [900, 990, 950, 800, 970, 100].map((score, i) => ({ sharedChartId: i, score })),
        },
        {
          playerId: 2,
          bests: [1000, 950, 960].map((score, i) => ({ sharedChartId: i, score })),
        },
        { playerId: 3, bests: [{ sharedChartId: 0, score: 999 }] },
        { playerId: 4, bests: [{ sharedChartId: 0, score: 999 }] },
        { playerId: 5, bests: [300, 300, 300].map((score, i) => ({ sharedChartId: i, score })) },
      ]);

      assert.deepEqual(
        leaderboard.map((e) => [e.playerId, e.rank, e.total]),
        [
          [2, 1, 2910],
          [1, 1, 2910],
          [3, null, 999],
          [4, null, 999],
          [5, 3, 900],
        ]
      );
      assert.deepEqual(
        leaderboard[1].charts.filter((c) => c.counted).map((c) => c.score),
        [990, 970, 950]
      );
    });
  });

  describe('ladder', () => {
    it('spreads every category across the bracket level range, centered on the bracket', () => {
      for (const bracket of TOURNAMENT_BRACKETS) {
        const levels = bracket.ladder.map((slot) => slot.level);
        const min = Math.min(...levels);
        const max = Math.max(...levels);
        assert.equal(max - min, 2, `${bracket.code} level range`);
        for (const category of ['XX', 'Phoenix', 'Phoenix2'] as const) {
          const catLevels = bracket.ladder
            .filter((slot) => slot.category === category)
            .map((slot) => slot.level);
          assert.equal(Math.min(...catLevels), min, `${bracket.code} ${category} min`);
          assert.equal(Math.max(...catLevels), max, `${bracket.code} ${category} max`);
          const mean = catLevels.reduce((a, b) => a + b, 0) / catLevels.length;
          assert.equal(mean, (min + max) / 2, `${bracket.code} ${category} mean`);
        }
      }
    });
  });

  describe('lifecycle', () => {
    beforeEach(seedPool);

    it('adds a tournamentStarted event when it creates the month, not when it exists', async () => {
      const { id } = await createTournament({ year: 2026, month: 10 });
      await createTournament({ year: 2026, month: 10 });
      assert.deepEqual(await getEvents(), [
        { type: 'tournamentStarted', payload: { tournamentId: id } },
      ]);
    });

    it('derives chart categories and resolves missing difficulty from the newest instance', async () => {
      await db
        .insertInto('shared_charts')
        .values({
          id: 2500,
          track: 1,
          index_in_track: 2500,
          type: 'S',
          interpolated_difficulty: null,
        })
        .execute();
      await db
        .insertInto('chart_instances')
        .values([
          {
            id: instanceId(2500, 27),
            track: 1,
            shared_chart: 2500,
            mix: 27,
            label: 'S14',
            level: 14,
            max_total_steps: 100,
            min_total_steps: 100,
          },
          {
            id: instanceId(2500, 28),
            track: 1,
            shared_chart: 2500,
            mix: 28,
            label: 'S16',
            level: 16,
            max_total_steps: 100,
            min_total_steps: 100,
          },
        ])
        .execute();

      const charts = new Map((await chartPool().execute()).map((c) => [c.id, c]));
      assert.deepEqual(
        [
          charts.get(chartAt(13, 'S'))!.category,
          charts.get(chartIn(phoenixCharts, 13, 'S'))!.category,
          charts.get(chartIn(phoenix2Charts, 13, 'S'))!.category,
        ],
        ['XX', 'Phoenix', 'Phoenix2']
      );
      assert.deepEqual(
        [
          charts.get(chartAt(13, 'S'))!.level,
          charts.get(chartIn(phoenixCharts, 13, 'S'))!.level,
          charts.get(chartIn(phoenix2Charts, 13, 'S', 0))!.level,
        ],
        [13, 13, 13]
      );
      assert.deepEqual([charts.get(2500)!.category, charts.get(2500)!.level], ['Phoenix', 16]);
      assert.isNull(charts.get(2001)!.category);
      assert.isUndefined(charts.get(2002));
      assert.isUndefined(charts.get(2003));
      assert.isNull(charts.get(1)!.category);
    });

    it('creates the month with its brackets and a ladder pool per bracket', async () => {
      const { id, created } = await createTournament({ year: 2026, month: 10 });
      assert.isTrue(created);

      const tournament = await db
        .selectFrom('tournaments')
        .select([
          'name',
          'state',
          sql<string>`date_format(start_date, '%Y-%m-%d %T')`.as('start'),
          sql<string>`date_format(end_date, '%Y-%m-%d %T')`.as('end'),
        ])
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      assert.deepEqual(tournament, {
        name: 'October 2026',
        state: 'Live',
        start: '2026-10-01 00:00:00',
        end: '2026-10-25 00:00:00',
      });

      const pool = await getPool(id);
      const meta = new Map((await chartPool().execute()).map((c) => [c.id, c]));
      for (const bracket of TOURNAMENT_BRACKETS) {
        const charts = pool.filter((c) => c.code === bracket.code);
        assert.lengthOf(charts, 9);
        assert.equal(new Set(charts.map((c) => c.shared_chart_id)).size, 9);
        const slotKey = (category: string, level: number, type: string) =>
          `${category}:${type}${level}`;
        assert.deepEqual(
          charts
            .map((c) => {
              const source = meta.get(c.shared_chart_id)!;
              assert.equal(source.level, c.ladder_level);
              return slotKey(source.category!, c.ladder_level, c.ladder_type);
            })
            .sort(),
          bracket.ladder.map((slot) => slotKey(slot.category, slot.level, slot.type)).sort(),
          bracket.code
        );
        const counts = { XX: 0, Phoenix: 0, Phoenix2: 0 };
        for (const chart of charts) {
          counts[meta.get(chart.shared_chart_id)!.category! as ChartCategory]++;
        }
        assert.deepEqual(counts, { XX: 4, Phoenix: 3, Phoenix2: 2 });
      }
    });

    it('is idempotent per month', async () => {
      const first = await createTournament({ year: 2026, month: 10 });
      const second = await createTournament({ year: 2026, month: 10 });

      assert.deepEqual(second, { id: first.id, created: false });
      assert.lengthOf(await getPool(first.id), 36);
    });

    it("avoids the last two months' charts while candidates remain", async () => {
      const oct = await getPool((await createTournament({ year: 2026, month: 10 })).id);
      const nov = await getPool((await createTournament({ year: 2026, month: 11 })).id);
      const dec = await getPool((await createTournament({ year: 2026, month: 12 })).id);

      const octIds = new Set(oct.map((c) => c.shared_chart_id));
      assert.isFalse(
        nov.some((c) => octIds.has(c.shared_chart_id)),
        'November repeats October'
      );
      assert.lengthOf(dec, 36);
    });

    it('draws null-difficulty charts using their resolved level', async () => {
      const p2s11 = phoenix2Charts.filter((c) => c.level === 11 && c.type === 'S');
      const nullChart = p2s11.find((c) => c.interpolated === null)!;
      const others = p2s11.filter((c) => c.id !== nullChart.id);
      await db
        .deleteFrom('chart_instances')
        .where(
          'shared_chart',
          'in',
          others.map((c) => c.id)
        )
        .execute();

      const { id } = await createTournament({ year: 2026, month: 10 });
      const meta = new Map((await chartPool().execute()).map((c) => [c.id, c]));
      const easy = (await getPool(id)).filter((c) => c.code === 'Easy');
      const drawn = easy.filter(
        (c) =>
          c.ladder_level === 11 &&
          c.ladder_type === 'S' &&
          meta.get(c.shared_chart_id)?.category === 'Phoenix2'
      );
      assert.deepEqual(
        drawn.map((c) => c.shared_chart_id),
        [nullChart.id]
      );
    });

    it('returns the resolved difficulty and category of every pool chart', async () => {
      const { id } = await createTournament({ year: 2026, month: 10 });
      const tournament = await getTournament({ tournamentId: id });
      const meta = new Map((await chartPool().execute()).map((c) => [c.id, c]));

      for (const bracketConfig of TOURNAMENT_BRACKETS) {
        const bracket = tournament!.brackets.find((b) => b.code === bracketConfig.code)!;
        assert.lengthOf(bracket.charts, 9);
        const counts = { XX: 0, Phoenix: 0, Phoenix2: 0 };
        for (const chart of bracket.charts) {
          const source = meta.get(chart.sharedChartId)!;
          assert.equal(chart.category, source.category);
          counts[chart.category! as ChartCategory]++;
          const seeded = allCharts.find((c) => c.id === chart.sharedChartId);
          const expected = seeded?.interpolated ?? source.level!;
          assert.closeTo(chart.difficulty!, expected, 0.001);
        }
        assert.deepEqual(counts, { XX: 4, Phoenix: 3, Phoenix2: 2 });
      }
    });

    it('counts Phoenix, Phoenix2 and mixed-category S/D charts toward skill', async () => {
      const t = '2026-09-10 12:00:00';
      for (const i of [0, 1, 2]) {
        await addResult(4, chartIn(phoenixCharts, 15, 'S', i), 960000, t);
      }
      for (const i of [1, 2]) {
        await addResult(4, chartIn(phoenix2Charts, 15, 'S', i), 960000, t);
      }
      await addResult(4, 2001, 960000, t);

      const { id } = await createTournament({ year: 2026, month: 10 });
      assert.deepEqual((await getAssignments(id))[4], { skill: 15, code: 'Mid' });
    });

    it('leaves old months and their stored pools untouched', async () => {
      const startDate = '2026-08-01 00:00:00';
      const endDate = '2026-08-25 00:00:00';
      const oldTournament = await db
        .insertInto('tournaments')
        .values({
          name: 'August 2026',
          start_date: sql`${startDate}`,
          end_date: sql`${endDate}`,
          state: 'Live',
          created_at: new Date(),
        })
        .executeTakeFirstOrThrow();
      const oldId = Number(oldTournament.insertId);
      const oldCharts = poolCharts.slice(0, 6);
      for (const bracket of TOURNAMENT_BRACKETS) {
        const inserted = await db
          .insertInto('tournament_brackets')
          .values({
            tournament_id: oldId,
            code: bracket.code,
            name: bracket.name,
            min_id: bracket.minSkill,
            max_id: bracket.maxSkill,
            singles_count: 3,
            doubles_count: 3,
          })
          .executeTakeFirstOrThrow();
        await db
          .insertInto('tournament_charts')
          .values(
            oldCharts.map((chart) => ({
              tournament_id: oldId,
              bracket_id: Number(inserted.insertId),
              shared_chart_id: chart.id,
              ladder_level: chart.level,
              ladder_type: chart.type,
            }))
          )
          .execute();
      }

      await createTournament({ year: 2026, month: 10 });

      const oldPool = await getPool(oldId);
      assert.lengthOf(oldPool, 24);
      assert.deepEqual(
        new Set(oldPool.map((c) => c.shared_chart_id)),
        new Set(oldCharts.map((c) => c.id))
      );
      const old = await getTournament({ tournamentId: oldId });
      for (const bracket of old!.brackets) {
        assert.lengthOf(bracket.charts, 6);
        assert.isTrue(
          bracket.charts.every((chart) => chart.category === 'XX' && chart.difficulty !== null)
        );
      }
    });

    it('assigns every visible rated player a bracket from their 950k+ depth', async () => {
      const t = '2026-09-10 12:00:00';
      await addResult(1, chartAt(19, 'S'), 960000, t, { mix: 26 });
      await addResult(1, chartAt(18, 'D'), 955000, t, { mix: 28 });
      await addResult(1, chartAt(17, 'S'), 999000, t);
      await addResult(1, chartAt(17, 'D'), 950000, t);
      await addResult(1, chartAt(17, 'S', 1), 970000, t);
      await addResult(2, chartAt(15, 'S'), 990000, t);
      await addResult(2, chartAt(15, 'S'), 995000, t, { mix: 28 });
      await addResult(2, chartAt(15, 'S', 1), 990000, t);
      await addResult(2, chartAt(15, 'S', 2), 990000, t);
      await addResult(2, chartAt(15, 'S', 3), 990000, t);
      await addResult(2, chartAt(16, 'S'), 949999, t);
      for (const i of [0, 1, 2, 3]) {
        await addResult(3, chartAt(12, 'S', i), 980000, t);
      }
      await addResult(3, chartAt(12, 'D'), 980000, t, { exact_gain_date: 0 });
      for (const i of [0, 1, 2, 3]) {
        await addResult(4, chartAt(20, 'S', i), 980000, t);
      }
      await addResult(4, chartAt(20, 'D'), 980000, '2026-04-03 23:59:59');
      await addResult(4, chartAt(20, 'D', 1), 980000, '2026-10-01 00:00:00');
      for (const i of [0, 1, 2, 3, 4]) {
        await addResult(5, chartAt(21, 'S', i % 4), 990000, t, { mix: 26 + (i % 3) });
      }
      await addResult(6, chartAt(20, 'S'), 980000, '2026-04-04 00:00:00', {
        mods_list: 'HJ AV500',
      });
      await addResult(6, chartAt(21, 'S'), 980000, t);
      await addResult(6, chartAt(20, 'D'), 980000, t);
      await addResult(6, chartAt(21, 'D'), 980000, t);
      await addResult(6, chartAt(20, 'S', 1), 980000, t, { mods_list: 'M' });
      for (const level of [14, 15, 16, 17, 18]) {
        await addResult(7, chartAt(level, 'D'), 951000, t);
      }

      const { id } = await createTournament({ year: 2026, month: 10 });

      assert.deepEqual(await getAssignments(id), {
        1: { skill: 17, code: 'High' },
        6: { skill: 20, code: 'Top' },
        7: { skill: 14, code: 'Mid' },
      });
    });

    it('scores the best 3 eligible pool scores inside the window', async () => {
      for (const i of [0, 1, 2, 3]) {
        await addResult(6, chartAt(21, 'S', i), 990000, '2026-09-10 12:00:00');
      }
      await addResult(6, chartAt(21, 'D'), 990000, '2026-09-10 12:00:00');
      const { id } = await createTournament({ year: 2026, month: 10 });
      await join(id, 'Easy', [1, 2, 3, 4, 7]);
      const easy = (await getPool(id))
        .filter((c) => c.code === 'Easy')
        .map((c) => c.shared_chart_id);
      const t = '2026-10-10 12:00:00';

      await addResult(2, easy[0], 990000, t, { mix: 26, mods_list: 'HJ' });
      await addResult(2, easy[1], 980000, t, { mix: 28 });
      await addResult(2, easy[2], 970000, t);
      await addResult(2, easy[3], 960000, t);
      await addResult(2, easy[4], 950000, t);
      await addResult(2, easy[0], 999000, t, { exact_gain_date: 0 });
      await addResult(2, easy[1], 999000, t, { is_hidden: 1 });
      await addResult(2, easy[2], 1000000, '2026-09-30 23:59:59');
      await addResult(2, easy[3], 1000000, '2026-10-25 00:00:00');
      await db
        .insertInto('results')
        .values({
          ...getResultDefaults({ playerId: 2, score: 1000000 }),
          mix: 27,
          shared_chart: easy[4],
          chart_instance: instanceId(easy[4], 27),
          gained: sql`${t}`,
          score_phoenix: null,
        })
        .execute();
      await addResult(3, easy[0], 1000000, t);
      await addResult(3, easy[1], 970000, t);
      await addResult(3, easy[2], 970000, t);
      await addResult(4, easy[5], 900000, t);
      await addResult(4, easy[4], 800000, '2026-10-24 23:59:59');
      await addResult(6, easy[0], 1000000, t);

      const tournament = await getTournament({ tournamentId: id, playerId: 2 });
      const bracket = tournament!.brackets.find((b) => b.code === 'Easy')!;

      assert.deepEqual(
        bracket.leaderboard.map((e) => [e.playerId, e.rank, e.total]),
        [
          [3, 1, 2940000],
          [2, 1, 2940000],
          [4, null, 1700000],
          [7, null, 0],
          [1, null, 0],
        ]
      );
      assert.deepEqual(bracket.leaderboard.at(-1)!.charts, []);
      assert.deepEqual(
        bracket.leaderboard[1].charts.map((c) => [c.sharedChartId, c.score, c.counted]),
        [
          [easy[0], 990000, true],
          [easy[1], 980000, true],
          [easy[2], 970000, true],
          [easy[3], 960000, false],
          [easy[4], 950000, false],
        ]
      );
      assert.deepEqual(tournament!.playerBracket, { bracketId: bracket.id, skillLevel: null });
      assert.equal(bracket.playerCount, 5);
      assert.lengthOf(bracket.charts, 9);
      assert.deepEqual(
        bracket.charts[0].instances.map((i) => i.mix),
        MIXES
      );
    });

    it('ends on the 25th', async () => {
      const { id } = await createTournament({ year: 2026, month: 10 });

      assert.equal(await endTournaments('2026-10-24 23:59:59'), 0);
      assert.equal(await endTournaments('2026-10-25 00:00:00'), 1);
      assert.equal(await endTournaments('2026-10-26 00:00:00'), 0);

      const { state } = await db
        .selectFrom('tournaments')
        .select('state')
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      assert.equal(state, 'Ended');
    });

    describe('when it ends', () => {
      let tournamentId: number;
      let easy: number[];

      beforeEach(async () => {
        tournamentId = (await createTournament({ year: 2026, month: 10 })).id;
        await join(tournamentId, 'Easy', [1, 2, 3, 4, 7]);
        easy = (await getPool(tournamentId))
          .filter((c) => c.code === 'Easy')
          .map((c) => c.shared_chart_id);
        const t = '2026-10-10 12:00:00';
        await addResult(2, easy[0], 990000, t);
        await addResult(2, easy[1], 980000, t);
        await addResult(2, easy[5], 900000, t);
        await addResult(3, easy[2], 985000, t);
        await addResult(3, easy[3], 985000, t);
        await addResult(3, easy[5], 900000, t);
        await addResult(4, easy[4], 995000, t);
        await addResult(4, easy[0], 985000, t);
        for (const i of [0, 1, 2]) {
          await addResult(7, easy[i], 600000, t);
        }
        await endTournaments('2026-10-25 00:00:00');
      });

      it('adds a tournamentEnded event once', async () => {
        await endTournaments('2026-10-26 00:00:00');
        assert.deepEqual(await getEvents(), [
          { type: 'tournamentStarted', payload: { tournamentId } },
          { type: 'tournamentEnded', payload: { tournamentId } },
        ]);
      });

      it('freezes the final results with medals, ties sharing the cup, 3 charts required', async () => {
        const rows = await db
          .selectFrom('tournament_results')
          .select(['player_id', 'rank', 'score', 'medal', 'charts'])
          .where('tournament_id', '=', tournamentId)
          .orderBy('id')
          .execute();

        assert.deepEqual(
          rows.map((r) => [r.player_id, r.rank, r.score, r.medal]),
          [
            [2, 1, 2870000, 'gold'],
            [3, 1, 2870000, 'gold'],
            [4, null, 1980000, null],
            [7, 3, 1800000, 'bronze'],
          ]
        );
        assert.deepEqual(rows[0].charts, [
          { sharedChartId: easy[0], score: 990000, counted: true },
          { sharedChartId: easy[1], score: 980000, counted: true },
          { sharedChartId: easy[5], score: 900000, counted: true },
        ]);
      });

      it('serves the ended leaderboard from the frozen results', async () => {
        await addResult(7, easy[0], 1000000, '2026-10-20 12:00:00');
        await db.deleteFrom('results').where('player_id', '=', 4).execute();

        const tournament = await getTournament({ tournamentId });
        const bracket = tournament!.brackets.find((b) => b.code === 'Easy')!;

        assert.deepEqual(
          bracket.leaderboard.map((e) => [e.playerId, e.rank, e.total, e.medal]),
          [
            [2, 1, 2870000, 'gold'],
            [3, 1, 2870000, 'gold'],
            [4, null, 1980000, null],
            [7, 3, 1800000, 'bronze'],
            [1, null, 0, null],
          ]
        );
        assert.deepEqual(bracket.leaderboard[2].charts, [
          { sharedChartId: easy[4], score: 995000, counted: true },
          { sharedChartId: easy[0], score: 985000, counted: true },
        ]);
      });

      it('counts cups on the profile and in the ranking', async () => {
        const next = await createTournament({ year: 2026, month: 11 });
        await join(next.id, 'Easy', [3]);
        const nextEasy = (await getPool(next.id)).filter((c) => c.code === 'Easy');
        for (const chart of nextEasy.slice(0, 3)) {
          await addResult(3, chart.shared_chart_id, 900000, '2026-11-10 12:00:00');
        }
        await endTournaments('2026-11-25 00:00:00');

        const awards = await getPlayerAwards(3);
        assert.deepEqual(
          awards.map((a) => [a.tournamentId, a.bracketCode, a.rank, a.medal]),
          [
            [next.id, 'Easy', 1, 'gold'],
            [tournamentId, 'Easy', 1, 'gold'],
          ]
        );
        assert.lengthOf(await getPlayerAwards(4), 0);

        await db.updateTable('players').set({ pp: 100 }).execute();
        const stats = await getPlayersStats();
        const cups = (playerId: number) => stats.find((p) => p.id === playerId)!.cups;
        assert.deepEqual(cups(3), { gold: 2, silver: 0, bronze: 0 });
        assert.deepEqual(cups(4), { gold: 0, silver: 0, bronze: 0 });
        assert.deepEqual(cups(7), { gold: 0, silver: 0, bronze: 1 });
      });
    });

    it('marks pool charts and counting results on the main leaderboard while Live', async () => {
      const { id } = await createTournament({ year: 2026, month: 10 });
      const chart = (await getPool(id)).find((c) => c.code === 'Easy')!.shared_chart_id;
      await join(id, 'Easy', [2, 3]);
      await join(id, 'Top', [6]);
      await addResult(2, chart, 990000, '2026-10-10 12:00:00');
      await addResult(3, chart, 995000, '2026-09-30 12:00:00');
      await addResult(6, chart, 999000, '2026-10-10 12:00:00');

      const marks = async () => {
        const item = (await getChart({ sharedChartId: chart }))!;
        return {
          inTournament: item.inTournament,
          counting: item.results.filter((r) => r.countsForTournament).map((r) => r.playerId),
        };
      };

      assert.deepEqual(await marks(), { inTournament: true, counting: [2] });
      const unrelated = await getChart({ sharedChartId: 1 });
      assert.isFalse(unrelated?.inTournament);

      await endTournaments('2026-10-25 00:00:00');
      assert.deepEqual(await marks(), { inTournament: false, counting: [] });
    });

    describe('notices', () => {
      const unread = () =>
        req()
          .get('/trpc/notices.unread')
          .set('session', addResultsSession)
          .expect(200)
          .then((res) => res.body.result.data.json);

      it('raises a tournament notice per visible player until they visit', async () => {
        const { id } = await createTournament({ year: 2026, month: 10 });

        const rows = await db
          .selectFrom('player_notices')
          .select(['player_id', 'ref_id'])
          .where('scope', '=', 'tournament')
          .orderBy('player_id')
          .execute();
        assert.deepEqual(
          rows.map((r) => r.player_id),
          [1, 2, 3, 4, 6, 7]
        );
        assert.isTrue(rows.every((r) => r.ref_id === id));

        assert.deepEqual(await unread(), { tournament: true });
        const res = await req()
          .post('/trpc/notices.markRead')
          .set('session', addResultsSession)
          .send({ json: 'tournament' })
          .expect(200);
        assert.deepEqual(res.body.result.data.json, {});
        assert.deepEqual(await unread(), {});

        const next = await createTournament({ year: 2026, month: 11 });
        assert.deepEqual(await unread(), { tournament: true });
        const notices = await db.selectFrom('player_notices').selectAll().execute();
        assert.lengthOf(notices, 6);
        assert.isTrue(notices.every((n) => n.ref_id === next.id && n.read_at === null));
      });

      it('has nothing for guests', async () => {
        await createTournament({ year: 2026, month: 10 });
        const res = await req().get('/trpc/notices.unread').expect(200);
        assert.deepEqual(res.body.result.data.json, {});
      });
    });

    describe('choosing a bracket', () => {
      const joinOverTrpc = (bracketId: number, session?: string) => {
        const request = req().post('/trpc/tournaments.join');
        return (session ? request.set('session', session) : request).send({
          json: { bracketId },
        });
      };

      it('lets a player join and switch while Live, all their scores count where they are', async () => {
        const { id } = await createTournament({ year: 2026, month: 10 });
        const pool = await getPool(id);
        const chartIn = (code: BracketCode) => pool.find((c) => c.code === code)!.shared_chart_id;
        const t = '2026-10-10 12:00:00';

        assert.deepEqual(await getAssignments(id), {});
        assert.isNull((await getTournament({ tournamentId: id, playerId: 7 }))!.playerBracket);

        await joinOverTrpc(await getBracketId(id, 'Easy'), addResultsSession).expect(200);
        assert.deepEqual(await getAssignments(id), { 7: { skill: null, code: 'Easy' } });

        await addResult(7, chartIn('Easy'), 990000, t);
        await addResult(7, chartIn('Mid'), 980000, t);
        const leaderboard = async (code: BracketCode) => {
          const tournament = await getTournament({ tournamentId: id });
          return tournament!.brackets
            .find((b) => b.code === code)!
            .leaderboard.map((e) => [e.playerId, e.total]);
        };
        assert.deepEqual(await leaderboard('Easy'), [[7, 990000]]);
        assert.deepEqual(await leaderboard('Mid'), []);

        await joinOverTrpc(await getBracketId(id, 'Mid'), addResultsSession).expect(200);
        assert.deepEqual(await getAssignments(id), { 7: { skill: null, code: 'Mid' } });
        assert.deepEqual(await leaderboard('Easy'), []);
        assert.deepEqual(await leaderboard('Mid'), [[7, 980000]]);
      });

      it('lets a rated player move up and back, never below their skill', async () => {
        for (const level of [15, 16, 17]) {
          await addResult(6, chartAt(level, 'S'), 990000, '2026-09-10 12:00:00');
          await addResult(6, chartAt(level, 'D'), 990000, '2026-09-10 12:00:00');
        }
        const { id } = await createTournament({ year: 2026, month: 10 });
        assert.deepEqual(await getAssignments(id), { 6: { skill: 15, code: 'Mid' } });
        const canJoin = async () =>
          (await getTournament({ tournamentId: id, playerId: 6 }))!.brackets.map((b) => [
            b.code,
            b.canJoin,
          ]);
        assert.deepEqual(await canJoin(), [
          ['Easy', false],
          ['Mid', true],
          ['High', true],
          ['Top', true],
        ]);

        await joinOverTrpc(await getBracketId(id, 'Easy'), adminSession).expect(403);
        assert.deepEqual(await getAssignments(id), { 6: { skill: 15, code: 'Mid' } });

        await joinOverTrpc(await getBracketId(id, 'Top'), adminSession).expect(200);
        assert.deepEqual(await getAssignments(id), { 6: { skill: 15, code: 'Top' } });
        await joinOverTrpc(await getBracketId(id, 'Mid'), adminSession).expect(200);
        assert.deepEqual(await getAssignments(id), { 6: { skill: 15, code: 'Mid' } });

        assert.isTrue(
          (await getTournament({ tournamentId: id, playerId: 7 }))!.brackets.every((b) => b.canJoin)
        );
      });

      it('needs a login, a known bracket and a Live tournament', async () => {
        const { id } = await createTournament({ year: 2026, month: 10 });
        const easy = await getBracketId(id, 'Easy');

        await joinOverTrpc(easy).expect(401);
        await joinOverTrpc(999999, addResultsSession).expect(404);

        await endTournaments('2026-10-25 00:00:00');
        await joinOverTrpc(easy, addResultsSession).expect(409);
        assert.deepEqual(await getAssignments(id), {});
      });
    });

    it('serves the latest tournament over tRPC', async () => {
      await createTournament({ year: 2026, month: 9 });
      await createTournament({ year: 2026, month: 10 });

      const res = await req()
        .get('/trpc/tournaments.get')
        .query({ input: JSON.stringify({ json: {} }) })
        .expect(200);

      assert.equal(res.body.result.data.json.name, 'October 2026');
      assert.lengthOf(res.body.result.data.json.brackets, 4);
    });
  });
});
