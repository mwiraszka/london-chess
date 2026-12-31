import { SecurityContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DomSanitizer } from '@angular/platform-browser';

import { HighlightPipe } from './highlight.pipe';

describe('HighlightPipe', () => {
  let pipe: HighlightPipe;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [HighlightPipe] });
    pipe = TestBed.inject(HighlightPipe);
  });

  it('create an instance', () => {
    expect(pipe).toBeTruthy();
  });

  it('should return empty string for null or undefined values', () => {
    expect(pipe.transform(null, 'search')).toBe('');
    expect(pipe.transform(undefined, 'search')).toBe('');
  });

  it('should return original text when search query is empty or undefined', () => {
    expect(pipe.transform('Hello World', '')).toBe('Hello World');
    expect(pipe.transform('Hello World', '   ')).toBe('Hello World');
    expect(pipe.transform('Hello World', undefined)).toBe('Hello World');
  });

  it('should highlight matching text case-insensitively', () => {
    const result = pipe.transform('John Doe', 'john');
    expect(result).toBe('<mark class="lcc-search-highlight">John</mark> Doe');
  });

  it('should highlight multiple occurrences', () => {
    const result = pipe.transform('To be or not to be', 'to be');

    const firstMatch = '<mark class="lcc-search-highlight">To be</mark>';
    const secondMatch = '<mark class="lcc-search-highlight">to be</mark>';

    expect(result).toBe(`${firstMatch} or not ${secondMatch}`);
  });

  it('should handle special regex characters', () => {
    const result = pipe.transform('user@example.com', 'user@');
    expect(result).toBe('<mark class="lcc-search-highlight">user@</mark>example.com');
  });

  it('should highlight partial matches', () => {
    const result = pipe.transform('Johnson', 'john');
    expect(result).toBe('<mark class="lcc-search-highlight">John</mark>son');
  });

  it('should leave markup in the text for Angular to sanitize, keeping the highlight', () => {
    const result = pipe.transform('London<img src="x" onerror="alert(1)">', 'london');

    const rendered = TestBed.inject(DomSanitizer).sanitize(SecurityContext.HTML, result);

    expect(rendered).toContain('<mark class="lcc-search-highlight">London</mark>');
    expect(rendered).not.toContain('onerror');
  });
});
