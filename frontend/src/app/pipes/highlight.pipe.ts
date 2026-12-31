import { Pipe, PipeTransform } from '@angular/core';

/**
 * Highlight all occurrences of a search query in a piece of text. Returned as a plain string,
 * so Angular sanitizes it wherever it is bound as HTML.
 */
@Pipe({
  name: 'highlight',
})
export class HighlightPipe implements PipeTransform {
  transform(value?: string | null, searchQuery?: string): string {
    if (!value) {
      return '';
    }

    if (!searchQuery?.trim()) {
      return value;
    }

    // Escape special regex characters in the search query
    const escapedSearchQuery = searchQuery.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // Create a case-insensitive regex
    const regex = new RegExp(`(${escapedSearchQuery})`, 'gi');

    // Replace matches with highlighted spans
    return value.replace(regex, '<mark class="lcc-search-highlight">$1</mark>');
  }
}
