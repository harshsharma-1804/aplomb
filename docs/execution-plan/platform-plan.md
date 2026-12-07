# Platform plan: self-hosted, agencies and hosted

Status: plan, not built yet. Last updated 2026-12-08.

## Summary

Aplomb is sold three ways from one product:

1. **Self-hosted licence.** A company runs Aplomb on its own server.
2. **Agency.** One login manages several client organisations.
3. **Hosted.** Anyone signs up on our website, pays for a plan and gets their own Aplomb dashboard.

Every organisation keeps its data in a database of its own. Aplomb is not rewritten to mix many companies in shared tables. A new, separate **control plane** at `app.aplomb.ai` handles sign-up, plans, payments, credits, creating instances and moving between organisations.

Hosted customers never handle a licence: they buy a plan and credits, and the control plane sets what their instance may do. The signed licence file stays only for customers who run Aplomb on their own servers.

## The three ways people get Aplomb

```mermaid
flowchart TB
  subgraph Company["Company, self-hosted"]
    L1[Login] --> P1[Self-hosted licence] --> O1[Nilgiri Health] --> I1[(Instance on their server)]
  end
  subgraph Agency["Agency"]
    L2[Login] --> P2[Agency plan]
    P2 --> O2a[Client A] --> I2a[(Instance)]
    P2 --> O2b[Client B] --> I2b[(Instance)]
    P2 --> O2c[Client C] --> I2c[(Instance)]
  end
  subgraph Hosted["Hosted sign-up"]
    L3[Login] --> P3[Starter plan] --> O3[Sunrise Clinic] --> I3[(Instance on our server)]
  end
```

Each column reads top to bottom: a login belongs to an account with a plan, the plan allows one or more organisations, and each organisation has its own instance. Only the agency branches into several organisations.

What each kind of customer sees:

- **Company, self-hosted:** their own address (for example `voice.nilgirihealth.in`), one organisation, no switcher. Their server, database and API keys.
- **Agency:** one login and a client switcher at the top. Each client has its own instance and database. A client's own staff can be invited and only ever see their client.
- **Hosted sign-up:** signs up on the website, picks a plan and lands in `name.aplomb.ai` a minute later, with a usage meter showing how much of the plan is left.

## Terms

| Term | What it means | Example |
| --- | --- | --- |
| Login | One person's email and password on the Aplomb website | priya@brightagency.com |
| Account | Who pays: a person, a company or an agency, with one plan | Bright Agency, Agency plan |
| Organisation | One business whose agents, apps and data are kept together | Nilgiri Health Insurance |
| Instance | A running copy of Aplomb with its own database, holding exactly one organisation | nilgiri.aplomb.ai |
| Plan | What a hosted customer pays for, for a week, a month or a year: which features, how many agents, how many credits | Starter monthly: chat and browser voice, 3 agents, 5,000 credits |
| Credits | What usage spends: each chat reply or voice minute costs a set number. Top-up packs add more | 1 per chat reply, 10 per voice minute |
| Licence | Self-hosted only: a signed file saying what an instance on the customer's own server may do. Hosted customers never see one | Expires 2027-12-31, telephony on |
| Control plane | The website above all instances: sign-up, plans, payments, credits, creating instances, switching organisations | app.aplomb.ai |

## What exists today and what is missing

| Area | Today in Aplomb | Missing |
| --- | --- | --- |
| One organisation per database | Yes: a single `organization` row; "the DB IS the org" | Nothing |
| Database engine | SQLite file inside the container | Postgres, one database per organisation, behind PgBouncer |
| Users and roles inside an organisation | Yes: users, admin and viewer roles, sessions | Sign-in handed over from the control plane |
| Licence | Yes: signed licence with plan, features (`agent_chat`, `browser_voice`, `telephony`) and limits | Hosted: access and credits set by the control plane instead |
| Usage metering | Yes: monthly counts of gateway requests, agent turns, browser voice and telephony minutes | Reported to the control plane to deduct credits |
| Document search | No | pgvector in each organisation's database |
| Deploying an instance | Yes: by hand on Dokploy, with the Nilgiri demo seeded | Created automatically per organisation, with its own address and database |
| Sign-up, plans, payments | No | All of it |
| One login across several organisations | No | Organisation switcher and one-click sign-in |
| Updates and backups across many instances | No | Rolling updates, migrations over every database, per-organisation backups |

