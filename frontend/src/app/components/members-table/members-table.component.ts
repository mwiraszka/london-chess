import {
  AvatarComponent,
  DataTableColumn,
  DataTableSortState,
  EmptyStateComponent,
  FilterXIconComponent,
  MinusIconComponent,
  PAGE_SIZE_ALL,
  PaginatorComponent,
  PaginatorState,
  TooltipDirective,
  TriangleIconComponent,
  TrophyIconComponent,
} from '@eagami/ui';

import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  TemplateRef,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { DataTableComponent } from '@app/components/data-table/data-table.component';
import { SafeModeNoticeComponent } from '@app/components/safe-mode-notice/safe-mode-notice.component';
import { PAGE_SIZES } from '@app/constants/filters';
import { ADMIN_MEMBER_COLUMNS } from '@app/constants/member-details';
import {
  AdminControlsConfig,
  DataPaginationOptions,
  Member,
  RatingPlatform,
} from '@app/models';
import { FormatDatePipe, HighlightPipe, RatingLabelPipe } from '@app/pipes';
import { DeletionService } from '@app/services';
import {
  chessAccountUrl,
  formatRatingChange,
  getInitials,
  isCityChampion,
  pageRowCount,
  ratingSortValue,
} from '@app/utils';

// The sort keys hold what the server sorts by, so a page keeps the order it came in
export interface MemberRow {
  id: string;
  member: Member;
  number: number;
  name: string;
  firstName: string;
  lastName: string;
  rating: number;
  ratingChange: number | null;
  peakRating: number;
  city: string;
  chessComUsername: string;
  lichessUsername: string;
  fideId: string;
  cfcId: string;
  lastUpdated: string;
  born: string;
  email: string;
  phoneNumber: string;
  dateJoined: string;
  accountOpened: string;
}

function toMemberRow(member: Member, number: number): MemberRow {
  return {
    id: member.id || `row-${number}`,
    member,
    number,
    name: `${member.lastName}, ${member.firstName}`,
    firstName: member.firstName,
    lastName: member.lastName,
    rating: ratingSortValue(member.rating),
    ratingChange: member.ratingChange ?? null,
    peakRating: ratingSortValue(member.peakRating),
    city: member.city,
    chessComUsername: member.chessComUsername,
    lichessUsername: member.lichessUsername,
    fideId: member.fideId,
    cfcId: member.cfcId,
    lastUpdated: member.modificationInfo.dateLastEdited,
    born: member.yearOfBirth,
    email: member.email,
    phoneNumber: member.phoneNumber,
    dateJoined: member.dateJoined,
    accountOpened: member.accountOpened ?? '',
  };
}

// The columns whose highest value comes first when they are first sorted
const DESCENDING_FIRST: string[] = ['rating', 'ratingChange', 'peakRating'];

// The site each account column links to, by the field it shows
const ACCOUNT_PLATFORMS: Partial<Record<string, RatingPlatform>> = {
  fideId: 'fide',
  cfcId: 'cfc',
  lichessUsername: 'lichess',
  chessComUsername: 'chessCom',
};

type CellTemplate = TemplateRef<{ $implicit: MemberRow; value: unknown }>;
type HeaderTemplate = TemplateRef<{ $implicit: DataTableColumn<MemberRow> }>;

