# BullMQ queue and jobs architecture in AlgoSense

AlgoSense uses **BullMQ and Redis to evaluate submissions in the background**.
When you submit a solution, the API saves your explanation in PostgreSQL, adds
an evaluation job to the queue and returns a submission ID. You can use that ID
to check the result later.

A worker picks up the job, asks an AI model for feedback and updates your
scores. The API can keep accepting requests while the worker does this work.

## 1. Architecture at a glance

```mermaid
flowchart TD
    Client["User via REST or MCP"] -->|Submit a solution| Validate

    subgraph Producer["Producer - API server"]
        Validate["Validate the submission"] --> Save["Save a pending submission"]
        Save --> Add["Add an evaluation job"]
    end

    Save --> DB[("PostgreSQL")]
    Add -->|Submission ID| Queue[("Redis - BullMQ evaluation queue")]
    Queue -->|Job accepted| Reply["API returns the submission ID to the user"]

    subgraph Workers["Consumers - background workers"]
        W1["Worker 1"]
        W2["Worker 2"]
    end

    Queue -->|One job| W1
    Queue -->|Another job| W2
    W1 --> Fetch
    W2 --> Fetch

    subgraph Process["Each worker follows these steps"]
        Fetch["Read submission and problem"] --> Evaluate["Evaluate the explanation"]
        Evaluate --> Score["Calculate scores and ratings"]
        Score --> Update["Save the results"]
    end

    DB --> Fetch
    Evaluate <-->|AI requests and feedback| AI["OpenRouter"]
    Update --> DB

    classDef api fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef queue fill:#fee2e2,stroke:#dc2626,color:#991b1b
    classDef worker fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef data fill:#fef3c7,stroke:#d97706,color:#78350f
    class Validate,Save,Add,Reply api
    class Queue queue
    class W1,W2,Fetch,Evaluate,Score,Update worker
    class DB data
```

## 2. Main components

Think of a restaurant. A waiter takes an order and sends an order slip to the
kitchen. The waiter can serve another customer while a chef prepares the meal.

| Component | Restaurant example | Role in AlgoSense |
| --- | --- | --- |
| Producer | Waiter | The API accepts submissions and creates jobs. |
| Job | Order slip | Identifies one submission to evaluate. |
| Queue | List of orders | Organizes jobs waiting for a worker. |
| Redis | Order tracking system | Keeps track of jobs, retries and rate limits. |
| Worker | Chef | Picks up a job and runs the evaluation. |
| PostgreSQL | Permanent order records | Stores explanations, problems, results and ratings. |
| OpenRouter | Outside specialist | Connects the worker to the AI model that reviews the explanation. |

The queue uses the Redis instance named `redis` in the Kubernetes examples.
A separate instance, `redis-cache`, holds copies of problem data. See the
[Kubernetes architecture](kubernetes-architecture.md) for how these fit together.

## 3. How the API creates a job

The API acts as the **producer**. After authentication, it takes five steps.

1. Validate the user ID, problem ID and submitted explanation.
2. Check that the problem exists.
3. Save the submission in PostgreSQL with status `pending`.
4. Add the submission ID to BullMQ.
5. Return the ID to the caller once BullMQ accepts the job.

The [submission use case](../src/use-cases/user/submitSolution.ts) creates the
job with this call.

```typescript
jobDetails = await this.evaluationQueue.addJob(
  'submission-evaluation-job',
  submissionData.id
)
```

### What a job contains

The [queue wrapper](../src/infrastructure/queue/bullmq/queue.ts) uses the
submission ID as both the BullMQ job ID and the job's data. Here is a
simplified example.

```json
{
  "id": "019abc12-3456-7890-abcd-123456789012",
  "name": "submission-evaluation-job",
  "data": "019abc12-3456-7890-abcd-123456789012"
}
```

Passing just the ID keeps each job small. The full explanation stays in
PostgreSQL, where the worker can fetch it when processing starts. If the API
tries to add the same ID again while BullMQ still has that job, BullMQ skips
the duplicate. Once BullMQ removes the job, the ID can be reused.

## 4. How the queue manages jobs

AlgoSense uses one [evaluation queue](../src/infrastructure/queue/bullmq/evaluationQueue.ts).
Redis tracks each job as it moves through the queue.

| Setting | Value |
| --- | --- |
| Queue name | `submission-evaluation-queue` |
| Job name | `submission-evaluation-job` |
| Storage | Redis |
| Job data and job ID | Submission ID |
| Ordinary attempts | 5, including the first attempt |
| Retry strategy | Exponential backoff |
| Initial retry delay | 5 seconds |

