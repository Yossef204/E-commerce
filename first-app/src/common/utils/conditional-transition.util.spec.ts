import { ConflictException } from '@nestjs/common';
import {
  conditionalTransition,
  assertConditionalTransition,
} from './conditional-transition.util';

describe('conditionalTransition', () => {
  it('returns transitioned: true when matchedCount and modifiedCount > 0', async () => {
    const model = {
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };
    const res = await conditionalTransition(
      model as any,
      { _id: '1', status: 'PENDING' } as any,
      { $set: { status: 'PROCESSING' } },
    );
    expect(res).toEqual({ matchedCount: 1, modifiedCount: 1, transitioned: true });
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: '1', status: 'PENDING' },
      { $set: { status: 'PROCESSING' } },
      undefined,
    );
  });

  it('returns transitioned: false when matchedCount is 0', async () => {
    const model = {
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 0, modifiedCount: 0 }),
    };
    const res = await conditionalTransition(
      model as any,
      { _id: '1', status: 'PENDING' } as any,
      { $set: { status: 'PROCESSING' } },
    );
    expect(res.transitioned).toBe(false);
  });

  it('assertConditionalTransition throws ConflictException when not transitioned', async () => {
    const model = {
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 0, modifiedCount: 0 }),
    };
    await expect(
      assertConditionalTransition(
        model as any,
        { _id: '1', status: 'PENDING' } as any,
        { $set: { status: 'PROCESSING' } },
        'Already processed',
      ),
    ).rejects.toThrow(ConflictException);
  });
});
