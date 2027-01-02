# Changelog

Callers pin a full commit of `main`, so this log names pull requests, not versions. Pin-bump and
dependency pull requests are left out.

## Versioning

There are no tags yet. The plan: tag `vX.Y.Z` on the commit each pin-bump wave moves the callers
to, with a release whose notes are the changes since the last tag. Callers keep pinning the full
commit sha (a tag can move, a sha cannot); the tag and its release say which change set that sha
is, and give tools that track releases something to follow. Until then, a caller's pin comment
names the commit's date and the pull request it came from.

## January 2027
- redline: the post runs in the calling repository's environment `redline-post`, so the reviewer
  tokens can be kept there. A repository that keeps them as repository secrets needs no change.
- tree-tested: compares the pushed files with the merge commit the pull request's job really checked
  out, not with the branch. A branch that had not taken main in no longer runs its tests twice when
  main had not moved since.
- redline: the model bump takes a models record only from a dispatched or scheduled run on the
  default branch.
- ci: the pin bump and the description footer jobs use the runner's own node.
- redline: the fix answers only the reviewer's own review. A fork names its reviewer with the fix
  workflow's `reviewer-login` input.
- redline: a fix or a build commits the files written with its own tools and those its summary
  names. Other files a command or the tests changed are left out and listed.
- redline: the verdict records the base branch it was reviewed against. A review is skipped when
  the base changes while it runs, and the post puts an approval on a pull request only when the
  verdict names its current base. A base change during a review leaves no verdict, and the run
  fails so that it is dispatched again. Events that cannot all be read fail the run before any model
  call.
- redline: a pull request is reviewed only when the files read number what it counts itself. One of more
  than 3,000 files is no longer reviewed.
- redline: the file list must be of the head being reviewed, for the review and for the post's
  rule on CI changes.
- redline: a submission whose blocking finding is dropped asks for changes, whichever verdict it
  came with.
- redline: the brief quotes the description and the later lines of each commit message line by
  line, as it quotes the trust boundary.
- redline: only prose counts as a documentation file: Markdown, and `.txt` changelog fragments.
  Code under `changelog.d/` and `.mdx` are weighed as code.

## December 2026

- A re-read lifts the round cap for two more rounds, not for ever. Once a pull request has had its
  cap and two rounds more (six, at the default cap of 4), a dispatch with `reread` gets the cap's
  notice with no model call, as a push does, and the notice, a push's there as well, says to cut
  the change down or split it. A re-read reads a head past that only while the pull request carries the label
  `redline-reread`. Before, every re-read was read: pull requests went past ten rounds one re-read
  at a time.
- The model bump reads the name of the repository that holds the pins files from settings: the
  repository secret `REDLINE_PINS_REPO` (owner/name). The workflow file no longer names it, the log
  shows it masked, and the bump reports its pull request by number and no longer prints the address.
  With no such secret the job says so and stops, green. Comments in `fix.mjs`, the tree-tested
  check and the pin bump no longer name other repositories. Earlier commits and earlier run logs
  still carry the names.

- The pin bump reads its list of callers from settings: the repository secret `REDLINE_CALLERS`, or
  the variable of that name, which is how a fork already named its own. The workflow file no longer
  lists them. The log shows the secret masked; a list kept in the variable is still printed in every
  step's environment. The bump step masks every caller the App's token does not show as public, in
  the spelling the list gives it, and prints each caller's place in the list above its lines. It
  reports a new bump pull request by its number and no longer prints the address, which spells the
  repository as GitHub does. The list of callers found at a commit, which is saved in the Actions
  cache, holds each caller as a keyed hash of its name; a list saved before that, with names, is
  dropped. The step fails on an empty list, and on one longer than `CALLER_LIMIT` (30), the number
  the job's 45-minute limit covers. Earlier commits and earlier run logs still carry the old list.

- askalf/pitlane leaves the pin bump's callers. The runner code goes private and that repository's workflows
  are turned off (2026-12-27), so a bump pull request there would get no review. The README links
  the runners' public page and numbers instead of the code.

- askalf/ci-wizard leaves the pin bump's callers and the README's table of layers. The repository is
  being retired and archived (2026-12-27), and a bump pull request cannot be opened in an archived repository.

- redline: a fix run stops when its pull request has moved on. The fixer read the head once, before
  its first model call, and worked on when a new commit arrived, though a fix of an old head is never
  pushed. It now asks GitHub again before every model call and before the review ahead of the push,
  and stops once the head is another commit or the pull request is closed. A read GitHub does not
  answer stops nothing. From 2026-11-26 to 2026-12-27, 60 of 126 fix runs had another commit on the
  pull request before their last model call, and made 1,139 of the lane's 1,893 calls.

- askalf/browser-bridge leaves the pin bump's callers. The repository is being archived and moved to
  sprayberry-archive (2026-12-27), and a bump pull request cannot be opened in an archived repository.

- redline: a host can have a small documentation change approved with no model call. `REDLINE_SMALL_LINES`, in
  the env file or the models file, is the number of changed lines a pull request must stay under;
  unset or 0, every change is read, as before. The author must be the owner, a member or a
  collaborator, on a branch of the repository itself; every file must show a patch and be
  Markdown or reStructuredText documentation, never code, MDX, an agent's instructions
  (`CLAUDE.md`, `AGENTS.md`, `SKILL.md`, a prompt) or any other kind; no file may be on a path
  the deep model reads or under a dotted directory;
  a pin move is always read; only a caller reviewed by dispatch alone takes it; and Redline must not have asked the pull
  request to change. The diff must hold the files and lines the pull request counts, and the
  earlier verdicts must all have been read, each listing as long as GitHub's count for it; a
  short or malformed answer, a run of the pull request that stopped before its conclusion, or one
  with no verdict artifact listed that failed, that the second lens reads, or that is older than its verdict artifact is kept, sends
  the head to the model, and so does any run of the pull request
  other than this one that has not finished, at any head; only a run's first attempt takes it, and only while every finished run of the pull
  request shows its first attempt. The approval opens with "Small change
  approval", says no model read the head, names the base it was measured on (the post job posts it
  only on that base),
  and stands as Redline's verdict there, so a merge that waits on Redline's approval takes it. A
  re-read is read by the model, and no later round reads its delta from a head approved this way.
- `actions/tree-tested` takes `evidence`. `run`, the default, is the rule as it was: every job of
  the pull request's run, and every step of each, passed. `job` asks that of this job alone, in a
  run that concluded success, for a workflow with a job or a step that pull requests skip by design,
  which the whole-run rule never takes. It is the caller's word that the job does not depend on
  another job of the run. Replayed over askalf/dario's 14 pushes to master from 2026-12-14, the
  default skipped none of the 56 `build` and `test` jobs and `job` 32: all of those on the 8 pushes
  whose pull request ran on the same runners.
