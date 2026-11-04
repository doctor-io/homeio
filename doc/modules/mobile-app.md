# Phone app

The Homeio phone app is closed source and developed apart from this repository.
It draws its own screens. The web UI has no phone layout: `/m` was removed in
v2.0.

## What it expects from the server

Neither side's tests can see the other, so a change here shows up as a dead
button on someone's phone. Keep these stable, or add a new route beside them.

| The app uses | For |
|---|---|
| `GET /api/health`, unauthenticated | Telling whether a server answers. Read with `no-cors`: only reachability counts |
| `POST /api/auth/login`, then `POST /api/v1/auth/login/totp` when `requiresTotp` | Sign-in. The session cookie stays in the phone's cookie store |
| `homeio://pair?server=<origin>&code=<code>` | The QR under Settings → Users and access |
| `GET /api/v1/settings/push` | The `ntfyUrl` and `ntfyTopic` the dispatcher publishes to |
| The `homeio-ping` tag from `push-service.ts` | A push with no content: the phone reads `GET /api/v1/notifications` for the text |

## Never break these

- `GET /api/v1/notifications` stays `no-store`. A cached copy means an alert that
  never appears, and a CDN in front of a self-hosted server is a normal setup.
- Push text is published by whoever knows the topic, so the phone only displays it.
