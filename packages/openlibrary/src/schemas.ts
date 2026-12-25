import { z } from 'zod';

export type BookSearchQuery =
  | { mode: 'any'; text: string }
  | { mode: 'title'; title: string; author?: string }
  | { mode: 'isbn'; isbn: string };

export const bookCandidateSchema = z.object({
  workKey: z.string().regex(/^OL\d+W$/),
  title: z.string(),
  authors: z.array(z.string()),
  firstPublishYear: z.number().int().nullable(),
  coverId: z.number().int().positive().nullable(),
  languages: z.array(z.string()),
  edition: z
    .object({
      key: z.string().regex(/^OL\d+M$/),
      title: z.string(),
      isbn13: z.string().nullable(),
      language: z.string().nullable(),
    })
    .nullable(),
});
export type BookCandidate = z.infer<typeof bookCandidateSchema>;

// Validate the envelope strictly and individual records independently: an odd edition or work
// must not discard its usable neighbours. Null optional upstream fields mean "not supplied".
export const searchEditionSchema = z.object({
  key: z.string().regex(/^(?:\/books\/)?OL\d+M$/),
  title: z.string().trim().min(1),
  isbn: z.array(z.string()).nullish(),
  language: z.array(z.string()).nullish(),
});
export const searchWorkSchema = z.object({
  key: z.string().regex(/^(?:\/works\/)?OL\d+W$/),
  title: z.string().trim().min(1),
  author_name: z.array(z.string()).nullish(),
  first_publish_year: z.number().int().nullish(),
  cover_i: z.number().int().nullish(),
  language: z.array(z.string()).nullish(),
  editions: z.unknown().optional(),
});
export const searchResponseSchema = z.object({ docs: z.array(z.unknown()) });