```mermaid
flowchart LR
    API["API server"] --> Waiting["Waiting"]
    Waiting -->|Worker claims job| Active["Active"]
    Active -->|Success| Completed["Completed"]
    Active -->|Temporary failure| Delayed["Delayed"]
    Delayed -->|Delay expires| Waiting
    Active -->|Provider rate limit| Waiting
    Active -->|Permanent error or retries exhausted| Failed["Failed"]

    style Waiting fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style Active fill:#fef3c7,stroke:#d97706,color:#78350f
    style Delayed fill:#f3e8ff,stroke:#9333ea,color:#581c87
    style Completed fill:#dcfce7,stroke:#16a34a,color:#14532d
    style Failed fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

| BullMQ state | Meaning |
| --- | --- |
| `waiting` | The job is waiting for a worker and permission to start. |
| `active` | A worker is processing the job. |
| `delayed` | The job is waiting for its retry delay to expire. |
| `completed` | The worker finished processing the job. |
| `failed` | A permanent error occurred or the job ran out of attempts. |

## 5. How workers evaluate submissions

Workers run as separate Node.js processes. Each [worker](../src/infrastructure/queue/bullmq/worker.ts)
takes jobs from the shared queue while its dependencies are healthy.

1. Read the submission ID from the job.
2. Change the submission status to `evaluating` and read the saved explanation.
   Only `pending` or `evaluating` submissions qualify. If no row qualifies, stop
   processing this job.
3. Load the problem from PostgreSQL.
4. Ask OpenRouter to evaluate the explanation and its coverage of edge cases.
5. Validate the AI response before using it to calculate scores.
6. Calculate the approach and edge-case scores.
7. Lock the user's record and calculate updated scores and global and
   topic-specific ELO ratings.
8. Save the completed submission, updated scores and recent submission history
   together.

```mermaid
flowchart TD
    Start["Read the submission ID"] --> Check{"Can the worker set the status to evaluating?"}
    Check -->|No eligible row| Skip["Finish without evaluating again"]
    Check -->|Yes| Read["Load the submission and problem"]
    Read --> AI["Request an evaluation from OpenRouter"]
    AI --> Validate["Validate the AI response"]
    Validate --> Scores["Calculate approach and edge-case scores"]

    subgraph Transaction["PostgreSQL transaction"]
        Lock["Lock the user record"] --> Ratings["Calculate updated scores and ratings"]
        Ratings --> Save["Save the completed submission"]
        Save --> Update["Update scores and recent submissions"]
    end

    Scores --> Lock
    Update --> Commit["Commit the transaction"]
    Commit --> Done["Job completed"]

    style Done fill:#dcfce7,stroke:#16a34a,color:#14532d
    style Skip fill:#fef3c7,stroke:#d97706,color:#78350f
    style AI fill:#f3e8ff,stroke:#9333ea,color:#581c87
```

## 6. Concurrency and rate limiting

**Concurrency** controls how many jobs a worker can handle at once.
**Rate limiting** controls how many jobs can start in a given period.

The [worker settings](../src/infrastructure/queue/bullmq/worker.ts) apply
both controls. Here are the relevant options.

```typescript
const workerOptions = {
  concurrency: 5,
  limiter: {
    max: 5,
    duration: 60_000,
  },
  maxStartedAttempts: 20
}
```

The [Kubernetes deployment](../k8s/application.example.yaml) runs two workers.
Each can handle five active jobs. The diagram shows their combined capacity.

```mermaid
flowchart TD
    Q["Shared BullMQ queue"] --> Limit["Up to 5 job starts per 60 seconds"]
    Limit --> A["Worker 1"]
    Limit --> B["Worker 2"]
    A --> SlotsA["Capacity for 5 active jobs"]
    B --> SlotsB["Capacity for 5 active jobs"]

    style Limit fill:#fef3c7,stroke:#d97706,color:#78350f
    style SlotsA fill:#dcfce7,stroke:#16a34a,color:#14532d
    style SlotsB fill:#dcfce7,stroke:#16a34a,color:#14532d
