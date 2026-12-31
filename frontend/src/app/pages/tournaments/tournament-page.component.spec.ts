import { ButtonComponent, DataTableColumn, DialogRef, DialogService } from '@eagami/ui';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { BehaviorSubject } from 'rxjs';

import { DebugElement } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  ActivatedRoute,
  ParamMap,
  RouterLink,
  convertToParamMap,
  provideRouter,
} from '@angular/router';

import { BasicDialogComponent } from '@app/components/basic-dialog/basic-dialog.component';
import {
  MOCK_TOURNAMENTS,
  MOCK_TOURNAMENT_SUMMARIES,
  MOCK_UPCOMING_SUMMARY,
  MOCK_UPCOMING_TOURNAMENT,
} from '@app/mocks/tournaments.mock';
import { BasicDialogResult, Tournament, TournamentSummary, User } from '@app/models';
import {
  AdminActionsService,
  AuthDrawerService,
  DeletionService,
  MetaAndTitleService,
  StoreRequestService,
} from '@app/services';
import { initialState as appInitialState } from '@app/store/app';
import { AuthSelectors } from '@app/store/auth';
import { TournamentsActions, initialState } from '@app/store/tournaments';
import { tournamentsAdapter } from '@app/store/tournaments/tournaments.reducer';
import {
  closedDialogRef,
  lastOpenedDialog,
  query,
  queryAll,
  queryTextContent,
} from '@app/utils';

import { CrosstableRow, TournamentPageComponent } from './tournament-page.component';

