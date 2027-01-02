# askalf/ci

[![CI measured](https://img.shields.io/endpoint?url=https%3A%2F%2Fpitlane.askalf.org%2Fbadge.json)](https://pitlane.askalf.org/)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/askalf/ci/badge)](https://scorecard.dev/viewer/?uri=github.com/askalf/ci)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16411/badge)](https://www.bestpractices.dev/projects/16411)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

The gate every fix lands through: the reusable workflows and composite actions a pull request on
one of our public repositories has to pass before it lands.

**Redline, the review at its center, is an AI code review.** A model reads each ready pull request
with read-only tools and either approves it or requests changes, and every finding has to quote the
diff, the pull request text or a commit message it is about. The models are set on the runner host.
On our hosts, routine and deep reviews run on OpenAI models through a ChatGPT subscription:
`REDLINE_MODEL` reads routine pull requests and `REDLINE_DEEP_MODEL` reads large or sensitive ones,
and [the model bump](scripts/redline/README.md#the-model-bump-model-bumpmjs-and-redline-model-bumpyml)
proposes moving each to the newest model of its family, in a held pull request a person merges. Two paths have their own settings: a pull request that only moves Redline
pins is read on `REDLINE_PIN_MODEL`, and a review whose model the endpoint has parked or cannot
route moves to `REDLINE_FALLBACK_MODEL` when that is a model of the same family (any other model
error fails the review). A fallback of another family is never used. Which family reads a repository
is a choice: where a coding agent writes the pull requests, another vendor's model reads them, so
the reviewer does not share the author's blind spots. A parked model does not undo that choice: the
review fails, and a new run reads the pull request once its model is back. When a setting is unset,
the default in [`scripts/redline/review.mjs`](scripts/redline/review.mjs) applies: `claude-fable-5-1` for
`REDLINE_MODEL`, and `claude-opus-5-5` for the pin and fallback models. So a pull request that only
moves pins is read on Claude unless a host sets another model, and a host that reads on another
family has no fallback until it names one of that family.

**Who this is for.** The askalf repositories call it today. Another repository can call the review
on a GitHub-hosted runner with a model API key and a rubric of its own, and no runner host
([Without a runner host](#without-a-runner-host)), or run all of it on its own hosts:
[Who can use this](#who-can-use-this) lists what that needs and what a fork changes.

A calling repository's `.github/workflows/redline.yml`, in short ([Calling it](#calling-it) has the
details):

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
permissions: { actions: read, contents: read, pull-requests: read }
jobs:
  review:
    if: github.event.pull_request.draft == false && github.event.pull_request.head.repo.full_name == github.repository
    uses: askalf/ci/.github/workflows/redline-review.yml@<sha>
    with: { redline-ref: <sha>, runner-label: redline }
```

## Where this sits

One CI setup in three layers, and this repository is the gate.

| Layer | What it does | Where it lives |
|---|---|---|
| **pitlane runs it** | Self-hosted, ephemeral, non-root runners we run ourselves, one job each. Every job's queue wait, from GitHub creating it to a runner starting it, is measured, and the last 24 hours are published live against two targets: a median under 5 s and a p90 under 30 s. The badge above is that median. | [the proof page](https://pitlane.askalf.org/) and its [JSON](https://pitlane.askalf.org/stats.json); the runner code is private |
| **This repository gates it** | Redline, the AI code review every pull request has to pass. The caller runs it as a reusable workflow at one pinned commit, and the finished review is posted on the pull request as an approval or a request for changes. That posted review is what a merge waits on: a ruleset that requires an approving review lets the pull request merge only once its latest push is approved ([what this repository's ruleset requires](#what-holds-a-merge)). Beside it: the public-text check, the fleet statuses a merge waits on, and shared steps such as a checkout that retries. | here |
| **truecopy-action is the integrity gate inside it** | The gate that fails the build on a tampered skill. [@askalf/truecopy](https://www.npmjs.com/package/@askalf/truecopy) pins the exact bytes of each vetted tool definition in `truecopy.lock`, and the action fails the job when those bytes change or newer detection flags them. Here it pins the tools the reviewer, the fixer and the builder read. | [askalf/truecopy-action](https://github.com/askalf/truecopy-action); [`truecopy-gate.yml`](#the-truecopy-gate) here |

## Who can use this

These workflows are built for the askalf repositories, and the values in them that name ours are
inputs with ours as the defaults. An outside repository can call them as they are and pass its own
values in `with:`, or fork this repository and point its callers at the fork with `ci-repo`.
Either way it provides the rows below. In hosted mode the first four become one input and two
secrets ([Without a runner host](#without-a-runner-host)); the last three stay.

| What it needs | Why | Here |
|---|---|---|
| A self-hosted runner with the label the caller passes (`redline` above) | The review runs there and reads the prompt and credential files on that host | [pitlane](https://pitlane.askalf.org/) rows |
| A model endpoint | `review.mjs` sends its turns as Anthropic Messages API requests (`/v1/messages`) to `DARIO_URL` (default `http://127.0.0.1:3456`), with `DARIO_API_KEY` or a key socket | [dario](https://github.com/askalf/dario) |
| The prompt file | The reviewer's rubric is never committed: `REDLINE_PROMPT_FILE` names it on the host | [The prompts live on the host](#the-prompts-live-on-the-host) |
| The credential file | `REDLINE_ENV_FILE` holds the endpoint's address and key and the model settings | the same section |
| A reviewer account and its token | The review is posted as that account by `redline-post-verdict.yml`, on a GitHub-hosted runner, with the caller's `REDLINE_REVIEWER_TOKEN` secret, from its environment `redline-post` or the repository | `sprayberry-redline` |
| The post caller | The calling repository's `redline-post.yml` passes that secret | [Calling it](#calling-it) |
| A ruleset that requires approving reviews | The posted approvals are what let a pull request merge | [What holds a merge](#what-holds-a-merge) |

The inputs, each optional, with the value every askalf caller runs:

| Input | Reusable workflows | Default | What it is |
|---|---|---|---|
| `env-file` | redline-review.yml | `/etc/askalf/redline.env` | the host file with the endpoint's address and key and the model settings |
| `prompt-file` | redline-review.yml | `/etc/askalf/redline-prompt.md` | the host file with the reviewer's rubric |
| `env-file`, `prompt-file` | redline-fix-run.yml | `/etc/askalf/fix-exec.env`, `/etc/askalf/fix-prompt.md` | the same two for the fix lane |
| `env-file`, `prompt-file` | redline-build-run.yml | `/etc/askalf/fix-exec.env`, `/etc/askalf/build-prompt.md` | the fix lane's env file, which the build lane shares, and the builder's prompt |
| `reviewer-login` | redline-review.yml, redline-post-verdict.yml | `sprayberry-redline` | the account whose posted reviews are Redline's: the one the post caller's token posts as |
| `dispatch-actor` | redline-review.yml, redline-post-verdict.yml | `askalf` | the account whose dispatch of the caller's `redline.yml` on the default branch is trusted: its run is posted, and read as review history |
| `pin-file`, `pin-repo` | redline-review.yml | empty | a file of the calling repository that holds one full commit sha of another repository, and that repository as owner/name. A pull request that moves the pin is reviewed with the pinned repository's change between the two commits as context: its commits, whether the new pin is on that repository's default branch, and the patches. The caller passes the `pin-read-token` secret with them, a token that reads that repository and writes nowhere. Lines of the pinned repository can then appear in the caller's posted reviews |
| `ci-repo` | redline-review.yml, redline-post-verdict.yml, redline-fix-run.yml, redline-build-run.yml, public-text.yml | `askalf/ci` | where the scripts are fetched from; `redline-ref` must be a commit on its `main`, and the poster trusts a review run only if it called this repository's `redline-review.yml` |

A caller passes the same `reviewer-login` and the same `dispatch-actor` to the review and to the
post, and a fork passes its
own `ci-repo` to every workflow in that row. `uses:` takes no expression, so a fork's callers also name the fork
there. In the fork itself, the pin bump (`redline-pin-bump.yml`) runs once the repository variable
`REDLINE_CALLERS` lists its callers (space-separated owner/name; without it the bump runs in
askalf/ci only), on the runner labels in `REDLINE_PIN_BUMP_RUNS_ON` (a JSON list, default
`["self-hosted","ci-exec"]`), with a GitHub App of its own installed on its callers: its client id in the
variable `REDLINE_PIN_BUMP_CLIENT_ID` and its private key in the secret `REDLINE_PIN_BUMP_APP_KEY`. One value is still
fixed: the fleet statuses (`actions/fleet-status`) count `sprayberry-redline`'s reviews.

## Without a runner host

`redline-review.yml` has a hosted mode: the review job runs on a GitHub-hosted runner, and the two
files a runner host would carry come from the calling repository's secrets.
[docs/hosted-quickstart.md](docs/hosted-quickstart.md) is the whole setup in order, with both
workflow files to copy. In short, the caller passes `hosted-runner` in place of `runner-label`:

```yaml
jobs:
  review:
    if: github.event.pull_request.draft == false && github.event.pull_request.head.repo.full_name == github.repository
    uses: askalf/ci/.github/workflows/redline-review.yml@<sha>
    with:
      redline-ref: <sha>
      hosted-runner: ubuntu-latest
      model: <a model id the endpoint serves>
    secrets:
      model-api-key: ${{ secrets.REDLINE_MODEL_API_KEY }}
      reviewer-prompt: ${{ secrets.REDLINE_PROMPT }}
```

| Input or secret | Default | What it is |
|---|---|---|
| `hosted-runner` | none | the GitHub-hosted runner label; passing it turns hosted mode on, and `runner-label`, `env-file` and `prompt-file` are then not used |
| `model-url` | `https://api.anthropic.com` | the endpoint, which must answer Anthropic Messages API requests at `/v1/messages`; https only |
| `model` | the default in `review.mjs` | the model every review is read on |
| `deep-model` | none | the model for a large or sensitive pull request; unset, those are read on `model` |
| `model-api-key` (secret) | none, required in hosted mode | the endpoint's key, sent as `x-api-key` |
| `reviewer-prompt` (secret) | none, required in hosted mode | the rubric: the whole system prompt, your own text |

The job writes the key and the rubric to two owner-only files under the runner's temp directory and
`review.mjs` reads them as it reads a host's; nothing else in the review differs. No pin model and
no fallback model is set in hosted mode, so every review is read on `model` or `deep-model`.

### With a dario sidecar

A hosted review can be read through [dario](https://github.com/askalf/dario) on subscription
seats, in place of an API key. The caller passes a dario image and a dario lock service, and
no `model-api-key`:

```yaml
    with:
      redline-ref: <sha>
      hosted-runner: ubuntu-latest
      model: <a model id the seats serve>
      dario-image: ghcr.io/askalf/dario@sha256:<digest>
      dario-lock-url: https://<your lock service>
    secrets:
      dario-lock-token: ${{ secrets.REDLINE_DARIO_LOCK_TOKEN }}
      reviewer-prompt: ${{ secrets.REDLINE_PROMPT }}
```

| Input or secret | What it is |
|---|---|
| `dario-image` | the dario image, pinned by digest: it is handed the lock token, so a tag is refused |
| `dario-lock-url` | the dario lock service whose account registry holds the seats (dario's `docs/multi-instance.md`); https only |
| `dario-lock-token` (secret) | that service's bearer token |

The job starts the image on the runner, published on loopback only, with a key made for that run,
`DARIO_POOL_SHARED_ACCOUNTS=1` and `DARIO_POOL_SHARED_STATE=1`: dario starts with no accounts of
its own and takes its seats, and their rate-limit readings, from the registry. The job asks
dario's `/health` every 2 s, each try cut off at 3 s, and starts no try once a minute has passed;
it fails with the container's last lines if dario stopped or never answered. The container and its
volume are removed when the job ends. `model-url` is neither read nor checked.

**Use a registry made for this.** Whoever holds the lock token can use every seat in the registry
it opens, and here it is a repository secret. Run a second lock service with the one or two seats
hosted reviews may spend, and keep a main pool's token out of GitHub.

What to know before choosing it:

- **This repository ships no rubric.** The reviewer's prompt is never committed here, so
  `reviewer-prompt` is yours to write. The contract it writes against is public:
  [`scripts/redline/tools.json`](scripts/redline/tools.json) is every tool the model is given, and
  the review ends with one `redline_submit` call. A GitHub secret holds up to 48 KB.
  [askalf/redline-rubric](https://github.com/askalf/redline-rubric) is a starter written against
  that contract, to copy and edit; it is not the rubric our own repositories run.
- **The secrets are repository secrets.** On `pull_request` the job runs the workflow files of the
  pull request's own head, so anyone who can push a branch to the repository can write a workflow
  that reads them, as with any repository secret. Use a key made for this, with a spending limit,
  or a lock token for a registry made for this. A
  fork's pull request gets no secrets and is not reviewed on `pull_request`; a Dependabot pull
  request reads Dependabot secrets, so the two are set there as well or its review fails, saying so.
- **The post is unchanged.** The verdict still reaches the pull request through
  `redline-post.yml`, as the reviewer account, and a ruleset that requires an approving review is
  still what holds a merge ([Calling it](#calling-it), [What holds a merge](#what-holds-a-merge)).
- **Dispatch mode needs your account named.** A pull request that changes a workflow is not
  posted on from its own run; it is reviewed by a dispatch of `redline.yml` on the default branch
  (`gh workflow run redline.yml -f pr=<n> -f head=<sha>`). That run is trusted, by the post and as
  review history, only when the dispatch account started it: `askalf` by default, so pass your
  own login as `dispatch-actor` to the review and to the post. Nothing here dispatches for you;
  on our repositories the ops tick does.

## Words used here

- **Caller:** a repository's workflow that calls one of these reusable workflows at a pinned commit.
- **Fleet:** the askalf repositories that call these workflows. The fleet statuses are the
  `fleet/verify` and `fleet/review` commit statuses a merge there waits on.
- **Exec runner:** the self-hosted runner a repository's build and test jobs run on, and the fix
  and build lanes with them. The `redline` runner only reads pull requests.
- **Ops tick:** the scheduled job on our runner host that dispatches the fix lane and the
  dispatch-mode reviews, and pushes a verified fix to the pull request branch. It is not in this
  repository.
- **Pin bump:** the hourly pull request in each caller that moves its pins to a newer commit here.

## What is here

The mechanics and nothing else: no credential, no prompt. The repository is public because a public
repository can only call a public reusable workflow. A caller pins each workflow and action at one
full commit sha of `main`, so a change here reaches it only through a reviewed bump
([the pin bump](#the-pin-bump)).

| Called by other repositories | What it does |
|---|---|
| [`redline-review.yml`](.github/workflows/redline-review.yml) | Redline, the AI review: `scripts/redline/review.mjs` reads the pull request with read-only tools on the caller's runner and returns APPROVE or REQUEST_CHANGES; the job passes or fails with it, and the caller's post workflow posts the verdict as a review. |
| [`redline-fix-run.yml`](.github/workflows/redline-fix-run.yml) | The first-party answer to a REQUEST_CHANGES: `scripts/redline/fix.mjs` edits and tests the reviewed head on the caller's exec runner and uploads the fix as an artifact. Nothing in the job pushes or comments. |
| [`redline-build-run.yml`](.github/workflows/redline-build-run.yml) | A ticket turned into a change: `scripts/redline/build.mjs` does the fix lane's work in a checkout of a base commit, from a ticket's title and brief, and uploads one commit and its pull request description as an artifact. Nothing in the job pushes or opens a pull request, and the commit carries nothing under `.github/`: the build's write tool writes nothing there, and a change a command makes there in the checkout is left out of the commit. No repository calls it yet ([the build](scripts/redline/README.md#the-build-redline-build-runyml-and-buildmjs)). |
| [`redline-post-verdict.yml`](.github/workflows/redline-post-verdict.yml) | Posts a finished review run's verdict on its pull request as the reviewer account, on a GitHub-hosted runner; each reviewed repository calls it from its own `redline-post.yml`. |
| [`public-text.yml`](.github/workflows/public-text.yml) | Fails a pull request that overuses em or en dashes, or whose title, description or a commit message credits a model or an AI tool. It reads the pull request through the API and checks out none of its code. |
| [`actions/checkout-with-retry`](actions/checkout-with-retry/action.yml) | `actions/checkout` as up to three steps, so a job that starts before its runner's credential is in place still checks out. |
| [`actions/drift-report`](actions/drift-report/action.yml) | The report step of a drift watcher: one issue under a label, one bot pull request carrying the changed files, and the issue closed on a clean run. |
| [`actions/fleet-status`](actions/fleet-status/action.yml) | Posts the `fleet/verify` and `fleet/review` commit statuses a merge waits on; the lane rules are in [scripts/fleet-status/README.md](scripts/fleet-status/README.md). |
| [`actions/scorecard-publish-check`](actions/scorecard-publish-check/action.yml) | After a Scorecard run: checks that its result reached scorecard.dev, and dispatches Scorecard once more when it did not ([the Scorecard publish check](#the-scorecard-publish-check)). |
| [`actions/fleet-status-check`](actions/fleet-status-check/action.yml) | Checks a repository's fleet-status workflows, its self-hosted `runs-on` labels and its review relay, as that repository's self-test job. |
| [`actions/tree-tested`](actions/tree-tested/action.yml) | On a push to the default branch: says whether the pull request that merged it already passed this workflow, with every job and step, and ran this same job on exactly this tree, so the job can skip its build and test steps instead of running them twice. With `evidence: job`, this job and its steps are enough, for a workflow with a job that pull requests skip by design. Any doubt, or any read that fails, runs the job in full. |

| This repository's own | What it does |
|---|---|
| `redline.yml`, `redline-fix.yml`, `redline-post.yml` | This repository's callers of the review, the fix and the post, pinned and bumped like every other caller's. |
| `public-text-check.yml` | Runs `public-text.yml` on this repository's own pull requests, with the script fetched at the base commit. |
| `pr-description-footer.yml` | Takes the tool footer a cloud coding session's proxy appends off the end of this repository's own pull request descriptions (`scripts/pr-description-footer/strip.mjs`), for the numbers it is dispatched with. It runs on no pull request event and writes only to a pull request that is closed and ten minutes untouched: a description write cannot be made conditional on the text read. |
| `redline-pin-bump.yml` | Hourly, moves every caller's pins to the newest `main` commit that changed what a caller runs, one pull request per repository. |
| `redline-model-bump.yml` | Every six hours, proposes moving the review's model pins to the newest model of each family, in a held pull request on `redline/model-bump`. |
| `redline-self-test.yml` | The Redline, fix, build, public-text, drift-report, fleet-status, Scorecard, tree-tested, description-footer, model-bump and pin-bump tests on every pull request: a required check. |
| `checkout-with-retry-self-test.yml` | Proves the retry action on a runner: a healthy checkout, the retry paths through a stub, and the act path under act. |
| `fleet-status-self-test.yml` | Runs the two fleet-status actions from the checkout as a caller would, the status one as a dry run. |
| `redline-sidecar-self-test.yml` | Hosted mode's dario sidecar for real: the start step of `redline-review.yml` against the pinned dario image and a stand-in lock service, on a pull request that changes either, and weekly. |
| `scorecard-publish.yml` | This repository's caller of the Scorecard publish check, after each run of `scorecard.yml`. |
| `truecopy-gate.yml` | Verifies `truecopy.lock`, the pins on the reviewer's, the fixer's and the builder's tools, on every pull request and push to `main`. |

## Calling it

A repository's `.github/workflows/redline.yml` calls the review at one full commit sha of this
repository's `main`, and passes the same sha as `redline-ref`:

```yaml
permissions:
  actions: read
  contents: read
  pull-requests: read

jobs:
  review:
    if: github.event.pull_request.draft == false && github.event.pull_request.head.repo.full_name == github.repository
    uses: askalf/ci/.github/workflows/redline-review.yml@<sha>
    with:
      redline-ref: <sha>
      runner-label: redline
```

The two shas must be equal. GitHub gives a reusable workflow no way to learn its own commit, so the
workflow fetches `scripts/redline` at `redline-ref`, after checking that it is a full sha and a
commit on `main` here: a caller cannot point its review at a script from an unmerged branch. The
caller grants the review all three read permissions, since a called workflow gets no permission its
caller withholds and GitHub refuses to start one that asks for more; `actions: read` is for the fork
check, which lists the head's pull_request runs and their jobs.

A fork PR is reviewed only on a dispatch (`redline-review.yml`'s dispatch mode) and only after its
workflows have been let through the contributor gate: the head is fetched from the repository's own
pull ref, compared with the sha the dispatch named, and read with symlinks written as plain files;
nothing from it runs.

The fix caller, `redline-fix.yml`, has the same shape with `redline-fix-run.yml` and the
repository's exec runner label; `node scripts/redline/pin.mjs --caller <sha> <label>` prints it. The
public-text caller, `public-text.yml`, calls `public-text.yml` here the same way, with `redline-ref`
and no runner label: it runs on a GitHub-hosted runner.

## The prompts live on the host

The reviewer's rubric, the fixer's brief and the builder's prompt are never committed here. Each runner host carries them as
files, and the workflows hand the scripts their paths:

| file | read by | env | owner and mode |
|---|---|---|---|
| `/etc/askalf/redline-prompt.md` | `review.mjs` | `REDLINE_PROMPT_FILE` | readable by the account that runs the `redline` runner |
| `/etc/askalf/fix-prompt.md` | `fix.mjs` | `FIX_PROMPT_FILE` | readable by the exec runner's account only, like `fix-exec.env`; never by an account that runs untrusted code |
| `/etc/askalf/build-prompt.md` | `build.mjs` | `FIX_PROMPT_FILE`, as the build workflow sets it | the same as `fix-prompt.md` |

The scripts have no bundled fallback: a variable that is unset, a file that cannot be read or an
empty file fails the job with an error naming the variable. The tests use the three-line stand-ins in
`scripts/redline/test-fixtures/`. A pull request that adds prompt text to this repository is wrong by
definition, whatever it says.

Next to the prompts the hosts hold the credential files the scripts read (`/etc/askalf/redline.env`,
`/etc/askalf/fix-exec.env`): no secret is stored in GitHub. Hosted mode is the exception a caller
chooses: there the review's key and rubric are that caller's repository secrets
([Without a runner host](#without-a-runner-host)). The fix and build lanes have no hosted mode.

`fix-exec.env` may also set `FIX_EFFORT` (`low`, `medium`, `high`, `xhigh` or `max`). A fix run
answering the reviewer's first or second change request on a pull request sends that level as
`output_config.effort`; a run answering the third or a later change request from the same reviewer
sends the setting or `high`, whichever is higher, so only `low` and `medium` are raised. The count
is of change requests, not of fix runs: with `FIX_EFFORT=medium`, if two earlier requests were
answered by hand, the first fix run already sends `high`. Unset, no request names an effort on any
round.

A fix run also reads the repository's earlier fixes by this lane and puts them in the brief as
background, below the findings it answers: the newest five `## Fix at` comments ci posted as `askalf`
on the repository's other pull requests, each with the findings of the change request it answered
and the reviewer's next verdict on that pull request (approved, changes requested again, or none
yet). That is one read of the repository's newest 100 issue comments, then each fixed pull request's
reviews page by page, up to ten pages of 100 (a pull request with more is left out rather than read
in part), with the run's own read token; everything read is the repository's own pull request
history. A failed read leaves the brief as it was. `FIX_HISTORY=off` in `fix-exec.env` turns it off.

A fix run can also carry lessons the lane drew from its earlier fixes that fell short: general
advice written without names or paths, the five that best match the review it answers, below the
findings and above the history. They come from a lessons service the host names in `fix-exec.env`
(`FIX_LESSONS_URL`, https only, with `FIX_LESSONS_CLIENT_ID` and `FIX_LESSONS_CLIENT_SECRET`, that
service's access token), in one POST of the review's text. A run on a repository that is not known to
be private asks for lessons drawn on public repositories only. Without the three settings, or with
`FIX_LESSONS=off`, nothing is read; a failed read leaves the brief as it was. The token is masked in
every log line like the run's other secrets, and the run's requests may reach that service's origin
besides GitHub and the model.

## The pin bump

`redline-pin-bump.yml` runs hourly and on dispatch, and picks the newest `main` commit that changed
what a caller runs: the scripts the reusable workflows and actions fetch (their tests, test fixtures
and READMEs aside), one of the six actions, or one of the reusable workflows. It rewrites, in every
repository in its `CALLERS` list (kept in settings, not in the file: the repository secret
`REDLINE_CALLERS` when it is set, which the run log shows masked, and the variable of that name
otherwise, whose value the log prints),
the reusable-workflow pins in `redline.yml`, `redline-fix.yml`, `public-text.yml` and
`redline-post.yml` where the repository has them, and every pin of one of the six actions in any workflow file there, through
`pin.mjs`: one commit per file on `bot/redline-pin`, one pull request per repository. Each
repository's own gate reviews and merges the bump. This repository is in the list: its own callers
move the same way. A repository with no pin of any kind is reported as wrong.

Each bump is a review in every caller, so bumps are batched. The hourly run bumps to that commit
once it has been quiet for an hour, so a burst of merges is one wave, and opens or updates at most
three pull requests per run, leaving the rest of the list for the next run; a dispatch without
`wait-for-quiet` bumps every caller at once, for a fix that cannot wait.
A caller can also take bumps less often: `CALLER_INTERVALS` (`owner/name=days`; a fork sets
`REDLINE_CALLER_INTERVALS`) holds a caller for that many days after its last bump PR merged, on the
hourly run and on a `wait-for-quiet` dispatch, and a held caller takes no place in the run's three.
The list names a repository in any case, as GitHub does.
`askalf/dario` takes one a week; every other caller has no interval. A dispatch without
`wait-for-quiet` ignores the intervals.
An open bump that already proposes the picked commit is left alone, so its review and checks are not
restarted. A repository whose bump fails is reported and the job goes on to the next one, then fails
at the end. A repository found with every pin at the commit is noted with its `.github/workflows`
tree in a cache entry for that commit, under a keyed hash of its name, and later runs read only that
tree id until a workflow there changes.

The job writes with the pin bump's GitHub App, installed on every repository in the list with
Contents, Pull requests and Workflows read and write (Workflows because the pins live in
`.github/workflows/`). Each run mints a token of those three that lasts an hour and is revoked
when the job ends; no long-lived token writes to the callers. Without the App's client id (variable
`REDLINE_PIN_BUMP_CLIENT_ID`) the job says so and stops, green; with a missing or wrong private key
(secret `REDLINE_PIN_BUMP_APP_KEY`) it fails.

## The drift report

`actions/drift-report` is the step a drift watcher ends with, pinned the same way: `uses:
askalf/ci/actions/drift-report@<sha>`. A watcher decides what drifted and says so through three
inputs; the action opens or refreshes the issue under a label, carries changed files into one open
bot pull request with the diff in its body, and closes the issues on a clean run. The PR is opened
with a PAT so that CI runs on it, and the issue is handled with the job token so that a PAT without
Issues rights is enough. The mechanics and the token split are in
[scripts/drift-report/README.md](scripts/drift-report/README.md).

## The Scorecard publish check

`scorecard-action` reports a failed publish to scorecard.dev as a warning, and the run stays
green. On 2026-11-09 a publish from askalf/pitlane was answered 500 three times; scorecard.dev
then served "not found" for the repository for fifteen hours, the README badge read "invalid repo
path", and no run was red. `actions/scorecard-publish-check` is the check for that, as a workflow
of its own beside a repository's `scorecard.yml`:

```yaml
name: Scorecard publish check
on:
  workflow_run:
    workflows: [Scorecard]
    types: [completed]
permissions: {}
jobs:
  check:
    if: github.event.workflow_run.conclusion == 'success' && !github.event.repository.private
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      actions: write # the one dispatch of the Scorecard workflow
    steps:
      - uses: askalf/ci/actions/scorecard-publish-check@<sha>
```

For a Scorecard run that succeeded on the default branch, it reads what scorecard.dev serves for
the repository, four times at most, 15 s apart. A result dated, to the second, no earlier than a
minute before the run's start is published; the minute allows for clock skew. Otherwise it dispatches the Scorecard workflow on the default branch once; when the
unpublished run was itself a dispatch, it fails the job, so a failed publish costs one extra run
and ends as a red run, not a stale badge. It cannot be a step of the Scorecard job: scorecard.dev
accepts results only from a job whose steps it recognises. The rules are in
[scripts/scorecard-publish/README.md](scripts/scorecard-publish/README.md).

## Checkout with retry

`actions/checkout-with-retry` is `actions/checkout` run as up to three steps, 8 s and then 20 s
apart, pinned the same way: `uses: askalf/ci/actions/checkout-with-retry@<sha>`. An ephemeral
runner can start a job before its credential is in place; the first fetch then fails with `could not
read Username for 'https://github.com'`, and `actions/checkout`'s own retries re-use the credential
the step was handed, so only a new step clears it. The log says which attempt succeeded, a rescued
run carries a `::warning::` annotation, and the third failure fails the job as a plain checkout
would.

Every input our workflows pass is forwarded (`ref`, `repository`, `token`, `fetch-depth`, `path`,
`sparse-checkout`, `sparse-checkout-cone-mode`, `persist-credentials`); an input the action does not
declare is not forwarded, so it is added there before a caller uses it. Under act no attempt runs:
act stands in for a plain, input-free `actions/checkout` by copying the working directory into the
workspace, so the action's first step is one that runs under act only, and a `path`, `repository` or
`ref` act cannot honour is warned about. The inner `actions/checkout` pin moves through dependabot
(`.github/dependabot.yml`), and `checkout-with-retry-self-test.yml` runs the action from the checkout
on every pull request that changes it. It replaces the standalone `askalf/checkout-with-retry`, now
archived.

## What holds a merge

This repository's ruleset on `main` requires two approving reviews of the latest push, with code
owner review, resolved review threads, a linear history, and five checks: `test` (the Redline
self-test), `verify pinned reviewer surface` (the truecopy gate), the two CodeQL `analyze` jobs and
`public-text / check`. A new push dismisses earlier approvals. The two approvals come from Redline's
reviewer account and, once Redline has approved the head, from its
[second lens](scripts/redline/README.md#a-second-lens), which reads it again as a second account.
The review job itself is not a required check. What holds a pull request back are the reviews it
posts: the two accounts' approvals satisfy the rule, and a request for changes from either stops the
merge until that account approves or the review is dismissed. Both approvals are a model's; no
person signs off on each merge. A caller without a second lens gets one review from Redline, and its
own ruleset decides how many approvals a merge needs.

The review job stays unrequired on purpose. A pull request that changes a workflow runs its own
workflow files, so it could make a check of that name pass; that is why the poster refuses such a
head and only a dispatch on the default branch reviews it, and a dispatch run reports on the
default branch, not on the pull request. Requiring the job would add nothing those heads cannot
fake, and a transient failure of the pull_request run would hold a merge the posted reviews had
already approved. Actions here must be pinned to a full commit sha (the repository's
`sha_pinning_required` setting), so no workflow run can resolve a moving tag.

## Tests

`redline-self-test.yml` runs the tests on every pull request, and it is a required check; a
path-filtered required check never reports on a pull request outside its paths, so it is not path
filtered. The tests touch no network: `review.test.mjs` and `fix.test.mjs` run against a stubbed
GitHub and model, `build.test.mjs` runs the build lane against a stubbed model and a throwaway
repository, `local.test.mjs` runs the pre-push review against a throwaway repository and a
stubbed model, `public-text.test.mjs` runs the dash and credit rules,
`report.test.mjs` runs the drift report against a fake `gh` and `git`, `fleet-status.test.mjs` and
`check.test.mjs` run the fleet lanes and their checker against a stubbed GitHub and a fixture caller,
`scorecard-publish/check.test.mjs` runs the Scorecard publish check against a stubbed scorecard.dev
and GitHub, `tree-tested/check.test.mjs` runs the tree-tested check against a stubbed GitHub,
`model-bump.test.mjs` runs the model bump against a stubbed GitHub, `fuzz/seeds.test.mjs`
runs the fuzz targets over their seeds,
and `pin-bump.test.mjs` runs the pin bump's bump step against a fake `gh`. The same job runs the
`tools.json`, `fix-tools.json` and `build-tools.json` drift check.

## The truecopy gate

`truecopy.lock` pins the tool surfaces the models read: `scripts/redline/tools.json`, the reviewer's
read-only tools, `scripts/redline/fix-tools.json`, the fixer's tools, which write and run in the
checkout, and `scripts/redline/build-tools.json`, the same tools as the build lane words them.
`truecopy-gate.yml` verifies all three on every pull request and push to `main`:
`dump-tools.mjs --check` proves each file still matches `TOOLS` in `review.mjs`, `fix.mjs` or `build.mjs`, then
[truecopy-action](https://github.com/askalf/truecopy-action) checks the Sigstore attestation of the
`@askalf/truecopy` tarball it installs and runs `truecopy verify`, which proves the pinned bytes did
not move and still scan clean. A changed tool fails until it is re-pinned with
`truecopy add scripts/redline/tools.json` (or `fix-tools.json`, or `build-tools.json`). The prompts are not in the lock:
they live on the runner hosts, not in this repository, so there is nothing here to pin.
