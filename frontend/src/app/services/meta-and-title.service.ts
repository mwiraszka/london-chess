import { DOCUMENT, Injectable, inject } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';

import { SITE_URL } from '@app/constants/site';

@Injectable({
  providedIn: 'root',
})
export class MetaAndTitleService {
  private readonly _document = inject<Document>(DOCUMENT);
  private readonly meta = inject(Meta);
  private readonly title = inject(Title);

  public updateTitle(title: string): void {
    if (title !== 'London Chess Club') {
      title = title.concat(' | LCC');
    }

    this.title.setTitle(title);
  }

  public updateDescription(content: string): void {
    this.meta.updateTag({ property: 'og:description', content });
    this.meta.updateTag({ name: 'description', content });
  }

  // Names the page's one address, leaving out the filters and drawers a link can carry
  public updateUrl(url: string): void {
    const pageUrl = `${SITE_URL}${url.split(/[?#]/)[0]}`;
    this.meta.updateTag({ property: 'og:url', content: pageUrl });

    let link = this._document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link) {
      link = this._document.createElement('link');
      link.rel = 'canonical';
      this._document.head.append(link);
    }
    link.href = pageUrl;
  }
}
