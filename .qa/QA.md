# QA for Taskboard

Taskboard is a small task tracker built to be tested. People sign in with an
email and a password, keep a list of tasks, and export them as a CSV file. A
JSON API under `/api` does the same with a bearer token. A background worker
writes each export to object storage and emails a download link. A CLI
(`node bin/taskboard.js`) manages users and tasks and runs pending jobs.

The stack is booted from `compose.qa.yaml`: `web` (the app, on the run's port),
`worker` (the background job runner), `mailpit` (the mail catcher, standing in
for the mail vendor at `smtp.mailer.test`) and `objects` (an S3-compatible
server, standing in for the storage vendor at `objects.storage.test`).

## Health

`GET /up` answers 200 with `{"status":"ok"}` once the app is listening. The
app needs only its database to serve pages, sign-in and the API; the export
job makes the storage bucket when it first runs.

## Users the seed plants

`node bin/taskboard.js seed` runs once the app is healthy. Every value is
QA-only.

| Role | Email | Password | API token | Name |
| --- | --- | --- | --- | --- |
| owner | `owner@taskboard.test` | `owner-password-1` | `tb_qa_owner_token` | Olive Owner |
| member | `member@taskboard.test` | `member-password-1` | `tb_qa_member_token` | Max Member |

The owner's tasks, in the order the list shows them (soonest due first,
undated last):

| # | Title | Due | Status |
| --- | --- | --- | --- |
| 1 | Renew the team's domain | 2026-12-15 | Open |
| 2 | Write the release notes | 2027-01-10 | Open |
| 3 | Order new laptop chargers | No due date | Open |
| 4 | Book the room for the planning day | No due date | Done |

The member has one task: "Review the onboarding checklist", due 2026-12-20,
open. Neither user ever sees the other's tasks.

## Signing in

Open `/signin`. The page's heading is "Sign in to Taskboard". Fill the textbox
labelled "Email" and the textbox labelled "Password", then click the button
"Sign in". To sign in as the owner, type `owner@taskboard.test` and
`owner-password-1`; as the member, `member@taskboard.test` and
`member-password-1`. These are QA-only values, safe to type into any flow. A right password lands on `/tasks`. A wrong one stays on the
sign-in page (status 401) and shows the alert "Email or password is
incorrect." Any page that needs a user sends a visitor to
`/signin?next=<path>`, and signing in from there returns to that path.

Once signed in, every page's header has the links "Tasks", "Exports" and
"Account", the button "Sign out", and the text "Signed in as <email>".

## Pages

- `/tasks`, heading "Your tasks". A line under it counts the tasks, for the
  seeded owner "3 open, 1 done". The filter links "All", "Open" and "Done"
  open `/tasks`, `/tasks?status=open` and `/tasks?status=done`; the current
  one is marked `aria-current="page"`. A link "New task". A table with the
  columns "Title", "Due" and "Status"; each title links to the task's page, a
  task with no due date shows "No due date", and the status reads "Open" or
  "Done". A user with no tasks sees "No tasks yet." instead of the table.
- `/tasks/new`, heading "New task". The textbox "Title", the date field "Due
  date", the textbox "Notes" and the button "Create task". An empty title
  stays on the form (status 422) with the alert "Title is required." A task
  created lands on its own page with the status message "Task created."
- `/tasks/<id>`, the task's title as the heading, then "Status", "Due" and
  "Notes". An open task has the button "Mark as done", which leaves the page
  showing "Task marked as done." and the status "Done"; a done task has the
  button "Reopen" ("Task reopened."). The button "Email me a reminder" queues
  a reminder mail and shows "Reminder queued." (see "Mail"). The button
  "Delete task" deletes it and
  returns to `/tasks` with "Task deleted." Another user's task, or one that
  does not exist, is "Page not found" (status 404).
- `/exports`, heading "Exports". The button "Export my tasks" queues an export
  and shows "Export queued. We will email you when it is ready."
  A fresh seed shows "No exports yet." with no table or column headings.
  "Tasks" in the header is a navigation link. Click "Export my tasks" before
  looking for a row. The table then lists each export as "Export <n>" with
  the status "Queued", then "Ready" when the worker finishes. The "Download"
  link that serves the CSV (`id,title,status,due_on,notes`, one row per task).
