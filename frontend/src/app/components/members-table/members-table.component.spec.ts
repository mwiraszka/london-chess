import { DialogService, MenuComponent } from '@eagami/ui';
import { MockStore, provideMockStore } from '@ngrx/store/testing';

import { DebugElement } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { PAGE_SIZES } from '@app/constants/filters';
import { MOCK_MEMBERS } from '@app/mocks/members.mock';
import { AdminControlsConfig, DataPaginationOptions, Member } from '@app/models';
import { DeletionService, StoreRequestService } from '@app/services';
import { initialState as membersInitialState } from '@app/store/members';
import {
  CITY_CHAMPION,
  closedDialogRef,
  lastAdminMenuControls,
  query,
  queryAll,
} from '@app/utils';

import { MemberRow, MembersTableComponent } from './members-table.component';

describe('MembersTableComponent', () => {
  let fixture: ComponentFixture<MembersTableComponent>;
  let component: MembersTableComponent;
  let router: Router;

  let openSpy: MockInstance<MenuComponent['openAsContextMenu']>;
  let optionsChangeSpy: MockInstance;

  // In the order the server sends them for these options
  const members = [...MOCK_MEMBERS].sort((a, b) => a.lastName.localeCompare(b.lastName));

  const options: DataPaginationOptions<Member> = {
    page: 2,
    pageSize: 10,
    sortBy: 'lastName',
    sortOrder: 'asc',
    filters: {
      showInactiveMembers: {
        label: 'Show inactive members',
        value: false,
      },
    },
    search: '',
  };

  const textOf = (element: DebugElement): string =>
    element.nativeElement.textContent.replace(/\s+/g, ' ').trim();

  const headers = () =>
    queryAll(fixture.debugElement, '.ea-data-table__cell--header').map(textOf);

  const bodyRows = () =>
    queryAll(fixture.debugElement, '.ea-data-table__body .ea-data-table__row');

  const cellTexts = (row: DebugElement) =>
    queryAll(row, '.ea-data-table__cell').map(textOf);

  // The controls a right click on the row hands to the admin menu
  const controlsOf = (row: DebugElement): AdminControlsConfig => {
    query(row, '.members__name').nativeElement.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    );
    return lastAdminMenuControls(openSpy);
  };

  const render = (inputs: Partial<Record<string, unknown>> = {}) => {
    const values = {
      isAdmin: false,
      isSafeMode: false,
      members,
      options,
      filteredCount: 50,
      isLoading: false,
      ...inputs,
    };
    Object.entries(values).forEach(([name, value]) =>
      fixture.componentRef.setInput(name, value),
    );
    fixture.detectChanges();
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MembersTableComponent],
      providers: [
        provideMockStore({ initialState: { membersState: membersInitialState } }),
        provideRouter([]),
        { provide: DialogService, useValue: { open: vi.fn(() => closedDialogRef()) } },
        {
          provide: StoreRequestService,
          useValue: { dispatch: vi.fn().mockResolvedValue(null) },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(MembersTableComponent);
    component = fixture.componentInstance;
    router = TestBed.inject(Router);

    openSpy = vi.spyOn(MenuComponent.prototype, 'openAsContextMenu');
    optionsChangeSpy = vi.spyOn(component.optionsChange, 'emit');
    TestBed.inject(MockStore);
  });

  describe('for the public', () => {
    beforeEach(() => render());

    it('should show the public columns', () => {
      expect(headers()).toEqual([
        '#',
        'Name',
        'Rating',
        '12M (12-month change)',
        'Peak rating',
        'City',
        'FIDE',
        'CFC',
        'Lichess',
        'Chess.com',
      ]);
    });

    it('should number the rows on from the page before', () => {
      expect(bodyRows().map(row => cellTexts(row)[0])).toEqual([
        '11',
        '12',
        '13',
        '14',
        '15',
      ]);
    });

    it('should show each member as recorded', () => {
      expect(cellTexts(bodyRows()[2])).toEqual([
        '13',
        'Billy McChesserton',
        '900/5',
        '-',
        '900/5',
        'London',
        '',
        '',
        '',
        '',
      ]);
    });

    it('should show how each rating moved, marked by its direction', () => {
      const changeOf = (row: DebugElement) => ({
        text: cellTexts(row)[3],
        up: !!query(row, '.members__rating-change-icon--up'),
        down: !!query(row, '.members__rating-change-icon--down'),
        level: !!query(row, '.members__rating-change-icon--level'),
      });

      const [carlsen, , mcChesserton, nakamura, polgar] = bodyRows().map(changeOf);

      expect(carlsen).toEqual({ text: '+40', up: true, down: false, level: false });
      expect(nakamura).toEqual({
        text: '\u221212',
        up: false,
        down: true,
        level: false,
      });
      expect(polgar).toEqual({ text: '0', up: false, down: false, level: true });
      expect(mcChesserton).toEqual({ text: '-', up: false, down: false, level: false });
    });

    it("should link each of a member's accounts to its site", () => {
      const links = queryAll(bodyRows()[0], 'a.members__account-link');

      expect(links.map(link => link.attributes['href'])).toEqual([
        'https://ratings.fide.com/profile/1503014',
        'https://lichess.org/@/DrNykterstein',
        'https://www.chess.com/member/magnuscarlsen',
      ]);
      expect(links.every(link => link.attributes['target'] === '_blank')).toBe(true);
    });

    it("should keep the name and account links out of the row's own link", () => {
      const row = bodyRows()[0];

      expect(query(row, 'a.members__profile-link')).toBeTruthy();
      expect(query(row, '.ea-data-table__row-link a')).toBeFalsy();
    });

    it('should link a member with a profile to it, by name and by row', () => {
      const [withProfile, withoutProfile] = bodyRows();

      expect(query(withProfile, 'a.members__profile-link').attributes['href']).toBe(
        '/members/0',
      );
      expect(query(withProfile, 'a.ea-data-table__row-link').attributes['href']).toBe(
        '/members/0',
      );
      expect(query(withoutProfile, 'a.members__profile-link')).toBeFalsy();
      expect(query(withoutProfile, 'a.ea-data-table__row-link')).toBeFalsy();
    });

    it('should show the avatar of a member with a profile, and an empty circle for the others', () => {
      const [withProfile, withoutProfile] = bodyRows();

      expect(query(withProfile, 'ea-avatar.members__avatar')).toBeTruthy();
      expect(query(withoutProfile, 'ea-avatar')).toBeFalsy();
      expect(query(withoutProfile, '.members__avatar--placeholder')).toBeTruthy();
    });

    it('should open a profile when its row is activated', () => {
      const navigateSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);

      bodyRows()[0].triggerEventHandler('click');
      bodyRows()[1].triggerEventHandler('click');

      expect(navigateSpy).toHaveBeenCalledTimes(1);
      expect(navigateSpy).toHaveBeenCalledWith(['/members', 0]);
    });

    it('should mark inactive members', () => {
      const inactive = queryAll(
        fixture.debugElement,
        '.ea-data-table__body .members__name--inactive',
      );

      expect(inactive.map(textOf)).toEqual(['Ding Liren', 'Judit Polgar']);
    });

    it('should mark the city champion', () => {
      render({
        members: [{ ...MOCK_MEMBERS[0], ...CITY_CHAMPION }],
      });

      expect(query(bodyRows()[0], '.members__champion-link')).toBeTruthy();
    });

    it('should highlight what was searched for', () => {
      render({ options: { ...options, search: 'lon' } });

      expect(queryAll(bodyRows()[3], 'mark.lcc-search-highlight').map(textOf)).toEqual([
        'Lon',
      ]);
    });

    it('should size the columns by the widest members it is given', () => {
      fixture.componentRef.setInput('widestMembers', [MOCK_MEMBERS[1]]);
      fixture.detectChanges();

      const sizingRows: MemberRow[] = query(
        fixture.debugElement,
        'ea-data-table',
      ).componentInstance.sizingRows();

      expect(sizingRows.map(row => row.member)).toEqual([MOCK_MEMBERS[1]]);
    });

    it('should give the table numeric rating keys, so a page stays in rating order', () => {
      fixture.componentRef.setInput('widestMembers', [
        { ...MOCK_MEMBERS[1], rating: '985', peakRating: '1800/12' },
      ]);
      fixture.detectChanges();

      const [row]: MemberRow[] = query(
        fixture.debugElement,
        'ea-data-table',
      ).componentInstance.sizingRows();

      expect(row.rating).toBe(985.1);
      expect(row.peakRating).toBe(1800.012);
    });
  });

  describe('for admins', () => {
    beforeEach(() => render({ isAdmin: true }));

    it('should show every detail', () => {
      expect(headers()).toEqual([
        '#',
        'First name',
        'Last name',
        'Rating',
        '12M (12-month change)',
        'Peak rating',
        'City',
        'Last updated',
        'Born',
        'Email',
        'Phone number',
        'Date joined',
        'Account opened',
        'FIDE',
        'CFC',
        'Lichess',
        'Chess.com',
      ]);
      expect(cellTexts(bodyRows()[0]).slice(1, 4)).toEqual(['Magnus', 'Carlsen', '2850']);
      expect(cellTexts(bodyRows()[0]).slice(13)).toEqual([
        '1503014',
        '',
        'DrNykterstein',
        'magnuscarlsen',
      ]);
      expect(cellTexts(bodyRows()[0]).slice(8, 13)).toEqual([
        '1990',
        'magnus.carlsen@example.com',
        '555-123-4567',
        'Thu, May 10, 2018',
        'Sat, Mar 2, 2024',
      ]);
    });

    it('should leave the avatars out of the separate first and last names', () => {
      expect(query(fixture.debugElement, '.members__avatar')).toBeFalsy();
    });

    it('should leave the account opened blank for a member whose account date is not known', () => {
      expect(cellTexts(bodyRows()[1])[12]).toBe('');
    });

    it('should link a member with a profile to it by row, as for the public', () => {
      expect(query(bodyRows()[0], 'a.ea-data-table__row-link').attributes['href']).toBe(
        '/members/0',
      );
      expect(query(bodyRows()[0], 'a.members__profile-link')).toBeTruthy();
    });

    it('should offer the controls of a member on a right click on their row', () => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });

      query(bodyRows()[0], '.members__name').nativeElement.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(openSpy).toHaveBeenCalledWith(
        bodyRows()[0].nativeElement,
        expect.anything(),
        expect.objectContaining({
          editPath: ['member', 'edit', members[0].id],
          itemName: `${members[0].firstName} ${members[0].lastName}`,
        }),
      );
    });

    it('should delete a member from its admin controls', () => {
      const deleteMember = vi
        .spyOn(TestBed.inject(DeletionService), 'deleteMember')
        .mockResolvedValue(false);

      controlsOf(bodyRows()[0]).deleteCb();

      expect(deleteMember).toHaveBeenCalledExactlyOnceWith(members[0]);
    });

    it('should show the public columns in safe mode, with a notice', () => {
      render({ isAdmin: true, isSafeMode: true });

      const notice = query(fixture.debugElement, 'lcc-safe-mode-notice');
      expect(headers()).toHaveLength(10);
      expect(notice).toBeTruthy();
    });

    it('should still offer the controls of a member in safe mode', () => {
      render({ isAdmin: true, isSafeMode: true });

      const controls = controlsOf(bodyRows()[0]);

      expect(controls.editPath).toEqual(['member', 'edit', members[0].id]);
    });
  });

  describe('sorting', () => {
    beforeEach(() => render());

    it('should sort a new column ascending, and ratings descending', () => {
      component.onSorted({ column: 'city', direction: 'asc' });
      component.onSorted({ column: 'rating', direction: 'asc' });

      expect(optionsChangeSpy).toHaveBeenNthCalledWith(1, {
        ...options,
        sortBy: 'city',
        sortOrder: 'asc',
        page: 1,
      });
      expect(optionsChangeSpy).toHaveBeenNthCalledWith(2, {
        ...options,
        sortBy: 'rating',
        sortOrder: 'desc',
        page: 1,
      });
    });

    it('should put the biggest rise first when the change in rating is first sorted', () => {
      component.onSorted({ column: 'ratingChange', direction: 'asc' });

      expect(optionsChangeSpy).toHaveBeenCalledWith({
        ...options,
        sortBy: 'ratingChange',
        sortOrder: 'desc',
        page: 1,
      });
    });

    it('should turn the sorted column around when it is sorted again', () => {
      component.onSorted({ column: 'lastName', direction: 'desc' });

      expect(optionsChangeSpy).toHaveBeenCalledWith({
        ...options,
        sortBy: 'lastName',
        sortOrder: 'desc',
        page: 1,
      });
    });

    it('should turn a descending column back to ascending when it is sorted again', () => {
      render({ options: { ...options, sortBy: 'rating', sortOrder: 'desc' } });

      component.onSorted({ column: '', direction: null });

      expect(optionsChangeSpy).toHaveBeenCalledWith({
        ...options,
        sortBy: 'rating',
        sortOrder: 'asc',
        page: 1,
      });
    });

    it('should show the order the members are in', () => {
      const table = query(fixture.debugElement, 'ea-data-table');

      expect(table.componentInstance.sort()).toEqual({
        column: 'lastName',
        direction: 'asc',
      });
    });
  });

  describe('paging', () => {
    beforeEach(() => render());

    it('should offer the page sizes and turn the pages', () => {
      const paginator = query(fixture.debugElement, 'ea-paginator');

      paginator.triggerEventHandler('changed', { page: 3, pageSize: 50 });

      expect(paginator.componentInstance.pageSizeOptions()).toEqual(PAGE_SIZES);
      expect(paginator.componentInstance.totalItems()).toBe(50);
      expect(optionsChangeSpy).toHaveBeenCalledWith({
        ...options,
        page: 3,
        pageSize: 50,
      });
    });
  });

  describe('while the members load', () => {
    it('should hold a skeleton row for each member of the page', () => {
      render({ members: [], isLoading: true });

      expect(bodyRows()).toHaveLength(10);
      expect(queryAll(bodyRows()[0], '.ea-data-table__placeholder')).toHaveLength(10);
    });

    it('should show placeholders in place of the members already loaded', () => {
      render({ isLoading: true });

      expect(bodyRows()).toHaveLength(10);
      expect(query(fixture.debugElement, '.ea-data-table__body a')).toBeFalsy();
    });

    it('should say when no member matches, once the members have loaded', () => {
      render({ members: [], filteredCount: 0 });

      expect(query(fixture.debugElement, 'ea-data-table')).toBeFalsy();
      expect(
        query(fixture.debugElement, 'ea-empty-state').nativeElement.textContent,
      ).toContain('No members match these filters.');
    });
  });
});
