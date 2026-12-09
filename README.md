# Zeen Gym

Gym check-in and membership system, sold to gyms. Planned address: **gym.zeenbookingco.com**.
Express + Node's built-in SQLite (`node:sqlite`), server-rendered pages, no build step. Node 24.

## Who uses it

| Role | Where | What they do |
|---|---|---|
| Platform owner | `/platform` | Adds gyms and their first admin, opens any gym's desk to help, platform fee, outbox, backups |
| Gym admin | `/desk` (all tabs) | Everything staff do, plus Reports and Settings (gym, plans, staff, Stripe, kiosks) |
| Gym staff | `/desk` | Sign up members (photo, details, health, emergency contacts, waiver), memberships and payments, check-ins, class rosters, view staff schedule |
| Member | `/me` (installable app) | Check-in QR code and barcode, book/cancel classes and waitlists, upcoming payments and history, update card, cancel membership, edit profile |
| Kiosk tablet | `/kiosk` | Scan in by camera (QR) or USB/Bluetooth barcode scanner; "Hey Sam, have a great workout!" with their photo |

## Run it

```
npm install
npm run create-owner -- you@example.com "Your Name" "a long password"
npm run demo      # optional: "Demo Fitness" with members, classes, schedule, history (logins at the top of scripts/demo-seed.js)
npm start         # http://localhost:3600
npm test
```

## Settings (environment variables)

| Variable | What |
|---|---|
| `PORT` | default 3600 |
| `DATA_DIR` | where the database and photos live (default `./data`); mount a volume here in production |
| `BASE_URL` | e.g. `https://gym.zeenbookingco.com` (links in emails and Stripe return pages) |
| `NODE_ENV=production` | secure cookies |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | real payments. Without them card/bank payments are **simulated** and renew by themselves |
| `HONKIO_API_KEY`, `HONKIO_EMAIL_FROM` | email (invites, payment links, waitlist, failed payments). Without them, emails only appear in Platform › Outbox |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_KEY_ID`, `BACKUP_S3_SECRET` | nightly offsite backup (Backblaze B2 etc.) under `zeen-gym/` |

## Payments

Each gym connects its own Stripe account (Connect, Standard: Settings › Payments). Members pay the gym directly:
monthly/yearly subscriptions by **card** or **bank account** (pre-authorized debit in Canada, ACH in the US), or one-off
passes. Staff can also record cash or comp a membership. Optional platform fee (Platform page) is taken as a Stripe
application fee.

Stripe webhook: one endpoint at `/webhooks/stripe`, listening to events **on connected accounts**:
`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, `invoice.payment_failed`,
`customer.subscription.updated`, `customer.subscription.deleted`, `account.updated`.

## Courts (tennis and pickleball)

- **Membership type** on every plan: Gym only, Courts only, or Gym and courts.
- **Court tier** on court plans: tennis, pickleball or both; bookings a week (blank = unlimited); how many days ahead; longest booking.
- **Courts** (Settings › Courts): "Tennis or 2 pickleball" courts are booked whole for tennis or in halves (A/B) for pickleball, so two groups play side by side. Tennis-only and pickleball-only courts too.
- **Every player is named**: 2 for singles, 4 for doubles. Members are picked by name, everyone else is a guest. The booking counts against the person who books it (or, if the gym chooses, every member named). Other members named get an email.
- **Three ways to book**: members in the app (Courts tab), staff in person, or staff taking a phone call (Courts › Book a court). Staff can skip the tier limits for one booking.
- Cancelling within the gym's late-cancel window still counts toward the week.
- **Waitlist**: when a time is full, members join its waitlist (up to 3 at once). When a court frees up, the first person waiting gets it held for them (30 minutes by default) and an email; they confirm by naming players, or it passes to the next person.
- **Check-in and no-shows**: scanning in at the kiosk checks members in to a court starting within 30 minutes (staff can check them in too). If nobody checks in within 15 minutes of the start the court is released and the booker gets a no-show; 3 no-shows in 30 days pauses their court booking for 7 days. Staff can clear no-shows on the member's page. All of these numbers are in Settings › Courts.

## Check-in codes

Every member gets a code like `ZGAB23CD45`. The member app and the printable wallet card (Members › Print card) show it
as a QR code and a Code 128 barcode. The kiosk reads it with the tablet camera (BarcodeDetector, or jsQR as fallback)
or from any USB/Bluetooth scanner in keyboard mode. A second scan within 3 minutes doesn't count as a new visit.