- redline: the first review approves a pull request that only moves pins of this repository with
  no model call, as the second lens already did. Every pin must move in place, to a commit on main
  that is ahead of the one it replaces (`pinApproval`), the commit must be the whole YAML value,
  and each reusable workflow call must move with its `redline-ref` to one commit (`pairedPins`).
  It is judged on the diff of the head it approves, and a re-read is always read by a model;
  `readsSinceRun` does not count such an approval as a read. Anything else is read.
  `redline-review.yml` sets `REDLINE_PIN_APPROVAL` for the review step as well as the second lens. In the week to
  2026-12-13 the pin bumps took 106 reads on 103 pull requests, with no block on a pin of this
  repository.
- redline: a claim the code does not back, in a documentation file, is a note and no longer blocks,
  as such a claim in the pull request description already was. A documentation file is a Markdown
  file (`.md`, `.mdx`) or a fragment under `changelog.d/`, anywhere but under `.github/`. Only the
  `misleading-text` rule eases: attribution, a secret, and harm to a reader who follows the text
  still block there. A review that asked for changes only for such claims is asked once whether the
  code is the side that is wrong, as for the description. In the week to 2026-12-13, 31 of 168
  blocking verdicts blocked only on findings in docs, changelogs or the description, some of them
  under rules that still block.
- A sweep takes the tool footer off this repository's own pull request descriptions. A cloud
  coding session's GitHub proxy appends a rule and a credit line to every description the session
  writes, and an edit that removes the line gets it back; public-text does not see the line,
  because its pattern wants a word boundary before "generated" and the line opens with an
  underscore. `pr-description-footer.yml` runs `scripts/pr-description-footer/strip.mjs` over the
  pull request numbers it is dispatched with: a description from a branch of this repository
  that ends with the footer loses it, and the rule above it when that rule stands alone. GitHub
  has no conditional update for a description, and a write made from an earlier read overwrites
  an edit saved in between. So it runs on no pull request event, and it writes only to a pull
  request that is closed and that nothing has touched for ten minutes; a footer on any other is
  reported and left, and that run fails. A fork's description and every comment are left as
  they are. No caller runs it, so no pin moves.

- A pull request that moves a pin is reviewed with what the pin brings in. A repository that pins
  a commit of another repository in a file passes `pin-file`, `pin-repo` and the `pin-read-token`
  secret to redline-review.yml. When a pull request moves that pin, the pinned repository's
  commits and patches between the two shas are read before the review (`pinned.mjs`) and go into
  the brief as context, files that are not tests first, with whether the new pin is on that
  repository's default branch. Nothing is read for a fork's pull request. The context now takes
  the room the diff shown leaves under the diff's cap, so the two together stay inside the limit
  they had, and context handed over in parts (a `.json` context file, one part per changed file
  here) is fitted by its whole parts: a patch that does not fit is named, not cut.

- askalf/plumbline leaves the pin bump's callers. The repository is archived and moved to
  sprayberry-archive (2026-12-12), so a bump pull request there could not be opened.

- An approval carries to a head that only merges the base. Each merge of the base into an approved
  pull request was a full read before. When the head is one merge commit onto the approved head,
  with the message git writes for a merge, of a commit on the base branch, and its tree is the
  clean merge of the two, Redline posts an approval at the new head with no model call and no
  round. A fork's merge is read, and so is a merge in a private repository, whose checkout cannot
  fetch the commits, and a merge in a pull request whose base branch was ever changed or
  rewritten. A re-read still reads it, and a carried approval does not answer one.

