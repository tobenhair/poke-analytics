---
name: deliver
description: Runs one roadmap item or request through the agent team - plan, build, review, verify - and ends with a draft pull request. Started by the user with /deliver <item>.
argument-hint: <roadmap item or description>
disable-model-invocation: true
---

# Deliver one item with the agent team

Item: $ARGUMENTS

You are the lead. You hand out the work, judge what comes back, and are the only one that commits. If no item is given above, suggest the two or three best candidates from `ROADMAP.md` and ask which one.

Agents know only what you put in their prompt. Always include the goal, the full work package, the decisions already made and the branch name.

## 1. Plan

Run `planner` with the item. Read the plan critically. If it lists decisions for the maintainer, ask them now, all at once, with a recommendation for each. If there are none, show a short summary of the plan and carry on.

If the plan is one small package, build it yourself and skip to step 3.

## 2. Build

- Work on a feature branch, never on `main`.
- Start one builder per package. Run them at the same time only if the plan says so **and** no file is in both packages. They share one working tree, so a file with two owners loses someone's work. Don't use worktree isolation: it branches from the default branch and misses earlier packages.
- Usual order: `metrics-builder` → `data-builder` → `ui-builder`, since each builds on the one before. Give the next builder the exact interfaces from the previous report.
- When a builder reports, check `git status` and the diff against the files it was given, and pass its requests on to the right owner.
- Commit each finished package on its own.

## 3. Review

Run the reviewers that have something to look at, at the same time:

| The diff touches | Reviewer |
|---|---|
| `metrics.js`, `js/data/`, loaders, state, render logic | `correctness-reviewer` |
| markup, CSS, views, wording | `design-reviewer` |
| `supabase/`, `js/cloud/`, workflows, external text | `security-reviewer` |

Give them the diff range and the goal, not the builder's own reasoning: a fresh view is the point.

Check each finding against the code before acting on it. Send confirmed `blocker` and `should-fix` findings to the builder that owns the file, continuing the same agent so it keeps its context. Have the reviewer re-check only what it raised. **Stop after two rounds**; if a blocker is still open, take it to the maintainer.

## 4. Verify

Run `verifier` with the plan's verification steps. Fix what it finds and run it again if the verdict was `not ready`. Don't run it at the same time as anything that edits files.

## 5. Finish

- Documentation is in the same pull request: move the item to **Done** in `ROADMAP.md`, condensed, and delete its section in `IMPLEMENTATION.md`.
- Push and open a draft pull request. Say what changed, how it was verified, what was not verified, and the steps for the maintainer to run in Supabase, if any.
- Tell the maintainer the result, the findings you decided not to act on and why, and anything still open.
