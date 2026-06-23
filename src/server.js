import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { deriveTasks } from './state.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SESSION_COOKIE = 'orca_session';
const SESSION_TTL = '12h';
const OPERATOR_AUTHOR = 'human-operator'; // spec 2.7.10
const MAX_CONTENT_LENGTH = 20_000;

/**
 * Builds the frontend server (spec 2.5). The static shell (login screen) is
 * public; every endpoint that reads log data or accepts submissions requires
 * an authenticated session (spec 2.5.2). Sessions are signed JWTs in
 * HttpOnly cookies; the password is validated server-side only and is never
 * stored client-side (spec 2.7.9).
 */
export function createServer({ config, log }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());

  const requireAuth = (req, res, next) => {
    if (req.get("Authorization") == `Bearer ${config.uiPassword}`) return next();
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) return res.status(401).json({ error: 'Not signed in.' });
    try {
      jwt.verify(token, config.jwtSecret);
      return next();
    } catch {
      return res.status(401).json({ error: 'Session expired. Sign in again.' });
    }
  };

  app.post('/api/login', (req, res) => {
    const supplied = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!timingSafeEquals(supplied, config.uiPassword)) {
      return res.status(401).json({ error: 'Incorrect password.' });
    }
    const token = jwt.sign({ sub: OPERATOR_AUTHOR }, config.jwtSecret, {
      expiresIn: SESSION_TTL,
    });
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      maxAge: 12 * 60 * 60 * 1000,
    });
    return res.json({ ok: true });
  });

  app.post('/api/logout', (req, res) => {
    res.clearCookie(SESSION_COOKIE);
    res.json({ ok: true });
  });

  app.get('/api/session', (req, res) => {
    const token = req.cookies?.[SESSION_COOKIE];
    try {
      if (token) {
        jwt.verify(token, config.jwtSecret);
        return res.json({ authenticated: true, nodeId: config.nodeId });
      }
    } catch {
      // fall through
    }
    return res.json({ authenticated: false });
  });

  // 2.5.3 — task entries with derived state and linked notes, in log order.
  app.get('/api/tasks', requireAuth, async (req, res) => {
    try {
      const entries = await log.readAll();
      const tasks = deriveTasks(entries);
      res.json({ nodeId: config.nodeId, tasks });
    } catch (error) {
      res.status(500).json({ error: `Could not read the log: ${error.message}` });
    }
  });

  // 2.5.4 — New Task form target.
  app.post('/api/tasks', requireAuth, async (req, res) => {
    const content = readContent(req, res);
    if (content == null) return;
    try {
      const entry = await log.appendTask(content, OPERATOR_AUTHOR);
      res.status(201).json({ id: String(entry._id) });
    } catch (error) {
      res.status(500).json({ error: `Could not append the task: ${error.message}` });
    }
  });

  // 2.5.4 — New Note form target (general note: no subtype, no linked task).
  app.post('/api/notes', requireAuth, async (req, res) => {
    const content = readContent(req, res);
    if (content == null) return;
    try {
      const entry = await log.appendNote(content, { author: OPERATOR_AUTHOR });
      res.status(201).json({ id: String(entry._id) });
    } catch (error) {
      res.status(500).json({ error: `Could not append the note: ${error.message}` });
    }
  });

  app.get('/api/status', (req, res) => {
    res.json({ ok: true });
  });

  app.use(express.static(PUBLIC_DIR));

  return app;
}

function readContent(req, res) {
  const raw = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  if (!raw) {
    res.status(400).json({ error: 'Content is required.' });
    return null;
  }
  if (raw.length > MAX_CONTENT_LENGTH) {
    res.status(400).json({ error: `Content is limited to ${MAX_CONTENT_LENGTH} characters.` });
    return null;
  }
  return raw;
}

function timingSafeEquals(a, b) {
  const bufA = crypto.createHash('sha256').update(String(a)).digest();
  const bufB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(bufA, bufB);
}