## The control plane

The control plane is a new website and service above all instances, at `app.aplomb.ai`. People sign in there once; it creates instances, sets what each one may do from the customer's plan, keeps each credit balance and signs people into the right instance.

```mermaid
flowchart TB
  People[Customers, their staff, agencies] -->|sign in once| CP
  subgraph CP["Control plane · app.aplomb.ai"]
    A[Accounts and logins]
    B[Plans and payments]
    C[Access: features and end date]
    D[Create instances]
    E[Credits: balance, top-ups, warnings]
    F[Updates and backups]
  end
  CP -->|creates, sets access, signs people in, updates| N[(Nilgiri Health)]
  CP --> CA[(Client A of an agency)]
  CP --> S[(Sunrise Clinic)]
  S -.->|usage| CP
```

If the control plane is down, every instance keeps answering chats and calls; only sign-up, payments and switching organisations stop.

### Who uses it

| Person | Uses the control plane for | Daily work happens in |
| --- | --- | --- |
| Aplomb team | Admin pages: every customer, plan, credit balance and server; free credits, trials, refunds, suspending non-payers; issuing self-hosted licences; rolling out updates; revenue and usage | The control plane |
| Hosted customer | Sign-up, sign-in, choosing and paying for a plan, top-ups, invoices, credits left | Their own dashboard, `name.aplomb.ai` |
| Agency | Paying, adding clients, switching between clients | Each client's dashboard |
| Self-hosted company | Nothing; the Aplomb team sends them a licence file | Their own server |

### What it does

- **One-click sign-in:** the control plane hands the instance a short-lived signed pass; the instance checks it and opens a normal session. Agencies switch clients this way.
- **Creating an instance:** a new organisation gets a subdomain, an app from the Aplomb image, its own Postgres database, its plan's features and credits, and its first admin.
- **Usage and credits:** each instance already counts agent turns and voice minutes; it reports them to the control plane, which deducts credits and sends back the new balance.

## Where hosted data lives

Hosted Aplomb keeps no database inside the app container. One shared Postgres server holds a separate database for each organisation, plus a platform database for the control plane.

```mermaid
flowchart TB
  CPA[Control plane<br/>app.aplomb.ai] --> PB
  A1[Nilgiri app<br/>nilgiri.aplomb.ai] --> PB
  A2[Client A app<br/>client-a.aplomb.ai] --> PB
  A3[Sunrise app<br/>sunrise.aplomb.ai] --> PB
  PB[PgBouncer · shares connections to every database]
  subgraph PG["Postgres server · shared, or dedicated on higher plans"]
    D0[(Platform database<br/>logins, accounts, plans,<br/>credits, where orgs live)]
    D1[(Nilgiri database<br/>agents, calls, secrets,<br/>documents in pgvector)]
    D2[(Client A database)]
    D3[(Sunrise database)]
  end
  PB --> D0
  PB --> D1
  PB --> D2
  PB --> D3
```

- **Platform database:** logins, accounts, plans, credit balances, and which Postgres server holds each organisation's database.
- **One database per organisation:** the same tables Aplomb has today (agents, calls, secrets, settings). Documents an organisation uploads are stored with pgvector in this same database, with an index of its own, so one customer's search never returns another customer's text.
- **App containers keep no data,** so they can be restarted or replaced, and later shared between organisations, picking the database from the web address.
- **PgBouncer** sits in front of Postgres so the databases don't each hold open connections. One server comfortably holds hundreds to a few thousand organisation databases; past that we add a second server.
- **Upgrades** run a migration script over every organisation's database in turn and record the version each one is on.
- **Moving or leaving:** upgrading to a dedicated server is a dump and restore of one database; a customer who leaves gets an export and their database is dropped.

Why a database per organisation rather than the alternatives:

| Option | How it works | Isolation | Delete, export or move one org | pgvector search |
| --- | --- | --- | --- | --- |
| Shared tables | Every row carries an `org_id` | Weakest: one missed filter shows another org's data | Hard: rows spread through every table | One big index; filtering it by org gives poorer results |
| Schema per org | One database, one set of tables per org | Good | Medium | One index per org |
| **Database per org** | One Postgres server, one database per org | **Strongest** | **One dump or one drop** | **One index per org** |

