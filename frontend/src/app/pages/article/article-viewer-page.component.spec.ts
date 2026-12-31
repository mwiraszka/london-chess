import { ContextMenuTriggerDirective, DialogService } from '@eagami/ui';
import { provideMockActions } from '@ngrx/effects/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { pick } from 'lodash-es';
import { provideMarkdown } from 'ngx-markdown';
import { EMPTY, Observable, Subject, firstValueFrom, of } from 'rxjs';
import { take } from 'rxjs/operators';

import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';

import { ArticleReactionsComponent } from '@app/components/article-reactions/article-reactions.component';
import { ARTICLE_FORM_DATA_PROPERTIES, IMAGE_FORM_DATA_PROPERTIES } from '@app/constants';
import { MOCK_ARTICLES } from '@app/mocks/articles.mock';
import { MOCK_IMAGES } from '@app/mocks/images.mock';
import { Id } from '@app/models';
import {
  DeletionService,
  MetaAndTitleService,
  RoutingService,
  StoreRequestService,
} from '@app/services';
import { AppState, initialState as appInitialState } from '@app/store/app';
import {
  ArticlesActions,
  ArticlesState,
  initialState as articlesInitialState,
} from '@app/store/articles';
import { AuthState } from '@app/store/auth';
import { ImagesState, initialState as imagesInitialState } from '@app/store/images';
import {
  articleDescription,
  closedDialogRef,
  isAdminControlsConfig,
  query,
} from '@app/utils';

import { ArticleViewerPageComponent } from './article-viewer-page.component';

