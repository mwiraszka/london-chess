import { ClerkAPIResponseError } from '@clerk/backend/errors';
import { Types } from 'mongoose';
import request from 'supertest';

import { app } from '../app';
import { Id } from '../models/core.model';
import { CounterModel } from '../models/counter.model';
import { MemberModel, MemberRecord } from '../models/member.model';
import { PlayerModel } from '../models/player.model';
import { RoundResult, Tournament, TournamentModel } from '../models/tournament.model';
import { OutgoingEmail, sendEmail, sendEmails } from '../services/email.service';
import { refreshExternalRatings } from '../services/external-ratings.service';
import { bearer, clerkClient } from '../testing/clerk.mock';
import { useTestDatabase } from '../testing/database';
import {
  MODIFICATION_INFO,
  createAdmin,
  createMember,
  memberAccount,
  memberFields,
  readMember,
  startMemberNumbers,
} from '../testing/fixtures';
import { INSERTION_ORDER, TIED_IDS, idsPageByPage } from '../testing/paging';
import { AdminMember, Listed, PublicMember } from '../util/member-responses.util';

vi.mock('@clerk/backend', () => import('../testing/clerk.mock.js'));
vi.mock('../services/clerk.service', () => import('../testing/clerk.mock.js'));
vi.mock('../services/email.service', () => ({
  sendEmail: vi.fn(),
  sendEmails: vi.fn(async (emails: OutgoingEmail[]) => emails.map(() => true)),
  sendAdminEmail: vi.fn(),
}));
vi.mock('../services/external-ratings.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../services/external-ratings.service')>()),
  refreshExternalRatings: vi.fn(async (record: MemberRecord) => record),
}));

const ADMIN = 'user_admin';
const SITE = 'https://londonchess.ca';
const RATINGS_CHECKED_AT = '2026-10-30T12:00:00.000Z';
const BLITZ_RATINGS = [
  { timeControl: 'blitz' as const, rating: 1450, provisional: false },
];

function clerkError(code: string, longMessage: string): ClerkAPIResponseError {
  return new ClerkAPIResponseError(longMessage, {
    status: 422,
    data: [{ code, message: longMessage, long_message: longMessage, meta: {} }],
  });
}

async function linkedMemberId(player: { _id: Types.ObjectId }): Promise<Id | null> {
  return (await PlayerModel.findById(player._id).lean())?.memberId ?? null;
}

// Ratings are those each member entered with, null when unrated
async function createTournament(
  details: Partial<Tournament>,
  ratings: [member: MemberRecord, rating: number | null][],
  round?: Pick<RoundResult, 'round' | 'outcome' | 'points'>,
): Promise<void> {
  const players = await PlayerModel.insertMany(
    ratings.map(([member]) => ({
      lastName: member.lastName,
      memberId: member._id.toString(),
    })),
  );
  await TournamentModel.create({
    name: 'Club Swiss',
    format: 'swiss',
    isRated: true,
    sections: [
      {
        roundCount: 1,
        entries: ratings.map(([, rating], index) => ({
          rank: index + 1,
          playerId: players[index]._id.toString(),
          rating,
          rounds: round ? [round] : [],
        })),
      },
    ],
    ...details,
  });
}

