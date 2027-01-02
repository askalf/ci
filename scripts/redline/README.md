# Redline in CI

Redline is the gating code review on Sprayberry Labs' public repositories, and this directory is
the whole of it: the review, the first-party fix that answers a review, the build that turns a
ticket into a change, and the pin that ties each repository to one commit of them.

## The review: `redline-review.yml` and `review.mjs`

Each repository's `.github/workflows/redline.yml` runs on `pull_request` and calls
`redline-review.yml` at a pinned commit, on that repository's `redline` runner (ephemeral, its own
account, reads only). `review.mjs` gives the model the PR, its diff and the changed files in full (numbered, up to
120,000 characters in all, larger ones named for `redline_read`), read-only tools over the
checkout, and ends when the model submits a verdict. The job's status is the verdict: APPROVE
passes, REQUEST_CHANGES fails. The finished review goes up as the `redline-verdict` artifact, and
the post below puts it on the PR as `sprayberry-redline` after checking where the run came from. The reviewer's brief is
`/etc/askalf/redline-prompt.md` on the runner host, named by `REDLINE_PROMPT_FILE`, never a file in
this repository; `review.test.mjs` runs it all against a stubbed GitHub and model, with the three-line
stand-in in `test-fixtures/`. `tools.json` is `TOOLS` as a file, pinned in the repository's
`truecopy.lock` and verified by `truecopy-gate.yml`; `dump-tools.mjs --check` fails when the two
drift apart. The file list must be of that
head and number what the pull request counts, or the run fails. A finding must quote the diff, the PR text or a commit message, or, for a changed file
the diff could not show, that file in the checkout. The changed files sent in full are there to read, not to quote:
an unchanged line in one cannot carry a finding. A changed file the base commit's root
`.gitattributes` marks `redline-protected` (captured payloads, vendored code) is named in the brief
as captured data: a wording finding on it (its own rule `reads-as-generated`, `ai-attribution` or
`misleading-text`; each finding carries a rule) is sent back once and then dropped, since nobody
writes that text by hand. A correctness or security finding, or a secret, stands there as anywhere, a finding there
with no rule is asked about once and then stands, and a mark the pull request itself adds counts
for nothing until it has merged. A pull request Dependabot opened (author `dependabot[bot]`, an
account of type Bot) has its description read without the text Dependabot copies in from the
dependencies' repositories. The description is read from the top as the form Dependabot writes,
and Markdown is not interpreted. A copied block is the line `<details>`, then the exact line
`<summary>Release notes</summary>`, `<summary>Changelog</summary>` or `<summary>Commits</summary>`,
then the text Dependabot's renderer writes (no blank line, no markup but that renderer's elements
and its one comment, no details tag's text) up to the line `</details>`. It becomes one line in
the brief that names it, so a finding cannot quote it. A line with no markup but `<br />` that
opens no code fence is kept. At the first line that is neither, the filter stops, and the rest is
read as any description is: where the form is in doubt the text is read, not left out. The blocks are known by their shape, not by who wrote them:
a block of that shape someone adds to a Dependabot description is left out too. `local.mjs` packs the author's account
type with `--pr`, so a local review reads such a description the same way. A `reads-as-generated` finding (how a sentence reads) is minor
wherever it is, whatever severity the model gave it, and so is a `misleading-text` finding on the
pull request's description (the file the model names `PR description`): the description is not
what ships and an author edits it in seconds. A review that asked for changes only for such
findings approves; attribution and a secret in the description still block. When at least one
of the findings eased that way is a claim in the description, and the reviewer has a turn left,
it is asked once which side is wrong before the review approves: a defect the code would have
whatever the description said can be given at its code line instead, where it is weighed like any
other finding and can block. The question gives the reviewer that one chance; it does not move
the finding itself. A review held only by wording is not asked. A review that gives the same
answer again approves, and its body says that it asked for changes only for findings that do not
block. `redline_search` runs in a child process killed
after 10 seconds, so a pattern that backtracks without end cannot stall the review.

