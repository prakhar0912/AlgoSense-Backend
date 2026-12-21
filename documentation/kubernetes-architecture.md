# Kubernetes architecture of AlgoSense

AlgoSense runs **three API pods** to handle requests and **two worker pods** to
evaluate submissions in the background. A pod is a running copy of the API or
worker. A Kubernetes **Deployment** keeps the requested number of copies running.

When you submit a solution, the API saves it, queues an evaluation job and
returns a submission ID. You can keep using the app while a worker asks the AI
for feedback. If evaluations start to pile up, you can add workers independently
of the API pods.

## 1. Architecture at a glance

The `algosense` namespace groups the project's Kubernetes resources together.
This diagram shows the setup with the optional Ingress and the bundled examples
for PostgreSQL and queue Redis. You can also run those two data stores outside
the cluster.

```mermaid
flowchart TD
    Web["React frontend"] -->|REST| Ingress
    Client["MCP client"] -->|MCP| Ingress

    subgraph Cluster["Kubernetes cluster"]
        subgraph Namespace["algosense namespace"]
            Ingress["Optional HTTPS Ingress"] --> Service["algosense-api Service"]
            Service -->|Routes to a ready pod| API["API Deployment<br/>3 pods running REST and MCP"]
            API <-->|Problem lookups| Cache[("redis-cache<br/>Temporary cache")]
            API <-->|Read and save data| DB[("PostgreSQL")]
            API -->|Queue submission ID| Queue[("redis<br/>BullMQ queue")]
            Queue -->|Evaluation jobs| Workers["Worker Deployment<br/>2 pods"]
            Workers <-->|Read submissions and save results| DB
            Migration["Migration Job"] -.->|Updates schema before rollout| DB
        end
    end

    API <-->|Authentication| Auth["Auth0"]
    Workers <-->|AI evaluation| AI["OpenRouter"]

    classDef api fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef worker fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef data fill:#fef3c7,stroke:#d97706,color:#78350f
    class API api
    class Workers worker
    class Cache,DB,Queue data
```

## 2. How requests reach the application

The optional **Ingress** routes HTTPS requests by hostname. The example uses
placeholder hostnames. To expose them publicly, you need an Ingress controller,
DNS records and a TLS certificate covering both names.

The **Service** named `algosense-api` gives the API pods one stable address
inside the cluster. It routes traffic to ready pods, even as Kubernetes replaces
individual pods and their addresses change.

| Example hostname | Interface | Service port | Port on the API pod |
| --- | --- | --- | --- |
| `api.algosense.example` | REST API | 80 | 3001 |
| `mcp.algosense.example` | MCP server | 3000 | 3000 |

Each **API pod** normally runs both servers. It handles authentication, problem
lookups, submissions, profiles and ratings. Load-testing mode disables MCP.

The **worker pods** pick up jobs from BullMQ, contact OpenRouter for feedback,
calculate scores and ELO ratings, and save the results. They need no public
endpoint because they get their work from the queue.

## 3. Why there are two Redis instances

| Component | What it stores | Storage in the Kubernetes examples |
| --- | --- | --- |
| PostgreSQL | Users, problems, submissions and ratings | Persistent volume |
| Queue Redis (`redis`) | BullMQ jobs and rate-limiting data | Persistent volume |
| Cache Redis (`redis-cache`) | Copies of frequently requested problem data | Temporary memory |

If the cache restarts, the API can read problems from PostgreSQL and rebuild the
cache as requests arrive. Losing a queued job could leave a submission waiting
for evaluation. Keeping the two Redis instances separate lets the cache restart
without clearing the queue.

The optional PostgreSQL and queue Redis examples each use a **StatefulSet**.
This lets a replacement pod reconnect to its existing storage. The cache uses a
single-pod Deployment and starts empty after a restart.

## 4. What happens when you submit a solution

```mermaid
sequenceDiagram
    actor User
    participant S as API Service
    participant A as API pod
    participant DB as PostgreSQL
    participant Q as Redis / BullMQ
    participant W as Worker pod
    participant AI as OpenRouter

    User->>S: Submit a solution
    S->>A: Route to a ready pod
    A->>DB: Save a pending submission
    DB-->>A: Return the submission ID
    A->>Q: Queue the ID for evaluation
    A-->>User: Return the submission ID

    Note over User,A: You can keep using the app

    W->>Q: Pick up the next job
    Q-->>W: Return the submission ID
    W->>DB: Load the submission and problem
    W->>AI: Request an evaluation
    AI-->>W: Return feedback
    W->>W: Calculate scores and ratings
    W->>DB: Save results, ratings and profile history together

    User->>S: Check the submission later
    S->>A: Route to a ready pod
    A->>DB: Fetch the submission
    DB-->>A: Return the current status and available results
    A-->>User: Show the status or feedback
```

