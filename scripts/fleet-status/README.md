# Fleet status

The fleet review lanes as two actions. Each repository's `fleet-status.yml` posts two commit
statuses on every pull request head, and a merge waits on both:

| context | green when |
|---|---|
| `fleet/verify` | the PR is docs, assets, `.github` config or a bot branch; or every check the base branch requires has passed at the head; or, where the base branch requires none, the `verified` label is on and askalf's latest `## Verification at <sha>` comment names the head. A fork PR is never verified by the label and comment: where nothing is required, the operator verifies and merges it. |
| `fleet/review` | Redline approved the head. On a code PR, Redline's deterministic low-risk approval is not a verdict, and a same-repo code PR waits on verification first. |

| piece | what it is |
|---|---|
| `actions/fleet-status` | runs `fleet-status.mjs` on the runner's own Node (a JavaScript action, no setup-node): lists the open PRs, reads each PR at the head through the REST API in two parallel rounds and posts what differs from the head's newest statuses, then reads again and corrects a stale overwrite (three passes at most). `all-open: true` does every open same-repo PR, the backfill. A run in the repository that names no PR does every open fork PR. |
| `actions/fleet-status-check` | runs `check.mjs` over a caller's `.github/workflows`, as that repository's `self-test` job. |
| `fleet-status.test.mjs` | the lane rules, and the CLI against a stubbed GitHub. |
| `check.test.mjs` | the checker over `test-fixtures/caller`, a caller that passes, and over copies with one thing broken each. |

## Why the status job may run for a fork

A fork's `pull_request` and `pull_request_review` events run the PR merge ref's workflow with a
read-only token, so they cannot post a status. The lanes reach a fork PR through the events that
run the default branch's workflow with a write token: `issue_comment` (a verification comment),
and `workflow_run` after a listed workflow finishes (the fork's CI, the review relay for a review,
or the verdict post). That is safe only because the job runs no PR code: its one step is this
action at a pinned commit, which checks out nothing. `check.mjs` holds every caller to that shape,
along with the job `if:` that keeps a fork's own `pull_request` events out.

## Which pull request a finished run was for

| the finished run | what its `workflow_run` event says | what the script computes |
|---|---|---|
| a same-repo PR's CI | this repository, and the PR in `pull_requests` | that PR |
| a fork PR's CI | the fork as `head_repository`, no `pull_requests` | the open PRs from that fork and branch |
| a fork PR's review relay | this repository as `head_repository`, the fork's branch name as `head_branch`, no `pull_requests` | every open fork PR |
| the verdict post (`Redline post`, itself on `workflow_run`) | this repository, the default branch, no `pull_requests` | every open fork PR |

A `pull_request_review` run is filed under the base repository even when the PR is a fork's, so
the fork cannot be told from its head repository; the empty `pull_requests` is what marks it (a
same-repo PR's review run lists the PR, and that PR's own review event already ran the job).

The verdict post is listed because the relay alone does not reach every fork PR. Where the
repository holds an outside contributor's workflow runs for approval, the relay's run waits for
someone to approve it, and until then a posted verdict moves no lane. The verdict post runs on the
default branch and waits for nobody, so the lanes follow Redline's review as soon as it is posted.
Neither run says which PR it was for, and there are few fork PRs open at a time, so the script
reads them all; a PR whose lanes are already right gets no post.

## One head, several pull requests

A commit status sits on the commit, not on a PR, so two open PRs at one head (the same branch tip
in two forks, or in a fork and this repository) show the same statuses, while Redline's reviews
belong to each PR. The script therefore reports heads. The PRs a run is for choose them, and each
pass lists the open PRs: before a head gets a status, every open PR at it is read, whichever of
them the run chose, and per lane the least favourable result stands, failure before pending before
success. No PR at a head shows a green lane that is not its own, and the order GitHub lists them
in decides nothing. When one of them cannot be read, the head gets no post. A PR at no head of the
run is never read.

A PR that leaves a head changes what the PRs still there show, so the head it left is computed as
well:

| the PR | how the run learns the head it left |
|---|---|
| is pushed to | the push event's `before`, passed as `former-head` |
| closes or merges | the run is for that PR, which is no longer open; it is looked up and the head it closed at is computed from the PRs still open there |
| moves while a run is between passes | the next pass lists the open PRs again and computes both the head it is at and the head it left |

Both events come through `pull_request_target`, which runs the default branch's workflow with a
write token for a fork's PR as for any other. A head no open PR is at gets nothing. A PR number
that names no pull request is GitHub's 404 and fails the run.

One head that cannot be read or posted to does not stop the others. A run for one named PR then
fails with that error; any other run names the PRs at that head and exits 1.

## A caller

```yaml
jobs:
  status:
    if: >-
      ...                      # the fork, comment and label rules; fleet-status-check reads them
    runs-on: ${{ github.repository == 'askalf/<repo>' && fromJSON('["self-hosted","fleet-status"]') || 'ubuntu-latest' }}
    permissions:
      contents: read
      pull-requests: read
      issues: read
      checks: read
      statuses: write
    steps:
      - uses: askalf/ci/actions/fleet-status@<sha>
        with:
          pr: ${{ github.event.pull_request.number || github.event.issue.number || github.event.workflow_run.pull_requests[0].number }}
          head-repo: ${{ github.event.workflow_run.head_repository.full_name }}
          head-branch: ${{ github.event.workflow_run.head_branch }}
          former-head: ${{ github.event.before }}
```

It runs on `pull_request` (opened, reopened, ready for review, labeled, unlabeled),
`pull_request_target` (a push and a close), `pull_request_review`, `issue_comment` and
`workflow_run`. A caller still on the earlier triggers, with pushes on `pull_request` and no
`pull_request_target`, is checked by the rules as they were until its pin has moved.

The `workflow_run` list names every workflow that runs on `pull_request` or
`pull_request_target`, so a required check finishing refreshes the lanes; the checker fails a list
that misses one. The home repository is read from the status job's `runs-on`, so the same check
passes in a fork repository. The status job runs on the repository's fleet status row (label
`fleet-status`), a read-tier runner that holds no exec slot, or on `<repo>-exec`; only
`fleet-status.yml` and `fleet-status-backfill.yml` may name `fleet-status`. Every other label is
one of GitHub's runners, `self-hosted`, or one that starts with the repository's name (`<repo>-exec`,
`<repo>-build`), and a job on a self-hosted label must keep forks and Dependabot off it. The checker reads workflows line by line, so it also
fails any line outside the plain YAML it reads (a quoted key, a value continued on the next line, a
flow mapping, an escape in a quoted string, an anchor or alias). Both actions are pinned by full sha and moved by the pin bump, like the Redline
workflows.
