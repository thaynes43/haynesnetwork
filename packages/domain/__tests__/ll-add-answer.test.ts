// OP1594 (DESIGN-056 D-05): what LazyLibrarian's `addBook&wait=1` answered, read the one way both callers read it.
import { describe, expect, it } from 'vitest';
import { readLlAddAnswer } from '../src/ll-add-answer';

describe('readLlAddAnswer', () => {
  it.each([
    ['true', 'added'],
    [' TRUE\n', 'added'],
    ['false', 'refused'],
    [' False \n', 'refused'],
    ['FALSE', 'refused'],
  ] as const)('reads %j as %s', (text, answer) => {
    expect(readLlAddAnswer(text)).toBe(answer);
  });
  // Anything else is unknown: only the snapshot can say whether the book was added. A quoted "false" was never a
  // refusal for the re-request pass, and still is not.
  it.each([
    '',
    'ok',
    'OK',
    '"false"',
    '"true"',
    'false.',
    '0',
    '{"success":false}',
    'Unknown book',
  ])('reads %j as unknown', (text) => {
    expect(readLlAddAnswer(text)).toBe('unknown');
  });
  it('reads a missing answer as unknown', () => {
    expect(readLlAddAnswer(undefined)).toBe('unknown');
    expect(readLlAddAnswer(null)).toBe('unknown');
  });
});
