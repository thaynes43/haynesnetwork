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

const editionSchema = z.object({
  key: z.string().regex(/^(?:\/books\/)?OL\d+M$/),
  title: z.string(),
  isbn: z.array(z.string()).optional(),
  language: z.array(z.string()).optional(),
});
export const searchResponseSchema = z.object({
  docs: z.array(
    z.object({
      key: z.string().regex(/^(?:\/works\/)?OL\d+W$/),
      title: z.string(),
      author_name: z.array(z.string()).optional(),
      first_publish_year: z.number().int().optional(),
      cover_i: z.number().int().optional(),
      language: z.array(z.string()).optional(),
      editions: z.object({ docs: z.array(editionSchema) }).optional(),
    }),
  ),
});