Self-hosted customers use Postgres too, as a container in their Docker setup, so Aplomb has one database engine and one set of migrations.

**Moving Aplomb from SQLite to Postgres** is the largest piece of Phase 1: 33 tables in `api-orchestrator/src/db/schema.ts`, and about 263 database calls that are synchronous with `better-sqlite3` today and must become async.

## Plans

The plan decides how many organisations an account may hold and where they run. Prices and credit allowances are open; the shape below is the proposal.

| Plan | Who buys | Organisations | Where it runs | Features |
| --- | --- | --- | --- | --- |
| Starter (hosted) | A small business signing up online | 1 | Shared server, run by Aplomb | Chat, browser voice |
| Business (hosted) | A company that wants more capacity | 1 | Its own dedicated server, run by Aplomb | Chat, browser voice, phone |
| Agency (hosted) | An agency serving several clients | Several, set by the plan | Shared or dedicated servers, run by Aplomb | All, plus white-label |
| Self-hosted licence | A company running Aplomb on its own servers | 1 per licence | The customer's servers | As licensed |
| Agency self-hosted | An agency running Aplomb on its own servers | Several, one licence each | The agency's servers | As licensed |

Open: prices per plan and how many credits each plan includes.

### How hosted customers pay

Hosted customers pay for what they use and get access straight away; there is no licence to buy or install. Two things are tracked separately: the **plan** (what they may use, and until when) and **credits** (how much they have left to spend).

```mermaid
flowchart LR
  Q[Chat or call arrives] --> C1{Plan active?}
  C1 -- no --> N1[Renew the plan<br/>agents paused until then]
  C1 -- yes --> C2{Feature in plan?}
  C2 -- no --> N2[Upgrade the plan<br/>or add that feature]
  C2 -- yes --> C3{Credits left?}
  C3 -- no --> N3[Buy a top-up pack<br/>works straight away]
  C3 -- yes --> OK[Agent answers<br/>credits are deducted]
```

- **Plan:** which features (chat, browser voice, phone calls) and how many agents, for a week, a month or a year. It renews automatically unless the customer turns renewal off.
- **Credits:** each plan comes with credits for its period. A chat reply, a browser voice minute and a phone minute each cost a set number of credits.
- **Credits reset each period.** A plan's credits refill at the start of every period and unused ones do not carry over. Top-up credits carry over while the plan is active, and are spent after the plan's own credits.
- **Credits run out, plan still active:** agents stop taking new chats and calls until the customer buys a top-up pack, which works straight away. A call already in progress is allowed to finish.
- **Plan ends:** agents stop until the plan is renewed. The organisation's data is kept for 30 days.
- **Warnings:** by email and in the dashboard at 80% and 100% of credits used, and a week before the plan ends. The dashboard also shows when credits next reset.

The instance still needs to know what it may do, so the control plane writes the plan, its end date, features and credit balance into the instance whenever the customer pays or tops up. The three checks run inside the instance on that copy, so agents keep working if the control plane is briefly down. The customer never sees this as a separate thing.

## Phased plan

Each phase ends with something customers can use, so we can stop after any of them and still have a working product. Sizes are first guesses for one developer working full-time with Claude, starting December 2026.

```mermaid
flowchart LR
  P1["Phase 1 · Sign-up and hosted instances<br/>6–9 weeks"] --> P2["Phase 2 · Payments and agencies<br/>4–6 weeks"] --> P3["Phase 3 · Dedicated servers and fleet<br/>6–8 weeks"]
```

### Phase 1: sign-up and hosted instances (6 to 9 weeks)

Done when a new customer signs up and talks to an agent without our help. Target: late January to mid-February 2027.

| Piece | Rough time |
| --- | --- |
| Move Aplomb from SQLite to Postgres, for hosted and self-hosted alike (33 tables, about 263 database calls, tests) | 2–3 weeks |
| Shared Postgres server behind PgBouncer: a platform database, one database per organisation, migrations over all of them, backups | 1 week |
| Control plane service: sign-up, sign-in, accounts, organisations, members, plans, credit balances, admin pages | 2 weeks |
| Signed, short-lived sign-in pass that an instance accepts; the three plan and credit checks inside the instance | 1 week |
| Creating an instance through the Dokploy API: subdomain, HTTPS, app from the Aplomb image, a new database, the first admin | 1 week |
| Testing the whole path end to end | 1 week |

