# Testing in AlgoSense

Jest discovers **26 test suites** in the backend. Of these, 21 are unit suites
and 5 are integration suites. The repository also contains two k6 scripts,
three saved performance reports and a command for manual MCP testing.

These counts describe the test files in the repository. Use the results of
a test run to see which tests passed, failed or were skipped.

## 1. Testing overview

| Type | Tools | What it checks |
| --- | --- | --- |
| Unit testing | Jest and ts-jest | Does one component behave correctly when its dependencies are simulated? |
| Integration testing | Jest, PostgreSQL and Redis | Does the code work with real data stores? |
| Database migration testing | Jest and node-pg-migrate | Can the database be created, upgraded and recovered after errors? |
| Load testing | Grafana k6 | How does the REST API respond as traffic increases? |
| Concurrency testing | k6 and Jest | What happens when multiple requests or operations overlap? |
| Stress testing | Saved k6 report | How did the system perform under a heavier workload? |
| Negative testing | Jest | Does the code handle invalid input and failures correctly? |
| Boundary testing | Jest | What happens at limits such as minimum and maximum scores? |
| Manual MCP testing | MCPJam Inspector | Can a client connect, discover tools and view their output? |
| Static type checking | TypeScript | Does the source code meet the project's type rules? |

Some categories overlap. For example, a Redis integration test can also check
concurrent operations. Negative and boundary cases appear within existing suites.

## 2. Unit testing and the AAA pattern

Unit tests isolate a piece of code by replacing dependencies with **mocks**.
A mock can return a chosen value, simulate a failure or record calls so the
test can check which actions took place.

| Layer | Suites | Examples |
| --- | ---: | --- |
| [User use cases](../src/use-cases/user/tests) | 7 | Registration, problem retrieval, submissions, settings and scoring |
| [Admin use cases](../src/use-cases/admin/tests) | 6 | Listing users, banning and unbanning users, updating and deleting problems |
| [Data access](../src/infrastructure/data-access/tests) | 6 | User, problem and submission database queries with a mocked database client |
| [Cache](../src/infrastructure/cache/tests) | 2 | Adaptive Redis cache and problem caching |
| **Total** | **21** | |

### Arrange, Act, Assert (AAA)

The unit tests use the **Arrange, Act, Assert (AAA)** pattern. Each phase
answers one question.

1. **Arrange** — What inputs and dependency responses does this test need?
2. **Act** — Which operation are we testing?
3. **Assert** — Did it return the expected result and call the right dependencies?

This shortened example comes from the [admin ban tests](../src/use-cases/admin/tests/toggleBanUser2.test.ts).
The suite sets up a mock user data access object (DAO) before each test.

```typescript
it('bans a user', async () => {
  // Arrange
  const foundUser = createUser({ banned: false })
  const updatedUser = createUser({ banned: true })
  findById.mockResolvedValueOnce(foundUser)
  toggleBanUserDAO.mockResolvedValueOnce(updatedUser)

  // Act
  const result = await toggleBanUser.call('user-123', true)

  // Assert
  expect(findById).toHaveBeenCalledWith('user-123')
  expect(toggleBanUserDAO).toHaveBeenCalledWith('user-123', true)
  expect(result).toBe(updatedUser)
})
```

The same pattern works for failures. If the user lookup fails, the test
checks that the use case reports an error and never calls the ban operation.
Other unit tests cover validation, score boundaries and error handling.

### Running unit tests

Run commands from the repository root. To run the unit suites without the
database and Redis integration suites, use the following command.

```sh
npm test -- --runInBand --testPathIgnorePatterns='\.integration\.test\.ts$'
```

To run just the suite used in the AAA example, use this command.

```sh
npm test -- --runTestsByPath src/use-cases/admin/tests/toggleBanUser2.test.ts
```

## 3. Integration testing

Integration tests use real PostgreSQL or Redis instances. **Use dedicated test
instances.** The DAO suites write and clean up sample rows, the migration suite
creates and drops temporary databases, and the Redis suite loads and replaces
Redis functions.

| Suite | What it checks |
| --- | --- |
| [UserDAO](../src/infrastructure/data-access/tests/userDAO.integration.test.ts) | User creation, retrieval, profile changes and scores |
| [ProblemDAO](../src/infrastructure/data-access/tests/problemDAO.integration.test.ts) | Problem storage, retrieval and queries |
| [SubmissionDAO](../src/infrastructure/data-access/tests/submissionDAO.integration.test.ts) | Saving submissions, retrieving history and reading scores |
| [Redis adaptive cache](../src/infrastructure/cache/tests/redisAdaptiveCache.integration.test.ts) | Cache behavior, eviction, expiration, invalidation and concurrent access |
| [Database migrations](../src/infrastructure/data-access/integration-tests/migrations.integration.test.ts) | Schema creation, upgrades, locking and rollback |

