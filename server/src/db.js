import mongoose from 'mongoose';

// Query-injection defence: every route validates input with zod (strings/numbers only),
// so user input can never carry query operators like { $gt: '' } into a filter.
mongoose.set('strictQuery', true);

/**
 * The database name in a MongoDB URI, or '' when there is none or it isn't a real name
 * (e.g. …mongodb.net/ , …mongodb.net/?x , or …mongodb.net/retryWrites=true&w=majority with the "?" missing).
 */
export const dbNameIn = (uri) => {
  const name = (String(uri).match(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/) || [])[1] || '';
  return /^[A-Za-z0-9_-]{1,63}$/.test(name) ? name : '';
};

export async function connectDb(uri) {
  // Without a valid database name MongoDB would use "test" (or a nonsense name), which may hold
  // another app's data: use MONGODB_DB, or "hms", instead.
  const opts = { serverSelectionTimeoutMS: 8000, ...(dbNameIn(uri) ? {} : { dbName: process.env.MONGODB_DB || 'hms' }) };
  await mongoose.connect(uri, opts);
  console.log(`MongoDB connected: ${mongoose.connection.name}`);
  return mongoose.connection;
}

export async function disconnectDb() {
  await mongoose.disconnect();
}
