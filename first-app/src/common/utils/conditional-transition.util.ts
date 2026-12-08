import { ConflictException } from '@nestjs/common';
import { ClientSession, Model, UpdateQuery } from 'mongoose';

export interface TransitionResult {
  matchedCount: number;
  modifiedCount: number;
  transitioned: boolean;
}

/**
 * Performs an atomic conditional state transition using `updateOne` with an
 * explicit expected-state filter. Returns whether the transition succeeded.
 */
export async function conditionalTransition<T>(
  model: Pick<Model<T>, 'updateOne'>,
  filter: Record<string, any>,
  update: UpdateQuery<T>,
  session?: ClientSession,
): Promise<TransitionResult> {
  const options = session ? { session } : undefined;
  const result = await model.updateOne(filter as any, update, options as any);
  const matchedCount = result?.matchedCount ?? 0;
  const modifiedCount = result?.modifiedCount ?? 0;
  return {
    matchedCount,
    modifiedCount,
    transitioned: matchedCount > 0 && modifiedCount > 0,
  };
}

/**
 * Performs an atomic conditional state transition and throws ConflictException
 * if the document was not in the expected state.
 */
export async function assertConditionalTransition<T>(
  model: Pick<Model<T>, 'updateOne'>,
  filter: Record<string, any>,
  update: UpdateQuery<T>,
  errorMessage = 'State transition conflict: document is no longer in the expected state',
  session?: ClientSession,
): Promise<TransitionResult> {
  const res = await conditionalTransition(model, filter, update, session);
  if (!res.transitioned) {
    throw new ConflictException(errorMessage);
  }
  return res;
}
