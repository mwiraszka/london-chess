import { ProgressBarComponent, ToastComponent } from '@eagami/ui';
import { Store } from '@ngrx/store';
import { Observable, combineLatest, fromEvent } from 'rxjs';
import { filter, map, tap } from 'rxjs/operators';

import { CdkScrollableModule } from '@angular/cdk/scrolling';
import { CommonModule } from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  OnInit,
  inject,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  Router,
  RouterOutlet,
} from '@angular/router';

import { AdminActionsComponent } from '@app/components/admin-actions/admin-actions.component';
import { AuthDrawerComponent } from '@app/components/auth-drawer/auth-drawer.component';
import { EnvironmentTagComponent } from '@app/components/environment-tag/environment-tag.component';
import { FooterComponent } from '@app/components/footer/footer.component';
import { HeaderComponent } from '@app/components/header/header.component';
import { NavigationBarComponent } from '@app/components/navigation-bar/navigation-bar.component';
import { PullToRefreshIndicatorComponent } from '@app/components/pull-to-refresh-indicator/pull-to-refresh-indicator.component';
import { UpcomingEventBannerComponent } from '@app/components/upcoming-event-banner/upcoming-event-banner.component';
import { CLUB_TIME_ZONE } from '@app/constants/clubs';
import { GIT_BRANCH_NAME } from '@app/constants/git-branch.generated';
import { Event } from '@app/models';
import {
  AuthDrawerService,
  MetaAndTitleService,
  RefreshService,
  ScrollPositionService,
  TouchEventsService,
} from '@app/services';
import { AppActions, AppSelectors } from '@app/store/app';
import { EventsSelectors } from '@app/store/events';
import moment from '@app/utils/datetime/moment';

import { environment } from '@env';

