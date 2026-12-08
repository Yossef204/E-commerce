import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
const request = (supertest as any).default || supertest;
import { App } from 'supertest/types';
import {
  startIsolatedReplSet,
  stopIsolatedReplSet,
  createIsolatedTestApp,
} from './isolated-test-harness';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;
  let replset: MongoMemoryReplSet;

  beforeAll(async () => {
    const isolated = await startIsolatedReplSet();
    replset = isolated.replset;
    const testApp = await createIsolatedTestApp(isolated.uri);
    app = testApp.app;
  }, 60000);

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (replset) {
      await stopIsolatedReplSet(replset);
    }
  }, 30000);
});
