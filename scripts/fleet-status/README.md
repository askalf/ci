# Fleet status

The fleet review lanes as two actions. Each repository's `fleet-status.yml` posts two commit
statuses on every pull request head, and a merge waits on both:

| context | green when |
|---|---|
| `fleet/verify` | the PR is docs, assets, `.github` config or a bot branch; or every check the base branch requires has passed at the head; or, where the base branch requires none, the `verified` label is on and askalf's latest `## Verification at <sha>` comment names the head. A fork PR is never verified by the label and comment: where nothing is required, the operator verifies and merges it. |
| `fleet/review` | Redline approved the head. On a code PR, Redline's deterministic low-risk approval is not a verdict, and a same-repo code PR waits on verification first. |

When a code PR judged its required CI pending from what it read (the base's rules, the head's statuses and check runs), the head is eligible for a lookup of its check suites. A live run by commit skips it when a status list it failed to read keeps the head from being posted to; a dry run still looks. In a run by commit, a hold it sees is added to each of the head's PRs that waits on CI, and reaches the commit's status when the lane the head shares is that wait (another PR's wait, an operator verification say, can be the one shared). A run that computes each PR on its own decides each from its own lookup, and the last one posted stands. It reads them once per head per pass in a run by commit, after the head's other reads, and once per PR per pass in a run that computes each PR on its own. The run held to the request allowance (`ALL_OPEN` and `PER_COMMIT` both true) never reads them: it keeps a hold the head already names, and adds none. When GitHub Actions holds a workflow run there for a maintainer's approval (as GitHub can do for an outside contributor's pull request, depending on the repository's settings), `fleet/verify` adds that to its wait: `Waiting on required CI at <sha>; a workflow run there is held for a maintainer's approval`. It names the hold as seen, not as the reason a required check has not reported: a held suite can belong to another event, such as a review. `fleet/review` says nothing about the hold, since approving the runs is not what starts Redline. A verdict at the head and a verification exemption still decide the lanes as they would without it.

| piece | what it is |
|---|---|
| `actions/fleet-status` | runs `fleet-status.mjs` on the runner's own Node (a JavaScript action, no setup-node): reads the PR through the REST API in two parallel rounds and posts what differs from the head's newest statuses, then reads again and corrects a stale overwrite (three passes at most). By default each chosen PR is computed on its own, and a named run lists nothing. With `per-commit: 'true'` it lists the open PRs and reads every one at a head before posting there, so a green lane covers every PR sharing the commit. `all-open: true` is the backfill: every open same-repo PR, or with `per-commit` every open PR. A run in the repository that names no PR chooses every open fork PR. |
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
belong to each PR. With `per-commit: 'true'` the script therefore reports heads. The PRs a run is
for choose them, and each pass lists the open PRs: before a head gets a status, every open PR at it is read, whichever of
them the run chose, and per lane the least favourable result stands, failure before pending before
success. No PR at a head shows a green lane that is not its own, and the order GitHub lists them
in decides nothing. When one of them cannot be read, the head gets no post. A PR at no head of the
run is never read.

A PR that arrives at a head or leaves one changes what the PRs there show, so each such event has
to reach the job:

| the PR | what the run computes |
|---|---|
| opens or reopens | its head, from every open PR at it: an unreviewed PR at a commit that is green for another takes the review back to pending |
| is pushed to | its new head, and the head it left, which is the push event's `before`, passed as `former-head` |
| closes or merges | the head it closed at, from the PRs still open there: the run is for that PR, which is looked up when the list no longer holds it |
| moves while a run is between passes | the next pass lists the open PRs again and computes both the head it is at and the head it left |

All four events come through `pull_request_target`, which runs the default branch's workflow with
a write token for a fork's PR as for any other; a fork's own `pull_request` event cannot post. A
head no open PR is at gets nothing. A PR number that names no pull request is GitHub's 404 and
fails the run. A named PR that is open but in neither of two lists of the open PRs fails the run
as well, since what stands at its head cannot be told.

Those events are not a promise. GitHub can hold a `pull_request_target` run for approval, pass
one over, or lose a delivery, and a push heard only through a finished CI run carries no `before`
for the head left behind. So a per-commit caller also reconciles: its backfill is scheduled at
least hourly, over every open PR, a fork's included, and computes every head any of them is at.
The schedule is the interval between attempts, not a bound: GitHub can start a scheduled run late
or drop it, and a head is put right when a run reaches it, reads it and posts. Until then a PR
there can show a lane that is not its own.

The reconciliation is the one run sized by how many PRs are open, so it is the one held to the
token's hourly request allowance, which the status jobs that answer events share. A pass that
writes nothing, with every answer on one page, costs one list, two reads per base branch and six
per open PR; a long file list, review list or check list adds a request per further page, and a
pass that posts is followed by another pass over the heads it wrote, up to three.

The run learns the allowance from GitHub's answers, so its first request, a page of the list, is
sent before it knows the balance. From then on none of its requests is sent once the unspent
allowance is down to 40% of the hour's: not a further page, a read or a post, on any pass. The
run stops there and says how many heads of that pass were cut short or not started, or that the
list could not be read whole. A stop on its own exits 0, and it does not stand in for a failure.
What the run records as a failure, prints at its end and exits 1 for:

- a read of a PR's own details, files, reviews or comments that GitHub refused: each one refused
  among the four, which are sent together, against the head the PR was listed at;
- the status list of a head failing to read for a PR that is at that head when it is read, in
  which case nothing is posted there. A PR found at another commit than it was listed at has its
  status list read for that other commit, and a failure of it is not recorded against either;
- each post GitHub refused;
- on a correction pass, the list of open PRs failing to read. On the first pass that rejects the
  run instead, since nothing has been read yet.

A failure recorded for a head stays recorded whatever comes after it in the run: a stop in the
same batch, on a later PR of the head or on a later head, or a later failure. A run for one named
PR rejects with the first of them instead of printing the list.

Two reads are not on the list, and failing them does not itself fail the run. When what the base
branch requires cannot be read, the required checks are taken as not yet passed; when the check
runs cannot be read and the base requires some, likewise. The PR's own rules still decide what is
posted: a docs-only PR needs no verification either way, and where the base requires no checks
the label and the verification comment decide as they always do.

Other jobs spend the same allowance meanwhile, which the run sees only in the next answer it gets.

A head whose reads were cut short gets no post, whichever read the stop landed on. Before posting
a head's lanes the run checks there is room above the reserve for all of them and sends none
otherwise. That is a check before sending, not a transaction: the lanes are separate requests,
and if GitHub takes one and refuses another, one is left posted until a later pass or run.

The run keeps nothing from one time to the next, so each starts further round the heads, by the
golden ratio of their number: the ones a run did not reach come early in a run soon after. That
helps a head a run did not get to, not one too big to read: a head is read whole before it is
posted, at six requests a PR, so a single commit with more open PRs at it than fit above the
reserve (about a hundred, on a full hour's allowance) is cut short by every run and never posted
by the reconciliation. A run that answers an event is never stopped this way.

Every per-commit pass reads each PR at a head fresh, its labels and head included, and what a
base branch requires once for the pass; the next pass reads both again.

Lanes per commit are right only where those events are heard at all, so `per-commit` and the
triggers go together and `fleet-status-check` holds a caller to both or to neither. Everything
that writes the lanes in a repository reports the same way: the backfill passes `per-commit`
exactly when the status job does, and so must anything else that runs `fleet-status.mjs` there
(a refresh script sets `PER_COMMIT=true`). One writer computing each PR alone beside the others
would turn a head an unapproved PR shares green, with no event to put it back. Without
`per-commit` each PR is computed on its own, as it was: the last one computed stands at a shared
head, and no PR's lane waits on another PR's close that the caller would never hear. That is what
a caller still on the earlier triggers gets.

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
          per-commit: 'true'
          former-head: ${{ github.event.before }}
```

It runs on `pull_request` (ready for review, labeled, unlabeled), `pull_request_target` (opened,
reopened, closed, pushed to), `pull_request_review`, `issue_comment` and `workflow_run`, so each
event produces one job. A caller still on the earlier triggers, with a PR opening and being
pushed to on `pull_request` and no `pull_request_target`, is checked by the rules as they were
until its pin has moved, and passes neither `per-commit` nor `former-head`.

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
