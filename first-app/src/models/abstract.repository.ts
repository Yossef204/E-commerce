import {
  Model,
  QueryFilter,
  ProjectionType,
  QueryOptions,
  UpdateQuery,
  Types,
  SaveOptions,
  MongooseUpdateQueryOptions,
} from 'mongoose';

export abstract class AbstractRepo<T> {
  // تعريف المتغير كـ protected ليكون مرئياً في الكلاسات الفرعية
  protected readonly _model: Model<T>;

  constructor(model: Model<T>) {
    this._model = model;
  }

  public get model(): Model<T> {
    return this._model;
  }

  public async create(data: Partial<T>, options?: SaveOptions): Promise<T> {
    const doc = new this._model(data);
    return (await doc.save(options)) as unknown as T;
  }

  public async getOne(
    filter: QueryFilter<T>,
    projection?: ProjectionType<T>,
    options?: QueryOptions<T>,
  ): Promise<T | null> {
    return this._model.findOne(filter, projection, options).exec();
  }

  public async getAll(
    filter: QueryFilter<T>,
    projection?: ProjectionType<T>,
    options?: QueryOptions<T>,
  ): Promise<T[]> {
    return this._model.find(filter, projection, options).exec();
  }

  public async findManyByIds(
    ids: (string | Types.ObjectId)[],
    options?: QueryOptions<T>,
  ): Promise<T[]> {
    const validIds = ids
      .filter((id) => Boolean(id) && Types.ObjectId.isValid(id.toString()))
      .map((id) => new Types.ObjectId(id.toString()));
    if (validIds.length === 0) return [];
    return this._model.find({ _id: { $in: validIds } } as any, null, options).exec();
  }

  public async updateOne(
    filter: QueryFilter<T>,
    data: UpdateQuery<T>,
    options?: QueryOptions<T>,
  ): Promise<T | null> {
    const queryOptions: QueryOptions<T> = {
      ...options,
      returnDocument: 'after',
    };
    return this._model.findOneAndUpdate(filter, data, queryOptions).exec();
  }

  public async updateMany(
    filter: QueryFilter<T>,
    data: UpdateQuery<T>,
    options?: Parameters<Model<T>['updateMany']>[2],
  ) {
    return this._model.updateMany(filter, data, options).exec();
  }

  public async deleteOne(
    filter: QueryFilter<T>,
    options?: QueryOptions<T>,
  ): Promise<T | null> {
    return this._model.findOneAndDelete(filter, options).exec();
  }

  public async deleteMany(
    filter: QueryFilter<T>,
    options?: Parameters<Model<T>['deleteMany']>[1],
  ) {
    return this._model.deleteMany(filter, options).exec();
  }

  public async countDocuments(
    filter: QueryFilter<T> = {},
    options?: Parameters<Model<T>['countDocuments']>[1],
  ): Promise<number> {
    return this._model.countDocuments(filter, options).exec();
  }
}
