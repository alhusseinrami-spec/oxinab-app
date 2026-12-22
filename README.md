# Oxinab catalogue app

Installable catalogue (`/`), command center (`/admin`), driver app (`/driver`) and sales app (`/sales`), hosted on Vercel.

Sales app: accounts are made in the command center's Sales team tab (phone number, PIN, monthly target, discount limit, and a switch for each feature). Reps keep clients and leads, check in and out at visits, make offers that become a numbered proforma (same PF-YYYY-NNNN series) or an order in the normal order log, and plan visit routes on a map. If you add the domain `oxinab-sales.vercel.app` to the project, it opens the sales app directly.

Accountant accounts: the owner makes them in the command center's Settings tab (name, phone number, PIN). An accountant picks "Accountant" on the sign-in screen and signs in with phone and PIN. They can use everything the owner can (products, orders, invoices, proformas, slides, deals, categories, settings) except changing order statuses, managing driver or accountant accounts, sending notifications and the Sales team tab.

Clients tab (owner and accountants): client accounts with a Customer ID (C0001…), payment terms, credit limit and an opening balance for what they owed before the app. Invoices go on a client's account when the client is picked in the Invoice tab, or by the same Customer ID or phone number. Payments received (cash, cheque, transfer, Whish, OMT…, partial or full), charges and discounts are recorded per client. Each client has a statement of account for any period, with a running balance and an aging of what is overdue (1–30, 31–60, 61–90, 90+ days from each invoice's due date), made into a stamped A4 PDF to share on WhatsApp. Sales returns are numbered SR-YYYY-NNNN, lower the client's balance, can put the units back in stock, and can be cancelled. "Find clients in past orders and invoices" makes accounts from the names and phone numbers already in the app.

Storage, connected in Vercel:
- **Vercel Blob** (`BLOB_READ_WRITE_TOKEN`): catalogue, photos, orders (encrypted), proformas.
- **Upstash Redis** (`KV_REST_API_URL`, `KV_REST_API_TOKEN`): live order progress, drivers, and drivers' locations for the live map.

Settings the owner sets in Vercel: `ADMIN_PASSWORD`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `ANTHROPIC_API_KEY` (Claude reads the competitor pro-formas clients upload with "Compare a pro-forma"; without it only Excel and CSV files are read, and PDFs and photos are still kept for the Competitor prices tab).