describe('TournamentPageComponent', () => {
  let fixture: ComponentFixture<TournamentPageComponent>;
  let store: MockStore;

  let dispatchSpy: MockInstance;
  let paramMap: BehaviorSubject<ParamMap>;

  const stateWith = (
    tournaments: Tournament[],
    failed = false,
    summaries: TournamentSummary[] = [],
  ) => ({
    appState: appInitialState,
    authState: { user: null },
    tournamentsState: tournamentsAdapter.setAll(tournaments, {
      ...initialState,
      summaries,
      failedLoads: failed ? ['tournament' as const] : [],
    }),
  });

  const bodyRows = (table: DebugElement) =>
    queryAll(table, '.ea-data-table__body .ea-data-table__row');

  const textOf = (element: DebugElement): string =>
    element.nativeElement.textContent.replace(/\s+/g, ' ').trim();

  const tableRows = (table: DebugElement) =>
    queryAll(table, '.ea-data-table__body .ea-data-table__row').map(row =>
      queryAll(row, '.ea-data-table__cell').map(textOf),
    );

  const headers = (table: DebugElement) =>
    queryAll(table, '.ea-data-table__cell--header').map(textOf);

  const links = () =>
    queryAll(fixture.debugElement, 'lcc-link-list a').map(link => ({
      text: textOf(link),
      path: link.injector.get(RouterLink).urlTree?.toString(),
    }));

  const open = (tournamentNumber: number) => {
    paramMap.next(convertToParamMap({ number: String(tournamentNumber) }));
    fixture.detectChanges();
  };

  beforeEach(async () => {
    paramMap = new BehaviorSubject(convertToParamMap({ number: '90' }));

    await TestBed.configureTestingModule({
      imports: [TournamentPageComponent],
      providers: [
        provideMockStore({ initialState: stateWith(MOCK_TOURNAMENTS) }),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: paramMap.asObservable() } },
        {
          provide: MetaAndTitleService,
          useValue: { updateTitle: vi.fn(), updateDescription: vi.fn() },
        },
        { provide: AuthDrawerService, useValue: { openLogin: vi.fn() } },
        { provide: DialogService, useValue: { open: vi.fn(() => closedDialogRef()) } },
        {
          provide: StoreRequestService,
          useValue: { dispatch: vi.fn().mockResolvedValue(null) },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TournamentPageComponent);
    store = TestBed.inject(MockStore);
    store.setState(stateWith([...MOCK_TOURNAMENTS, MOCK_UPCOMING_TOURNAMENT]));

    dispatchSpy = vi.spyOn(store, 'dispatch');
  });

  afterEach(() => store.resetSelectors());

  describe('a Swiss tournament with its rounds', () => {
    beforeEach(() => open(90));

    it('should leave fetching a tournament to the guard on its route', () => {
      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('should head the page and title it with the tournament', () => {
      expect(queryTextContent(fixture.debugElement, '.page-heading')).toBe('Fall Active');
      expect(TestBed.inject(MetaAndTitleService).updateTitle).toHaveBeenCalledWith(
        'Fall Active, October 19, 2023',
      );
    });

    it('should list the details in a line under the heading', () => {
      expect(queryAll(fixture.debugElement, '.details__item').map(textOf)).toEqual([
        'October 19, 2023',
        'Swiss (rated)',
        'G25',
        '3 players',
      ]);
      expect(query(fixture.debugElement, '.details__item--subtitle')).toBeFalsy();
    });

    it('should lay out the crosstable round by round', () => {
      const table = query(fixture.debugElement, '.crosstable');

      expect(headers(table)).toEqual([
        '#',
        'Player',
        'Rating',
        'Rd 1',
        'Rd 2',
        'Rd 3',
        'Total',
      ]);
      expect(tableRows(table)).toEqual([
        ['1', 'Doe, John', '1850', 'W2', 'H', 'W3', '2½'],
        ['2', 'Smith, Jane', '1640/6', 'L1', 'W3', 'U', '1'],
        ['3', 'Bloggs, Joe', 'Unrated', 'B', 'L2', 'L1', '0'],
      ]);
    });

    it('should sort by every column but the rounds', () => {
      const table = query(fixture.debugElement, '.crosstable');
      const columns: DataTableColumn<CrosstableRow>[] = table.componentInstance.columns();

      expect(columns.map(({ key, sortable }) => [key, !!sortable])).toEqual([
        ['rank', true],
        ['player', true],
        ['rating', true],
        ['round-1', false],
        ['round-2', false],
        ['round-3', false],
        ['score', true],
      ]);
    });

    it('should reorder the crosstable by surname when the name header is clicked', () => {
      const table = query(fixture.debugElement, '.crosstable');

      queryAll(table, '.ea-data-table__sort-button')[1].nativeElement.click();
      fixture.detectChanges();

      expect(tableRows(table).map(([, name]) => name)).toEqual([
        'Bloggs, Joe',
        'Doe, John',
        'Smith, Jane',
      ]);
    });

    it('should size each crosstable by its own rows', () => {
      expect(
        queryAll(fixture.debugElement, '.crosstable .ea-data-table__sizing'),
      ).toHaveLength(0);
    });

    it('should describe each round in its tooltip', () => {
      const [first] = queryAll(
        fixture.debugElement,
        '.ea-data-table__body .crosstable__round',
      );

      expect(first.attributes['aria-label']).toMatch(
        /^W\d+: Won with white against Jane Smith\.$/,
      );
    });

    it('should link a round to its game when the archive has it', () => {
      const gameLinks = queryAll(fixture.debugElement, 'a.crosstable__round');

      expect(gameLinks).toHaveLength(2);
      expect(gameLinks[0].injector.get(RouterLink).urlTree?.toString()).toBe(
        '/game-archives/64b7f0c2a1d3e4f5a6b7c8d2',
      );
    });

    it('should offer the article on the site and the way back', () => {
      expect(links()).toEqual([
        { text: 'See article', path: '/article/view/679ee6041a2b3c4d5e6f7a8b' },
        { text: 'Back to tournaments', path: '/tournaments' },
      ]);
    });
  });

  describe('a tournament with games left out of its results', () => {
    it('should list each game marked as not counted, linked to the game, with its reason', () => {
      const [john, jane] = MOCK_TOURNAMENTS[0].sections[0].entries.map(
        ({ player }) => player,
      );
      store.setState(
        stateWith([
          {
            ...MOCK_TOURNAMENTS[0],
            uncountedGames: [
              {
                id: '6a0000000000000000000002',
                section: 'A1',
                round: '3',
                date: '2023-10-19',
                result: '1/2-1/2',
                white: john,
                black: jane,
                notCountedReason: 'Withdrew',
              },
            ],
          },
        ]),
      );

      open(90);

      const [game] = queryAll(fixture.debugElement, '.uncounted__game');
      expect(textOf(game)).toBe('A1, round 3: John Doe ½-½ Jane Smith (Withdrew)');
      expect(query(game, 'a').injector.get(RouterLink).urlTree?.toString()).toBe(
        '/game-archives/6a0000000000000000000002',
      );
    });

    it('should list nothing when every game counts', () => {
      open(90);

      expect(query(fixture.debugElement, '.uncounted')).toBeFalsy();
    });
  });

  describe('a tandem simul', () => {
    beforeEach(() => open(111));

    it('should name the simul givers with their ratings set apart', () => {
      const givers = query(fixture.debugElement, '.details__item--subtitle');

      expect(textOf(givers)).toBe('Doe, John (2302) / Smith, Jane (2189)');
      expect(queryAll(givers, '.details__extra').map(textOf)).toEqual([
        '(2302)',
        '(2189)',
      ]);
    });

    it('should list each board with its result', () => {
      const table = query(fixture.debugElement, '.crosstable');

      expect(headers(table)).toEqual(['Board', 'Player', 'Rating', 'Result']);
      expect(tableRows(table)).toEqual([
        ['1', 'Smith, Jane', '1640', 'Draw'],
        ['2', 'Bloggs, Joe', 'Unrated', 'Loss'],
      ]);
    });

    it('should give each giver their own boards when they took them separately', () => {
      const [simul] = MOCK_TOURNAMENTS.filter(({ number }) => number === 111);
      const [section] = simul.sections;
      const byGiver = {
        ...simul,
        subtitle: 'Doe, John 2302 / Smith, Jane 2189',
        sections: [
          { ...section, name: 'Doe, John 2302', entries: [section.entries[0]] },
          { ...section, name: 'Smith, Jane 2189', entries: [section.entries[1]] },
        ],
      };
      store.setState(stateWith([byGiver]));
      fixture.detectChanges();

      expect(queryAll(fixture.debugElement, '.section__heading').map(textOf)).toEqual([
        'Doe, John (2302)',
        'Smith, Jane (2189)',
      ]);
      expect(
        queryAll(fixture.debugElement, '.section__heading-extra').map(textOf),
      ).toEqual(['(2302)', '(2189)']);
      expect(queryAll(fixture.debugElement, '.crosstable')).toHaveLength(2);
    });

    it('should name a pair who gave their boards together side by side', () => {
      const [simul] = MOCK_TOURNAMENTS.filter(({ number }) => number === 111);
      const [section] = simul.sections;
      const byPair = {
        ...simul,
        subtitle: 'Doe, John 2302 / Smith, Jane 2189 / Bloggs, Joe 1500',
        sections: [
          { ...section, name: 'Doe, John 2302', entries: [section.entries[0]] },
          {
            ...section,
            name: 'Smith, Jane 2189 / Bloggs, Joe 1500',
            entries: [section.entries[1]],
          },
        ],
      };
      store.setState(stateWith([byPair]));
      fixture.detectChanges();

      expect(queryAll(fixture.debugElement, '.section__heading').map(textOf)).toEqual([
        'Doe, John (2302)',
        'Smith, Jane (2189) / Bloggs, Joe (1500)',
      ]);
      expect(
        queryAll(fixture.debugElement, '.section__heading-extra').map(textOf),
      ).toEqual(['(2302)']);
    });

    it('should offer only the way back without an article', () => {
      expect(links()).toEqual([{ text: 'Back to tournaments', path: '/tournaments' }]);
    });
  });

  describe('a round robin recorded as standings over several weeks', () => {
    beforeEach(() => open(118));

    it('should date the tournament from its first day to its last', () => {
      expect(textOf(query(fixture.debugElement, '.details__item'))).toBe(
        'September 12 – November 14, 2024',
      );
    });

    it('should head each section by its rating band where it has one', () => {
      const tables = queryAll(fixture.debugElement, '.crosstable');

      expect(queryAll(fixture.debugElement, '.section__heading').map(textOf)).toEqual([
        'A1',
        'U1500',
      ]);
      expect(headers(tables[0])).toEqual(['#', 'Player', 'Rating', 'Total']);
      expect(tableRows(tables[1])).toEqual([['1', 'Bloggs, Joe', '1320', '4']]);
    });
  });

  describe('when neither the tournament nor its summary is in the store', () => {
    beforeEach(() => {
      store.setState(stateWith([]));
      open(90);
    });

    it('should leave fetching it to the guard on its route', () => {
      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('should hold the heading and details with skeletons until it arrives', () => {
      expect(query(fixture.debugElement, '.page-heading lcc-text-skeleton')).toBeTruthy();
      expect(
        query(fixture.debugElement, '.details--loading lcc-text-skeleton'),
      ).toBeTruthy();
      expect(query(fixture.debugElement, '.sections')).toBeFalsy();
    });
  });

  describe('when only its summary is in the store', () => {
    beforeEach(() => {
      store.setState(stateWith([], false, MOCK_TOURNAMENT_SUMMARIES));
      open(118);
    });

    it('should show all the summary tells of it', () => {
      expect(queryTextContent(fixture.debugElement, '.page-heading')).toBe(
        'Championship',
      );
      expect(queryAll(fixture.debugElement, '.details__item').map(textOf)).toEqual([
        'September 12 – November 14, 2024',
        'Round robin (rated)',
        'G80',
        '3 players',
      ]);
      expect(queryAll(fixture.debugElement, '.section__heading').map(textOf)).toEqual([
        'A1',
        'U1500',
      ]);
      expect(links()).toEqual([{ text: 'Back to tournaments', path: '/tournaments' }]);
    });

    it('should hold a place for every player', () => {
      const tables = queryAll(fixture.debugElement, '.crosstable');

      expect(query(fixture.debugElement, '.sections').attributes['aria-busy']).toBe(
        'true',
      );
      expect(headers(tables[0])).toEqual(['#', 'Player', 'Rating', 'Total']);
      expect(tables.map(table => bodyRows(table).length)).toEqual([2, 1]);
    });
  });

  describe('when the tournament fails to load', () => {
    beforeEach(() => {
      store.setState(stateWith([], true));
      open(90);
    });

    it('should offer to try again', () => {
      dispatchSpy.mockClear();

      query(fixture.debugElement, 'lcc-load-failed').triggerEventHandler('retry');

      expect(dispatchSpy).toHaveBeenCalledWith(
        TournamentsActions.fetchTournamentRequested({ tournamentNumber: 90 }),
      );
    });
  });

  describe('details recorded only for some tournaments', () => {
    const [swiss] = MOCK_TOURNAMENTS.filter(({ number }) => number === 90);
    const [simul] = MOCK_TOURNAMENTS.filter(({ number }) => number === 111);

    const show = (tournament: Tournament) => {
      store.setState(stateWith([tournament]));
      open(tournament.number);
    };

    it('should leave out a missing time control and count a lone player', () => {
      const [section] = swiss.sections;
      show({
        ...swiss,
        timeControl: '',
        sections: [{ ...section, entries: [section.entries[0]] }],
      });

      expect(queryAll(fixture.debugElement, '.details__item').map(textOf)).toEqual([
        'October 19, 2023',
        'Swiss (rated)',
        '1 player',
      ]);
    });

    it('should show a subtitle as it is, right after the date', () => {
      show({ ...swiss, subtitle: 'Halloween special' });

      const subtitle = query(fixture.debugElement, '.details__item--subtitle');
      expect(queryAll(fixture.debugElement, '.details__item').map(textOf)).toEqual([
        'October 19, 2023',
        'Halloween special',
        'Swiss (rated)',
        'G25',
        '3 players',
      ]);
      expect(query(subtitle, '.details__person')).toBeFalsy();
    });

    it('should name simul givers without ratings plainly', () => {
      const [section] = simul.sections;
      show({
        ...simul,
        subtitle: 'Doe, John / Smith, Jane',
        sections: [
          { ...section, name: 'Doe, John', entries: [section.entries[0]] },
          {
            ...section,
            name: 'Smith, Jane / Bloggs, Joe',
            entries: [section.entries[1]],
          },
        ],
      });

      expect(
        queryAll(fixture.debugElement, '.details__item--subtitle .details__person').map(
          textOf,
        ),
      ).toEqual(['Doe, John', 'Smith, Jane']);
      expect(queryAll(fixture.debugElement, '.section__heading').map(textOf)).toEqual([
        'Doe, John',
        'Smith, Jane / Bloggs, Joe',
      ]);
      expect(
        query(fixture.debugElement, '.details__item--subtitle .details__extra'),
      ).toBeFalsy();
    });

    it('should leave a round blank where a player has no result', () => {
      const [section] = swiss.sections;
      const [first] = section.entries;
      show({
        ...swiss,
        sections: [
          {
            ...section,
            entries: [
              {
                ...first,
                rounds: [{ ...first.rounds[0], opponentRank: 9, gameId: null }],
              },
            ],
          },
        ],
      });

      const [row] = tableRows(query(fixture.debugElement, '.crosstable'));
      expect(row.slice(3, 6)).toEqual([expect.any(String), '', '']);
      expect(row[3]).not.toBe('');
    });
  });

  describe('an upcoming tournament', () => {
    const member: User = {
      id: 'user_member',
      firstName: 'Joe',
      lastName: 'Bloggs',
      email: 'joe@example.com',
      isAdmin: false,
      memberNumber: null,
    };

    const signIn = (user: User | null, number: number | null = null) => {
      store.overrideSelector(
        AuthSelectors.selectUser,
        user && { ...user, memberNumber: number },
      );
      store.overrideSelector(AuthSelectors.selectIsAdmin, !!user?.isAdmin);
      store.refreshState();
    };

    const openUpcoming = (changes: Partial<Tournament> = {}) => {
      store.setState(stateWith([{ ...MOCK_UPCOMING_TOURNAMENT, ...changes }]));
      open(MOCK_UPCOMING_TOURNAMENT.number);
    };

    const registration = () => query(fixture.debugElement, '.registration');

    it('should list the registered players by rating, highest first', () => {
      openUpcoming({
        registrants: [
          ...MOCK_UPCOMING_TOURNAMENT.registrants,
          {
            memberNumber: 9,
            firstName: 'Ann',
            lastName: 'Lee',
            rating: '1900',
            registeredAt: '2026-02-03T12:00:00.000Z',
          },
        ],
      });

      const registrants = query(fixture.debugElement, '.registrants');
      expect(headers(registrants)).toEqual(['#', 'Player', 'Rating']);
      expect(tableRows(registrants)).toEqual([
        ['1', 'Lee, Ann', '1900'],
        ['2', 'Doe, John', '1850'],
        ['3', 'Bloggs, Joe', '1500/7'],
      ]);
    });

    it('should count the registered players until there are results', () => {
      openUpcoming();

      expect(queryAll(fixture.debugElement, '.details__item').map(textOf)).toContain(
        '2 players registered',
      );
    });

    it('should say when no one has registered yet', () => {
      openUpcoming({ registrants: [] });

      expect(query(fixture.debugElement, '.registrants')).toBeFalsy();
      expect(queryTextContent(fixture.debugElement, '.registrants__empty')).toBe(
        'No one has registered yet.',
      );
    });

    it('should offer registration from its summary before it arrives', () => {
      store.setState(stateWith([], false, [MOCK_UPCOMING_SUMMARY]));
      open(MOCK_UPCOMING_TOURNAMENT.number);

      expect(
        queryAll(fixture.debugElement, '.registrants lcc-member-link').map(textOf),
      ).toEqual(['Doe, John', 'Bloggs, Joe']);
      expect(query(fixture.debugElement, '.log-in-button')).toBeTruthy();
    });

    it('should ask a visitor to log in to register', () => {
      openUpcoming();

      query(fixture.debugElement, '.log-in-button').triggerEventHandler('clicked');

      expect(queryTextContent(fixture.debugElement, '.registration-status')).toMatch(
        /^Registration is open until \w{3}, \w{3} \d+, \d{4} at \d+:\d{2} [AP]M$/,
      );
      expect(query(fixture.debugElement, '.registration lcc-countdown')).toBeTruthy();
      expect(TestBed.inject(AuthDrawerService).openLogin).toHaveBeenCalled();
    });

    it('should register a member who has not registered yet', async () => {
      signIn(member, 44);
      openUpcoming();

      query(fixture.debugElement, '.register-button').triggerEventHandler('clicked');
      await fixture.whenStable();

      expect(TestBed.inject(StoreRequestService).dispatch).toHaveBeenCalledWith(
        TournamentsActions.registrationRequested({
          tournamentNumber: MOCK_UPCOMING_TOURNAMENT.number,
          tournamentName: MOCK_UPCOMING_TOURNAMENT.name,
        }),
        [TournamentsActions.registrationSucceeded, TournamentsActions.registrationFailed],
      );
    });

    it('should let a registered member withdraw once they confirm', async () => {
      signIn(member, 7);
      openUpcoming();
      const dialogOpenSpy = vi.mocked(TestBed.inject(DialogService).open);
      dialogOpenSpy.mockImplementation(() => {
        const confirmation = new DialogRef<BasicDialogResult>();
        void lastOpenedDialog(dialogOpenSpy)
          .confirmAction?.()
          .then(() => confirmation.close('confirm'));
        return confirmation;
      });

      query(fixture.debugElement, '.withdraw-button').triggerEventHandler('clicked');
      await fixture.whenStable();

      expect(query(fixture.debugElement, '.register-button')).toBeFalsy();
      expect(dialogOpenSpy).toHaveBeenCalledWith(BasicDialogComponent, expect.anything());
      expect(TestBed.inject(StoreRequestService).dispatch).toHaveBeenCalledWith(
        TournamentsActions.withdrawalRequested({
          tournamentNumber: MOCK_UPCOMING_TOURNAMENT.number,
          tournamentName: MOCK_UPCOMING_TOURNAMENT.name,
        }),
        [TournamentsActions.withdrawalSucceeded, TournamentsActions.withdrawalFailed],
      );
    });

    it('should offer no registration before it opens or after it closes', () => {
      signIn(member, 44);
      openUpcoming({ registrationOpens: '2049-01-01T12:00:00.000Z' });
      const beforeOpening = queryTextContent(
        fixture.debugElement,
        '.registration-status',
      );
      const registerBeforeOpening = query(fixture.debugElement, '.register-button');

      openUpcoming({ registrationCloses: '2026-01-02T12:00:00.000Z' });

      expect(beforeOpening).toMatch(
        /^Registration opens on \w{3}, \w{3} \d+, \d{4} at \d+:\d{2} [AP]M$/,
      );
      expect(registerBeforeOpening).toBeFalsy();
      expect(queryTextContent(fixture.debugElement, '.registration-status')).toBe(
        'Registration has closed',
      );
      expect(query(fixture.debugElement, '.register-button')).toBeFalsy();
      expect(query(fixture.debugElement, '.registration lcc-countdown')).toBeFalsy();
    });

    it('should leave out registration for a tournament that takes none online', () => {
      openUpcoming({
        registrationOpens: null,
        registrationCloses: null,
        registrants: [],
      });

      expect(registration()).toBeFalsy();
    });

    it('should keep the register button busy only until the request is answered', async () => {
      signIn(member, 44);
      openUpcoming();
      let answer!: () => void;
      vi.mocked(TestBed.inject(StoreRequestService).dispatch).mockReturnValue(
        new Promise(
          resolve =>
            (answer = () =>
              resolve(
                TournamentsActions.registrationFailed({
                  error: { name: 'LCCError', message: 'Registration has closed.' },
                }),
              )),
        ),
      );
      const registerButton = (): ButtonComponent =>
        query(fixture.debugElement, '.register-button').componentInstance;

      query(fixture.debugElement, '.register-button').triggerEventHandler('clicked');
      fixture.detectChanges();
      const busy = registerButton().loading();
      answer();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(busy).toBe(true);
      expect(registerButton().loading()).toBe(false);
    });

    it('should not offer to withdraw once the tournament is under way', () => {
      signIn(member, 7);

      openUpcoming({ date: '2026-01-01' });

      expect(query(fixture.debugElement, '.withdraw-button')).toBeFalsy();
      expect(query(fixture.debugElement, '.register-button')).toBeFalsy();
    });

    it('should let an admin delete the tournament', () => {
      signIn({ ...member, isAdmin: true });
      openUpcoming();
      const deleteTournament = vi
        .spyOn(TestBed.inject(DeletionService), 'deleteTournament')
        .mockResolvedValue(false);

      const deleteAction = TestBed.inject(AdminActionsService)
        .actions()
        .find(action => action.label === 'Delete tournament');
      deleteAction?.run?.();

      expect(deleteTournament).toHaveBeenCalledExactlyOnceWith(MOCK_UPCOMING_TOURNAMENT);
    });

    it('should give admins a link to edit the tournament', () => {
      signIn({ ...member, isAdmin: true });

      openUpcoming();

      expect(TestBed.inject(AdminActionsService).actions()).toContainEqual(
        expect.objectContaining({
          path: ['tournament', 'edit', String(MOCK_UPCOMING_TOURNAMENT.number)],
        }),
      );
    });
  });
});