Hosted mode. A caller with no runner host passes `hosted-runner` (a GitHub-hosted runner label)
in place of `runner-label`, and the `model-api-key` and `reviewer-prompt` secrets. The step `Check
where the review runs` checks that exactly one runner is named and, in hosted mode, writes the two
files a host would carry under `$RUNNER_TEMP/redline-hosted` (owner-only): an env file with
`DARIO_URL` (`model-url`, https only), `DARIO_API_KEY`, `REDLINE_MODEL` and `REDLINE_DEEP_MODEL`,
with `REDLINE_PIN_MODEL` and `REDLINE_FALLBACK_MODEL` set empty, and the rubric. The review step
reads those paths in place of `env-file` and `prompt-file`. A self-hosted caller that passes either
secret, `model` or `deep-model` is refused (`model-url` has a default and is not checked there), and
so is a value with a line break, which could add a line to the env file.
With `dario-image` (pinned by digest), `dario-lock-url` and the `dario-lock-token` secret in place
of `model-api-key`, the endpoint is a dario sidecar: the env file names `http://127.0.0.1:3456`
with a key made for the run, a third owner-only file, `dario.env`, carries that key, the lock
service's address and token and the two shared-registry switches, and the step `Start the dario
sidecar` runs the image with it on loopback and waits for `/health`, with no try started once a
minute has passed. `sidecar.live.test.mjs` runs that step for real, against the pinned dario image
and a stand-in lock service with one made-up seat, in `redline-sidecar-self-test.yml`: dario takes
the seat, the step sees it ready, and dario asks for the run's key. No model is called. `Stop the dario sidecar`
removes the container and its volume.

Rounds. A round after an earlier verdict reads the delta first: the brief's diff is GitHub's
compare of the head Redline last judged and this one, and the whole change against the base is one
`redline_diff` call away (every file, or one path); a finding may quote either, since both are in
the corpus. A first review, or a delta that cannot be read, shows the whole change. The delta
holds only files the pull request changes, at this head or at the head last judged: a merge of the
base branch puts the base's own files in the compare, and those were reviewed where they landed.
When the files the pull request changed at the head last judged cannot be read whole (that compare
fails or lists 300 files), the delta keeps every file. When nothing of the pull request's moved,
the whole change is shown. A head that only merges the
base into the head Redline last approved is not read at all: when it is one merge commit onto the
approved head, with the message git writes for a merge, of a commit on the base branch, and its
tree is the clean merge of the two (git merge-tree in the checkout), the approval carries to the
head with no model call and no round. A fork's merge is read, and so is a head the checkout cannot
fetch the commits for (a private repository's checkout keeps no credentials), and so is any head of
a pull request whose base branch was ever changed or rewritten: a stacked pull request moved onto
main brings its parent's commits, which the approval did not read. A re-read reads it, and a
carried approval does not answer one.
The brief asks
for every blocking finding the diff grounds in the one review. Its section on the earlier reviews
opens with the count of the rounds so far, the count the round cap uses: it shows only the newest
three of the earlier requests, and a review given those and no count took them for all there
were. It asks the review to check each earlier finding against the
head and to report whatever else it finds in the one round; which of that blocks at this point of
the pull request's review is the prompt's to say, and the brief says nothing of it.
Redline's earlier verdicts on the PR go to the model as data: the posted reviews, and, for a head
nothing was posted at (every head on a private repository, where the post never runs), the
`redline-verdict` artifact of the PR's earlier dispatched runs, read with the job's own token: the
runs are looked for in the repository's finished dispatches on the default branch made since the
PR opened, in at most ten listings of 100, each after the first asking for the runs made at or
before the oldest one the listing before it returned (or, when every run of a full listing was
made in one second, for every run made in that second, finished or not, page by page, and then
for those made before it), and the newest 40 of the PR's are read. An artifact is kept seven days, so a
verdict older than that cannot be read from its run; a newer round-cap notice still states the
count it was capped on. Only
the dispatch account's dispatches of `redline.yml` on the default branch are read (askalf, or the
login a caller passes as `dispatch-actor` to the review and to the post): they ran the default branch's
workflow files, which neither the PR nor its base branch can shape. A `pull_request` run ran the
head's own files and is never read; on a public repository its verdict is posted and comes in with
the reviews. After
`REDLINE_ROUND_CAP` request-changes rounds on one PR (default 4, counted by head; 0 turns it off),
a new head is not read: the run asks for changes once more without a model call, says why, quotes
the last request and leaves the PR to a person, under the rule `round-cap`. A dispatch with
`reread` reads that head after all, for two more rounds: once the PR has had its cap and two
rounds more, a dispatch with `reread` gets the notice too, and the notice, a push's there as well, says to cut
the change down or split it. A re-read reads a head past that only while the PR carries the label
`redline-reread`. A verdict already standing at the head, posted or in a run's
artifact, is reused, and the run writes it to its own `verdict.json` so every finished run carries
the verdict of its head.

A request for changes names what blocks. The review is taken as one only with a blocking finding,
or, when part of the change could not be read well enough to approve it, with `unread` saying
exactly what; the body then says it under "Could not read well enough to approve". A request for
changes with neither goes back to the reviewer as an error, to name what blocks or approve: every
request for changes is a round, which the round cap and the hold count, and one that names nothing
would spend a round on nothing.

A blocking finding can be held to a ground. The prompt says on which grounds a finding blocks and
names a rule slug for each; a host that sets `REDLINE_BLOCKING_RULES` to those slugs (separated by
commas or spaces) has the review check that each blocking finding carries one of them as its
`rule`. A finding given as blocking under another rule, or under none, goes back to the reviewer
once, where the review has a turn left: it gives the finding the listed rule that holds for it and
says why, or makes it minor. A finding still off the list after that, or one submitted on the
review's last turn, is listed under Minor, and the body says so in a note. Under a list, where a
blocking finding is left, the footer's `rule:` is the rule of one of them, whatever rule the
reviewer gave the review. A review that asked for changes with nothing else is posted as an
approval, with a second note saying that it is one. Where a blocking finding
was also dropped from that submission (a quote that is not in the diff, the wording of captured
data), nothing weighed it, so the request stands with a note that asks for a new read, as it does
when every blocking finding was dropped. `REDLINE_CLOSING_RULES` is a second list for a pull
request with rounds behind it, and `REDLINE_CLOSE_AFTER` (1 to 999) the count of request-changes
rounds from which it replaces the first, for a prompt that lets a late review block on less; the
two are set together. A re-read is held to the list of its round like any review, and a request
that names what could not be read (`unread`) carries no blocking finding, only minor ones if any,
and is not touched. With no list
set, this check is not made and a review is weighed as it was without it: a wording finding still
never blocks. The list holds slugs only, never `none` or `round-cap`; a value that is not such a
list (commas with no slug among them are one such value; only a blank value is no list), a count
out of range, or one of the closing pair without the other ends the run before a
model is called, with an error that names the setting and not its value. The run's log lists each
blocking finding of the verdict, list or no list, by its number among them (the number its
heading has in the review body) and the rule it carries, and no text of the finding.

An approval the reviewer submits says what it checked. Its summary has at least 8 words holding a
letter or a digit, what the change does and why it holds; a shorter one goes back to the reviewer as
an error. (A request for changes held only by wording findings is posted as an approval with the
summary it was written with, which this does not lengthen.) `unread` goes only with a request for
changes that has no blocking finding; with a blocking finding or an approval the submission goes
back. Review text is plain prose: markup of
a tool call itself (`<parameter ...>`, `<invoke ...>`, `function_calls`) in a summary, a finding's
problem or `unread` goes back too, while a suggestion, which is code, may hold any markup, and HTML a
change uses (`<details>`, `<summary>`) is not that markup.

Where the host sets `REDLINE_LOCAL_READS` to a directory, there is also a hold for a local review.
After two request-changes rounds, a head of a pull request whose author GitHub calls the owner, a
member or a collaborator is read only when an approving local review of that very commit is on
record in the directory (`local.mjs`, below, writes the record when its review on the host
approves). A record names the commit, the repository the review read it as and the model it was
read on; one is taken only for the pull request's own repository, its base (compared without case),
and the host's routine or deep model now. A record of another repository, of any other model (the
fallback and the pin-only one among them, or a model the host no longer pins), or of the version
before, which named neither, holds the head as no record does, and the run's log says why. Where
the review runs for someone else (a review door on the runner host), the host sets
`REDLINE_LOCAL_REPO` to the one repository it may review for, and `local.mjs review` refuses a pack
that names any other, or none, exit 2, before a model is called and with nothing on record. Set but
blank, or not an owner/name, it is an error too (exit 2, before any host file is read): only a
setting that is not there leaves the review unrestricted.

What a record binds and what it does not. It binds a sha to a repository and a model; it does not
bind the sha to the tree the review read: the pack says which commit it is, and the review reads
the tree the pack carries. A review run by hand on the host (`local.mjs`'s `read` over ssh, with
`REDLINE_LOCAL_REPO` unset) is the host's own and trusted as such: its record names whatever
repository its pack names. Either way a record buys only a read of that head past the hold, under
the full round cap, never an approval. A head with no record gets the cap's notice at two rounds, under the same rule
`round-cap` and with no model call; the notice says that the cap is two for a head with no record
and what it is for a head that has one. For a head that has a record the round cap stands as
before, and at the cap the cap's own notice is given whether or not there is a record.

Rounds are counted as for the cap, by the same code: the larger of the heads the history shows
and the count a notice there states, from Redline's newest approval on. The hold takes the
limits of that count with it:

- A run reads the newest 40 verdicts. On a pull request with enough held pushes for its first
  requests to leave that window, heads read after the notices add to what the window shows and
  not to the count the notices state, so the count can come out lower than the rounds there
  were. The notices still state two or more, so a pushed head is still held without a record;
  what comes out lower is the count the round cap is compared with.
- A run's verdict stands at the time its run was made. A run that GitHub runs again keeps that
  time, though its verdict was given later; that is how the round cap orders a re-run too.

A verdict standing at a head is reused when a run reads that head again (the branch moved back to
it). The run writes it to its own `verdict.json` with `standing_since`, the time it was first
given, and it is read back at that time: a reused approval does not clear requests made since it
was given, and a reused notice does not carry its count past an approval given since. (A verdict
posted on a public repository keeps the time it was posted, and a copy beside it is not read.)
- A dispatch with `reread` reads a head whatever is on record, up to the limit on re-reads past
  the round cap.

An author
from outside the repository cannot run the review on the host, so no hold is put on one. A
dispatch with `reread` reads a held head, as it reads one past the cap, and under the same limit.

A record is a file named `<full sha>+<binding>.json`, the binding the sha-256 (hex) of the
repository lowercased, a newline and the model, one per commit, repository and model, that holds
`{"version":2,"head_sha":"<sha>","repo":"<owner/name>","model":"<model id>","verdict":"APPROVE","at":"<time>"}`
in at most 4,096 bytes. A record of that version under the earlier name, `<full sha>.json`, is still
read; none is written there. It is
opened with a link refused at open and without blocking, and what was opened is what is read. A
system that cannot refuse a link at open takes no record at all, so every head past two rounds
is held there. A file by that name that is not such a record is not taken, and the log names the
file without its content. Whoever can write the directory can have any head
read and nothing more: the head is then reviewed as any head is. The account the review runs
under needs to read the directory and should not be able to write it.

### The trust boundary

A repository can state who its owners trust inside it, such as the accounts on a runner host or a
job's own commands, in `.github/redline-trust.md`. The review asks GitHub for the entry at that
path in the default branch's tip commit: the request names the repository and the path and no ref,
so the pull request's head and base branch have no say. Only a regular file counts, by its git
mode; a link there is not followed.

The text is appended to the system prompt, each line quoted, under a heading and a sentence that
say where it was read from. The message that carries the pull request never holds it, and nothing
from the pull request is put in the system prompt, so a description that copies the heading is
only a description. How a finding is weighed against the boundary is the prompt's rule; this
script only delivers the text.

No entry at the path, an entry that is not a regular file, and a binary file are no boundary. A
text GitHub does not send whole, or one past 8,000 characters, is not given at all, and a read
that fails gives none either: the log says so in each of those three cases, and the change is
reviewed without a boundary. An error in GitHub's answer is a read that fails, unless it is the
one that says the path is not there. The text is not added to what a finding may quote. A pull
request that changes the file is reviewed under the one already on the default branch.

### A second lens

A caller on a self-hosted runner can have every head the review approves read once more, in the
same job, by a second reviewer account: it passes `second-reviewer-login` to
`redline-review.yml` and to `redline-post-verdict.yml`, and that account's token to the post as the
`second-reviewer-token` secret. The second read is `review.mjs` again with `REDLINE_LENS=second`:
the same tools and the same hardening, as the second account, with the env file and rubric the
host keeps for it (`second-env-file`, default `/etc/askalf/redline-second.env`, and
`second-prompt-file`, default `/etc/askalf/redline-second-prompt.md`). The env file takes the
same keys as the first, so the host chooses the second reader's model, fallback and round cap
there. A second lens is worth its turns when it differs from the first: another vendor's model, a
narrower rubric, or both.

- Its verdict is the `redline-verdict-second` artifact, and its history is its own: the earlier
  verdicts it reads, and the rounds its cap counts, are the second account's.
- It never changes the job's result, which stays the first review's verdict. A second lens that
  asks for changes says so in its posted review; one that could not finish leaves no verdict, and
  a re-run of the job gives the head one.
- A pull request that only moves pins is approved without a model call once three things are
  seen: every changed line is a pin of `ci-repo` replaced in place by the same pin at another
  commit, every commit it pins is on `ci-repo`'s main, and each is ahead of the commit it
  replaces. That approval opens with "Deterministic approval" and says no model read the head. A
  pin swapped for another action's, added, deleted or taken back to an older commit, a commit that
  is not on main, or a compare that cannot be read, sends the head to the model like any other.
- Hosted mode has no second lens: it reads host files, and the workflow refuses the input there.

With a second account that has write access, a ruleset can require two approving reviews: the
first review's and the second lens's, each at the current head.

### Model pins and the models record

The env file may name `REDLINE_MODELS_FILE`, an absolute path to a file of model pins on the
runner host. It holds no secret, so it can come from a reviewed repository through the host's
deploy instead of being typed into the env file. Its `REDLINE_MODEL`, `REDLINE_DEEP_MODEL`,
`REDLINE_PIN_MODEL` and `REDLINE_FALLBACK_MODEL` replace the env file's (the log says so when the
two differ), and a set name whose file cannot be read ends the run. `<KEY>_TRACKS` names the
family a pin follows, as a model id with one `*` for its version: `gpt-*-sol`, `claude-opus-*`.

The same file may set `REDLINE_ROUND_CAP`, the one setting in it that is not a model, so a
host's round cap can come from a reviewed repository too. It replaces the env file's, and the
log says so when the two are not the same count, giving the env file's value only when it is
one. Both are read trimmed.
There it must be a whole number from 0 to 999 (0 turns the cap
off): anything else ends the run. The env file's own `REDLINE_ROUND_CAP` is read as before, and a
value there that is not such a number counts as the default.

The file may set `REDLINE_LOCAL_READS` too, the directory of local review records (the hold,
above): an absolute path, or blank for no hold. It replaces the env file's, with no note in the
log. The value judged is the one left after the models file is laid over the env file: when
that is set and is not an absolute path, a review in CI ends, and a local review goes on and
leaves its approval off the record (below). A relative path in the env file that the models
file replaces with an absolute one is never judged.

The file may set `REDLINE_BLOCKING_RULES`, `REDLINE_CLOSING_RULES` and `REDLINE_CLOSE_AFTER` too
(the grounds a blocking finding is held to, above), so the lists come from the repository the
prompt that defines them comes from. Each replaces the env file's, with no note in the log, and
the three are judged together once both files are read.

The file may set `REDLINE_SMALL_LINES` too. Unset or 0, every change is read. Set to a whole
number from 1 to 999, it has a small documentation change approved without a model call: a change
to code, configuration or anything else is always read. A change is small when all of these hold:

- every review of the repository is a dispatch: the caller is in askalf and runs on a
  self-hosted runner, so its pull_request call skips the job (`REDLINE_DISPATCH_ONLY`, which
  redline-review.yml sets). A pull_request run's verdict is in no history the review reads, so a
  caller reviewed on pull_request too has every change read;
- its author is the repository's owner, a member or a collaborator, and its branch is in the
  repository itself;
- the pull request read shows it is this one (its number, a whole opening time, its base
  repository, ref and commit), and a read of the repository gives the same default branch: the
  history is searched over that window and that branch. The read made just before the approval
  must give the same number, opening time, base, head, author's standing and counts, or the run
  stops;
- the diff of the head shows a patch for every file that opens with a hunk and holds as many
  added and removed lines as the file counts, at least one, and changes fewer lines in all than
  the number set. A binary file, a rename or a mode change alone, and a diff too large to show
  have no patch or an empty one, so a change with one is read;
- that diff holds as many files and changed lines as the pull request itself counts, and no file
  twice, and shows it is the comparison asked for: its base commit is the base, and it lists
  every commit it counts, the head last. A diff that came back short is not measured, and the
  head is read;
- every file has a name and a status GitHub gives, a renamed or copied file names the file it
  came from, and no other file names one; a diff that does not is read;
- every file, under either name of a rename, is documentation by its extension (`.md`,
  `.markdown`, `.rst`), on no path the deep model reads, and under no directory or name that
  starts with a dot (`.github/` and the rest are read by tools). Source, configuration, build,
  package-manager, ownership, submodule, workflow and action files, and every other kind, are
  always read: no list of names can hold every file a tool runs or installs from. MDX compiles to
  code, so it is read too, and so are the documents an AI agent reads as its instructions
  (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, a skill's `SKILL.md`, and anything under a `prompts`,
  `skills` or `agents` directory). A submodule pointer is always read too;
- the run was handed no pinned change: a pull request that moves a pin is reviewed with what the
  pin brings in, which no diff here shows;
- Redline has asked for no change on the pull request since its last approval, and the run is
  not a re-read. The earlier verdicts must all have been read for that, and only an answer that
  shows it is whole counts as read: a listing of the posted reviews, of the runs or of a run's
  artifacts that failed, came back as no list, holds another number of rows than the count
  GitHub gives with it, lists one row twice, or has a row without the fields it is told by (a
  posted review's state, one GitHub gives, its author's login, commit, submission time and body;
  a run's actor, title, path, event, branch and creation time, a conclusion GitHub gives for a
  completed run, agreement with the query (redline.yml, a dispatch, the default branch, this
  repository, and the status and window of creation times it asked for) and a whole title naming this repository; an artifact's name and whether it expired), a run that does not show one verdict artifact of its
  own (any artifact listed for it naming another run or none, two verdict artifacts, or an
  artifact another run's listing gave too), any dispatch of the pull request that stopped before
  its conclusion (cancelled, timed out), whatever its artifacts (it may have stopped while its
  verdict was uploading), a posted review of another pull request, a verdict
  artifact that is expired, malformed or for another head, and a run with no verdict artifact
  listed that failed (a request fails the run, and so does a verdict upload that failed) or was
  made 29 days ago or more (its verdict artifact is kept 30, and once deleted is listed no more),
  may each hide a request, and the head is read. For the second lens, a run with no
  `redline-verdict-second` artifact listed may hide one whatever its conclusion: the second
  review and its upload may fail without failing the run;
- a page of a listing that comes back as no list fails the run, and the posted reviews must hold
  no row after the ones read (the next position, read one row to a page, comes back empty), since
  GitHub gives no count for them;
- the pull request's base is the same ref and commit when the approval is given as when the diff
  was measured; a retarget or a new base commit in between stops the run;
- the dispatched runs of redline.yml made since the pull request opened fit on one page of the
  listing (fewer than 100): a search over more pages cannot show that no run fell between two of
  them, so on a repository that busy the head is read;
- Redline has not asked for changes at any head it also approved there (a model's approval, a
  carried one, a small change's or a pin move's), posted or only in a run's artifact, in whatever
  order the two are dated: the round count may not see such a request (a run's verdict is left
  out at a head with a posted one, and a re-read dispatched before an approval posted is dated
  before it, though it answered after);
- one listing of the dispatches since the pull request opened, of every status, made before the
  search of finished runs, shows it is whole on one page; no run of the pull request other than
  this one (told by its GitHub run id) is unfinished in it, at any head (it may yet ask for a
  change: a re-run of a re-read at this head is queued in another concurrency group than an
  ordinary dispatch), and that search checked the artifacts of every finished run of the pull
  request in it (a run re-run between the two is in one and not the other, and a run that search
  does not trust, such as one re-run by another actor, is never checked);
- the run is its first attempt (`GITHUB_RUN_ATTEMPT` is 1): a re-run attempt keeps its run's id,
  and its earlier attempt's verdict, which its own upload replaces, is in no listing of finished
  runs. Neither approval nor the reuse of a standing one is given on a later attempt;
- every finished dispatch of the pull request shows its first attempt in both listings: a retry
  keeps its run's creation time, so its verdict is dated before what came after the first
  attempt (a request at a head the branch went back to reads as older than a later approval at
  another head), and its upload replaced the first attempt's verdict.

Anything else is read as before. The approval opens with "Small change approval" and says no
model read the head. It names the base it was measured on, ref and commit, in a marker; the post
job posts it only while every read it makes of the pull request shows that base, and a later run
at the same head takes it as the standing verdict only on that base and only when every check
above on the history still holds (no request of Redline's at that head, posted or in a run's
artifact, among them), with the limit still set above the lines it counted and no round opened since (a request at another
head after its newest approval); otherwise the head is read again. In the
post job a small change approval keeps out only another small change approval on the same base,
never a model's verdict, so the read that replaces it is posted. Every time a listing gives (a review's submission time, a
run's creation time) must be whole, as GitHub writes it, for the history to count as read. It is not a deterministic approval: it stands as Redline's verdict at the
head, so whatever merges on Redline's approval merges on it, with no model having read those
lines. No later round reads its delta from that head, no approval is carried from it, and a
re-read is not answered by it. Each lens reads the setting from its own env file and models file, so a
host with a second lens sets the number for both for a small change to go unread by both. The
models file's value replaces the env file's, with no note in the log. In the models file a value that is not a whole number from 0 to 999 ends the
run; in the env file such a value counts as 0.

Every run lists the models dario serves on `GET /v1/models` (its Claude catalog and the ChatGPT
seat's models, whatever the key), prints them in the log, and writes `models.json`: the pins, their
families, the newest of each family in the list, the pins behind it, the whole list, and the model
the review was read on (`answered_by`, null when no model was called). It goes up as the
`redline-models` artifact, and the second lens's as `redline-models-second`, whatever the review's
outcome. A list that cannot be read is a warning in the log, and the review goes on. In a family's
version, numbers are joined by `.` or `-` and each part after the first has at most two digits, so
a dated snapshot (`claude-opus-5-5-20261001`) or a variant (`gpt-6.2-sol-mini`) is never the newest.

### The model bump: `model-bump.mjs` and `redline-model-bump.yml`

Every six hours, and on dispatch, `redline-model-bump.yml` reads the newest `redline-models` record
from this repository's Redline runs and the newest `redline-models-second` record from
`RECORDS_SECOND`'s, each from a dispatched or scheduled run on that repository's default branch. A record older than seven days, or one with an empty list, is passed over. It
then reads each lens's pins file on the pins repository's default branch
(`deploy/redline/redline-models.env`, `deploy/redline/redline-second-models.env`) and moves every
pin with a `<KEY>_TRACKS` line to the newest id of that family in the record's list. A key on more
than one line, or a family that matches nothing, leaves its pin.

When a pin moves, the bump opens one held pull request on `redline/model-bump` with every move:
- each pin's family, old and new model;
- the run the record came from and the whole list.

An open pull request that already proposes the same files is left alone. One that proposes others is
updated: the branch is moved to a new commit on the default branch's head, never to the head itself,
which would close the pull request. A person merges it; until the dario keys allow the new models,
reviews on them are refused. It writes with the pin bump App's token, minted for the pins repository
with Contents and Pull requests only. The pins repository is named in the repository secret
`REDLINE_PINS_REPO` (owner/name), so the log shows it masked, and the bump reports its pull
request by number, not by address. With no such secret the job says so and stops, green. It reads the records with the job's own token, which reads
this repository's runs and a public repository's artifacts (askalf/redline-rubric is public). A
private records repository would need a token with Actions read there: without one its read
fails, that lens is skipped with a warning, and the other still moves.

## The post: `redline-post-verdict.yml` and `post.mjs`

The review job runs the workflow files a pull request brings with it, so it never holds the
reviewer token and its `verdict.json` says `posted: false`. Each repository's
`.github/workflows/redline-post.yml` runs on `workflow_run` of its Redline workflow and calls
`redline-post-verdict.yml` at a pinned commit, passing the secret `REDLINE_REVIEWER_TOKEN` as
`reviewer-token`. The post runs in the calling repository's environment `redline-post`, which can
hold that secret and the second reviewer's and be limited to the default branch; one that is not
there is read from the repository. A `workflow_run` job always runs the default branch's
copy of its file, so a pull request cannot change what this job runs or where the secret goes
until that change is reviewed and merged, and it runs on GitHub's runners, a machine no pull
request's job has touched. `post.mjs` reads every fact it judges from the GitHub API with the
read-only workflow token and posts only when all of them hold: the run is the PR's own Redline run
at its current head (or the repository owner's dispatch of it on the default branch, for a head
that run cannot vouch for), a pull_request run's PR changes no workflow or action beyond a pin bump
of `redline.yml`, the run called `redline-review.yml` at the sha `redline.yml` pins and that sha is
on main, the artifact's `verdict.json` names this PR and head and agrees with the run's
conclusion, an approval names the pull request's base as the one it was reviewed against, and
`sprayberry-redline` has not reviewed the head yet (for a re-read: has not read it
since the dispatch, so a round-cap notice the PR's own run posts after the dispatch does not stop
it). The last is read again just before the post, which is sent once and never retried. A verdict refused under these rules ends
with a warning, a failed read or post fails the run so a re-run decides again, and
`post.test.mjs` runs it all against a stubbed GitHub.

For a caller that runs a second lens, the post job runs `post.mjs` once more with
`REDLINE_LENS=second`, the second account's login and its token. The rules are the same, read
against the `redline-verdict-second` artifact and the second account's reviews, except that the
second verdict is posted only from a run that concluded success (the second lens reads only a
head the first review approved, and its own verdict never sets the run's conclusion), and a run
with no second artifact is skipped without a warning.

## Before the push: `local.mjs`

The same review, of a local branch that has no PR head yet, so a round of findings costs a minute
instead of a push, a CI run and a dispatch. `local.mjs pack` runs in the repository to review and
writes a tar to stdout: the change as `review.mjs` reads a PR from GitHub (per-file patches, commits,
the base commit's `.gitattributes`, the trust boundary) and the head's tracked files. Both are what GitHub and the CI
checkout hold, whatever the local config says: each patch is its own diff record of the committed
text in git's default form, from the repository root, and each file is its committed bytes (no
export, eol or filter attribute applied; a symlink is a file holding its target). With `--pr <n>`
it also reads that PR's title, description and Redline's earlier requests through `gh`; without
it the title is the last commit's subject (`--title` and `--body-file` set them). `local.mjs
review` runs on the runner host, where the env file and the prompt are, and calls the same
`reviewChange()` with the same model routing and grounding. It reads on the models the review in
CI reads on: the env file's, with the pins of its `REDLINE_MODELS_FILE` laid over them, and it
prints which. It holds a blocking finding to the same lists of rules, read from the same two
files. It posts nothing; it exits 0 on APPROVE, 1 on REQUEST_CHANGES and 2 when no review
finished.

The trust boundary in a pack is carried only for the repository `--repo owner/name` names. Neither
the clone nor its origin is read for it; without `--repo`, `pack` carries none and says so. With
it, `pack` asks github.com the review's own question through `gh api --hostname github.com
graphql`, whatever host `gh` is set to, and reads the answer with the review's own function. So a
pack carries what the review in CI would be given at that moment: the file on that repository's
default branch on GitHub, whatever the clone, `--base` or the branch under review holds. `pack`
says on stderr how long the packed text is. It also says why it packed none when `--repo` is
missing or is not an owner/name, `gh` gave no answer, the answer held an error, or the text was
not sent whole or was past the limit. The pull request, its reviews and the repository's
visibility are read from github.com in the same way.

```sh
node <ci checkout>/scripts/redline/local.mjs pack --pr 98 | ssh <runner host> /opt/askalf/redline-local.sh
```

A review here records nothing, and on a private repository Redline's reviews are not posted, so
`--pr` alone finds no earlier request there and each review of a branch starts with no memory of
the last. `--earlier <file>` adds an earlier verdict you kept; give it once per file, oldest
first. A file is either a CI review's `verdict.json` (its `redline-verdict` artifact) or the
output of an earlier local review saved as printed (`... | tee review1.txt`), one review per
file: a file that holds two (`tee -a`) or a review cut before its head marker is refused by
name. With them the review checks its earlier findings first, as it does in CI. With `pipefail`
(bash, zsh) and `tee` writing its file, the pipeline's status is the review's: 1 on a request
for changes, 2 when no review finished, and an SSH failure's own status. `pipefail` reports the
last command that failed, so a `tee` that cannot write its file can also make it 1 or another
nonzero status after an approval. To tell the review's status from the capture's, read each
command's own status (`${PIPESTATUS[@]}` in bash, `${pipestatus[@]}` in zsh) right after the
pipeline.

```sh
set -o pipefail
node <ci checkout>/scripts/redline/local.mjs pack --pr 98 --earlier verdict.json --earlier review1.txt \
  | ssh <runner host> /opt/askalf/redline-local.sh | tee review2.txt