The three DAO suites use the application's configured PostgreSQL connection.
Point it at a prepared test database before running them. Two other suites
have separate settings and skip automatically when their setting is absent.

| Environment variable | Enables |
| --- | --- |
| `CACHE_REDIS_TEST_URL` | Adaptive cache integration tests against a dedicated Redis instance |
| `MIGRATIONS_TEST_DATABASE_URL` | Migration tests on an isolated PostgreSQL 18+ server with permission to create databases |

Once the test services are configured, run all Jest suites with `npm test`.
To list the discovered suites without executing them, run
`npm test -- --listTests --runInBand`.

## 4. Database migration testing

The migration suite checks how the schema changes over time. It covers the
following cases.

- Create a fresh database schema with UUID defaults, constraints and search indexes.
- Run migrations again and verify that previously applied steps are skipped.
- Adopt an existing schema and preserve its data while adding missing changes.
- Roll back schema changes and migration history after a failure, then retry.
- Reject a second migration runner while the first holds the database lock.
- Revert and reapply search indexes while protecting the initial schema.
- Run the installed migration command using environment settings.

See [migration test setup](database-migrations.md#verification) for the
connection settings and command to run this suite separately.

## 5. Load testing with Grafana k6

The [normal usage script](../src/infrastructure/api/express/load-tests/normalUsage.js)
models two groups of users. A **virtual user** is one simulated client. The
first group browses profiles, submission history and problems. The second
group submits solutions.

| Elapsed time | Stage duration | Browsing users at the end of the stage |
| --- | ---: | ---: |
| 0–30 seconds | 30 seconds | 100 |
| 30–90 seconds | 1 minute | 150 |
| 90–150 seconds | 1 minute | 300 |
| 150–180 seconds | 30 seconds | 0 |

The submission group runs 100 virtual users for the first two minutes.
Just before it stops, the browsing group has reached about 225 users. That
gives a combined target of **about 325 active users** at that point. The
browsing group reaches 300 users 30 seconds later. Actual concurrency can
vary while in-progress requests finish.

### Requests in the script

| Request | User action |
| --- | --- |
| `GET /user/profile` | View a profile |
| `GET /user/submissions` | View submission history |
| `GET /problem/all` | List problems. The current API expects `POST` here. |
| `GET /problem/byId/:id` | Read a problem by ID |
| `GET /problem/bySlug/:slug` | Read a problem by its URL slug |
| `POST /user/submitSolution` | Submit a solution for evaluation |

The script checks for HTTP 200 responses. A successful submission request
confirms the API accepted the job. Checking the final evaluation requires a
separate request for the result.

### Before running k6

The scripts need updates to exercise the current protected routes successfully.

- The normal usage script leaves `accessKeys` undefined and the concurrency
  script has an empty token. Both scripts assume bearer-token authentication.
  The [session middleware](../src/infrastructure/api/express/middlewares/auth/sessionAuth.ts)
  requires an authenticated session.
- For POST requests, the [CSRF middleware](../src/infrastructure/api/express/middlewares/auth/csrfProtection.ts)
  also checks the configured frontend origin and the `X-CSRF-Protection: 1` header.
- The [problem routes](../src/infrastructure/api/express/routes/problem.ts)
  register `POST /problem/all`. The test database must also contain the problem
  ID and slug used by the scripts.

Setting `LOAD_TEST=true` for the API disables MCP. Setting it for the worker
uses simulated AI responses, so performance measurements in that mode exclude
live OpenRouter latency.

## 6. Concurrency testing

The [concurrency script](../src/infrastructure/api/express/load-tests/concurrency.js)
configures 100 virtual users to send one submission request each using the
same account and problem. That produces a burst of 100 attempted submissions.

The scenario can help investigate simultaneous requests, queue behavior and
database updates that interfere with one another. The script sends requests
without checking final scores or submission states. Inspect those records
separately when investigating data consistency.

Jest also checks concurrency in two integration suites. The Redis tests run
overlapping operations from multiple clients. The migration tests check that
two migration runners cannot modify the schema at the same time.

## 7. Stress testing and saved performance reports

The repository includes three HTML reports from earlier k6 runs.

| Report | Workload |
| --- | --- |
| [Normal usage](../load-test-reports/normalUsage-report-with-job-queue.html) | Browsing and submission traffic |
| [Concurrency](../load-test-reports/concurrency-report-with-job-queue.html) | Simultaneous submission requests |
| [Stress](../load-test-reports/stressUsage-report-with-job-queue.html) | Heavier traffic |

The repository contains the stress report but no separate stress-test script.
These reports describe previous runs. Their measurements depend on the
application version, infrastructure and workload used at the time.

## 8. Cache-specific testing

The [cache tests](../src/infrastructure/cache/tests) check that the adaptive
cache returns the right values and keeps its internal records consistent.
They cover the following behaviors.

- **Lookups.** Distinguish a cache hit, a missing key and a stored null value.
- **Expiration.** Check when entries expire and when a read renews their
  time to live (TTL).
- **Eviction.** Check which entries leave the cache based on how recently or
  frequently they were used, and how space shifts between the two groups.
- **Invalidation.** Prevent an older read from putting stale data back into
  the cache after an update.
- **Concurrent access.** Check capacity limits and internal records while
  multiple clients read, write and invalidate entries.
- **Isolation.** Verify that clearing one cache leaves unrelated caches intact.
- **Lua functions.** Reject malformed requests before they change Redis data.

See the [adaptive cache overview](ARFC-cache-intro.md) for the caching strategy.

## 9. Manual MCP testing

Start the backend with MCP enabled and build the HTML resources. Then launch
MCPJam Inspector from another terminal.

```sh
npm run build-mcp-resources
npm run dev
```

```sh
npm run test-mcp
```

Use the inspector to connect to the MCP server, authenticate, discover tools,
run them with sample inputs and inspect their responses. Check that interactive
HTML resources display the expected data. The inspector command opens a manual
testing tool and leaves the checks to the person using it.

## 10. Static type checking

Run the TypeScript compiler without generating JavaScript files.

```sh
npx tsc --noEmit
```

The [TypeScript configuration](../tsconfig.json) uses strict checks for backend
source files. It excludes test files, the root Vite configuration and build
scripts. Run Jest separately to check the tests.

## 11. How the testing tools fit together

```mermaid
flowchart TD
    Root["AlgoSense testing"] --> Jest["Automated tests with Jest"]
    Root --> K6["Performance testing with k6"]
    Root --> Manual["Manual MCP testing"]
    Root --> Static["Static checks"]

    Jest --> Unit["21 unit suites using AAA"]
    Jest --> Integration["5 integration suites"]
    Unit --> Users["7 user suites"]
    Unit --> Admin["6 admin suites"]
    Unit --> DAO["6 data access suites"]
    Unit --> Cache["2 cache suites"]
    Integration --> PG["3 PostgreSQL DAO suites"]
    Integration --> Redis["1 Redis cache suite"]
    Integration --> Migration["1 migration suite"]

    K6 --> Load["Normal usage script"]
    K6 --> Burst["Concurrency script"]
    K6 --> Stress["Saved stress report"]
    Manual --> Inspector["MCPJam Inspector"]
    Static --> TS["TypeScript compiler"]

    classDef functional fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef performance fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef manual fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef staticCheck fill:#f3e8ff,stroke:#9333ea,color:#581c87
    class Jest,Unit,Integration,Users,Admin,DAO,Cache,PG,Redis,Migration functional
    class K6,Load,Burst,Stress performance
    class Manual,Inspector manual
    class Static,TS staticCheck
```

## 12. Current gaps

Some unit suites still import `User` or `Problem` as default exports. The
entity files now use named exports, so Jest can discover those suites even
when they fail to load. The [submission tests](../src/use-cases/user/tests/submitSolution.test.ts)
also describe an earlier workflow where the API evaluated solutions directly.
The [current workflow](job-queuing-architecture.md) delegates evaluation to a
BullMQ worker.

| Area | Current coverage gap |
| --- | --- |
| End-to-end API testing | No dedicated suite follows a request through the API, queue, worker and final result. |
| BullMQ worker integration | No dedicated suite exercises the worker against a live queue. |
| Authentication and authorization | No dedicated suite for sessions, permissions and rejected requests. |
| Security testing | No dedicated security test suite. |
| Health probes | No dedicated suite for startup, liveness and readiness behavior. |
| Soak testing | No script for sustained traffic over a long period. |
| Chaos testing | No dedicated tests that deliberately interrupt running services. |
| MCP automation | The inspector supports manual testing. No automated MCP suite is included. |
| Coverage enforcement | The [Jest configuration](../jest.config.cjs) sets no minimum coverage threshold. |
| Continuous integration | No automated test workflow was found in the repository. |
