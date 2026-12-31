import { waitUntil } from '@vercel/functions';
import { Request, Response } from 'express';
import { PipelineStage, Types } from 'mongoose';

import { limitCdnCache } from '../middlewares/cdn-cache.middleware';
import { ApiPaginatedResponse, ApiResponse } from '../models/api-response.model';
import { Id } from '../models/core.model';
import {
  EditableMemberFields,
  Member,
  MemberAccount,
  MemberModel,
  MemberRecord,
  UnnotifiedMember,
  editableMemberTypes,
  memberSortingConfig,
  newMemberAccount,
  profileMemberFilter,
} from '../models/member.model';
import { ModificationInfo } from '../models/modification-info.model';
import { clerkClient } from '../services/clerk.service';
import { sendEmail, sendEmails } from '../services/email.service';
import {
  externalRatingsFreshFor,
  externalRatingsOf,
  hasUnlookedHandles,
  refreshExternalRatings,
} from '../services/external-ratings.service';
import { findEditor, isLinkedMember } from '../services/member-accounts.service';
import { assignMemberNumber } from '../services/member-numbers.service';
import {
  MAX_OTHER_NAMES,
  otherNamesOf,
  setOtherNames,
} from '../services/other-names.service';
import {
  YearAgoRatings,
  findMembersByRatingChange,
  findYearAgoRatings,
  ratingChangeOf,
} from '../services/rating-changes.service';
import {
  linkPlayersToMembers,
  releasePlayers,
  unlinkPlayers,
} from '../services/tournament-players.service';
import { widestMemberIds } from '../services/widest.service';
import { clerkErrorCode, clerkErrorMessage } from '../util/clerk-error.util';
import { buildMemberChangesEmail, buildWelcomeEmail } from '../util/emails.util';
import { hashSecret } from '../util/hash-secret.util';
import { isCollectionId } from '../util/is-collection-id.util';
import {
  MemberChange,
  NON_RATING_FIELDS,
  RATING_FIELDS,
  describeMemberChanges,
} from '../util/member-changes.util';
import { EMAIL_PATTERN, validateDetailField } from '../util/member-details.util';
import {
  AdminMember,
  AdminProfile,
  LinkedMemberRecord,
  Listed,
  MEMBER_PROFILE_PROJECTION,
  MemberProfile,
  PUBLIC_MEMBER_PROJECTION,
  PUBLIC_PROFILE_PROJECTION,
  PublicMember,
  PublicProfile,
  toAdminMember,
  toMemberProfiles,
  toPublicMember,
  toPublicProfile,
} from '../util/member-responses.util';
import { creditEditor } from '../util/modification-info.util';
import { buildPaginationQuery, parsePaginationParams } from '../util/pagination.util';
import { parseRecordNumber } from '../util/parse-record-number.util';
import { isUnratedExpression } from '../util/rating.util';
import { EMAILS_FROM_SITE_ONLY, profileUrlFor, siteUrlFor } from '../util/site-url.util';
import { generateTemporaryPassword } from '../util/temporary-password.util';
import { unnotifiedMembers } from '../util/unnotified-members.util';
import { validateObjectByTypes } from '../util/validate-object-by-types.util';

type Scope = 'public' | 'admin';

type UndoStep = [description: string, undo: () => Promise<unknown>];

interface NewAccountSave {
  res: Response<ApiResponse<AdminMember>>;
  member: EditableMemberFields;
  memberId: Types.ObjectId;
  siteUrl: string;
  status: 200 | 201;
  save: (account: MemberAccount) => Promise<unknown>;
  undoSave: UndoStep;
}

interface RatingNotice {
  record: MemberRecord;
  changes: MemberChange[];
}

interface RatingsUpdateResult {
  updatedIds: Id[];
  unnotifiedMembers: UnnotifiedMember[];
}

function toListedMember(scope: Scope, yearAgoRatings: YearAgoRatings) {
  const toMember = scope === 'public' ? toPublicMember : toAdminMember;
  return (record: MemberRecord): Listed<PublicMember | AdminMember> => ({
    ...toMember(record),
    ratingChange: ratingChangeOf(record, yearAgoRatings),
  });
}

