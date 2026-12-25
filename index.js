/**
 * DeepM8 Backend API Server
 * - OpenAI API proxy for secure token handling
 * - Socket.IO server for real-time multiplayer chess
 */

import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { OpenAI } from 'openai';
import {
  checkAvailability,
  setUsername,
  findByUserId,
  validateUsernameFormat
} from './username-store.js';
import { resolveAllowedOrigins, createOriginChecker, readOrigin } from './allowed-origins.js';

const app = express();
const httpServer = createServer(app);
const PORT = process.env.PORT || 3001;

// Allow-lists used to log errors. Anything not listed is logged as 'other', so
// SDK messages, key fragments, headers or request content can never reach logs.
const KNOWN_ERROR_CODES = new Set([
  'insufficient_quota', 'rate_limit_exceeded', 'invalid_api_key', 'model_not_found',
  'context_length_exceeded', 'invalid_request_error', 'server_error',
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'
]);
const KNOWN_ERROR_TYPES = new Set([
  'insufficient_quota', 'invalid_request_error', 'authentication_error',
  'permission_error', 'rate_limit_error', 'server_error', 'api_error'
]);

/**
 * Identifies the kind of error by class (instanceof), not by its `name`: the
 * OpenAI SDK does not set `name` on its error classes (it is always 'Error').
 * Order matters: subclasses must be checked before their parents. Returns only
 * controlled labels, never text taken from the error itself.
 */
function errorKind(error) {
  if (error instanceof OpenAI.APIConnectionTimeoutError) return 'APIConnectionTimeoutError';
  if (error instanceof OpenAI.APIConnectionError) return 'APIConnectionError';
  if (error instanceof OpenAI.APIUserAbortError) return 'APIUserAbortError';
  if (error instanceof OpenAI.APIError) return 'APIError';
  if (error instanceof TypeError) return 'TypeError';
  if (error instanceof RangeError) return 'RangeError';
  if (error instanceof SyntaxError) return 'SyntaxError';
  if (error instanceof Error) return 'Error';
  return 'other';
}

/**
 * Returns only controlled, non-sensitive metadata about an error.
 * The error object itself must never be logged or sent to clients.
 * `kind` comes from instanceof checks; text fields come from the allow-lists
 * above; HTTP status must be an integer between 100 and 599. Unknown values
 * become a generic label.
 */
function safeErrorMeta(error) {
  const allowed = (value, list) => {
    if (value === undefined || value === null) return undefined;
    return typeof value === 'string' && list.has(value) ? value : 'other';
  };
  const status = error?.status;
  return {
    kind: errorKind(error),
    status: status === undefined || status === null
      ? undefined
      : (Number.isInteger(status) && status >= 100 && status <= 599 ? status : 'other'),
    code: allowed(error?.code ?? error?.error?.code, KNOWN_ERROR_CODES),
    type: allowed(error?.type ?? error?.error?.type, KNOWN_ERROR_TYPES)
  };
}

// 🔒 OpenAI is optional at startup. The key is read only from the environment,
// is never logged and is never sent to clients. Without a non-empty key the
// client is not created and AI endpoints answer with a controlled 503.
function createOpenAIClient() {
  const apiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (!apiKey) return null;
  try {
    return new OpenAI({ apiKey, timeout: 30000, maxRetries: 1 });
  } catch (error) {
    console.error('❌ OpenAI client could not be initialised:', safeErrorMeta(error));
    return null;
  }
}

const openai = createOpenAIClient();

// ==================== ORIGINS (CORS + handshake) ====================
// Single source: ALLOWED_ORIGINS (see allowed-origins.js). Exact match, no wildcards, no default list and no
// fallback: a missing or invalid configuration denies every browser origin.
const allowedOrigins = resolveAllowedOrigins(process.env);
const isAllowedOrigin = createOriginChecker(allowedOrigins);
console.log(
  allowedOrigins.ok
    ? `ðŸ”’ Allowed origins: ${allowedOrigins.origins.length} configured`
    : `ðŸ”’ Allowed origins: NONE (${allowedOrigins.reason} ALLOWED_ORIGINS) - every browser origin is denied`
);

