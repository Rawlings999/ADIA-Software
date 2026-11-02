# ADIA – AI Defence Information Assistant

Full-stack app: Node/Express API + single-page UI. Login, dashboard, AI assistant, document search/upload
(auto-sorted), briefing generator, analytics, activity log, user management.

## Run locally
    npm install
    cp .env.example .env     # then export the variables (or set them in your shell)
    ADMIN_PASSWORD=YourStrongPass npm start      # http://localhost:3000

Sign in with `admin` and the password you set. Without `ANTHROPIC_API_KEY` ADIA uses a built-in
extractive summarizer; with a key it answers from your documents using Claude.

## Deploy live (Render, ~5 minutes)
1. Push this folder to a GitHub repo.
2. Render dashboard → New → Blueprint → select the repo (uses `render.yaml`, Docker, 1 GB persistent disk).
3. Set `ADMIN_PASSWORD` and `ANTHROPIC_API_KEY` when prompted. Deploy. Your URL is live over HTTPS.

Other hosts (Railway, Fly.io, any VPS): build the `Dockerfile`, expose port 3000, mount a volume at `/data`,
set the same env vars. Persistent storage matters: without a disk, data resets on each deploy.

## Security notes
- Change the admin password on first login (Settings). Passwords are bcrypt-hashed; sessions are 8-hour JWTs; login is rate-limited.
- Keep real classified material off public hosting. This build is for unclassified/demo use.
- Data is a JSON file (fine for a single instance and hundreds of documents). For many users, swap in Postgres.