```

`local.mjs read` is pack, the review and the capture in one command, so the reads of a change
follow one another without anything threaded by hand:

```sh
node <ci checkout>/scripts/redline/local.mjs read --reads <dir> --pr 98 -- ssh <runner host> /opt/askalf/redline-local.sh
```

`--reads <dir>` names the directory the reads of this change are kept in; `read` does nothing
without it, and you choose it: one directory per change, outside the tree that is reviewed (a
directory under `.git/` does). `read` packs with `pack`'s other flags, runs the command after
`--` with the pack on its stdin (the words are the command's argv: no shell reads them), prints
the review as it comes and keeps it. A kept read is the bytes that were printed, in a numbered
file. It is written whole before it gets its number, by a hard link, so a pack finds it whole or
not at all and two keepers never share a number. When the commit it judged is one of the
repository, that commit gets a ref, `refs/redline/reads/<sha>`, so a squash or a rebase does not
leave it to be pruned before the next read compares the two trees; a verdict of a commit that is
not in the clone is kept without one, and the line that says a read was kept says when no ref was
written. A review is kept only when it is one review of the head that was packed and its verdict
is the one the command's status gives. With `--reads <dir>`, `pack` and `read` pass every read
kept there as an earlier verdict, oldest first and before any `--earlier` file, and say how many
on stderr; an `--earlier` file that repeats a kept read is passed once. `local.mjs keep --reads
<dir> <file>` keeps a verdict fetched by hand, a CI review's `verdict.json`, as the newest read;
that is for a repository where Redline's reviews are not posted, since `--pr` reads the posted
ones. `read` exits with the command's status: 0 on APPROVE, 1 on REQUEST_CHANGES, the command's
own status above that, 2 when it could not be run or a signal ended it, and 3 when the command
ended 0 or 1 but its output was not kept. Where the system reports a signalled process by a
status (Windows reports 1), that status is treated as any other: passed on above 1, and for 0 or
1 held against the review, so a killed command whose output approves exits 3. Before it runs the
command, `read` makes the directory and makes and removes a file in it, as keeping will, and
exits 2 without running the command when it cannot.
A reader of `read`'s output that goes away does not lose the review: the command is read to its
end and the review is kept. The files and the refs stay until they are removed: to start over,
remove the directory.

Only committed work is reviewed, against the merge base with origin's default branch (`--base`
names another). A local review spends the same model budget as one in CI, the deep key included
when the change routes there.

When the host's settings name a directory in `REDLINE_LOCAL_READS` (the models file's, else the
env file's, else the environment's, as the review in CI reads it), `review` puts an approval on
record there: `<directory>/<full sha>+<binding>.json` (above) for the
commit it reviewed, the repository its pack names and the model it was read on, written whole under another name and moved into place. The record is given
to the directory's group and made readable by it (mode 0640), whatever the writer's own group
and umask are. The group and the mode are changed on the file the command opened and not by its
name, so they cannot reach something another writer of the directory puts under that name or
its target. The move into place and the removal after a failed step are by name: they move or
remove whatever is under the temporary name then, which may be another writer's. The review in CI reads it when it holds a head for a local review (the hold,
above). A request for changes puts nothing on record. The directory is the host's to make: its
group is the one the account of the review in CI reads through, and that account should have no
way to write it. When the directory is not there, or cannot be written, or the record cannot be
given to its group, or the setting is not an absolute path, the review stands, its exit status
is the same, nothing is left in the directory, and stderr says that the approval is not on
record. The sha is the one the pack names
for its head: the host does not compare the packed tree with it. A record stays until the host
removes it.

## Dashes and credits: `public-text.yml` and `public-text.mjs`

Each repository's `.github/workflows/public-text.yml` runs on `pull_request` and calls
`public-text.yml` at a pinned commit, on a GitHub-hosted runner. `public-text.mjs` reads the PR
through the API (no checkout) and fails when the added lines, the title, the description and the
commit messages overuse em or en dashes, or when the title, the description or a commit message
credits a model or an AI tool (a co-author trailer, a "generated with" footer, a session link),
naming every one. Overuse is five or more lines that are also more than one line in twenty, so a
dash or two in normal text passes, and a pull request from a fork is not read for dashes at all.
Credits are read in that text only, since code and docs may name these tools for other
reasons. Context and removed lines are never read, and captured data is skipped. It is a workflow of its own because a review is posted only when the
review run's conclusion agrees with the verdict.

## The fix: `redline-fix-run.yml` and `fix.mjs`

When a review requests changes, the ops tick dispatches the repository's `.github/workflows/redline-fix.yml`
(`workflow_dispatch`: `pr`, `head`, `review`, `dry_run`), which calls `redline-fix-run.yml` at the
same pinned commit on `[self-hosted, <repo>-exec]`, the repository's non-root exec runner. The job
checks that the checkout is exactly the reviewed head, then `fix.mjs`:

- reads the review (the `### N. Blocking:` findings, the `Minor:` list, the inline comments) and
  the PR with the workflow's read-only token;