// Requests that carry an Origin header must come from an allowed origin; otherwise they are rejected BEFORE any handler.
// Requests WITHOUT an Origin header (curl, health probes, server-to-server) are not browser cross-origin requests, so they
// pass through; /health is public. Socket.IO handshakes are stricter (see allowRequest below).
app.use((req, res, next) => {
  const origin = readOrigin(req.headers);
  if (origin === undefined && !('origin' in req.headers)) return next();
  if (isAllowedOrigin(origin)) return next();
  return res.status(403).json({ error: 'Origin not allowed' });
});

// Express middleware (only reached with no Origin or an allowed Origin)
app.use(cors({
  origin: (origin, callback) => callback(null, origin === undefined ? false : isAllowedOrigin(origin)),
  credentials: true
}));
app.use(express.json({ limit: '10mb' }));

// Socket.IO server with CORS. The WebSocket handshake carries no CORS preflight, so allowRequest validates Origin itself:
// absent, 'null', malformed or unauthorized origins are refused. Transports are unchanged.
const io = new Server(httpServer, {
  cors: {
    origin: (origin, callback) => callback(null, origin === undefined ? false : isAllowedOrigin(origin)),
    methods: ['GET', 'POST'],
    credentials: true
  },
  allowRequest: (req, callback) => {
    callback(null, isAllowedOrigin(readOrigin(req.headers)));
  },
  transports: ['websocket', 'polling']
});

// ==================== MULTIPLAYER GAME STATE ====================
const matchmakingQueue = new Map(); // userId -> { socketId, userName, elo, timeControl, joinedAt }
const activeMatches = new Map();    // matchId -> { id, players: { white, black }, moves, startedAt }
const playerToMatch = new Map();    // socketId -> matchId

// ==================== SOCKET.IO EVENT HANDLERS ====================

