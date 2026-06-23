import { MongoClient, ObjectId } from 'mongodb';

/**
 * EventLog wraps the shared MongoDB collection of Agent Event Format (AEF)
 * entries. The log is append-only (spec 2.4): this module exposes only
 * insert and read operations, never updates or deletes.
 */
export class EventLog {
  constructor(config) {
    this.config = config;
    this.client = new MongoClient(config.mongoUrl);
    this.collection = null;
  }

  async connect() {
    await this.client.connect();
    this.collection = this.client
      .db(this.config.mongoDb)
      .collection(this.config.mongoCollection);
  }

  async close() {
    await this.client.close();
  }

  /**
   * Reads the entire log in insertion order. Entries are ordered by _id,
   * which for ObjectIds reflects insertion order.
   */
  async readAll() {
    return this.collection.find({}).sort({ _id: 1 }).toArray();
  }

  /**
   * Appends a raw AEF entry. `author` defaults to the node's identifier
   * (spec 2.3.1); operator submissions pass an explicit author.
   */
  async append({ content, tags, links, author }) {
    const normalizedLinks = (links ?? []).map((link) => ({
      ...link,
      target: tryObjectId(link.target),
    }));
    const entry = {
      content: String(content),
      properties: {
        ...(tags && tags.length > 0 ? { tags } : {}),
        ...(normalizedLinks.length > 0 ? { links: normalizedLinks } : {}),
        metadata: {
          author: author ?? this.config.nodeId,
          time: Date.now(),
        },
      },
    };
    const result = await this.collection.insertOne(entry);
    return { ...entry, _id: result.insertedId };
  }

  /** Appends a task entry. */
  async appendTask(content, author) {
    return this.append({ content, tags: ['orca-task', 'orca'], author });
  }

  /**
   * Appends a note entry. `subtype` is one of claim | completion | failure |
   * release, or null/undefined for a general note. `taskId` links the note
   * to a task entry when provided.
   */
  async appendNote(content, { subtype = null, taskId = null, author } = {}) {
    const tags = subtype ? ['orca-note', 'orca', subtype] : ['orca-note', 'orca'];
    const links = taskId ? [{ target: taskId }] : undefined;
    return this.append({ content, tags, links, author });
  }
}

/** Accepts either an ObjectId or its hex string form. */
export function toObjectId(value) {
  return value instanceof ObjectId ? value : new ObjectId(String(value));
}

/** Converts to ObjectId when possible, otherwise keeps the raw value. */
function tryObjectId(value) {
  try {
    return toObjectId(value);
  } catch {
    return value;
  }
}

/** Stable string form of an entry id, tolerant of non-ObjectId test data. */
export function idString(value) {
  return String(value);
}