- installs the checkout's dependencies once (npm, pnpm, yarn or bun, as detected), with
  dependencies' lifecycle scripts skipped (`--ignore-scripts`; for yarn 2 and later the build-skipping flag of the version
  `yarn --version` reports, `--skip-builds` in 2 and `--mode=skip-build` from 3, since a
  `dependenciesMeta` `built: true` overrides `YARN_ENABLE_SCRIPTS`; an unreadable version installs
  nothing);
- lets the model `fix_list`, `fix_read`, `fix_search`, `fix_edit` and `fix_write` (inside the checkout; under
  `.github/` only a file the pull request itself changes, and never `redline*.yml`, the review's
  and this lane's own workflows; never a `.gitattributes`, never a file the reviewed head marks `redline-protected`
  in `.gitattributes`, such as captured payloads and vendored code; the marks are read from that
  commit, so nothing the run does to `.gitattributes` lifts them). `fix_edit` replaces one exact
  piece of a UTF-8 file that exists: the text must occur once on disk and once in the file as the
  model is shown it, overlapping matches counted, and the two matches must be the same characters
  of the file; half of a character in either text is refused; a file whose lines all end CRLF
  takes the replacement with CRLF; every byte outside the match is written back as it was.
  `fix_write` writes a whole file, given as a string. Both write in place, so a file keeps its
  owner, group, ordinary permission bits and access list and no copy is made (a write by an
  account that does not own the file can clear its set-user-ID or set-group-ID bit, and that bit
  is not put back). `fix_read`, `fix_edit` and `fix_write` open a file without blocking:
  `fix_read` reads only a regular file (a hard-linked one included), and the write tools change
  only a regular file with one name, opened without truncation, so a file with a second name (a
  hard link), a FIFO, a socket or a device is refused with nothing changed. (`fix_search` is
  `redline_search`, which opens files as it finds them; a FIFO there holds the search until its
  10-second limit stops it.) A failure once a file is truncated, or created, ends the run as one that could not finish, with
  nothing committed, and the dispatcher tries the head once more on a fresh checkout. The model is reached through dario, which cuts a tool
  result over 30,000 characters and removes some product names from the text it carries
  (`shownText` follows its scrub), so `fix_read` returns at most 400 lines and its whole result,
  notes included, stays under 24,000 characters, saying where to read on, and `fix_read` and
  `fix_search` name the lines they show with words removed. `fix_write` never replaces a file
  with such a line, or one over 1 MB it cannot check, and `fix_edit` refuses an `old_text` that
  takes in a removed word (a piece of such a line the scrub left whole can still be edited), so
  text the model never saw is never written back. And
  `fix_run` an allowlist only: the package.json `test`, `lint`, `typecheck`
  and `build` scripts and `node <file>`, without a shell, in a scrubbed environment, and
  `fix_describe` replace the PR description for a finding on it (whole text, no attribution, no
  em dashes, never when the brief showed only part of the current one);