@Component({
  selector: 'lcc-members-table',
  templateUrl: './members-table.component.html',
  styleUrl: './members-table.component.scss',
  imports: [
    AvatarComponent,
    DataTableComponent,
    EmptyStateComponent,
    FormatDatePipe,
    HighlightPipe,
    MinusIconComponent,
    NgTemplateOutlet,
    PaginatorComponent,
    RatingLabelPipe,
    RouterLink,
    SafeModeNoticeComponent,
    TooltipDirective,
    TriangleIconComponent,
    TrophyIconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MembersTableComponent {
  public readonly isAdmin = input.required<boolean>();
  public readonly isSafeMode = input.required<boolean>();
  public readonly members = input.required<Member[]>();
  public readonly options = input.required<DataPaginationOptions<Member>>();
  public readonly filteredCount = input.required<number | null>();
  // Placeholders replace the members during every fetch, so a change of filters shows at once
  public readonly isLoading = input(false);
  // Null while they are still on their way
  public readonly widestMembers = input<Member[] | null>([]);

  public readonly optionsChange = output<DataPaginationOptions<Member>>();

  private readonly deletion = inject(DeletionService);
  private readonly router = inject(Router);

  private readonly nameCell = viewChild.required<CellTemplate>('nameCell');
  private readonly firstNameCell = viewChild.required<CellTemplate>('firstNameCell');
  private readonly lastNameCell = viewChild.required<CellTemplate>('lastNameCell');
  private readonly ratingCell = viewChild.required<CellTemplate>('ratingCell');
  private readonly ratingChangeHeader =
    viewChild.required<HeaderTemplate>('ratingChangeHeader');
  private readonly ratingChangeCell =
    viewChild.required<CellTemplate>('ratingChangeCell');
  private readonly peakRatingCell = viewChild.required<CellTemplate>('peakRatingCell');
  private readonly highlightCell = viewChild.required<CellTemplate>('highlightCell');
  private readonly dateCell = viewChild.required<CellTemplate>('dateCell');
  private readonly accountCell = viewChild.required<CellTemplate>('accountCell');

  protected readonly emptyIcon = FilterXIconComponent;
  protected readonly formatRatingChange = formatRatingChange;
  protected readonly getInitials = getInitials;
  protected readonly isCityChampion = isCityChampion;
  protected readonly pageSizes = PAGE_SIZES;

  // Admins see every detail unless safe mode hides it from the screen
  protected readonly showsDetails = computed(() => this.isAdmin() && !this.isSafeMode());

  protected readonly empty = computed(() => !this.isLoading() && !this.members().length);

  protected readonly loadingRowCount = computed(() =>
    pageRowCount(this.options().pageSize, this.filteredCount() ?? PAGE_SIZES[0]),
  );

  private readonly startIndex = computed(() => {
    const { page, pageSize } = this.options();
    return pageSize * (page - 1) + 1;
  });

  protected readonly rows = computed<MemberRow[]>(() =>
    this.members().map((member, index) => toMemberRow(member, this.startIndex() + index)),
  );

  // The page's last row number set in nines, the widest digits, so the # column holds its
  // width before any member arrives
  private readonly widestRowNumber = computed(() => {
    const { page, pageSize } = this.options();
    const lastRow =
      pageSize === PAGE_SIZE_ALL
        ? (this.filteredCount() ?? PAGE_SIZES[0])
        : page * pageSize;
    return 10 ** String(lastRow).length - 1;
  });

  // Sized from the first skeleton on by the widest of every member, not just this page
  protected readonly sizingRows = computed(
    () =>
      this.widestMembers()?.map(member => toMemberRow(member, this.widestRowNumber())) ??
      null,
  );

  protected readonly columns = computed<DataTableColumn<MemberRow>[]>(() => {
    const columns: DataTableColumn<MemberRow>[] = [
      { key: 'number', label: '#', align: 'right' },
      {
        key: 'name',
        label: 'Name',
        sortable: true,
        cellTemplate: this.nameCell(),
        rowLink: false,
      },
      {
        key: 'firstName',
        label: 'First name',
        sortable: true,
        cellTemplate: this.firstNameCell(),
        rowLink: false,
      },
      {
        key: 'lastName',
        label: 'Last name',
        sortable: true,
        cellTemplate: this.lastNameCell(),
        rowLink: false,
      },
      {
        key: 'rating',
        label: 'Rating',
        sortable: true,
        align: 'right',
        cellTemplate: this.ratingCell(),
      },
      {
        key: 'ratingChange',
        label: '12-month change',
        // As narrow as its content, leaving the spare room to the other columns
        width: '1%',
        sortable: true,
        align: 'right',
        headerTemplate: this.ratingChangeHeader(),
        cellTemplate: this.ratingChangeCell(),
      },
      {
        key: 'peakRating',
        label: 'Peak rating',
        sortable: true,
        align: 'right',
        cellTemplate: this.peakRatingCell(),
      },
      { key: 'city', label: 'City', sortable: true, cellTemplate: this.highlightCell() },
      {
        key: 'lastUpdated',
        label: 'Last updated',
        sortable: true,
        align: 'right',
        cellTemplate: this.dateCell(),
      },
      { key: 'born', label: 'Born', sortable: true, align: 'right' },
      { key: 'email', label: 'Email', sortable: true },
      { key: 'phoneNumber', label: 'Phone number', sortable: true },
      {
        key: 'dateJoined',
        label: 'Date joined',
        sortable: true,
        align: 'right',
        cellTemplate: this.dateCell(),
      },
      {
        key: 'accountOpened',
        label: 'Account opened',
        sortable: true,
        align: 'right',
        cellTemplate: this.dateCell(),
      },
      {
        key: 'fideId',
        label: 'FIDE',
        sortable: true,
        cellTemplate: this.accountCell(),
        rowLink: false,
      },
      {
        key: 'cfcId',
        label: 'CFC',
        sortable: true,
        cellTemplate: this.accountCell(),
        rowLink: false,
      },
      {
        key: 'lichessUsername',
        label: 'Lichess',
        sortable: true,
        cellTemplate: this.accountCell(),
        rowLink: false,
      },
      {
        key: 'chessComUsername',
        label: 'Chess.com',
        sortable: true,
        cellTemplate: this.accountCell(),
        rowLink: false,
      },
    ];
    // Admins see first and last names apart, in place of the one name everyone else sees
    return this.showsDetails()
      ? columns.filter(({ key }) => key !== 'name')
      : columns.filter(({ key }) => !ADMIN_MEMBER_COLUMNS.includes(key));
  });

  protected readonly sortState = computed<DataTableSortState>(() => ({
    column: this.options().sortBy,
    direction: this.options().sortOrder,
  }));

  // A right click on a row offers admins its member's controls
  protected readonly rowControls = ({ member }: MemberRow): AdminControlsConfig => ({
    deleteCb: () => this.deletion.deleteMember(member),
    editPath: ['member', 'edit', member.id],
    itemName: `${member.firstName} ${member.lastName}`,
  });

  protected readonly rowHref = ({ member }: MemberRow): string | null =>
    member.number === null ? null : `/members/${member.number}`;

  // Null for a member without a handle on the column's site
  protected accountUrl(columnKey: string, handle: string): string | null {
    const platform = ACCOUNT_PLATFORMS[columnKey];
    return platform && handle ? chessAccountUrl(platform, handle) : null;
  }

  public onSorted({ column }: DataTableSortState): void {
    const options = this.options();
    // The table names no column when the one sorted descending is clicked again
    const sortBy = (column || options.sortBy) as keyof Member;
    const sortOrder =
      options.sortBy === sortBy
        ? options.sortOrder === 'asc'
          ? 'desc'
          : 'asc'
        : DESCENDING_FIRST.includes(column)
          ? 'desc'
          : 'asc';

    this.optionsChange.emit({ ...options, sortBy, sortOrder, page: 1 });
  }

  public onPageChanged({ page, pageSize }: PaginatorState): void {
    this.optionsChange.emit({ ...this.options(), page, pageSize });
  }

  public onOpenProfile({ member }: MemberRow): void {
    if (member.number !== null) {
      this.router.navigate(['/members', member.number]);
    }
  }
}
