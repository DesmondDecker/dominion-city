# Dominion City: release notes, 30 December 2026

## What changed
- Security: fixed invite, login, cross-branch, event, RSVP and welfare access holes. Staff can be deactivated or signed out; admin-issued password reset codes; role permissions (netlify/functions/lib/permissions.js).
- Data: unsynced work survives logout, expiry and refreshes; rejected records are listed with reasons; temporary IDs are replaced after sync.
- Workflow: attendance drafts autosave, Enter marks present, undo, follow-up list; show password; save confirmations.
- Speed: Call Centre sorting and preload; Admin layout shift fixed.
- Operations: /developer page, error alerts, uptime check.
- Dependencies: Mongoose 9, Node 22.

## Settings (Netlify)
| Name | Needed | Purpose |
|---|---|---|
| MONGODB_URI | yes | database |
| JWT_SECRET | yes, long and random | sign-ins; a public default is used if missing |
| DEVELOPER_EMAILS | optional | who can open /developer |
| ALERT_WEBHOOK_URL | optional | Slack or Discord error alerts |

GitHub Actions variable SITE_URL switches on the uptime check.

## Before going live
1. Back up the database and test a restore.
2. Deploy to a test site; sign in as each role.
3. Run a practice service on real phones, including offline.

## Run locally
In netlify/functions and in client: `npm ci`. Then in client, two terminals: `npm run dev:api` and `npm run dev`.

## Open
New screens clicked through in headless Chromium (sign-in, reset, deactivate, developer page, attendance, phone width); not on real phones or offline; accessibility, PWA, territories and attendance registers not fully reviewed; some buttons show to roles that cannot use them; the web app has 1 high and 1 moderate router advisory in shipped code (fix: react-router-dom 7, a breaking upgrade), plus build-tool warnings.
