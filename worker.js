import { Container, getContainer } from '@cloudflare/containers';

// The Worker is a thin edge shim: it forwards every request — including the
// Socket.IO WebSocket upgrade — into the Node container running server.js.
export class EchoContainer extends Container {
  defaultPort = 8080;        // matches Dockerfile ENV PORT / server.js binding
  sleepAfter = '30m';        // sleep only when fully idle; active chambers keep
                             // pinging (Socket.IO ~5s) so they never go idle

  constructor(ctx, env) {
    super(ctx, env);
    // Forward Worker vars/secrets into the container as process.env.*
    this.envVars = {
      PORT: '8080',
      ALLOWED_ORIGIN:    env.ALLOWED_ORIGIN    ?? '',
      SPOTIFY_CLIENT_ID: env.SPOTIFY_CLIENT_ID ?? '',
      APPLE_TEAM_ID:     env.APPLE_TEAM_ID     ?? '',
      APPLE_KEY_ID:      env.APPLE_KEY_ID      ?? '',
      APPLE_PRIVATE_KEY: env.APPLE_PRIVATE_KEY ?? '',
    };
  }
}

export default {
  async fetch(request, env) {
    // Pin to ONE named instance so all chambers share the same in-memory state.
    // (Socket.IO has no cross-instance adapter here — never load-balance this.)
    return getContainer(env.ECHO, 'echo').fetch(request);
  },
};