Invoices are sent by hand in Phase 1. Moving Razorpay into Phase 1 adds about a week and a half and allows self-serve paying customers in roughly 8 to 10 weeks.

### Phase 2: payments and agencies (4 to 6 weeks)

Done when an agency adds and pays for a new client on its own. Target: mid-February to late March 2027.

- Weekly, monthly and yearly plans paid through Razorpay first, Stripe later.
- Top-up packs and low-credit warnings.
- Agency accounts that own several organisations and switch between them in one click.
- White-label settings: logo, colours and a custom domain.

### Phase 3: dedicated servers and fleet (6 to 8 weeks)

Done when every instance can be updated in one go, with a way back. Target: April to May 2027.

- A dedicated server per customer on higher plans.
- Updates rolled out to a small group first, then to everyone.
- Nightly backups with tested restore.
- Regions: India first, then EU and US when a customer needs it.
- Fleet health at a glance.

### Alongside all three

Self-hosted and agency self-hosted licences are sold by hand today with the existing licence tool (see [agent-platform.md](../agent-platform.md#licenses-and-usage)). From Phase 1 the control plane issues and renews them.

Not included in these estimates: the phone-call setup (carrier and public number), pricing work, and holidays.

## Decisions

| Decision | Options | Proposal |
| --- | --- | --- |
| Hosted database layout | Shared tables with an `org_id`; a schema per organisation; a database per organisation | **Decided (2026-12-07):** a Postgres database per organisation, plus a platform database; no database inside app containers |
| Unused credits | Lost when the period ends; or carried over | **Decided (2026-12-07):** a plan's credits reset at the start of each period; top-up credits carry over while the plan is active |
| Database for self-hosted | Keep SQLite; or Postgres in their Docker setup | Postgres, so there is one engine and one set of migrations |
| Yearly plans | All credits at once; or refilled monthly | Paid yearly, credits refilled monthly, so a year's credits can't all go in the first month |
| Cost per small customer | A dedicated server each; or several small instances side by side on one shared server | Shared servers for Starter, a dedicated server from Business up |
| Voice gateway | One per instance; or one shared gateway that knows which instance each call belongs to | One per instance first; a shared gateway once Starter customers grow, as it is the heaviest part |
| What an agency's clients see | Only the agency logs in; or clients log in too, under the agency's name and logo | Clients log in too, under the agency's brand (white-label), from Phase 2 |
| Payment provider | Stripe; Razorpay for Indian cards and UPI; both | Razorpay first for India, Stripe when selling abroad |
| Credit rates | One rate for everything; or separate rates for chat replies, browser voice minutes and phone minutes | Separate rates, since a phone minute costs us far more than a chat reply |
| Credits run out during a call | End the call; or finish it and let the balance go slightly below zero | Finish the call in progress, block new ones |
| Which codebase | Aplomb (one database per organisation); or the Relay platform (many organisations in shared tables, by `workspace_id`) | Aplomb's model for all three offerings |
| Where the control plane lives | Inside the Aplomb repo; or its own repo and service | Its own service, so instances never depend on it to keep running |

## Risks and open questions

- **One shared Postgres server.** If it goes down, every hosted customer on it stops. It needs a standby copy and tested backups from the first customer.
- **Server cost grows with every customer.** Each instance runs the console, orchestrator and voice gateway; Starter pricing must cover a shared slot, and Whisper or Kokoro on a gateway raise it further.
- **Updates across many instances.** A bad release or migration reaches every customer; roll out to a small group first and keep the previous image to roll back.
- **Control plane outage.** Instances must keep serving calls and chats when the control plane is down; they check a copy of the plan and balance, and report usage once it is back.
- **Plans ending and credits running out.** Agents stop answering when either happens, so warnings must arrive early and topping up must take one click.
- **Data location.** Indian insurance and health customers may need data kept in India; servers per region may be required.
- **The Postgres move.** The least certain estimate: most of the 263 database calls are simple, but some carry SQLite assumptions that only show up in testing.
- Open: do agency clients get billed by the agency or by Aplomb?
- Open: can a hosted customer later move to a self-hosted licence, taking their data with them?
