import type { ApiOutputs } from '@/api/trpc/router';
import {
  Anchor,
  Badge,
  Button,
  Group,
  Select,
  Stack,
  Table,
  Tabs,
  Text,
  Title,
  rem,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { NavLink } from 'react-router-dom';

import { Card } from 'components/Card/Card';
import { ChartLabel } from 'components/ChartLabel/ChartLabel';
import { EmptyState } from 'components/EmptyState/EmptyState';
import { Flag } from 'components/Flag/Flag';
import Loader from 'components/Loader/Loader';
import { Medal } from 'components/Medal/Medal';
import { PageContainer } from 'components/PageContainer/PageContainer';
import { Place } from 'components/Place/Place';

import { routes } from 'constants/routes';

import { useUser } from 'hooks/useUser';

import { useLanguage } from 'utils/context/translation';
import { Mixes, isMixNumber } from 'utils/scoring/grades';
import { api } from 'utils/trpc';

import { tournamentName } from './tournamentName';

type Tournament = NonNullable<ApiOutputs['tournaments']['get']>;
type Bracket = Tournament['brackets'][number];

const formatScore = (score: number) => score.toLocaleString('en-US');

const skillRange = (bracket: Bracket) => {
  if (bracket.minSkill === null) return `≤ ${bracket.maxSkill - 1}`;
  if (bracket.maxSkill >= 28) return `${bracket.minSkill}+`;
  return `${bracket.minSkill}–${bracket.maxSkill - 1}`;
};

const BracketView = ({ bracket, playerId }: { bracket: Bracket; playerId?: number }) => {
  const lang = useLanguage();

  return (
    <Stack gap="sm" pt="sm">
      <Card
        title={lang.TOURNAMENT_POOL}
        actions={
          <Text size="sm" c="dimmed">
            {lang.SKILL}: {skillRange(bracket)} · {bracket.playerCount} {lang.TOURNAMENT_PLAYERS}
          </Text>
        }
      >
        <Table.ScrollContainer minWidth={420}>
          <Table>
            <Table.Tbody>
              {bracket.charts.map((chart, index) => (
                <Table.Tr key={chart.sharedChartId}>
                  <Table.Td data-fit>
                    <Place place={index + 1} />
                  </Table.Td>
                  <Table.Td>
                    <Group gap="xs" wrap="nowrap">
                      <Anchor
                        component={NavLink}
                        to={routes.leaderboard.sharedChart.getPath({
                          sharedChartId: chart.sharedChartId,
                        })}
                      >
                        {chart.trackName}
                      </Anchor>
                      {chart.category && (
                        <Badge
                          size="xs"
                          variant="light"
                          color={
                            chart.category === 'XX'
                              ? 'gray'
                              : chart.category === 'Phoenix'
                              ? 'orange'
                              : 'pink'
                          }
                        >
                          {chart.category}+
                        </Badge>
                      )}
                    </Group>
                  </Table.Td>
                  <Table.Td>
                    <Group gap="xs" wrap="nowrap">
                      {chart.instances.map((instance) => (
                        <Stack key={instance.mix} gap={0} align="center">
                          <ChartLabel label={instance.label} />
                          <Text size="xs" c="dimmed">
                            {isMixNumber(instance.mix) ? Mixes[instance.mix] : instance.mix}
                          </Text>
                        </Stack>
                      ))}
                    </Group>
                  </Table.Td>
                  <Table.Td data-fit ta="right" c="dimmed" fz="sm">
                    {chart.difficulty !== null &&
                      (Math.floor(chart.difficulty * 10) / 10).toFixed(1)}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </Card>

      <Card title={lang.TOURNAMENT_LEADERBOARD}>
        {bracket.leaderboard.length === 0 ? (
          <EmptyState>{lang.TOURNAMENT_NO_SCORES}</EmptyState>
        ) : (
          <Table.ScrollContainer minWidth={640}>
            <Table highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th data-fit>#</Table.Th>
                  <Table.Th>{lang.PLAYER}</Table.Th>
                  {bracket.charts.map((chart, index) => (
                    <Table.Th key={chart.sharedChartId} ta="right">
                      #{index + 1}
                    </Table.Th>
                  ))}
                  <Table.Th ta="right">{lang.TOURNAMENT_BEST_3}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {bracket.leaderboard.map((entry) => (
                  <Table.Tr
                    key={entry.playerId}
                    data-selected={entry.playerId === playerId || undefined}
                  >
                    <Table.Td data-fit c={entry.rank === null ? 'dimmed' : undefined}>
                      <Group gap="xxs" wrap="nowrap">
                        {entry.rank ? <Place place={entry.rank} medals /> : '–'}
                        {entry.medal && <Medal medal={entry.medal} />}
                      </Group>
                    </Table.Td>
                    <Table.Td>
                      <Group gap="xxs" wrap="nowrap">
                        {entry.region && <Flag region={entry.region} />}
                        <Anchor
                          component={NavLink}
                          to={routes.profile.getPath({ id: entry.playerId })}
                        >
                          {entry.nickname}
                        </Anchor>
                      </Group>
                    </Table.Td>
                    {bracket.charts.map((chart) => {
                      const result = entry.charts.find(
                        (c) => c.sharedChartId === chart.sharedChartId
                      );
                      return (
                        <Table.Td
                          key={chart.sharedChartId}
                          ta="right"
                          fw={result?.counted ? 'bold' : undefined}
                          c={result?.counted ? undefined : 'dimmed'}
                        >
                          {result ? formatScore(result.score) : '–'}
                        </Table.Td>
                      );
                    })}
                    <Table.Td ta="right" fw="bold" c={entry.rank === null ? 'dimmed' : undefined}>
                      {entry.charts.length ? formatScore(entry.total) : '–'}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Card>
    </Stack>
  );
};

const PlayerSummary = ({ tournament, playerId }: { tournament: Tournament; playerId?: number }) => {
  const lang = useLanguage();
  const { playerBracket } = tournament;
  const bracket = tournament.brackets.find((b) => b.id === playerBracket?.bracketId);

  if (!playerBracket || !bracket) {
    return (
      <Text>
        {tournament.state === 'Live' ? lang.TOURNAMENT_PICK_BRACKET : lang.TOURNAMENT_NO_RESULTS}
      </Text>
    );
  }

  const entry = bracket.leaderboard.find((e) => e.playerId === playerId);

  return (
    <Text>
      {lang.TOURNAMENT_YOUR_BRACKET}: <b>{lang.TOURNAMENT_BRACKET(bracket.code)}</b>
      {playerBracket.skillLevel !== null &&
        ` (${lang.TOURNAMENT_PLACEMENT(playerBracket.skillLevel)})`}
      {entry && entry.charts.length > 0 && (
        <>
          {' · '}
          {lang.TOURNAMENT_PLACE}: <b>{entry.rank ?? '–'}</b> · {lang.TOURNAMENT_BEST_3}:{' '}
          <b>{formatScore(entry.total)}</b>
        </>
      )}
    </Text>
  );
};

const JoinButton = ({ tournament, bracketId }: { tournament: Tournament; bracketId: number }) => {
  const lang = useLanguage();
  const queryClient = useQueryClient();
  const join = useMutation(
    api.tournaments.join.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(api.tournaments.get.queryFilter()),
    })
  );
  const bracket = tournament.brackets.find((b) => b.id === bracketId);
  const current = tournament.playerBracket?.bracketId;

  if (tournament.state !== 'Live' || !bracket?.canJoin || bracket.id === current) {
    return null;
  }

  return (
    <Button size="xs" loading={join.isPending} onClick={() => join.mutate({ bracketId })}>
      {current === undefined
        ? lang.TOURNAMENT_JOIN(bracket.code)
        : lang.TOURNAMENT_SWITCH(bracket.code)}
    </Button>
  );
};

const TournamentView = ({ tournament }: { tournament: Tournament }) => {
  const lang = useLanguage();
  const { data: user } = useUser();
  const isLive = tournament.state === 'Live';
  const lastMinute = new Date(tournament.endDate.getTime() - 60 * 1000);
  const [selected, setSelected] = useState(
    String(tournament.playerBracket?.bracketId ?? tournament.brackets[0]?.id)
  );

  return (
    <Stack gap="sm">
      <Card>
        <Stack gap="xs">
          <Group gap="sm">
            <Title order={2}>{tournamentName(tournament.startDate)}</Title>
            <Badge color={isLive ? 'green' : 'gray'}>
              {isLive ? lang.TOURNAMENT_LIVE : lang.TOURNAMENT_ENDED}
            </Badge>
          </Group>
          <Text size="sm" c="dimmed">
            {tournament.startDate.toLocaleDateString(undefined, { dateStyle: 'medium' })} –{' '}
            {lastMinute.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
          </Text>
          {user && <PlayerSummary tournament={tournament} playerId={user.id} />}
        </Stack>
      </Card>

      <Tabs variant="pills" value={selected} onChange={(value) => value && setSelected(value)}>
        <Group justify="space-between" gap="xs">
          <Tabs.List>
            {tournament.brackets.map((bracket) => (
              <Tabs.Tab key={bracket.id} value={String(bracket.id)}>
                {lang.TOURNAMENT_BRACKET(bracket.code)}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          {user && <JoinButton tournament={tournament} bracketId={Number(selected)} />}
        </Group>
        {tournament.brackets.map((bracket) => (
          <Tabs.Panel key={bracket.id} value={String(bracket.id)}>
            <BracketView bracket={bracket} playerId={user?.id} />
          </Tabs.Panel>
        ))}
      </Tabs>
    </Stack>
  );
};

const useClearTournamentNotice = () => {
  const queryClient = useQueryClient();
  const { data: user } = useUser();
  const unread = useQuery(api.notices.unread.queryOptions(undefined, { enabled: !!user }));
  const { mutate } = useMutation(
    api.notices.markRead.mutationOptions({
      onSuccess: (data) => queryClient.setQueryData(api.notices.unread.queryKey(), data),
    })
  );

  useEffect(() => {
    if (unread.data?.tournament) {
      mutate('tournament');
    }
  }, [unread.data?.tournament, mutate]);
};

export default function Tournaments(): JSX.Element {
  const lang = useLanguage();
  useClearTournamentNotice();
  const [tournamentId, setTournamentId] = useState<number | undefined>();
  const list = useQuery(api.tournaments.list.queryOptions());
  const tournament = useQuery(api.tournaments.get.queryOptions({ tournamentId }));

  return (
    <PageContainer>
      {list.data && list.data.length > 0 && (
        <Select
          aria-label={lang.TOURNAMENT_SELECT}
          w={rem(220)}
          allowDeselect={false}
          value={String(tournamentId ?? list.data[0].id)}
          onChange={(value) => setTournamentId(Number(value))}
          data={list.data.map((t) => ({
            value: String(t.id),
            label: tournamentName(t.startDate),
          }))}
        />
      )}
      {tournament.isLoading && <Loader />}
      {tournament.data === null && <EmptyState>{lang.TOURNAMENT_NONE}</EmptyState>}
      {tournament.data && <TournamentView key={tournament.data.id} tournament={tournament.data} />}
    </PageContainer>
  );
}