describe('members routes', () => {
  useTestDatabase();

  describe('GET /v1/public/members', () => {
    it('should return only public details', async () => {
      await createMember({ phoneNumber: '519-555-0100' });

      const response = await request(app).get('/v1/public/members');

      expect(response.status).toBe(200);
      const [member]: PublicMember[] = response.body.data.items;
      expect(member.firstName).toBe('Jane');
      expect(member).not.toHaveProperty('email');
      expect(JSON.stringify(member)).not.toContain('519-555-0100');
    });

    it('should sort ratings numerically, placing a provisional rating below an established one', async () => {
      await createMember({ lastName: 'Provisional', rating: '1800/12' });
      await createMember({ lastName: 'Established', rating: '1800' });
      await createMember({ lastName: 'Higher', rating: '1900' });
      await createMember({ lastName: 'Lower', rating: '950' });

      const response = await request(app).get(
        '/v1/public/members?sortBy=rating&sortOrder=desc&page=1&pageSize=3',
      );

      expect(
        response.body.data.items.map((member: PublicMember) => member.lastName),
      ).toEqual(['Higher', 'Established', 'Provisional']);
      expect(response.body.data.items[0]).not.toHaveProperty('email');
      expect(response.body.data.filteredCount).toBe(4);
    });

    it('should sort unrated members below every rated one', async () => {
      await createMember({ lastName: 'Unrated', rating: 'unrated' });
      await createMember({ lastName: 'Unplayed', rating: '1000/0' });
      await createMember({ lastName: 'Provisional', rating: '800/1' });
      await createMember({ lastName: 'Established', rating: '700' });

      const response = await request(app).get(
        '/v1/public/members?sortBy=rating&sortOrder=desc&page=1&pageSize=2',
      );

      expect(
        response.body.data.items.map((member: PublicMember) => member.lastName),
      ).toEqual(['Provisional', 'Established']);
      expect(response.body.data.filteredCount).toBe(4);
    });

    it('should page through members who share a rating once each, in one order', async () => {
      for (const _id of INSERTION_ORDER) {
        await createMember({ _id, rating: '1622' });
      }

      const ids = await idsPageByPage('/v1/public/members?sortBy=rating&sortOrder=desc');

      expect(ids).toEqual([...TIED_IDS].reverse().map(String));
    });

    it('should page through members who share a city once each, in one order', async () => {
      for (const _id of INSERTION_ORDER) {
        await createMember({ _id, city: 'London' });
      }

      const ids = await idsPageByPage('/v1/public/members?sortBy=city&sortOrder=asc');

      expect(ids).toEqual(TIED_IDS.map(String));
    });

    describe('the change in rating over the past twelve months', () => {
      const changesByName = (members: Listed<PublicMember>[]) =>
        members.map(({ lastName, ratingChange }) => [lastName, ratingChange]);

      beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-06-15T16:00:00.000Z'));
      });

      it('should compare with the rating a member took into the first rated tournament to end since', async () => {
        const climber = await createMember({ lastName: 'Climber', rating: '1580' });
        await createTournament({ number: 1, date: '2025-05-01' }, [[climber, 1300]]);
        await createTournament({ number: 2, date: '2025-06-01', endDate: '2025-06-29' }, [
          [climber, 1500],
        ]);
        await createTournament({ number: 3, date: '2025-05-20', isRated: false }, [
          [climber, 1400],
        ]);
        await createTournament({ number: 4, date: '2026-02-01' }, [[climber, 1540]]);

        const response = await request(app).get('/v1/public/members');

        expect(changesByName(response.body.data.items)).toEqual([['Climber', 80]]);
      });

      it('should tell a member whose rating held from one who played no rated game', async () => {
        const level = await createMember({ lastName: 'Level', rating: '1500' });
        const absent = await createMember({ lastName: 'Absent', rating: '1500' });
        await createMember({ lastName: 'Resting', rating: '1500' });
        await createTournament({ number: 1, date: '2025-09-01' }, [[level, 1500]]);
        await createTournament({ number: 2, date: '2025-10-01' }, [[absent, 1500]], {
          round: 1,
          outcome: 'forfeit',
          points: 0,
        });

        const response = await request(app).get('/v1/public/members');

        expect(Object.fromEntries(changesByName(response.body.data.items))).toEqual({
          Level: 0,
          Absent: null,
          Resting: null,
        });
      });

      it('should start from the first rating of a member who began unrated', async () => {
        const newcomer = await createMember({ lastName: 'Newcomer', rating: '1250/9' });
        await createTournament({ number: 1, date: '2025-09-01' }, [[newcomer, null]]);
        await createTournament({ number: 2, date: '2025-10-01' }, [[newcomer, 1200]]);

        const response = await request(app).get('/v1/public/members');

        expect(changesByName(response.body.data.items)).toEqual([['Newcomer', 50]]);
      });

      it('should sort by the change across pages, leaving members without one until last', async () => {
        const up = await createMember({ lastName: 'Up', rating: '1600' });
        const down = await createMember({ lastName: 'Down', rating: '1900' });
        const level = await createMember({ lastName: 'Level', rating: '1700' });
        await createMember({ lastName: 'Resting', rating: '1800' });
        await createTournament({ number: 1, date: '2025-09-01' }, [
          [up, 1500],
          [down, 2005],
          [level, 1700],
        ]);
        const path = '/v1/public/members?sortBy=ratingChange&sortOrder=desc&pageSize=2';

        const firstPage = await request(app).get(`${path}&page=1`);
        const secondPage = await request(app).get(`${path}&page=2`);
        const ascending = await request(app).get(
          '/v1/public/members?sortBy=ratingChange&sortOrder=asc',
        );

        expect(changesByName(firstPage.body.data.items)).toEqual([
          ['Up', 100],
          ['Level', 0],
        ]);
        expect(changesByName(secondPage.body.data.items)).toEqual([
          ['Down', -105],
          ['Resting', null],
        ]);
        expect(changesByName(ascending.body.data.items)).toEqual([
          ['Down', -105],
          ['Level', 0],
          ['Up', 100],
          ['Resting', null],
        ]);
        expect(firstPage.body.data.filteredCount).toBe(4);
        expect(firstPage.body.data.items[0]).not.toHaveProperty('email');
      });

      it('should page through members who share a change once each, in one order', async () => {
        for (const _id of INSERTION_ORDER) {
          await createMember({ _id });
        }

        const ids = await idsPageByPage(
          '/v1/public/members?sortBy=ratingChange&sortOrder=desc',
        );

        expect(ids).toEqual([...TIED_IDS].reverse().map(String));
      });
    });

    it('should leave out inactive members when asked', async () => {
      await createMember({ lastName: 'Active' });
      await createMember({ lastName: 'Inactive', isActive: false });

      const response = await request(app).get(
        '/v1/public/members?filter_showInactiveMembers=false',
      );

      expect(
        response.body.data.items.map((member: PublicMember) => member.lastName),
      ).toEqual(['Active']);
      expect(response.body.data.totalCount).toBe(2);
    });

    it('should respond with a server error when the database fails', async () => {
      vi.spyOn(MemberModel, 'countDocuments').mockRejectedValue(new Error('down'));

      const response = await request(app).get('/v1/public/members');

      expect(response.status).toBe(500);
    });
  });

  describe('GET /v1/public/members/profiles', () => {
    it('should list only members with an account and a number', async () => {
      await createMember({
        number: 3,
        account: memberAccount({ clerkUserId: 'user_3' }),
      });
      await createMember({ number: 4 });
      await createMember({ lastName: 'Unnumbered' });

      const response = await request(app).get('/v1/public/members/profiles');

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual([
        {
          number: 3,
          firstName: 'Jane',
          lastName: 'Doe',
          rating: '1500',
          peakRating: '1600',
          avatarUrl: null,
        },
      ]);
    });

    it('should respond with a server error when the database fails', async () => {
      vi.spyOn(MemberModel, 'find').mockImplementation(() => {
        throw new Error('down');
      });

      const response = await request(app).get('/v1/public/members/profiles');

      expect(response.status).toBe(500);
    });
  });

  describe('GET /v1/public/members/widest', () => {
    it('should return public details of the members holding the widest text', async () => {
      await createMember({ lastName: 'Montgomery-Wolfenden', city: 'St. Thomas' });

      const response = await request(app).get('/v1/public/members/widest');

      expect(response.status).toBe(200);
      expect(response.body.data[0].lastName).toBe('Montgomery-Wolfenden');
      expect(response.body.data[0]).not.toHaveProperty('email');
    });

    it('should respond with a server error when the database fails', async () => {
      vi.spyOn(MemberModel, 'aggregate').mockImplementation(() => {
        throw new Error('down');
      });

      const response = await request(app).get('/v1/public/members/widest');

      expect(response.status).toBe(500);
    });
  });

  describe('GET /v1/public/members/:number', () => {
    it('should return the public profile of a member with an account', async () => {
      await createMember({
        number: 7,
        account: memberAccount(),
        preferences: {
          showYearOfBirth: true,
          brand: 'modern',
          notifyRatingChanges: true,
          notifyScheduleChanges: true,
        },
      });

      const response = await request(app).get('/v1/public/members/7');

      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        number: 7,
        yearOfBirth: '1990',
        yearJoined: '2022',
      });
      expect(response.body.data).not.toHaveProperty('email');
    });

    it("should show the stored ratings of the member's handles, kept on the CDN only until they age out", async () => {
      vi.stubEnv('VERCEL_ENV', 'production');
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-10-30T13:00:00.000Z'));
      await createMember({
        number: 7,
        account: memberAccount(),
        lichessUsername: 'jane_doe',
        fideId: '2600123',
        externalRatings: {
          lookups: {
            lichess: { handle: 'jane_doe', ratings: BLITZ_RATINGS },
            fide: { handle: '2600123', ratings: [] },
          },
          checkedAt: RATINGS_CHECKED_AT,
        },
      });

      const response = await request(app).get('/v1/public/members/7');

      expect(response.body.data).toMatchObject({
        fideId: '2600123',
        cfcId: '',
        externalRatings: { chessCom: null, lichess: BLITZ_RATINGS, fide: [], cfc: null },
      });
      expect(response.headers['vercel-cdn-cache-control']).toBe('s-maxage=18000');
      expect(refreshExternalRatings).not.toHaveBeenCalled();
    });

    it('should show aged ratings while they are looked up again for the next visitor', async () => {
      vi.stubEnv('VERCEL_ENV', 'production');
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-10-30T19:00:00.000Z'));
      await createMember({
        number: 7,
        account: memberAccount(),
        lichessUsername: 'jane_doe',
        externalRatings: {
          lookups: { lichess: { handle: 'jane_doe', ratings: BLITZ_RATINGS } },
          checkedAt: RATINGS_CHECKED_AT,
        },
      });

      const response = await request(app).get('/v1/public/members/7');

      expect(response.body.data.externalRatings.lichess).toEqual(BLITZ_RATINGS);
      expect(response.headers['vercel-cdn-cache-control']).toBe('s-maxage=1');
      expect(refreshExternalRatings).toHaveBeenCalledOnce();
    });

    it('should look up a handle just given before answering, so its ratings show at once', async () => {
      vi.stubEnv('VERCEL_ENV', 'production');
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-10-30T13:00:00.000Z'));
      await createMember({
        number: 8,
        account: memberAccount({ clerkUserId: 'user_renamed' }),
        lichessUsername: 'renamed',
        externalRatings: {
          lookups: { lichess: { handle: 'jane_doe', ratings: BLITZ_RATINGS } },
          checkedAt: RATINGS_CHECKED_AT,
        },
      });
      vi.mocked(refreshExternalRatings).mockImplementation(async record => ({
        ...record,
        externalRatings: {
          lookups: { lichess: { handle: 'renamed', ratings: BLITZ_RATINGS } },
          checkedAt: '2026-10-30T13:00:00.000Z',
        },
      }));

      const response = await request(app).get('/v1/public/members/8');

      expect(response.body.data.externalRatings.lichess).toEqual(BLITZ_RATINGS);
      expect(response.headers['vercel-cdn-cache-control']).toBe('s-maxage=21600');
      expect(refreshExternalRatings).toHaveBeenCalledOnce();
    });

    it('should never look up or cache the ratings of a member with no handles for less than a day', async () => {
      vi.stubEnv('VERCEL_ENV', 'production');
      await createMember({ number: 7, account: memberAccount() });

      const response = await request(app).get('/v1/public/members/7');

      expect(response.body.data.externalRatings).toEqual({
        chessCom: null,
        lichess: null,
        fide: null,
        cfc: null,
        fideWorldRank: null,
        fideNationalRank: null,
      });
      expect(response.headers['vercel-cdn-cache-control']).toBe('s-maxage=86400');
      expect(refreshExternalRatings).not.toHaveBeenCalled();
    });

    it('should respond with not found for a member without an account or a malformed number', async () => {
      await createMember({ number: 8 });

      const withoutAccount = await request(app).get('/v1/public/members/8');
      const malformed = await request(app).get('/v1/public/members/abc');

      expect(withoutAccount.status).toBe(404);
      expect(malformed.status).toBe(404);
    });

    it('should respond with a server error when the database fails', async () => {
      vi.spyOn(MemberModel, 'findOne').mockImplementation(() => {
        throw new Error('down');
      });

      const response = await request(app).get('/v1/public/members/7');

      expect(response.status).toBe(500);
    });
  });

  describe('admin reads', () => {
    it('should list members with their private details', async () => {
      await createAdmin(ADMIN);
      await createMember({ rating: '1200', phoneNumber: '519-555-0100' });

      const response = await request(app)
        .get('/v1/admin/members?sortBy=rating&sortOrder=asc')
        .set('Authorization', bearer(ADMIN));

      expect(response.status).toBe(200);
      const members: AdminMember[] = response.body.data.items;
      expect(members.map(member => member.email)).toEqual([
        'jane@example.com',
        'admin@example.com',
      ]);
      expect(members[0].phoneNumber).toBe('519-555-0100');
      expect(members[0]).not.toHaveProperty('ratingNumeric');
    });

    it('should give admins the day each member opened their account, sorting by it', async () => {
      await createAdmin(ADMIN);
      await MemberModel.updateOne(
        { number: 100 },
        { $set: { 'account.createdAt': '2025-03-01T12:00:00.000Z' } },
      );
      await createMember({
        number: 7,
        account: memberAccount({
          clerkUserId: 'user_early',
          createdAt: '2024-06-01T12:00:00.000Z',
        }),
      });
      await createMember({ firstName: 'Noah', email: 'noah@example.com' });

      const response = await request(app)
        .get('/v1/admin/members?sortBy=accountOpened&sortOrder=asc')
        .set('Authorization', bearer(ADMIN));

      const members: AdminMember[] = response.body.data.items;
      expect(members.map(member => member.accountOpened)).toEqual([
        null,
        '2024-06-01T12:00:00.000Z',
        '2025-03-01T12:00:00.000Z',
      ]);
    });

    it('should sort FIDE and CFC IDs as numbers, whatever their length', async () => {
      await createAdmin(ADMIN);
      await createMember({ fideId: '21008949', cfcId: '150123' });
      await createMember({ fideId: '4100018', cfcId: '99001' });

      const byFideId = await request(app)
        .get('/v1/admin/members?sortBy=fideId&sortOrder=asc')
        .set('Authorization', bearer(ADMIN));
      const byCfcId = await request(app)
        .get('/v1/admin/members?sortBy=cfcId&sortOrder=desc')
        .set('Authorization', bearer(ADMIN));

      const fideOrder: AdminMember[] = byFideId.body.data.items;
      const cfcOrder: AdminMember[] = byCfcId.body.data.items;
      expect(fideOrder.map(member => member.fideId)).toEqual(['', '4100018', '21008949']);
      expect(cfcOrder.map(member => member.cfcId)).toEqual(['150123', '99001', '']);
    });

    it('should return the widest members with their private details', async () => {
      await createAdmin(ADMIN);

      const response = await request(app)
        .get('/v1/admin/members/widest')
        .set('Authorization', bearer(ADMIN));

      expect(response.status).toBe(200);
      expect(response.body.data[0].email).toBe('admin@example.com');
    });

    it('should find a member by number with their private details', async () => {
      await createAdmin(ADMIN);

      const response = await request(app)
        .get('/v1/admin/members/number/100')
        .set('Authorization', bearer(ADMIN));

      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({ email: 'admin@example.com' });
    });

    it('should give a member found by number their external ratings, never kept on the CDN', async () => {
      vi.stubEnv('VERCEL_ENV', 'production');
      await createAdmin(ADMIN);
      await createMember({
        number: 7,
        account: memberAccount({ clerkUserId: 'user_rated' }),
        lichessUsername: 'jane_doe',
      });

      const response = await request(app)
        .get('/v1/admin/members/number/7')
        .set('Authorization', bearer(ADMIN));

      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        email: 'jane@example.com',
        externalRatings: { lichess: null },
      });
      expect(response.headers['vercel-cdn-cache-control']).toBeUndefined();
      expect(refreshExternalRatings).toHaveBeenCalledOnce();
    });

    it('should find a member by id', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();

      const found = await request(app)
        .get(`/v1/admin/members/${member._id}`)
        .set('Authorization', bearer(ADMIN));
      const unknown = await request(app)
        .get(`/v1/admin/members/${new Types.ObjectId()}`)
        .set('Authorization', bearer(ADMIN));
      const malformed = await request(app)
        .get('/v1/admin/members/not-an-id')
        .set('Authorization', bearer(ADMIN));

      expect(found.body.data).toMatchObject({ id: member._id.toString() });
      expect(unknown.status).toBe(404);
      expect(malformed.status).toBe(404);
    });

    it('should respond with a server error when finding a member by id fails', async () => {
      await createAdmin(ADMIN);
      vi.spyOn(MemberModel, 'findById').mockImplementation(() => {
        throw new Error('down');
      });

      const response = await request(app)
        .get(`/v1/admin/members/${new Types.ObjectId()}`)
        .set('Authorization', bearer(ADMIN));

      expect(response.status).toBe(500);
    });
  });

  describe('POST /v1/admin/members', () => {
    it('should save a member without an account', async () => {
      await createAdmin(ADMIN);

      const response = await request(app)
        .post('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .send(memberFields({ firstName: 'New' }));

      expect(response.status).toBe(201);
      expect(response.body.data).toMatchObject({ firstName: 'New', hasAccount: false });
      const saved = await readMember(response.body.data.id);
      expect(saved.modificationInfo.createdBy).toBe('Ada Admin');
      expect(clerkClient.users.createUser).not.toHaveBeenCalled();
    });

    it('should link the new member to the players carrying their name', async () => {
      await createAdmin(ADMIN);
      const player = await PlayerModel.create({ firstName: 'Jane', lastName: 'Doe' });

      const response = await request(app)
        .post('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .send(memberFields());

      expect(response.status).toBe(201);
      expect(await linkedMemberId(player)).toBe(response.body.data.id);
    });

    it('should reject an invalid member', async () => {
      await createAdmin(ADMIN);

      const response = await request(app)
        .post('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .send({ ...memberFields(), isActive: 'yes' });

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/^Invalid member:/);
    });

    it('should only send a welcome email from the site', async () => {
      await createAdmin(ADMIN);

      const response = await request(app)
        .post('/v1/admin/members?notify=true')
        .set('Authorization', bearer(ADMIN))
        .set('Origin', 'https://evil.example.com')
        .send(memberFields());

      expect(response.status).toBe(400);
      expect(await MemberModel.countDocuments()).toBe(1);
    });

    it('should create an account, number the member and email their login details', async () => {
      await createAdmin(ADMIN);
      await startMemberNumbers(120);
      const player = await PlayerModel.create({ firstName: 'Jane', lastName: 'Doe' });

      const response = await request(app)
        .post('/v1/admin/members?notify=true')
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields());

      expect(response.status).toBe(201);
      expect(response.body.data).toMatchObject({ number: 120, hasAccount: true });
      expect(await linkedMemberId(player)).toBe(response.body.data.id);
      const saved = await readMember(response.body.data.id);
      expect(saved.account?.clerkUserId).toBe('user_new');
      expect(saved.account?.temporaryPasswordHash).toMatch(/^[a-f\d]{64}$/);
      expect(clerkClient.users.createUser).toHaveBeenCalledWith(
        expect.objectContaining({
          emailAddress: ['jane@example.com'],
          publicMetadata: { memberId: response.body.data.id },
        }),
      );
      expect(sendEmail).toHaveBeenCalledWith(
        'jane@example.com',
        expect.objectContaining({
          text: expect.stringMatching(
            new RegExp(`${SITE}/account[\\s\\S]*${SITE}/members/12`),
          ),
        }),
      );
    });

    it('should need a valid email and year of birth to create an account', async () => {
      await createAdmin(ADMIN);

      const badEmail = await request(app)
        .post('/v1/admin/members?notify=true')
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields({ email: 'nope' }));
      const badYear = await request(app)
        .post('/v1/admin/members?notify=true')
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields({ yearOfBirth: '90' }));

      expect(badEmail.status).toBe(400);
      expect(badYear.status).toBe(400);
      expect(clerkClient.users.createUser).not.toHaveBeenCalled();
    });

    it('should explain when Clerk refuses the account', async () => {
      await createAdmin(ADMIN);
      clerkClient.users.createUser
        .mockRejectedValueOnce(clerkError('form_identifier_exists', 'Taken'))
        .mockRejectedValueOnce(clerkError('form_password_pwned', 'Password is weak'));

      const taken = await request(app)
        .post('/v1/admin/members?notify=true')
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields());
      const other = await request(app)
        .post('/v1/admin/members?notify=true')
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields());

      expect(taken.status).toBe(400);
      expect(taken.body.message).toBe(
        'That email address is taken. Please check the email and try again.',
      );
      expect(other.body.message).toBe('Password is weak.');
      expect(await MemberModel.countDocuments()).toBe(1);
    });

    it('should undo the account and the record when the welcome email fails', async () => {
      await createAdmin(ADMIN);
      await startMemberNumbers(12);
      const player = await PlayerModel.create({ firstName: 'Jane', lastName: 'Doe' });
      vi.mocked(sendEmail).mockRejectedValue(new Error('SMTP down'));

      const response = await request(app)
        .post('/v1/admin/members?notify=true')
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields());

      expect(response.status).toBe(500);
      expect(response.body.message).toBe(
        'Unable to send the welcome email, so nothing was saved. SMTP down.',
      );
      expect(clerkClient.users.deleteUser).toHaveBeenCalledWith('user_new');
      expect(await MemberModel.countDocuments()).toBe(1);
      expect(await linkedMemberId(player)).toBeNull();
    });

    it('should name what could not be undone when a number cannot be assigned', async () => {
      await createAdmin(ADMIN);
      vi.spyOn(CounterModel, 'findOneAndUpdate').mockRejectedValue(new Error('down'));
      clerkClient.users.deleteUser.mockRejectedValue(new Error('Clerk is down'));

      const response = await request(app)
        .post('/v1/admin/members?notify=true')
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields());

      expect(response.status).toBe(500);
      expect(response.body.message).toMatch(
        /^Unable to assign a member number, and the site could not remove their new Clerk account\./,
      );
      expect(await MemberModel.countDocuments()).toBe(1);
    });
  });

  describe('PUT /v1/admin/members/:id', () => {
    it('should update a member without an account', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();

      const response = await request(app)
        .put(`/v1/admin/members/${member._id}`)
        .set('Authorization', bearer(ADMIN))
        .send(memberFields({ city: 'Toronto' }));

      expect(response.status).toBe(200);
      expect((await readMember(member._id)).city).toBe('Toronto');
      expect((await readMember(member._id)).modificationInfo).toMatchObject({
        createdBy: MODIFICATION_INFO.createdBy,
        lastEditedBy: 'Ada Admin',
      });
      expect(sendEmail).not.toHaveBeenCalled();
    });

    it('should link a renamed member to the players carrying their new name', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();
      const player = await PlayerModel.create({ firstName: 'Janet', lastName: 'Doe' });

      const response = await request(app)
        .put(`/v1/admin/members/${member._id}`)
        .set('Authorization', bearer(ADMIN))
        .send(memberFields({ firstName: 'Janet' }));

      expect(response.status).toBe(200);
      expect(await linkedMemberId(player)).toBe(member._id.toString());
    });

    it('should reject an invalid member or an unknown id', async () => {
      await createAdmin(ADMIN);

      const invalid = await request(app)
        .put(`/v1/admin/members/${new Types.ObjectId()}`)
        .set('Authorization', bearer(ADMIN))
        .send({ firstName: 'Only' });
      const unknown = await request(app)
        .put(`/v1/admin/members/${new Types.ObjectId()}`)
        .set('Authorization', bearer(ADMIN))
        .send(memberFields());
      const malformed = await request(app)
        .put('/v1/admin/members/not-an-id')
        .set('Authorization', bearer(ADMIN))
        .send(memberFields());

      expect(invalid.status).toBe(400);
      expect(unknown.status).toBe(404);
      expect(malformed.status).toBe(404);
    });

    it('should not change the email of a member with an account', async () => {
      await createAdmin(ADMIN);
      const member = await createMember({ number: 5, account: memberAccount() });

      const response = await request(app)
        .put(`/v1/admin/members/${member._id}`)
        .set('Authorization', bearer(ADMIN))
        .send(memberFields({ email: 'new@example.com' }));

      expect(response.status).toBe(400);
      expect((await readMember(member._id)).email).toBe('jane@example.com');
    });

    it('should only email the member from the site', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();

      const response = await request(app)
        .put(`/v1/admin/members/${member._id}?notify=true`)
        .set('Authorization', bearer(ADMIN))
        .send(memberFields());

      expect(response.status).toBe(400);
    });

    it('should rename an account holder in Clerk and email them the changes', async () => {
      await createAdmin(ADMIN);
      const member = await createMember({ number: 5, account: memberAccount() });
      const player = await PlayerModel.create({ firstName: 'Janet', lastName: 'Doe' });

      const response = await request(app)
        .put(`/v1/admin/members/${member._id}?notify=true`)
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields({ firstName: 'Janet' }));

      expect(response.status).toBe(200);
      expect(clerkClient.users.updateUser).toHaveBeenCalledWith('user_test', {
        firstName: 'Janet',
        lastName: 'Doe',
      });
      expect((await readMember(member._id)).firstName).toBe('Janet');
      expect(await linkedMemberId(player)).toBe(member._id.toString());
      expect(sendEmail).toHaveBeenCalledWith(
        'jane@example.com',
        expect.objectContaining({ text: expect.stringContaining(`${SITE}/members/5`) }),
      );
    });

    it('should leave rating changes out of the email to a member who turned them off', async () => {
      await createAdmin(ADMIN);
      const member = await createMember({
        number: 5,
        account: memberAccount(),
        preferences: {
          showYearOfBirth: false,
          brand: 'modern',
          notifyRatingChanges: false,
          notifyScheduleChanges: true,
        },
      });

      const ratingOnly = await request(app)
        .put(`/v1/admin/members/${member._id}?notify=true`)
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields({ rating: '1550' }));
      const emailsAfterRating = vi.mocked(sendEmail).mock.calls.length;
      const withCity = await request(app)
        .put(`/v1/admin/members/${member._id}?notify=true`)
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields({ rating: '1575', city: 'Woodstock' }));

      expect(ratingOnly.status).toBe(200);
      expect(withCity.status).toBe(200);
      expect(emailsAfterRating).toBe(0);
      expect(sendEmail).toHaveBeenCalledOnce();
      const [, email] = vi.mocked(sendEmail).mock.calls[0];
      expect(email.text).toContain('Woodstock');
      expect(email.text).not.toContain('1575');
    });

    it('should save an account holder quietly without notify', async () => {
      await createAdmin(ADMIN);
      const member = await createMember({ number: 5, account: memberAccount() });

      const response = await request(app)
        .put(`/v1/admin/members/${member._id}`)
        .set('Authorization', bearer(ADMIN))
        .send(memberFields({ rating: '1550' }));

      expect(response.status).toBe(200);
      expect(clerkClient.users.updateUser).not.toHaveBeenCalled();
      expect(sendEmail).not.toHaveBeenCalled();
    });

    it("should put back the account holder's record and Clerk name when the email fails", async () => {
      await createAdmin(ADMIN);
      const member = await createMember({ number: 5, account: memberAccount() });
      const player = await PlayerModel.create({ firstName: 'Janet', lastName: 'Doe' });
      vi.mocked(sendEmail).mockRejectedValue(new Error('SMTP down'));

      const response = await request(app)
        .put(`/v1/admin/members/${member._id}?notify=true`)
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields({ firstName: 'Janet' }));

      expect(response.status).toBe(500);
      expect(response.body.message).toMatch(
        /^Unable to email the member about the changes/,
      );
      expect((await readMember(member._id)).firstName).toBe('Jane');
      expect(clerkClient.users.updateUser).toHaveBeenLastCalledWith('user_test', {
        firstName: 'Jane',
        lastName: 'Doe',
      });
      expect(await linkedMemberId(player)).toBeNull();
    });

    it('should give a member without an account one when notified', async () => {
      await createAdmin(ADMIN);
      await startMemberNumbers(120);
      const member = await createMember();

      const response = await request(app)
        .put(`/v1/admin/members/${member._id}?notify=true`)
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields({ city: 'Toronto' }));

      expect(response.status).toBe(200);
      const saved = await readMember(member._id);
      expect(saved).toMatchObject({ city: 'Toronto', number: 120 });
      expect(saved.account?.clerkUserId).toBe('user_new');
      expect(sendEmail).toHaveBeenCalledOnce();
    });

    it('should undo the new account when another was linked to the member meanwhile', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();
      clerkClient.users.createUser.mockImplementation(async () => {
        await MemberModel.updateOne(
          { _id: member._id },
          { $set: { account: memberAccount({ clerkUserId: 'user_other' }) } },
        );
        return { id: 'user_new' };
      });

      const response = await request(app)
        .put(`/v1/admin/members/${member._id}?notify=true`)
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields());

      expect(response.status).toBe(500);
      expect(response.body.message).toContain(
        'Another account was linked to this member at the same time.',
      );
      expect(clerkClient.users.deleteUser).toHaveBeenCalledWith('user_new');
    });

    it('should restore the record when a new account cannot be numbered', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();
      vi.spyOn(CounterModel, 'findOneAndUpdate').mockRejectedValue(new Error('down'));

      const response = await request(app)
        .put(`/v1/admin/members/${member._id}?notify=true`)
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send(memberFields({ city: 'Toronto' }));

      expect(response.status).toBe(500);
      const restored = await readMember(member._id);
      expect(restored.city).toBe('London');
      expect(restored.account).toBeNull();
    });

    it('should respond with a server error when the database fails', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();
      vi.spyOn(MemberModel, 'updateOne').mockRejectedValue(new Error('down'));

      const response = await request(app)
        .put(`/v1/admin/members/${member._id}`)
        .set('Authorization', bearer(ADMIN))
        .send(memberFields());

      expect(response.status).toBe(500);
    });
  });

  describe('PUT /v1/admin/members', () => {
    it('should reject a body that is not a list of valid members', async () => {
      await createAdmin(ADMIN);

      const empty = await request(app)
        .put('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .send([]);
      const badId = await request(app)
        .put('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .send([{ ...memberFields(), id: 'nope' }]);
      const badMember = await request(app)
        .put('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .send([{ id: new Types.ObjectId().toString(), rating: 1500 }]);

      expect(empty.status).toBe(400);
      expect(badId.status).toBe(400);
      expect(badMember.status).toBe(400);
    });

    it('should update every member and email account holders their new rating', async () => {
      await createAdmin(ADMIN);
      const holder = await createMember({ number: 5, account: memberAccount() });
      const other = await createMember({ firstName: 'Olga', email: '' });

      const response = await request(app)
        .put('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send([
          { ...memberFields({ rating: '1550' }), id: holder._id.toString() },
          {
            ...memberFields({ firstName: 'Olga', email: '', rating: '1300' }),
            id: other._id.toString(),
          },
        ]);

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({
        updatedIds: [holder._id.toString(), other._id.toString()],
        unnotifiedMembers: [],
      });
      expect((await readMember(other._id)).rating).toBe('1300');
      expect((await readMember(other._id)).modificationInfo).toMatchObject({
        createdBy: MODIFICATION_INFO.createdBy,
        lastEditedBy: 'Ada Admin',
      });
      expect(sendEmails).toHaveBeenCalledOnce();
      expect(sendEmails).toHaveBeenCalledWith(
        [
          {
            to: 'jane@example.com',
            content: expect.objectContaining({
              subject: 'Your London Chess rating has been updated',
            }),
          },
        ],
        'rating change',
      );
    });

    it('should link renamed members to the players carrying their new name', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();
      const player = await PlayerModel.create({ firstName: 'Janet', lastName: 'Doe' });

      const response = await request(app)
        .put('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .send([{ ...memberFields({ firstName: 'Janet' }), id: member._id.toString() }]);

      expect(response.status).toBe(200);
      expect(await linkedMemberId(player)).toBe(member._id.toString());
    });

    it('should not email account holders who turned off rating emails', async () => {
      await createAdmin(ADMIN);
      const holder = await createMember({
        number: 5,
        account: memberAccount(),
        preferences: {
          showYearOfBirth: false,
          brand: 'modern',
          notifyRatingChanges: false,
          notifyScheduleChanges: true,
        },
      });

      const response = await request(app)
        .put('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send([{ ...memberFields({ rating: '1550' }), id: holder._id.toString() }]);

      expect(response.status).toBe(200);
      expect((await readMember(holder._id)).rating).toBe('1550');
      expect(vi.mocked(sendEmails).mock.calls.flatMap(([emails]) => emails)).toEqual([]);
    });

    it('should report account holders who could not be emailed', async () => {
      await createAdmin(ADMIN);
      const holder = await createMember({ number: 5, account: memberAccount() });
      vi.mocked(sendEmails).mockResolvedValue([false]);

      const response = await request(app)
        .put('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .set('Origin', SITE)
        .send([{ ...memberFields({ rating: '1550' }), id: holder._id.toString() }]);

      expect(response.status).toBe(200);
      expect(response.body.data.unnotifiedMembers).toEqual([
        { name: 'Jane Doe', email: 'jane@example.com' },
      ]);
    });

    it('should only update account holders from the site', async () => {
      await createAdmin(ADMIN);
      const holder = await createMember({ number: 5, account: memberAccount() });

      const response = await request(app)
        .put('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .send([{ ...memberFields({ rating: '1550' }), id: holder._id.toString() }]);

      expect(response.status).toBe(400);
      expect((await readMember(holder._id)).rating).toBe('1500');
    });

    it('should save nothing when one of the members is missing', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();
      const missing = new Types.ObjectId().toString();

      const response = await request(app)
        .put('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .send([
          { ...memberFields({ rating: '1550' }), id: member._id.toString() },
          { ...memberFields(), id: missing },
        ]);

      expect(response.status).toBe(404);
      expect(response.body.message).toContain(missing);
      expect((await readMember(member._id)).rating).toBe('1500');
    });

    it('should respond with a server error when the transaction fails', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();
      vi.spyOn(MemberModel, 'updateOne').mockRejectedValue(new Error('down'));

      const response = await request(app)
        .put('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .send([{ ...memberFields(), id: member._id.toString() }]);

      expect(response.status).toBe(500);
      expect(response.body.message).toBe('Unable to update members: Error: down');
    });

    it('should respond with a server error when the database fails before saving', async () => {
      await createAdmin(ADMIN);
      vi.spyOn(MemberModel, 'startSession').mockRejectedValue(new Error('down'));

      const response = await request(app)
        .put('/v1/admin/members')
        .set('Authorization', bearer(ADMIN))
        .send([{ ...memberFields(), id: new Types.ObjectId().toString() }]);

      expect(response.status).toBe(500);
    });
  });

  describe('other names', () => {
    const otherNames = (id: Id, names: string[]) =>
      request(app)
        .put(`/v1/admin/members/${id}/other-names`)
        .set('Authorization', bearer(ADMIN))
        .send({ names });

    it('should give a member a name the archive holds, and new ones, so imports find them by it', async () => {
      await createAdmin(ADMIN);
      const katie = await createMember({ firstName: 'Katie', lastName: 'Dunford' });
      const jack = await PlayerModel.create({
        firstName: 'Jack',
        lastName: 'Dunford',
        gameCount: 3,
      });

      const response = await otherNames(katie._id.toString(), [
        'Dunford, Jack',
        'Dunford, K.',
      ]);

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual(['Dunford, Jack', 'Dunford, K.']);
      expect((await PlayerModel.findById(jack._id).lean())?.memberId).toBe(
        katie._id.toString(),
      );
      const matched = await request(app)
        .post('/v1/tournaments/player-matches')
        .set('Authorization', bearer(ADMIN))
        .send({ names: ['Dunford, K.'] });
      expect(matched.body.data[0].memberId).toBe(katie._id.toString());
    });

    it('should unlink a dropped name, and remove it when nothing was recorded under it', async () => {
      await createAdmin(ADMIN);
      const katie = await createMember({ firstName: 'Katie', lastName: 'Dunford' });
      const id = katie._id.toString();
      await PlayerModel.create({ firstName: 'Jack', lastName: 'Dunford', gameCount: 3 });
      await otherNames(id, ['Dunford, Jack', 'Dunford, K.']);

      const response = await otherNames(id, []);

      expect(response.body.data).toEqual([]);
      const players = await PlayerModel.find({ lastName: 'Dunford' }).lean();
      expect(players.map(({ firstName, memberId }) => [firstName, memberId])).toEqual([
        ['Jack', null],
      ]);
    });

    it("should refuse the member's own name and another member's name", async () => {
      await createAdmin(ADMIN);
      const katie = await createMember({ firstName: 'Katie', lastName: 'Dunford' });
      const other = await createMember({ firstName: 'Sam', lastName: 'Stone' });
      await PlayerModel.create({
        firstName: 'Sam',
        lastName: 'Stone',
        memberId: other._id.toString(),
      });

      const own = await otherNames(katie._id.toString(), ['Dunford, Katie']);
      const taken = await otherNames(katie._id.toString(), ['Stone, Sam']);

      expect(own.status).toBe(409);
      expect(taken.status).toBe(409);
      expect(taken.body.message).toBe(
        'Stone, Sam is already recorded for another member.',
      );
    });

    it('should refuse anything but a short list of names, and an unknown member', async () => {
      await createAdmin(ADMIN);
      const katie = await createMember({ firstName: 'Katie', lastName: 'Dunford' });

      const invalid = await otherNames(katie._id.toString(), ['']);
      const unknown = await otherNames(new Types.ObjectId().toString(), ['Doe, J.']);

      expect(invalid.status).toBe(400);
      expect(unknown.status).toBe(404);
    });

    it("should list a member's other names, and every member's", async () => {
      await createAdmin(ADMIN);
      const katie = await createMember({ firstName: 'Katie', lastName: 'Dunford' });
      const id = katie._id.toString();
      await PlayerModel.create({ firstName: 'Katie', lastName: 'Dunford', memberId: id });
      await otherNames(id, ['Dunford, Jack']);

      const one = await request(app)
        .get(`/v1/admin/members/${id}/other-names`)
        .set('Authorization', bearer(ADMIN));
      const all = await request(app)
        .get('/v1/admin/members/other-names')
        .set('Authorization', bearer(ADMIN));

      expect(one.body.data).toEqual(['Dunford, Jack']);
      expect(all.body.data).toEqual({ [id]: ['Dunford, Jack'] });
    });
  });

  describe('DELETE /v1/admin/members/:id', () => {
    it('should delete a member without an account', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();

      const response = await request(app)
        .delete(`/v1/admin/members/${member._id}`)
        .set('Authorization', bearer(ADMIN));

      expect(response.status).toBe(200);
      expect(await MemberModel.exists({ _id: member._id })).toBeNull();
    });

    it('should unlink the players of a deleted member', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();
      const player = await PlayerModel.create({
        firstName: 'Jane',
        lastName: 'Doe',
        memberId: member._id.toString(),
      });

      const response = await request(app)
        .delete(`/v1/admin/members/${member._id}`)
        .set('Authorization', bearer(ADMIN));

      expect(response.status).toBe(200);
      expect(await linkedMemberId(player)).toBeNull();
    });

    it('should link the players of a deleted member to the one left with their name', async () => {
      await createAdmin(ADMIN);
      const removed = await createMember();
      const kept = await createMember();
      const linked = await PlayerModel.create({
        firstName: 'Jane',
        lastName: 'Doe',
        memberId: removed._id.toString(),
      });
      const shared = await PlayerModel.create({ firstName: 'Jane', lastName: 'Doe' });

      const response = await request(app)
        .delete(`/v1/admin/members/${removed._id}`)
        .set('Authorization', bearer(ADMIN));

      expect(response.status).toBe(200);
      expect(await linkedMemberId(linked)).toBe(kept._id.toString());
      expect(await linkedMemberId(shared)).toBe(kept._id.toString());
    });

    it('should keep a member with an account', async () => {
      await createAdmin(ADMIN);
      const member = await createMember({ number: 5, account: memberAccount() });

      const response = await request(app)
        .delete(`/v1/admin/members/${member._id}`)
        .set('Authorization', bearer(ADMIN));

      expect(response.status).toBe(409);
      expect(await MemberModel.exists({ _id: member._id })).not.toBeNull();
    });

    it('should respond with not found for an unknown or malformed id', async () => {
      await createAdmin(ADMIN);

      const unknown = await request(app)
        .delete(`/v1/admin/members/${new Types.ObjectId()}`)
        .set('Authorization', bearer(ADMIN));
      const malformed = await request(app)
        .delete('/v1/admin/members/not-an-id')
        .set('Authorization', bearer(ADMIN));

      expect(unknown.status).toBe(404);
      expect(malformed.status).toBe(404);
    });

    it('should respond with a server error when the database fails', async () => {
      await createAdmin(ADMIN);
      const member = await createMember();
      vi.spyOn(MemberModel, 'deleteOne').mockRejectedValue(new Error('down'));

      const response = await request(app)
        .delete(`/v1/admin/members/${member._id}`)
        .set('Authorization', bearer(ADMIN));

      expect(response.status).toBe(500);
    });
  });
});