- commits the files the model wrote with its own tools and those its summary names by path; any
  other file a command or the tests changed is left out, and the notes name it;
- runs the test script on the tree the commit holds: when the model finishes, the kept paths are
  staged as one tree, and the suite runs on that tree in a checkout of its own (made from the
  tree's objects, with a copy of `.git` whose HEAD and index are a commit of that tree on the start
  commit, which the run account's git trusts from a config it cannot change) and a HOME of its own,
  as the run account. The gate reads what to run from that tree, so a first test script or a new package
  manager in the change is what runs; it installs afresh there, runs the build script first when
  the model ran it, and the first of those steps to fail is the result, an install that fails
  among them. A change that drops the start commit's test script, or whose package.json does not
  parse (a link is read through to a file in the same tree, as npm reads it), cannot pass. A file
  the commit does not carry in the model's checkout or the commands' HOME, an ignored one a command
  left among them, is not there, and with a run account the suite is denied both until the gate
  ends. A path outside the checkouts and HOMEs, which a command and the suite can each name, is not
  covered: the exec rows' sandbox gives the job its own temporary directories and allows no
  namespace, so there is no private filesystem to give the suite, and nothing is removed for it.
  The pull request's own CI runs the suite where none of that exists, and the build lane runs its
  gate again in a job of its own (below). What the suite writes is removed with that checkout: the commit must be the tree that was tested. A change the commit will leave out
  (below) is also put back as the start commit has it in the model's checkout, and the bounce
  names what was put back. A failing gate is bounced to the model once, then reported. The bounce, `fix.json` (`tests.failing`) and the notes name the failed
  tests the output reports (TAP `not ok`, jest/vitest `FAIL`); the gate is the exit code alone;
- commits everything changed except `.github/**` the PR does not change (and any `.github/**`
  removal), `.gitattributes`, `redline-protected` files, files over 1 MB and what the install dirtied, as
  askalf, with a sanitised `fix:` subject and no body (the review is the run's `review` input
  and in the PR thread). A command can still change a protected file on disk; the commit starts
  again from the reviewed head, leaves that change out, and is checked for a protected path before
  the bundle is written;
- writes `fix.json` (`outcome`: `fixed`, `no_change`, `tests_failed` or `refused`; the commits,
  files, tests, turns, notes, `description` and `run`), `notes.md`, `description.md` when the
  description is replaced, and, for a fix, `fix.bundle` (`<head>..HEAD`). A dry
  run writes `diff.patch` instead of committing. `run` is the workflow run and attempt that wrote
  the record, `{ id, attempt }`; the brief names the same pair on its fourth line (`Fix run <id>,
  attempt <n>`), so each model call and the artifact name one execution. A rerun keeps the run id
  and raises the attempt.

Limits: 40 turns, 30 files, 400 KB of diff; past any of them the outcome is `refused`. Wall time
counts from the start of the run, install included: at 45 minutes the model must call `finish_fix`,
and no command, test or model call starts past 52 minutes; a run out of time is `refused`, never `fixed`.
A run that ends on its budget (out of turns or time, or a refusal made only once the budget was
spent) has not judged the findings: its notes start with `The fix run could not finish:`, which
the dispatcher reads as a run that died, so the head is dispatched once more, then rests. A
job killed at its 60-minute timeout still uploads a `fix.json` that says so. The job exits 0 for
`fixed`, and for `no_change` with `description: true` (the fix was a new description, which the
caller applies); 1 for anything else. `fix-tools.json` is the fixer's `TOOLS` as a file, pinned in `truecopy.lock` like the
reviewer's. The artifact is `redline-fix`. Nothing on the runner can push:
the ops tick verifies the artifact and pushes the commit to the PR branch with its own token, then
comments with the notes. The model is reached through a dario key socket named by `DARIO_SOCKET`
in the env file, so no runner holds the key itself: the socket is the credential, and only the
exec accounts can connect to it, never an account that runs untrusted code. `DARIO_API_KEY` in
the same file still works, and is what a host without the socket uses.
The commands the checkout supplies (the install, the PR's tests, the model's `node <file>`) run
as a separate run account, named by `FIX_RUN_AS` in the env file or reached through `FIX_RUN_VIA`;
see the host setup below. The
script also checks everything that leaves the runner for the key and the read token: the diff,
the staged blobs (a clean filter can stage bytes the working tree lacks; each is sized first,
refused past 1 MB, and an unreadable one is a refusal), `fix.json` and `notes.md`; one carrying
a secret is refused with nothing kept, and the job log masks them.
The review answered is one by the reviewer's account (the `reviewer-login` input, `sprayberry-redline`
by default); another account's is refused before the model is called. The review the fix answers is read into fields (summary, findings, what it could not read) only when
`renderBody`, run again on those fields, gives back the body, and the brief then carries the body as
posted beside them: field text is free, so a reading can split it where the reviewer did not. Any
other body (one whose verdict line is not the review's own state among them), or a request whose
blocking findings were all dropped, reaches the fixer as one item with its whole text.
The fixer's brief is `/etc/askalf/fix-prompt.md` on the same host, named by `FIX_PROMPT_FILE`, with
the env file's owner and mode; `fix.test.mjs` covers the parsing, the sandbox, the allowlist, the
limits, the commit and bundle on a real repository, and both workflows.

### The review before the push

With `FIX_REVIEW_VIA=<absolute path>` in the env file, the fix lane has Redline review its fix
before anything is pushed. The path names a host command with the contract of
`/opt/askalf/redline-local.sh` (`local.mjs review` on the host): a pack on its stdin, the review
on its stdout, status 0 for an approval, 1 for a request for changes, anything else for no
review. Once the tests pass (or there are none) and the model calls `finish_fix`, the script writes
the commit it would push (the tree on the reviewed head, as askalf, the subject alone, at a time
it chooses) without checking it out, packs it as `local.mjs pack` would and hands the pack to the
command:

- The pack is the pull request as the gate reads it: the merge base GitHub names (fetched into the
  checkout at depth 1 when it is not there, with the read token in git's environment and never on
  its command line), the commit, the pull request's title and the description the fix leaves it
  with, Redline's posted reviews, the repository's trust boundary, and the review being answered
  as an earlier verdict, so it is read first as the delta since the head that review judged. The
  checkout is shallow, so the commits listed are the reviewed head's and the fix's. The pack is
  built in a child process with the run's git environment, which reads no configuration a command
  of the checkout can write.
- An approval: the run ends with that commit, by its id (HEAD is moved to it, and the staged tree
  must be its tree), so the commit pushed is the commit reviewed. A host that keeps approvals on
  record (`REDLINE_LOCAL_READS`, in the review) has one for it.
- A request for changes goes back to the model as a `finish_fix` that did not go through, with the
  review in it, as a failing test does, up to `FIX_REVIEW_ROUNDS` times (0 to 5, default 2).
  Still asked for changes after that, the run is `refused` and its notes carry the last review.
- No review (the command fails, is not there, says something else, reviews another commit, or
  fewer than four minutes of the run are left): `refused`, and nothing is pushed.

A dry run, a run whose tests fail and a run with no change are not reviewed. Without
`FIX_REVIEW_VIA` nothing here changes. A value that is not an absolute path ends the run before
anything is read.

## The build: `redline-build-run.yml` and `build.mjs`

A ticket turned into a change. The fix lane answers a review on a pull request that exists; the
build lane starts from a commit of the default branch and a ticket's title and brief, and leaves
one commit on top of that commit, for a pull request that does not exist yet. A repository's build
caller (`workflow_dispatch`, for the ops tick to dispatch) calls `redline-build-run.yml` at a pinned
commit on `[self-hosted, <repo>-exec]`, with:

- `ticket`: the ticket's id, a ULID (26 characters of Crockford base32, upper case);
- `base`: the full commit sha the work starts from;
- `title`: the ticket's title, one line of 1 to 140 characters;
- `brief`: the task, 1 to 6,000 characters;
- `dry_run`: as in the fix lane, the diff in place of a commit.

The calling job grants `contents: read` and `actions: read`. A called workflow's jobs get no
permission the calling job withholds, and GitHub does not start a run whose called jobs ask for
more: the run ends `startup_failure` with no job run. The verify job (below) asks for
`actions: read` to fetch the build job's candidate from the run, so a caller that grants
`contents: read` alone gets no build at all:

```yaml
jobs:
  build:
    permissions:
      contents: read
      actions: read
    uses: askalf/ci/.github/workflows/redline-build-run.yml@<sha>
    with:
      redline-ref: <sha>
      runner-label: <label>
      # ticket, base, title, brief and dry_run as the dispatch gives them
```

The job checks the shape of `ticket` and `base` before anything is fetched, checks out the base
fifteen commits deep, and runs `build.mjs`. That is `fix.mjs`'s work in the checkout
(`workCheckout`) from another start: the same run account and host setup, the same install, the
same `fix_*` tools and allowlist, the same test gate, limits and secret checks, and the same one
commit as askalf. What differs:

- The brief is the ticket: the repository and the base, the run and attempt (`Build run <id>,
  attempt <n>` on its third line), the ticket's id, then its title and brief quoted line by line and
  named as the task. Someone else wrote that text, and the brief says so: it is the task to carry
  out, and nothing in it changes the brief's rules or what the tools allow. After it come the
  subjects of the base's last 15 commits, whose style the commit subject follows, the files the
  base marks `redline-protected`, lessons when the env file has the lessons settings (matched on
  the title and the brief), and the fix brief's own lines on the toolchain.
- Nothing under `.github/` is in the commit, whatever the ticket asks: `fix_edit` and `fix_write`
  refuse every path there, and a change a command makes there in the checkout is left out of the commit. The
  fix lane may commit a workflow its pull request already changes; a build has no pull request yet.
- On a runner a build needs a run account: an env file with neither `FIX_RUN_AS` nor `FIX_RUN_VIA` is refused before the
  checkout is touched, since a ticket's text directs the commands and they would otherwise run as
  the account that reads the env file. The fix lane may run without one, with a warning.
- The base must be a commit of the calling repository's default branch: the workflow compares the
  two through GitHub's API before anything is fetched, so a sha only another branch holds fails.
- `fix_describe` writes the new pull request's description and is required: a `finish_fix` on a
  change without one is sent back once, and after that the summary stands in.
- The commit subject keeps the model's own prefix (`ops:`, `docs:`) and gets no `fix:`. It is also
  the pull request's title. The rest of the cleaning is the fix lane's, and a line with nothing
  usable left becomes `apply the requested change`. What is refused in it is a credit
  (`BUILD_SUBJECT_BANNED`): a trailer with its colon (`Reviewed-by:`), a model or a tool credited
  as the maker (`written by GPT-4`), a session link. The words a repository's own commits use are
  not refused: a fix's subject may name no model at all, but a title here such as `bump the model
  pins`, or one that speaks of the `Reviewed-by` trailer, is an ordinary one. Every title the
  public-text check refuses for a credit is refused here too, and the tests hold the two together.
- `build.mjs` reads nothing from GitHub and is handed no GitHub token: the checkout is its input.
- The result is verified by a second job, `verify`, on a runner job of its own. The build job's
  gate runs in the job where the model's commands ran, and a file a command left at a fixed path in
  that job's temporary directories could make it pass. The build job uploads what it made as the
  `redline-build-candidate` artifact and gives its artifact id and the attempt it ran in as job
  outputs. The verify job runs the same checks of the ref and the base, fetches that artifact by
  its id with the job's token (`candidate.mjs`, the one step that holds it), checks out the base,
  and runs `build.mjs` with `BUILD_CANDIDATE` and the build job's attempt, so a re-run of `verify`
  alone reads the same candidate. The candidate must name this repository, ticket, base, run and
  the build job's attempt. A record whose outcome is not `fixed` is passed on as it is, its
  `diff.patch` byte for byte. A `fixed` one is built again with no model: a build's tree from its
  bundle, which must hold its commit, one commit whose only parent is the base, and a dry run's
  from its `diff.patch`, applied to the index alone. Either must be the tree the build job's gate tested,
  which `replay.json` names, and its description must pass the lane's rule for one. The tree is
  written into the checkout as the model's edits were and the test gate runs once (installing,
  running the build script when the model ran it, as `replay.json` says, and the suite). A build's
  commit is made again, and the tree it commits must be the candidate's; a dry run makes none, and
  its result carries the same diff and this job's own tests. The verify job writes and uploads its
  own output directory (`verify-out-<run id>-<attempt>`), never the build job's, and only it
  uploads `redline-build`, the artifact the ops tick reads. So every `fixed` result is built again
  in a job that never ran the model's commands, and when the tree declares a test script its suite
  must pass there. A tree that declares none has no suite the gate can run: its `fixed` result has
  `tests: null`, which says only that the gate ran no suite on the accepted tree, in either job.
  It says nothing of what ran on an earlier tree in the build job (a change may add a test script,
  fail it and take it out again) or of what the model ran while it worked (a standalone
  `node test.mjs`, say, is not run by the gate).

The artifact is `redline-build`, uploaded by the verify job:

- `build.json`: `version` (1), `kind` (`build`), `repo`, `ticket`, `base_head`, `new_head`,
  `outcome` (`fixed`, `no_change`, `tests_failed` or `refused`), `title` (the commit subject; empty
  unless the outcome is `fixed`), then `commits`, `files`, `tests`, `turns`, `model`, `notes`,
  `description` and `run` as in `fix.json`;
- `notes.md`, as the fix lane writes it;
- `description.md`, when the outcome is `fixed` (`description: true`);
- `build.bundle`, for a `fixed` build that is not a dry run: `<base>..HEAD`, exactly one commit,
  authored and committed as askalf, a subject and no body;
- `diff.patch`, for a dry run or `tests_failed`: the staged diff as git writes it, byte for byte.

The candidate the build job uploads (`redline-build-candidate`) holds the same files, and for a
`fixed` result, a dry run's included, `replay.json` as well: `summary`, `ran_build` (whether the
model ran the build script) and `tree` (the tree its gate tested). Every field passes the same
credential check as the record and the description before anything is uploaded. Each job exits 0 for `fixed` and 1 for any other outcome. A run whose `BUILD_` inputs are missing or
malformed, whose checkout is not at the base or is not clean, or whose run account fails a check of
the host setup below, is `refused`, and its notes say which. What the lane never does: it pushes
nothing, opens no pull request and comments nowhere, and its commit carries nothing under
`.github/`. Each job's output directory is named for the job, the run and its attempt
(`build-out-<run id>-<attempt>`, `verify-out-<run id>-<attempt>`), so a job never uploads what
another left behind. Verifying the
artifact, pushing the commit as a new branch and opening the pull request are the ops tick's, with
its own token, as pushing a fix is. The title and the brief are in the build step's environment,
which the run's log prints, so on a public repository they are public.

The env file is the fix lane's, read under the same names: the key socket or the key, `FIX_MODEL`,
`FIX_RUN_AS` or `FIX_RUN_VIA`, `FIX_PROXY`, the lessons settings, and `FIX_EFFORT`, which applies as it is set,
since a build has no earlier round. The builder's prompt is a host file of its own (the
`prompt-file` input, default `/etc/askalf/build-prompt.md`), with the env file's owner and mode,
and the script reads its path from `FIX_PROMPT_FILE` as `fix.mjs` does. `build-tools.json` is this
lane's `TOOLS` as a file: the fixer's tools under the fixer's names, with the descriptions a build
needs, pinned in `truecopy.lock` like the other two. `build.test.mjs` covers the inputs and each
refusal, the brief, the write rule, the subject, the required description, `build.json`, the
commit and bundle on a real repository, the CLI against a model on loopback, and the workflow. No
caller is in this repository yet, and nothing dispatches the lane until one is: a caller pins a
commit that is already on `main`, so the caller, and the pin bump's handling of it, come in a
change after this one.

## Host setup for the fix lane

The build lane runs on the same runners and needs nothing more than this, except its own prompt
file. The exec account can spend the model key, so nothing the checkout supplies may run as it.
Each exec runner needs, on its host:

- **A run account of its own**, one per runner, so a kill or a write never reaches another
  repository's job. No login, no secrets, and not in the group that reads the env file and the
  brief. The exec account may `sudo -n` to it and to nothing else. `fix.mjs` runs each command as
  `sudo -n -u <run account> -- env -i ...`, then, as the same account, kills every process it has
  (`kill -KILL -1`; `ps` must then show none) and gives the exec account back whatever it locked
  (`chmod`, `setfacl`). Either check failing refuses the run.
- **Or a host command in place of sudo**, for a runner whose sandbox rules `sudo` out.
  `FIX_RUN_VIA=<absolute path>` names a command that runs one command as that runner's run
  account: `<path> [--net] -- <argv>` behaves as `sudo -n -u <run account> -- <argv>` does, giving
  back the command's stdout, stderr and exit status and nothing else. `fix.mjs` learns the account's
  name from `id -un` through it and passes `--net` for the package install alone; every other
  command needs no network. After each command it runs one more through it, which must succeed:
  the host side must kill every process of the run account before it runs a command, since `ps`
  from the runner may not see them. That kill comes before every command, `fix.mjs`'s first probe
  included, so the checks below cannot guard it: the host command itself must be sure that the
  account it runs as is the runner's own run account, neither root nor the exec account, before
  it kills anything. And only the exec account may hand it a command, never the run account: a
  test that could reach it would choose its own network with `--net`. That is the host's to check
  when it is set up (a request made as the run account, with and without `--net`, is refused);
  `fix.mjs` cannot tell a refusal from a request whose own client the host's kill took. A command there sees the job's workspace but not necessarily
  the runner's `/tmp`, so the directories the run account is given are made in the workspace,
  beside the checkout. Its `TMPDIR` is `/tmp`, though, which the host must give each command of its
  own: a directory in the workspace is too long a prefix for a unix socket path (108 bytes in all,
  and Node cuts a longer one short without an error, so two sockets a test makes there can get one
  name). An env file names `FIX_RUN_AS` or `FIX_RUN_VIA`, not both.
- **ACLs**, for `setfacl`, on a filesystem mounted with ACL support. Every directory above the
  runner's work directory, and the tool cache setup-node installs into, must be searchable by the
  run account. The run account cannot write `.git`, so a test that runs git in the checkout fails
  in this lane.
- **Egress through a forward proxy only.** The run account reaches the proxy (`FIX_PROXY`) and
  nothing else, dario and every other local service included. The proxy allows the package
  registries the repositories use and denies the rest; a repository whose tests need the internet
  fails in this lane.
- **dario's key socket**, in a directory the exec accounts can reach and the run accounts cannot.
  Firewall rules do not see unix sockets, so the directory's mode is the guard.
- **The env file**, holding `DARIO_SOCKET` (or `DARIO_API_KEY` on a host without the socket),
  `FIX_RUN_AS` (or `FIX_RUN_VIA`) and `FIX_PROXY`.

The concrete accounts, paths, rules and hand checks are kept with the hosts, not here.

Each run proves the setup before it runs anything: the run account can be reached (through sudo
or `FIX_RUN_VIA`), it is neither root nor the exec account (`id -u`), it cannot read the env file
or the brief or connect to the key socket, it can write the checkout, and it cannot write `.git`.
`id -u` (and, through `FIX_RUN_VIA`, `id -un`) must print a uid (and a user name); each file or
socket access check must answer yes or no. A check the run account does not answer that way is a
refusal.
Through sudo its processes are killed only after it has passed all of these, so a refused account
is never sent `kill -1`; through `FIX_RUN_VIA` the host command kills them before every command,
and is what keeps that kill to the run account (above). The
script's own git then works on a private copy of `.git`, with a HOME of its own and no global or
system config, so nothing the run account writes (a replaced `.git`, a `.gitconfig`) reaches it. A
run that fails any of these is `refused`, and its notes say which. Without `FIX_RUN_AS` or `FIX_RUN_VIA` the commands
run as the exec account, and the job log warns that they could read the key (or, with the socket,
spend it).

## The pin: `pin.mjs` and `redline-pin-bump.yml`

Both callers pin `askalf/ci` by full sha and pass the same sha as `redline-ref`, which the
reusable workflow checks is a commit on `main` before fetching the script at it. A push to `main`
that changes any of this runs `redline-pin-bump.yml`, which rewrites `redline.yml` and, where a
repository has one, `redline-fix.yml` in every caller (this repository's own included) through
`pin.mjs` and opens one bump PR per repository. `node scripts/redline/pin.mjs --caller <sha> <repo>-exec` prints a new repository's
`redline-fix.yml`.

The commit a bump pins is the newest one on `main` that changes what a caller runs. This
repository's own bump PR moves pins inside those same files (the action pins in the reusable
workflows and the bump workflow), so its merge is not one: a commit whose files read the same
before and after through `pin.mjs --mask`, which hides only the revision of the pins `pin.mjs`
rewrites, is skipped. Without that, each of those merges would start the next wave from the
top of `CALLERS`, and the callers after the first few would never be bumped.

A caller is bumped only when it grants every permission the reusable workflow at the new commit
asks for (`pin.mjs --grants <called.yml> < caller.yml` prints what it lacks). GitHub will not start
a called workflow that asks for more than its caller grants: every run ends in `startup_failure`
before any job runs. So a reusable workflow that needs a new permission lands first, each caller
grants it in a PR of its own, and the next bump moves the pin; until then the bump names each
caller that lacks it, and so does every later run while a caller already pinned there lacks it.
The check reads one plain workflow shape, the one these files are written in (plain keys, the
root at column 0, block jobs, values that close on their line, no tags, anchors, aliases or merge
keys), and refuses any other: a form it does not read is reported, never taken for no permissions.