export function getMembers(scope: Scope) {
  return async (
    req: Request,
    res: Response<ApiPaginatedResponse<Listed<PublicMember | AdminMember>>>,
  ): Promise<void> => {
    try {
      const query = buildPaginationQuery<Member>(
        parsePaginationParams(req),
        memberSortingConfig,
      );

      // Check if we're sorting by rating or peakRating - use aggregation for proper numeric sorting
      const sortField = Object.keys(query.sort)[0];
      const isRatingSort = ['rating', 'peakRating'].includes(sortField);
      // IDs vary in length, so they only order correctly compared as numbers
      const isIdSort = ['fideId', 'cfcId'].includes(sortField);

      const yearAgoRatings = await findYearAgoRatings();

      let records: MemberRecord[];
      let filteredCount: number;

      if (sortField === 'ratingChange') {
        [records, filteredCount] = await Promise.all([
          findMembersByRatingChange(
            query,
            scope === 'public' ? PUBLIC_MEMBER_PROJECTION : null,
            yearAgoRatings,
          ),
          MemberModel.countDocuments(query.filter),
        ]);
      } else if (isRatingSort) {
        const { [sortField]: sortOrder, ...tiebreakers } = query.sort;
        const numericField = `${sortField}Numeric`;
        const pipeline: PipelineStage[] = [
          { $match: query.filter },
          {
            $addFields: {
              [numericField]: {
                $let: {
                  vars: {
                    parts: { $split: [`$${sortField}`, '/'] },
                  },
                  in: {
                    $cond: {
                      // An unrated member sorts below every rated one
                      if: isUnratedExpression(`$${sortField}`),
                      then: 0,
                      else: {
                        $add: [
                          // Base rating as a number
                          { $toDouble: { $arrayElemAt: ['$$parts', 0] } },
                          // Add offset based on whether it's provisional and game count
                          {
                            $cond: {
                              if: { $eq: [{ $size: '$$parts' }, 1] },
                              // Non-provisional: add 0.1 to make it higher than any provisional
                              // e.g. "1800" -> 1800 + 0.1 = 1800.1
                              then: 0.1,
                              // Provisional: add gameCount/1000 (max 999 games = +0.999)
                              // e.g. "1800/12" -> 1800 + 0.012 = 1800.012
                              else: {
                                $divide: [
                                  { $toDouble: { $arrayElemAt: ['$$parts', 1] } },
                                  1000,
                                ],
                              },
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
          },
          { $sort: { [numericField]: sortOrder, ...tiebreakers } },
          {
            $project:
              scope === 'public' ? PUBLIC_MEMBER_PROJECTION : { [numericField]: 0 },
          },
          { $skip: query.skip },
        ];

        if (query.limit !== undefined) {
          pipeline.push({ $limit: query.limit });
        }

        [records, filteredCount] = await Promise.all([
          MemberModel.aggregate<MemberRecord>(pipeline),
          MemberModel.countDocuments(query.filter),
        ]);
      } else {
        const projection = scope === 'public' ? PUBLIC_MEMBER_PROJECTION : null;
        const find = MemberModel.find(query.filter, projection)
          .sort(query.sort)
          .skip(query.skip);
        if (isIdSort) {
          find.collation({ locale: 'en', numericOrdering: true });
        }

        [records, filteredCount] = await Promise.all([
          (query.limit !== undefined ? find.limit(query.limit) : find).lean<
            MemberRecord[]
          >(),
          MemberModel.countDocuments(query.filter),
        ]);
      }

      const totalCount = await MemberModel.countDocuments({});

      res.status(200).json({
        data: {
          items: records.map(toListedMember(scope, yearAgoRatings)),
          filteredCount,
          totalCount,
        },
      });
    } catch (error) {
      res.status(500).json({ message: `Unknown error: ${error}` });
    }
  };
}

// The members holding the widest text of each column the scope shows, for sizing the table
// before a page loads
export function getWidestMembers(scope: Scope) {
  return async (
    _req: Request,
    res: Response<ApiResponse<Listed<PublicMember | AdminMember>[]>>,
  ): Promise<void> => {
    try {
      const yearAgoRatings = await findYearAgoRatings();
      const records = await MemberModel.find(
        { _id: { $in: await widestMemberIds(scope, yearAgoRatings) } },
        scope === 'public' ? PUBLIC_MEMBER_PROJECTION : null,
      ).lean<MemberRecord[]>();
      res.status(200).json({ data: records.map(toListedMember(scope, yearAgoRatings)) });
    } catch (error) {
      res.status(500).json({ message: `Unknown error: ${error}` });
    }
  };
}

export function getMemberByNumber(scope: Scope) {
  return async (
    req: Request<{ number: string }>,
    res: Response<ApiResponse<PublicProfile | AdminProfile>>,
  ): Promise<void> => {
    try {
      const { number } = req.params;
      const memberNumber = parseRecordNumber(number);
      const record =
        memberNumber === null
          ? null
          : await MemberModel.findOne(
              profileMemberFilter(memberNumber),
              scope === 'public' ? PUBLIC_PROFILE_PROJECTION : null,
            ).lean<MemberRecord>();

      if (!record) {
        res.status(404).json({ message: `Unable to find member [${number}]` });
        return;
      }

      // A handle never looked up is looked up before answering, while aged ratings are
      // shown as they are looked up again for the next visitor
      const unlooked = hasUnlookedHandles(record);
      const current = unlooked ? await refreshExternalRatings(record) : record;
      const freshFor = externalRatingsFreshFor(current);
      if (!unlooked && freshFor === 0) {
        waitUntil(refreshExternalRatings(record));
      }
      const externalRatings = externalRatingsOf(current);

      if (scope === 'public') {
        limitCdnCache(res, freshFor / 1000);
      }
      res.status(200).json({
        data:
          scope === 'public'
            ? toPublicProfile(record, externalRatings)
            : { ...toAdminMember(record), externalRatings },
      });
    } catch (error) {
      res.status(500).json({ message: `Unknown error: ${error}` });
    }
  };
}

export async function getMemberProfiles(
  _req: Request,
  res: Response<ApiResponse<MemberProfile[]>>,
): Promise<void> {
  try {
    const records = await MemberModel.find(
      { 'account.clerkUserId': { $ne: null }, number: { $exists: true } },
      MEMBER_PROFILE_PROJECTION,
    ).lean<MemberRecord[]>();

    res.status(200).json({ data: toMemberProfiles(records) });
  } catch (error) {
    res.status(500).json({ message: `Unknown error: ${error}` });
  }
}

// The names every member was recorded under besides their own, by member id
export async function getAllOtherNames(
  _req: Request,
  res: Response<ApiResponse<Record<Id, string[]>>>,
): Promise<void> {
  try {
    const members = await MemberModel.find({}, { _id: 1 }).lean<
      Pick<MemberRecord, '_id'>[]
    >();
    const names = await otherNamesOf(members.map(({ _id }) => _id.toString()));
    res.status(200).json({
      data: Object.fromEntries([...names].filter(([, otherNames]) => otherNames.length)),
    });
  } catch (error) {
    res.status(500).json({ message: `Unknown error: ${error}` });
  }
}

export async function getOtherNames(
  req: Request<{ id: Id }>,
  res: Response<ApiResponse<string[]>>,
): Promise<void> {
  try {
    const { id } = req.params;
    const exists = isCollectionId(id) && (await MemberModel.exists({ _id: id }));
    if (!exists) {
      res.status(404).json({ message: `Unable to find member [${id}]` });
      return;
    }

    res.status(200).json({ data: (await otherNamesOf([id])).get(id) ?? [] });
  } catch (error) {
    res.status(500).json({ message: `Unknown error: ${error}` });
  }
}

export async function updateOtherNames(
  req: Request<{ id: Id }>,
  res: Response<ApiResponse<string[]>>,
): Promise<void> {
  try {
    const { id } = req.params;
    const names: unknown = req.body?.names;
    if (
      !Array.isArray(names) ||
      names.length > MAX_OTHER_NAMES ||
      names.some(
        name => typeof name !== 'string' || !name.trim() || name.trim().length > 100,
      )
    ) {
      res.status(400).json({
        message: `Other names must be a list of at most ${MAX_OTHER_NAMES} names.`,
      });
      return;
    }

    const member = isCollectionId(id)
      ? await MemberModel.findById(id, { firstName: 1, lastName: 1 }).lean<
          Pick<MemberRecord, '_id' | 'firstName' | 'lastName'>
        >()
      : null;
    if (!member) {
      res.status(404).json({ message: `Unable to find member [${id}]` });
      return;
    }

    const result = await setOtherNames(member, names as string[]);
    if ('problem' in result) {
      res.status(409).json({ message: result.problem });
      return;
    }
    res.status(200).json({ data: result.otherNames });
  } catch (error) {
    res.status(500).json({ message: `Unknown error: ${error}` });
  }
}

export async function getMemberById(
  req: Request<{ id: Id }>,
  res: Response<ApiResponse<AdminMember>>,
): Promise<void> {
  try {
    const { id } = req.params;
    const record = isCollectionId(id)
      ? await MemberModel.findById(id).lean<MemberRecord>()
      : null;

    if (!record) {
      res.status(404).json({ message: `Unable to find member [${id}]` });
      return;
    }

    res.status(200).json({ data: toAdminMember(record) });
  } catch (error) {
    res.status(500).json({ message: `Unknown error: ${error}` });
  }
}

// With ?notify=true, the new member also gets an account and a welcome email
export async function addMember(
  req: Request,
  res: Response<ApiResponse<AdminMember>>,
): Promise<void> {
  try {
    const validationProblem = validateEditableMember(req.body);
    if (validationProblem) {
      res.status(400).json({ message: validationProblem });
      return;
    }

    const member = prepareMemberForDB(
      req.body as EditableMemberFields,
      creditEditor(await findEditor(req.user.id), null),
    );

    if (req.query['notify'] !== 'true') {
      const created = await MemberModel.create(member);
      await linkPlayersToMembers([created._id.toString()]);
      res.status(201).json({ data: toAdminMember(await readMember(created._id)) });
      return;
    }

    const siteUrl = siteUrlFor(req);
    if (!siteUrl) {
      res.status(400).json({ message: EMAILS_FROM_SITE_ONLY });
      return;
    }

    const memberId = new Types.ObjectId();
    await saveWithNewAccount({
      res,
      member,
      memberId,
      siteUrl,
      status: 201,
      save: account => MemberModel.create({ ...member, _id: memberId, account }),
      undoSave: [
        'remove the new member record',
        () => MemberModel.deleteOne({ _id: memberId }),
      ],
    });
  } catch (error) {
    res.status(500).json({ message: `Unknown error: ${error}` });
  }
}

// With ?notify=true, a member without an account gets one and a welcome email, and a
// member with an account is emailed the changes
export async function updateMember(
  req: Request<{ id: Id }>,
  res: Response<ApiResponse<AdminMember>>,
): Promise<void> {
  try {
    const { id } = req.params;

    const validationProblem = validateEditableMember(req.body);
    if (validationProblem) {
      res.status(400).json({ message: validationProblem });
      return;
    }

    const existing = isCollectionId(id)
      ? await MemberModel.findById(id).lean<MemberRecord>()
      : null;
    if (!existing) {
      res.status(404).json({
        message: `Unable to update member [${id}] because it could not be found.`,
      });
      return;
    }

    const member = prepareMemberForDB(
      req.body as EditableMemberFields,
      creditEditor(await findEditor(req.user.id), existing.modificationInfo),
    );
    if (existing.account && member.email !== existing.email) {
      res.status(400).json({
        message: "This member's email address is managed by their account.",
      });
      return;
    }

    const notify = req.query['notify'] === 'true';
    const siteUrl = notify ? siteUrlFor(req) : null;
    if (notify && !siteUrl) {
      res.status(400).json({ message: EMAILS_FROM_SITE_ONLY });
      return;
    }

    if (isLinkedMember(existing)) {
      await saveForAccountHolder(res, existing, member, siteUrl);
    } else if (siteUrl) {
      await saveWithNewAccount({
        res,
        member,
        memberId: existing._id,
        siteUrl,
        status: 200,
        save: async account => {
          // The user.created webhook may have linked this member to the new account first
          const result = await MemberModel.updateOne(
            {
              _id: existing._id,
              $or: [{ account: null }, { 'account.clerkUserId': account.clerkUserId }],
            },
            { $set: { ...member, account } },
          );
          if (result.matchedCount === 0) {
            throw new Error(
              'Another account was linked to this member at the same time.',
            );
          }
        },
        undoSave: [
          'restore the member record',
          () => MemberModel.replaceOne({ _id: existing._id }, existing),
        ],
      });
    } else {
      await MemberModel.updateOne({ _id: existing._id }, { $set: member });
      await linkPlayersToMembers([existing._id.toString()]);
      res.status(200).json({ data: toAdminMember(await readMember(existing._id)) });
    }
  } catch (error) {
    res.status(500).json({ message: `Unknown error: ${error}` });
  }
}

// Members with an account are emailed their new rating
export async function updateMembers(
  req: Request,
  res: Response<ApiResponse<RatingsUpdateResult>>,
): Promise<void> {
  try {
    const members = req.body as Array<EditableMemberFields & { id: Id }>;
    if (!Array.isArray(members) || members.length === 0) {
      res.status(400).json({ message: 'Invalid request body: expected non-empty array' });
      return;
    }

    for (const { id, ...member } of members) {
      if (!isCollectionId(id)) {
        res.status(400).json({ message: `Invalid member id [${id}]` });
        return;
      }
      const validationProblem = validateEditableMember(member);
      if (validationProblem) {
        res.status(400).json({ message: validationProblem });
        return;
      }
    }

    const updates = new Map(members.map(member => [member.id, member]));
    // A record saved before the preference existed has no value for it, which is a yes
    const accountHolders = await MemberModel.find({
      _id: { $in: [...updates.keys()] },
      'account.clerkUserId': { $ne: null },
      'preferences.notifyRatingChanges': { $ne: false },
      email: { $nin: ['', null] },
    }).lean<MemberRecord[]>();
    const notices: RatingNotice[] = accountHolders.flatMap(record => {
      const update = updates.get(record._id.toString());
      const changes = update ? describeMemberChanges(record, update, RATING_FIELDS) : [];
      return changes.length ? [{ record, changes }] : [];
    });

    const siteUrl = siteUrlFor(req);
    if (notices.length && !siteUrl) {
      res.status(400).json({ message: EMAILS_FROM_SITE_ONLY });
      return;
    }

    const editor = await findEditor(req.user.id);
    const stored = new Map(
      (
        await MemberModel.find(
          { _id: { $in: [...updates.keys()] } },
          { modificationInfo: 1 },
        ).lean<Pick<MemberRecord, '_id' | 'modificationInfo'>[]>()
      ).map(record => [record._id.toString(), record.modificationInfo]),
    );
    const session = await MemberModel.startSession();
    const updatedIds: Id[] = [];
    try {
      await session.withTransaction(async () => {
        for (const { id, ...member } of members) {
          const original = stored.get(id);
          const result = original
            ? await MemberModel.updateOne(
                { _id: id },
                { $set: prepareMemberForDB(member, creditEditor(editor, original)) },
                { session },
              )
            : null;

          if (!result?.matchedCount) {
            throw new Error(`NOT_FOUND:${id}`);
          }
          updatedIds.push(id);
        }
        await linkPlayersToMembers(
          members.map(({ id }) => id),
          session,
        );
      });
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('NOT_FOUND:')) {
        const id = error.message.split(':')[1];
        res.status(404).json({
          message: `Unable to update members because member [${id}] could not be found.`,
        });
        return;
      }
      res.status(500).json({
        message: `Unable to update members: ${error}`,
      });
      return;
    } finally {
      await session.endSession();
    }

    const unnotified = siteUrl ? await notifyRatingChanges(notices, siteUrl) : [];
    res.status(200).json({ data: { updatedIds, unnotifiedMembers: unnotified } });
  } catch (error) {
    res.status(500).json({ message: `Unknown error: ${error}` });
  }
}

export async function deleteMember(
  req: Request<{ id: Id }>,
  res: Response<ApiResponse<Id>>,
): Promise<void> {
  try {
    const { id } = req.params;

    const existing = isCollectionId(id)
      ? await MemberModel.findById(id, {
          account: 1,
          firstName: 1,
          lastName: 1,
        }).lean<MemberRecord>()
      : null;
    if (!existing) {
      res.status(404).json({
        message: `Unable to delete member [${id}] because it could not be found.`,
      });
      return;
    }
    if (existing.account) {
      res.status(409).json({
        message: 'This member has an account, so their record cannot be deleted.',
      });
      return;
    }

    const session = await MemberModel.startSession();
    try {
      await session.withTransaction(async () => {
        await MemberModel.deleteOne({ _id: id }, { session });
        await releasePlayers(existing, session);
      });
    } finally {
      await session.endSession();
    }

    res.status(200).json({ data: id });
  } catch (error) {
    res.status(500).json({ message: `Unknown error: ${error}` });
  }
}

function validateEditableMember(body: unknown): string | null {
  const memberValidationResult = validateObjectByTypes(body, editableMemberTypes);
  return memberValidationResult === 'valid'
    ? null
    : `Invalid member: ${memberValidationResult.message}`;
}

// Remove id property and order remaining properties alphabetically
function prepareMemberForDB(
  member: EditableMemberFields,
  modificationInfo: ModificationInfo,
): EditableMemberFields {
  return {
    cfcId: member.cfcId,
    chessComUsername: member.chessComUsername,
    city: member.city,
    dateJoined: member.dateJoined,
    email: member.email,
    fideId: member.fideId,
    firstName: member.firstName,
    isActive: member.isActive,
    lastName: member.lastName,
    lichessUsername: member.lichessUsername,
    modificationInfo,
    peakRating: member.peakRating,
    phoneNumber: member.phoneNumber,
    rating: member.rating,
    yearOfBirth: member.yearOfBirth,
  };
}

// Creates the member's Clerk account, saves their record with it and emails them their
// login details. A failure at any step undoes the rest, so Clerk and the database
// never disagree about who has an account
async function saveWithNewAccount({
  res,
  member,
  memberId,
  siteUrl,
  status,
  save,
  undoSave,
}: NewAccountSave): Promise<void> {
  const accountProblem = accountDetailsProblem(member);
  if (accountProblem) {
    res.status(400).json({ message: accountProblem });
    return;
  }

  const temporaryPassword = generateTemporaryPassword();
  let clerkUserId: string;
  try {
    const clerkUser = await clerkClient.users.createUser({
      emailAddress: [member.email],
      firstName: member.firstName,
      lastName: member.lastName,
      password: temporaryPassword,
      publicMetadata: { memberId: memberId.toString() },
    });
    clerkUserId = clerkUser.id;
  } catch (error) {
    res.status(400).json({
      message:
        clerkErrorCode(error) === 'form_identifier_exists'
          ? 'That email address is taken. Please check the email and try again.'
          : clerkErrorMessage(error, "Unable to create the member's account."),
    });
    return;
  }

  const undoSteps: UndoStep[] = [
    ['remove their new Clerk account', () => clerkClient.users.deleteUser(clerkUserId)],
  ];
  let failedStep = 'save the member';
  try {
    await save(
      newMemberAccount(clerkUserId, {
        temporaryPasswordHash: hashSecret(temporaryPassword),
      }),
    );
    undoSteps.push(undoSave);

    failedStep = 'link the member to their games and results';
    const linkedPlayerIds = await linkPlayersToMembers([memberId.toString()]);
    undoSteps.push([
      'unlink the member from their games and results',
      () => unlinkPlayers(linkedPlayerIds),
    ]);

    failedStep = 'assign a member number';
    await assignMemberNumber(memberId.toString());
    const record = await readMember(memberId);

    failedStep = 'send the welcome email';
    const email = buildWelcomeEmail(
      record,
      temporaryPassword,
      `${siteUrl}/account`,
      profileUrlFor(siteUrl, record),
    );
    await sendEmail(record.email, email);

    res.status(status).json({ data: toAdminMember(record) });
  } catch (error) {
    await failSave(res, failedStep, error, undoSteps);
  }
}

// Keeps the member's name in Clerk in step with their record, and emails them the
// changes when a site URL is given. A failure puts both back as they were
async function saveForAccountHolder(
  res: Response<ApiResponse<AdminMember>>,
  existing: LinkedMemberRecord,
  member: EditableMemberFields,
  siteUrl: string | null,
): Promise<void> {
  const { clerkUserId } = existing.account;
  const isNameChanged =
    member.firstName !== existing.firstName || member.lastName !== existing.lastName;

  const undoSteps: UndoStep[] = [];
  let failedStep = "update the member's name in Clerk";
  try {
    if (isNameChanged) {
      await clerkClient.users.updateUser(clerkUserId, {
        firstName: member.firstName,
        lastName: member.lastName,
      });
      undoSteps.push([
        "restore the member's name in Clerk",
        () =>
          clerkClient.users.updateUser(clerkUserId, {
            firstName: existing.firstName,
            lastName: existing.lastName,
          }),
      ]);
    }

    failedStep = 'save the member';
    await MemberModel.updateOne({ _id: existing._id }, { $set: member });
    undoSteps.push([
      'restore the member record',
      () => MemberModel.replaceOne({ _id: existing._id }, existing),
    ]);
    const record = await readMember(existing._id);

    failedStep = 'link the member to their games and results';
    const linkedPlayerIds = await linkPlayersToMembers([existing._id.toString()]);
    undoSteps.push([
      'unlink the member from their games and results',
      () => unlinkPlayers(linkedPlayerIds),
    ]);

    const changes = describeMemberChanges(
      existing,
      member,
      existing.preferences?.notifyRatingChanges === false ? NON_RATING_FIELDS : undefined,
    );
    if (siteUrl && changes.length) {
      failedStep = 'email the member about the changes';
      const email = buildMemberChangesEmail(
        record,
        changes,
        profileUrlFor(siteUrl, record),
        `${siteUrl}/account/preferences`,
      );
      await sendEmail(record.email, email);
    }

    res.status(200).json({ data: toAdminMember(record) });
  } catch (error) {
    await failSave(res, failedStep, error, undoSteps);
  }
}

async function notifyRatingChanges(
  notices: RatingNotice[],
  siteUrl: string,
): Promise<UnnotifiedMember[]> {
  const sent = await sendEmails(
    notices.map(({ record, changes }) => ({
      to: record.email,
      content: buildMemberChangesEmail(
        record,
        changes,
        profileUrlFor(siteUrl, record),
        `${siteUrl}/account/preferences`,
      ),
    })),
    'rating change',
  );

  return unnotifiedMembers(
    notices.map(({ record }) => record),
    sent,
  );
}

async function failSave(
  res: Response<ApiResponse<AdminMember>>,
  failedStep: string,
  error: unknown,
  undoSteps: UndoStep[],
): Promise<void> {
  // One at a time and in order, so a new Clerk account is gone before the member record
  // is restored and a late webhook for it finds no account to link
  const leftovers: string[] = [];
  for (const [description, undo] of undoSteps) {
    try {
      await undo();
    } catch {
      leftovers.push(description);
    }
  }
  const reason = clerkErrorMessage(
    error,
    error instanceof Error ? error.message : String(error),
  );

  res.status(500).json({
    message: leftovers.length
      ? `Unable to ${failedStep}, and the site could not ${leftovers.join(' or ')}. Please fix this before trying again. ${reason}`
      : `Unable to ${failedStep}, so nothing was saved. ${reason}`,
  });
}

function accountDetailsProblem(member: EditableMemberFields): string | null {
  if (!EMAIL_PATTERN.test(member.email)) {
    return 'A valid email address is needed to create an account.';
  }
  return validateDetailField('yearOfBirth', member.yearOfBirth);
}

async function readMember(id: Types.ObjectId): Promise<MemberRecord> {
  const record = await MemberModel.findById(id).lean<MemberRecord>();
  if (!record) {
    throw new Error('The saved member could not be read back.');
  }
  return record;
}
