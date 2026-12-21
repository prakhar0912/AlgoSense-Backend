# AlgoSense Backend

**Practice explaining how you solve DSA problems.** AlgoSense lets users submit
written explanations of their approach to a data structures and algorithms
problem. AI evaluates the reasoning, identifies missing edge cases, and gives
feedback. A rating system tracks the user's progress across problems and topics.

```text
Choose a problem -> Write an explanation -> Submit -> Receive feedback and ratings
```

This repository contains the API, MCP server, evaluation worker, and the services
needed to run the backend locally. The
[React frontend](https://github.com/FRONTEND_OWNER/FRONTEND_REPOSITORY) runs separately.
<!-- Replace the frontend repository URL above when it is available. -->

## Features

- **ARFC cache:** An adaptive Redis cache that balances recently used and
  frequently used entries, remembers removed keys, and uses partition TTLs and
  generation tokens. [Read the short explanation](documentation/ARFC-cache-intro.md).
- **Redis-backed BullMQ queue:** Submissions enter a background job queue so
  requests do not wait for AI evaluation to finish. [How the queue works](documentation/job-queuing-architecture.md).
- **Asynchronous AI evaluation:** A separate worker evaluates explanations,
  checks approaches and edge cases, and saves feedback through OpenRouter.
- **OAuth 2.1 login pattern and RBAC:** Auth0 Authorization Code + PKCE and OpenID
  Connect, backend-managed HttpOnly session cookies, and role-based permissions.
- **Kubernetes architecture:** Separate Deployments let you scale the API and
  evaluation workers independently. [See the architecture diagrams](documentation/kubernetes-architecture.md).
- **ELO user ratings:** Global and topic-specific ratings evolve with performance,
  difficulty, and repeated attempts. [How the ELO ratings system works in Algosense](documentation/user-rating-system.md).
- **REST, MCP, and React interfaces:** Use the REST API from the separate
  [React frontend](https://github.com/FRONTEND_OWNER/FRONTEND_REPOSITORY), or use
  authenticated MCP tools and interactive views from a compatible MCP client.
- **Health probes:** Separate startup, liveness, and readiness endpoints for the
  API and worker help identify whether each process and its dependencies are ready.
- **Graceful shutdown:** API listeners, workers, database pools, and Redis
  connections are closed during process shutdown.
- **Global error handling:** The REST API returns JSON errors through a shared
  error handler, while MCP tools report failures through their own interface.
- **Fault tolerance:** Cache failures fall back to PostgreSQL, retryable jobs use
  exponential backoff, and rating updates are protected by database transactions. And other measures in, [How fault tolerance works](documentation/fault-tolerance.md).
- **Testing:** Jest unit and integration tests, k6 load and concurrency tests,
  and manual MCP checks with MCPJam Inspector. [Read the testing guide](documentation/testing.md).
- **Problem management:** Browse and search problems, manage users and problems
  through authorized admin routes, and retain submission history.
- **Automatic database migrations:** Fresh databases are initialized and pending
  schema changes run before the API and worker start.

## Get started with Docker Compose 🚀

This guide runs the backend using [compose.yaml](compose.yaml). Docker builds the
application, so you do not need to install Node.js, PostgreSQL, Redis, or build the
MCP resources manually. Kubernetes is not needed for this local setup.

### Prerequisites

1. **Install and start Docker for your operating system:**

   | OS | Installation guide |
   | --- | --- |
   | Windows | [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) |
   | macOS | [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/) |
   | Linux | [Docker Engine](https://docs.docker.com/engine/install/) and the [Compose plugin](https://docs.docker.com/compose/install/linux/) |

   Use Linux containers and an up-to-date Compose plugin. This project uses raw
   environment files, supported by Compose 2.30.0 and newer.
   [Docker environment-file documentation](https://docs.docker.com/compose/how-tos/environment-variables/set-environment-variables/).

2. **Have an Auth0 account.** Follow the [Auth0 setup guide](documentation/auth0-setup.md)
   when filling in your environment files below.
3. **Get an OpenRouter API key.** Sign in and [create a key](https://openrouter.ai/settings/keys).
   Your account must have access to the models used for evaluation.
   [OpenRouter quickstart](https://openrouter.ai/docs/quickstart).

Check that Docker is available:

```sh
docker --version
docker compose version
```

### 1. Clone the repository

```sh
git clone https://github.com/prakhar0912/AlgoSense-Backend.git
cd AlgoSense-Backend
```

Run all following commands from this directory.

### 2. Create your environment files

The [env/](env/) directory contains six `.example` files. Copy each one and remove
only the `.example` suffix. The commands below preserve files you already have.

<details>
<summary>Windows: PowerShell commands</summary>

```powershell
Get-ChildItem -Path env -Filter '.env.*.example' -File | ForEach-Object {
  $target = Join-Path $_.DirectoryName ($_.Name -replace '\.example$', '')
  if (-not (Test-Path -LiteralPath $target)) {
    Copy-Item -LiteralPath $_.FullName -Destination $target
  }
}
```

</details>

<details>
<summary>macOS / Linux: bash commands</summary>

```bash
for template in env/.env.*.example; do
  target="${template%.example}"
  if [ ! -e "$target" ]; then
    cp "$template" "$target"
  fi
done
```

</details>

Open the new files and complete these settings:

| File | What to set |
| --- | --- |
| `env/.env.database` | Keep the supplied local database/Redis settings and `NODE_ENV=development` |
| `env/.env.database.secrets` | Choose a nonempty `PGPASSWORD` for the local database |
| `env/.env.application` | Set `ISSUER_BASE_URL`, `AUDIENCE`, and `CLIENT_ID` using the [Auth0 guide](documentation/auth0-setup.md) |
| `env/.env.application.secrets` | Set Auth0 `CLIENT_SECRET` and your own random `SESSION_SECRET` of at least 32 characters |
| `env/.env.worker` | Keep the defaults, including `LOAD_TEST=false` |
| `env/.env.worker.secrets` | Set `OPEN_ROUTER_KEY` |

Keep the example localhost URLs and `LOAD_TEST=false` for this setup. Write raw
`KEY=value` entries without wrapping values in quotes. The real environment files
are ignored by Git; keep credentials out of commits.

### 3. Start the backend

```sh
docker compose config --quiet
```

If that command reports no errors, start the services:

```sh
docker compose up --build -d
```

The first build can take a few minutes. Compose starts PostgreSQL, the queue Redis,
and a separate ARFC Redis. It runs migrations before starting the API and worker.
The image build also compiles TypeScript and creates the MCP HTML resources, while
cache Redis loads its Lua Functions on startup.

### 4. Check that everything started

```sh
docker compose ps -a
docker compose logs --tail=100 migrate api worker redis-cache
```

The `migrate` service should finish with **exit code 0**. That is a successful
one-time task. The other services should remain running.

| What to check | Address |
| --- | --- |
| REST API | [http://localhost:3001](http://localhost:3001) |
| API readiness | [http://localhost:3001/readyz](http://localhost:3001/readyz) |
| Worker readiness | [http://localhost:3002/readyz](http://localhost:3002/readyz) |
| MCP endpoint | `http://localhost:3000/mcp` |

Readiness should return HTTP 200 once dependencies are ready. Docker health checks
for API/worker use liveness, so check `/readyz` as well. The MCP endpoint requires
an authenticated MCP client; opening it directly in a browser is not a login test.

### 5. Sign in and use the backend

Open [http://localhost:3001/auth/login](http://localhost:3001/auth/login) to sign in.
The backend redirects to your frontend after login. You can check the session in
the same browser at [http://localhost:3001/auth/session](http://localhost:3001/auth/session).

Start the [React frontend](https://github.com/FRONTEND_OWNER/FRONTEND_REPOSITORY)
separately using its own instructions. Its default local origin here is
`http://localhost:5173`. The [Auth0 guide](documentation/auth0-setup.md) also explains
browser requests and the additional setup needed for MCP.

A fresh database contains the schema but **no DSA problems**. Add problems through
the authorized admin API or your own data import before expecting a populated list.
See the [admin endpoint reference](README.md#administration-endpoints).

### Stop or restart

```sh
docker compose down
docker compose up -d
```

`down` stops the stack and preserves named database/queue volumes. Run
`docker compose up --build -d` again after changing backend code.

## If something does not work

| Symptom | First thing to check |
| --- | --- |
| Compose rejects `format: raw` | Update Docker Compose |
| API exits with a configuration error | Complete every required Auth0 value and secret in `env/` |
| Login returns a callback error | Match `http://localhost:3001/auth/callback` exactly in Auth0 |
| Login succeeds but routes deny access | Assign the user's role and enable permissions in access tokens |
| Login redirects to a page that does not load | Start the separate frontend or check `FRONTEND_ORIGIN` |
| AI evaluation fails | Check the worker logs, OpenRouter key, and model access |
| Port is already in use | Stop the conflicting local service before starting Compose |
| Migrations fail on an older database volume | Follow [existing-database adoption](documentation/database-migrations.md#existing-databases) |

For more detail, see [the full README](README.md), [ARFC documentation](documentation/ARFC-cache.md),
and [database migrations](documentation/database-migrations.md).