Any ready API pod can handle the follow-up request because all pods share
PostgreSQL. The worker saves the final results, ratings and profile history in
one database transaction. If any of those writes fail, PostgreSQL rolls them
back together.

## 5. How Kubernetes handles failures and updates

### Health checks

Kubernetes checks the API on port `3001` and each worker on port `3002`.

| Probe | Endpoint | What it checks |
| --- | --- | --- |
| Startup | `/startupz` | Has the process started listening? |
| Liveness | `/livez` | Can the process respond? |
| Readiness | `/readyz` | Is the process ready to work, including its PostgreSQL and queue Redis connections? |

If an API pod loses its database connection and fails readiness checks, the
Service stops sending it new requests. A database outage alone does not fail
the liveness check, so Kubernetes can leave the process running while it waits
for the database to recover.

### Recovery

Kubernetes can restart a container that crashes or repeatedly fails its liveness
check. If a whole pod disappears, the Deployment brings the replica count back
to the desired number.

```mermaid
flowchart LR
    Healthy["3 ready API pods"] -->|One pod is lost| Reduced["2 ready pods serve traffic"]
    Reduced --> Starting["Replacement pod starts"]
    Starting -->|Passes readiness checks| Restored["3 ready API pods"]

    style Reduced fill:#fef3c7,stroke:#d97706,color:#78350f
    style Restored fill:#dcfce7,stroke:#16a34a,color:#14532d
```

### Rolling updates

During a release, Kubernetes replaces old pods gradually. The API can start
one extra pod before retiring an old one. The worker Deployment can take one
worker offline at a time and gives it up to two minutes to finish active jobs.

| Setting | API | Worker |
| --- | ---: | ---: |
| Desired replicas | 3 | 2 |
| Maximum extra pods during an update | 1 | 0 |
| Maximum unavailable pods during an update | 0 | 1 |
| Graceful shutdown period | 90 seconds | 120 seconds |

See [Fault tolerance](fault-tolerance.md) for more on retries, dependency
checks and graceful shutdown.

## 6. How the application is deployed

AlgoSense uses **Kustomize** to group Kubernetes configuration files into two
bundles. The root bundle sets up shared resources. The `k8s/` bundle deploys
the API and workers. A separate migration Job runs between them so the release
can stop if the database update fails.

```mermaid
flowchart TD
    Setup["1. Create the namespace, ConfigMaps, Secrets and cache"]
    Setup --> Data["Make PostgreSQL and queue Redis available"]
    Data --> Job["2. Run the database migration Job"]
    Job --> Check{"Did the migration succeed?"}
    Check -->|No| Stop["Stop the rollout and inspect the Job logs"]
    Check -->|Yes| Deploy["3. Apply the application bundle"]
    Deploy --> API["Roll out 3 API pods"]
    Deploy --> Workers["Roll out 2 worker pods"]
    API --> Ready["Verify both Deployments are ready"]
    Workers --> Ready

    style Ready fill:#dcfce7,stroke:#16a34a,color:#14532d
    style Stop fill:#fecaca,stroke:#dc2626,color:#991b1b
```

**ConfigMaps** hold settings such as database hostnames and ports. **Secrets**
hold credentials such as database passwords and API keys. The API receives
Auth0 credentials, and the workers receive the OpenRouter key.

The release process must explicitly wait for the migration Job to succeed
before applying the application bundle. See the
[release commands](../k8s/README.md#release-order-and-migrations) for the full
procedure.

## 7. Kubernetes configuration files

| File | What it defines |
| --- | --- |
| [Root kustomization.yaml](../kustomization.yaml) | Shared configuration, Secrets, namespace and cache resources |
| [namespace.yaml](../k8s/namespace.yaml) | The `algosense` namespace |
| [application.example.yaml](../k8s/application.example.yaml) | API and worker Deployments, the API Service and health probes |
| [dependencies.example.yaml](../k8s/dependencies.example.yaml) | Optional PostgreSQL and queue Redis with persistent storage |
| [redis-cache.yaml](../k8s/cache/redis-cache.yaml) | The separate cache and its network access rules |
| [ingress.example.yaml](../k8s/ingress.example.yaml) | Optional HTTPS routing for REST and MCP |
| [migrate.yaml](../k8s/jobs/migrate.yaml) | The one-time database migration Job |
| [Application kustomization.yaml](../k8s/kustomization.yaml) | API and worker resources and the deployment-time image patch |

## 8. Current limits

- **Fixed replica counts.** The manifests specify three API pods and two workers.
  There is no autoscaler to add more when traffic or the queue grows.
- **Single database and queue instances.** The optional examples run one
  PostgreSQL pod and one queue Redis pod. Persistent storage preserves data
  across pod replacements, but neither service has a standby ready to take over.
- **One cache pod.** A restart temporarily increases the number of problem reads
  that go to PostgreSQL while the cache fills up again.
- **External access requires setup.** Neither Kustomize bundle installs the
  example Ingress. The API Service is internal to the cluster.
