# Deploying with Yoho

`compose.yaml` and `yoho.example.yml` deploy the hosted edition with [Yoho](https://github.com/yoho-build/yoho) to one Debian or Ubuntu server. The stack is the API (which also serves the web app), the outbox worker, Postgres with pgvector, and Redis, behind kamal-proxy. Yoho builds the images on your machine and ships them over SSH, so you need no registry. Local development uses `../docker-compose.yml` instead.

## What to fill in

| Where | What |
|---|---|
| `yoho.yml` (copied from `yoho.example.yml`) `servers.primary.ssh` | `user@host` of the server |
| `compose.yaml` `BETTER_AUTH_URL`, `WEB_ORIGINS`, `x-yoho.proxy.hosts` | the public domain (a DNS A record that points at the server) |
| `compose.yaml` `EMAIL_FROM` | a sender on a domain verified with Resend |
| `compose.yaml` `ADMIN_EMAIL`, `COMMUNITY_NAME` | the first admin and the community name (used on the first deploy only) |
| `yoho.yml` `backups.targets.offsite.repository` | the restic repository (an S3 bucket URL by default) |
| `.yoho/secrets` | copy `.yoho/secrets.example` and fill it in |

The server generates the database password, the auth secret and the Redis password on the first deploy.

## Deploy

Run every command from this directory.

```sh
cp yoho.example.yml yoho.yml && $EDITOR yoho.yml
cp .yoho/secrets.example .yoho/secrets && $EDITOR .yoho/secrets
yoho config check          # validates yoho.yml, compose.yaml and the secret references
yoho setup --plan          # what server setup would change (Docker, deploy user, ufw, unattended-upgrades)
yoho setup                 # interactive
yoho plan                  # read-only diff against the server
yoho apply                 # build, ship, run `migrate`, health-gated cutover on /ready
yoho schedule install      # nightly Backup at 03:30 server time
```

To inspect and operate the App, use `yoho app ps`, `yoho app logs api -n 200`, `yoho releases`, `yoho rollback <version>`, `yoho backup run`, `yoho backup list` and `yoho backup restore <id>`.

## Notes

- `config check` warns that the `uploads` volume of the `api` service is not `stateful`. This is deliberate. `stateful` would stop the old API before it starts the new one, so deploys would no longer be zero-downtime. Old and new API containers share the volume for the few seconds of a cutover, which is safe for upload files. Move uploads to S3-compatible storage (see the comments in `compose.yaml`) before you add a second server.
- `yoho apply` deploys the App first and then installs the Backup job. Until you fill in the backup secrets, it ends with an error at the Scheduled Jobs step, although the App is live.
- The Docker build context excludes `.yoho/` and `.env` files (`../.dockerignore`).
- This deploy does not include the mobile app. Point its API URL at the public domain.
