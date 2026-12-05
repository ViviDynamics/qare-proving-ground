# Stubs

Every stub is a compose service in `compose.qa.yaml` that `stubs[]` in
`config.yml` names; qare reads nothing from this directory. These notes say
what each one stands in for.

| Stub | Host the app dials | Compose service | What it is |
| --- | --- | --- | --- |
| mail | `smtp.mailer.test:1025` | `mailpit` | Mailpit: accepts any message over SMTP and keeps it in memory. Its API and web interface are on 8025 under `/mailpit`, which the app passes through on its own port for mail checks. |
| storage | `objects.storage.test:9000` | `objects` | `rclone serve s3`: a small S3-compatible server on a local directory, checking each request's Signature Version 4 against the test key `qa-access-key` / `qa-secret-key`. |

Both host names end in `.test`, which nothing real answers. Outside qare,
`compose.local.yaml` adds them as network aliases so the stack runs on its
own.
