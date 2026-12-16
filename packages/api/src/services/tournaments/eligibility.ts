import { db, type Transaction } from '@pumpking/database/db';
import { MIXES, SUPPORTED_MIXES } from '@pumpking/utils/mixes';
import type { ChartCategory } from 'constants/tournaments';
import { sql, type RawBuilder } from 'kysely';

export const eligibleResults = (
  window: { from: RawBuilder<Date>; to: RawBuilder<Date> },
  trx?: Transaction
) =>
  (trx ?? db)
    .selectFrom('results as r')
    .innerJoin('players as p', 'p.id', 'r.player_id')
    .where('r.score_phoenix', 'is not', null)
    .where('r.exact_gain_date', '=', 1)
    .where('r.is_hidden', '=', 0)
    .where('p.hidden', '=', 0)
    .where('r.mix', 'in', SUPPORTED_MIXES)
    .where('r.gained', '>=', window.from)
    .where('r.gained', '<', window.to);

export const chartPool = (trx?: Transaction) =>
  (trx ?? db)
    .selectFrom('chart_instances as ci')
    .innerJoin('shared_charts as sc', 'sc.id', 'ci.shared_chart')
    .select([
      'ci.shared_chart as id',
      'sc.type as type',
      sql<number | null>`coalesce(
        floor(sc.interpolated_difficulty),
        max(case when ci.mix = ${MIXES.Phoenix2} then ci.level end),
        max(case when ci.mix = ${MIXES.Phoenix} then ci.level end),
        max(case when ci.mix = ${MIXES.XX} then ci.level end)
      )`.as('level'),
      sql<ChartCategory | null>`case
        when count(distinct ci.mix) = ${SUPPORTED_MIXES.length} then 'XX'
        when sum(ci.mix = ${MIXES.XX}) = 0 and sum(ci.mix = ${MIXES.Phoenix}) > 0 and sum(ci.mix = ${MIXES.Phoenix2}) > 0 then 'Phoenix'
        when sum(ci.mix = ${MIXES.XX}) = 0 and sum(ci.mix = ${MIXES.Phoenix}) = 0 and sum(ci.mix = ${MIXES.Phoenix2}) > 0 then 'Phoenix2'
      end`.as('category'),
    ])
    .where('sc.type', 'in', ['S', 'D'])
    .where('ci.mix', 'in', SUPPORTED_MIXES)
    .groupBy(['ci.shared_chart', 'sc.type', 'sc.interpolated_difficulty']);
