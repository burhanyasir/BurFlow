import { describe, it, expect } from 'vitest';
import { classifyMessageIntent } from '@conversation-engine/saas-core';

/**
 * dash2153: dashboard topic breakdown classified by raw substring, so
 * ordinary product/place words containing a keyword inflated the
 * wrong topic in the owner aggregate: coffee -> pricing ("fee"),
 * plants -> pricing ("plan"), costumes -> pricing ("cost"),
 * therapist -> features ("api"), tissues -> support ("issue"),
 * Facebook -> booking ("book"), locally -> booking ("call"),
 * buggies -> support ("bug"), demolition -> booking ("demo").
 * Keywords must match as words (common inflections kept), and the
 * forms visitors actually type — paid, sign-up, curly-apostrophe
 * can't — must still classify.
 */
describe('topic classification word boundaries (dash2153)', () => {
  it('does not classify by keyword substrings inside other words', () => {
    expect(classifyMessageIntent('Do you serve coffee?')).toBe('general');
    expect(classifyMessageIntent('Do you sell plants?')).toBe('general');
    expect(classifyMessageIntent('Do you sell costumes for kids?')).toBe('general');
    expect(classifyMessageIntent('I need a therapist')).toBe('general');
    expect(classifyMessageIntent('Do you sell tissues?')).toBe('general');
    expect(classifyMessageIntent('I saw you on Facebook')).toBe('general');
    expect(classifyMessageIntent('Are you locally owned?')).toBe('general');
    expect(classifyMessageIntent('Do you sell baby buggies?')).toBe('general');
    expect(classifyMessageIntent('Do you do demolition work?')).toBe('general');
  });

  it('keeps real keyword words and their inflections', () => {
    expect(classifyMessageIntent('What are your prices?')).toBe('pricing');
    expect(classifyMessageIntent('Anything cheaper?')).toBe('pricing');
    expect(classifyMessageIntent('Is there a delivery fee?')).toBe('pricing');
    expect(classifyMessageIntent('How much does it cost?')).toBe('pricing');
    expect(classifyMessageIntent('Does it support API integrations?')).toBe('features');
    expect(classifyMessageIntent('My widget is broken, help')).toBe('support');
    expect(classifyMessageIntent('I want to book a consultation')).toBe('booking');
    expect(classifyMessageIntent('Can I schedule appointments?')).toBe('booking');
    expect(classifyMessageIntent('Please call me back')).toBe('booking');
  });

  it('classifies the forms visitors actually type', () => {
    expect(classifyMessageIntent('I paid already, where is my order?')).toBe('pricing');
    expect(classifyMessageIntent('The sign-up page is blank')).toBe('booking');
    expect(classifyMessageIntent('I can’t log in')).toBe('support');
  });
});