```

| Setting | Value |
| --- | ---: |
| Worker replicas in Kubernetes | 2 |
| Active jobs per worker | Up to 5 |
| Combined capacity | Up to 10 active jobs |
| Job starts across the entire queue | 5 per 60 seconds |
| Start limit for a single job, including rate-limited attempts | 20 |

For example, suppose ten submissions arrive together and the rate limit is
unused. Five jobs can start right away. The other five wait for the next
window, even if a worker has free capacity. If the first five jobs are still
running then, both groups can overlap.

One evaluation can make up to two [OpenRouter requests](../src/infrastructure/utils/logic/askGPT.ts).
The limiter counts job starts, so the number of AI requests can differ.

> The [worker guide](bullmq-worker.md#runtime-configuration) lists 10 job
> starts per minute. The current worker code sets the shared limit to **5**.

## 7. Automatic retries and exponential backoff

A network request can time out, PostgreSQL can briefly lose a connection, or
an AI response can fail validation. For these temporary failures, BullMQ waits
before trying again. Each delay doubles. This is called **exponential backoff**.

```mermaid
flowchart TD
    A["Attempt 1"] -->|Failure| B["Wait 5 seconds"]
    B --> C["Attempt 2"]
    C -->|Failure| D["Wait 10 seconds"]
    D --> E["Attempt 3"]
    E -->|Failure| F["Wait 20 seconds"]
    F --> G["Attempt 4"]
    G -->|Failure| H["Wait 40 seconds"]
    H --> I["Attempt 5"]
    I -->|Failure| Failed["Job permanently failed"]

    A -->|Success| Done["Job completed"]
    C -->|Success| Done
    E -->|Success| Done
    G -->|Success| Done
    I -->|Success| Done

    style Done fill:#dcfce7,stroke:#16a34a,color:#14532d
    style Failed fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

| Attempt | Configured delay before the attempt |
| --- | ---: |
| 1 | No retry delay |
| 2 | 5 seconds |
| 3 | 10 seconds |
| 4 | 20 seconds |
| 5 | 40 seconds |

The four delays add up to 75 seconds. Processing time, queue limits and
dependency outages can make the actual wait longer.

### Permanent failures

The worker uses BullMQ's `UnrecoverableError` to end retries when the problem
or user no longer exists, OpenRouter reports a permanent error, or the job
has been permanently cancelled.

### OpenRouter rate limits

If OpenRouter asks the worker to slow down, the worker applies a temporary
limit to the whole queue. It uses the provider's suggested delay, with a
minimum of one second and a default of 60 seconds when no delay is available.

BullMQ returns the job to the waiting queue without using one of its five
ordinary failure attempts. The worker separately counts how often the job
starts. If OpenRouter still reports a rate limit on the twentieth start, the
worker ends the job to prevent an endless loop.

## 8. Submission status in PostgreSQL

BullMQ tracks the work in Redis. PostgreSQL tracks the submission that the
user sees. For example, a job can be `delayed` in Redis while its submission
still says `evaluating` in PostgreSQL.

```mermaid
stateDiagram-v2
    [*] --> Pending: API saves the submission
    Pending --> Evaluating: Worker starts evaluation
    Evaluating --> Evaluating: Temporary failure and retry
    Evaluating --> Completed: Results saved
    Evaluating --> Failed: Permanent failure or retries exhausted
    Pending --> Failed: Permanent failure before evaluation
    Completed --> [*]
    Failed --> [*]
```

| Submission status | What it means for the user |
| --- | --- |
| `pending` | The API saved the submission and evaluation has yet to start. |
| `evaluating` | Evaluation has started and may be waiting for a retry. |
| `completed` | The worker saved the feedback and updated the ratings. |
| `failed` | The worker recorded that evaluation could not finish. |

The client can check the submission through the API using the ID it received
earlier. It needs no direct access to Redis.

## 9. Worker health checks and automatic recovery

The worker starts with automatic job consumption disabled. Its
[health probe](../src/infrastructure/health-probes/workerProbe.ts) checks
PostgreSQL and both Redis connections the worker uses to manage and wait for
jobs.

```mermaid
flowchart TD
    Start["Worker starts without taking jobs"] --> Check["Check PostgreSQL and Redis"]
    Check --> Healthy{"All checks passed?"}
    Healthy -->|Yes| Good{"Two consecutive successes?"}
    Healthy -->|No| Bad{"Three consecutive failures?"}
    Good -->|Yes| Resume["Start or resume if paused by the probe"]
    Bad -->|Yes| Pause["Pause new job consumption"]
    Good -->|No| Wait["Wait for the next check"]
    Bad -->|No| Wait
    Resume --> Wait
    Pause --> Wait
    Wait --> Check

    style Resume fill:#dcfce7,stroke:#16a34a,color:#14532d
    style Pause fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

| Setting | Value |
| --- | ---: |
| Dependency check interval | 5 seconds |
| Consecutive failures before pausing | 3 |
| Consecutive successes before starting or recovering | 2 |
| Default worker health server port | 3002 |

Pausing stops the worker from taking new jobs. Jobs already in progress can
continue. The probe can resume a worker it paused itself. A worker paused
manually stays paused until an operator resumes it.

## 10. Database transactions and concurrency protection

Suppose two workers finish evaluating different submissions from the same
user at nearly the same time. If both calculate a new rating from the same
starting value, the second update could overwrite the first.

To prevent this, the worker [locks the user's row](../src/infrastructure/data-access/userDAO.ts)
with `SELECT ... FOR UPDATE`. The worker waits for the AI response before
taking the lock. Other workers can still update the user's ratings during
that wait.

```mermaid
sequenceDiagram
    participant W1 as Worker 1
    participant DB as PostgreSQL
    participant W2 as Worker 2

    W1->>DB: Begin transaction and lock the user row
    W2->>DB: Begin transaction and request the same lock
    Note over W2,DB: Worker 2 waits for the lock
    W1->>DB: Save submission, ratings and recent history
    W1->>DB: Commit and release the lock
    DB-->>W2: Return the updated user row and grant the lock
    W2->>W2: Calculate ratings using the latest scores
    W2->>DB: Save submission, ratings and recent history
    W2->>DB: Commit and release the lock
