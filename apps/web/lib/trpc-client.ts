import { createTRPCReact, type CreateTRPCReact } from '@trpc/react-query';
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@hnet/api';

export const trpc: CreateTRPCReact<AppRouter, unknown> = createTRPCReact<AppRouter>();

/** Server-inferred tRPC query/mutation output types (e.g. `RouterOutputs['metrics']['apps']`). */
export type RouterOutputs = inferRouterOutputs<AppRouter>;
/** Server-inferred tRPC query/mutation input types. */
export type RouterInputs = inferRouterInputs<AppRouter>;