io.on('connection', (socket) => {
  const { userId, userName } = socket.handshake.auth;
  console.log(`✅ Player connected: ${userName} (${socket.id})`);

  // Find Match
  socket.on('find-match', ({ playerElo, timeControl }, callback) => {
    console.log(`🔍 ${userName} searching for match (ELO: ${playerElo}, ${timeControl})`);

    // Check if already in a match
    if (playerToMatch.has(socket.id)) {
      callback({ success: false, error: 'Already in a match' });
      return;
    }

    // Try to find an opponent in queue
    let opponentEntry = null;
    for (const [opponentUserId, queueData] of matchmakingQueue.entries()) {
      if (queueData.timeControl === timeControl && Math.abs(queueData.elo - playerElo) <= 200) {
        opponentEntry = { userId: opponentUserId, ...queueData };
        matchmakingQueue.delete(opponentUserId);
        break;
      }
    }

    if (opponentEntry) {
      // Match found! Create game room
      const matchId = `match_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      const isWhite = Math.random() < 0.5;

      const match = {
        id: matchId,
        players: {
          white: isWhite ? { userId, userName, socketId: socket.id, elo: playerElo } : { userId: opponentEntry.userId, userName: opponentEntry.userName, socketId: opponentEntry.socketId, elo: opponentEntry.elo },
          black: isWhite ? { userId: opponentEntry.userId, userName: opponentEntry.userName, socketId: opponentEntry.socketId, elo: opponentEntry.elo } : { userId, userName, socketId: socket.id, elo: playerElo }
        },
        moves: [],
        startedAt: Date.now(),
        timeControl
      };

      activeMatches.set(matchId, match);
      playerToMatch.set(socket.id, matchId);
      playerToMatch.set(opponentEntry.socketId, matchId);

      // Join socket room
      socket.join(matchId);
      io.sockets.sockets.get(opponentEntry.socketId)?.join(matchId);

      console.log(`✨ Match created: ${matchId} (${match.players.white.userName} vs ${match.players.black.userName})`);

      // Notify both players
      io.to(matchId).emit('match-found', match);
      io.to(matchId).emit('game-start', match);

      callback({ success: true, match });
    } else {
      // No opponent found, add to queue
      matchmakingQueue.set(userId, {
        socketId: socket.id,
        userName,
        elo: playerElo,
        timeControl,
        joinedAt: Date.now()
      });

      console.log(`⏳ ${userName} added to queue. Queue size: ${matchmakingQueue.size}`);
      callback({ success: true, match: null });
    }
  });

  // Cancel Matchmaking
  socket.on('cancel-matchmaking', (callback) => {
    const { userId } = socket.handshake.auth;
    if (matchmakingQueue.has(userId)) {
      matchmakingQueue.delete(userId);
      console.log(`❌ ${userName} cancelled matchmaking`);
      callback({ success: true });
    } else {
      callback({ success: false, error: 'Not in matchmaking queue' });
    }
  });

  // Chess Move
  socket.on('chess-move', ({ matchId, move }) => {
    const match = activeMatches.get(matchId);
    if (!match) {
      console.error(`❌ Match ${matchId} not found`);
      return;
    }

    match.moves.push(move);
    console.log(`♟️  Move in ${matchId}: ${move.notation} (${match.moves.length} moves)`);

    // Broadcast to opponent only
    socket.to(matchId).emit('chess-move', move);
  });

  // Chat Message
  socket.on('chat-message', ({ matchId, message }) => {
    const match = activeMatches.get(matchId);
    if (!match) return;

    const chatMessage = {
      sender: userName,
      message,
      timestamp: Date.now()
    };

    io.to(matchId).emit('chat-message', chatMessage);
  });

  // Game End
  socket.on('game-end', ({ matchId, winner, reason }) => {
    const match = activeMatches.get(matchId);
    if (!match) return;

    console.log(`🏁 Game ended: ${matchId} - Winner: ${winner} (${reason})`);

    // Notify both players
    io.to(matchId).emit('game-end', { winner, reason });

    // Cleanup
    activeMatches.delete(matchId);
    playerToMatch.delete(socket.id);
    const opponentSocketId = winner === 'white' ? match.players.black.socketId : match.players.white.socketId;
    playerToMatch.delete(opponentSocketId);
  });

  // Leave Match
  socket.on('leave-match', ({ matchId }, callback) => {
    const match = activeMatches.get(matchId);
    if (!match) {
      callback({ success: false, error: 'Match not found' });
      return;
    }

    console.log(`👋 ${userName} left match ${matchId}`);

    // Notify opponent
    socket.to(matchId).emit('opponent-disconnected');

    // Cleanup
    socket.leave(matchId);
    playerToMatch.delete(socket.id);

    callback({ success: true });
  });

  // Disconnect
  socket.on('disconnect', (reason) => {
    console.log(`❌ ${userName} disconnected (${reason})`);

    // Remove from matchmaking queue
    const { userId } = socket.handshake.auth;
    matchmakingQueue.delete(userId);

    // Handle active match
    const matchId = playerToMatch.get(socket.id);
    if (matchId) {
      const match = activeMatches.get(matchId);
      if (match) {
        socket.to(matchId).emit('opponent-disconnected');
        console.log(`⚠️  ${userName} disconnected from active match ${matchId}`);
      }
      playerToMatch.delete(socket.id);
    }
  });
});

// ==================== HTTP ENDPOINTS ====================

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'DeepM8 Backend API',
    ai: openai ? 'enabled' : 'disabled',
    timestamp: new Date().toISOString()
  });
});

/**
 * POST /api/chat
 * Secure endpoint for OpenAI chat completions
 *
 * Body:
 * - messages: Array<{ role: 'system' | 'user' | 'assistant', content: string }>
 * - model: string (optional, default: 'gpt-4o-mini')
 * - temperature: number (optional, default: 0.7)
 * - maxTokens: number (optional, default: 1000)
 */
app.post('/api/chat', async (req, res) => {
  // OpenAI not configured: answer before reading or logging anything from the request
  if (!openai) {
    return res.status(503).json({
      error: 'AI service unavailable',
      code: 'AI_NOT_CONFIGURED',
      message: 'El asistente de IA no está disponible en este momento.'
    });
  }

  try {
    const {
      messages,
      model = 'gpt-4o-mini',
      temperature = 0.7,
      maxTokens = 1000
    } = req.body;

    // Enhanced validation
    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      console.error('❌ Validation failed: messages array is invalid');
      return res.status(400).json({
        error: 'Invalid request',
        message: 'messages array is required and must not be empty'
      });
    }

    // Validate each message has required fields
    const invalidMessages = messages.filter((msg, index) => {
      const isValid = msg &&
                      typeof msg === 'object' &&
                      msg.role &&
                      typeof msg.content === 'string' &&
                      msg.content.trim().length > 0;
      if (!isValid) {
        console.error(`❌ Invalid message at index ${index}`);
      }
      return !isValid;
    });

    if (invalidMessages.length > 0) {
      return res.status(400).json({
        error: 'Invalid request',
        message: 'All messages must have role and content (non-empty string)',
        details: `${invalidMessages.length} invalid message(s) found`
      });
    }

    // Rate limiting check (simple example - implement proper rate limiting in production)
    const messageCount = messages.length;
    if (messageCount > 50) {
      return res.status(429).json({
        error: 'Too many messages',
        message: 'Conversation too long. Please start a new chat.'
      });
    }

    // Client-provided values (model, temperature, maxTokens) are never logged
    console.log('🤖 Processing chat request:', {
      messageCount,
      timestamp: new Date().toISOString()
    });

    // Call OpenAI API
    const completion = await openai.chat.completions.create({
      model,
      messages: messages.map(msg => ({
        role: msg.role,
        content: String(msg.content).trim()
      })),
      temperature,
      max_tokens: maxTokens,
    });

    const response = {
      content: completion.choices[0]?.message?.content || '',
      model: completion.model,
      usage: {
        promptTokens: completion.usage?.prompt_tokens || 0,
        completionTokens: completion.usage?.completion_tokens || 0,
        totalTokens: completion.usage?.total_tokens || 0,
      }
    };

    console.log('✅ OpenAI response generated:', {
      contentLength: response.content.length,
      totalTokens: response.usage.totalTokens,
      timestamp: new Date().toISOString()
    });

    res.json(response);

  } catch (error) {
    // Log only safe, controlled metadata: never the error object or request content
    console.error('❌ Error calling OpenAI:', safeErrorMeta(error));

    const status = error?.status;
    const errorCode = error?.code ?? error?.error?.code;
    const errorType = error?.type ?? error?.error?.type;
    // Connection failures and timeouts (APIConnectionTimeoutError extends
    // APIConnectionError). Plain errors without an HTTP status are NOT treated as
    // connection errors: they may be internal programming defects.
    const isConnectionError = error instanceof OpenAI.APIConnectionError;

    // Authentication / permission problems with the configured key
    if (status === 401 || status === 403) {
      return res.status(503).json({
        error: 'AI service unavailable',
        code: 'AI_AUTH_ERROR',
        message: 'El asistente de IA no está disponible en este momento.'
      });
    }

    // Exhausted credits / quota: retrying will not help
    if (status === 429 && (errorCode === 'insufficient_quota' || errorType === 'insufficient_quota')) {
      return res.status(503).json({
        error: 'AI service unavailable',
        code: 'AI_QUOTA_EXCEEDED',
        message: 'El asistente de IA no está disponible en este momento.'
      });
    }

    // Normal rate limit
    if (status === 429) {
      return res.status(429).json({
        error: 'Rate limit exceeded',
        message: 'Too many requests. Please try again later.'
      });
    }

    if (status === 400) {
      return res.status(400).json({
        error: 'Invalid request',
        message: 'La solicitud al asistente de IA no es válida. Revisa el mensaje e inténtalo de nuevo.'
      });
    }

    // Connection errors, timeouts and 5xx responses from OpenAI
    if (isConnectionError || (typeof status === 'number' && status >= 500)) {
      return res.status(503).json({
        error: 'AI service unavailable',
        code: 'AI_UNAVAILABLE',
        message: 'El asistente de IA no está disponible en este momento.'
      });
    }

    // Generic error (no internal details are returned to the client)
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to process chat request'
    });
  }
});

/**
 * POST /api/users/check-username
 * Live uniqueness check (used by the frontend debounce).
 *
 * Body: { username: string, userId?: string }
 * Returns: { available: boolean, username?: string, reason?: string }
 */
app.post('/api/users/check-username', (req, res) => {
  const { username, userId } = req.body || {};
  if (typeof username !== 'string') {
    return res.status(400).json({
      available: false,
      error: 'Invalid request',
      message: 'username is required'
    });
  }

  const format = validateUsernameFormat(username);
  if (!format.ok) {
    return res.json({ available: false, reason: format.error });
  }

  const result = checkAvailability(username, userId);
  console.log(`📛 check-username "${String(username).trim()}" → available=${result.available}`);
  res.json({
    available: result.available,
    username: String(username).trim(),
    reason: result.reason
  });
});

/**
 * POST /api/users/set-username
 * Reserve a unique username for a user.
 *
 * Body: { userId: string, username: string }
 */
app.post('/api/users/set-username', (req, res) => {
  const { userId, username } = req.body || {};
  if (typeof userId !== 'string' || typeof username !== 'string') {
    return res.status(400).json({
      ok: false,
      error: 'Invalid request',
      message: 'userId and username are required'
    });
  }

  const result = setUsername(userId, username);
  if (!result.ok) {
    const taken = result.error && result.error.includes('en uso');
    return res.status(taken ? 409 : 400).json({
      ok: false,
      error: taken ? 'Username taken' : 'Invalid username',
      message: result.error
    });
  }

  console.log(`✅ Username set: ${result.record.username} (${userId})`);
  res.json({ ok: true, username: result.record.username, record: result.record });
});

/**
 * GET /api/users/username?userId=
 * Used after login to decide if the username step is still required.
 */
app.get('/api/users/username', (req, res) => {
  const userId = req.query.userId;
  if (!userId || typeof userId !== 'string') {
    return res.status(400).json({ error: 'userId query param is required' });
  }
  const record = findByUserId(userId);
  if (!record) {
    return res.json({ username: null });
  }
  res.json({ username: record.username, record });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: 'Not found',
    message: `Route ${req.method} ${req.path} not found`
  });
});

// Start server (use httpServer instead of app)
httpServer.listen(PORT, () => {
  console.log('🚀 DeepM8 Backend API Server');
  console.log(`📡 HTTP Server running on http://localhost:${PORT}`);
  console.log(`🔌 Socket.IO Server ready for multiplayer`);
  console.log(`🤖 AI assistant: ${openai ? 'enabled' : 'disabled (OpenAI not configured)'}`);
  console.log(`⏰ Started at: ${new Date().toISOString()}`);
  console.log('');
  console.log('Available endpoints:');
  console.log('  GET  /health                      - Health check');
  console.log('  POST /api/chat                    - Chat completions');
  console.log('  POST /api/users/check-username    - Username availability');
  console.log('  POST /api/users/set-username      - Reserve username');
  console.log('  GET  /api/users/username          - Lookup by userId');
  console.log('  WS   /socket.io                   - Multiplayer websocket');
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('🛑 SIGTERM received. Shutting down gracefully...');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('🛑 SIGINT received. Shutting down gracefully...');
  process.exit(0);
});