```

The [database transaction](../src/infrastructure/data-access/client.ts) saves
the completed submission, user scores, global and topic-specific ELO ratings,
and the user's five most recent submissions together. If a write fails,
PostgreSQL rolls back all changes in that transaction.

## 11. Job retention and cleanup

BullMQ keeps finished job records in Redis for monitoring and troubleshooting.
The [queue configuration](../src/infrastructure/queue/bullmq/evaluationQueue.ts)
sets both age and count limits.

| Job type | Age limit | Maximum retained records |
| --- | ---: | ---: |
| Completed | 24 hours | 10,000 |
| Failed | 7 days | 10,000 |

BullMQ checks these limits as later jobs finish, so cleanup may happen after
the age limit. Removing a job record from Redis leaves the user's submission
history in PostgreSQL intact.

## 12. Project files

| File | Responsibility |
| --- | --- |
| [jobQueue.ts](../src/interfaces/jobQueue.ts) | Defines the queue interface used by the application. |
| [queue.ts](../src/infrastructure/queue/bullmq/queue.ts) | Wraps BullMQ and sets the job ID. |
| [evaluationQueue.ts](../src/infrastructure/queue/bullmq/evaluationQueue.ts) | Configures the Redis connection, retries and retention. |
| [submitSolution.ts](../src/use-cases/user/submitSolution.ts) | Saves a pending submission and adds its ID to the queue. |
| [worker.ts](../src/infrastructure/queue/bullmq/worker.ts) | Processes jobs, handles failures and updates ratings. |
| [workerProbe.ts](../src/infrastructure/health-probes/workerProbe.ts) | Checks dependencies and controls when workers take jobs. |
| [askGPT.ts](../src/infrastructure/utils/logic/askGPT.ts) | Sends requests to OpenRouter and handles provider responses. |
| [submissionDAO.ts](../src/infrastructure/data-access/submissionDAO.ts) | Reads submissions and updates their status and results. |
| [userDAO.ts](../src/infrastructure/data-access/userDAO.ts) | Locks user records and updates scores and recent submissions. |
| [client.ts](../src/infrastructure/data-access/client.ts) | Manages PostgreSQL connections and transactions. |

## 13. Benefits of this architecture

| Benefit | How AlgoSense achieves it |
| --- | --- |
| Faster API responses | The API returns a submission ID while evaluation runs in the background. |
| Independent scaling | API servers and workers can scale separately. |
| Fault tolerance | Workers retry temporary failures with increasing delays. |
| Traffic management | Redis holds jobs until a worker can take them. |
| Controlled AI usage | A shared rate limit controls how often evaluations start. |
| Consistent ratings | Transactions and row locks protect related updates. |
| Automatic recovery | Health checks pause and resume job processing when dependencies fail and recover. |
| Bounded job history | Age and count limits control how many finished jobs Redis keeps. |

## 14. Current limitations

- **A submission can get stuck in `pending`.** Saving the submission in
  PostgreSQL and adding its job to Redis are separate operations. If Redis
  rejects the job after the database write succeeds, the submission can be
  left without a job.
- **A failed job can leave an outdated submission status.** If PostgreSQL is
  unavailable when the worker tries to record a permanent failure, Redis can
  show a failed job while the user still sees `pending` or `evaluating`.
- **Queue Redis has no standby in the example deployment.** The
  [Kubernetes dependency example](../k8s/dependencies.example.yaml) runs a
  single queue Redis instance. An outage can interrupt job processing.
- **The rate limit is shared.** Adding workers increases the number of jobs
  that can run at once, but the queue still allows five starts per 60 seconds.

The [recovery proposals](painpoints.md) describe two possible improvements.
A **transactional outbox** would save a record of work to queue alongside the
submission, so another process could retry delivery to Redis.
A **reconciliation process** would periodically compare failed jobs in Redis with submission
statuses in PostgreSQL and repair missed updates.
