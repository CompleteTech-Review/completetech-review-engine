# Queue reference CI setup

The queue reference job pulls the pinned LocalStack image and starts an SQS-only container while frozen dependencies install and the actual API and worker dependency graphs build. The job waits for the background setup to finish before leaving the step, and fails if the pull, container start, install, or build fails. Pull and container start have timeouts. The following readiness check polls the loopback endpoint with a bounded retry count and request timeout. An always-run step removes the job's container, including after failures.

The real PostgreSQL, SQS, and Temporal integration remains required. Its 120-second visibility wait is intentional and is not shortened by this setup overlap. The Temporal archive and executable retain their exact SHA-256 verification.
