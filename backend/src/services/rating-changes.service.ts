import { QueryFilter, Types } from 'mongoose';

import { Id } from '../models/core.model';
import { Member, MemberModel, MemberRecord } from '../models/member.model';
import { PaginationQuery } from '../models/pagination.model';
import { PlayerModel, PlayerRecord } from '../models/player.model';
import {
  RoundResult,
  TournamentEntry,
  TournamentModel,
  TournamentRecord,
} from '../models/tournament.model';
import { clubToday } from '../util/club-date.util';
import { isUnrated } from '../util/rating.util';

// The rating each member who played a rated game in the past twelve months had going into
// its tournament, by member id. Null when they were unrated in every one
export type YearAgoRatings = ReadonlyMap<Id, number | null>;

type RatedMember = Pick<MemberRecord, '_id' | 'rating'>;

type RatedTournament = Pick<TournamentRecord, '_id'> & {
  sections: {
    entries: (Pick<TournamentEntry, 'playerId' | 'rating'> & {
      rounds: Pick<RoundResult, 'outcome'>[];
    })[];
  }[];
};

// Entries without rounds come from recorded standings, which list only those who played
function hasPlayed({ rounds }: { rounds: Pick<RoundResult, 'outcome'>[] }): boolean {
  return !rounds.length || rounds.some(({ outcome }) => outcome === 'game');
}

function yearBefore(day: string): string {
  return `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;
}

/**
 * A tournament records the rating each player started it with, and ratings only move once
 * one ends. A member's rating a year ago is therefore the one they took into their first
 * rated tournament to end since that they played a game in, or their first rating if they
 * were unrated until then.
 */
export async function findYearAgoRatings(): Promise<YearAgoRatings> {
  const since = yearBefore(clubToday());
  const [tournaments, players] = await Promise.all([
    TournamentModel.find(
      {
        isRated: true,
        $or: [{ endDate: { $gte: since } }, { endDate: null, date: { $gte: since } }],
      },
      {
        'sections.entries.playerId': 1,
        'sections.entries.rating': 1,
        'sections.entries.rounds.outcome': 1,
      },
    )
      .sort({ date: 1, number: 1 })
      .lean<RatedTournament[]>(),
    PlayerModel.find({ memberId: { $ne: null } }, { memberId: 1 }).lean<
      Pick<PlayerRecord, '_id' | 'memberId'>[]
    >(),
  ]);
  const memberIds = new Map(
    players.map(({ _id, memberId }) => [_id.toString(), memberId]),
  );

  const ratings = new Map<Id, number | null>();
  for (const { playerId, rating } of tournaments.flatMap(({ sections }) =>
    sections.flatMap(({ entries }) => entries.filter(hasPlayed)),
  )) {
    const memberId = memberIds.get(playerId);
    if (memberId && (ratings.get(memberId) ?? null) === null) {
      ratings.set(memberId, rating);
    }
  }
  return ratings;
}

// Null for a member with no rated game in the past twelve months, no rating now, or none to
// compare it with
export function ratingChangeOf(
  { _id, rating }: RatedMember,
  yearAgoRatings: YearAgoRatings,
): number | null {
  if (isUnrated(rating)) {
    return null;
  }
  const yearAgo = yearAgoRatings.get(_id.toString()) ?? null;
  return yearAgo === null ? null : Number(rating.split('/')[0]) - yearAgo;
}

async function changesOfMembers(
  yearAgoRatings: YearAgoRatings,
  filter: QueryFilter<Member> = {},
): Promise<{ _id: Types.ObjectId; change: number | null }[]> {
  const members = await MemberModel.find(filter, { rating: 1 }).lean<RatedMember[]>();
  return members.map(member => ({
    _id: member._id,
    change: ratingChangeOf(member, yearAgoRatings),
  }));
}

// A page of the members a query matches in order of their change, those without one
// last whichever way it is sorted
export async function findMembersByRatingChange(
  { filter, sort, skip, limit }: PaginationQuery<Member>,
  projection: Record<string, 1> | null,
  yearAgoRatings: YearAgoRatings,
): Promise<MemberRecord[]> {
  const [direction] = Object.values(sort);
  const changes = await changesOfMembers(yearAgoRatings, filter);
  const ids = changes
    .map(({ _id, change }) => ({
      id: _id.toString(),
      rank: change ?? direction * Infinity,
    }))
    .sort(
      (a, b) =>
        direction *
        (a.rank === b.rank ? a.id.localeCompare(b.id) : a.rank < b.rank ? -1 : 1),
    )
    .slice(skip, limit === undefined ? undefined : skip + limit)
    .map(({ id }) => id);

  const records = await MemberModel.find({ _id: { $in: ids } }, projection).lean<
    MemberRecord[]
  >();
  const recordsById = new Map(records.map(record => [record._id.toString(), record]));
  return ids.flatMap(id => recordsById.get(id) ?? []);
}

// Digits are all as wide as each other in the column, so the longest change is the widest
export async function widestRatingChangeIds(
  yearAgoRatings: YearAgoRatings,
): Promise<Types.ObjectId[]> {
  const lengthOf = (change: number | null) =>
    change === null ? 0 : String(Math.abs(change)).length;
  return (await changesOfMembers(yearAgoRatings))
    .sort((a, b) => lengthOf(b.change) - lengthOf(a.change))
    .slice(0, 1)
    .map(({ _id }) => _id);
}