describe('ArticleViewerPageComponent', () => {
  let fixture: ComponentFixture<ArticleViewerPageComponent>;
  let component: ArticleViewerPageComponent;

  let metaAndTitleService: MetaAndTitleService;
  let store: MockStore;

  let dispatchSpy: MockInstance;
  let updateDescriptionSpy: MockInstance;
  let updateTitleSpy: MockInstance;

  const mockArticle = MOCK_ARTICLES[0];
  const mockBannerImage = MOCK_IMAGES.find(
    image => image.id === mockArticle.bannerImageId,
  )!;

  let mockAppState: AppState;
  let mockArticlesState: ArticlesState;
  let mockAuthState: AuthState;
  let mockImagesState: ImagesState;
  let activatedRoute: { params: Observable<{ article_id: Id }> };

  beforeEach(() => {
    activatedRoute = { params: of({ article_id: mockArticle.id }) };
    mockAppState = {
      ...appInitialState,
    };

    mockArticlesState = {
      ...articlesInitialState,
      ids: [mockArticle.id],
      entities: {
        [mockArticle.id]: {
          article: mockArticle,
          formData: pick(mockArticle, ARTICLE_FORM_DATA_PROPERTIES),
        },
      },
    };

    mockAuthState = {
      user: {
        id: 'user-1',
        firstName: 'Admin',
        lastName: 'User',
        email: 'admin@example.com',
        isAdmin: true,
        memberNumber: null,
      },
    };

    mockImagesState = {
      ...imagesInitialState,
      lastMetadataFetch: '2024-01-15T15:00:00.000Z',
      ids: [mockBannerImage.id],
      entities: {
        [mockBannerImage.id]: {
          image: mockBannerImage,
          formData: pick(mockBannerImage, IMAGE_FORM_DATA_PROPERTIES),
        },
      },
    };

    TestBed.configureTestingModule({
      imports: [ArticleViewerPageComponent],
      providers: [
        { provide: ActivatedRoute, useValue: activatedRoute },
        { provide: RoutingService, useValue: { fragment$: of(null) } },
        provideHttpClient(),
        provideHttpClientTesting(),
        provideMarkdown(),
        provideMockActions(() => EMPTY),
        {
          provide: DialogService,
          useValue: { open: vi.fn(() => closedDialogRef()) },
        },
        {
          provide: StoreRequestService,
          useValue: { dispatch: vi.fn().mockResolvedValue(null) },
        },
        {
          provide: MetaAndTitleService,
          useValue: {
            updateTitle: vi.fn(),
            updateDescription: vi.fn(),
          },
        },
        provideMockStore({
          initialState: {
            appState: mockAppState,
            articlesState: mockArticlesState,
            authState: mockAuthState,
            imagesState: mockImagesState,
          },
        }),
      ],
    });

    fixture = TestBed.createComponent(ArticleViewerPageComponent);
    component = fixture.componentInstance;

    store = TestBed.inject(MockStore);
    metaAndTitleService = TestBed.inject(MetaAndTitleService);

    dispatchSpy = vi.spyOn(store, 'dispatch');
    updateTitleSpy = vi.spyOn(metaAndTitleService, 'updateTitle');
    updateDescriptionSpy = vi.spyOn(metaAndTitleService, 'updateDescription');

    store.refreshState();
  });

  describe('initialization', () => {
    beforeEach(() => {
      component.ngOnInit();
    });

    it('should set viewModel$ based on article title', async () => {
      const vm = await firstValueFrom(component.viewModel$!.pipe(take(1)));

      expect(vm).toStrictEqual({
        article: mockArticle,
        articleId: mockArticle.id,
        isAdmin: true,
        bannerImage: mockBannerImage,
        bodyImages: [],
        imagesStatus: 'loaded',
        status: 'loaded',
      });
    });

    it('should describe a short article with its whole body', async () => {
      store.setState({
        appState: mockAppState,
        articlesState: {
          ...mockArticlesState,
          entities: {
            [mockArticle.id]: {
              article: { ...mockArticle, body: 'A short report.' },
              formData: pick(mockArticle, ARTICLE_FORM_DATA_PROPERTIES),
            },
          },
        },
        authState: mockAuthState,
        imagesState: mockImagesState,
      });

      await firstValueFrom(component.viewModel$!.pipe(take(1)));

      expect(updateDescriptionSpy).toHaveBeenCalledWith('A short report.');
    });

    it('should update title and meta tag accordingly', async () => {
      await firstValueFrom(component.viewModel$!.pipe(take(1)));

      expect(updateTitleSpy).toHaveBeenCalledTimes(1);
      expect(updateDescriptionSpy).toHaveBeenCalledTimes(1);
      expect(updateTitleSpy).toHaveBeenCalledWith(mockArticle.title);
      expect(updateDescriptionSpy).toHaveBeenCalledWith(articleDescription(mockArticle));
    });
  });

  describe('admin controls', () => {
    const trigger = () =>
      query(fixture.debugElement, 'lcc-article').injector.get(
        ContextMenuTriggerDirective,
      );
    const adminControls = () => {
      const data = trigger().contextMenuData();
      return isAdminControlsConfig(data) ? data : null;
    };

    it('should let an admin edit or delete the article', () => {
      fixture.detectChanges();

      const config = adminControls();

      expect(config).toStrictEqual({
        deleteCb: expect.any(Function),
        editPath: ['article', 'edit', mockArticle.id],
        itemName: mockArticle.title,
      });

      const deleteArticle = vi
        .spyOn(TestBed.inject(DeletionService), 'deleteArticle')
        .mockResolvedValue(false);
      config?.deleteCb();

      expect(deleteArticle).toHaveBeenCalledExactlyOnceWith(mockArticle);
    });

    it('should not offer the controls to anyone else', () => {
      store.setState({
        appState: mockAppState,
        articlesState: mockArticlesState,
        authState: { user: null },
        imagesState: mockImagesState,
      });

      fixture.detectChanges();

      expect(trigger().target()).toBeNull();
      expect(adminControls()).toBeNull();
    });
  });

  describe('template rendering', () => {
    it('should render nothing until the route params arrive', () => {
      const params = new Subject<{ article_id: Id }>();
      activatedRoute.params = params;

      fixture.detectChanges();

      expect(query(fixture.debugElement, 'lcc-article-skeleton')).toBeFalsy();

      params.next({ article_id: mockArticle.id });
      fixture.detectChanges();

      expect(query(fixture.debugElement, 'lcc-article')).toBeTruthy();
    });

    describe('when viewModel$ is defined', () => {
      it('should render page components', () => {
        fixture.detectChanges();

        expect(query(fixture.debugElement, 'lcc-article')).toBeTruthy();
        expect(query(fixture.debugElement, 'lcc-link-list')).toBeTruthy();
      });

      it("should show the article's reactions", () => {
        fixture.detectChanges();

        const reactions = query(fixture.debugElement, 'lcc-article-reactions');

        expect(reactions.injector.get(ArticleReactionsComponent).articleId()).toBe(
          mockArticle.id,
        );
      });
    });

    describe('while the article loads', () => {
      beforeEach(() => {
        store.setState({
          appState: mockAppState,
          articlesState: articlesInitialState,
          authState: mockAuthState,
          imagesState: mockImagesState,
        });
        fixture.detectChanges();
      });

      it('should render an article skeleton', () => {
        expect(query(fixture.debugElement, 'lcc-article-skeleton')).toBeTruthy();
        expect(query(fixture.debugElement, 'lcc-article')).toBeFalsy();
        expect(query(fixture.debugElement, 'lcc-load-failed')).toBeFalsy();
      });
    });

    describe("while the photos' details load", () => {
      beforeEach(() => {
        store.setState({
          appState: mockAppState,
          articlesState: mockArticlesState,
          authState: mockAuthState,
          imagesState: { ...mockImagesState, lastMetadataFetch: null },
        });
        fixture.detectChanges();
      });

      it('should hold the stored article back behind its skeleton', () => {
        expect(query(fixture.debugElement, 'lcc-article-skeleton')).toBeTruthy();
        expect(query(fixture.debugElement, 'lcc-article')).toBeFalsy();
      });
    });

    describe('when the article fails to load', () => {
      beforeEach(() => {
        store.setState({
          appState: mockAppState,
          articlesState: { ...articlesInitialState, failedLoads: ['article'] },
          authState: mockAuthState,
          imagesState: mockImagesState,
        });
        fixture.detectChanges();
      });

      it('should render a failure panel in place of the article', () => {
        expect(query(fixture.debugElement, 'lcc-load-failed')).toBeTruthy();
        expect(query(fixture.debugElement, 'lcc-article-skeleton')).toBeFalsy();
        expect(query(fixture.debugElement, 'lcc-article')).toBeFalsy();
      });

      it('should fetch the article again on retry', () => {
        query(fixture.debugElement, 'lcc-load-failed').triggerEventHandler('retry');

        expect(dispatchSpy).toHaveBeenCalledWith(
          ArticlesActions.fetchArticleRequested({ articleId: mockArticle.id }),
        );
      });
    });

    describe('when a stored article fails to refresh', () => {
      it('should keep showing the article', () => {
        store.setState({
          appState: mockAppState,
          articlesState: {
            ...mockArticlesState,
            failedLoads: ['article'],
          },
          authState: mockAuthState,
          imagesState: mockImagesState,
        });
        fixture.detectChanges();

        expect(query(fixture.debugElement, 'lcc-article')).toBeTruthy();
        expect(query(fixture.debugElement, 'lcc-load-failed')).toBeFalsy();
      });
    });
  });
});
