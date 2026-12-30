// OP1593 (DESIGN-056 D-05) — what LazyLibrarian's `addBook&wait=1` answered, read one way for every caller that reads it
// (the list pass and the one re-request in ll-gone.ts). LazyLibrarian answers the JSON text `true` or `false`. It answers
// `false`, and logs nothing, when Google Books gave it no usable reply for the volume; for 30 seconds after any Google
// error but a 404 it does not ask Google at all. The answer is only a hint: whether the book is listed is for the
// snapshot read after the add to say, and a book that is listed goes on whatever the answer was.

/** `refused` is `false`; `added` is `true`; anything else (another text, nothing) is `unknown`. */
export type LlAddAnswer = 'added' | 'refused' | 'unknown';

export function readLlAddAnswer(text: unknown): LlAddAnswer {
  const answer = String(text ?? '')
    .trim()
    .toLowerCase();
  return answer === 'false' ? 'refused' : answer === 'true' ? 'added' : 'unknown';
}