- `/account`, heading "Account": the user's name, email, and API token.

## Mail

The worker sends one message per finished export, to the user's own email,
with the subject "Your task export is ready" and a body that says "Your export
of <n> tasks is ready." and gives the download link. The seeded owner has 4
tasks. Mail is read from the catcher, which the app serves under `/mailpit` on
the run's port.

The worker also sends a reminder when a task's "Email me a reminder" button
is clicked: one message to the task's owner, with the subject
"Reminder: <title>" and a body that says "<title> is due on <date>." (or
"<title> has no due date.").

The app sends only to the signed-in user's own address, and there is no form
that takes another one, so the run's minted address (`{{run.mail_address}}`)
never receives anything. A mail check sets its `address` to the user's email
instead, for the owner `owner@taskboard.test`, with the subject
`Your task export is ready`. Each run boots its own catcher, so no other run's
mail is there.

To make the owner's export mail arrive, a flow signs in as the owner (see
"Signing in": type `owner@taskboard.test` and `owner-password-1`), opens
`/exports` and clicks the button "Export my tasks"; the worker sends the
message within a few seconds. Over the API the same is `POST /api/exports`
with `Authorization: Bearer tb_qa_owner_token`.

## JSON API

Every request sends `Authorization: Bearer <token>`; the owner's token is
`tb_qa_owner_token`. Answers are JSON.

| Request | Answer |
| --- | --- |
| any request with no token or an unknown one | 401 `{"error":"unauthorized"}` |
| `GET /api/me` | 200 `{"id":1,"email":"owner@taskboard.test","name":"Olive Owner"}` |
| `GET /api/tasks` | 200 `{"tasks":[...]}`, the token's user's tasks only; `?status=open` or `?status=done` filters |
| `GET /api/tasks?status=<other>` | 422 `{"error":"status must be one of open, done"}` |
| `POST /api/tasks` with `{"title":...,"due_on":"YYYY-MM-DD","notes":...}` | 201 `{"task":{...}}` |
| `POST /api/tasks` with no title | 422 `{"error":"title is required"}` |
| `POST /api/tasks` with a body that is not a JSON object | 400 `{"error":"the body is not a JSON object"}` |
| `GET`, `PATCH` (`{"status":"done"}`), `DELETE /api/tasks/<id>` | 200 `{"task":{...}}`, 200, 204; 404 `{"error":"not found"}` for another user's task |
| `POST /api/exports` | 202 `{"export":{"id":<n>,"status":"queued"}}` |

A task in JSON is `{"id","title","notes","status","due_on","created_at"}`.

## CLI and tests

The CLI and the test suite run inside the `web` service, so a check reaches
them only through the declared suites:

- `unit` runs one test file with node's test runner and prints a JUnit
  report. Its filter is the file's path. The files: `test/web.test.js` (the
  pages and sign-in), `test/api.test.js` (the JSON API), `test/jobs.test.js`
  (the export job, its mail and its download), `test/cli.test.js` (the CLI:
  `seed`, `tasks:list --status`, `user:add`, `tasks:add`, `jobs:run`,
  `stats`, unknown commands), `test/storage.test.js` (object storage and its
  request signing), `test/tasks.test.js` and `test/users.test.js`.
- `all` runs every file.

One declared command runs outside the stack, in the run's command cell,
beside the checkout:

- `shellcheck` (`node .qa/checks/shellcheck.mjs <file>`) runs shellcheck on
  one shell script of the repository, such as `scripts/smoke.sh`. It exits 0
  when the script has no finding and 1 when it has one. It needs the
  shellcheck program: where that is not installed it checks nothing, says so,
  and exits 77, which the profile declares as the exit by which it ran
  nothing. It is the only check that can show what shellcheck finds in a
  script; reading the script does not.

`node bin/taskboard.js tasks:list owner@taskboard.test --status open` prints
one line per open task, `#<id>  [open]  due <date>  <title>` (or `no due
date`), soonest due first.