- A round's delta holds only the pull request's own files. After the base was merged into a pull
  request, the compare of the head Redline last judged and the new head listed every file the base
  gained, and the brief showed them all as what moved. A compared file is now kept only when the
  pull request changes it, at this head or at the head last judged (by its name or its name before
  a rename); when nothing of the pull request's moved, the whole change is shown. The local
  pre-push read does the same. In the gate, when the files the pull request changed at the head
  last judged cannot be read whole (that compare fails or lists 300 files), the delta keeps every
  file. (#303)

- A caller can take Redline pin bumps less often. `CALLER_INTERVALS` in the pin bump
  (`owner/name=days`, or the repository variable `REDLINE_CALLER_INTERVALS` in a fork) holds a
  caller for that many days after its last bump PR merged: the hourly run and a `wait-for-quiet`
  dispatch leave it alone, with a notice naming when it is next due, and it takes no place in the
  run's wave. `askalf/dario`, where 32 of the 36 pull requests merged from outside in a month were
  bumps, takes one a week; no other caller has an interval. A dispatch without `wait-for-quiet`
  still bumps every caller at once. A malformed entry is named, ignored and turns the run red.

- A review answered by a model of another family than the one asked for is not read. A fallback
  inside the model gateway could answer a GPT reviewer with a Claude model, and the review was read
  on it while every log named the model asked for. The model the gateway names in its answer (the
  response's `model`, and `x-dario-pool-fallback` on a pool or credits fallback) is now held to the
  reviewer's family on every turn, and the run fails before reading an answer of another family.

- A rule list of commas with no slug among them is an error. `REDLINE_BLOCKING_RULES=,` read as no
  list, so a review ran with no finding held to a ground and nothing said the setting was mistyped.
  It now ends the run before a model is called, like any other value that is not a list of slugs;
  the same holds for `REDLINE_CLOSING_RULES`. A blank value is still no list. The README said a
  request that names what could not be read carries no finding; it carries no blocking finding and
  may carry minor ones.
- A review is told how many rounds the pull request has behind it, and a host can hold a blocking
  finding to a ground. The brief's section on the earlier reviews opens with the count the round cap
  uses (`Rounds so far: 5`) and says when only the newest three of the earlier requests are shown: a
  review given those three and no count took them for all there were. The section no longer says
  that a defect an earlier review missed still blocks; what blocks at which point of a pull
  request's review is the prompt's to say. `REDLINE_BLOCKING_RULES`, in the env file or the models
  file, lists the rule slugs a blocking finding may carry. A finding given as blocking under another
  rule, or under none, goes back to the reviewer once, where the review has a turn left; one still
  off the list is listed under Minor with a note, the footer names the rule of a finding left
  blocking, and a review that asked for changes with nothing else is posted as an approval. Where a blocking
  finding was also dropped from that submission, the request stands and asks for a new read.
  `REDLINE_CLOSING_RULES` with `REDLINE_CLOSE_AFTER` is the list that replaces the first from that
  many request-changes rounds on. With no list set, no finding is held to one and a review is
  weighed as before. `redline local review` reads the same lists. The per-finding `rule` of
  `redline_submit` is described as the rule a blocking finding blocks on, so `tools.json` and its
  pin move. The notes on a review body are those of the submission that was accepted: a finding
  dropped from a submission that then went back to the reviewer was noted on the review that
  replaced it.
- `fleet/verify` names GitHub's hold on an outside contributor's workflow runs as a fact, beside the
  wait on required CI, not as its cause: a held suite can belong to another event, and a required
  check from outside Actions that already reported no longer hides it. `fleet/review` no longer says
  Redline starts once the runs are approved, which a draft or the dispatch Redline needs does not
  bear out. The head's check suites are asked for only when a code PR at the head judged its required
  CI pending from what it read (its rules, statuses and check runs), and in a run by commit a hold seen is
  added to each PR there that waits on CI, reaching the commit's status when the shared lane is that
  wait. The lookup runs once per head per pass in a run by commit, after the head's other reads, and once
  per PR per pass in a run that computes each PR on its own. The run held to the request
  allowance (all open PRs, by commit) never reads them, so the note never takes a later head's reads or posts; there a hold
  the head already names is kept, and none is added.
- On a self-hosted caller of askalf's, Redline reviews by dispatch only. A pull_request call of
  `redline-review.yml` from an askalf caller with a `runner-label` skips its job (a caller in another
  org, where the ops tick dispatches no review, keeps its pull_request review). A dispatch is scheduled
  only when its branch matches the default branch, which Actions compares without case, so a branch
  `Main` beside `main` is still scheduled; the dispatched PR check then requires the exact default ref
  before anything is checked out. The ops tick dispatches every head of a same-repo PR on the default
  branch's `redline.yml`, so no review is lost. Refusing every other job on that runner, a pull request
  that replaces the caller included, is the runner host's own guard, not this
  workflow's. A hosted caller keeps its pull_request review. `redline-post` skips a pull_request run
  that ended green with every job skipped as an intentional skip (it reviewed nothing),
  instead of refusing it, with a warning, for its missing verdict; it reads the run's jobs page by page until one that ran, up to ten pages, and
  fails a run with more than that whose first thousand were skipped. A run that failed is read as before.
- The text the fix brief carries from a review keeps the line ends it was posted with. Fields are
  still read from a copy with LF line ends, but the whole-body finding and the review as posted come
  from the body as it came, its closing head marker taken off with an LF or a CRLF blank line before
  it; before, a CRLF example reached the fixer with LF line ends.
- The fix brief carries every part of the review it answers. Before, a paragraph outside the parsed
  fields (an italicised line, prose after a suggested fix, a line under the minor list) was dropped,
  and so was what a request with no blocking finding could not read. A review is now read into fields
  only when Redline's renderer, run again on them, gives back its body, and the brief carries the body
  as posted beside them; what the request could not read is the first item. Any other body (an
  approval's verdict line on a request for changes among them), and a request whose blocking findings
  were all dropped, reaches the fixer whole, leading indentation kept; only a closing head marker on
  its own line comes off.
  Redline's notes about its own review are matched by wording (`isRedlineNote`).
- The fix lane's review before the push packs again on a checkout made at depth 1. It fetched the
  merge base at depth 1 beside the head, so `git merge-base` found no common ancestor and the pack
  ended in an uncaught error; every fix with `FIX_REVIEW_VIA` set was refused. The head's history is
  now deepened until the merge base is an ancestor of it (in steps, then the whole history), and a
  pack that fails is reported by its error line, not by node's version line after it.
- A round-cap notice is told by its footer, read on the raw body: the `rule:round-cap` line just
  before the closing head marker. A notice whose quoted request held a comment opener with no end
  lost its rule line when comments were stripped, so it counted as a read and a dispatched re-read
  at that head was dropped; and a read whose summary opened with the notice's sentence and whose
  finding held the rule line on its own counted as a notice. The footer needs its head marker, a
  submitted review can no longer carry the `round-cap` slug, and the count and the quoted request
  are read the same way, with CRLF paragraph breaks as with LF.
- `unread` goes only with a request for changes that has no blocking finding. With a blocking
  finding, or a wording finding that would be eased into an approval, or with an approval, the
  submission goes back to the reviewer, where before the reason could be dropped or approved away.
- An approval's summary counts words that hold a letter or a digit: eight dots are no summary.
  Tool-call markup is matched on the whole tag name, so a custom element such as
  `<parameter-input>` in a summary is not taken for it.
- A local review record is named for the commit and a sha-256 of the repository (lowercased) and
  the model: `<sha>+<binding>.json`, 110 bytes whatever the names. Approvals of one commit for two
  repositories, or on two models, no longer replace each other. A record under the earlier name,
  `<sha>.json`, is still read.
- `REDLINE_LOCAL_REPO` set but blank, or not an owner/name, ends `local.mjs review` with exit 2
  before any host file is read; only a setting that is not there leaves the review unrestricted.
- The build caller example in the Redline README no longer lists `env-file` among the dispatch's
  inputs.

- `fleet/verify` and `fleet/review` name GitHub's hold on an outside contributor's workflow runs. While
  a head's required checks are pending, the run also reads its check suites; when GitHub Actions holds
  one for a maintainer's approval and none of the required checks has reported, the lanes say the runs
  wait on that approval, where they said they waited on CI and on Redline, neither of which can start
  until it is given. A suite held for a review event after the pull request's own runs were approved
  does not count once their checks have reported.
- A dispatched re-read is no longer dropped when the pull request's own run posts its round-cap
  notice at the same head after the dispatch. The post took any review by the reviewer since the
  dispatch as the re-read's answer, the notice included, though a notice reads nothing. It now
  counts only reads: a review that both has the `rule:round-cap` line and opens with the notice's
  sentence is not one.

## November 2026

- A record of an approving local review now names the repository the review read the commit as and
  the model it was read on (version 2), and the hold takes one only for the pull request's own
  repository and its host's routine or deep model now; a record of the version before is not taken.
  A host that runs the review for someone else sets `REDLINE_LOCAL_REPO`, and `local.mjs review`
  then refuses a pack that names any other repository, or none, before a model is called. The record was a
  commit's sha alone, so a pack that named a commit of another repository, or a review on any
  model, put a record for it.
- An approval from Redline says what it checked: a submission that approves with a summary under 8
  words goes back to the reviewer as an error, as does a summary, a finding's problem or `unread`
  that carries the markup of a tool call (`<parameter ...>`, `<invoke ...>`). A forced last turn of
  a review had approved with the summary "placeholder", and another review's summary ended in the
  call's own markup.
- A request for changes from Redline names what blocks: a blocking finding, or, in the new
  `unread` field of its submission, what part of the change it could not read well enough to
  approve (the body says it under "Could not read well enough to approve"). A submission that asks
  for changes with neither goes back to the reviewer as an error, to name what blocks or approve.
  A closing review had asked for changes, said nothing it had checked was open and named no
  finding, which cost the pull request a round for nothing.
- Redline can hold a pull request for a local review. Where a host sets `REDLINE_LOCAL_READS` to
  a directory, in its env file or its models file, a head pushed after two request-changes rounds
  is read only when an approving local review of that very commit is on record there. `local.mjs
  review` writes the record when the review it runs on the host approves. A head with no record
  gets the round cap's notice at two rounds, with no model call, saying what the cap is with a
  record and without one. The hold is put on a pull request whose author is the repository's
  owner, a member or a collaborator: someone who can run the review before a push. A dispatch
  with `reread` reads a held head. With the setting unset there is no hold. The reason is rounds
  spent in CI: of 54 reviews here that asked for changes on 19 merged pull requests in five days,
  30 were on three of them. The same review run before the push costs the read and no round.
  Rounds are counted as for the round cap, by the same code, with its limits: after enough held
  pushes for a pull request's first requests to leave the 40 verdicts a run reads, the count the
  round cap is compared with can come out lower than the rounds there were. A verdict reused at
  a head the branch moved back to is now written with `standing_since`, the time it was first
  given, and read back at that time, so a reused approval does not clear later requests and a
  reused notice does not hold a head past a later approval.
- The fix lane can have Redline review its fix before it is pushed. With `FIX_REVIEW_VIA` in the
  host's env file (a command with `redline-local.sh`'s contract: a pack in, a review out), the
  commit the run would push is packed and reviewed once the tests pass. An approval ends the run
  with that very commit, so what is pushed is what was reviewed; a request for changes goes back
  to the model like a failing test, up to `FIX_REVIEW_ROUNDS` times (default 2), and past that, or
  with no review, the run is refused and nothing is pushed. Without the setting nothing changes.
  `local.mjs`'s `buildChange` can pack a commit given by its id (`head`, `headRef`).
- A per-commit caller reconciles on a schedule. The lanes of a head depend on every pull request
  at it, and the events that say one arrived or left are not all delivered: GitHub can hold a
  `pull_request_target` run, pass one over or lose it, and a push heard through a finished CI run
  names no head left behind. With `per-commit`, `all-open` now chooses every open pull request, a
  fork's included, so the backfill computes every head any of them is at, and a caller schedules
  it at least hourly as well as running it by hand. The schedule is the interval between
  attempts: a head is put right when a run reaches it, reads it and posts. That run is held to
  the token's hourly request allowance, which the event-driven status jobs share: a per-commit
  pass reads what a base branch requires once, not once a pull request, and once the run has
  learned the balance from GitHub's first answer, no request of it, on any pass, is sent when the
  unspent allowance is down to 40% of the hour's. It then stops and says how many heads were cut
  short or not started; a stop alone exits 0, and a read or post that failed before it, or beside
  it among requests sent together, is reported with it and still fails the run. A
  head is posted only when all its reads were made and there is room above the reserve for all
  its lanes, though the lanes remain separate requests to GitHub. Each run starts further round
  the heads so the ones not done come early soon after. `fleet-status-check` requires a per-commit caller
  to have the backfill, scheduled hourly or better as a sibling of the dispatch, read by structure whatever the indentation, at the
  status job's own pin of the action. One still on a dispatch alone passes until every caller's
  pin carries this, since the check a caller pins today refuses the schedule. A caller that
  computes each pull request on its own is unchanged: its backfill is optional, and a dispatch
  over the same-repo ones.
- The fix lane raises a `FIX_EFFORT` of `low` or `medium` to `high` from a reviewer's third change
  request on a pull request, no longer from the second: the second is answered at the setting, as
  the first is. A setting of `high` or above, and no setting, are sent as before on every round.
  The reason is four fix runs on one pull request here, with `FIX_EFFORT=medium`: the first took
  30 model turns at about 14 seconds each (12 minutes), and the three at `high` took 26 to 35
  turns at 46 to 77 seconds each (31 to 33 minutes). Four runs measure little, but `high` took about
  as many turns there and far longer for each, so the raise now waits for a second fix to be sent
  back.
- A repository can state its trust boundary, who its owners trust inside it, in
  `.github/redline-trust.md`, and the review appends that text to the model's system prompt. It is
  read from the tip of the default branch, never from the pull request's head or base branch; only
  a regular file counts; a text past 8,000 characters is not given; and it is not text a finding
  may quote. `local.mjs pack --repo owner/name` asks GitHub the same question through `gh` and
  packs the answer.
  What a boundary changes in a verdict is the prompt's rule. A repository without the file is
  reviewed as before.
- A fork pull request's `fleet/review` now follows Redline's verdict. It stayed at "Waiting on
  Redline" after Redline approved the head, and the merge waited on it until someone re-ran one of
  the pull request's checks. Two things kept the status job from running. GitHub files a fork
  PR's `pull_request_review` run under the base repository, not the fork, so a caller's `if:`,
  which told a fork's review relay by its head repository, skipped every one. And where a
  repository holds an outside contributor's runs for approval, the relay's run waits for that
  approval, so the review moved nothing until someone gave it. `fleet-status.mjs` now takes a run
  in the repository that names no pull request (`head-repo` equal to the repository, `pr` empty)
  and chooses every open fork PR. A caller's `if:` lets in the two runs that arrive that way: a
  `pull_request_review` run that lists no pull request, and its `Redline post`, a listed workflow
  that runs on `workflow_run`, so the lanes move when the verdict is posted with no approval in
  between.
- The fleet lanes can be computed per commit. A status sits on the commit, so two pull requests
  open at one head showed whichever of them was computed last. With the action's new `per-commit`
  input a status run lists the open pull requests (one more request per pass) and reads each one
  at a head before anything is written there; per lane the least favourable result stands, and a
  head with a pull request that cannot be read gets no post. A pull request that arrives at a head
  or leaves one changes what the others there show, so a caller that asks for this hears every
  such event on `pull_request_target`, for a fork's pull request as for any other: opening and
  reopening, a push (whose `before` the action takes as `former-head`, the head left behind), and
  closing, where the head it closed at is computed from the ones still there. A push and an open
  are no longer heard on `pull_request`. `fleet-status-check` holds a caller to those triggers
  together with `per-commit`, to the verdict post in its list, and to an `if:` run against the
  events as GitHub sends them. A caller still on the earlier triggers is held to the rules as they
  were and may not ask for `per-commit`, so after the pin bump it reports as it did, each pull
  request on its own, until it moves. The backfill reports the way the status job does, and the
  check holds its inputs to that. One pull request or head that cannot be read or posted to
  no longer stops the rest of a run. A caller moves after its pin reaches this change: the script
  it pins today stops with a usage error on a run that names no pull request.
- The fix and build lanes can reach the run account through a host command, `FIX_RUN_VIA` in the
  env file, on a runner whose sandbox rules `sudo` out (no new privileges, no setuid). The command
  runs one command as the runner's run account the way `sudo -n -u <account> --` does, with
  `--net` for the package install alone. The lane learns the account's name through it, makes the
  directories it gives the account beside the checkout, and after each command runs one more
  through it, which must succeed, in place of `kill -1` and `ps`. Only the exec account may hand the
  command a command, which the host checks when it is set up. A build's run account rule takes
  either setting; an env file that names both is refused. The access checks of the run account now
  count only an answer: a check it does not answer (a run account that cannot be reached, through
  sudo or the command) refuses the run, where before it read as "cannot read the key". And after a
  reap of the run account's processes that does not succeed, the test gate no longer gives it the
  checkout back or walks the gate's directories, and the run's own cleanup removes its HOME only
  once a later reap succeeds.

- A post GitHub refuses now says why. The reason of a refused review is in the `errors` list of
  GitHub's answer (a 422's `message` is only "Unprocessable Entity"), and the post step logged the
  status and the message alone, so a second reviewer whose token belonged to the pull request's
  author read as `HTTP 422 Unprocessable Entity` and nothing more. The failure line now carries
  those reasons, each brought to one line of printable text and bounded, as the message is. What
  the post step reports is now encoded for where it goes: a failed or refused result is escaped
  as workflow-command data in its annotation (a literal `%0A` stays text), a plain log line
  cannot carry the runner's older `##[` command form, and every reason is shown as literal text
  in the step summary, where a link in it stays text. A posted review's own link is shown only
  when it is a plain `https://github.com/` address.
- A round after a verdict no longer takes a rewritten branch's whole change for the change since the
  last review. GitHub compares `base...head` from the two commits' merge base, so once a branch was
  rebased, squashed or amended, the compare of the head last judged and the new one listed the whole
  pull request, and whatever the base branch gained in between, and the brief showed it under "Diff
  since the last review": every line read as new work. A compare whose status is `diverged` is now
  no delta: the whole change is shown as the whole change, and a log line says why. Fix commits
  pushed on top of the reviewed head keep the delta.
- The review before the push (`local.mjs`) reads the delta first, as a round after a verdict does in
  CI. `pack` records the files that differ between the head of the newest earlier verdict (the pull
  request's own, then the ones kept with `--earlier`) and HEAD, from the two trees in the local
  repository, so a squash or a rebase in between does not widen it; `review` shows it when it starts
  at the head its own rule picks. An earlier head whose commit is not in the repository leaves no
  delta. Before, every review here showed the whole change, whatever had been reviewed already.
- Redline's brief gives a pull request's description 20,000 characters instead of 8,000, and a
  description cut there ends with `[description cut at 20000 characters]`, as a cut commit message
  already does. The cut was bare, so a longer description read as one that ends mid-sentence, and was
  reviewed as one.
- Redline's brief opens with what kind of repository it is and where the pull request's branch is:
  `Repository: <owner/name>`, then `(private: only people given access to it can open its pull
  requests)`, `(public)` or `(internal)` as GitHub's `visibility` (else `private`) says, then `; this
  pull request's branch is in the repository itself` or `; this pull request's branch is in another
  repository, <owner/name>`; each part is left out when it is not known. The rubric decides a finding
  that rests on an input by who can produce it: only people given access to a private repository can
  open its pull requests, and a branch in the repository itself was pushed by someone who can write to
  it. GitHub's names are compared without case. `local.mjs` `pack` records the kind in `change.json`
  (`visibility`), and where the branch is (`headRepo`) only from a PR it reads, so a review before the
  push opens with the gate's line, without the branch's place when there is no PR yet.

- Redline keeps a review's verdict artifact, `redline-verdict`, and the second lens's,
  `redline-verdict-second`, for 30 days, not 7. A private repository's earlier verdicts are read
  only from those artifacts, so a pull request whose last verdict was more than seven days old was
  reviewed as if from zero: no round count, no earlier findings in the brief and no delta. The models records
  (`redline-models`, `redline-models-second`) stay at 7 days. A caller gets the change when its
  pin moves to a commit that has it.

- Redline looks for a pull request's earlier rounds in up to ten listings of 100 of the
  repository's finished dispatches since the pull request opened, not in the newest 100 of all of
  them. On a private repository its earlier verdicts are only in its dispatched runs' artifacts,
  and the runs were looked for in one page: the repository's newest 100 dispatches of
  `redline.yml`, of which the newest 8 for the pull request were read. On one repository that uses
  Redline those 100 reached back about four days, and a pull request's runs older than that page
  were not read: one with no run in it was read from zero, with no earlier findings in the brief,
  no delta and no round count. And 8 runs hold fewer than 8 heads whenever two of them are at one
  head (a re-read, or a second dispatch), so a cap of 8 was reached only when each of the 8 was a
  request at a head of its own; one pull request there had 32 runs over 18 heads. The runs are now
  listed from the repository's finished dispatches on the default branch made since the pull
  request opened, 100 at a time and ten listings at most, and the newest 40 of the pull request's
  are read, each once. Each listing after the first asks for the runs made at or before the oldest
  one the listing before it returned: with page numbers, a run that left the list between two
  listings (re-run, or deleted) would have moved the run after it past the page boundary unread.
  When every run of a full listing was made in one second, a bound at that second would list the
  same runs again, so the runs made in that second are paged through by number, finished or not
  (so a run re-run meanwhile moves no other), and the next listing asks for those made before it. A listing that fails ends the search, and the runs found
  before it are still read. Runs older than those ten listings are still not found. A verdict
  artifact was kept seven days then (30 since the entry above), so a verdict older than that could
  not be read from its run; a newer round-cap notice still states the count it was capped on.

- The fixer changes part of a file with `fix_edit`, and reads what reaches it whole. Its only
  write tool replaced whole files, and what it read was not always the file: the model is reached
  through dario, which cuts a tool result over 30,000 characters and removes some product names
  from the text it carries, while `fix_read` returned up to 1,000 lines (its description said
  400). On dario#1936 the fix belonged in `src/cc-template.ts`: a read of it arrived cut at about
  line 550, ten of its lines arrived with words missing, and writing the file back whole would
  have changed text the model never saw, so it searched until the budget ran out and refused.
  `fix_edit` replaces one exact piece of a UTF-8 file. The piece must occur once on disk and once
  in the file as the model is shown it, overlapping matches counted, and both matches must be
  the same characters of the file. A CRLF file keeps its line ends, and every byte outside the
  match stays as it was. Both write tools write in place, so a file keeps its owner, group,
  ordinary permission bits and access list (a write by an account that does not own it can clear
  set-user-ID or set-group-ID, which is not put back). They change only a regular file with one
  name: a hard-linked file, a FIFO, a socket or a device is refused with nothing changed, and is
  opened without blocking. A write that fails partway ends the run with nothing committed.
  `fix_read` returns at most 400 lines, keeps its whole result under 24,000
  characters and says where to read on; it probes a file's first 8 KB before reading the rest
  and reads at most 8 MB. `fix_read` and
  `fix_search` name the lines shown with words removed, and `fix_write` refuses to replace a file
  that has one, or one over 1 MB it cannot check. A run that ends on its budget, or refuses
  only once the budget is spent, now starts its notes with `The fix run could not finish:`, as a
  run that died does, so the dispatcher sends one more run at that head instead of leaving the
  pull request at the refusal.

- The file `REDLINE_MODELS_FILE` names may set `REDLINE_ROUND_CAP`. The models file could not set
  the cap: it took only the four model pins, so a host whose pins come from a reviewed repository
  still kept its cap in its env file or in the runner's environment, where no review sees it. A
  cap in the models file replaces the env file's, and the log says so when the two are not the
  same count, giving the env file's value only when it is one: that file holds the host's
  secrets. Both are read trimmed. There
  it must be a whole number from 0 to 999 (0 turns the cap off), and anything else ends the run, as
  a family with no `*` does. The env file's own value is read as before, one that is not such a
  number counts as the default, and the process environment's is still read when neither file
  sets the key.
- A run that `main` ends on the env file, the models file, the prompt or the context file leaves
  no file of an earlier run to upload. `review.mjs` removed an earlier run's `verdict.json` only
  after it had read those four, and its `models.json` later still. A run that ended on one of
  them (a file that cannot be read, a family with no `*`) left both in the runner's workspace, and
  the workflow uploads a verdict or a models record whenever the file is there. `main` now removes
  both before it reads any of the four. A run that fails before `main` starts, on a setting read
  while the module loads (a reviewer login that is not a login), still leaves them.
- A review that asks for changes only through findings that do not block, a claim in the pull
  request description among them, is asked once which side is wrong. Such a review approves,
  because a claim the code does not back is corrected in the description with no commit, and the
  approval kept the summary the reviewer had written for a request for changes. A defect in the
  code that the reviewer wrote up as "the description promises this" was approved with it: on
  2026-11-24, of five reviews before the push of one pull request's heads, two were approvals
  whose summary asked for changes, and one of those listed under the description a failed
  download that stops every later one. The reviewer is now told that such a claim does not block
  and asked to give a defect in the code at its code line, with the severity the review rules
  give it there, or to keep the claim as a note; every finding is then weighed as before, so a
  secret in the description still blocks. It is asked once, and only with a turn left; a review
  that answers the same way approves as before, and its body now says that it asked for changes
  only for findings that do not block. A review held only by wording is not asked.
- Redline reads a Dependabot pull request's description without the text Dependabot copies in
  from the dependencies' repositories. Read from the top, a `<details>` block in exactly the
  form Dependabot writes, under its Release notes, Changelog or Commits summary line, is one line
  in the brief that names it; at the first line that is neither such a block nor plain text, the
  filter stops and the rest is read as written. Markdown is not interpreted. That text is another project's and does not ship; it could use up the 8,000
  characters the brief gives a description before Dependabot's own lines, and a credit line in a
  dependency's release notes blocked a dependency pull request as attribution. Dependabot's own
  lines and anything outside those blocks are read as before, so attribution or a secret there
  still blocks. A block of that shape is left out whoever wrote it. `local.mjs pack --pr` carries
  the author's account type, so a local review reads the description as CI does.
- The fix lane's test gate runs the suite on the tree the commit holds. It ran the suite in the
  checkout the model worked in, or took the model's own last run there, and three things that are
  not in the commit could make it pass: a change the commit leaves out (a `redline-protected`
  file, `.github/` the pull request does not change, a `.gitattributes`, what the install dirtied,
  a file over the size limit), a file the repository ignores that a command left (a local config,
  a build's output), and a file in the commands' HOME. A suite that rewrote a tracked file after
  its assertions also had those bytes committed untested. The kept paths are now staged as one tree
  before the gate, and the suite runs on that tree in a checkout of its own made from the tree's
  objects, with a copy of `.git` whose HEAD and index are a commit of that tree, which the run
  account's git trusts from a config it cannot change, and a HOME of its own, as the run account,
  so a suite that finds its tests through git finds the new ones. What
  to run is read from that tree, so a change that adds the first test script, or moves to another
  package manager, is tested as it stands; the install runs afresh there, the build script runs
  first when the model ran it, and an install or a build that fails fails the gate, whatever a test
  would say after it. A change that drops the start commit's test script, or whose package.json
  does not parse, cannot pass; a package.json that is a link is read through it to a file in the
  same tree, and one that links out of the tree is refused. What the suite writes is removed with its checkout, and the commit
  must be the tree the gate tested. With a run account the suite is denied the model's checkout and
  the commands' HOME until the gate ends. A path outside the checkouts and HOMEs, which a command
  and the suite can each name, is not covered: the exec rows' sandbox gives the job its own
  temporary directories and allows no namespace, so there is no private filesystem to give the
  suite, and nothing is removed for it. The pull request's own CI runs the suite where none of that
  exists. A change left out is also put back in the model's
  checkout, and the bounce says which step failed in the clean checkout and names what was put
  back. The commit's message is checked by the lane's own rule: the fix lane's attribution check
  read `Claude support for offline builds`, a title the build lane allows, as a credit line, and
  refused the build after the commit was made.
- A file a command made as the run account is committed with the mode it was made with. The
  cleanup after every command reads `X` from a file's group bits, which on a file with an ACL are
  its mask, and the mask it sets from the named entries carries the execute bit a directory's
  default entry gives them: from the second command on, a file the run account had made gained its
  owner's execute bit, and git committed it as 100755. The cleanup now clears group execute before
  it reads `X`; a file a command made executable stays so.
- A build lane turns a ticket into a change. `redline-build-run.yml` and `scripts/redline/build.mjs`
  start from a ticket's id, title and brief and a commit of the default branch, and leave one commit
  on top of that commit, as the fix lane leaves one on a pull request's head. The work in the
  checkout is the fix lane's own, split out of `fix.mjs` as `workCheckout` so both lanes run it: the
  run account, the allowlist, the test gate, the limits, the secret checks and the commit as askalf.
  Its commit carries nothing under `.github/`, it refuses to run on a runner without a run account
  of its own (`FIX_RUN_AS`), and its base must be a commit of the caller's default branch. It must describe the
  pull request its commit becomes (`fix_describe`, asked for once, then the summary stands in), in
  text that passes the public-text check's credit rule (`creditHits`) either way,
  keeps the model's own subject prefix, and uploads the `redline-build` artifact: `build.json`,
  `notes.md`, `description.md` and `build.bundle`. It pushes nothing and opens no pull request. The
  ticket's title and brief show in the run's log, so on a public repository they are public. A
  second job, `verify`, on a runner job of its own, takes the build job's candidate
  (`redline-build-candidate`, fetched by `candidate.mjs` with the job's token by the id the build
  job gave as an output, with the attempt it ran in, so a re-run of `verify` alone reads the same
  one) and nothing else: it builds a fixed candidate, a dry run's too, again on a fresh checkout
  of the base with no model, from the tree the build job's gate tested (a dry run's diff is kept
  as git wrote it, byte for byte), runs the test gate there, and alone uploads `redline-build`,
  from an output directory of its own. So every fixed result is built again in a job that never
  ran the model's commands, and when the tree declares a test script its suite must pass there; a
  tree that declares none gives a fixed result with `tests: null`, which says only that the gate
  ran no suite on the accepted tree, not what ran on an earlier one. A record that is not a fixed
  build is passed on as it is. The fix lane's gate still runs in the job that edited, as before. Its
  tools, the fix lane's with `fix_edit` among them and nothing under `.github/` written by either
  write tool, are pinned as `build-tools.json`. No repository calls the workflow yet: a caller pins a
  commit that is already on `main`, so it comes in a later change.
- A review before the push can be given Redline's earlier verdicts on the branch.
  `local.mjs pack --earlier <file>`, once per file and oldest first, adds a verdict the author
  kept to the earlier reviews the brief shows: a CI review's `verdict.json`, or the saved output
  of an earlier local review. A local review records nothing, and on a private repository no
  review is posted, so until now every local review of such a branch started with no memory of
  the last, and the rules that read earlier reviews (check their findings first, say when fixes
  are not converging) had nothing to read. A file in neither form is refused by name.
- A review before the push reads on the models the review in CI reads on. `local.mjs review` took
  its models from the env file alone and never laid the pins of `REDLINE_MODELS_FILE` over them, as
  `review.mjs` does. On a host that keeps model keys in the env file for callers pinned to an older
  Redline, a branch was read by one model before the push and by another in CI: on 2026-11-24 a
  local review ran on `gpt-6-astra` while the pins named `gpt-6.2-astra`. It now reads the pins
  the same way (`hostSettings`), prints the routine and deep models it holds, and stops when the
  models file cannot be read.
- The Redline model bump reads its records with the job's own token. It reads askalf/redline-rubric's
  artifacts because that repository is public (the bump's run of 2026-11-22 read a second-lens
  record with it), so the pin bump App's second token, minted with Actions read, and its warning
  are gone. The README says when another token would be needed: a private records repository.
- The fix lane's brief can carry lessons the lane drew from its earlier fixes that fell short: the
  five that best match the review, from a lessons service the host names in `fix-exec.env`
  (`FIX_LESSONS_URL`, `FIX_LESSONS_CLIENT_ID`, `FIX_LESSONS_CLIENT_SECRET`). Background only, below
  the findings and above the history; a run on a repository not known to be private asks for lessons
  drawn on public repositories only. Off without the settings or with `FIX_LESSONS=off`; a failed
  read leaves the brief as it was; the token is masked like the run's other secrets.
- The fix lane's brief carries the repository's earlier fixes by the lane: the newest five
  `## Fix at` comments ci posted on its other pull requests, the findings each answered, and the
  reviewer's next verdict there. Background only, below the findings the run answers; a failed read
  leaves the brief as it was; `FIX_HISTORY=off` turns it off.
- The fleet-status check's expression evaluator reads only its own tables. A function, context or
  property named after something every JavaScript object inherits (`__proto__(x)`, `toString()`,
  a context `constructor`, `github.event.constructor`) used to reach Object.prototype: the fuzzer
  found `__proto__(...)` throwing a TypeError, and the others read as built-ins where Actions has
  none. They are now an unknown function (a plain Error), a missing context or property (null),
  or, when trusted, UNKNOWN.
- `actions/tree-tested` takes `pinned-checkouts`: other repositories a job checks out at a commit
  its own tree names, such as a full sha read from a file of the checkout. The job log must show
  each one checked out at a full commit sha, into a directory of its own under the workspace, and
  at that commit. A checkout of a repository not named there still runs the push in full, as does
  a second checkout of the job's own repository or a "HEAD is now at" line outside a checkout.
  Each checkout's repository, ref and path are read from the inputs the runner prints for it.
- The bump job in `redline-pin-bump.yml` may run 45 minutes, up from 30. Twenty callers at the
  measured rate need about 29 minutes with room to spare, so the next caller would not have fit;
  45 covers thirty. `scripts/redline/pin-bump.test.mjs` now also fails a limit of an hour or more,
  since the App token the job mints lasts an hour.
- The pin bump moves `askalf/redline-rubric` too: it is the twentieth repository in `CALLERS`
  in `redline-pin-bump.yml`, since the rubric is reviewed on the runner host like the others and
  the `askalf-pin-bump` App is installed there. Its review, public-text and post callers are bumped
  with each wave.
- `actions/tree-tested` also requires the pull request's job to have asked for the same runner
  labels as the job asking. A workflow whose `runs-on` depends on who opened the pull request (a
  bot's or a fork's pull request on a hosted runner, its push on a self-hosted one) tested on
  another machine than the push would, so that push runs in full.
- A new action, `actions/tree-tested`: on a push to the default branch it says whether the
  pull request merged as that commit already passed the same workflow, with every job and every
  step green, at a head whose tree is the pushed tree byte for byte, and whether the job asking
  ran there too, with one checkout its log shows was the head merged into a base the head holds. A
  caller declares the job the same on push and on pull request (`same-on-pull-request: true`) and
  skips its build and test steps when the action says so. A direct push, a moved main, a skipped
  or failed job or step, a job the pull request did not run, two checkouts, or a read that fails
  runs the job in full, as before. Replayed job by job against the last eight pushes of four
  repositories on 2026-11-12, it would have skipped 75 of 170 runner minutes. The pin bump moves it like the other actions.
- A second lens, off unless a caller turns it on. A caller on a self-hosted runner that passes
  `second-reviewer-login` gets every head the review approves read once more in the same job, as
  that account, with a second env file and rubric the host keeps for it, and
  `redline-post-verdict.yml` posts that verdict with the `second-reviewer-token` secret. The
  second lens has its own artifact (`redline-verdict-second`), history and round cap, never
  changes the job's result, and approves a pull request that only moves pins without a model call
  once every pin is seen to move in place to a commit on `ci-repo`'s main that is ahead of the
  one it replaces. With it a ruleset can require two approving reviews. Callers that pass nothing new run exactly as before. See "A second lens" in
  `scripts/redline/README.md`.
- A fallback stays inside the reviewer's model family. A review whose model was parked or
  unroutable continued on `REDLINE_FALLBACK_MODEL` whatever that model was, so a host that read on
  one vendor's models could have a review finished by another vendor's without anyone choosing
  that. `review.mjs` now uses the fallback only when it is of the stopped model's family
  (`modelFamily`: `claude`, `gpt`, or an unlisted id's leading name); otherwise the run logs why
  and fails, as it does with no fallback. A host that reads on a family other than Claude sets
  `REDLINE_FALLBACK_MODEL` to a model of that family: the default, `claude-opus-5-5`, no longer
  serves it. The hosted quickstart says how to choose the reviewer's family.
- A starter rubric for hosted mode is public at
  [askalf/redline-rubric](https://github.com/askalf/redline-rubric), linked from the README and
  the hosted quickstart. This repository still ships no prompt.
- `docs/hosted-quickstart.md`: the whole hosted-mode setup for a repository outside askalf, in
  order: the reviewer account, the three secrets, the two workflow files to copy, the ruleset,
  and how a pull request that changes a workflow or comes from a fork is reviewed by a dispatch.
- The dario sidecar of hosted mode is tested for real: `redline-sidecar-self-test.yml` runs the
  start step of `redline-review.yml` against the pinned dario image and a stand-in lock service,
  on a pull request that changes the review workflow or the test, and weekly.
- A new action, `actions/scorecard-publish-check`: on `workflow_run` of a repository's Scorecard
  workflow it checks that the run's result reached scorecard.dev, dispatches Scorecard once more
  when it did not, and fails when a dispatched run is unpublished too. A failed publish was a
  warning on a green run, and left askalf/pitlane's badge reading "invalid repo path" for fifteen
  hours on 2026-11-09. The pin bump moves its pins like the other actions'. This repository calls
  it from `scorecard-publish.yml`.
- The review has a hosted mode: a caller passes `hosted-runner` (such as `ubuntu-latest`) in place
  of `runner-label`, with the model endpoint's key and its own rubric as the `model-api-key` and
  `reviewer-prompt` secrets, and the review runs on a GitHub-hosted runner against any endpoint
  that answers the Anthropic Messages API (`model-url`, `model`, `deep-model`). No self-hosted
  runner, host file or local model endpoint is needed. `runner-label` is no longer a required
  input; a caller that passes it runs as before.
- Hosted mode can read the review through a dario sidecar on subscription seats: `dario-image`
  (pinned by digest), `dario-lock-url` and the `dario-lock-token` secret in place of
  `model-api-key`. The job starts dario on the runner's loopback with a key made for the run, and
  dario takes its seats from the lock service's account registry.
- The account whose dispatched reviews are trusted is an input, `dispatch-actor`, of the review
  and the post (default `askalf`, compared without case). Before, only askalf's dispatch was
  posted or read as history, so no other repository could review a pull request that changes a
  workflow.
- The round cap counts only heads a model read, since Redline's newest approval. A cap verdict
  (`rule:round-cap`) is not a round, not the head a delta is read from, not an earlier request for
  the model to check, and not the request the next cap quotes; before, every push past the cap
  added a round and each cap quoted the one before it. A cap verdict does carry the count it states
  and the request it quoted, so once capped pushes fill the verdict history a run reads, the PR stays
  capped and the cap still quotes the real request. An approval, a re-read's included, clears the
  count, so a PR that met the bar and then moved is read again instead of capped.
- A low-risk approval posted under the reviewer's login from the file list alone (its body opens with
  `**Deterministic approval`) is never read as Redline's verdict: it is not reused as a standing
  verdict, not a judged head for the delta, and not a round. Before, a head Redline had not read could
  pass on it.
- A `misleading-text` finding on the pull request's description is reported as minor and never
  blocks: the description is not what ships. Attribution and a secret there still block.
- A Redline round after an earlier verdict reads the delta first: the brief's diff is the compare
  of the head last judged and this one, and the whole change is one `redline_diff` call away
  (every file, or one path). A finding may quote either. A first review shows the whole change.
- Redline reads its own earlier verdicts from the pull request's runs, not only from posted
  reviews, so a round on a repository where nothing is posted still sees the last; the brief asks
  for every blocking finding in the one review; and after `REDLINE_ROUND_CAP` request-changes
  rounds on one pull request (default 4, by head) a new head is not read: the run asks for changes
  once more without a model call, quotes the last request and leaves the pull request to a person,
  under the rule `round-cap`. A dispatch with `reread` reads that head after all. `zipEntry` moves
  to `zip.mjs`, shared by the post and the review.
- Public text fails on dash overuse, not on a dash: five or more added lines that are also more than
  one line in twenty. A dash or two in normal text passes, and a pull request from a fork is not read
  for dashes at all. Credits to a model or an AI tool are read as before.
- The scripts' input parsers are fuzzed with Jazzer.js: the pull request text and patches the public
  text check reads, the workflow files the fleet-status check reads, the caller workflows the pin
  bump rewrites, and the run record, patch and artifact the verdict post reads. `fuzz.yml` runs
  every target weekly, on demand and, for a change to a target or the script under it, on a pull
  request; `cflite.yml` is a coverage report, because ClusterFuzzLite cannot fuzz JavaScript. A
  job named like a built-in property (`constructor`, `toString`, `__proto__`) in a caller
  workflow is read as a job by the pin bump's permission check, not as that property.
  The fleet-status check reads a matrix key with no space after its colon, and a matrix of more than
  256 jobs (which Actions refuses), as unreadable, where it threw or ran out of time.
- This repository's own pull requests run the public text check. `public-text.yml` here is the
  called workflow, so `public-text-check.yml` calls it from the checkout and reports the same
  `public-text / check` a caller does, with the script fetched at the base commit.
- The values that named askalf in the reusable workflows are inputs with today's values as their
  defaults, so every caller runs as before: `env-file` and `prompt-file` (review and fix),
  `reviewer-login` (review and post) and `ci-repo` (review, post, fix and public-text), which the
  on-main check, the script checkout and the poster's trust check all follow. The pin bump takes a
  fork's callers from the repository variable `REDLINE_CALLERS` and its runner labels from
  `REDLINE_PIN_BUMP_RUNS_ON`. A `REDLINE_CI_REPO` or `REDLINE_REVIEWER_LOGIN` that is not a
  repository or a login stops the script when it loads.
- The fleet-status action runs on the runner's own Node and reads its statuses in two parallel
  rounds (#161), runs on a label event only for the `verified` label (#159), and accepts a
  self-test that runs on every pull request (#157).
- The fix lane sends `FIX_EFFORT` on its first round and `high` or more on later ones (#163).
- Redline's verdict posts from a `workflow_run` job in each repository, on a GitHub-hosted runner
  (#148, #151, #153).
- A forced pin-bump run gets 30 minutes, enough for the whole caller list (#166).
- The fleet-status checker escapes a pattern as a whole (#162).
- Security floor: licence, policies, CodeQL and Scorecard (#144). The README describes the gate
  beside the runners and the integrity check (#143, #147, #149).

## October 2026

- Review: changed files go with the brief and are read 1,000 lines at a time (#120); each review
  has its own conversation id for the cache key (#132); a review reads the pull request's earlier
  requests for changes (#56); a workflow can hand the review facts from outside the checkout
  (#44).
- Review routing: routine pull requests on `REDLINE_MODEL`, sensitive or large ones on
  `REDLINE_DEEP_MODEL` (#46), pin bumps and image files kept off the deep model (#50), deep reads
  on their own key (#52), and a fallback when the endpoint reports the model unroutable (#28).
- Fork pull requests: read on a dispatch, after the contributor gate, with nothing from them run
  (#65); a fork repository runs on GitHub's runners (#18, #29).
- `local.mjs` reviews a branch before the push (#123, #125, #129).
- Public text: fails a pull request that adds an em or en dash (#111) or whose text credits a model
  or an AI tool (#113, #115).
- Fix lane: never edits a file marked redline-protected (#12); answers a finding on the pull
  request description (#15); runs the checkout's commands as a separate run account (#17, #26);
  reaches the model endpoint through a key socket, so no runner holds the key (#20); can edit a
  `.github` file the pull request itself changes (#42); runs on the repository's fix-lane runner
  (#58); commits with its subject only (#110).
- Pin bump: batched into waves spread over hourly runs (#27, #35, #61, #62); never moves a pin
  ahead of the permission it needs (#67); finds the calling job from the workflow's structure,
  not its text (#68); moves drift-report and fleet-status action pins too (#38, #48, #70);
  skips callers whose workflows are unchanged since they were found at the commit (#139).
- New actions: `drift-report` (#37), `checkout-with-retry`, folded in from its own repository
  (#72, #74, #78, #79), and the fleet-status lanes and checker (#121, #134, #135).
- Captured data marked redline-protected is not read as public prose (#59).

## September 2026

- The truecopy gate pins the reviewer's tool surface (#1, #2).
- The review continues on a fallback model when the primary is parked (#3).
- Dispatch mode for heads a `pull_request` run cannot vouch for (#4).
- The fix lane names every tool `fix_*` and names failed tests in its notes (#6, #7).
- The pin bump's token needs Workflows read and write (#9).