@Component({
  selector: 'app-root',
  template: `
    @if (viewModel$ | async; as vm) {
      <a
        class="lcc-skip-link"
        href="#main-content"
        (click)="onSkipToContent($event)">
        Skip to content
      </a>

      @if (vm.showUpcomingEventBanner) {
        <lcc-upcoming-event-banner
          [nextEvents]="vm.nextEvents"
          (clearBanner)="onClearBanner()">
        </lcc-upcoming-event-banner>
      }

      <lcc-header></lcc-header>

      <lcc-navigation-bar></lcc-navigation-bar>

      <lcc-pull-to-refresh-indicator />

      @if (isNavigating()) {
        <ea-progress-bar
          class="navigation-progress"
          size="xs"
          [indeterminate]="true" />
      }

      <div
        #scroller
        class="scroller"
        cdkScrollable>
        <main
          #mainContent
          id="main-content"
          tabindex="-1">
          <router-outlet (activate)="onPageActivated()"></router-outlet>
        </main>
        <lcc-footer></lcc-footer>
      </div>
    }

    @if (!environment.production) {
      <lcc-environment-tag
        [branchName]="gitBranchName"
        [isPreview]="environment.isPreview">
      </lcc-environment-tag>
    }

    <lcc-admin-actions />
    <lcc-auth-drawer></lcc-auth-drawer>
    <ea-toast></ea-toast>
  `,
  styleUrl: './app.component.scss',
  imports: [
    AdminActionsComponent,
    AuthDrawerComponent,
    CdkScrollableModule,
    CommonModule,
    EnvironmentTagComponent,
    FooterComponent,
    HeaderComponent,
    NavigationBarComponent,
    ProgressBarComponent,
    PullToRefreshIndicatorComponent,
    RouterOutlet,
    ToastComponent,
    UpcomingEventBannerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppComponent implements OnInit, AfterViewInit {
  private readonly changeDetectorRef = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly _document = inject<Document>(DOCUMENT);
  private readonly metaAndTitleService = inject(MetaAndTitleService);
  private readonly refreshService = inject(RefreshService);
  private readonly router = inject(Router);
  private readonly scrollPositionService = inject(ScrollPositionService);
  private readonly store = inject(Store);
  private readonly touchEventsService = inject(TouchEventsService);
  private readonly authDrawerService = inject(AuthDrawerService);

  protected readonly environment = environment;
  protected readonly gitBranchName = GIT_BRANCH_NAME;

  // A link answers at once, even while the page it leads to is still on its way
  protected readonly isNavigating = toSignal(
    this.router.events.pipe(
      filter(
        event =>
          event instanceof NavigationStart ||
          event instanceof NavigationEnd ||
          event instanceof NavigationCancel ||
          event instanceof NavigationError,
      ),
      map(event => event instanceof NavigationStart),
    ),
    { initialValue: false },
  );

  public readonly scroller = viewChild.required('scroller', { read: ElementRef });
  public readonly mainContent = viewChild.required('mainContent', { read: ElementRef });

  public viewModel$?: Observable<{
    isDarkMode: boolean;
    nextEvents: Event[] | null;
    showUpcomingEventBanner: boolean;
  }>;

  constructor() {
    moment.tz.setDefault(CLUB_TIME_ZONE);
  }

  public ngOnInit(): void {
    this.touchEventsService.listenForTouchEvents();
    this.authDrawerService.listenForLinks();

    this.router.events
      .pipe(
        filter(event => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ urlAfterRedirects }) =>
        this.metaAndTitleService.updateUrl(urlAfterRedirects),
      );

    this.viewModel$ = combineLatest([
      this.store.select(AppSelectors.selectIsDarkMode),
      this.store.select(EventsSelectors.selectConcurrentNextEvents),
      this.store.select(EventsSelectors.selectHomePageEventsStatus),
      this.store.select(AppSelectors.selectShowUpcomingEventBanner),
    ]).pipe(
      map(([isDarkMode, nextEvents, eventsStatus, showUpcomingEventBanner]) => ({
        isDarkMode,
        nextEvents: eventsStatus === 'loading' ? null : nextEvents,
        showUpcomingEventBanner,
      })),
      tap(({ isDarkMode }) => {
        this._document.documentElement.setAttribute(
          'data-theme',
          isDarkMode ? 'dark' : 'light',
        );
      }),
    );

    this.store
      .select(AppSelectors.selectIsDesktopView)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(isDesktopView => {
        this.updateViewportForDesktopView(isDesktopView);
      });

    this.store
      .select(AppSelectors.selectIsWideView)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(isWideView => {
        this._document.body.setAttribute('data-wide-view', isWideView ? 'true' : 'false');
      });
  }

  public ngAfterViewInit(): void {
    this.refreshService.initialize(this.scroller().nativeElement);
    this.scrollPositionService.initialize(
      this.scroller().nativeElement,
      this.mainContent().nativeElement,
    );
    this.measureScrollbarInset();
    fromEvent(window, 'resize')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.measureScrollbarInset());
  }

  // The classic scrollbar's width varies by browser; publishing it as a
  // variable lets the scroller mirror it on its left edge and the nav apply
  // the same inset, keeping everything on one centre line
  private measureScrollbarInset(): void {
    const scroller = this.scroller().nativeElement;
    const inset = scroller.offsetWidth - scroller.clientWidth;
    this._document.documentElement.style.setProperty(
      '--lcc-scrollbar-inset',
      `${inset}px`,
    );
  }

  // A page is added before change detection fills in its bindings and @if blocks, so its
  // first check runs at once rather than leaving a frame to paint it half built
  public onPageActivated(): void {
    this.changeDetectorRef.detectChanges();
  }

  // Handled here rather than by the browser, whose jump to the fragment the router would
  // treat as a navigation
  public onSkipToContent(event: MouseEvent): void {
    event.preventDefault();
    this.mainContent().nativeElement.focus();
  }

  public onClearBanner(): void {
    this.store.dispatch(AppActions.upcomingEventBannerCleared());
  }

  private updateViewportForDesktopView(isDesktopView: boolean): void {
    const viewport = this._document.querySelector('meta[name="viewport"]');
    if (!viewport) {
      return;
    }

    if (isDesktopView) {
      const targetWidth = 1200;
      const scale = window.innerWidth / targetWidth;
      viewport.setAttribute(
        'content',
        `width=${targetWidth}, initial-scale=${scale}, minimum-scale=${scale}, user-scalable=yes`,
      );
    } else {
      viewport.setAttribute('content', 'width=device-width, initial-scale=1.0');
    }
  }
}
