import { MongoClient } from 'mongodb';
import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

async function main() {
  const uri = process.env.DB_URL;
  if (!uri) throw new Error('DB_URL is missing');
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db();

  const indexes = await db.collection('paymentattempts').indexes();
  console.log('=== PAYMENT ATTEMPTS INDEXES ===');
  console.log(JSON.stringify(indexes, null, 2));

  await client.close();
}

main().catch(console.error);
